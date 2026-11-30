use super::{
    ACCOUNT_ACTIVE, SESSION_FRESH, SESSION_IDLE_AGE, User, conta::Error, deliver, device, hash, id,
    is_hex, issue_session, limites::Ip, token,
};
use crate::{Config, RateKey, allow, db};
use axum::{
    Json, Router,
    body::Bytes,
    extract::{Path, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::{get, post},
};
use hmac::{Hmac, Mac};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, named_params, params};
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use std::sync::Arc;
use subtle::ConstantTimeEq;

const ALPHABET: &[u8; 32] = b"23456789ABCDEFGHJKLMNPQRSTUVWXYZ";

pub(super) fn routes() -> Router<Arc<Config>> {
    Router::new()
        .route("/api/entrar/codigo", post(create))
        .route("/api/entrar/codigo/consulta", post(poll))
        .route("/api/aparelhos/autorizar/{codigo_curto}", get(preview))
        .route("/api/aparelhos/autorizar", post(approve))
}

pub(crate) fn expire_pending(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute("DELETE FROM codigos_aparelho", [])?;
    Ok(())
}

fn generate() -> String {
    let mut code = String::with_capacity(9);
    for (index, byte) in rand::random::<[u8; 8]>().into_iter().enumerate() {
        if index == 4 {
            code.push('-');
        }
        code.push(char::from(ALPHABET[usize::from(byte & 31)]));
    }
    code
}

fn short_hash(config: &Config, code: &str) -> Result<[u8; 32], StatusCode> {
    let code = code.trim().to_ascii_uppercase();
    if code.len() != 9
        || !code.bytes().enumerate().all(|(index, byte)| {
            if index == 4 {
                byte == b'-'
            } else {
                ALPHABET.contains(&byte)
            }
        })
    {
        return Err(StatusCode::NOT_FOUND);
    }
    let mut mac =
        Hmac::<Sha256>::new_from_slice(&config.accounts.device_key).expect("32-byte code key");
    mac.update(code.as_bytes());
    Ok(mac.finalize().into_bytes().into())
}

#[derive(Default, Deserialize)]
struct Start {
    aparelho: Option<String>,
}

async fn create(
    State(config): State<Arc<Config>>,
    Ip(ip): Ip,
    body: Bytes,
) -> Result<Json<serde_json::Value>, Error> {
    allow(&config.accounts.device_creates, ip, 20)?;
    let input: Start = if body.is_empty() {
        Start::default()
    } else {
        serde_json::from_slice(&body).map_err(|_| StatusCode::BAD_REQUEST)?
    };
    let name = device(input.aparelho.unwrap_or_else(|| "Stackcall".into()))?;
    Ok(db::run(config.clone(), move |conn| {
        conn.execute("DELETE FROM codigos_aparelho WHERE expira_em <= unixepoch()", []).map_err(db::internal)?;
        for _ in 0..3 {
            let short = generate();
            let lookup = token();
            let expires: Option<i64> = conn.query_row(
                "INSERT INTO codigos_aparelho (id, codigo_hash, consulta_hash, nome_aparelho, expira_em)
                 VALUES (?1, ?2, ?3, ?4, unixepoch() + 600)
                 ON CONFLICT(codigo_hash) DO NOTHING RETURNING expira_em",
                params![id(), short_hash(&config, &short)?, hash(&lookup), name], |row| row.get(0),
            ).optional().map_err(db::internal)?;
            if let Some(expira_em) = expires {
                return Ok(Json(serde_json::json!({"codigo_curto": short, "consulta": lookup, "expira_em": expira_em})));
            }
        }
        Err(StatusCode::SERVICE_UNAVAILABLE)
    }).await?)
}

#[derive(Serialize)]
struct DevicePreview {
    nome_aparelho: String,
    criado_em: i64,
}

fn approval_quota(config: &Config, ip: Ip, user: &User) -> Result<(), StatusCode> {
    allow(&config.accounts.device_approvals, ip.0, 30)?;
    allow(
        &config.accounts.device_approvals,
        RateKey::Account(user.id.clone()),
        12,
    )
}

