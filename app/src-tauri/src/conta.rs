//! Accounts: every porteiro call goes through here so the session token stays in the
//! Windows Credential Manager and never reaches the WebView (docs/PLANO-ABERTO.md).

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, VecDeque};
use std::net::IpAddr;
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Emitter, State, Url};

const KEYRING_SERVICE: &str = "io.github.stackcall";
const MEDIA_LIMIT: usize = 4 * 1024 * 1024;
const MEDIA_DESTINATION: &str = "MIDIA_DESTINO_INVALIDO";
const MEDIA_SESSION: &str = "MIDIA_SEM_SESSAO";
const MEDIA_MISSING: &str = "MIDIA_NAO_ENCONTRADA";
const MEDIA_UNAVAILABLE: &str = "MIDIA_INDISPONIVEL";

#[derive(Default)]
pub struct Accounts(Mutex<HashMap<String, ScreenAccess>>);

#[derive(Default)]
struct ScreenAccess {
    url: String,
    tokens: VecDeque<String>,
}

impl ScreenAccess {
    fn remember(&mut self, body: &Value) {
        let (Some(url), Some(token)) = (body["url"].as_str(), body["screen_token"].as_str()) else {
            *self = Self::default();
            return;
        };
        if self.url != url {
            self.url = url.into();
            self.tokens.clear();
        }
        // A response from a concurrent room request must not invalidate a just-issued token.
        if self.tokens.len() == 8 {
            self.tokens.pop_front();
        }
        self.tokens.push_back(token.into());
    }
}

impl Accounts {
    pub fn valid_livekit_url(&self, value: &str, token: &str) -> bool {
        if value
            .chars()
            .any(|ch| ch == '\\' || ch.is_control() || ch.is_whitespace())
        {
            return false;
        }
        let Ok(url) = Url::parse(value) else {
            return false;
        };
        let transport = match url.scheme() {
            "https" | "wss" => true,
            "http" | "ws" => matches!(url.host_str(), Some("localhost" | "127.0.0.1")),
            _ => false,
        };
        transport
            && url.username().is_empty()
            && url.password().is_none()
            && url.fragment().is_none()
            && self.0.lock().is_ok_and(|sessions| {
                // The WebView passes the original pair without choosing which server vouched for it.
                sessions.values().any(|access| {
                    access.url == value && access.tokens.iter().any(|saved| saved == token)
                })
            })
    }
}

/// The v0.2 invite lived here; v0.3 logs in with accounts, so it is removed once.
pub fn limpar_convite_antigo() {
    if let Ok(entry) = keyring::Entry::new(KEYRING_SERVICE, "convite") {
        let _ = entry.delete_credential();
    }
}

/// Origin of a server (`https://host[:port]`). Plain http only on the local network (self-host `--local`).
fn origem(servidor: &str) -> Result<String, String> {
    let url = Url::parse(servidor.trim()).map_err(|_| "Endereço de servidor inválido.")?;
    if !url.username().is_empty() || url.password().is_some() {
        return Err("Endereço de servidor inválido.".into());
    }
    let host = url.host_str().ok_or("Endereço de servidor inválido.")?;
    let local = host == "localhost"
        || host.ends_with(".local")
        || host
            .trim_matches(['[', ']'])
            .parse::<IpAddr>()
            .is_ok_and(|ip| match ip {
                IpAddr::V4(v4) => v4.is_private() || v4.is_loopback() || v4.is_link_local(),
                IpAddr::V6(v6) => v6.is_loopback() || (v6.segments()[0] & 0xfe00) == 0xfc00,
            });
    match url.scheme() {
        "https" => {}
        "http" if local => {}
        _ => return Err("O servidor precisa de https (http só na rede local).".into()),
    }
    Ok(url.origin().ascii_serialization())
}

fn rota_valida(rota: &str) -> bool {
    rota.starts_with("/api/")
        && !rota.contains("..")
        && !rota.contains("//")
        && !rota
            .chars()
            .any(|c| c == '\\' || c == '#' || c == '@' || c.is_whitespace() || c.is_control())
}

