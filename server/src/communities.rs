use crate::{
    Config,
    auth::{self, User},
    db, rooms, sleep, valid_name,
};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, put},
};
use rusqlite::{Connection, OptionalExtension, Row, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::{num::NonZeroU32, sync::Arc};

pub(crate) fn routes() -> Router<Arc<Config>> {
    Router::new()
        .route("/api/servidores", get(list).post(create))
        .route("/api/servidores/{servidor_id}", get(detail).patch(update))
        .route(
            "/api/instancia/config",
            get(settings).patch(update_settings),
        )
        .route("/api/instancia/contas/{id}/cargo", put(instance_role))
}

#[derive(Serialize)]
struct Community {
    id: String,
    nome: String,
    papel: String,
    convidado_ate: Option<i64>,
    padrao: bool,
    em_call: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    membros_convidam: Option<bool>,
}

impl Community {
    fn from_row(row: &Row<'_>, with_settings: bool) -> rusqlite::Result<Self> {
        Ok(Self {
            id: row.get(0)?,
            nome: row.get(1)?,
            papel: row.get(2)?,
            convidado_ate: row.get(3)?,
            padrao: row.get(4)?,
            em_call: false,
            membros_convidam: if with_settings {
                Some(row.get(5)?)
            } else {
                None
            },
        })
    }
}

const ACTIVE_MEMBERSHIP: &str = "SELECT s.id, s.nome, m.papel, u.convidado_ate, s.padrao, s.membros_convidam
    FROM membros_servidor m JOIN servidores s ON s.id = m.servidor_id JOIN usuarios u ON u.id = m.usuario_id
    WHERE m.usuario_id = ?1 AND m.removido_em IS NULL AND m.banido_em IS NULL";

pub(crate) struct Membership {
    pub role: String,
    pub silenced: bool,
    pub guest_deadline: Option<i64>,
}

pub(crate) fn default_id(conn: &Connection) -> Result<String, StatusCode> {
    conn.query_row("SELECT id FROM servidores WHERE padrao", [], |row| {
        row.get(0)
    })
    .map_err(db::internal)
}

pub(crate) fn membership(
    conn: &Connection,
    server: &str,
    user: &str,
) -> Result<Membership, StatusCode> {
    conn.query_row(
        "SELECT m.papel, m.silenciado_em IS NOT NULL, u.convidado_ate
         FROM membros_servidor m JOIN usuarios u ON u.id = m.usuario_id
         WHERE m.servidor_id = ?1 AND m.usuario_id = ?2 AND m.removido_em IS NULL
               AND m.banido_em IS NULL AND u.removido_em IS NULL
               AND (u.convidado_ate IS NULL OR u.convidado_ate > unixepoch())",
        params![server, user],
        |row| {
            Ok(Membership {
                role: row.get(0)?,
                silenced: row.get(1)?,
                guest_deadline: row.get(2)?,
            })
        },
    )
    .optional()
    .map_err(db::internal)?
    .ok_or(StatusCode::NOT_FOUND)
}

pub(crate) fn manager(role: &str) -> Result<(), StatusCode> {
    if matches!(role, "dono" | "admin") {
        Ok(())
    } else {
        Err(StatusCode::FORBIDDEN)
    }
}

fn current_community(conn: &Connection, user: &User, id: &str) -> Result<Community, StatusCode> {
    user.ensure_active(conn)?;
    conn.query_row(
        &format!("{ACTIVE_MEMBERSHIP} AND s.id = ?2"),
        params![user.id, id],
        |row| Community::from_row(row, true),
    )
    .optional()
    .map_err(db::internal)?
    .ok_or(StatusCode::NOT_FOUND)
}

fn in_call(conn: &Connection, room: Option<&str>) -> Result<Option<String>, StatusCode> {
    let Some(room) = room else { return Ok(None) };
    conn.query_row(
        "SELECT servidor_id FROM salas WHERE id = ?1",
        [rooms::parent_id(room)],
        |row| row.get(0),
    )
    .optional()
    .map_err(db::internal)
}

async fn list(
    State(config): State<Arc<Config>>,
    user: User,
) -> Result<Json<Vec<Community>>, StatusCode> {
    let presence = sleep::presence(&config).await;
    db::run(config, move |conn| {
        user.ensure_active(conn)?;
        let active = in_call(conn, presence.room_for(&user.id))?;
        let mut query = conn
            .prepare(&format!(
                "{ACTIVE_MEMBERSHIP} ORDER BY s.padrao DESC, s.nome, s.id"
            ))
            .map_err(db::internal)?;
        let mut items = query
            .query_map([&user.id], |row| Community::from_row(row, false))
            .map_err(db::internal)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(db::internal)?;
        for item in &mut items {
            item.em_call = active.as_ref() == Some(&item.id);
        }
        Ok(Json(items))
    })
    .await
}

async fn detail(
    State(config): State<Arc<Config>>,
    user: User,
    Path(id): Path<String>,
) -> Result<Json<Community>, StatusCode> {
    let presence = sleep::presence(&config).await;
    db::run(config, move |conn| {
        let mut item = current_community(conn, &user, &id)?;
        item.em_call = in_call(conn, presence.room_for(&user.id))?.as_ref() == Some(&id);
        Ok(Json(item))
    })
    .await
}

fn name(input: String) -> Result<String, StatusCode> {
    let trimmed = input.trim();
    if !valid_name(trimmed) {
        return Err(StatusCode::BAD_REQUEST);
    }
    Ok(trimmed.to_owned())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Create {
    nome: String,
}

async fn create(
    State(config): State<Arc<Config>>,
    user: User,
    headers: HeaderMap,
    Json(input): Json<Create>,
) -> Result<Response, StatusCode> {
    user.protect_write(&config, &headers)?;
    user.not_guest()?;
    let name = name(input.nome)?;
    let result = db::run(config, move |conn| {
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db::internal)?;
        user.ensure_active(&tx)?;
        let access = auth::creation_access(&tx, &user.id).map_err(db::internal)?;
        if !access.permitido {
            return Err(StatusCode::FORBIDDEN);
        }
        if access.usados >= access.limite {
            return Ok(Err(access.limite));
        }
        let id = auth::id();
        tx.execute(
            "INSERT INTO servidores (id,nome) VALUES (?1,?2)",
            params![id, name],
        )
        .map_err(db::internal)?;
        tx.execute(
            "INSERT INTO membros_servidor (servidor_id,usuario_id,papel) VALUES (?1,?2,'dono')",
            params![id, user.id],
        )
        .map_err(db::internal)?;
        tx.execute(
            "INSERT INTO salas (id,nome,ordem,servidor_id) VALUES (?1,'Geral',0,?2)",
            params![auth::id(), id],
        )
        .map_err(db::internal)?;
        let item = current_community(&tx, &user, &id)?;
        tx.commit().map_err(db::internal)?;
        Ok(Ok(item))
    })
    .await?;
    Ok(match result {
        Ok(item) => (StatusCode::CREATED, Json(item)).into_response(),
        Err(limit) => (
            StatusCode::CONFLICT,
            Json(json!({
                "erro": "Limite de comunidades atingido",
                "codigo": "limite_servidores_por_pessoa",
                "limite": limit,
            })),
        )
            .into_response(),
    })
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Changes {
    nome: Option<String>,
    membros_convidam: Option<bool>,
}

async fn update(
    State(config): State<Arc<Config>>,
    user: User,
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(input): Json<Changes>,
) -> Result<Json<Community>, StatusCode> {
    user.protect_write(&config, &headers)?;
    let name = input.nome.map(name).transpose()?;
    if name.is_none() && input.membros_convidam.is_none() {
        return Err(StatusCode::BAD_REQUEST);
    }
    let presence = sleep::presence(&config).await;
    db::run(config, move |conn| {
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate).map_err(db::internal)?;
        let mut item = current_community(&tx, &user, &id)?;
        if item.papel != "dono" { return Err(StatusCode::FORBIDDEN); }
        (item.nome, item.membros_convidam) = tx.query_row(
            "UPDATE servidores SET nome = COALESCE(?1,nome), membros_convidam = COALESCE(?2,membros_convidam)
             WHERE id = ?3 RETURNING nome,membros_convidam",
            params![name,input.membros_convidam,id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        ).map_err(db::internal)?;
        item.em_call = in_call(&tx, presence.room_for(&user.id))?.as_ref() == Some(&id);
        tx.commit().map_err(db::internal)?;
        Ok(Json(item))
    }).await
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Policy {
    Todos,
    Admins,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SettingsChanges {
    criacao_servidores: Option<Policy>,
    max_servidores_por_pessoa: Option<NonZeroU32>,
}

#[derive(Serialize)]
struct Settings {
    criacao_servidores: String,
    max_servidores_por_pessoa: u32,
}

fn read_settings(conn: &Connection) -> Result<Settings, StatusCode> {
    conn.query_row(
        "SELECT (SELECT valor FROM config WHERE chave = 'criacao_servidores'),
                CAST((SELECT valor FROM config WHERE chave = 'max_servidores_por_pessoa') AS INTEGER)",
        [],
        |row| Ok(Settings { criacao_servidores: row.get(0)?, max_servidores_por_pessoa: row.get(1)? }),
    ).map_err(db::internal)
}

async fn settings(
    State(config): State<Arc<Config>>,
    user: User,
) -> Result<Json<Settings>, StatusCode> {
    db::run(config, move |conn| {
        user.require_instance_owner(conn)?;
        read_settings(conn).map(Json)
    })
    .await
}

async fn update_settings(
    State(config): State<Arc<Config>>,
    user: User,
    headers: HeaderMap,
    Json(input): Json<SettingsChanges>,
) -> Result<Json<Settings>, StatusCode> {
    user.protect_write(&config, &headers)?;
    if input.criacao_servidores.is_none() && input.max_servidores_por_pessoa.is_none() {
        return Err(StatusCode::BAD_REQUEST);
    }
    db::run(config, move |conn| {
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db::internal)?;
        user.require_instance_owner(&tx)?;
        if let Some(policy) = input.criacao_servidores {
            let value = match policy {
                Policy::Todos => "todos",
                Policy::Admins => "admins",
            };
            tx.execute(
                "UPDATE config SET valor = ?1 WHERE chave = 'criacao_servidores'",
                [value],
            )
            .map_err(db::internal)?;
        }
        if let Some(limit) = input.max_servidores_por_pessoa {
            tx.execute(
                "UPDATE config SET valor = ?1 WHERE chave = 'max_servidores_por_pessoa'",
                [limit.get()],
            )
            .map_err(db::internal)?;
        }
        let settings = read_settings(&tx)?;
        tx.commit().map_err(db::internal)?;
        Ok(Json(settings))
    })
    .await
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum InstanceRole {
    Admin,
    Conta,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Role {
    cargo: InstanceRole,
}

async fn instance_role(
    State(config): State<Arc<Config>>,
    user: User,
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(input): Json<Role>,
) -> Result<StatusCode, StatusCode> {
    user.protect_write(&config, &headers)?;
    db::run(config, move |conn| {
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db::internal)?;
        user.require_instance_owner(&tx)?;
        if id == user.id {
            return Err(StatusCode::FORBIDDEN);
        }
        let role = match input.cargo {
            InstanceRole::Admin => "admin",
            InstanceRole::Conta => "conta",
        };
        if tx
            .execute(
                "UPDATE usuarios SET papel_instancia = ?1 WHERE id = ?2 AND removido_em IS NULL
                AND convidado_ate IS NULL AND papel_instancia <> 'dono'",
                params![role, id],
            )
            .map_err(db::internal)?
            == 0
        {
            return Err(StatusCode::NOT_FOUND);
        }
        tx.commit().map_err(db::internal)?;
        Ok(StatusCode::NO_CONTENT)
    })
    .await
}
