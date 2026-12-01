use crate::{
    Config,
    auth::{self, User},
    communities, db, sleep, valid_name,
};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::{HeaderMap, StatusCode, Uri, header},
    response::{IntoResponse, Response},
    routing::{get, patch, post},
};
use rusqlite::{OptionalExtension, Row, params};
use serde::{Deserialize, Serialize};
use std::sync::Arc;

pub fn routes() -> Router<Arc<Config>> {
    Router::new()
        .route("/api/salas", get(list).post(create))
        .route("/api/salas/{id}", patch(update).delete(delete))
        .route("/api/salas/{id}/token", post(token))
        .route("/api/salas/{id}/cs2/token", post(team_token))
        .route(
            "/api/servidores/{servidor_id}/salas",
            get(list_scoped).post(create_scoped),
        )
        .route(
            "/api/servidores/{servidor_id}/salas/{id}",
            patch(update).delete(delete),
        )
        .route(
            "/api/servidores/{servidor_id}/salas/{id}/token",
            post(token),
        )
        .route(
            "/api/servidores/{servidor_id}/salas/{id}/cs2/token",
            post(team_token),
        )
        .route("/internal/livekit-join", get(authorize_signal))
}

async fn authorize_signal(
    State(config): State<Arc<Config>>,
    headers: HeaderMap,
) -> Result<StatusCode, StatusCode> {
    // Match the SFU's credential sources. Caddy supplies the original URI, including its query.
    let original: Uri = headers
        .get("x-forwarded-uri")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse().ok())
        .ok_or(StatusCode::UNAUTHORIZED)?;
    let query = original.query().unwrap_or_default();
    if original.authority().is_some()
        || !original.path().starts_with('/')
        || query.contains(';')
        || headers.get_all(header::AUTHORIZATION).iter().count() > 1
    {
        return Err(StatusCode::UNAUTHORIZED);
    }
    let bearer = headers
        .get(header::AUTHORIZATION)
        .map(|value| {
            value
                .to_str()
                .ok()
                .and_then(|value| value.strip_prefix("Bearer "))
                .ok_or(StatusCode::UNAUTHORIZED)
        })
        .transpose()?;
    let mut query_tokens =
        url::form_urlencoded::parse(query.as_bytes()).filter(|(name, _)| name == "access_token");
    let query_token = query_tokens.next().map(|(_, token)| token);
    if query_tokens.next().is_some()
        || bearer
            .zip(query_token.as_deref())
            .is_some_and(|(header, query)| header != query)
    {
        return Err(StatusCode::UNAUTHORIZED);
    }
    let token = bearer
        .or(query_token.as_deref())
        .ok_or(StatusCode::UNAUTHORIZED)?;
    let (identity, room, microphone) = config.livekit.verify_join_token(token)?;
    let user_id = identity.strip_suffix(":tela").unwrap_or(&identity);
    if !auth::is_hex(user_id, 32) {
        return Err(StatusCode::UNAUTHORIZED);
    }
    let screen = identity != user_id;
    let user_id = user_id.to_owned();
    db::run(config, move |conn| {
        let (server, logical) = split_media_room(&room).ok_or(StatusCode::UNAUTHORIZED)?;
        let member = communities::membership(conn, server, &user_id).map_err(|status| {
            if status == StatusCode::NOT_FOUND {
                StatusCode::UNAUTHORIZED
            } else {
                status
            }
        })?;
        if (member.silenced && microphone) || (screen && member.guest_deadline.is_some()) {
            return Err(StatusCode::UNAUTHORIZED);
        }
        ensure_exists_in(conn, logical, Some(server)).map_err(|status| {
            if status == StatusCode::NOT_FOUND {
                StatusCode::UNAUTHORIZED
            } else {
                status
            }
        })?;
        Ok(StatusCode::NO_CONTENT)
    })
    .await
}

pub(crate) fn media_room(server: &str, id: &str) -> String {
    format!("sc:{server}:{id}")
}

pub(crate) fn split_media_room(room: &str) -> Option<(&str, &str)> {
    let (server, logical) = room.strip_prefix("sc:")?.split_once(':')?;
    let parent = parent_id(logical);
    (auth::is_hex(server, 32) && !parent.is_empty() && !parent.contains(':'))
        .then_some((server, logical))
}

pub fn ensure_exists_in(
    conn: &rusqlite::Connection,
    id: &str,
    community: Option<&str>,
) -> Result<(), StatusCode> {
    let exists: bool = conn
        .query_row(
            "SELECT EXISTS (SELECT 1 FROM salas WHERE id = ?1
                AND servidor_id = COALESCE(?2, (SELECT id FROM servidores WHERE padrao = 1)))",
            params![parent_id(id), community],
            |row| row.get(0),
        )
        .map_err(db::internal)?;
    if exists {
        Ok(())
    } else {
        Err(StatusCode::NOT_FOUND)
    }
}

