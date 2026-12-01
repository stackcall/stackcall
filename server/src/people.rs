use crate::{
    Config,
    auth::{self, Profile, User},
    communities, db, moderation, pokes, sleep,
};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::StatusCode,
    routing::{delete, get, post, put},
};
use rusqlite::{OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use std::{collections::HashSet, sync::Arc};

pub fn routes() -> Router<Arc<Config>> {
    Router::new()
        .route("/api/pessoas", get(list))
        .route("/api/eu/jogo", put(set_game))
        .route("/api/amigos/{id}", post(add_friend).delete(remove_friend))
        .route("/api/pessoas/{id}", delete(remove_person))
        .route("/api/pessoas/{id}/cargo", put(change_role))
        .route("/api/pessoas/{id}/aparelhos", delete(remove_devices))
}

#[derive(Serialize)]
struct Person {
    #[serde(flatten)]
    profile: Profile,
    amigo: bool,
    online: bool,
    sala: Option<String>,
    jogo: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    cutucadas: Option<Vec<pokes::Poke>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    mudanca_sala: Option<moderation::RoomMove>,
}

async fn list(
    State(config): State<Arc<Config>>,
    user: User,
) -> Result<Json<Vec<Person>>, StatusCode> {
    let online = sleep::presence(&config).await;
    db::run(config, move |conn| {
        user.current_role(conn)?;
        let server = communities::default_id(conn)?;
        let mut people = {
            let mut friends = conn
                .prepare("SELECT amigo_id FROM amizades WHERE usuario_id = ?1")
                .map_err(db::internal)?;
            let friends = friends
                .query_map([&user.id], |row| row.get(0))
                .map_err(db::internal)?
                .collect::<rusqlite::Result<HashSet<String>>>()
                .map_err(db::internal)?;
            let mut users = conn
                .prepare(&format!(
                    "SELECT {}, CASE WHEN jogo_expira_em > unixepoch() THEN jogo END
                     FROM usuarios WHERE id IN (SELECT usuario_id FROM membros_padrao)
                     ORDER BY nome, id",
                    auth::PROFILE_FIELDS,
                ))
                .map_err(db::internal)?;
            users
                .query_map([], |row| Ok((Profile::from_row(row)?, row.get(10)?)))
                .map_err(db::internal)?
                .map(|row| {
                    row.map(|(profile, jogo)| {
                        let sala = online.room_for(&profile.id, &server);
                        Person {
                            amigo: friends.contains(&profile.id),
                            online: sala.is_some(),
                            sala: sala.map(str::to_owned),
                            jogo,
                            cutucadas: None,
                            profile,
                            mudanca_sala: None,
                        }
                    })
                })
                .collect::<rusqlite::Result<Vec<_>>>()
                .map_err(db::internal)?
        };
        if let Some(own) = people
            .iter_mut()
            .find(|person| person.profile.id == user.id)
        {
            own.mudanca_sala = moderation::pending_move(conn, &server, &user.id)?;
            own.cutucadas = Some(pokes::take(conn, &user.id)?);
        }
        Ok(Json(people))
    })
    .await
}

#[derive(Deserialize)]
struct Game {
    jogo: String,
}

async fn set_game(
    State(config): State<Arc<Config>>,
    user: User,
    Json(input): Json<Game>,
) -> Result<StatusCode, StatusCode> {
    let game = input.jogo.trim();
    if game.chars().count() > 60 || input.jogo.chars().any(char::is_control) {
        return Err(StatusCode::BAD_REQUEST);
    }
    let game = game.to_owned();
    db::run(config, move |conn| {
        user.current_role(conn)?;
        conn.execute(
            "UPDATE usuarios SET jogo = NULLIF(?1, ''),
             jogo_expira_em = CASE WHEN ?1 <> '' THEN unixepoch() + 120 END WHERE id = ?2",
            params![game, user.id],
        )
        .map_err(db::internal)?;
        Ok(StatusCode::NO_CONTENT)
    })
    .await
}

async fn add_friend(
    State(config): State<Arc<Config>>,
    user: User,
    Path(id): Path<String>,
) -> Result<StatusCode, StatusCode> {
    user.not_guest()?;
    change_friend(config, user, id, true).await
}

async fn remove_friend(
    State(config): State<Arc<Config>>,
    user: User,
    Path(id): Path<String>,
) -> Result<StatusCode, StatusCode> {
    change_friend(config, user, id, false).await
}

async fn change_friend(
    config: Arc<Config>,
    user: User,
    id: String,
    add: bool,
) -> Result<StatusCode, StatusCode> {
    if id == user.id {
        return Err(StatusCode::BAD_REQUEST);
    }
    db::run(config, move |conn| {
        user.current_role(conn)?;
        let active: bool = conn
            .query_row(
                "SELECT EXISTS (SELECT 1 FROM membros_padrao WHERE usuario_id = ?1)",
                [&id],
                |row| row.get(0),
            )
            .map_err(db::internal)?;
        if !active {
            return Err(StatusCode::NOT_FOUND);
        }
        let sql = if add {
            "INSERT INTO amizades (usuario_id, amigo_id, criado_em) VALUES (?1, ?2, unixepoch()) ON CONFLICT DO NOTHING"
        } else {
            "DELETE FROM amizades WHERE usuario_id = ?1 AND amigo_id = ?2"
        };
        conn.execute(sql, params![user.id, id])
            .map_err(db::internal)?;
        Ok(StatusCode::NO_CONTENT)
    })
    .await
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum AssignableRole {
    Admin,
    Membro,
}

#[derive(Deserialize)]
struct RoleInput {
    cargo: AssignableRole,
}

async fn change_role(
    State(config): State<Arc<Config>>,
    user: User,
    Path(id): Path<String>,
    Json(input): Json<RoleInput>,
) -> Result<StatusCode, StatusCode> {
    user.not_guest()?;
    if user.role != "dono" {
        return Err(StatusCode::FORBIDDEN);
    }
    let (role, action) = match input.cargo {
        AssignableRole::Admin => ("admin", "promover_admin"),
        AssignableRole::Membro => ("membro", "rebaixar_membro"),
    };
    db::run(config, move |conn| {
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db::internal)?;
        if user.current_role(&tx)? != "dono" {
            return Err(StatusCode::FORBIDDEN);
        }
        let (current, guest): (String, bool) = tx
            .query_row(
                "SELECT m.papel, u.convidado_ate IS NOT NULL FROM membros_padrao m
                 JOIN usuarios u ON u.id = m.usuario_id WHERE u.id = ?1",
                [&id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .map_err(db::internal)?
            .ok_or(StatusCode::NOT_FOUND)?;
        if current == "dono" || (guest && role == "admin") {
            return Err(StatusCode::FORBIDDEN);
        }
        if current != role {
            tx.execute(
                "UPDATE usuarios SET papel = ?1 WHERE id = ?2",
                params![role, id],
            )
            .map_err(db::internal)?;
            tx.execute(
                "INSERT INTO moderacao_log (autor_id, acao, sala_id, usuario_id, resultado)
                 VALUES (?1, ?2, '', ?3, 'ok')",
                params![user.id, action, id],
            )
            .map_err(db::internal)?;
        }
        tx.commit().map_err(db::internal)?;
        Ok(StatusCode::NO_CONTENT)
    })
    .await
}

async fn remove_person(
    State(config): State<Arc<Config>>,
    user: User,
    Path(id): Path<String>,
) -> Result<StatusCode, StatusCode> {
    revoke(config.clone(), user, id.clone(), true).await?;
    if let Err(status) = config.livekit.kick(&id).await {
        eprintln!("Aviso: não foi possível desconectar a pessoa removida do LiveKit ({status})");
    }
    Ok(StatusCode::OK)
}

async fn remove_devices(
    State(config): State<Arc<Config>>,
    user: User,
    Path(id): Path<String>,
) -> Result<StatusCode, StatusCode> {
    revoke(config, user, id, false).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn revoke(
    config: Arc<Config>,
    user: User,
    id: String,
    remove_person: bool,
) -> Result<(), StatusCode> {
    if remove_person || id == user.id {
        user.manager()?;
    }
    db::run(config, move |conn| {
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate).map_err(db::internal)?;
        let own = id == user.id;
        let actor_role = if remove_person || own {
            user.ensure_manager(&tx)?
        } else {
            user.require_instance_owner(&tx)?;
            "dono".into()
        };
        let (role, removed): (String, bool) = tx.query_row(
            "SELECT papel, removido_em IS NOT NULL FROM usuarios WHERE id = ?1 AND
             (NOT ?2 OR EXISTS (SELECT 1 FROM membros_servidor m JOIN servidores s ON s.id = m.servidor_id
              WHERE s.padrao AND m.usuario_id = ?1))",
            params![id, remove_person], |row| Ok((row.get(0)?, row.get(1)?)),
        ).optional().map_err(db::internal)?.ok_or(StatusCode::NOT_FOUND)?;
        if (remove_person && (own || role == "dono"))
            || (!own && actor_role != "dono" && role != "membro")
        {
            return Err(StatusCode::FORBIDDEN);
        }
        if removed && !remove_person {
            return Err(StatusCode::NOT_FOUND);
        }
        if remove_person {
            let another_membership: bool = tx.query_row(
                "SELECT EXISTS (SELECT 1 FROM membros_servidor m JOIN servidores s ON s.id = m.servidor_id
                  WHERE NOT s.padrao AND m.usuario_id = ?1)",
                [&id], |row| row.get(0),
            ).map_err(db::internal)?;
            if another_membership {
                return Err(StatusCode::CONFLICT);
            }
        }
        tx.execute("DELETE FROM sessoes WHERE usuario_id = ?1 AND (NOT ?2 OR token_hash <> ?3)",
            params![id, own, user.token_hash]).map_err(db::internal)?;
        tx.execute("DELETE FROM logins_aparelho WHERE usuario_id = ?1", [&id]).map_err(db::internal)?;
        if remove_person {
            tx.execute("UPDATE usuarios SET removido_em = COALESCE(removido_em, unixepoch()) WHERE id = ?1", [&id])
                .map_err(db::internal)?;
            db::queue_livekit_disconnect(&tx, &id).map_err(db::internal)?;
            tx.execute("UPDATE convites SET revogado = 1 WHERE criado_por = ?1", [&id]).map_err(db::internal)?;
            tx.execute("DELETE FROM amizades WHERE usuario_id = ?1 OR amigo_id = ?1", [&id]).map_err(db::internal)?;
        }
        tx.commit().map_err(db::internal)
    }).await
}
