use super::{
    ACCOUNT_ACTIVE, User,
    conta::{Error, valid_login, web_write},
    deliver, device, issue_session,
    limites::Ip,
    token,
};
use crate::{Config, db};
use argon2::{
    Algorithm, Argon2, Params, Version,
    password_hash::{PasswordHash, PasswordHasher, PasswordVerifier, SaltString},
};
use axum::{
    Json, Router,
    extract::State,
    http::{HeaderMap, StatusCode},
    response::Response,
    routing::{post, put},
};
use rusqlite::{OptionalExtension, TransactionBehavior, params};
use serde::Deserialize;
use std::sync::{Arc, OnceLock};

const MAX_PASSWORD_BYTES: usize = 1024;

fn argon2() -> Argon2<'static> {
    Argon2::new(
        Algorithm::Argon2id,
        Version::V0x13,
        Params::new(19_456, 2, 1, None).expect("OWASP Argon2id parameters"),
    )
}

fn hash_password(password: &str) -> Result<String, StatusCode> {
    let salt = SaltString::encode_b64(&rand::random::<[u8; 16]>()).map_err(db::internal)?;
    argon2()
        .hash_password(password.as_bytes(), &salt)
        .map(|hash| hash.to_string())
        .map_err(db::internal)
}

pub(super) fn dummy_hash() -> &'static str {
    static DUMMY: OnceLock<String> = OnceLock::new();
    DUMMY.get_or_init(|| hash_password(&token()).expect("Argon2id with valid startup parameters"))
}

pub(super) fn matches(password: &str, stored: Option<&str>) -> bool {
    let phc = stored.and_then(|stored| PasswordHash::new(stored).ok());
    let dummy = PasswordHash::new(dummy_hash()).expect("generated PHC");
    let supplied = if password.len() <= MAX_PASSWORD_BYTES {
        password
    } else {
        ""
    };
    let matches = argon2()
        .verify_password(supplied.as_bytes(), phc.as_ref().unwrap_or(&dummy))
        .is_ok();
    matches && phc.is_some() && password.len() <= MAX_PASSWORD_BYTES
}

pub(super) fn validate_new(password: &str) -> Result<(), StatusCode> {
    if password.len() <= MAX_PASSWORD_BYTES && password.chars().count() >= 10 {
        Ok(())
    } else {
        Err(StatusCode::BAD_REQUEST)
    }
}

pub(super) async fn work<T: Send + 'static>(
    config: &Config,
    job: impl FnOnce() -> T + Send + 'static,
) -> Result<T, Error> {
    let permit = config
        .accounts
        .password_work
        .clone()
        .try_acquire_owned()
        .map_err(|_| Error::retry(1))?;
    Ok(tokio::task::spawn_blocking(move || {
        let _permit = permit;
        job()
    })
    .await
    .map_err(db::internal)?)
}

pub(super) async fn prepare(config: &Config, new: String) -> Result<String, Error> {
    validate_new(&new)?;
    Ok(work(config, move || hash_password(&new)).await??)
}

pub(super) fn routes() -> Router<Arc<Config>> {
    Router::new()
        .route("/api/conta/senha", put(set).delete(remove))
        .route("/api/entrar/senha", post(login))
}

#[derive(Deserialize)]
struct Login {
    login: String,
    senha: String,
    aparelho: String,
    #[serde(default)]
    web: bool,
}

fn invalid_login() -> Error {
    Error::new(StatusCode::UNAUTHORIZED, "Usuário ou senha inválidos")
}

