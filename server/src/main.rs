#[cfg(test)]
mod api_tests;
mod auth;
mod boras;
mod communities;
mod db;
mod invites;
mod livekit;
mod moderation;
mod people;
mod pokes;
mod profile;
mod push;
mod rooms;
mod sleep;
mod upload;
mod web;

use axum::{
    Json, Router,
    extract::{ConnectInfo, DefaultBodyLimit, FromRequestParts, Request, State},
    http::{HeaderMap, HeaderValue, Method, StatusCode, header},
    middleware::{self, Next},
    response::Response,
    routing::get,
};
use serde_json::json;
use std::{
    collections::{HashMap, VecDeque},
    env,
    io::IsTerminal,
    net::{IpAddr, SocketAddr},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tower_http::cors::CorsLayer;
use url::Url;

const MIN_APP_VERSION: &str = "0.3.0";
const WINDOW: Duration = Duration::from_secs(60);
const RATE_LIMIT_CAPACITY: usize = 4096;
const APP_ORIGINS: [&str; 4] = [
    "http://tauri.localhost",
    "https://tauri.localhost",
    "tauri://localhost",
    "http://127.0.0.1:1420",
];

#[derive(Default)]
struct Attempts {
    counts: HashMap<RateKey, u8>,
    oldest_first: VecDeque<(RateKey, Instant)>,
}

#[derive(Clone, Eq, Hash, PartialEq)]
enum RateKey {
    Ip(IpAddr),
    Account(String),
}

impl From<IpAddr> for RateKey {
    fn from(ip: IpAddr) -> Self {
        Self::Ip(match ip.to_canonical() {
            IpAddr::V6(ip) => IpAddr::V6((ip.to_bits() & (u128::MAX << 64)).into()),
            ip => ip,
        })
    }
}

struct Config {
    livekit: livekit::LiveKit,
    sleep: Option<sleep::Sleep>,
    public_url: Url,
    db: Mutex<rusqlite::Connection>,
    erasure_log: std::path::PathBuf,
    trusted_proxy: Option<IpAddr>,
    invite_attempts: Mutex<Attempts>,
    api_attempts: Mutex<Attempts>,
    account_attempts: Mutex<Attempts>,
    token_requests: Mutex<Attempts>,
    token_attempts: Mutex<Attempts>,
    accounts: auth::Accounts,
    uploads: upload::Uploads,
    require_media_session: bool,
    image_jobs: Arc<tokio::sync::Semaphore>,
}

fn valid_name(value: &str) -> bool {
    (1..=32).contains(&value.chars().count())
        && !value.chars().any(|ch| ch.is_control() || ch == ':')
}

fn client_ip(config: &Config, peer: SocketAddr, headers: &HeaderMap) -> Result<IpAddr, StatusCode> {
    let mut ip = peer.ip();
    if Some(ip) == config.trusted_proxy {
        // O Caddy substitui o cabecalho pelo IP da conexao.
        if let Some(forwarded) = headers.get("x-forwarded-for") {
            ip = forwarded
                .to_str()
                .ok()
                .and_then(|value| value.parse().ok())
                .ok_or(StatusCode::BAD_REQUEST)?;
        }
    }
    Ok(ip)
}

fn allow(attempts: &Mutex<Attempts>, key: RateKey, max: u8) -> Result<(), StatusCode> {
    let mut attempts = attempts.lock().expect("rate limiter lock");
    let now = Instant::now();
    while attempts
        .oldest_first
        .front()
        .is_some_and(|(_, start)| now.duration_since(*start) >= WINDOW)
    {
        let (expired, _) = attempts.oldest_first.pop_front().unwrap();
        attempts.counts.remove(&expired);
    }
    if !attempts.counts.contains_key(&key) {
        if attempts.counts.len() == RATE_LIMIT_CAPACITY {
            let (oldest, _) = attempts.oldest_first.pop_front().unwrap();
            attempts.counts.remove(&oldest);
        }
        attempts.oldest_first.push_back((key.clone(), now));
    }
    let count = attempts.counts.entry(key).or_default();
    if *count >= max {
        return Err(StatusCode::TOO_MANY_REQUESTS);
    }
    *count += 1;
    Ok(())
}

async fn api_policy(
    State(config): State<Arc<Config>>,
    mut request: Request,
    next: Next,
) -> Result<Response, StatusCode> {
    let path = request.uri().path();
    let method = request.method();
    let invite = path.strip_prefix("/api/convites/");
    let preview =
        method == Method::GET && invite.is_some_and(|code| !code.is_empty() && !code.contains('/'));
    let accept = method == Method::POST
        && invite
            .and_then(|route| {
                route
                    .strip_suffix("/aceitar")
                    .or_else(|| route.strip_suffix("/participar"))
            })
            .is_some_and(|code| !code.is_empty() && !code.contains('/'));
    let device = method == Method::POST && path == "/api/aparelhos/entrar";
    let invite_limit = path.starts_with("/c/") || preview || accept || device;
    let api_limit = path.starts_with("/api/")
        && !path.starts_with("/api/recuperacoes/")
        && !matches!(
            path,
            "/api/health"
                | "/api/rtt"
                | "/api/upload-test"
                | "/api/versao-minima-app"
                | "/api/entrar/senha"
                | "/api/entrar/codigo"
                | "/api/entrar/codigo/consulta"
                | "/api/entrar/passkey"
                | "/api/entrar/passkey/opcoes"
        );
    let no_cache = path.starts_with("/api/") || path.starts_with("/c/") || path.starts_with("/r/");
    let token_route = method == Method::POST
        && path
            .strip_prefix("/api/salas/")
            .or_else(|| {
                path.strip_prefix("/api/servidores/")?
                    .split_once('/')?
                    .1
                    .strip_prefix("salas/")
            })
            .and_then(|route| route.split_once('/'))
            .is_some_and(|(_, action)| matches!(action, "token" | "cs2/token"));
    let private_media = config.require_media_session && path.starts_with("/media/");
    let mut cookie_use = None;
    if private_media && *method != Method::OPTIONS {
        let (mut parts, body) = request.into_parts();
        let user = auth::User::from_request_parts(&mut parts, &config).await;
        if let Ok(user) = &user {
            cookie_use = user.cookie_use(&parts);
        }
        parts.extensions.insert(user);
        request = Request::from_parts(parts, body);
    } else if (invite_limit || api_limit) && *method != Method::OPTIONS {
        let peer = request
            .extensions()
            .get::<ConnectInfo<SocketAddr>>()
            .ok_or(StatusCode::INTERNAL_SERVER_ERROR)?
            .0;
        let ip = client_ip(&config, peer, request.headers())?;
        if invite_limit {
            allow(&config.invite_attempts, ip.into(), 10)?;
        } else {
            let (mut parts, body) = request.into_parts();
            let user = auth::User::from_request_parts(&mut parts, &config).await;
            match &user {
                Ok(user) => {
                    cookie_use = user.cookie_use(&parts);
                    let key = RateKey::Account(user.id.clone());
                    if token_route {
                        allow(&config.token_requests, key, 60)?;
                    } else {
                        allow(&config.account_attempts, key, 60)?;
                    }
                }
                Err(status) if status.is_server_error() => return Err(*status),
                Err(_) => allow(&config.api_attempts, ip.into(), 30)?,
            }
            parts.extensions.insert(user);
            request = Request::from_parts(parts, body);
        }
    }
    let mut response = next.run(request).await;
    if response.status().is_success()
        && !response
            .headers()
            .get_all(header::SET_COOKIE)
            .iter()
            .any(|value| {
                value
                    .as_bytes()
                    .strip_prefix(auth::COOKIE.as_bytes())
                    .is_some_and(|rest| rest.starts_with(b"="))
            })
        && let Some(cookie) = cookie_use
        && let Ok(Some(header_value)) = auth::renew_cookie(config, cookie).await
    {
        response
            .headers_mut()
            .append(header::SET_COOKIE, header_value);
    }
    if no_cache {
        response
            .headers_mut()
            .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    }
    Ok(response)
}

async fn server_info(
    State(config): State<Arc<Config>>,
) -> Result<Json<serde_json::Value>, StatusCode> {
    let (name, invites, default_id) = db::run(config.clone(), |conn| {
        let (name, invites) = db::default_settings(conn).map_err(db::internal)?;
        Ok((name, invites, communities::default_id(conn)?))
    })
    .await?;
    Ok(Json(json!({
        "nome": name,
        "versao": env!("CARGO_PKG_VERSION"),
        "versao_minima_app": MIN_APP_VERSION,
        "membros_convidam": invites,
        "comunidades": true,
        "servidor_padrao_id": default_id,
        "dorme": sleep::status(&config).await,
    })))
}

fn app(config: Arc<Config>) -> Router {
    Router::new()
        .merge(auth::routes())
        .merge(invites::routes())
        .merge(rooms::routes())
        .merge(moderation::routes())
        .merge(people::routes())
        .merge(pokes::routes())
        .merge(boras::routes())
        .merge(communities::routes())
        .merge(push::routes())
        .merge(web::routes())
        .merge(profile::routes())
        .merge(upload::routes())
        .route("/api/servidor", get(server_info))
        .route("/api/rtt", get(|| async { StatusCode::NO_CONTENT }))
        .route(
            "/api/health",
            get(|| async { Json(json!({"ok": true, "versao": env!("CARGO_PKG_VERSION")})) }),
        )
        .route(
            "/api/versao-minima-app",
            get(|| async { Json(json!({"versao_minima_app": MIN_APP_VERSION})) }),
        )
        .layer(DefaultBodyLimit::max(4096))
        .layer(middleware::from_fn_with_state(config.clone(), api_policy))
        .layer(
            CorsLayer::new()
                .allow_origin(APP_ORIGINS.map(HeaderValue::from_static))
                .allow_methods([
                    Method::GET,
                    Method::POST,
                    Method::PATCH,
                    Method::PUT,
                    Method::DELETE,
                ])
                .allow_headers([header::CONTENT_TYPE, header::AUTHORIZATION])
                .expose_headers([header::RETRY_AFTER]),
        )
        .with_state(config)
}

fn origin(value: &str) -> std::io::Result<Url> {
    let url = Url::parse(value).map_err(std::io::Error::other)?;
    if !matches!(url.scheme(), "http" | "https")
        || url.host().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.path() != "/"
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err(std::io::Error::other(
            "configure uma origem HTTP ou HTTPS sem caminho",
        ));
    }
    Ok(url)
}

