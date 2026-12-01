use crate::{Config, db};
use axum::{
    Json, Router,
    extract::{FromRequestParts, Path, State},
    http::{HeaderValue, Method, StatusCode, header, request::Parts},
    response::{IntoResponse, Response},
    routing::{delete, get, post},
};
use rusqlite::{Connection, OptionalExtension, Row, TransactionBehavior, named_params, params};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};
use std::{
    fmt::Write,
    sync::Arc,
    time::{SystemTime, UNIX_EPOCH},
};

mod codigos;
mod conta;
mod dados;
mod limites;
mod passkeys;
mod recuperacao;
mod senha;

pub(crate) use codigos::expire_pending as expire_device_requests;
pub(crate) use conta::creation_access;
pub(crate) use conta::{Accounts, login_conflict, valid_login};
pub(crate) use dados::{purge_expired_guests, replay_erasures, transfer_owner};

const SESSION_IDLE_AGE: i64 = 30 * 86_400;
const SESSION_FRESH: &str = "s.ultimo_uso > unixepoch() - :idle_age";
const ACCOUNT_ACTIVE: &str =
    "u.removido_em IS NULL AND (u.convidado_ate IS NULL OR u.convidado_ate > unixepoch())";

#[derive(Clone)]
pub struct User {
    pub id: String,
    pub role: String,
    pub convidado_ate: Option<i64>,
    session_id: String,
    used_cookie: bool,
    pub(crate) token_hash: [u8; 32],
}

impl User {
    pub(crate) fn require_instance_owner(&self, conn: &Connection) -> Result<(), StatusCode> {
        self.ensure_active(conn)?;
        let owner: bool = conn
            .query_row(
                "SELECT papel_instancia = 'dono' FROM usuarios WHERE id = ?1",
                [&self.id],
                |row| row.get(0),
            )
            .map_err(db::internal)?;
        if owner {
            Ok(())
        } else {
            Err(StatusCode::FORBIDDEN)
        }
    }

    pub(crate) fn protect_write(
        &self,
        config: &Config,
        headers: &axum::http::HeaderMap,
    ) -> Result<(), StatusCode> {
        conta::web_write(config, headers, self.used_cookie)
    }

    pub fn manager(&self) -> Result<(), StatusCode> {
        self.not_guest()?;
        if matches!(self.role.as_str(), "dono" | "admin") {
            Ok(())
        } else {
            Err(StatusCode::FORBIDDEN)
        }
    }

    pub fn not_guest(&self) -> Result<(), StatusCode> {
        if self.convidado_ate.is_some() {
            Err(StatusCode::FORBIDDEN)
        } else {
            Ok(())
        }
    }

    pub fn current_role(&self, conn: &Connection) -> Result<String, StatusCode> {
        self.ensure_active(conn)?;
        conn.query_row(
            "SELECT papel FROM membros_padrao WHERE usuario_id = ?1",
            [&self.id],
            |row| row.get(0),
        )
        .optional()
        .map_err(db::internal)?
        .ok_or(StatusCode::NOT_FOUND)
    }

    pub fn ensure_manager(&self, conn: &Connection) -> Result<String, StatusCode> {
        let role = self.current_role(conn)?;
        self.not_guest()?;
        if matches!(role.as_str(), "dono" | "admin") {
            Ok(role)
        } else {
            Err(StatusCode::FORBIDDEN)
        }
    }

    pub fn ensure_active(&self, conn: &Connection) -> Result<(), StatusCode> {
        let active: bool = conn
            .query_row(
                &format!(
                    "SELECT EXISTS (
                SELECT 1 FROM sessoes s JOIN usuarios u ON u.id = s.usuario_id
                WHERE s.id = :id AND {SESSION_FRESH} AND {ACCOUNT_ACTIVE}
             )"
                ),
                named_params! {":id": self.session_id, ":idle_age": SESSION_IDLE_AGE},
                |row| row.get(0),
            )
            .map_err(db::internal)?;
        if active {
            Ok(())
        } else {
            Err(StatusCode::UNAUTHORIZED)
        }
    }
}

pub(crate) fn owns_community(conn: &Connection, id: &str) -> rusqlite::Result<bool> {
    conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM membros_servidor WHERE usuario_id = ?1
            AND papel = 'dono' AND removido_em IS NULL AND banido_em IS NULL)",
        [id],
        |row| row.get(0),
    )
}

