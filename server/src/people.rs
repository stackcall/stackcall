use crate::{
    Config,
    auth::{self, Profile, User},
    communities, db, moderation, pokes, sleep,
};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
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
        .route("/api/servidores/{servidor_id}/pessoas", get(list_scoped))
        .route(
            "/api/servidores/{servidor_id}/eu/jogo",
            put(set_game_scoped),
        )
        .route(
            "/api/servidores/{servidor_id}/amigos/{id}",
            post(add_friend).delete(remove_friend),
        )
        .route(
            "/api/servidores/{servidor_id}/pessoas/{id}/cargo",
            put(change_role),
        )
}

#[derive(Serialize)]
struct Person {
    #[serde(flatten)]
    profile: Profile,
    amigo: bool,
    online: bool,
    sala: Option<String>,
    jogo: Option<String>,
    silenciado: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    cutucadas: Option<Vec<pokes::Poke>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    mudanca_sala: Option<moderation::RoomMove>,
}

async fn list(
    State(config): State<Arc<Config>>,
    user: User,
) -> Result<Json<Vec<Person>>, StatusCode> {
    list_in(config, user, None).await
}

async fn list_scoped(
    State(config): State<Arc<Config>>,
    user: User,
    Path(server): Path<String>,
) -> Result<Json<Vec<Person>>, StatusCode> {
    list_in(config, user, Some(server)).await
}

async fn list_in(
    config: Arc<Config>,
    user: User,
    requested: Option<String>,
) -> Result<Json<Vec<Person>>, StatusCode> {
    let online = sleep::presence(&config).await;
    db::run(config, move |conn| {
        let (server, _) = communities::member_for(conn, &user, requested.as_deref())?;
        let mut people = {
            let mut friends = conn.prepare("SELECT amigo_id FROM amizades WHERE usuario_id = ?1 AND servidor_id = ?2")
                .map_err(db::internal)?;
            let friends = friends.query_map(params![user.id, server], |row| row.get(0))
                .map_err(db::internal)?.collect::<rusqlite::Result<HashSet<String>>>().map_err(db::internal)?;
            let mut users = conn.prepare(&format!(
                "SELECT {}, CASE WHEN m.jogo_expira_em > unixepoch() THEN m.jogo END, m.papel, m.silenciado_em IS NOT NULL
                 FROM membros_ativos m JOIN usuarios u ON u.id = m.usuario_id WHERE m.servidor_id = ?1
                 ORDER BY u.nome, u.id", auth::PROFILE_FIELDS,
            )).map_err(db::internal)?;
            users.query_map([&server], |row| {
                let mut profile = Profile::from_row(row)?;
                profile.papel = Some(row.get(11)?);
                let sala = online.room_for(&profile.id, &server);
                Ok(Person {
                    amigo: friends.contains(&profile.id), online: sala.is_some(), sala: sala.map(str::to_owned),
                    jogo: row.get(10)?, silenciado: row.get(12)?, cutucadas: None, profile, mudanca_sala: None,
                })
            }).map_err(db::internal)?.collect::<rusqlite::Result<Vec<_>>>().map_err(db::internal)?
        };
        if let Some(own) = people.iter_mut().find(|person| person.profile.id == user.id) {
            own.mudanca_sala = moderation::pending_move(conn, &server, &user.id)?;
            own.cutucadas = Some(pokes::take(conn, &server, &user.id)?);
        }
        Ok(Json(people))
    }).await
}

#[derive(Deserialize)]
struct Game {
    jogo: String,
}

async fn set_game(
    State(config): State<Arc<Config>>,
    user: User,
    headers: HeaderMap,
    Json(input): Json<Game>,
) -> Result<StatusCode, StatusCode> {
    user.protect_write(&config, &headers)?;
    set_game_in(config, user, None, input).await
}

async fn set_game_scoped(
    State(config): State<Arc<Config>>,
    user: User,
    Path(server): Path<String>,
    headers: HeaderMap,
    Json(input): Json<Game>,
) -> Result<StatusCode, StatusCode> {
    user.protect_write(&config, &headers)?;
    set_game_in(config, user, Some(server), input).await
}

