//! "Bora?": someone calls the group to play; everyone answers with one tap.
//! A call lasts 2 hours; each person has at most one open call.
use crate::{
    Config,
    auth::{self, User},
    communities, db, push,
};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
    routing::{delete, get, post},
};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::sync::Arc;

const DURACAO: i64 = 2 * 3600;

pub fn routes() -> Router<Arc<Config>> {
    Router::new()
        .route("/api/boras", get(list).post(create))
        .route("/api/boras/{id}", delete(close))
        .route("/api/boras/{id}/resposta", post(answer))
        .route(
            "/api/servidores/{servidor_id}/boras",
            get(list_scoped).post(create_scoped),
        )
        .route("/api/servidores/{servidor_id}/boras/{id}", delete(close))
        .route(
            "/api/servidores/{servidor_id}/boras/{id}/resposta",
            post(answer),
        )
}

#[derive(Serialize)]
struct Resposta {
    usuario: String,
    resposta: String,
    em: i64,
}

#[derive(Serialize)]
struct Bora {
    id: String,
    servidor_id: String,
    autor: String,
    sala: Option<String>,
    recado: String,
    criado_em: i64,
    expira_em: i64,
    respostas: Vec<Resposta>,
}

fn open_calls(conn: &Connection, server: &str) -> rusqlite::Result<Vec<Bora>> {
    let mut query = conn.prepare(
        "SELECT b.id, b.autor_id, b.sala_id, b.recado, b.criado_em, b.expira_em
         FROM boras b JOIN membros_ativos m ON m.usuario_id = b.autor_id AND m.servidor_id = b.servidor_id
         WHERE b.servidor_id = ?1 AND b.expira_em > unixepoch() ORDER BY b.criado_em DESC LIMIT 20",
    )?;
    let mut answers = conn.prepare(
        "SELECT r.usuario_id, r.resposta, r.em FROM bora_respostas r
         JOIN membros_ativos m ON m.usuario_id = r.usuario_id AND m.servidor_id = ?2
         WHERE r.bora_id = ?1 ORDER BY r.em, r.rowid",
    )?;
    let calls = query
        .query_map([server], |row| {
            Ok(Bora {
                id: row.get(0)?,
                servidor_id: server.to_owned(),
                autor: row.get(1)?,
                sala: row.get(2)?,
                recado: row.get(3)?,
                criado_em: row.get(4)?,
                expira_em: row.get(5)?,
                respostas: Vec::new(),
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    calls
        .into_iter()
        .map(|mut call| {
            call.respostas = answers
                .query_map(params![call.id, server], |row| {
                    Ok(Resposta {
                        usuario: row.get(0)?,
                        resposta: row.get(1)?,
                        em: row.get(2)?,
                    })
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            Ok(call)
        })
        .collect()
}

async fn list(
    State(config): State<Arc<Config>>,
    user: User,
) -> Result<Json<Vec<Bora>>, StatusCode> {
    list_in(config, user, None).await
}

async fn list_scoped(
    State(config): State<Arc<Config>>,
    user: User,
    Path(server): Path<String>,
) -> Result<Json<Vec<Bora>>, StatusCode> {
    list_in(config, user, Some(server)).await
}

async fn list_in(
    config: Arc<Config>,
    user: User,
    requested: Option<String>,
) -> Result<Json<Vec<Bora>>, StatusCode> {
    db::run(config, move |conn| {
        let (server, _) = communities::member_for(conn, &user, requested.as_deref())?;
        open_calls(conn, &server).map(Json).map_err(db::internal)
    })
    .await
}

#[derive(Deserialize)]
struct NewCall {
    #[serde(default)]
    sala: Option<String>,
    #[serde(default)]
    recado: String,
}

async fn create(
    State(config): State<Arc<Config>>,
    user: User,
    headers: HeaderMap,
    Json(input): Json<NewCall>,
) -> Result<(StatusCode, Json<serde_json::Value>), StatusCode> {
    user.protect_write(&config, &headers)?;
    create_in(config, user, None, input).await
}

async fn create_scoped(
    State(config): State<Arc<Config>>,
    user: User,
    Path(server): Path<String>,
    headers: HeaderMap,
    Json(input): Json<NewCall>,
) -> Result<(StatusCode, Json<serde_json::Value>), StatusCode> {
    user.protect_write(&config, &headers)?;
    create_in(config, user, Some(server), input).await
}

async fn create_in(
    config: Arc<Config>,
    user: User,
    requested: Option<String>,
    input: NewCall,
) -> Result<(StatusCode, Json<serde_json::Value>), StatusCode> {
    user.not_guest()?;
    let recado = input.recado.trim().to_owned();
    if recado.chars().count() > 80
        || recado.chars().any(char::is_control)
        || input.sala.as_ref().is_some_and(|id| !auth::is_hex(id, 32))
    {
        return Err(StatusCode::BAD_REQUEST);
    }
    let notify_config = config.clone();
    let notifier = user.id.clone();
    let (server, id, author, room, targets) = db::run(config, move |conn| {
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db::internal)?;
        let (server, _) = communities::member_for(&tx, &user, requested.as_deref())?;
        let recent: i64 = tx
            .query_row(
                "SELECT count(*) FROM boras WHERE autor_id = ?1 AND criado_em > unixepoch() - 600",
                [&user.id],
                |row| row.get(0),
            )
            .map_err(db::internal)?;
        if recent >= 3 {
            return Err(StatusCode::TOO_MANY_REQUESTS);
        }
        let room: Option<(String, String)> = match &input.sala {
            Some(id) => Some(
                tx.query_row("SELECT id, nome FROM salas WHERE id = ?1
                    AND servidor_id = ?2", params![id,server], |row| {
                    Ok((row.get(0)?, row.get(1)?))
                })
                .optional()
                .map_err(db::internal)?
                .ok_or(StatusCode::NOT_FOUND)?,
            ),
            None => None,
        };
        // One open call per person: a new one replaces the previous.
        tx.execute(
            "UPDATE boras SET expira_em = unixepoch()
             WHERE autor_id = ?1 AND servidor_id = ?2 AND expira_em > unixepoch()",
            params![user.id,server],
        )
        .map_err(db::internal)?;
        tx.execute(
            "DELETE FROM boras WHERE expira_em <= unixepoch() - 86400",
            [],
        )
        .map_err(db::internal)?;
        let id = auth::id();
        tx.execute(
            "INSERT INTO boras (id, autor_id, sala_id, recado, criado_em, expira_em, servidor_id)
             VALUES (?1, ?2, ?3, ?4, unixepoch(), unixepoch() + ?5, ?6)",
            params![id, user.id, room.as_ref().map(|r| &r.0), recado, DURACAO, server],
        )
        .map_err(db::internal)?;
        // The author counts as in.
        tx.execute(
            "INSERT INTO bora_respostas (bora_id, usuario_id, resposta, em) VALUES (?1, ?2, 'dentro', unixepoch())",
            params![id, user.id],
        )
        .map_err(db::internal)?;
        let author: String = tx
            .query_row("SELECT nome FROM usuarios WHERE id = ?1", [&user.id], |row| row.get(0))
            .map_err(db::internal)?;
        let targets = {
            let mut query = tx
                .prepare("SELECT usuario_id FROM membros_ativos WHERE servidor_id = ?1 AND usuario_id <> ?2")
                .map_err(db::internal)?;
            query
                .query_map(params![server,user.id], |row| row.get::<_, String>(0))
                .map_err(db::internal)?
                .collect::<rusqlite::Result<Vec<_>>>()
                .map_err(db::internal)?
        };
        tx.commit().map_err(db::internal)?;
        Ok((server, id, author, room.map(|r| r.1), targets))
    })
    .await?;
    push::notify(
        notify_config,
        server.clone(),
        notifier,
        targets,
        json!({
            "tipo": "bora",
            "id": id,
            "titulo": format!("{author}: bora?"),
            "texto": room.map_or_else(|| "Toque para responder.".to_owned(), |room| format!("Sala {room}. Toque para responder.")),
        }),
    );
    Ok((
        StatusCode::CREATED,
        Json(json!({ "id": id, "servidor_id": server })),
    ))
}

#[derive(Deserialize)]
struct Answer {
    resposta: String,
}

#[derive(Deserialize)]
struct BoraPath {
    servidor_id: Option<String>,
    id: String,
}

async fn answer(
    State(config): State<Arc<Config>>,
    user: User,
    Path(BoraPath { servidor_id, id }): Path<BoraPath>,
    headers: HeaderMap,
    Json(input): Json<Answer>,
) -> Result<StatusCode, StatusCode> {
    user.protect_write(&config, &headers)?;
    if !auth::is_hex(&id, 32) || !matches!(input.resposta.as_str(), "dentro" | "10min" | "nao") {
        return Err(StatusCode::BAD_REQUEST);
    }
    db::run(config, move |conn| {
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate).map_err(db::internal)?;
        let (server, _) = communities::member_for(&tx, &user, servidor_id.as_deref())?;
        let open: bool = tx
            .query_row(
                "SELECT EXISTS (SELECT 1 FROM boras b JOIN membros_ativos m
                  ON m.usuario_id = b.autor_id AND m.servidor_id = b.servidor_id
                  WHERE b.id = ?1 AND b.servidor_id = ?2 AND expira_em > unixepoch())",
                params![id,server],
                |row| row.get(0),
            )
            .map_err(db::internal)?;
        if !open {
            return Err(StatusCode::NOT_FOUND);
        }
        tx.execute(
            "INSERT INTO bora_respostas (bora_id, usuario_id, resposta, em) VALUES (?1, ?2, ?3, unixepoch())
             ON CONFLICT (bora_id, usuario_id) DO UPDATE SET resposta = ?3, em = unixepoch()",
            params![id, user.id, input.resposta],
        )
        .map_err(db::internal)?;
        tx.commit().map_err(db::internal)?;
        Ok(StatusCode::NO_CONTENT)
    })
    .await
}

async fn close(
    State(config): State<Arc<Config>>,
    user: User,
    Path(BoraPath { servidor_id, id }): Path<BoraPath>,
    headers: HeaderMap,
) -> Result<StatusCode, StatusCode> {
    user.protect_write(&config, &headers)?;
    if !auth::is_hex(&id, 32) {
        return Err(StatusCode::BAD_REQUEST);
    }
    db::run(config, move |conn| {
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate).map_err(db::internal)?;
        let (server, member) = communities::member_for(&tx, &user, servidor_id.as_deref())?;
        let changed = tx
            .execute(
                "UPDATE boras SET expira_em = unixepoch()
                 WHERE id = ?1 AND expira_em > unixepoch() AND (autor_id = ?2 OR ?3) AND servidor_id = ?4",
                params![
                    id,
                    user.id,
                    communities::manager(&member.role).is_ok(),
                    server
                ],
            )
            .map_err(db::internal)?;
        if changed == 0 {
            return Err(StatusCode::NOT_FOUND);
        }
        tx.commit().map_err(db::internal)?;
        Ok(StatusCode::NO_CONTENT)
    })
    .await
}
