use super::{Profile, User, limites::LoginLimits, passkeys::Ceremonies, profile, senha};
use crate::{Attempts, Config, db};
use axum::{
    Json, Router,
    extract::State,
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
    routing::put,
};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::sync::{Arc, Mutex};
use tokio::sync::Semaphore;

pub(crate) struct Accounts {
    pub(super) password_work: Arc<Semaphore>,
    pub(super) logins: LoginLimits,
    pub(super) device_key: [u8; 32],
    pub(super) device_creates: Mutex<Attempts>,
    pub(super) device_approvals: Mutex<Attempts>,
    pub(super) device_poll_ips: Mutex<Attempts>,
    pub(super) device_poll_codes: Mutex<Attempts>,
    pub(super) recoveries: Mutex<Attempts>,
    pub(super) deletions: Mutex<Attempts>,
    pub(super) ceremonies: Ceremonies,
}

impl Accounts {
    pub(crate) fn new() -> Self {
        senha::dummy_hash();
        Self {
            password_work: Arc::new(Semaphore::new(2)),
            logins: LoginLimits::default(),
            device_key: rand::random(),
            device_creates: Mutex::default(),
            device_approvals: Mutex::default(),
            device_poll_ips: Mutex::default(),
            device_poll_codes: Mutex::default(),
            recoveries: Mutex::default(),
            deletions: Mutex::default(),
            ceremonies: Ceremonies::default(),
        }
    }
}

pub(super) struct Error {
    status: StatusCode,
    message: &'static str,
    retry_after: Option<u64>,
    code: Option<&'static str>,
}

impl Error {
    pub(super) fn new(status: StatusCode, message: &'static str) -> Self {
        Self {
            status,
            message,
            retry_after: None,
            code: None,
        }
    }

    pub(super) fn retry(seconds: u64) -> Self {
        Self {
            status: StatusCode::TOO_MANY_REQUESTS,
            message: "Aguarde antes de tentar novamente",
            retry_after: Some(seconds),
            code: None,
        }
    }

    pub(super) fn with_code(mut self, code: &'static str) -> Self {
        self.code = Some(code);
        self
    }
}

impl From<StatusCode> for Error {
    fn from(status: StatusCode) -> Self {
        Self::new(
            status,
            match status {
                StatusCode::BAD_REQUEST => "Dados inválidos",
                StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => "Acesso recusado",
                StatusCode::NOT_FOUND => "Não encontrado",
                StatusCode::GONE => "Código indisponível",
                StatusCode::CONFLICT => "Operação em conflito",
                StatusCode::TOO_MANY_REQUESTS => "Aguarde antes de tentar novamente",
                _ => "Não foi possível concluir a operação",
            },
        )
    }
}

impl IntoResponse for Error {
    fn into_response(self) -> Response {
        let mut body = json!({"erro": self.message});
        if let Some(code) = self.code {
            body["codigo"] = json!(code);
        }
        let mut response = (self.status, Json(body)).into_response();
        if let Some(seconds) = self.retry_after {
            response
                .headers_mut()
                .insert(header::RETRY_AFTER, seconds.into());
        }
        response
    }
}

pub(super) fn web_write(config: &Config, headers: &HeaderMap, web: bool) -> Result<(), StatusCode> {
    if web
        && (headers
            .get(super::WEB_HEADER)
            .is_none_or(|value| value != "1")
            || headers.get(header::ORIGIN).is_some_and(|origin| {
                origin.as_bytes() != config.public_url.origin().ascii_serialization().as_bytes()
            }))
    {
        return Err(StatusCode::FORBIDDEN);
    }
    Ok(())
}

pub(crate) fn valid_login(login: &str) -> bool {
    (3..=24).contains(&login.len())
        && login.bytes().all(|b| {
            b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'.' | b'_' | b'-')
        })
}

pub(crate) fn login_conflict(error: rusqlite::Error) -> StatusCode {
    if matches!(error, rusqlite::Error::SqliteFailure(ref err, _) if err.extended_code == rusqlite::ffi::SQLITE_CONSTRAINT_UNIQUE)
    {
        StatusCode::CONFLICT
    } else {
        db::internal(error)
    }
}

#[derive(Serialize)]
pub(crate) struct CreationAccess {
    pub(crate) permitido: bool,
    pub(crate) usados: u32,
    pub(crate) limite: u32,
}

pub(crate) fn creation_access(conn: &Connection, id: &str) -> rusqlite::Result<CreationAccess> {
    conn.query_row(
        "SELECT u.convidado_ate IS NULL AND
             (u.papel_instancia IN ('dono', 'admin') OR
              (SELECT valor FROM config WHERE chave = 'criacao_servidores') = 'todos'),
             (SELECT count(*) FROM membros_servidor m WHERE m.usuario_id = u.id AND m.papel = 'dono'
                AND m.removido_em IS NULL AND m.banido_em IS NULL),
             CAST((SELECT valor FROM config WHERE chave = 'max_servidores_por_pessoa') AS INTEGER)
         FROM usuarios u WHERE u.id = ?1",
        [id],
        |row| {
            Ok(CreationAccess {
                permitido: row.get(0)?,
                usados: row.get(1)?,
                limite: row.get(2)?,
            })
        },
    )
}

#[derive(Serialize)]
pub(super) struct MyProfile {
    #[serde(flatten)]
    profile: Profile,
    login: Option<String>,
    tem_senha: bool,
    passkeys: u64,
    papel_instancia: String,
    criacao_servidores: CreationAccess,
}

pub(super) fn my_profile(conn: &Connection, id: &str) -> rusqlite::Result<MyProfile> {
    let mut profile = profile(conn, id)?;
    profile.papel = conn
        .query_row(
            "SELECT m.papel FROM membros_servidor m JOIN servidores s ON s.id = m.servidor_id
         WHERE s.padrao AND m.usuario_id = ?1 AND m.removido_em IS NULL AND m.banido_em IS NULL",
            [id],
            |row| row.get(0),
        )
        .optional()?;
    let criacao_servidores = creation_access(conn, id)?;
    conn.query_row(
        "SELECT login, senha_hash IS NOT NULL, (SELECT count(*) FROM passkeys WHERE usuario_id = u.id),
                papel_instancia
         FROM usuarios u WHERE id = ?1",
        [id],
        |row| Ok(MyProfile { profile, login: row.get(0)?, tem_senha: row.get(1)?, passkeys: row.get(2)?,
            papel_instancia: row.get(3)?, criacao_servidores }),
    )
}

pub(super) fn routes() -> Router<Arc<Config>> {
    Router::new()
        .route("/api/conta/login", put(set_login))
        .merge(senha::routes())
}

#[derive(Deserialize)]
struct Login {
    login: String,
}

async fn set_login(
    State(config): State<Arc<Config>>,
    user: User,
    Json(input): Json<Login>,
) -> Result<StatusCode, Error> {
    user.not_guest()?;
    if !valid_login(&input.login) {
        return Err(StatusCode::BAD_REQUEST.into());
    }
    Ok(db::run(config, move |conn| {
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db::internal)?;
        user.ensure_active(&tx)?;
        tx.execute(
            "UPDATE usuarios SET login = ?1 WHERE id = ?2 AND convidado_ate IS NULL",
            params![input.login, user.id],
        )
        .map_err(login_conflict)?;
        tx.commit().map_err(db::internal)?;
        Ok(StatusCode::NO_CONTENT)
    })
    .await?)
}