async fn set_game_in(
    config: Arc<Config>,
    user: User,
    requested: Option<String>,
    input: Game,
) -> Result<StatusCode, StatusCode> {
    let game = input.jogo.trim();
    if game.chars().count() > 60 || input.jogo.chars().any(char::is_control) {
        return Err(StatusCode::BAD_REQUEST);
    }
    let game = game.to_owned();
    db::run(config, move |conn| {
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate).map_err(db::internal)?;
        let (server, _) = communities::member_for(&tx, &user, requested.as_deref())?;
        tx.execute(
            "UPDATE membros_servidor SET jogo = NULLIF(?1, ''),
             jogo_expira_em = CASE WHEN ?1 <> '' THEN unixepoch() + 120 END WHERE usuario_id = ?2 AND servidor_id = ?3",
            params![game, user.id, server],
        ).map_err(db::internal)?;
        tx.commit().map_err(db::internal)?;
        Ok(StatusCode::NO_CONTENT)
    }).await
}

#[derive(Deserialize)]
struct PersonPath {
    servidor_id: Option<String>,
    id: String,
}

async fn add_friend(
    State(config): State<Arc<Config>>,
    user: User,
    Path(path): Path<PersonPath>,
    headers: HeaderMap,
) -> Result<StatusCode, StatusCode> {
    user.protect_write(&config, &headers)?;
    user.not_guest()?;
    change_friend(config, user, path, true).await
}

async fn remove_friend(
    State(config): State<Arc<Config>>,
    user: User,
    Path(path): Path<PersonPath>,
    headers: HeaderMap,
) -> Result<StatusCode, StatusCode> {
    user.protect_write(&config, &headers)?;
    change_friend(config, user, path, false).await
}

async fn change_friend(
    config: Arc<Config>,
    user: User,
    path: PersonPath,
    add: bool,
) -> Result<StatusCode, StatusCode> {
    if path.id == user.id {
        return Err(StatusCode::BAD_REQUEST);
    }
    db::run(config, move |conn| {
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate).map_err(db::internal)?;
        let (server, _) = communities::member_for(&tx, &user, path.servidor_id.as_deref())?;
        communities::membership(&tx, &server, &path.id)?;
        let sql = if add {
            "INSERT INTO amizades (usuario_id, amigo_id, criado_em, servidor_id) VALUES (?1, ?2, unixepoch(), ?3) ON CONFLICT DO NOTHING"
        } else {
            "DELETE FROM amizades WHERE usuario_id = ?1 AND amigo_id = ?2 AND servidor_id = ?3"
        };
        tx.execute(sql, params![user.id, path.id, server]).map_err(db::internal)?;
        tx.commit().map_err(db::internal)?;
        Ok(StatusCode::NO_CONTENT)
    }).await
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
    Path(path): Path<PersonPath>,
    headers: HeaderMap,
    Json(input): Json<RoleInput>,
) -> Result<StatusCode, StatusCode> {
    user.protect_write(&config, &headers)?;
    user.not_guest()?;
    if path.servidor_id.is_none() && user.role != "dono" {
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
        let (server, author) = communities::member_for(&tx, &user, path.servidor_id.as_deref())?;
        if author.role != "dono" {
            return Err(StatusCode::FORBIDDEN);
        }
        let target = communities::membership(&tx, &server, &path.id)?;
        if target.role == "dono" || (target.guest_deadline.is_some() && role == "admin") {
            return Err(StatusCode::FORBIDDEN);
        }
        if target.role != role {
            tx.execute(
                "UPDATE membros_servidor SET papel = ?1 WHERE usuario_id = ?2 AND servidor_id = ?3",
                params![role, path.id, server],
            )
            .map_err(db::internal)?;
            if server == communities::default_id(&tx)? {
                tx.execute("UPDATE usuarios SET papel = ?1 WHERE id = ?2", params![role,path.id]).map_err(db::internal)?;
            }
            tx.execute(
                "INSERT INTO moderacao_log (autor_id, acao, sala_id, usuario_id, resultado, servidor_id)
                 VALUES (?1, ?2, '', ?3, 'ok', ?4)",
                params![user.id, action, path.id, server],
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