impl FromRequestParts<Arc<Config>> for User {
    type Rejection = StatusCode;

    async fn from_request_parts(
        parts: &mut Parts,
        config: &Arc<Config>,
    ) -> Result<Self, StatusCode> {
        if let Some(user) = parts.extensions.get::<Result<Self, StatusCode>>() {
            return user.clone();
        }
        let bearer = parts
            .headers
            .get(header::AUTHORIZATION)
            .and_then(|value| value.to_str().ok())
            .and_then(bearer_token)
            .map(str::to_owned);
        let used_cookie = bearer.is_none();
        let token = match bearer {
            Some(token) => token,
            None => {
                let token = session_cookie(parts).ok_or(StatusCode::UNAUTHORIZED)?;
                // A cookie travels with any request to this host: writes also need a header that
                // another site cannot send without a CORS preflight, which only the apps pass.
                let read = matches!(parts.method, Method::GET | Method::HEAD);
                if !read && parts.headers.get(WEB_HEADER).is_none_or(|v| v != "1") {
                    return Err(StatusCode::FORBIDDEN);
                }
                token
            }
        };
        let token_hash = hash(&token);
        db::run(config.clone(), move |conn| {
            let (session_id, user_id): (String, String) = conn
                .query_row(
                    &format!(
                        "UPDATE sessoes AS s SET ultimo_uso = unixepoch()
                 WHERE s.token_hash = :hash AND {SESSION_FRESH} AND EXISTS (
                     SELECT 1 FROM usuarios u WHERE u.id = s.usuario_id AND {ACCOUNT_ACTIVE}
                 )
                 RETURNING id, usuario_id"
                    ),
                    named_params! {":hash": token_hash, ":idle_age": SESSION_IDLE_AGE},
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .optional()
                .map_err(db::internal)?
                .ok_or(StatusCode::UNAUTHORIZED)?;
            let (role, convidado_ate) = conn
                .query_row(
                    "SELECT COALESCE((SELECT papel FROM membros_padrao WHERE usuario_id = ?1), 'membro'),
                            convidado_ate FROM usuarios WHERE id = ?1",
                    [&user_id],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .map_err(db::internal)?;
            Ok(Self {
                id: user_id,
                session_id,
                used_cookie,
                role,
                convidado_ate,
                token_hash,
            })
        })
        .await
    }
}

fn bearer_token(value: &str) -> Option<&str> {
    let (scheme, token) = value.split_once(' ')?;
    (scheme.eq_ignore_ascii_case("Bearer") && is_hex(token, 64)).then_some(token)
}

pub(crate) struct OptionalSession(pub(crate) Option<User>);

impl FromRequestParts<Arc<Config>> for OptionalSession {
    type Rejection = StatusCode;

    async fn from_request_parts(
        parts: &mut Parts,
        config: &Arc<Config>,
    ) -> Result<Self, StatusCode> {
        if let Some(value) = parts.headers.get(header::AUTHORIZATION) {
            if parts.headers.get_all(header::AUTHORIZATION).iter().count() != 1
                || value.to_str().ok().and_then(bearer_token).is_none()
            {
                return Err(StatusCode::UNAUTHORIZED);
            }
        } else if !cookie_pairs(parts).any(|(name, _)| name == COOKIE) {
            return Ok(Self(None));
        }
        User::from_request_parts(parts, config)
            .await
            .map(|user| Self(Some(user)))
    }
}

pub fn routes() -> Router<Arc<Config>> {
    Router::new()
        .merge(conta::routes())
        .merge(codigos::routes())
        .merge(passkeys::routes())
        .merge(dados::routes())
        .merge(recuperacao::routes())
        .route("/api/eu", get(me))
        .route("/api/eu/aparelhos", get(list_devices))
        .route("/api/eu/aparelhos/{id}", delete(remove_device))
        .route("/api/sair", post(logout))
        .route("/api/aparelhos/link", post(link))
        .route("/api/aparelhos/entrar", post(exchange))
}

pub fn hash(token: &str) -> [u8; 32] {
    Sha256::digest(token.as_bytes()).into()
}

pub fn hex(bytes: &[u8]) -> String {
    let mut output = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        write!(output, "{byte:02x}").expect("writing to String");
    }
    output
}

pub fn is_hex(value: &str, len: usize) -> bool {
    value.len() == len
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

pub fn id() -> String {
    hex(&rand::random::<[u8; 16]>())
}

pub fn unix_now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64
}

fn token() -> String {
    hex(&rand::random::<[u8; 32]>())
}

pub fn device(value: String) -> Result<String, StatusCode> {
    let name = value.trim();
    if name.is_empty() || name.chars().count() > 80 || name.chars().any(char::is_control) {
        return Err(StatusCode::BAD_REQUEST);
    }
    Ok(name.to_owned())
}

pub const PROFILE_FIELDS: &str = "u.id, u.nome, u.papel, u.criado_em,
    '/media/' || u.avatar || '.webp', '/media/' || u.banner || '.webp', u.bio, u.tema_perfil, u.cor, u.convidado_ate";

#[derive(Serialize)]
pub struct Profile {
    pub id: String,
    nome: String,
    pub(crate) papel: Option<String>,
    criado_em: i64,
    avatar: Option<String>,
    banner: Option<String>,
    bio: String,
    tema_perfil: String,
    cor: Option<String>,
    convidado_ate: Option<i64>,
}

impl Profile {
    pub fn from_row(row: &Row<'_>) -> rusqlite::Result<Self> {
        Ok(Self {
            id: row.get(0)?,
            nome: row.get(1)?,
            papel: row.get(2)?,
            criado_em: row.get(3)?,
            avatar: row.get(4)?,
            banner: row.get(5)?,
            bio: row.get(6)?,
            tema_perfil: row.get(7)?,
            cor: row.get(8)?,
            convidado_ate: row.get(9)?,
        })
    }
}

pub fn profile(conn: &Connection, id: &str) -> rusqlite::Result<Profile> {
    conn.query_row(
        &format!(
            "SELECT {PROFILE_FIELDS} FROM usuarios u WHERE u.id = ?1 AND u.removido_em IS NULL"
        ),
        [id],
        Profile::from_row,
    )
}

#[derive(Serialize)]
pub struct Session {
    pub sessao: String,
    usuario: Profile,
}

/// The web app (`/app/`) keeps its session in this cookie, out of reach of page scripts.
pub const COOKIE: &str = "stackcall_sessao";
/// Header the web app sends on every write when it authenticates by cookie.
pub const WEB_HEADER: &str = "x-stackcall-web";

fn cookie_pairs(parts: &Parts) -> impl Iterator<Item = (&str, &str)> {
    parts
        .headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(';'))
        .filter_map(|pair| pair.trim().split_once('='))
}