pub fn parent_id(id: &str) -> &str {
    match id.split_once(":cs:") {
        Some((parent, "ct" | "tr")) => parent,
        _ => id,
    }
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum Team {
    Ct,
    Tr,
}

impl Team {
    fn room_id(self, parent: &str) -> String {
        let suffix = match self {
            Self::Ct => "ct",
            Self::Tr => "tr",
        };
        format!("{parent}:cs:{suffix}")
    }

    fn name(self) -> &'static str {
        match self {
            Self::Ct => "CT",
            Self::Tr => "TR",
        }
    }
}

#[derive(Serialize)]
struct Room {
    id: String,
    nome: String,
    ordem: i64,
    pessoas: usize,
    no_ar: bool,
    pai_id: Option<String>,
    time: Option<Team>,
}

impl Room {
    fn from_row(row: &Row<'_>) -> rusqlite::Result<Self> {
        Ok(Self {
            id: row.get(0)?,
            nome: row.get(1)?,
            ordem: row.get(2)?,
            pessoas: 0,
            no_ar: false,
            pai_id: None,
            time: None,
        })
    }
}

#[derive(Deserialize)]
struct RoomInput {
    nome: Option<String>,
    ordem: Option<u32>,
}

fn room_name(name: String) -> Result<String, StatusCode> {
    let name = name.trim();
    if !valid_name(name) {
        return Err(StatusCode::BAD_REQUEST);
    }
    Ok(name.to_owned())
}

#[derive(Deserialize)]
struct RoomPath {
    servidor_id: Option<String>,
    id: Option<String>,
}

fn membership_for(
    conn: &rusqlite::Connection,
    user: &User,
    requested: Option<&str>,
) -> Result<(String, communities::Membership), StatusCode> {
    user.ensure_active(conn)?;
    let server = communities::scope_id(conn, requested)?;
    let membership = communities::membership(conn, &server, &user.id)?;
    Ok((server, membership))
}

async fn list(
    State(config): State<Arc<Config>>,
    user: User,
) -> Result<Json<Vec<Room>>, StatusCode> {
    list_in(config, user, None).await
}

async fn list_scoped(
    State(config): State<Arc<Config>>,
    user: User,
    Path(server): Path<String>,
) -> Result<Json<Vec<Room>>, StatusCode> {
    list_in(config, user, Some(server)).await
}

async fn list_in(
    config: Arc<Config>,
    user: User,
    requested: Option<String>,
) -> Result<Json<Vec<Room>>, StatusCode> {
    let (server, rooms) = db::run(config.clone(), move |conn| {
        let (server, _) = membership_for(conn, &user, requested.as_deref())?;
        let mut query = conn
            .prepare("SELECT id, nome, ordem FROM salas WHERE servidor_id = ?1 ORDER BY ordem, id")
            .map_err(db::internal)?;
        let rooms = query
            .query_map([&server], Room::from_row)
            .map_err(db::internal)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(db::internal)?;
        Ok((server, rooms))
    })
    .await?;
    let online = sleep::presence(&config).await;
    let mut visible = Vec::new();
    for mut room in rooms {
        (room.pessoas, room.no_ar) = online.room_status(&media_room(&server, &room.id));
        let children = [Team::Ct, Team::Tr]
            .into_iter()
            .filter_map(|team| {
                let id = team.room_id(&room.id);
                let (pessoas, no_ar) = online.room_status(&media_room(&server, &id));
                (pessoas > 0).then(|| Room {
                    id,
                    nome: format!("{} · {}", room.nome, team.name()),
                    ordem: room.ordem,
                    pessoas,
                    no_ar,
                    pai_id: Some(room.id.clone()),
                    time: Some(team),
                })
            })
            .collect::<Vec<_>>();
        visible.push(room);
        visible.extend(children);
    }
    Ok(Json(visible))
}

async fn create(
    State(config): State<Arc<Config>>,
    user: User,
    headers: HeaderMap,
    Json(input): Json<RoomInput>,
) -> Result<(StatusCode, Json<Room>), StatusCode> {
    user.protect_write(&config, &headers)?;
    create_in(config, user, None, input).await
}

async fn create_scoped(
    State(config): State<Arc<Config>>,
    user: User,
    Path(server): Path<String>,
    headers: HeaderMap,
    Json(input): Json<RoomInput>,
) -> Result<(StatusCode, Json<Room>), StatusCode> {
    user.protect_write(&config, &headers)?;
    create_in(config, user, Some(server), input).await
}

async fn create_in(
    config: Arc<Config>,
    user: User,
    requested: Option<String>,
    input: RoomInput,
) -> Result<(StatusCode, Json<Room>), StatusCode> {
    let name = room_name(input.nome.ok_or(StatusCode::BAD_REQUEST)?)?;
    db::run(config, move |conn| {
        let tx = conn
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(db::internal)?;
        let (server, membership) = membership_for(&tx, &user, requested.as_deref())?;
        communities::manager(&membership.role)?;
        let room = tx
            .query_row(
                "INSERT INTO salas (id, nome, ordem, servidor_id) VALUES (?1, ?2,
              COALESCE(?3, (SELECT MAX(ordem) FROM salas WHERE servidor_id = ?4) + 1, 0), ?4)
             RETURNING id, nome, ordem",
                params![auth::id(), name, input.ordem, server],
                Room::from_row,
            )
            .map_err(db::internal)?;
        tx.commit().map_err(db::internal)?;
        Ok((StatusCode::CREATED, Json(room)))
    })
    .await
}

