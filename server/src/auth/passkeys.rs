use super::{
    User,
    conta::{Error, login_conflict, web_write},
    deliver, device, hash, id, is_hex, issue_session,
    limites::Ip,
    recuperacao, token,
};
use crate::{Config, db};
use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, Path, State},
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
    routing::{delete, get, post},
};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::time::Instant;
use webauthn_rs::prelude::{
    Credential, CredentialID, DiscoverableAuthentication, Passkey, PasskeyAuthentication,
    PasskeyRegistration, PublicKeyCredential, RegisterPublicKeyCredential, Uuid, Webauthn,
    WebauthnBuilder,
};

const COOKIE: &str = "__Host-stackcall_cerimonia";
const TTL: Duration = Duration::from_secs(120);
const MAX_PENDING: usize = 1024;
const MAX_BODY: usize = 32 * 1024;

#[derive(Default)]
pub(super) struct Ceremonies(Mutex<HashMap<[u8; 32], Pending>>);

struct Pending {
    deadline: Instant,
    ceremony: Ceremony,
}

#[derive(PartialEq, Eq)]
enum Binding {
    Session(String),
    Recovery([u8; 32], String),
}

enum Ceremony {
    Login(DiscoverableAuthentication),
    Registration(Binding, PasskeyRegistration),
    DeleteAccount {
        session: String,
        account: String,
        state: PasskeyAuthentication,
    },
}

fn cookie_key(headers: &HeaderMap) -> Option<[u8; 32]> {
    let mut cookies = headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(';'))
        .filter_map(|pair| pair.trim().split_once('='))
        .filter(|(name, _)| *name == COOKIE);
    let (_, value) = cookies.next()?;
    (cookies.next().is_none() && is_hex(value, 64)).then(|| hash(value))
}

impl Ceremonies {
    fn start(
        &self,
        headers: &HeaderMap,
        options: Value,
        ceremony: Ceremony,
    ) -> Result<Response, Error> {
        let mut pending = self.0.lock().map_err(db::internal)?;
        let now = Instant::now();
        pending.retain(|_, entry| entry.deadline > now);
        if let Some(key) = cookie_key(headers) {
            pending.remove(&key);
        }
        if pending.len() >= MAX_PENDING {
            return Err(Error::retry(120));
        }
        let nonce = token();
        pending.insert(
            hash(&nonce),
            Pending {
                deadline: now + TTL,
                ceremony,
            },
        );
        let cookie = format!(
            "{COOKIE}={nonce}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age={}",
            TTL.as_secs()
        );
        Ok(([(header::SET_COOKIE, cookie)], Json(options)).into_response())
    }

    fn take(&self, headers: &HeaderMap) -> Result<Ceremony, StatusCode> {
        let key = cookie_key(headers).ok_or(StatusCode::UNAUTHORIZED)?;
        self.0
            .lock()
            .map_err(db::internal)?
            .remove(&key)
            .filter(|entry| entry.deadline > Instant::now())
            .map(|entry| entry.ceremony)
            .ok_or(StatusCode::UNAUTHORIZED)
    }
}

pub(super) fn routes() -> Router<Arc<Config>> {
    Router::new()
        .route("/api/conta/passkeys/opcoes", post(registration_options))
        .route(
            "/api/conta/passkeys",
            get(list).merge(post(register).layer(DefaultBodyLimit::max(MAX_BODY))),
        )
        .route("/api/conta/passkeys/{id}", delete(remove))
        .route("/api/entrar/passkey/opcoes", post(login_options))
        .route(
            "/api/entrar/passkey",
            post(login).layer(DefaultBodyLimit::max(MAX_BODY)),
        )
        .route(
            "/api/recuperacoes/{codigo}/passkey/opcoes",
            post(recovery_options),
        )
        .route(
            "/api/recuperacoes/{codigo}/passkey",
            post(recover).layer(DefaultBodyLimit::max(MAX_BODY)),
        )
}