fn entrada(origem: &str) -> Result<keyring::Entry, String> {
    keyring::Entry::new(KEYRING_SERVICE, &format!("sessao:{origem}")).map_err(|e| e.to_string())
}

fn sessao(origem: &str) -> Option<String> {
    entrada(origem).ok()?.get_password().ok()
}

fn client() -> Result<reqwest::Client, reqwest::Error> {
    reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(20))
        .build()
}

fn forget_session(
    app: &AppHandle,
    accounts: &Accounts,
    origin: &str,
    token: &str,
    revoked: bool,
) -> Result<(), String> {
    let mut sessions = accounts.0.lock().map_err(|error| error.to_string())?;
    let entry = entrada(origin)?;
    // A delayed response may only invalidate the session that sent the request.
    if entry.get_password().is_ok_and(|current| current == token) {
        entry
            .delete_credential()
            .map_err(|error| error.to_string())?;
        sessions.remove(origin);
        if revoked {
            let _ = app.emit("sessao-encerrada", serde_json::json!({ "origem": origin }));
        }
    }
    Ok(())
}

fn media_destination(server: &str, route: &str) -> Result<(String, Url), &'static str> {
    let valid = route
        .strip_prefix("/media/")
        .and_then(|file| file.strip_suffix(".webp"))
        .is_some_and(|hash| {
            hash.len() == 64
                && hash
                    .bytes()
                    .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
        });
    if !valid {
        return Err(MEDIA_DESTINATION);
    }
    let origin = origem(server).map_err(|_| MEDIA_DESTINATION)?;
    let url = Url::parse(&format!("{origin}{route}")).map_err(|_| MEDIA_DESTINATION)?;
    Ok((origin, url))
}

fn media_session<'a>(
    current: Option<&'a str>,
    original: Option<&str>,
) -> Result<&'a str, &'static str> {
    current
        .filter(|token| !token.is_empty() && original.is_none_or(|original| *token == original))
        .ok_or(MEDIA_SESSION)
}

async fn fetch_media(
    client: &reqwest::Client,
    url: Url,
    token: &str,
) -> Result<Vec<u8>, &'static str> {
    let mut response = client
        .get(url)
        .bearer_auth(token)
        .send()
        .await
        .map_err(|_| MEDIA_UNAVAILABLE)?;
    match response.status().as_u16() {
        200 => {}
        401 => return Err(MEDIA_SESSION),
        404 => return Err(MEDIA_MISSING),
        _ => return Err(MEDIA_UNAVAILABLE),
    }
    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok());
    if content_type != Some("image/webp")
        || response
            .content_length()
            .is_some_and(|len| len > MEDIA_LIMIT as u64)
    {
        return Err(MEDIA_UNAVAILABLE);
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| MEDIA_UNAVAILABLE)? {
        if chunk.len() > MEDIA_LIMIT - bytes.len() {
            return Err(MEDIA_UNAVAILABLE);
        }
        bytes.extend_from_slice(&chunk);
    }
    if !bytes.starts_with(b"RIFF") || bytes.get(8..12) != Some(b"WEBP") {
        return Err(MEDIA_UNAVAILABLE);
    }
    Ok(bytes)
}

#[tauri::command]
pub async fn midia_carregar(
    app: AppHandle,
    accounts: State<'_, Accounts>,
    servidor: String,
    rota: String,
) -> Result<tauri::ipc::Response, String> {
    let (origin, url) = media_destination(&servidor, &rota)?;
    let saved = sessao(&origin);
    let token = media_session(saved.as_deref(), None)?;
    let client = client().map_err(|_| MEDIA_UNAVAILABLE)?;
    let response = fetch_media(&client, url, token).await;
    if response.as_ref().err() == Some(&MEDIA_SESSION) {
        let _ = forget_session(&app, &accounts, &origin, token, true);
    }
    let bytes = response?;
    media_session(sessao(&origin).as_deref(), Some(token))?;
    Ok(tauri::ipc::Response::new(bytes))
}