async fn update(
    State(config): State<Arc<Config>>,
    user: User,
    Path(path): Path<RoomPath>,
    headers: HeaderMap,
    Json(input): Json<RoomInput>,
) -> Result<Json<Room>, StatusCode> {
    user.protect_write(&config, &headers)?;
    let id = path.id.ok_or(StatusCode::NOT_FOUND)?;
    let name = input.nome.map(room_name).transpose()?;
    if name.is_none() && input.ordem.is_none() {
        return Err(StatusCode::BAD_REQUEST);
    }
    db::run(config, move |conn| {
        let tx = conn
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(db::internal)?;
        let (server, membership) = membership_for(&tx, &user, path.servidor_id.as_deref())?;
        communities::manager(&membership.role)?;
        let room = tx
            .query_row(
                "UPDATE salas SET nome = COALESCE(?1, nome), ordem = COALESCE(?2, ordem)
             WHERE id = ?3 AND servidor_id = ?4 RETURNING id, nome, ordem",
                params![name, input.ordem, id, server],
                Room::from_row,
            )
            .optional()
            .map_err(db::internal)?
            .ok_or(StatusCode::NOT_FOUND)?;
        tx.commit().map_err(db::internal)?;
        Ok(Json(room))
    })
    .await
}

async fn delete(
    State(config): State<Arc<Config>>,
    user: User,
    Path(path): Path<RoomPath>,
    headers: HeaderMap,
) -> Result<StatusCode, StatusCode> {
    user.protect_write(&config, &headers)?;
    let id = path.id.ok_or(StatusCode::NOT_FOUND)?;
    db::run(config, move |conn| {
        let tx = conn
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(db::internal)?;
        let (server, membership) = membership_for(&tx, &user, path.servidor_id.as_deref())?;
        communities::manager(&membership.role)?;
        if tx
            .execute(
                "DELETE FROM salas WHERE id = ?1 AND servidor_id = ?2",
                params![id, server],
            )
            .map_err(db::internal)?
            == 0
        {
            return Err(StatusCode::NOT_FOUND);
        }
        for room in [Team::Ct.room_id(&id), Team::Tr.room_id(&id), id] {
            tx.execute(
                "INSERT INTO livekit_salas_exclusoes (sala_id, servidor_id) VALUES (?1, ?2)",
                params![media_room(&server, &room), server],
            )
            .map_err(db::internal)?;
        }
        tx.commit().map_err(db::internal)?;
        Ok(StatusCode::NO_CONTENT)
    })
    .await
}

async fn token(
    State(config): State<Arc<Config>>,
    user: User,
    Path(path): Path<RoomPath>,
    headers: HeaderMap,
) -> Result<Response, StatusCode> {
    user.protect_write(&config, &headers)?;
    issue_token(
        config,
        user,
        path.servidor_id,
        path.id.ok_or(StatusCode::NOT_FOUND)?,
    )
    .await
}

#[derive(Deserialize)]
struct TeamInput {
    time: Team,
}

async fn team_token(
    State(config): State<Arc<Config>>,
    user: User,
    Path(path): Path<RoomPath>,
    headers: HeaderMap,
    Json(input): Json<TeamInput>,
) -> Result<Response, StatusCode> {
    user.protect_write(&config, &headers)?;
    let id = path.id.ok_or(StatusCode::NOT_FOUND)?;
    if id.contains(':') {
        return Err(StatusCode::NOT_FOUND);
    }
    issue_token(config, user, path.servidor_id, input.time.room_id(&id)).await
}

async fn issue_token(
    config: Arc<Config>,
    user: User,
    requested: Option<String>,
    room: String,
) -> Result<Response, StatusCode> {
    let (user, server, room) = db::run(config.clone(), move |conn| {
        let (server, _) = membership_for(conn, &user, requested.as_deref())?;
        ensure_exists_in(conn, &room, Some(&server))?;
        Ok((user, server, room))
    })
    .await?;
    if !sleep::token_ready(&config).await {
        return Ok((
            StatusCode::SERVICE_UNAVAILABLE,
            [(header::RETRY_AFTER, "1")],
            Json(serde_json::json!({"erro": "livekit_acordando"})),
        )
            .into_response());
    }
    let tokens = db::run(config.clone(), move |conn| {
        user.ensure_active(conn)?;
        let member = communities::membership(conn, &server, &user.id)?;
        ensure_exists_in(conn, &room, Some(&server))?;
        let name: String = conn
            .query_row(
                "SELECT nome FROM usuarios WHERE id = ?1",
                [&user.id],
                |row| row.get(0),
            )
            .map_err(db::internal)?;
        crate::allow(
            &config.token_attempts,
            crate::RateKey::Account(user.id.clone()),
            12,
        )?;
        let mut tokens = config.livekit.tokens(
            &user.id,
            &name,
            media_room(&server, &room),
            member.guest_deadline,
            member.silenced,
        )?;
        tokens.sala_id = room;
        Ok(tokens)
    })
    .await?;
    Ok(Json(tokens).into_response())
}
