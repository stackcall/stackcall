use crate::{
    Config,
    auth::{self, User},
    communities, db, rooms,
};
use axum::{
    Router,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
    routing::post,
};
use rusqlite::{OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use std::sync::Arc;

mod members;
pub(crate) use members::retry as retry_members;

pub fn routes() -> Router<Arc<Config>> {
    Router::new()
        .route("/api/salas/{sala}/moderacao/{acao}", post(moderate))
        .route(
            "/api/servidores/{servidor_id}/salas/{sala}/moderacao/{acao}",
            post(moderate),
        )
        .merge(members::routes())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Target {
    usuario_id: String,
    destino_id: Option<String>,
}

#[derive(Serialize)]
pub struct RoomMove {
    id: i64,
    origem_id: String,
    destino_id: String,
    expira_em: i64,
}

pub fn pending_move(
    conn: &rusqlite::Connection,
    server: &str,
    user: &str,
) -> Result<Option<RoomMove>, StatusCode> {
    conn.query_row(
        "SELECT log.id, log.sala_id, log.destino_id, log.criado_em + 60
         FROM (SELECT * FROM moderacao_log WHERE usuario_id = ?1 AND servidor_id = ?2
               AND acao IN ('mover', 'retirar')
               AND resultado IN ('ok', 'reconectar') ORDER BY id DESC LIMIT 1) log
         WHERE log.resultado = 'reconectar' AND log.criado_em + 60 > unixepoch()",
        params![user, server],
        |row| {
            Ok(RoomMove {
                id: row.get(0)?,
                origem_id: row.get(1)?,
                destino_id: row.get(2)?,
                expira_em: row.get(3)?,
            })
        },
    )
    .optional()
    .map_err(db::internal)
}

#[derive(Deserialize)]
struct RoomAction {
    servidor_id: Option<String>,
    sala: String,
    acao: String,
}

async fn moderate(
    State(config): State<Arc<Config>>,
    user: User,
    Path(RoomAction {
        servidor_id,
        sala: room,
        acao: action,
    }): Path<RoomAction>,
    headers: HeaderMap,
    body: axum::body::Bytes,
) -> Result<StatusCode, StatusCode> {
    user.protect_write(&config, &headers)?;
    if servidor_id.is_none() {
        user.manager()?;
    }
    let target = match action.as_str() {
        "silenciar" => {
            if !body.is_empty() {
                serde_json::from_slice::<std::collections::BTreeMap<String, serde_json::Value>>(
                    &body,
                )
                .ok()
                .filter(|object| object.is_empty())
                .ok_or(StatusCode::BAD_REQUEST)?;
            }
            None
        }
        "mover" | "retirar" => {
            let target: Target =
                serde_json::from_slice(&body).map_err(|_| StatusCode::BAD_REQUEST)?;
            let valid_destination = match target.destino_id.as_deref() {
                Some(destination) => action == "mover" && destination != room,
                None => action == "retirar",
            };
            if !auth::is_hex(&target.usuario_id, 32) || !valid_destination {
                return Err(StatusCode::BAD_REQUEST);
            }
            Some(target)
        }
        _ => return Err(StatusCode::NOT_FOUND),
    };
    let author = user.clone();
    let _serialized = config.livekit.membership_sync.lock().await;
    let (server, room, target, log_id) = db::run(config.clone(), move |conn| {
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate).map_err(db::internal)?;
        author.ensure_active(&tx)?;
        let server = communities::scope_id(&tx, servidor_id.as_deref())?;
        let author_role = communities::membership(&tx, &server, &author.id)?.role;
        communities::manager(&author_role)?;
        rooms::ensure_exists_in(&tx, &room, Some(&server))?;
        if let Some(target) = &target {
            if let Some(destination) = &target.destino_id {
                rooms::ensure_exists_in(&tx, destination, Some(&server))?;
            }
            let member = communities::membership(&tx, &server, &target.usuario_id)?;
            if servidor_id.is_some() && (member.role == "dono" || (author_role != "dono" && member.role != "membro")) {
                return Err(StatusCode::FORBIDDEN);
            }
        }
        let log_id = tx
            .query_row(
                "INSERT INTO moderacao_log (autor_id, acao, sala_id, usuario_id, destino_id, servidor_id)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6) RETURNING id",
                params![
                    author.id,
                    action,
                    room,
                    target.as_ref().map(|t| &t.usuario_id),
                    target.as_ref().and_then(|t| t.destino_id.as_ref()),
                    server
                ],
                |row| row.get::<_, i64>(0),
            )
            .map_err(db::internal)?;
        tx.commit().map_err(db::internal)?;
        Ok((server, room, target, log_id))
    })
    .await?;

    let room = rooms::media_room(&server, &room);
    let actor_server = server.clone();
    let current = db::run(config.clone(), move |conn| {
        user.ensure_active(conn)?;
        communities::manager(&communities::membership(conn, &actor_server, &user.id)?.role)
    })
    .await;
    let result = match (current, target) {
        (Err(status), _) => Err(status),
        (Ok(_), None) => config.livekit.mute_room(&room).await.map(|()| false),
        (Ok(_), Some(target)) => match target.destino_id {
            Some(destination) => {
                config
                    .livekit
                    .move_person(
                        &room,
                        &target.usuario_id,
                        &rooms::media_room(&server, &destination),
                    )
                    .await
            }
            None => config
                .livekit
                .remove_from_room(&room, &target.usuario_id)
                .await
                .map(|()| false),
        },
    };
    db::run(config.clone(), move |conn| {
        let outcome = match result {
            Ok(false) => "ok",
            Ok(true) => "reconectar",
            Err(_) => "falhou",
        };
        conn.execute(
            "UPDATE moderacao_log SET resultado = ?1 WHERE id = ?2",
            params![outcome, log_id],
        )
        .map_err(db::internal)?;
        Ok(())
    })
    .await?;
    result.map(|reconnect| {
        if reconnect {
            StatusCode::ACCEPTED
        } else {
            StatusCode::NO_CONTENT
        }
    })
}