fn session_cookie(parts: &Parts) -> Option<String> {
    cookie_pairs(parts)
        .find(|(name, value)| *name == COOKIE && is_hex(value, 64))
        .map(|(_, value)| value.to_owned())
}

fn cookie_header(token: &str, deadline: Option<i64>) -> HeaderValue {
    let max_age = deadline.map_or(SESSION_IDLE_AGE, |deadline| {
        (deadline - unix_now()).clamp(0, SESSION_IDLE_AGE)
    });
    HeaderValue::from_str(&format!(
        "{COOKIE}={token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age={max_age}"
    ))
    .expect("hex session and bounded max-age")
}

pub(super) struct CookieUse {
    session_id: String,
    token: String,
}

impl User {
    pub(super) fn cookie_use(&self, parts: &Parts) -> Option<CookieUse> {
        self.used_cookie
            .then(|| session_cookie(parts))
            .flatten()
            .map(|token| CookieUse {
                session_id: self.session_id.clone(),
                token,
            })
    }
}

pub(super) async fn renew_cookie(
    config: Arc<Config>,
    cookie: CookieUse,
) -> Result<Option<HeaderValue>, StatusCode> {
    db::run(config, move |conn| {
        let deadline: Option<Option<i64>> = conn.query_row(
            &format!("UPDATE sessoes AS s SET cookie_renovado_em = unixepoch()
                      WHERE s.id = :id AND s.cookie_renovado_em <= unixepoch() - 86400 AND {SESSION_FRESH}
                        AND EXISTS (SELECT 1 FROM usuarios u WHERE u.id = s.usuario_id AND {ACCOUNT_ACTIVE})
                      RETURNING (SELECT convidado_ate FROM usuarios WHERE id = usuario_id)"),
            named_params! {":id": cookie.session_id, ":idle_age": SESSION_IDLE_AGE},
            |row| row.get(0),
        ).optional().map_err(db::internal)?;
        Ok(deadline.map(|deadline| cookie_header(&cookie.token, deadline)))
    }).await
}

/// Desktop apps get the token in the body (they keep it in the system vault); the browser gets
/// an HttpOnly cookie instead and never sees the token.
pub fn deliver(
    status: StatusCode,
    session: Session,
    web: bool,
    invite: Option<(String, Option<String>)>,
) -> Response {
    let deadline = session.usuario.convidado_ate;
    let mut body = json!({"usuario": session.usuario});
    if let Some((server, room)) = invite {
        body["servidor_id"] = json!(server);
        body["sala_id"] = json!(room);
    }
    if !web {
        body["sessao"] = json!(session.sessao);
        return (status, Json(body)).into_response();
    }
    let cookie = cookie_header(&session.sessao, deadline);
    (status, [(header::SET_COOKIE, cookie)], Json(body)).into_response()
}

pub fn issue_session(conn: &Connection, user: &str, device: &str) -> rusqlite::Result<Session> {
    let sessao = token();
    let usuario = profile(conn, user)?;
    conn.execute(
        &format!("DELETE FROM sessoes AS s WHERE NOT ({SESSION_FRESH})"),
        named_params! {":idle_age": SESSION_IDLE_AGE},
    )?;
    conn.execute(
        "INSERT INTO sessoes (id, usuario_id, token_hash, nome_aparelho, criado_em, ultimo_uso, cookie_renovado_em)
         VALUES (?1, ?2, ?3, ?4, unixepoch(), unixepoch(), unixepoch())",
        params![id(), user, hash(&sessao), device],
    )?;
    Ok(Session { sessao, usuario })
}

async fn me(
    State(config): State<Arc<Config>>,
    user: User,
) -> Result<Json<conta::MyProfile>, StatusCode> {
    db::run(config, move |conn| {
        user.ensure_active(conn)?;
        conta::my_profile(conn, &user.id)
            .map(Json)
            .map_err(db::internal)
    })
    .await
}

#[derive(Serialize)]
struct Device {
    id: String,
    nome_aparelho: String,
    criado_em: i64,
    ultimo_uso: i64,
    atual: bool,
}

async fn list_devices(
    State(config): State<Arc<Config>>,
    user: User,
) -> Result<Json<Vec<Device>>, StatusCode> {
    db::run(config, move |conn| {
        user.ensure_active(conn)?;
        devices(conn, &user).map(Json)
    })
    .await
}

fn devices(conn: &Connection, user: &User) -> Result<Vec<Device>, StatusCode> {
    let mut query = conn
        .prepare(&format!(
            "SELECT s.id, s.nome_aparelho, s.criado_em, s.ultimo_uso, s.id = :current
             FROM sessoes s WHERE s.usuario_id = :user AND {SESSION_FRESH}
             ORDER BY s.ultimo_uso DESC, s.id",
        ))
        .map_err(db::internal)?;
    query.query_map(
            named_params! {":current": user.session_id, ":user": user.id, ":idle_age": SESSION_IDLE_AGE},
            |row| Ok(Device {
                id: row.get(0)?,
                nome_aparelho: row.get(1)?,
                criado_em: row.get(2)?,
                ultimo_uso: row.get(3)?,
                atual: row.get(4)?,
            }),
    ).map_err(db::internal)?.collect::<rusqlite::Result<Vec<_>>>().map_err(db::internal)
}

async fn remove_device(
    State(config): State<Arc<Config>>,
    user: User,
    Path(id): Path<String>,
) -> Result<StatusCode, StatusCode> {
    if !is_hex(&id, 32) {
        return Err(StatusCode::NOT_FOUND);
    }
    db::run(config, move |conn| {
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db::internal)?;
        user.ensure_active(&tx)?;
        if id == user.session_id {
            return Err(StatusCode::CONFLICT);
        }
        let changed = tx
            .execute(
                "DELETE FROM sessoes WHERE id = ?1 AND usuario_id = ?2",
                params![id, user.id],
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

async fn logout(State(config): State<Arc<Config>>, user: User) -> Result<Response, StatusCode> {
    db::run(config, move |conn| {
        conn.execute(
            "DELETE FROM sessoes WHERE token_hash = ?1",
            [user.token_hash],
        )
        .map_err(db::internal)?;
        Ok(clear_session_cookie())
    })
    .await
}

fn clear_session_cookie() -> Response {
    let clear = format!("{COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0");
    (StatusCode::NO_CONTENT, [(header::SET_COOKIE, clear)]).into_response()
}

#[derive(Serialize)]
struct DeviceLink {
    codigo: String,
    url: String,
    expira_em: i64,
}

fn create_device_link(
    conn: &Connection,
    public_url: &url::Url,
    user_id: &str,
    source_session: Option<&str>,
) -> rusqlite::Result<DeviceLink> {
    conn.execute(
        "DELETE FROM logins_aparelho WHERE expira_em <= unixepoch()",
        [],
    )?;
    let codigo = token();
    let expira_em = conn.query_row(
        "INSERT INTO logins_aparelho (id, usuario_id, codigo_hash, expira_em, sessao_origem_id)
         VALUES (?1, ?2, ?3, min(
            unixepoch() + 600,
            COALESCE((SELECT convidado_ate FROM usuarios WHERE id = ?2), unixepoch() + 600)
         ), ?4) RETURNING expira_em",
        params![id(), user_id, hash(&codigo), source_session],
        |row| row.get(0),
    )?;
    let mut url = url::Url::parse("stackcall://aparelho").expect("valid deep link");
    url.query_pairs_mut()
        .append_pair("servidor", &public_url.origin().ascii_serialization())
        .append_pair("codigo", &codigo);
    Ok(DeviceLink {
        codigo,
        url: url.into(),
        expira_em,
    })
}

async fn link(
    State(config): State<Arc<Config>>,
    user: User,
) -> Result<(StatusCode, Json<DeviceLink>), StatusCode> {
    let public_url = config.public_url.clone();
    db::run(config, move |conn| {
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db::internal)?;
        user.ensure_active(&tx)?;
        let link = create_device_link(&tx, &public_url, &user.id, Some(&user.session_id))
            .map_err(db::internal)?;
        tx.commit().map_err(db::internal)?;
        Ok((StatusCode::CREATED, Json(link)))
    })
    .await
}

pub fn recover_device(
    conn: &mut Connection,
    public_url: &url::Url,
    user_id: &str,
) -> rusqlite::Result<Option<String>> {
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let eligible = tx.query_row(
        "SELECT EXISTS (
            SELECT 1 FROM usuarios WHERE id = ?1 AND removido_em IS NULL AND convidado_ate IS NULL
        )",
        [user_id],
        |row| row.get::<_, bool>(0),
    )?;
    if !eligible {
        return Ok(None);
    }
    let link = create_device_link(&tx, public_url, user_id, None)?;
    tx.commit()?;
    Ok(Some(link.url))
}

#[derive(Deserialize)]
struct DeviceLogin {
    codigo: String,
    aparelho: String,
    #[serde(default)]
    web: bool,
}

async fn exchange(
    State(config): State<Arc<Config>>,
    Json(input): Json<DeviceLogin>,
) -> Result<Response, StatusCode> {
    let web = input.web;
    let name = device(input.aparelho)?;
    if !is_hex(&input.codigo, 64) {
        return Err(StatusCode::UNAUTHORIZED);
    }
    db::run(config, move |conn| {
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db::internal)?;
        let user: String = tx
            .query_row(
                &format!("UPDATE logins_aparelho AS l SET usado = 1
             WHERE l.codigo_hash = :hash AND NOT l.usado AND l.expira_em > unixepoch()
                 AND EXISTS (
                     SELECT 1 FROM usuarios u WHERE u.id = l.usuario_id AND {ACCOUNT_ACTIVE}
                       AND ((l.sessao_origem_id IS NULL AND u.convidado_ate IS NULL)
                            OR EXISTS (
                                SELECT 1 FROM sessoes s
                                WHERE s.id = l.sessao_origem_id AND s.usuario_id = u.id AND {SESSION_FRESH}
                            ))
                 )
             RETURNING usuario_id"),
                named_params! {":hash": hash(&input.codigo), ":idle_age": SESSION_IDLE_AGE},
                |row| row.get(0),
            )
            .optional()
            .map_err(db::internal)?
            .ok_or(StatusCode::UNAUTHORIZED)?;
        let session = issue_session(&tx, &user, &name).map_err(db::internal)?;
        tx.commit().map_err(db::internal)?;
        Ok(deliver(StatusCode::OK, session, web, None))
    })
    .await
}
