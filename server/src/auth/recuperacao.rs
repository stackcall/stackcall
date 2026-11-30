use super::{
    User,
    conta::{Error, login_conflict, valid_login, web_write},
    deliver, device, hash, id, is_hex, issue_session,
    limites::Ip,
    senha, token,
};
use crate::{Config, RateKey, allow, db};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use subtle::ConstantTimeEq;

pub(super) fn routes() -> Router<Arc<Config>> {
    Router::new()
        .route("/api/pessoas/{id}/recuperacao", post(create))
        .route("/api/recuperacoes/{codigo}", get(preview))
        .route("/api/recuperacoes/{codigo}/senha", post(password))
        .route("/r/{codigo}", get(page))
}

#[derive(Serialize)]
struct Link {
    url: String,
    expira_em: i64,
}

async fn create(
    State(config): State<Arc<Config>>,
    user: User,
    Path(target): Path<String>,
) -> Result<(StatusCode, Json<Link>), Error> {
    user.manager()?;
    if !is_hex(&target, 32) {
        return Err(StatusCode::NOT_FOUND.into());
    }
    allow(
        &config.accounts.recoveries,
        RateKey::Account(user.id.clone()),
        10,
    )?;
    let origin = config.public_url.clone();
    Ok(db::run(config, move |conn| {
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate).map_err(db::internal)?;
        let actor = user.ensure_manager(&tx)?;
        let role: String = tx.query_row(
            "SELECT papel FROM usuarios WHERE id = ?1 AND removido_em IS NULL AND convidado_ate IS NULL", [&target], |row| row.get(0),
        ).optional().map_err(db::internal)?.ok_or(StatusCode::NOT_FOUND)?;
        if actor != "dono" && role != "membro" { return Err(StatusCode::FORBIDDEN); }
        tx.execute("DELETE FROM recuperacoes WHERE expira_em <= unixepoch()", []).map_err(db::internal)?;
        tx.execute("UPDATE recuperacoes SET usado = 1 WHERE usuario_id = ?1 AND NOT usado", [&target]).map_err(db::internal)?;
        let code = token();
        let expira_em = tx.query_row(
            "INSERT INTO recuperacoes (id, usuario_id, codigo_hash, criado_por, expira_em)
             VALUES (?1, ?2, ?3, ?4, unixepoch() + 86400) RETURNING expira_em",
            params![id(), target, hash(&code), user.id], |row| row.get(0),
        ).map_err(db::internal)?;
        tx.commit().map_err(db::internal)?;
        let mut url = origin;
        url.set_path(&format!("/r/{code}"));
        Ok((StatusCode::CREATED, Json(Link { url: url.into(), expira_em })))
    }).await?)
}

pub(super) fn key(code: &str) -> Result<[u8; 32], StatusCode> {
    if !is_hex(code, 64) {
        return Err(StatusCode::NOT_FOUND);
    }
    Ok(hash(code))
}

#[derive(Serialize)]
pub(super) struct Recovery {
    #[serde(skip)]
    pub(super) user_id: String,
    pub(super) nome: String,
    pub(super) login: Option<String>,
    expira_em: i64,
}

pub(super) fn eligible(conn: &Connection, expected: &[u8; 32]) -> Result<Recovery, StatusCode> {
    let (stored, recovery): (Vec<u8>, Recovery) = conn
        .query_row(
            "SELECT r.codigo_hash, u.id, u.nome, u.login, r.expira_em FROM recuperacoes r
         JOIN usuarios u ON u.id = r.usuario_id JOIN usuarios actor ON actor.id = r.criado_por
         WHERE r.codigo_hash = ?1 AND NOT r.usado AND r.expira_em > unixepoch()
           AND u.removido_em IS NULL AND u.convidado_ate IS NULL
           AND actor.removido_em IS NULL AND actor.convidado_ate IS NULL
           AND (actor.papel = 'dono' OR (actor.papel = 'admin' AND u.papel = 'membro'))",
            [expected],
            |row| {
                Ok((
                    row.get(0)?,
                    Recovery {
                        user_id: row.get(1)?,
                        nome: row.get(2)?,
                        login: row.get(3)?,
                        expira_em: row.get(4)?,
                    },
                ))
            },
        )
        .optional()
        .map_err(db::internal)?
        .ok_or(StatusCode::NOT_FOUND)?;
    if !bool::from(stored.ct_eq(expected)) {
        return Err(StatusCode::NOT_FOUND);
    }
    Ok(recovery)
}