fn rota_autenticada(metodo: &str, path: &str) -> bool {
    if screen_token_route(metodo, path) {
        return true;
    }
    let segments: Vec<_> = path.trim_start_matches('/').split('/').collect();
    if let ["api", "servidores", server, route @ ..] = segments.as_slice() {
        return valid_path_id(server)
            && matches!(
                (metodo, route),
                ("GET" | "PATCH", [])
                    | ("GET" | "POST", ["salas" | "convites" | "boras"])
                    | ("GET", ["pessoas" | "banimentos"])
                    | ("POST", ["cutucar"])
                    | ("PATCH" | "DELETE", ["salas", _])
                    | ("DELETE", ["pessoas" | "convites" | "boras", _])
                    | ("POST" | "DELETE", ["amigos", _])
                    | (
                        "PUT",
                        ["eu", "jogo"] | ["pessoas", _, "cargo" | "banimento" | "silencio"]
                    )
                    | (
                        "POST",
                        ["salas", _, "moderacao", _] | ["boras", _, "resposta"]
                    )
            );
    }
    matches!(
        (metodo, segments.as_slice()),
        ("GET", ["api", "eu" | "salas" | "pessoas" | "convites"])
            | ("GET" | "POST", ["api", "servidores"])
            | ("GET", ["api", "eu", "dados"])
            | ("POST", ["api", "eu", "exclusao", "passkey", "opcoes"])
            | ("DELETE", ["api", "eu", "conta"])
            | ("POST", ["api", "sair" | "salas" | "convites"])
            | ("POST", ["api", "aparelhos", "link"])
            | ("POST" | "DELETE", ["api", "amigos", _])
            | ("PATCH", ["api", "eu", "perfil"])
            | ("PUT", ["api", "eu", "avatar" | "banner"])
            | ("PATCH" | "DELETE", ["api", "salas", _])
            | ("DELETE", ["api", "convites" | "pessoas", _])
            | ("DELETE", ["api", "pessoas", _, "aparelhos"])
    )
}

fn session_revoked(method: &str, path: &str, status: u16) -> bool {
    status == 401 && rota_autenticada(method, path)
}

fn valid_path_id(id: &str) -> bool {
    !id.is_empty()
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
}

fn screen_token_route(method: &str, path: &str) -> bool {
    if method != "POST" {
        return false;
    }
    let Some(path) = path.strip_prefix("/api/") else {
        return false;
    };
    let segments: Vec<_> = path.split('/').collect();
    let (room, route) = match segments.as_slice() {
        ["salas", room, route @ ..] => (*room, route),
        ["servidores", server, "salas", room, route @ ..] if valid_path_id(server) => {
            (*room, route)
        }
        _ => return false,
    };
    match route {
        ["token"] => {
            let room = room.replace("%3A", ":").replace("%3a", ":");
            match room.split_once(":cs:") {
                Some((parent, "ct" | "tr")) => valid_path_id(parent),
                Some(_) => false,
                None => valid_path_id(&room),
            }
        }
        ["cs2", "token"] => valid_path_id(room),
        _ => false,
    }
}

fn saida_confirmada(metodo: &str, path: &str, status: u16) -> bool {
    match (metodo, path) {
        ("POST", "/api/sair") => (200..300).contains(&status),
        ("DELETE", "/api/eu/conta") => status == 204,
        _ => false,
    }
}

#[tauri::command]
pub fn sessao_existe(servidor: String) -> bool {
    origem(&servidor).ok().and_then(|o| sessao(&o)).is_some()
}

#[derive(Deserialize)]
pub struct Chamada {
    servidor: String,
    metodo: String,
    rota: String,
    corpo: Option<Value>,
    /// Image upload (avatar, banner): raw bytes plus their type.
    bytes: Option<Vec<u8>>,
    tipo: Option<String>,
}