fn webauthn(config: &Config, headers: &HeaderMap) -> Result<Webauthn, Error> {
    web_write(config, headers, true)?;
    let rp = config
        .public_url
        .domain()
        .ok_or(StatusCode::SERVICE_UNAVAILABLE)?;
    if config.public_url.scheme() != "https" && rp != "localhost" {
        return Err(StatusCode::SERVICE_UNAVAILABLE.into());
    }
    WebauthnBuilder::new(rp, &config.public_url)
        .and_then(|builder| builder.rp_name("Stackcall").timeout(TTL).build())
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE.into())
}

fn registration(
    config: &Config,
    headers: &HeaderMap,
    rp: Webauthn,
    user_id: &str,
    name: &str,
    binding: Binding,
    excluded: Vec<CredentialID>,
) -> Result<Response, Error> {
    let user = Uuid::parse_str(user_id).map_err(db::internal)?;
    let (options, state) = rp
        .start_passkey_registration(user, name, name, Some(excluded))
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    let mut options = serde_json::to_value(options).map_err(db::internal)?;
    options["publicKey"]["authenticatorSelection"]["residentKey"] = json!("required");
    options["publicKey"]["authenticatorSelection"]["requireResidentKey"] = json!(true);
    config
        .accounts
        .ceremonies
        .start(headers, options, Ceremony::Registration(binding, state))
}

async fn registration_options(
    State(config): State<Arc<Config>>,
    user: User,
    headers: HeaderMap,
) -> Result<Response, Error> {
    user.not_guest()?;
    let rp = webauthn(&config, &headers)?;
    let binding = Binding::Session(user.session_id.clone());
    let user_id = user.id.clone();
    let (name, excluded) = db::run(config.clone(), move |conn| {
        user.ensure_active(conn)?;
        let name = conn
            .query_row(
                "SELECT nome FROM usuarios WHERE id = ?1",
                [&user.id],
                |row| row.get::<_, String>(0),
            )
            .map_err(db::internal)?;
        let mut stmt = conn
            .prepare("SELECT credential_id FROM passkeys WHERE usuario_id = ?1")
            .map_err(db::internal)?;
        let excluded = stmt
            .query_map([&user.id], |row| row.get::<_, CredentialID>(0))
            .map_err(db::internal)?
            .collect::<rusqlite::Result<_>>()
            .map_err(db::internal)?;
        Ok((name, excluded))
    })
    .await?;
    registration(&config, &headers, rp, &user_id, &name, binding, excluded)
}

fn finish_registration(
    config: &Config,
    headers: &HeaderMap,
    rp: Webauthn,
    expected: Binding,
    value: Value,
) -> Result<Passkey, Error> {
    let Ceremony::Registration(binding, state) = config.accounts.ceremonies.take(headers)? else {
        return Err(StatusCode::UNAUTHORIZED.into());
    };
    if binding != expected {
        return Err(StatusCode::UNAUTHORIZED.into());
    }
    if value
        .pointer("/clientExtensionResults/credProps/rk")
        .and_then(Value::as_bool)
        == Some(false)
    {
        return Err(StatusCode::BAD_REQUEST.into());
    }
    let credential: RegisterPublicKeyCredential =
        serde_json::from_value(value).map_err(|_| StatusCode::BAD_REQUEST)?;
    rp.finish_passkey_registration(&credential, &state)
        .map_err(|_| StatusCode::BAD_REQUEST.into())
}

fn save(
    conn: &Connection,
    passkey: Passkey,
    user_id: &str,
    name: &str,
) -> Result<String, StatusCode> {
    let key_id = id();
    let public = serde_json::to_vec(&passkey).map_err(db::internal)?;
    let credential = Credential::from(passkey);
    conn.execute(
        "INSERT INTO passkeys (id, usuario_id, credential_id, chave_publica, contador, nome)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![
            key_id,
            user_id,
            credential.cred_id.as_slice(),
            public,
            credential.counter,
            name
        ],
    )
    .map_err(login_conflict)?;
    Ok(key_id)
}

#[derive(Deserialize)]
struct Registration {
    credencial: Value,
    nome: String,
}