fn loopback(url: &Url) -> bool {
    match url.host() {
        Some(url::Host::Domain(name)) => name.eq_ignore_ascii_case("localhost"),
        Some(url::Host::Ipv4(ip)) => ip.is_loopback(),
        Some(url::Host::Ipv6(ip)) => ip.is_loopback(),
        None => false,
    }
}

fn secure_public_url(url: &Url, secure_scheme: &str, insecure_scheme: &str, strict: bool) -> bool {
    !strict || url.scheme() == secure_scheme || (url.scheme() == insecure_scheme && loopback(url))
}

fn required(name: &str) -> std::io::Result<String> {
    env::var(name)
        .ok()
        .filter(|value| !value.trim().is_empty())
        .ok_or_else(|| std::io::Error::other(format!("configure {name}")))
}

fn flag(name: &str) -> std::io::Result<bool> {
    match env::var(name).as_deref() {
        Ok("true") => Ok(true),
        Ok("false") | Err(env::VarError::NotPresent) => Ok(false),
        _ => Err(std::io::Error::other(format!(
            "configure {name} como true ou false"
        ))),
    }
}

#[tokio::main]
async fn main() -> std::io::Result<()> {
    let address = env::var("PORTEIRO_ADDR").unwrap_or_else(|_| "127.0.0.1:8100".into());
    let public_url =
        origin(&env::var("SERVIDOR_URL").unwrap_or_else(|_| "http://localhost:8100".into()))?;
    let database = env::var("PORTEIRO_DB").unwrap_or_else(|_| "stackcall.sqlite3".into());
    let erasure_log = env::var_os("PORTEIRO_EXCLUSOES_ARQUIVO")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| std::path::Path::new(&database).with_file_name("exclusoes.jsonl"));
    let strict_lan = flag("PORTEIRO_EXIGIR_HTTPS_LAN")?;
    if !secure_public_url(&public_url, "https", "http", strict_lan) {
        return Err(std::io::Error::other(
            "SERVIDOR_URL exige HTTPS fora do loopback",
        ));
    }
    let mut args = env::args_os().skip(1);
    if let Some(command) = args.next() {
        let usage = || {
            std::io::Error::other(
                "Uso: porteiro recuperar-aparelho <usuario_id>, porteiro transferir-dono <usuario_id> ou porteiro convite-inicial",
            )
        };
        let transferring = command == "transferir-dono";
        let user_id = if command == "recuperar-aparelho" || transferring {
            Some(
                args.next()
                    .and_then(|value| value.into_string().ok())
                    .filter(|id| auth::is_hex(id, 32))
                    .ok_or_else(usage)?,
            )
        } else if command == "convite-inicial" {
            None
        } else {
            return Err(usage());
        };
        if args.next().is_some() {
            return Err(usage());
        }
        if !std::io::stdin().is_terminal() || !std::io::stdout().is_terminal() {
            return Err(std::io::Error::other(
                "O comando exige um terminal interativo.",
            ));
        }
        let mut conn = db::open(&database).map_err(std::io::Error::other)?;
        if let Some(user_id) = user_id {
            if transferring {
                eprintln!(
                    "Transferir a propriedade da instância para a conta indicada? Digite TRANSFERIR para confirmar."
                );
                let mut confirmation = String::new();
                std::io::stdin().read_line(&mut confirmation)?;
                if confirmation.trim() != "TRANSFERIR" {
                    println!("Transferência cancelada.");
                    return Ok(());
                }
                auth::transfer_owner(&mut conn, &user_id).map_err(|status| {
                    if status == StatusCode::CONFLICT {
                        std::io::Error::other("Escolha uma conta fixa ativa com senha ou passkey, diferente do dono atual.")
                    } else {
                        std::io::Error::other("Não foi possível transferir a propriedade.")
                    }
                })?;
                println!("Propriedade transferida.");
                return Ok(());
            }
            let link = auth::recover_device(&mut conn, &public_url, &user_id)
                .map_err(std::io::Error::other)?
                .ok_or_else(|| std::io::Error::other("Conta fixa ativa não encontrada."))?;
            println!("{link}");
        } else if let Some(code) =
            invites::bootstrap(&mut conn, true).map_err(std::io::Error::other)?
        {
            println!("{}", invites::invite_url(&public_url, &code));
        } else {
            println!("A instalação já tem uma conta.");
        }
        return Ok(());
    }
    let livekit_public_url = required("LIVEKIT_PUBLIC_URL")?;
    if strict_lan {
        let media_url = Url::parse(&livekit_public_url).map_err(std::io::Error::other)?;
        if !secure_public_url(&media_url, "wss", "ws", true) {
            return Err(std::io::Error::other(
                "LIVEKIT_PUBLIC_URL exige WSS fora do loopback",
            ));
        }
    }
    let livekit = livekit::LiveKit::new(
        required("LIVEKIT_API_KEY")?,
        required("LIVEKIT_API_SECRET")?,
        livekit_public_url,
        origin(
            &env::var("LIVEKIT_INTERNAL_URL").unwrap_or_else(|_| "http://127.0.0.1:7880".into()),
        )?,
    )
    .map_err(std::io::Error::other)?;
    let sleep = sleep::Sleep::from_env()?;
    let mut conn = db::open(database).map_err(std::io::Error::other)?;
    auth::replay_erasures(&mut conn, &erasure_log)?;
    let configured_name = env::var("SERVIDOR_NOME").ok();
    let configured_members = env::var("MEMBROS_CONVIDAM").ok();
    if configured_name
        .as_deref()
        .is_some_and(|name| !valid_name(name.trim()))
        || configured_members
            .as_deref()
            .is_some_and(|flag| !matches!(flag, "true" | "false"))
    {
        return Err(std::io::Error::other(
            "revise SERVIDOR_NOME e MEMBROS_CONVIDAM",
        ));
    }
    db::settings(
        &mut conn,
        configured_name.as_deref().map(str::trim),
        configured_members.as_deref(),
    )
    .map_err(std::io::Error::other)?;
    let trusted_proxy = env::var("PORTEIRO_TRUSTED_PROXY")
        .ok()
        .map(|ip| ip.parse::<IpAddr>())
        .transpose()
        .map_err(std::io::Error::other)?;
    let listener = tokio::net::TcpListener::bind(address).await?;
    auth::expire_device_requests(&conn).map_err(std::io::Error::other)?;
    if strict_lan && trusted_proxy.is_none() && !listener.local_addr()?.ip().is_loopback() {
        return Err(std::io::Error::other(
            "PORTEIRO_ADDR deve usar loopback ou um proxy TLS configurado",
        ));
    }
    let config = Arc::new(Config {
        livekit,
        sleep,
        public_url,
        trusted_proxy,
        db: Mutex::new(conn),
        erasure_log,
        invite_attempts: Mutex::default(),
        api_attempts: Mutex::default(),
        account_attempts: Mutex::default(),
        token_requests: Mutex::default(),
        token_attempts: Mutex::default(),
        accounts: auth::Accounts::new(),
        uploads: upload::Uploads::new(flag("PORTEIRO_EXIGIR_AUTORIZACAO_UPLOAD")?),
        require_media_session: flag("PORTEIRO_EXIGIR_SESSAO_MIDIA")?,
        image_jobs: Arc::new(tokio::sync::Semaphore::new(1)),
    });
    sleep::monitor(config.clone());
    eprintln!("Porteiro ouvindo em {}", listener.local_addr()?);
    axum::serve(
        listener,
        app(config).into_make_service_with_connect_info::<SocketAddr>(),
    )
    .await
}