fn pending(conn: &Connection, expected: &[u8; 32]) -> Result<DevicePreview, StatusCode> {
    let (stored, preview): (Vec<u8>, DevicePreview) = conn
        .query_row(
            "SELECT codigo_hash, nome_aparelho, criado_em FROM codigos_aparelho
         WHERE codigo_hash = ?1 AND usuario_id IS NULL AND expira_em > unixepoch()",
            [expected],
            |row| {
                Ok((
                    row.get(0)?,
                    DevicePreview {
                        nome_aparelho: row.get(1)?,
                        criado_em: row.get(2)?,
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
    Ok(preview)
}

async fn preview(
    State(config): State<Arc<Config>>,
    ip: Ip,
    user: User,
    Path(code): Path<String>,
) -> Result<Json<DevicePreview>, Error> {
    approval_quota(&config, ip, &user)?;
    let expected = short_hash(&config, &code)?;
    Ok(db::run(config, move |conn| {
        user.ensure_active(conn)?;
        pending(conn, &expected).map(Json)
    })
    .await?)
}

#[derive(Deserialize)]
struct Approval {
    codigo_curto: String,
}

async fn approve(
    State(config): State<Arc<Config>>,
    ip: Ip,
    user: User,
    Json(input): Json<Approval>,
) -> Result<StatusCode, Error> {
    approval_quota(&config, ip, &user)?;
    let expected = short_hash(&config, &input.codigo_curto)?;
    Ok(db::run(config, move |conn| {
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate).map_err(db::internal)?;
        user.ensure_active(&tx)?;
        pending(&tx, &expected)?;
        let changed = tx.execute(
            "UPDATE codigos_aparelho SET usuario_id = ?2, sessao_origem_id = ?3, expira_em = min(expira_em, coalesce(?4, expira_em))
             WHERE codigo_hash = ?1 AND usuario_id IS NULL AND expira_em > unixepoch()",
            params![expected, user.id, user.session_id, user.convidado_ate],
        ).map_err(db::internal)?;
        if changed == 0 { return Err(StatusCode::NOT_FOUND); }
        tx.commit().map_err(db::internal)?;
        Ok(StatusCode::NO_CONTENT)
    }).await?)
}

#[derive(Deserialize)]
struct Poll {
    consulta: String,
    aparelho: String,
}

struct PendingDevice {
    id: String,
    stored: Vec<u8>,
    user: Option<String>,
    display_name: String,
}

async fn poll(
    State(config): State<Arc<Config>>,
    Ip(ip): Ip,
    Json(input): Json<Poll>,
) -> Result<Response, Error> {
    allow(&config.accounts.device_poll_ips, ip, 200)?;
    if !is_hex(&input.consulta, 64) {
        return Err(StatusCode::GONE.into());
    }
    device(input.aparelho)?;
    let lookup = hash(&input.consulta);
    Ok(db::run(config.clone(), move |conn| {
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate).map_err(db::internal)?;
        let request = tx.query_row(
            "SELECT id, consulta_hash, usuario_id, nome_aparelho FROM codigos_aparelho
             WHERE consulta_hash = ?1 AND NOT sessao_entregue AND expira_em > unixepoch()",
            [lookup], |row| Ok(PendingDevice { id: row.get(0)?, stored: row.get(1)?, user: row.get(2)?, display_name: row.get(3)? }),
        ).optional().map_err(db::internal)?.ok_or(StatusCode::GONE)?;
        if !bool::from(request.stored.ct_eq(&lookup)) { return Err(StatusCode::GONE); }
        allow(&config.accounts.device_poll_codes, RateKey::Account(request.id.clone()), 35)?;
        let Some(user) = request.user else { return Ok(StatusCode::ACCEPTED.into_response()); };
        let changed = tx.execute(
            &format!("UPDATE codigos_aparelho AS c SET sessao_entregue = 1 WHERE id = :id
                      AND NOT sessao_entregue AND expira_em > unixepoch() AND EXISTS (
                         SELECT 1 FROM sessoes s JOIN usuarios u ON u.id = s.usuario_id
                         WHERE s.id = c.sessao_origem_id AND u.id = c.usuario_id AND {SESSION_FRESH} AND {ACCOUNT_ACTIVE}
                      )"),
            named_params! {":id": request.id, ":idle_age": SESSION_IDLE_AGE},
        ).map_err(db::internal)?;
        if changed == 0 { return Err(StatusCode::GONE); }
        let session = issue_session(&tx, &user, &request.display_name).map_err(db::internal)?;
        tx.commit().map_err(db::internal)?;
        Ok(deliver(StatusCode::OK, session, false, None))
    }).await?)
}