async fn register(
    State(config): State<Arc<Config>>,
    user: User,
    headers: HeaderMap,
    Json(input): Json<Registration>,
) -> Result<Response, Error> {
    user.not_guest()?;
    let rp = webauthn(&config, &headers)?;
    let name = device(input.nome)?;
    let passkey = finish_registration(
        &config,
        &headers,
        rp,
        Binding::Session(user.session_id.clone()),
        input.credencial,
    )?;
    let key_id = db::run(config, move |conn| {
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db::internal)?;
        user.ensure_active(&tx)?;
        let key_id = save(&tx, passkey, &user.id, &name)?;
        tx.commit().map_err(db::internal)?;
        Ok(key_id)
    })
    .await?;
    Ok((StatusCode::CREATED, Json(json!({"id": key_id}))).into_response())
}

#[derive(Serialize)]
struct Key {
    id: String,
    nome: String,
    criado_em: i64,
    ultimo_uso: Option<i64>,
}

async fn list(State(config): State<Arc<Config>>, user: User) -> Result<Json<Vec<Key>>, Error> {
    user.not_guest()?;
    Ok(db::run(config, move |conn| {
        user.ensure_active(conn)?;
        let mut stmt = conn
            .prepare(
                "SELECT id, nome, criado_em, ultimo_uso FROM passkeys
            WHERE usuario_id = ?1 ORDER BY criado_em, id",
            )
            .map_err(db::internal)?;
        let keys = stmt
            .query_map([user.id], |row| {
                Ok(Key {
                    id: row.get(0)?,
                    nome: row.get(1)?,
                    criado_em: row.get(2)?,
                    ultimo_uso: row.get(3)?,
                })
            })
            .map_err(db::internal)?
            .collect::<rusqlite::Result<_>>()
            .map_err(db::internal)?;
        Ok(Json(keys))
    })
    .await?)
}

async fn remove(
    State(config): State<Arc<Config>>,
    user: User,
    Path(key_id): Path<String>,
) -> Result<StatusCode, Error> {
    user.not_guest()?;
    if !is_hex(&key_id, 32) {
        return Err(StatusCode::NOT_FOUND.into());
    }
    Ok(db::run(config, move |conn| {
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db::internal)?;
        user.ensure_active(&tx)?;
        let removed = tx
            .execute(
                "DELETE FROM passkeys WHERE id = ?1 AND usuario_id = ?2",
                params![key_id, user.id],
            )
            .map_err(db::internal)?;
        if removed == 0 {
            return Err(StatusCode::NOT_FOUND);
        }
        let has_method: bool = tx
            .query_row(
                "SELECT (login IS NOT NULL AND senha_hash IS NOT NULL) OR
                    EXISTS (SELECT 1 FROM passkeys WHERE usuario_id = ?1)
             FROM usuarios WHERE id = ?1",
                [&user.id],
                |row| row.get(0),
            )
            .map_err(db::internal)?;
        if !has_method {
            return Err(StatusCode::CONFLICT);
        }
        tx.commit().map_err(db::internal)?;
        Ok(StatusCode::NO_CONTENT)
    })
    .await?)
}

async fn login_options(
    State(config): State<Arc<Config>>,
    Ip(ip): Ip,
    headers: HeaderMap,
) -> Result<Response, Error> {
    let rp = webauthn(&config, &headers)?;
    config.accounts.logins.admit(ip, None)?;
    let (mut options, state) = rp
        .start_discoverable_authentication()
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    options.mediation = None;
    let options = serde_json::to_value(options).map_err(db::internal)?;
    config
        .accounts
        .ceremonies
        .start(&headers, options, Ceremony::Login(state))
}

#[derive(Deserialize)]
struct SignIn {
    credencial: Value,
    aparelho: String,
    #[serde(default)]
    web: bool,
}

fn accepts_counter(old: u32, new: u32) -> bool {
    (old == 0 && new == 0) || new > old
}