async fn preview(
    State(config): State<Arc<Config>>,
    Ip(ip): Ip,
    Path(code): Path<String>,
) -> Result<Json<Recovery>, Error> {
    allow(&config.accounts.recoveries, ip, 30)?;
    let expected = key(&code)?;
    Ok(db::run(config, move |conn| eligible(conn, &expected).map(Json)).await?)
}

async fn page(
    State(config): State<Arc<Config>>,
    Ip(ip): Ip,
    Path(code): Path<String>,
) -> Result<Response, Error> {
    allow(&config.accounts.recoveries, ip, 30)?;
    key(&code)?;
    Ok((
        StatusCode::FOUND,
        [
            (header::LOCATION, format!("/app/#recuperar={code}")),
            (header::CACHE_CONTROL, "no-store".into()),
            (header::REFERRER_POLICY, "no-referrer".into()),
        ],
    )
        .into_response())
}

#[derive(Deserialize)]
struct Password {
    login: Option<String>,
    nova: String,
    aparelho: String,
    #[serde(default)]
    web: bool,
}

async fn password(
    State(config): State<Arc<Config>>,
    Ip(ip): Ip,
    Path(code): Path<String>,
    headers: HeaderMap,
    Json(input): Json<Password>,
) -> Result<Response, Error> {
    web_write(&config, &headers, input.web)?;
    allow(&config.accounts.recoveries, ip, 30)?;
    let expected = key(&code)?;
    let name = device(input.aparelho)?;
    let login = input.login;
    if login.as_deref().is_some_and(|login| !valid_login(login)) {
        return Err(StatusCode::BAD_REQUEST.into());
    }
    let account = db::run(config.clone(), move |conn| eligible(conn, &expected)).await?;
    if login.is_none() && account.login.is_none() {
        return Err(Error::new(
            StatusCode::BAD_REQUEST,
            "Defina um login para usar senha",
        ));
    }
    let password_hash = senha::prepare(&config, input.nova).await?;
    finish(
        config,
        expected,
        account.user_id,
        name,
        input.web,
        move |conn, recovery| {
            let login = login.or(recovery.login).ok_or(StatusCode::BAD_REQUEST)?;
            conn.execute(
                "UPDATE usuarios SET login = ?1, senha_hash = ?2 WHERE id = ?3",
                params![login, password_hash, recovery.user_id],
            )
            .map_err(login_conflict)?;
            Ok(())
        },
    )
    .await
}

pub(super) async fn finish(
    config: Arc<Config>,
    expected: [u8; 32],
    target: String,
    name: String,
    web: bool,
    replace: impl FnOnce(&Connection, Recovery) -> Result<(), StatusCode> + Send + 'static,
) -> Result<Response, Error> {
    Ok(db::run(config, move |conn| {
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db::internal)?;
        let recovery = eligible(&tx, &expected)?;
        if recovery.user_id != target {
            return Err(StatusCode::NOT_FOUND);
        }
        tx.execute("DELETE FROM passkeys WHERE usuario_id = ?1", [&target])
            .map_err(db::internal)?;
        tx.execute(
            "UPDATE usuarios SET senha_hash = NULL WHERE id = ?1",
            [&target],
        )
        .map_err(db::internal)?;
        replace(&tx, recovery)?;
        tx.execute("DELETE FROM sessoes WHERE usuario_id = ?1", [&target])
            .map_err(db::internal)?;
        tx.execute(
            "DELETE FROM logins_aparelho WHERE usuario_id = ?1",
            [&target],
        )
        .map_err(db::internal)?;
        tx.execute(
            "DELETE FROM codigos_aparelho WHERE usuario_id = ?1",
            [&target],
        )
        .map_err(db::internal)?;
        tx.execute(
            "UPDATE recuperacoes SET usado = 1 WHERE usuario_id = ?1 AND NOT usado",
            [&target],
        )
        .map_err(db::internal)?;
        let session = issue_session(&tx, &target, &name).map_err(db::internal)?;
        tx.commit().map_err(db::internal)?;
        Ok(deliver(StatusCode::OK, session, web, None))
    })
    .await?)
}
