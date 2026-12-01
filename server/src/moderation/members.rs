use crate::{Config, auth::User, communities, db, livekit::MemberEffect};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
    routing::{delete, get, put},
};
use rusqlite::{OptionalExtension, TransactionBehavior, params};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{collections::HashSet, sync::Arc};

pub(super) fn routes() -> Router<Arc<Config>> {
    Router::new()
        .route("/api/servidores/{servidor_id}/pessoas/{id}", delete(expel))
        .route(
            "/api/servidores/{servidor_id}/pessoas/{id}/banimento",
            put(ban),
        )
        .route(
            "/api/servidores/{servidor_id}/pessoas/{id}/silencio",
            put(silence),
        )
        .route("/api/servidores/{servidor_id}/banimentos", get(bans))
}

enum Action {
    Expel,
    Ban(bool),
    Silence(bool),
}

impl Action {
    fn audit(&self) -> &'static str {
        match self {
            Self::Expel => "expulsar",
            Self::Ban(true) => "banir",
            Self::Ban(false) => "desbanir",
            Self::Silence(true) => "silenciar_membro",
            Self::Silence(false) => "liberar_microfone",
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct BanInput {
    banido: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SilenceInput {
    silenciado: bool,
}

async fn expel(
    State(config): State<Arc<Config>>,
    actor: User,
    Path(ids): Path<(String, String)>,
    headers: HeaderMap,
) -> Result<StatusCode, StatusCode> {
    actor.protect_write(&config, &headers)?;
    change(config, actor, ids, Action::Expel).await
}

async fn ban(
    State(config): State<Arc<Config>>,
    actor: User,
    Path(ids): Path<(String, String)>,
    headers: HeaderMap,
    Json(input): Json<BanInput>,
) -> Result<StatusCode, StatusCode> {
    actor.protect_write(&config, &headers)?;
    change(config, actor, ids, Action::Ban(input.banido)).await
}

async fn silence(
    State(config): State<Arc<Config>>,
    actor: User,
    Path(ids): Path<(String, String)>,
    headers: HeaderMap,
    Json(input): Json<SilenceInput>,
) -> Result<StatusCode, StatusCode> {
    actor.protect_write(&config, &headers)?;
    change(config, actor, ids, Action::Silence(input.silenciado)).await
}

async fn bans(
    State(config): State<Arc<Config>>,
    actor: User,
    Path(server): Path<String>,
) -> Result<Json<Vec<Value>>, StatusCode> {
    db::run(config, move |conn| {
        actor.ensure_active(conn)?;
        communities::manager(&communities::membership(conn, &server, &actor.id)?.role)?;
        let mut query = conn.prepare(
            "SELECT u.id, u.nome, m.banido_em FROM membros_servidor m JOIN usuarios u ON u.id = m.usuario_id
             WHERE m.servidor_id = ?1 AND m.banido_em IS NOT NULL ORDER BY m.banido_em DESC, u.id",
        ).map_err(db::internal)?;
        let items = query.query_map([server], |row| Ok(json!({
            "usuario_id": row.get::<_, String>(0)?,
            "nome": row.get::<_, String>(1)?,
            "banido_em": row.get::<_, i64>(2)?,
        }))).map_err(db::internal)?.collect::<rusqlite::Result<Vec<_>>>().map_err(db::internal)?;
        Ok(Json(items))
    }).await
}

async fn change(
    config: Arc<Config>,
    actor: User,
    (server, target): (String, String),
    action: Action,
) -> Result<StatusCode, StatusCode> {
    let _serialized = config.livekit.membership_sync.lock().await;
    let key = (server.clone(), target.clone());
    let needs_media = db::run(config.clone(), move |conn| {
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate).map_err(db::internal)?;
        actor.ensure_active(&tx)?;
        let author = communities::membership(&tx, &server, &actor.id)?;
        communities::manager(&author.role)?;
        let (role, removed, guest): (String, bool, bool) = tx.query_row(
            "SELECT m.papel, m.removido_em IS NOT NULL OR m.banido_em IS NOT NULL
                    OR u.removido_em IS NOT NULL OR COALESCE(u.convidado_ate <= unixepoch(), 0),
                    u.convidado_ate IS NOT NULL
             FROM membros_servidor m JOIN usuarios u ON u.id = m.usuario_id
             WHERE m.servidor_id = ?1 AND m.usuario_id = ?2",
            params![server,target], |row| Ok((row.get(0)?,row.get(1)?,row.get(2)?)),
        ).optional().map_err(db::internal)?.ok_or(StatusCode::NOT_FOUND)?;
        if role == "dono" || (author.role != "dono" && role != "membro") || actor.id == target {
            return Err(StatusCode::FORBIDDEN);
        }
        if removed && matches!(action, Action::Expel | Action::Silence(_)) {
            return Err(StatusCode::NOT_FOUND);
        }
        match action {
            Action::Expel | Action::Ban(true) => {
                tx.execute("UPDATE membros_servidor SET removido_em = COALESCE(removido_em, unixepoch()),
                           banido_em = CASE WHEN ?3 THEN COALESCE(banido_em, unixepoch()) ELSE banido_em END
                           WHERE servidor_id = ?1 AND usuario_id = ?2",
                           params![server,target,matches!(action, Action::Ban(true))]).map_err(db::internal)?;
                tx.execute("UPDATE convites SET revogado = 1 WHERE servidor_id = ?1 AND criado_por = ?2",
                           params![server,target]).map_err(db::internal)?;
                if guest {
                    tx.execute("UPDATE usuarios SET removido_em = COALESCE(removido_em, unixepoch()) WHERE id = ?1",
                               [&target]).map_err(db::internal)?;
                    tx.execute("DELETE FROM sessoes WHERE usuario_id = ?1", [&target]).map_err(db::internal)?;
                    tx.execute("DELETE FROM logins_aparelho WHERE usuario_id = ?1", [&target]).map_err(db::internal)?;
                }
            }
            Action::Ban(false) => {
                tx.execute("UPDATE membros_servidor SET banido_em = NULL WHERE servidor_id = ?1 AND usuario_id = ?2",
                           params![server,target]).map_err(db::internal)?;
            }
            Action::Silence(silenced) => {
                tx.execute("UPDATE membros_servidor SET silenciado_em = CASE WHEN ?3 THEN unixepoch() END
                           WHERE servidor_id = ?1 AND usuario_id = ?2",
                           params![server,target,silenced]).map_err(db::internal)?;
            }
        }
        let needs_media = !matches!(action, Action::Ban(false));
        let audit: i64 = tx.query_row(
            "INSERT INTO moderacao_log (servidor_id, autor_id, acao, sala_id, usuario_id, resultado)
             VALUES (?1, ?2, ?3, '', ?4, ?5) RETURNING id",
            params![server, actor.id, action.audit(), target, if needs_media { "pendente" } else { "ok" }],
            |row| row.get(0),
        ).map_err(db::internal)?;
        if needs_media {
            tx.execute("UPDATE moderacao_log SET resultado = 'superado' WHERE resultado = 'pendente' AND id = (
                SELECT auditoria_id FROM livekit_desconexoes WHERE servidor_id = ?1 AND usuario_id = ?2)",
                params![server,target]).map_err(db::internal)?;
            tx.execute("INSERT INTO livekit_desconexoes (servidor_id, usuario_id, auditoria_id)
                VALUES (?1, ?2, ?3) ON CONFLICT(servidor_id, usuario_id) DO UPDATE SET
                   auditoria_id = excluded.auditoria_id, confirmar = 0, proxima_tentativa = unixepoch()",
                params![server,target,audit]).map_err(db::internal)?;
        }
        tx.commit().map_err(db::internal)?;
        Ok(needs_media)
    }).await?;
    if needs_media && !apply(&config, key).await? {
        return Ok(StatusCode::ACCEPTED);
    }
    Ok(StatusCode::NO_CONTENT)
}

pub(crate) async fn retry(config: &Arc<Config>) -> Result<(), StatusCode> {
    let keys = db::run(config.clone(), |conn| {
        let mut query = conn
            .prepare(
                "SELECT servidor_id, usuario_id FROM livekit_desconexoes
             WHERE auditoria_id IS NOT NULL AND proxima_tentativa <= unixepoch()
             ORDER BY proxima_tentativa LIMIT 4",
            )
            .map_err(db::internal)?;
        query
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
            .map_err(db::internal)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(db::internal)
    })
    .await?;
    for key in keys {
        let _serialized = config.livekit.membership_sync.lock().await;
        apply(config, key).await?;
    }
    Ok(())
}

async fn apply(config: &Arc<Config>, (server, user): (String, String)) -> Result<bool, StatusCode> {
    let key = (server.clone(), user.clone());
    let job = db::run(config.clone(), move |conn| {
        let row: Option<(i64, bool)> = conn
            .query_row(
                "SELECT auditoria_id, confirmar FROM livekit_desconexoes
             WHERE servidor_id = ?1 AND usuario_id = ?2 AND auditoria_id IS NOT NULL",
                params![key.0, key.1],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .map_err(db::internal)?;
        let Some((audit, confirm)) = row else {
            return Ok(None);
        };
        let effect = match communities::membership(conn, &key.0, &key.1) {
            Ok(m) => MemberEffect::Microphone {
                muted: m.silenced,
                guest: m.guest_deadline.is_some(),
            },
            Err(StatusCode::NOT_FOUND) => MemberEffect::Remove,
            Err(status) => return Err(status),
        };
        let mut query = conn
            .prepare(
                "SELECT r.id FROM salas r JOIN servidores s ON s.id = r.servidor_id
             WHERE s.id = ?1 AND s.padrao",
            )
            .map_err(db::internal)?;
        let legacy = query
            .query_map([&key.0], |row| row.get(0))
            .map_err(db::internal)?
            .collect::<rusqlite::Result<HashSet<String>>>()
            .map_err(db::internal)?;
        Ok(Some((audit, confirm, effect, legacy)))
    })
    .await?;
    let Some((audit, confirm, effect, legacy)) = job else {
        return Ok(true);
    };
    let success = config
        .livekit
        .apply_member(&server, &legacy, &user, effect)
        .await
        .is_ok();
    db::run(config.clone(), move |conn| {
        let tx = conn.transaction().map_err(db::internal)?;
        if confirm && success {
            tx.execute("DELETE FROM livekit_desconexoes WHERE auditoria_id = ?1", [audit]).map_err(db::internal)?;
        } else {
            tx.execute("UPDATE livekit_desconexoes SET confirmar = ?2, proxima_tentativa = unixepoch() + ?3
                        WHERE auditoria_id = ?1", params![audit,confirm || success,if success {10} else {5}]).map_err(db::internal)?;
        }
        if success {
            tx.execute("UPDATE moderacao_log SET resultado = 'ok' WHERE id = ?1", [audit]).map_err(db::internal)?;
        }
        tx.commit().map_err(db::internal)
    }).await?;
    Ok(success)
}