pub(super) async fn deletion_options(
    config: Arc<Config>,
    user: User,
    headers: &HeaderMap,
) -> Result<Response, Error> {
    let rp = webauthn(&config, headers)?;
    let session = user.session_id.clone();
    let account = user.id.clone();
    let keys = db::run(config.clone(), move |conn| {
        user.ensure_active(conn)?;
        let mut query = conn
            .prepare("SELECT chave_publica FROM passkeys WHERE usuario_id = ?1")
            .map_err(db::internal)?;
        let stored = query
            .query_map([user.id], |row| row.get::<_, Vec<u8>>(0))
            .map_err(db::internal)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(db::internal)?;
        stored
            .into_iter()
            .map(|key| serde_json::from_slice::<Passkey>(&key).map_err(db::internal))
            .collect::<Result<Vec<_>, _>>()
    })
    .await?;
    if keys.is_empty() {
        return Err(Error::new(
            StatusCode::CONFLICT,
            "Cadastre uma passkey para usar este método",
        )
        .with_code("passkey_indisponivel"));
    }
    let (options, state) = rp
        .start_passkey_authentication(&keys)
        .map_err(db::internal)?;
    let options = serde_json::to_value(options).map_err(db::internal)?;
    config.accounts.ceremonies.start(
        headers,
        options,
        Ceremony::DeleteAccount {
            session,
            account,
            state,
        },
    )
}

pub(super) struct DeletionProof {
    credential: Vec<u8>,
    counter: u32,
    public: Vec<u8>,
}

impl DeletionProof {
    pub(super) fn is_current(&self, conn: &Connection, user: &str) -> Result<bool, StatusCode> {
        conn.query_row(
            "SELECT EXISTS (SELECT 1 FROM passkeys WHERE usuario_id = ?1 AND credential_id = ?2
              AND contador = ?3 AND chave_publica = ?4)",
            params![user, self.credential, self.counter, self.public],
            |row| row.get(0),
        )
        .map_err(db::internal)
    }
}

pub(super) async fn confirm_deletion(
    config: Arc<Config>,
    user: &User,
    headers: &HeaderMap,
    value: Value,
) -> Result<DeletionProof, Error> {
    let rp = webauthn(&config, headers)?;
    let invalid = StatusCode::FORBIDDEN;
    let ceremony = config.accounts.ceremonies.take(headers).map_err(|status| {
        if status == StatusCode::UNAUTHORIZED {
            invalid
        } else {
            status
        }
    })?;
    let Ceremony::DeleteAccount {
        session,
        account,
        state,
    } = ceremony
    else {
        return Err(invalid.into());
    };
    if session != user.session_id || account != user.id {
        return Err(invalid.into());
    }
    let credential: PublicKeyCredential = serde_json::from_value(value).map_err(|_| invalid)?;
    let credential_id = credential.get_credential_id().to_vec();
    let lookup = credential_id.clone();
    let (counter, public): (u32, Vec<u8>) = db::run(config, move |conn| {
        conn.query_row("SELECT contador, chave_publica FROM passkeys WHERE usuario_id = ?1 AND credential_id = ?2",
            params![account, lookup], |row| Ok((row.get(0)?, row.get(1)?)))
            .optional().map_err(db::internal)?.ok_or(invalid)
    }).await?;
    let result = rp
        .finish_passkey_authentication(&credential, &state)
        .map_err(|_| invalid)?;
    if !result.user_verified() || !accepts_counter(counter, result.counter()) {
        return Err(invalid.into());
    }
    Ok(DeletionProof {
        credential: credential_id,
        counter,
        public,
    })
}