async fn login(
    State(config): State<Arc<Config>>,
    Ip(ip): Ip,
    headers: HeaderMap,
    Json(input): Json<Login>,
) -> Result<Response, Error> {
    web_write(&config, &headers, input.web)?;
    let login = input.login.trim().to_ascii_lowercase();
    let key = if valid_login(&login) {
        login.clone()
    } else {
        "!invalido".to_owned()
    };
    config.accounts.logins.admit(ip, Some(&key))?;
    let lookup = key.clone();
    let credentials = db::run(config.clone(), move |conn| {
        conn.query_row(
            &format!("SELECT id, senha_hash FROM usuarios u WHERE login = ?1 AND convidado_ate IS NULL AND {ACCOUNT_ACTIVE}"),
            [lookup],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?)),
        ).optional().map_err(db::internal)
    }).await?;
    let actual = credentials.as_ref().and_then(|(_, hash)| hash.clone());
    if !work(&config, move || matches(&input.senha, actual.as_deref())).await? {
        return Err(invalid_login());
    }
    let (id, hash) = credentials.ok_or_else(invalid_login)?;
    let name = device(input.aparelho)?;
    let session = db::run(config.clone(), move |conn| {
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate).map_err(db::internal)?;
        let still_valid = tx.query_row(
            &format!("SELECT EXISTS(SELECT 1 FROM usuarios u WHERE id = ?1 AND login = ?2 AND senha_hash = ?3 AND convidado_ate IS NULL AND {ACCOUNT_ACTIVE})"),
            params![id, login, hash], |row| row.get::<_, bool>(0),
        ).map_err(db::internal)?;
        if !still_valid { return Err(StatusCode::UNAUTHORIZED); }
        let session = issue_session(&tx, &id, &name).map_err(db::internal)?;
        tx.commit().map_err(db::internal)?;
        Ok(session)
    }).await.map_err(|status| if status == StatusCode::UNAUTHORIZED { invalid_login() } else { status.into() })?;
    config.accounts.logins.success(&key);
    Ok(deliver(StatusCode::OK, session, input.web, None))
}

#[derive(Deserialize)]
struct Change {
    atual: Option<String>,
    nova: String,
}

#[derive(Deserialize)]
struct Remove {
    atual: String,
}

async fn set(
    State(config): State<Arc<Config>>,
    user: User,
    Json(input): Json<Change>,
) -> Result<StatusCode, Error> {
    validate_new(&input.nova)?;
    change(config, user, input.atual, Some(input.nova)).await
}

async fn remove(
    State(config): State<Arc<Config>>,
    user: User,
    Json(input): Json<Remove>,
) -> Result<StatusCode, Error> {
    change(config, user, Some(input.atual), None).await
}

async fn change(
    config: Arc<Config>,
    user: User,
    current: Option<String>,
    new: Option<String>,
) -> Result<StatusCode, Error> {
    user.not_guest()?;
    let actor = user.clone();
    let old = db::run(config.clone(), move |conn| {
        actor.ensure_active(conn)?;
        conn.query_row(
            "SELECT senha_hash FROM usuarios WHERE id = ?1",
            [&actor.id],
            |row| row.get::<_, Option<String>>(0),
        )
        .map_err(db::internal)
    })
    .await?;
    let effective = old.clone();
    let replacement = work(&config, move || {
        if (effective.is_some() || new.is_none())
            && !matches(current.as_deref().unwrap_or(""), effective.as_deref())
        {
            return Err(StatusCode::FORBIDDEN);
        }
        new.as_deref().map(hash_password).transpose()
    })
    .await?
    .map_err(|status| {
        if status == StatusCode::FORBIDDEN {
            Error::new(status, "Senha atual incorreta")
        } else {
            status.into()
        }
    })?;
    Ok(db::run(config, move |conn| {
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate).map_err(db::internal)?;
        user.ensure_active(&tx)?;
        let changed = tx.execute(
            "UPDATE usuarios SET senha_hash = ?1 WHERE id = ?2 AND senha_hash IS ?3 AND convidado_ate IS NULL
             AND ((?1 IS NOT NULL AND login IS NOT NULL) OR (?1 IS NULL AND EXISTS (SELECT 1 FROM passkeys WHERE usuario_id = ?2)))",
            params![replacement, user.id, old],
        ).map_err(db::internal)?;
        if changed == 0 { return Err(StatusCode::CONFLICT); }
        tx.commit().map_err(db::internal)?;
        Ok(StatusCode::NO_CONTENT)
    }).await?)
}