#[derive(Serialize)]
pub struct Resposta {
    status: u16,
    corpo: Value,
}

#[tauri::command]
pub async fn api(
    app: AppHandle,
    accounts: State<'_, Accounts>,
    chamada: Chamada,
) -> Result<Resposta, String> {
    let origem = origem(&chamada.servidor)?;
    if !rota_valida(&chamada.rota) {
        return Err("Rota inválida.".into());
    }
    let metodo = match chamada.metodo.as_str() {
        "GET" => reqwest::Method::GET,
        "POST" => reqwest::Method::POST,
        "PATCH" => reqwest::Method::PATCH,
        "PUT" => reqwest::Method::PUT,
        "DELETE" => reqwest::Method::DELETE,
        _ => return Err("Método inválido.".into()),
    };
    let client = client().map_err(|e| e.to_string())?;
    let url = Url::parse(&format!("{origem}{}", chamada.rota)).map_err(|_| "Rota inválida.")?;
    let mut request = client.request(metodo, url.clone());
    let token = sessao(&origem);
    if let Some(token) = &token {
        request = request.header("authorization", format!("Bearer {token}"));
    }
    if let Some(bytes) = chamada.bytes {
        let tipo = chamada.tipo.unwrap_or_default();
        if !matches!(tipo.as_str(), "image/webp" | "image/png" | "image/jpeg")
            || bytes.len() > 1024 * 1024
        {
            return Err("Imagem recusada: use PNG, JPEG ou WebP de até 1 MB.".into());
        }
        request = request.header("content-type", tipo).body(bytes);
    } else if let Some(corpo) = chamada.corpo {
        request = request
            .header("content-type", "application/json")
            .body(serde_json::to_vec(&corpo).map_err(|e| e.to_string())?);
    }
    let response = request
        .send()
        .await
        .map_err(|_| "Servidor fora do ar ou sem internet.".to_string())?;
    let status = response.status().as_u16();
    let sucesso = (200..300).contains(&status);
    let logout = saida_confirmada(&chamada.metodo, url.path(), status);
    let revogada = session_revoked(&chamada.metodo, url.path(), status);
    if let Some(token) = token.as_deref().filter(|_| revogada || logout) {
        forget_session(&app, &accounts, &origem, token, revogada)?;
    }
    let bytes = response.bytes().await.map_err(|e| e.to_string())?;
    let mut corpo: Value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);

    // Accepting an invite or a device link returns `sessao`: keep it in the vault, hide it from the WebView.
    if let Some(nova) = corpo.as_object_mut().and_then(|o| o.remove("sessao")) {
        if let (Some(nova), true) = (nova.as_str(), sucesso) {
            let mut sessions = accounts.0.lock().map_err(|e| e.to_string())?;
            entrada(&origem)?
                .set_password(nova)
                .map_err(|e| e.to_string())?;
            sessions.remove(&origem);
        }
    }
    // URL parsing can collapse encoded dot segments before we check whether to trust the response.
    let requested_path = chamada.rota.split('?').next().unwrap_or_default();
    if sucesso && screen_token_route(&chamada.metodo, requested_path) {
        let mut sessions = accounts.0.lock().map_err(|e| e.to_string())?;
        if token.is_some() && token == sessao(&origem) {
            sessions.entry(origem).or_default().remember(&corpo);
        }
    }
    Ok(Resposta { status, corpo })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn media_requires_a_canonical_path_and_the_current_session() {
        let hash = "a".repeat(64);
        let route = format!("/media/{hash}.webp");
        let (origin, url) = media_destination("https://stackcall.test:8443/", &route).unwrap();
        assert_eq!(origin, "https://stackcall.test:8443");
        assert_eq!(url.as_str(), format!("{origin}{route}"));
        for invalid in [
            format!("https://outro.test{route}"),
            format!("/{route}"),
            format!("{route}?x=b"),
            format!("{route}#img"),
            format!("/media/{}/../{hash}.webp", "b".repeat(64)),
            format!("/media/{}.webp", hash.to_uppercase()),
            format!("/media/%61{}.webp", &hash[1..]),
            "/media/a.webp".into(),
        ] {
            assert_eq!(media_destination(&origin, &invalid), Err(MEDIA_DESTINATION));
        }
        assert_eq!(
            media_destination("http://stackcall.test", &route),
            Err(MEDIA_DESTINATION)
        );
        assert_eq!(media_session(None, None), Err(MEDIA_SESSION));
        assert_eq!(media_session(Some(""), None), Err(MEDIA_SESSION));
        assert_eq!(media_session(Some("new"), Some("old")), Err(MEDIA_SESSION));
        assert_eq!(
            media_session(Some("current"), Some("current")),
            Ok("current")
        );
    }

    #[tokio::test]
    async fn media_checks_auth_status_type_size_and_redirects() {
        crate::init_http_crypto();
        use axum::{
            http::{header, HeaderMap, StatusCode},
            response::Redirect,
            routing::get,
            Router,
        };
        use std::sync::{
            atomic::{AtomicUsize, Ordering},
            Arc,
        };

        async fn serve(router: Router) -> Url {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let url = Url::parse(&format!("http://{}/", listener.local_addr().unwrap())).unwrap();
            tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
            url
        }
        let hits = Arc::new(AtomicUsize::new(0));
        let target = serve(Router::new().route(
            "/next",
            get({
                let hits = hits.clone();
                move || async move {
                    hits.fetch_add(1, Ordering::Relaxed);
                    StatusCode::OK
                }
            }),
        ))
        .await
        .join("next")
        .unwrap();
        const WEBP: &[u8] = b"RIFF\x04\0\0\0WEBP";
        let origin = serve(
            Router::new()
                .route(
                    "/ok",
                    get(|headers: HeaderMap| async move {
                        match headers
                            .get(header::AUTHORIZATION)
                            .and_then(|v| v.to_str().ok())
                        {
                            Some("Bearer fixture") => {
                                (StatusCode::OK, [(header::CONTENT_TYPE, "image/webp")], WEBP)
                            }
                            _ => (
                                StatusCode::UNAUTHORIZED,
                                [(header::CONTENT_TYPE, "image/webp")],
                                &[][..],
                            ),
                        }
                    }),
                )
                .route(
                    "/redirect",
                    get(move || async move { Redirect::temporary(target.as_str()) }),
                )
                .route(
                    "/wrong-type",
                    get(|| async { ([(header::CONTENT_TYPE, "image/png")], WEBP) }),
                )
                .route(
                    "/wrong-content",
                    get(|| async { ([(header::CONTENT_TYPE, "image/webp")], b"html".as_slice()) }),
                )
                .route(
                    "/too-large",
                    get(|| async {
                        (
                            [(header::CONTENT_TYPE, "image/webp")],
                            vec![0; MEDIA_LIMIT + 1],
                        )
                    }),
                ),
        )
        .await;
        let client = client().unwrap();
        let get = |path: &str, token: &str| {
            let url = origin.join(path).unwrap();
            let token = token.to_owned();
            let client = &client;
            async move { fetch_media(client, url, &token).await }
        };
        assert_eq!(get("ok", "fixture").await.unwrap(), WEBP);
        assert_eq!(get("ok", "wrong").await, Err(MEDIA_SESSION));
        assert_eq!(get("missing", "fixture").await, Err(MEDIA_MISSING));
        for path in ["redirect", "wrong-type", "wrong-content", "too-large"] {
            assert_eq!(get(path, "fixture").await, Err(MEDIA_UNAVAILABLE));
        }
        assert_eq!(hits.load(Ordering::Relaxed), 0);
    }

    #[test]
    fn livekit_aceita_apenas_o_par_de_url_e_token_da_origem() {
        let accounts = Accounts::default();
        let remember = |origin: &str, url: &str, token: &str| {
            accounts
                .0
                .lock()
                .unwrap()
                .entry(origin.into())
                .or_default()
                .remember(&serde_json::json!({"url": url, "screen_token": token}));
        };
        for (origin, url, token) in [
            ("https://a.test", "wss://a.test/rtc", "token-a"),
            ("https://b.test", "wss://video.b.test:444/rtc", "token-b"),
            (
                "http://localhost:8100",
                "ws://localhost:7880",
                "token-local",
            ),
            (
                "http://127.0.0.1:8100",
                "http://127.0.0.1:7880",
                "token-loopback",
            ),
        ] {
            remember(origin, url, token);
            assert!(accounts.valid_livekit_url(url, token));
        }
        remember("https://a.test", "wss://a.test/rtc", "token-concurrent");
        assert!(accounts.valid_livekit_url("wss://a.test/rtc", "token-a"));
        assert!(!accounts.valid_livekit_url("wss://video.b.test:444/rtc", "token-a"));
        assert!(!accounts.valid_livekit_url("wss://a.test/other", "token-a"));
        for url in [
            "ws://192.168.0.10:7880",
            "wss://user@example.test/rtc",
            "wss://example.test/rtc#fragment",
            "wss://example.test/rtc\n",
        ] {
            remember("https://unusable.test", url, "token-unusable");
            assert!(!accounts.valid_livekit_url(url, "token-unusable"));
        }
    }

    #[test]
    fn so_rotas_autenticadas_podem_encerrar_sessao() {
        for (metodo, rota) in [
            ("POST", "/api/aparelhos/entrar"),
            ("POST", "/api/convites/codigo/aceitar"),
            ("GET", "/api/convites/codigo"),
            ("GET", "/api/servidor"),
            ("GET", "/api/desconhecida"),
        ] {
            assert!(!rota_autenticada(metodo, rota));
        }
        for (metodo, rota) in [
            ("GET", "/api/eu"),
            ("POST", "/api/aparelhos/link"),
            ("POST", "/api/salas/geral/token"),
            ("DELETE", "/api/convites/codigo"),
        ] {
            assert!(rota_autenticada(metodo, rota));
        }
    }

    #[test]
    fn screen_tokens_are_accepted_from_legacy_and_community_room_routes() {
        for path in [
            "/api/salas/geral/token",
            "/api/salas/sala-1/cs2/token",
            "/api/salas/sala-1%3acs%3Atr/token",
            "/api/servidores/Server_1/salas/sala-1/token",
            "/api/servidores/Server_1/salas/sala-1/cs2/token",
            "/api/servidores/Server_1/salas/sala-1%3Acs%3Act/token",
            "/api/servidores/Server_1/salas/sala-1:cs:tr/token",
        ] {
            assert!(screen_token_route("POST", path), "{path}");
            assert!(!screen_token_route("GET", path), "{path}");
        }
    }

    #[test]
    fn malformed_or_unrelated_paths_cannot_register_screen_tokens() {
        for path in [
            "/api/salas/../token",
            "/api/salas/%2e%2e/token",
            "/api/servidores/../salas/sala/token",
            "/api/servidores/s/%2e%2e/../salas/sala/token",
            "/api/servidores/s/salas/%2e%2e/salas/sala/token",
            "/api/servidores/s%2Foutra/salas/sala/token",
            "/api/servidores/s%3Acs%3Act/salas/sala/token",
            "/api/servidores//salas/sala/token",
            "/api/servidores/s/salas//token",
            "/api/servidores/s/salas/quadro%5cA/token",
            "/api/servidores/s/salas/sala%3Acs%3Axx/token",
            "/api/servidores/s/salas/sala%3Acs%3Act/cs2/token",
            "/api/servidores/s/salas/sala/token/extra",
            "/api/servidores/s/salas/sala/token/",
            "/api/servidores/s/convites/sala/token",
            "/api/servidoresextra/s/salas/sala/token",
        ] {
            assert!(!screen_token_route("POST", path), "{path}");
        }
    }

    #[test]
    fn community_routes_revoke_sessions_on_401_but_keep_them_on_membership_404() {
        for (method, path) in [
            ("GET", "/api/servidores"),
            ("POST", "/api/servidores"),
            ("GET", "/api/servidores/cs2"),
            ("PATCH", "/api/servidores/cs2"),
            ("GET", "/api/servidores/cs2/pessoas"),
            ("POST", "/api/servidores/cs2/salas/geral/token"),
            ("POST", "/api/servidores/cs2/salas/geral/cs2/token"),
            ("PUT", "/api/servidores/cs2/pessoas/pessoa/banimento"),
            ("DELETE", "/api/servidores/cs2/convites/convite"),
        ] {
            assert!(session_revoked(method, path, 401), "{method} {path}");
            assert!(!session_revoked(method, path, 404), "{method} {path}");
        }
        assert!(!session_revoked("GET", "/api/servidor", 401));
        assert!(!session_revoked("GET", "/api/servidores-extra/cs2", 401));
        assert!(!session_revoked("GET", "/api/servidores/cs2/extra", 401));
        assert!(!session_revoked("GET", "/api/servidores/%2f/pessoas", 401));
    }

    #[test]
    fn rotas_de_exclusao_e_exportacao_passam_pela_ponte() {
        for (metodo, rota) in [
            ("DELETE", "/api/eu/conta"),
            ("POST", "/api/eu/exclusao/passkey/opcoes"),
            ("GET", "/api/eu/dados"),
        ] {
            assert!(rota_valida(rota), "{metodo} {rota}");
            assert!(rota_autenticada(metodo, rota), "{metodo} {rota}");
        }
        for (metodo, rota) in [
            ("POST", "/api/eu/conta"),
            ("GET", "/api/eu/exclusao/passkey/opcoes"),
            ("DELETE", "/api/eu/dados"),
        ] {
            assert!(!rota_autenticada(metodo, rota), "{metodo} {rota}");
        }
    }

    #[test]
    fn so_exclusao_confirmada_ou_logout_bem_sucedido_limpa_sessao() {
        for (metodo, rota, status, limpa) in [
            ("DELETE", "/api/eu/conta", 204, true),
            ("DELETE", "/api/eu/conta", 200, false),
            ("DELETE", "/api/eu/conta", 403, false),
            ("POST", "/api/eu/conta", 204, false),
            ("POST", "/api/eu/exclusao/passkey/opcoes", 200, false),
            ("GET", "/api/eu/dados", 200, false),
            ("POST", "/api/sair", 204, true),
            ("POST", "/api/sair", 200, true),
            ("POST", "/api/sair", 500, false),
        ] {
            assert_eq!(
                saida_confirmada(metodo, rota, status),
                limpa,
                "{metodo} {rota} {status}"
            );
        }
    }

    #[test]
    fn aceita_https_e_http_so_na_rede_local() {
        assert_eq!(
            origem("https://stackcall.example.test/").unwrap(),
            "https://stackcall.example.test"
        );
        assert_eq!(
            origem("http://192.168.0.10:8080").unwrap(),
            "http://192.168.0.10:8080"
        );
        assert!(origem("http://localhost:3000").is_ok());
        assert!(origem("http://example.test").is_err());
        assert!(origem("http://8.8.8.8").is_err());
        assert!(origem("https://user:pw@example.test").is_err());
        assert!(origem("ftp://example.test").is_err());
        assert!(origem("javascript:alert(1)").is_err());
    }

    #[test]
    fn rota_fica_dentro_da_api() {
        assert!(rota_valida("/api/eu"));
        assert!(rota_valida("/api/grupos/12/salas"));
        assert!(!rota_valida("/media/x.webp"));
        assert!(!rota_valida("/api/../admin"));
        assert!(!rota_valida("/api//evil.test"));
        assert!(!rota_valida("/api/eu@evil.test"));
        assert!(!rota_valida("/api/eu\n"));
    }
}