async fn login(
    State(config): State<Arc<Config>>,
    Ip(ip): Ip,
    headers: HeaderMap,
    Json(input): Json<SignIn>,
) -> Result<Response, Error> {
    let rp = webauthn(&config, &headers)?;
    config.accounts.logins.admit(ip, None)?;
    let invalid = StatusCode::UNAUTHORIZED;
    let Ceremony::Login(state) = config.accounts.ceremonies.take(&headers)? else {
        return Err(invalid.into());
    };
    let name = device(input.aparelho)?;
    let credential: PublicKeyCredential =
        serde_json::from_value(input.credencial).map_err(|_| invalid)?;
    let (user_id, credential_id) = rp
        .identify_discoverable_authentication(&credential)
        .map_err(|_| invalid)?;
    let user_id = user_id.simple().to_string();
    let lookup_user = user_id.clone();
    let credential_id = credential_id.to_vec();
    let (key_id, old_counter, old_public): (String, u32, Vec<u8>) =
        db::run(config.clone(), move |conn| {
            conn.query_row(
                "SELECT p.id, p.contador, p.chave_publica FROM passkeys p
            JOIN usuarios u ON u.id = p.usuario_id WHERE p.usuario_id = ?1 AND p.credential_id = ?2
              AND u.removido_em IS NULL AND u.convidado_ate IS NULL",
                params![lookup_user, credential_id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()
            .map_err(db::internal)?
            .ok_or(invalid)
        })
        .await?;
    let mut passkey: Passkey =
        serde_json::from_slice(&old_public).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    let result = rp
        .finish_discoverable_authentication_v2(&credential, state, &passkey)
        .map_err(|_| invalid)?;
    let counter = result.counter();
    if !result.user_verified()
        || !accepts_counter(old_counter, counter)
        || passkey.update_credential(&result).is_none()
    {
        return Err(invalid.into());
    }
    let public = serde_json::to_vec(&passkey).map_err(db::internal)?;
    let session = db::run(config, move |conn| {
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate).map_err(db::internal)?;
        let changed = tx.execute(
            "UPDATE passkeys SET contador = ?1, chave_publica = ?2, ultimo_uso = unixepoch()
             WHERE id = ?3 AND usuario_id = ?4 AND contador = ?5 AND chave_publica = ?6
               AND EXISTS (SELECT 1 FROM usuarios WHERE id = ?4 AND removido_em IS NULL AND convidado_ate IS NULL)",
            params![counter, public, key_id, user_id, old_counter, old_public],
        ).map_err(db::internal)?;
        if changed == 0 { return Err(invalid); }
        let session = issue_session(&tx, &user_id, &name).map_err(db::internal)?;
        tx.commit().map_err(db::internal)?;
        Ok(session)
    }).await?;
    Ok(deliver(StatusCode::OK, session, input.web, None))
}

async fn recovery_options(
    State(config): State<Arc<Config>>,
    Ip(ip): Ip,
    Path(code): Path<String>,
    headers: HeaderMap,
) -> Result<Response, Error> {
    crate::allow(&config.accounts.recoveries, ip, 30)?;
    let expected = recuperacao::key(&code)?;
    let recovery = db::run(config.clone(), move |conn| {
        recuperacao::eligible(conn, &expected)
    })
    .await?;
    let rp = webauthn(&config, &headers)?;
    let binding = Binding::Recovery(expected, recovery.user_id.clone());
    registration(
        &config,
        &headers,
        rp,
        &recovery.user_id,
        &recovery.nome,
        binding,
        Vec::new(),
    )
}

async fn recover(
    State(config): State<Arc<Config>>,
    Ip(ip): Ip,
    Path(code): Path<String>,
    headers: HeaderMap,
    Json(input): Json<SignIn>,
) -> Result<Response, Error> {
    crate::allow(&config.accounts.recoveries, ip, 30)?;
    let expected = recuperacao::key(&code)?;
    let recovery = db::run(config.clone(), move |conn| {
        recuperacao::eligible(conn, &expected)
    })
    .await?;
    let rp = webauthn(&config, &headers)?;
    let name = device(input.aparelho)?;
    let binding = Binding::Recovery(expected, recovery.user_id.clone());
    let passkey = finish_registration(&config, &headers, rp, binding, input.credencial)?;
    recuperacao::finish(
        config,
        expected,
        recovery.user_id,
        name.clone(),
        input.web,
        move |conn, recovery| {
            save(conn, passkey, &recovery.user_id, &name)?;
            Ok(())
        },
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::accepts_counter;

    #[test]
    fn supports_counterless_passkeys_and_rejects_counter_regression() {
        assert!(accepts_counter(0, 0));
        assert!(accepts_counter(0, 1));
        assert!(accepts_counter(1, 2));
        assert!(!accepts_counter(1, 1));
        assert!(!accepts_counter(3, 1));
        assert!(!accepts_counter(1, 0));
    }
}
