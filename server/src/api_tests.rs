use super::*;

mod communities;
mod community_invites;
mod community_moderation;
mod community_rooms;
mod community_social;
use axum::{
    body::{Body, to_bytes},
    http::Request,
    routing::post,
};
use livekit_api::access_token::TokenVerifier;
use serde_json::Value;
use std::sync::atomic::{AtomicU16, Ordering};
use tower::ServiceExt;

const TEST_DEFAULT_SERVER: &str = "00000000000000000000000000000000";

fn default_media(room: &str) -> String {
    rooms::media_room(TEST_DEFAULT_SERVER, room)
}

fn fixture_room_name(room: &str) -> String {
    if rooms::split_media_room(room).is_some() {
        room.to_owned()
    } else {
        default_media(room)
    }
}

fn default_logical(room: &str) -> &str {
    match rooms::split_media_room(room) {
        Some((TEST_DEFAULT_SERVER, logical)) => logical,
        _ => room,
    }
}

struct Fixture {
    app: Router,
    config: Arc<Config>,
    owner_code: String,
    online: Arc<Mutex<Vec<String>>>,
    subrooms: Arc<Mutex<HashMap<String, Vec<String>>>>,
    commands: Arc<Mutex<Vec<&'static str>>>,
    kicked: Arc<Mutex<Vec<String>>>,
    member_media: Arc<Mutex<Vec<Value>>>,
    kick_status: Arc<AtomicU16>,
    deleted_rooms: Arc<Mutex<Vec<String>>>,
    delete_status: Arc<AtomicU16>,
    livekit: tokio::task::JoinHandle<()>,
}

impl Drop for Fixture {
    fn drop(&mut self) {
        self.livekit.abort();
        let _ = std::fs::remove_file(&self.config.erasure_log);
        let _ = std::fs::remove_file(self.config.erasure_log.with_extension("sqlite3"));
    }
}

async fn fixture(members_can_invite: bool) -> Fixture {
    fixture_with_sleep(members_can_invite, None).await
}

async fn fixture_with_sleep(members_can_invite: bool, idle: Option<Duration>) -> Fixture {
    fixture_with_flags(members_can_invite, idle, false, false).await
}

async fn fixture_with_flags(
    members_can_invite: bool,
    idle: Option<Duration>,
    require_upload: bool,
    require_media: bool,
) -> Fixture {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let internal_url: Url = format!("http://{}", listener.local_addr().unwrap())
        .parse()
        .unwrap();
    let online = Arc::new(Mutex::new(Vec::<String>::new()));
    let subrooms = Arc::new(Mutex::new(HashMap::<String, Vec<String>>::new()));
    let commands = Arc::new(Mutex::new(Vec::new()));
    let kicked = Arc::new(Mutex::new(Vec::<String>::new()));
    let member_media = Arc::new(Mutex::new(Vec::<Value>::new()));
    let kick_status = Arc::new(AtomicU16::new(200));
    let deleted_rooms = Arc::new(Mutex::new(Vec::new()));
    let delete_status = Arc::new(AtomicU16::new(200));
    let livekit = tokio::spawn({
        let online = online.clone();
        let subrooms = subrooms.clone();
        let commands = commands.clone();
        let kicked = kicked.clone();
        let member_media = member_media.clone();
        let kick_status = kick_status.clone();
        let deleted_rooms = deleted_rooms.clone();
        let delete_status = delete_status.clone();
        async move {
            let api = Router::new()
                .route(
                    "/start",
                    post({
                        let commands = commands.clone();
                        move || async move {
                            commands.lock().unwrap().push("start");
                            StatusCode::NO_CONTENT
                        }
                    }),
                )
                .route(
                    "/stop",
                    post(move || async move {
                        commands.lock().unwrap().push("stop");
                        StatusCode::NO_CONTENT
                    }),
                )
                .route(
                    "/twirp/livekit.RoomService/ListRooms",
                    post({
                        let subrooms = subrooms.clone();
                        move || async move {
                            let mut rooms = vec![json!({"name":default_media("room-in-use")})];
                            rooms.extend(
                                subrooms
                                    .lock()
                                    .unwrap()
                                    .keys()
                                    .map(|name| json!({"name":fixture_room_name(name)})),
                            );
                            Json(json!({"rooms":rooms}))
                        }
                    }),
                )
                .route(
                    "/twirp/livekit.RoomService/DeleteRoom",
                    post({
                        let subrooms = subrooms.clone();
                        move |headers: axum::http::HeaderMap, Json(body): Json<Value>| async move {
                            let token = headers[header::AUTHORIZATION]
                                .to_str()
                                .unwrap()
                                .strip_prefix("Bearer ")
                                .unwrap();
                            assert!(
                                TokenVerifier::with_api_key("test_key", "test_secret")
                                    .verify(token)
                                    .unwrap()
                                    .video
                                    .room_create
                            );
                            let room = body["room"].as_str().unwrap();
                            deleted_rooms.lock().unwrap().push(room.to_owned());
                            let status =
                                StatusCode::from_u16(delete_status.load(Ordering::Relaxed))
                                    .unwrap();
                            if status.is_success() {
                                let mut rooms = subrooms.lock().unwrap();
                                if rooms.remove(room).is_none()
                                    && (default_logical(room) == room
                                        || rooms.remove(default_logical(room)).is_none())
                                {
                                    return StatusCode::NOT_FOUND;
                                }
                            }
                            status
                        }
                    }),
                )
                .route(
                    "/twirp/livekit.RoomService/ListParticipants",
                    post(move |Json(body): Json<Value>| async move {
                        let room = body["room"].as_str().unwrap();
                        let people = if room == default_media("room-in-use") {
                            online.lock().unwrap().clone()
                        } else {
                            let rooms = subrooms.lock().unwrap();
                            rooms
                                .get(room)
                                .or_else(|| rooms.get(default_logical(room)))
                                .cloned()
                                .unwrap_or_default()
                        };
                        let identities: Vec<_> = people
                            .iter()
                            .map(|id| {
                                json!({"identity": id, "tracks": [
                                    {"sid":"microphone", "source":"MICROPHONE"},
                                    {"sid":"screen-audio", "source":"SCREEN_SHARE_AUDIO"}
                                ]})
                            })
                            .collect();
                        Json(json!({"participants": identities}))
                    }),
                )
                .route(
                    "/twirp/livekit.RoomService/MutePublishedTrack",
                    post(|Json(body): Json<Value>| async move {
                        assert_eq!(body["room"], default_media("room-in-use"));
                        assert_eq!(body["trackSid"], "microphone");
                        assert_eq!(body["muted"], true);
                        StatusCode::OK
                    }),
                )
                .route(
                    "/twirp/livekit.RoomService/MoveParticipant",
                    post(
                        |headers: axum::http::HeaderMap, Json(body): Json<Value>| async move {
                            let jwt = headers[header::AUTHORIZATION]
                                .to_str()
                                .unwrap()
                                .strip_prefix("Bearer ")
                                .unwrap();
                            let claims = TokenVerifier::with_api_key("test_key", "test_secret")
                                .verify(jwt)
                                .unwrap();
                            assert_eq!(claims.video.room, body["room"]);
                            assert_eq!(claims.video.destination_room, body["destinationRoom"]);
                            (
                                StatusCode::INTERNAL_SERVER_ERROR,
                                Json(json!({"code":"unknown","msg":"not implemented"})),
                            )
                        },
                    ),
                )
                .route(
                    "/twirp/livekit.RoomService/UpdateParticipant",
                    post({
                        let member_media = member_media.clone();
                        let kick_status = kick_status.clone();
                        move |Json(body): Json<Value>| async move {
                            member_media.lock().unwrap().push(body);
                            StatusCode::from_u16(kick_status.load(Ordering::Relaxed)).unwrap()
                        }
                    }),
                )
                .route(
                    "/twirp/livekit.RoomService/RemoveParticipant",
                    post(move |Json(body): Json<Value>| async move {
                        member_media.lock().unwrap().push(body.clone());
                        kicked
                            .lock()
                            .unwrap()
                            .push(body["identity"].as_str().unwrap().into());
                        StatusCode::from_u16(kick_status.load(Ordering::Relaxed)).unwrap()
                    }),
                );
            axum::serve(listener, api).await.unwrap();
        }
    });
    let mut db = db::open(":memory:").unwrap();
    db::settings(
        &mut db,
        Some("Galera teste"),
        Some(if members_can_invite { "true" } else { "false" }),
    )
    .unwrap();
    let owner_code = invites::bootstrap(&mut db, false).unwrap().unwrap();
    assert!(invites::bootstrap(&mut db, false).unwrap().is_none());
    let config = Arc::new(Config {
        sleep: idle.map(|idle| sleep::Sleep::new(idle, internal_url.clone()).unwrap()),
        public_url: "https://example.test/".parse().unwrap(),
        image_jobs: Arc::new(tokio::sync::Semaphore::new(1)),
        db: Mutex::new(db),
        erasure_log: std::env::temp_dir()
            .join(format!("stackcall-erasure-test-{}.jsonl", auth::id())),
        livekit: livekit::LiveKit::new(
            "test_key".into(),
            "test_secret".into(),
            "wss://example.test/rtc".into(),
            internal_url,
        )
        .unwrap(),
        trusted_proxy: Some("127.0.0.1".parse().unwrap()),
        invite_attempts: Mutex::default(),
        api_attempts: Mutex::default(),
        account_attempts: Mutex::default(),
        token_requests: Mutex::default(),
        token_attempts: Mutex::default(),
        accounts: auth::Accounts::new(),
        uploads: upload::Uploads::new(require_upload),
        require_media_session: require_media,
    });
    Fixture {
        app: app(config.clone()),
        config,
        owner_code,
        online,
        subrooms,
        commands,
        kicked,
        member_media,
        kick_status,
        deleted_rooms,
        delete_status,
        livekit,
    }
}

fn request(
    method: Method,
    uri: &str,
    token: Option<&str>,
    body: Body,
    peer: SocketAddr,
) -> Request<Body> {
    let mut req = Request::builder()
        .method(method)
        .uri(uri)
        .header(header::CONTENT_TYPE, "application/json");
    if let Some(session) = token {
        req = req.header(header::AUTHORIZATION, format!("Bearer {session}"));
    }
    let mut req = req.body(body).unwrap();
    req.extensions_mut().insert(ConnectInfo(peer));
    req
}

async fn send(
    app: &Router,
    method: Method,
    uri: &str,
    token: Option<&str>,
    value: Value,
) -> (StatusCode, Value) {
    let req = request(
        method,
        uri,
        token,
        Body::from(value.to_string()),
        "192.0.2.200:1234".parse().unwrap(),
    );
    result(app, req).await
}

async fn result(app: &Router, req: Request<Body>) -> (StatusCode, Value) {
    let response = app.clone().oneshot(req).await.unwrap();
    let status = response.status();
    let raw = to_bytes(response.into_body(), 64 * 1024).await.unwrap();
    (status, serde_json::from_slice(&raw).unwrap_or(Value::Null))
}

async fn join(app: &Router, code: &str, name: &str) -> Value {
    let (code_status, account) = send(
        app,
        Method::POST,
        &format!("/api/convites/{code}/aceitar"),
        None,
        json!({"nome":name, "aparelho":"PC teste"}),
    )
    .await;
    assert_eq!(code_status, StatusCode::CREATED, "{account}");
    account
}

fn session(account: &Value) -> &str {
    account["sessao"].as_str().unwrap()
}

async fn enable_password(app: &Router, account: &Value, login: &str) {
    let token = Some(session(account));
    assert_eq!(
        send(
            app,
            Method::PUT,
            "/api/conta/login",
            token,
            json!({"login": login})
        )
        .await
        .0,
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        send(
            app,
            Method::PUT,
            "/api/conta/senha",
            token,
            json!({"nova": "senha de teste longa"})
        )
        .await
        .0,
        StatusCode::NO_CONTENT
    );
}

#[tokio::test]
async fn data_export_contains_only_the_requesters_data() {
    let fixture = fixture(false).await;
    let app = &fixture.app;
    let owner = join(app, &fixture.owner_code, "Dono").await;
    let other = member(app, session(&owner)).await;
    {
        let db = fixture.config.db.lock().unwrap();
        let room: String = db
            .query_row("SELECT id FROM salas LIMIT 1", [], |row| row.get(0))
            .unwrap();
        for (account, text) in [(&owner, "Minha mensagem"), (&other, "Mensagem alheia")] {
            db.execute(
                "INSERT INTO mensagens (id, sala_id, usuario_id, texto, criado_em) VALUES (?1, ?2, ?3, ?4, 123)",
                rusqlite::params![auth::id(), room, id(account), text],
            )
            .unwrap();
        }
        db.execute("INSERT INTO midias VALUES ('own', X'010203')", [])
            .unwrap();
        db.execute(
            "UPDATE usuarios SET avatar = 'own' WHERE id = ?1",
            [id(&owner)],
        )
        .unwrap();
    }
    assert_eq!(
        send(app, Method::GET, "/api/eu/dados", None, Value::Null)
            .await
            .0,
        StatusCode::UNAUTHORIZED
    );
    let req = request(
        Method::GET,
        "/api/eu/dados",
        Some(session(&owner)),
        Body::empty(),
        "192.0.2.11:1234".parse().unwrap(),
    );
    let response = app.clone().oneshot(req).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(
        response.headers()[header::CONTENT_DISPOSITION],
        "attachment; filename=\"stackcall-dados.json\""
    );
    assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
    let data: Value =
        serde_json::from_slice(&to_bytes(response.into_body(), 65_536).await.unwrap()).unwrap();
    assert_eq!(data["perfil"]["id"], id(&owner));
    assert_eq!(data["perfil"]["avatar"], "data:image/webp;base64,AQID");
    assert_eq!(data["mensagens"].as_array().unwrap().len(), 1);
    assert_eq!(data["mensagens"][0]["texto"], "Minha mensagem");
    assert_eq!(data["aparelhos"].as_array().unwrap().len(), 1);
    assert_eq!(data["aparelhos"][0]["atual"], true);
    for forbidden in ["senha_hash", "token_hash", "sessao", "Mensagem alheia"] {
        assert!(!data.to_string().contains(forbidden));
    }
}

#[tokio::test]
async fn password_deletion_removes_credentials_and_replays_over_a_pre_deletion_snapshot() {
    let fixture = fixture(false).await;
    let app = &fixture.app;
    let owner = join(app, &fixture.owner_code, "Dono").await;
    let account = member(app, session(&owner)).await;
    enable_password(app, &account, "conta.teste").await;
    let token = Some(session(&account));
    let route = "/api/eu/conta";
    assert_eq!(
        send(
            app,
            Method::DELETE,
            route,
            token,
            json!({"senha_atual":"incorreta"})
        )
        .await
        .0,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        send(app, Method::GET, "/api/eu", token, Value::Null)
            .await
            .0,
        StatusCode::OK
    );
    let snapshot = fixture.config.erasure_log.with_extension("sqlite3");
    {
        let db = fixture.config.db.lock().unwrap();
        let room: String = db
            .query_row("SELECT id FROM salas LIMIT 1", [], |row| row.get(0))
            .unwrap();
        db.execute(
            "INSERT INTO mensagens (id, sala_id, usuario_id, texto, criado_em) VALUES ('m', ?1, ?2, 'mensagem', 0)",
            rusqlite::params![room, id(&account)],
        )
        .unwrap();
        db.execute(
            "INSERT INTO midias VALUES ('shared', X'01'), ('orphan', X'02')",
            [],
        )
        .unwrap();
        db.execute(
            "UPDATE usuarios SET avatar = 'shared', banner = 'orphan' WHERE id = ?1",
            [id(&account)],
        )
        .unwrap();
        db.execute(
            "UPDATE usuarios SET avatar = 'shared' WHERE id = ?1",
            [id(&owner)],
        )
        .unwrap();
        db.execute("INSERT INTO moderacao_log (autor_id, acao, sala_id, usuario_id) VALUES (?1, 'mover', ?2, ?3)",
            rusqlite::params![id(&account), room, id(&account)]).unwrap();
        db.execute("VACUUM INTO ?1", [snapshot.to_str().unwrap()])
            .unwrap();
    }
    let req = request(
        Method::DELETE,
        route,
        token,
        Body::from(json!({"senha_atual":"senha de teste longa"}).to_string()),
        "192.0.2.11:1234".parse().unwrap(),
    );
    let response = app.clone().oneshot(req).await.unwrap();
    assert_eq!(response.status(), StatusCode::NO_CONTENT);
    assert!(
        response.headers()[header::SET_COOKIE]
            .to_str()
            .unwrap()
            .contains("Max-Age=0")
    );
    assert_eq!(
        send(app, Method::GET, "/api/eu", token, Value::Null)
            .await
            .0,
        StatusCode::UNAUTHORIZED
    );
    let line: Value = serde_json::from_str(
        std::fs::read_to_string(&fixture.config.erasure_log)
            .unwrap()
            .trim(),
    )
    .unwrap();
    assert_eq!(line["id"], id(&account));
    assert_eq!(line.as_object().unwrap().len(), 2);
    fn check_erasure(db: &rusqlite::Connection, id: &str) {
        let state: (i64, i64, i64, i64, i64, i64) = db.query_row(
            "SELECT (SELECT count(*) FROM usuarios WHERE id = ?1), (SELECT count(*) FROM sessoes WHERE usuario_id = ?1),
                    (SELECT count(*) FROM mensagens WHERE usuario_id = ?1),
                    (SELECT count(*) FROM livekit_desconexoes WHERE usuario_id = ?1),
                    (SELECT count(*) FROM midias WHERE hash = 'shared'),
                    (SELECT count(*) FROM moderacao_log WHERE autor_id IS NULL AND usuario_id IS NULL)", [id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?, row.get(5)?)),
        ).unwrap();
        assert_eq!(state, (0, 0, 0, 1, 1, 1));
        assert!(
            !db.query_row(
                "SELECT EXISTS (SELECT 1 FROM midias WHERE hash = 'orphan')",
                [],
                |row| row.get::<_, bool>(0)
            )
            .unwrap()
        );
        assert!(
            db.prepare("PRAGMA foreign_key_check")
                .unwrap()
                .query([])
                .unwrap()
                .next()
                .unwrap()
                .is_none()
        );
    }
    check_erasure(&fixture.config.db.lock().unwrap(), id(&account));
    let mut restored = db::open(&snapshot).unwrap();
    auth::replay_erasures(&mut restored, &fixture.config.erasure_log).unwrap();
    auth::replay_erasures(&mut restored, &fixture.config.erasure_log).unwrap();
    check_erasure(&restored, id(&account));
}

#[tokio::test]
async fn account_deletion_protects_the_owner_and_rejects_a_login_ceremony() {
    let fixture = fixture(false).await;
    let app = &fixture.app;
    let owner = join(app, &fixture.owner_code, "Dono").await;
    let member = member(app, session(&owner)).await;
    let route = "/api/eu/conta";
    let (status, body) = send(
        app,
        Method::DELETE,
        route,
        Some(session(&member)),
        json!({"senha_atual":123}),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert!(body["erro"].is_string());

    let mut cross_origin = passkey_request(
        route,
        Some(session(&member)),
        None,
        json!({"senha_atual":"qualquer"}),
    );
    *cross_origin.method_mut() = Method::DELETE;
    cross_origin
        .headers_mut()
        .insert(header::ORIGIN, "https://other.test".parse().unwrap());
    assert_eq!(result(app, cross_origin).await.0, StatusCode::FORBIDDEN);

    let (status, body) = send(
        app,
        Method::DELETE,
        route,
        Some(session(&owner)),
        json!({"senha_atual":"qualquer"}),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(body["codigo"], "transferencia_dono_necessaria");

    let (status, body) = result(
        app,
        passkey_request(
            "/api/eu/exclusao/passkey/opcoes",
            Some(session(&member)),
            None,
            json!({}),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(body["codigo"], "passkey_indisponivel");
    let (cookie, _) = passkey_options(app, "/api/entrar/passkey/opcoes", None).await;
    let mut wrong_ceremony = passkey_request(
        route,
        Some(session(&member)),
        Some(&cookie),
        json!({"credencial":{}}),
    );
    *wrong_ceremony.method_mut() = Method::DELETE;
    assert_eq!(result(app, wrong_ceremony).await.0, StatusCode::FORBIDDEN);

    assert_eq!(
        auth::transfer_owner(&mut fixture.config.db.lock().unwrap(), id(&member)),
        Err(StatusCode::CONFLICT)
    );
    enable_password(app, &member, "sucessor.teste").await;
    auth::transfer_owner(&mut fixture.config.db.lock().unwrap(), id(&member)).unwrap();
    assert_eq!(
        send(
            app,
            Method::DELETE,
            route,
            Some(session(&member)),
            json!({"senha_atual":"senha de teste longa"})
        )
        .await
        .0,
        StatusCode::CONFLICT
    );
    enable_password(app, &owner, "antigo.dono").await;
    assert_eq!(
        send(
            app,
            Method::DELETE,
            route,
            Some(session(&owner)),
            json!({"senha_atual":"senha de teste longa"})
        )
        .await
        .0,
        StatusCode::NO_CONTENT
    );
}

#[tokio::test]
async fn guests_are_physically_removed_only_fourteen_days_after_expiration() {
    let fixture = fixture(false).await;
    let app = &fixture.app;
    let owner = join(app, &fixture.owner_code, "Dono").await;
    let recent = guest(app, &owner).await;
    let old = guest(app, &owner).await;
    {
        let db = fixture.config.db.lock().unwrap();
        for (account, days) in [(&recent, 13), (&old, 14)] {
            db.execute(
                "UPDATE usuarios SET convidado_ate = unixepoch() - ?1 * 86400 WHERE id = ?2",
                rusqlite::params![days, id(account)],
            )
            .unwrap();
        }
    }
    sleep::expire_guests(fixture.config.clone()).await.unwrap();
    auth::purge_expired_guests(fixture.config.clone())
        .await
        .unwrap();
    let db = fixture.config.db.lock().unwrap();
    let recent_exists: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM usuarios WHERE id = ?1 AND removido_em IS NOT NULL)",
            [id(&recent)],
            |row| row.get(0),
        )
        .unwrap();
    let old_exists: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM usuarios WHERE id = ?1)",
            [id(&old)],
            |row| row.get(0),
        )
        .unwrap();
    assert!(recent_exists);
    assert!(!old_exists);
    let line: Value = serde_json::from_str(
        std::fs::read_to_string(&fixture.config.erasure_log)
            .unwrap()
            .trim(),
    )
    .unwrap();
    assert_eq!(line["id"], id(&old));
}

async fn assert_invite_redirect(app: &Router, code: &str, fragment_code: &str) {
    let redirect = app
        .clone()
        .oneshot(request(
            Method::GET,
            &format!("/c/{code}"),
            None,
            Body::empty(),
            "192.0.2.201:1234".parse().unwrap(),
        ))
        .await
        .unwrap();
    assert_eq!(redirect.status(), StatusCode::FOUND);
    assert_eq!(
        redirect.headers()[header::LOCATION].to_str().unwrap(),
        format!("/app/#convite={fragment_code}")
    );
    assert_eq!(redirect.headers()[header::CACHE_CONTROL], "no-store");
    assert_eq!(redirect.headers()[header::REFERRER_POLICY], "no-referrer");
    assert!(
        to_bytes(redirect.into_body(), 4096)
            .await
            .unwrap()
            .is_empty()
    );
}

#[tokio::test]
async fn unavailable_invite_links_redirect_to_the_existing_web_error_flow() {
    let fixture = fixture(false).await;
    let app = &fixture.app;
    let missing = auth::id();
    for (code, fragment_code) in [
        (missing.as_str(), missing.as_str()),
        ("abcDEF_123", "abcDEF_123"),
        ("bad", "invalido"),
        ("abcdef%26entrar%3Dabc123", "invalido"),
    ] {
        assert_invite_redirect(app, code, fragment_code).await;
        assert_eq!(
            send(
                app,
                Method::GET,
                &format!("/api/convites/{fragment_code}"),
                None,
                Value::Null
            )
            .await,
            (
                StatusCode::NOT_FOUND,
                json!({"erro":"Convite indisponível"})
            )
        );
    }
}

#[tokio::test]
async fn api_and_token_limits_are_independent_for_four_accounts_on_one_ip() {
    let fixture = fixture(false).await;
    let app = &fixture.app;
    let owner = join(app, &fixture.owner_code, "Dono").await;
    let accounts = [
        member(app, session(&owner)).await,
        member(app, session(&owner)).await,
        member(app, session(&owner)).await,
        owner,
    ];
    let room: String = fixture
        .config
        .db
        .lock()
        .unwrap()
        .query_row("SELECT id FROM salas", [], |row| row.get(0))
        .unwrap();
    let token = format!("/api/salas/{room}/token");
    let team = format!("/api/salas/{room}/cs2/token");
    for account in &accounts {
        for _ in 0..5 {
            for route in ["/api/pessoas", "/api/boras"] {
                assert_eq!(
                    send(app, Method::GET, route, Some(session(account)), Value::Null)
                        .await
                        .0,
                    StatusCode::OK
                );
            }
        }
        assert_eq!(
            send(
                app,
                Method::POST,
                &token,
                Some(session(account)),
                Value::Null
            )
            .await
            .0,
            StatusCode::OK
        );
    }
    let first = session(&accounts[0]);
    for _ in 0..50 {
        assert_eq!(
            send(app, Method::GET, "/api/eu", Some(first), Value::Null)
                .await
                .0,
            StatusCode::OK
        );
    }
    let mut cookie = request(
        Method::GET,
        "/api/eu",
        None,
        Body::empty(),
        "192.0.2.201:1234".parse().unwrap(),
    );
    cookie.headers_mut().insert(
        header::COOKIE,
        format!("{}={first}", auth::COOKIE).parse().unwrap(),
    );
    assert_eq!(result(app, cookie).await.0, StatusCode::TOO_MANY_REQUESTS);
    for _ in 0..11 {
        assert_eq!(
            send(app, Method::POST, &team, Some(first), json!({"time":"ct"}))
                .await
                .0,
            StatusCode::OK
        );
    }
    assert_eq!(
        send(app, Method::POST, &token, Some(first), Value::Null)
            .await
            .0,
        StatusCode::TOO_MANY_REQUESTS
    );
    assert_eq!(
        send(
            app,
            Method::POST,
            &token,
            Some(session(&accounts[1])),
            Value::Null
        )
        .await
        .0,
        StatusCode::OK
    );
}

fn id(account: &Value) -> &str {
    account["usuario"]["id"].as_str().unwrap()
}

async fn device_code(app: &Router, bearer: &str) -> Value {
    let (status, link) = send(
        app,
        Method::POST,
        "/api/aparelhos/link",
        Some(bearer),
        Value::Null,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    link["codigo"].clone()
}

async fn pair_device(app: &Router, code: Value) -> (StatusCode, Value) {
    send(
        app,
        Method::POST,
        "/api/aparelhos/entrar",
        None,
        json!({"codigo":code, "aparelho":"Segundo aparelho"}),
    )
    .await
}

#[tokio::test]
async fn members_list_and_revoke_only_other_devices_of_their_own_account() {
    let fixture = fixture(false).await;
    let app = &fixture.app;
    let owner = join(app, &fixture.owner_code, "Dono").await;
    let member = member(app, session(&owner)).await;
    let current = session(&member);
    let (status, secondary) = pair_device(app, device_code(app, current).await).await;
    assert_eq!(status, StatusCode::OK);
    let other = session(&secondary);
    fixture
        .config
        .db
        .lock()
        .unwrap()
        .execute(
            "UPDATE sessoes SET ultimo_uso = unixepoch() - 60 WHERE token_hash = ?1",
            [auth::hash(other)],
        )
        .unwrap();

    let route = "/api/eu/aparelhos";
    let (status, devices) = send(app, Method::GET, route, Some(current), Value::Null).await;
    assert_eq!(status, StatusCode::OK);
    let devices = devices.as_array().unwrap();
    assert_eq!(devices.len(), 2);
    for device in devices {
        assert_eq!(device.as_object().unwrap().len(), 5);
        assert!(device["id"].is_string());
        assert!(device["nome_aparelho"].is_string());
        assert!(device["criado_em"].as_i64().unwrap() > 0);
        assert!(device["ultimo_uso"].as_i64().unwrap() > 0);
    }
    assert_eq!(devices[0]["atual"], true);
    assert_eq!(devices[1]["atual"], false);
    assert!(
        devices[0]["ultimo_uso"].as_i64().unwrap() > devices[1]["ultimo_uso"].as_i64().unwrap()
    );
    let current_id = devices[0]["id"].as_str().unwrap();
    let other_id = devices[1]["id"].as_str().unwrap();
    let (_, foreign) = send(app, Method::GET, route, Some(session(&owner)), Value::Null).await;
    let foreign_id = foreign[0]["id"].as_str().unwrap();
    let missing = auth::id();
    let pending_other = device_code(app, other).await;
    let pending_current = device_code(app, current).await;
    for (device, expected) in [
        (current_id, StatusCode::CONFLICT),
        (foreign_id, StatusCode::NOT_FOUND),
        (&missing, StatusCode::NOT_FOUND),
        (other_id, StatusCode::NO_CONTENT),
        (other_id, StatusCode::NOT_FOUND),
    ] {
        assert_eq!(
            send(
                app,
                Method::DELETE,
                &format!("{route}/{device}"),
                Some(current),
                Value::Null
            )
            .await
            .0,
            expected
        );
    }
    assert_eq!(
        send(app, Method::GET, "/api/eu", Some(other), Value::Null)
            .await
            .0,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        send(app, Method::GET, "/api/eu", Some(current), Value::Null)
            .await
            .0,
        StatusCode::OK
    );
    assert_eq!(
        pair_device(app, pending_other).await.0,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(pair_device(app, pending_current).await.0, StatusCode::OK);
    assert!(fixture.kicked.lock().unwrap().is_empty());
}

#[tokio::test]
async fn session_expiration_rejects_old_bearers_cookies_and_device_links_before_renewal() {
    let fixture = fixture(false).await;
    let app = &fixture.app;
    let owner = join(app, &fixture.owner_code, "Dono").await;
    let bearer = session(&owner);
    let hash = auth::hash(bearer);
    let age = |created_days: i64, idle_days: i64| {
        fixture
            .config
            .db
            .lock()
            .unwrap()
            .query_row(
                "UPDATE sessoes SET criado_em = unixepoch() - ?1, ultimo_uso = unixepoch() - ?2
         WHERE token_hash = ?3 RETURNING ultimo_uso",
                rusqlite::params![created_days * 86_400, idle_days * 86_400, hash],
                |row| row.get::<_, i64>(0),
            )
            .unwrap()
    };
    let usage = || {
        fixture
            .config
            .db
            .lock()
            .unwrap()
            .query_row(
                "SELECT ultimo_uso FROM sessoes WHERE token_hash = ?1",
                [hash],
                |row| row.get::<_, i64>(0),
            )
            .unwrap()
    };
    let earlier_use = age(120, 29);
    assert_eq!(
        send(app, Method::GET, "/api/eu", Some(bearer), Value::Null)
            .await
            .0,
        StatusCode::OK
    );
    assert!(usage() > earlier_use);
    let pending = device_code(app, bearer).await;

    let idle_cutoff = age(120, 30);
    assert_eq!(
        send(app, Method::GET, "/api/eu", Some(bearer), Value::Null)
            .await
            .0,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(usage(), idle_cutoff);
    let mut web = request(
        Method::GET,
        "/api/eu",
        None,
        Body::empty(),
        "192.0.2.200:80".parse().unwrap(),
    );
    web.headers_mut().insert(
        header::COOKIE,
        format!("{}={bearer}", auth::COOKIE).parse().unwrap(),
    );
    assert_eq!(result(app, web).await.0, StatusCode::UNAUTHORIZED);
    assert_eq!(usage(), idle_cutoff);
    assert_eq!(pair_device(app, pending).await.0, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn web_cookie_renews_once_per_day_after_use() {
    let fixture = fixture(false).await;
    let owner = join(&fixture.app, &fixture.owner_code, "Dono").await;
    let bearer = session(&owner);
    let web = || {
        let mut req = request(
            Method::GET,
            "/api/eu",
            None,
            Body::empty(),
            "192.0.2.2:1234".parse().unwrap(),
        );
        req.headers_mut().insert(
            header::COOKIE,
            format!("{}={bearer}", auth::COOKIE).parse().unwrap(),
        );
        fixture.app.clone().oneshot(req)
    };
    assert!(
        !web()
            .await
            .unwrap()
            .headers()
            .contains_key(header::SET_COOKIE)
    );
    fixture.config.db.lock().unwrap().execute(
        "UPDATE sessoes SET cookie_renovado_em = unixepoch() - 86400, criado_em = unixepoch() - 10368000",
        [],
    ).unwrap();
    let (first, second) = tokio::join!(web(), web());
    let first = first.unwrap();
    let second = second.unwrap();
    assert_eq!(first.status(), StatusCode::OK);
    assert_eq!(second.status(), StatusCode::OK);
    let cookies: Vec<_> = [&first, &second]
        .into_iter()
        .filter_map(|res| res.headers().get(header::SET_COOKIE))
        .collect();
    assert_eq!(cookies.len(), 1);
    let cookie = cookies[0].to_str().unwrap();
    assert!(cookie.contains("Max-Age=2592000"));
    assert!(
        cookie.contains("HttpOnly")
            && cookie.contains("SameSite=Strict")
            && cookie.contains("Secure")
    );
}

#[tokio::test]
async fn password_login_is_optional_rate_limited_and_uses_a_generic_failure() {
    let fixture = fixture(false).await;
    let app = &fixture.app;
    let owner = join(app, &fixture.owner_code, "Dono").await;
    let account = session(&owner);
    let (status, me) = send(app, Method::GET, "/api/eu", Some(account), Value::Null).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(me["login"], Value::Null);
    assert_eq!(me["tem_senha"], false);
    assert_eq!(me["passkeys"], 0);
    assert_eq!(
        send(
            app,
            Method::PUT,
            "/api/conta/login",
            Some(account),
            json!({"login":"Rafa"})
        )
        .await
        .0,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        send(
            app,
            Method::PUT,
            "/api/conta/login",
            Some(account),
            json!({"login":"rafa"})
        )
        .await
        .0,
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        send(
            app,
            Method::PUT,
            "/api/conta/senha",
            Some(account),
            json!({"nova":"uma senha de teste"})
        )
        .await
        .0,
        StatusCode::NO_CONTENT
    );
    let hash: String = fixture
        .config
        .db
        .lock()
        .unwrap()
        .query_row(
            "SELECT senha_hash FROM usuarios WHERE id = ?1",
            [id(&owner)],
            |row| row.get(0),
        )
        .unwrap();
    assert!(hash.starts_with("$argon2id$v=19$m=19456,t=2,p=1$"));
    let (status, wrong) = send(
        app,
        Method::PUT,
        "/api/conta/senha",
        Some(account),
        json!({"atual":"incorreta","nova":"uma senha diferente"}),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert_eq!(wrong, json!({"erro":"Senha atual incorreta"}));
    assert_eq!(
        send(
            app,
            Method::DELETE,
            "/api/conta/senha",
            Some(account),
            json!({"atual":"uma senha de teste"})
        )
        .await
        .0,
        StatusCode::CONFLICT
    );
    let try_login = |login: &str, senha: &str| {
        let input = json!({"login":login,"senha":senha,"aparelho":"Notebook"});
        async move { send(app, Method::POST, "/api/entrar/senha", None, input).await }
    };
    tokio::time::pause();
    let known = try_login("rafa", "errada").await;
    let unknown = try_login("fantasma", "errada").await;
    assert_eq!(
        known,
        (
            StatusCode::UNAUTHORIZED,
            json!({"erro":"Usuário ou senha inválidos"})
        )
    );
    assert_eq!(known, unknown);
    let mut other_ip = request(
        Method::POST,
        "/api/entrar/senha",
        None,
        Body::from(
            json!({"login":"RAFA","senha":"uma senha de teste","aparelho":"Notebook"}).to_string(),
        ),
        "192.0.2.10:1234".parse().unwrap(),
    );
    other_ip.headers_mut().insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/json"),
    );
    let throttled = app.clone().oneshot(other_ip).await.unwrap();
    assert_eq!(throttled.status(), StatusCode::TOO_MANY_REQUESTS);
    assert!(throttled.headers().contains_key(header::RETRY_AFTER));
    tokio::time::advance(Duration::from_secs(2)).await;
    let (status, desktop) = try_login("RAFA", "uma senha de teste").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(id(&desktop), id(&owner));
    assert_ne!(session(&desktop), account);
}

#[tokio::test]
async fn short_device_code_exposes_preview_and_delivers_only_once() {
    let fixture = fixture(false).await;
    let app = &fixture.app;
    let owner = join(app, &fixture.owner_code, "Dono").await;
    let account = Some(session(&owner));
    let (status, grant) = send(
        app,
        Method::POST,
        "/api/entrar/codigo",
        None,
        json!({"aparelho":"PC da sala"}),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let code = grant["codigo_curto"].as_str().unwrap();
    let poll = json!({"consulta":grant["consulta"],"aparelho":"PC da sala"});
    assert_eq!(
        send(
            app,
            Method::POST,
            "/api/entrar/codigo/consulta",
            None,
            poll.clone()
        )
        .await
        .0,
        StatusCode::ACCEPTED
    );
    let preview = format!("/api/aparelhos/autorizar/{code}");
    assert_eq!(
        send(app, Method::GET, &preview, None, Value::Null).await.0,
        StatusCode::UNAUTHORIZED
    );
    let (status, details) = send(app, Method::GET, &preview, account, Value::Null).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(details["nome_aparelho"], "PC da sala");
    assert!(details["criado_em"].is_i64());
    let approve = || {
        send(
            app,
            Method::POST,
            "/api/aparelhos/autorizar",
            account,
            json!({"codigo_curto":code}),
        )
    };
    let (first, second) = tokio::join!(approve(), approve());
    assert!([first.0, second.0].contains(&StatusCode::NO_CONTENT));
    assert!([first.0, second.0].contains(&StatusCode::NOT_FOUND));
    let get = || {
        send(
            app,
            Method::POST,
            "/api/entrar/codigo/consulta",
            None,
            poll.clone(),
        )
    };
    let (first, second) = tokio::join!(get(), get());
    let (valid, expired) = if first.0 == StatusCode::OK {
        (first, second)
    } else {
        (second, first)
    };
    assert_eq!(valid.0, StatusCode::OK);
    assert_eq!(id(&valid.1), id(&owner));
    assert_eq!(expired.0, StatusCode::GONE);
}

#[tokio::test]
async fn recovery_uses_exact_redirect_replaces_credentials_and_revokes_sessions() {
    let fixture = fixture(false).await;
    let app = &fixture.app;
    let owner = join(app, &fixture.owner_code, "Dono").await;
    let member = member(app, session(&owner)).await;
    let old_pairing = device_code(app, session(&member)).await;
    let (status, link) = send(
        app,
        Method::POST,
        &format!("/api/pessoas/{}/recuperacao", id(&member)),
        Some(session(&owner)),
        Value::Null,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let link = Url::parse(link["url"].as_str().unwrap()).unwrap();
    let req = request(
        Method::GET,
        link.path(),
        None,
        Body::empty(),
        "192.0.2.3:1234".parse().unwrap(),
    );
    let redirect = app.clone().oneshot(req).await.unwrap();
    assert_eq!(redirect.status(), StatusCode::FOUND);
    let code = link.path().strip_prefix("/r/").unwrap();
    assert_eq!(
        redirect.headers()[header::LOCATION].to_str().unwrap(),
        format!("/app/#recuperar={code}")
    );
    assert_eq!(redirect.headers()[header::REFERRER_POLICY], "no-referrer");
    let preview = format!("/api/recuperacoes/{code}");
    let (status, details) = send(app, Method::GET, &preview, None, Value::Null).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(details["login"], Value::Null);
    assert!(details["expira_em"].is_i64());
    let senha = format!("{preview}/senha");
    assert_eq!(
        send(
            app,
            Method::POST,
            &senha,
            None,
            json!({"nova":"nova senha de teste","aparelho":"PC"})
        )
        .await
        .0,
        StatusCode::BAD_REQUEST
    );
    let (status, recovered) = send(
        app,
        Method::POST,
        &senha,
        None,
        json!({"login":"novo.login","nova":"nova senha de teste","aparelho":"PC"}),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(id(&recovered), id(&member));
    assert_eq!(
        send(app, Method::GET, &preview, None, Value::Null).await.0,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        send(
            app,
            Method::GET,
            "/api/eu",
            Some(session(&member)),
            Value::Null
        )
        .await
        .0,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        pair_device(app, old_pairing).await.0,
        StatusCode::UNAUTHORIZED
    );
}

fn passkey_request(
    path: &str,
    session: Option<&str>,
    ceremony: Option<&str>,
    value: Value,
) -> Request<Body> {
    let mut req = request(
        Method::POST,
        path,
        None,
        Body::from(value.to_string()),
        "192.0.2.40:1234".parse().unwrap(),
    );
    req.headers_mut()
        .insert(auth::WEB_HEADER, "1".parse().unwrap());
    req.headers_mut()
        .insert(header::ORIGIN, "https://example.test".parse().unwrap());
    if let Some(token) = session {
        req.headers_mut().append(
            header::COOKIE,
            format!("{}={token}", auth::COOKIE).parse().unwrap(),
        );
    }
    if let Some(ceremony) = ceremony {
        req.headers_mut()
            .append(header::COOKIE, ceremony.parse().unwrap());
    }
    req
}

async fn passkey_options(app: &Router, path: &str, session: Option<&str>) -> (String, Value) {
    let response = app
        .clone()
        .oneshot(passkey_request(path, session, None, json!({})))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
    let cookie = response
        .headers()
        .get_all(header::SET_COOKIE)
        .iter()
        .map(|value| value.to_str().unwrap())
        .find(|cookie| cookie.starts_with("__Host-stackcall_cerimonia="))
        .unwrap();
    let (pair, attributes) = cookie.split_once("; ").unwrap();
    for required in [
        "Path=/",
        "Secure",
        "HttpOnly",
        "SameSite=Strict",
        "Max-Age=120",
    ] {
        assert!(
            attributes
                .split("; ")
                .any(|attribute| attribute == required)
        );
    }
    let pair = pair.to_owned();
    let options: Value =
        serde_json::from_slice(&to_bytes(response.into_body(), 32 * 1024).await.unwrap()).unwrap();
    assert!(options.get("cerimonia").is_none());
    assert_eq!(options["publicKey"]["timeout"], 120_000);
    assert!(options["publicKey"]["challenge"].is_string());
    (pair, options)
}

#[tokio::test]
async fn passkey_ceremony_is_single_use_bound_to_session_and_rejects_another_origin() {
    let fixture = fixture(false).await;
    let app = &fixture.app;
    let owner = join(app, &fixture.owner_code, "Dono").await;
    let first = session(&owner);
    let (_, other_device) = pair_device(app, device_code(app, first).await).await;
    let next = session(&other_device);
    let start = "/api/conta/passkeys/opcoes";
    let register = "/api/conta/passkeys";
    let (cookie, options) = passkey_options(app, start, Some(first)).await;
    assert_eq!(options["publicKey"]["rp"]["id"], "example.test");
    let selection = &options["publicKey"]["authenticatorSelection"];
    assert_eq!(selection["residentKey"], "required");
    assert_eq!(selection["userVerification"], "required");
    let registration = |session: &str, cookie: &str| {
        passkey_request(
            register,
            Some(session),
            Some(cookie),
            json!({"credencial":{}, "nome":"Autenticador"}),
        )
    };
    assert_eq!(
        result(app, registration(next, &cookie)).await.0,
        StatusCode::UNAUTHORIZED
    );

    let (cookie, _) = passkey_options(app, start, Some(first)).await;
    let (a, b) = tokio::join!(
        result(app, registration(first, &cookie)),
        result(app, registration(first, &cookie))
    );
    assert!(
        [
            (StatusCode::BAD_REQUEST, StatusCode::UNAUTHORIZED),
            (StatusCode::UNAUTHORIZED, StatusCode::BAD_REQUEST)
        ]
        .contains(&(a.0, b.0))
    );

    let mut other_origin = passkey_request(start, Some(first), None, json!({}));
    other_origin.headers_mut().insert(
        header::ORIGIN,
        "https://outra.example.test".parse().unwrap(),
    );
    assert_eq!(result(app, other_origin).await.0, StatusCode::FORBIDDEN);
    let (cookie, discoverable) = passkey_options(app, "/api/entrar/passkey/opcoes", None).await;
    assert_eq!(discoverable["publicKey"]["userVerification"], "required");
    assert!(
        discoverable["publicKey"]["allowCredentials"]
            .as_array()
            .is_none_or(Vec::is_empty)
    );
    assert_eq!(
        result(app, registration(first, &cookie)).await.0,
        StatusCode::UNAUTHORIZED
    );
}

#[tokio::test]
async fn passkey_challenge_expires_and_registration_reports_only_public_metadata() {
    let fixture = fixture(false).await;
    let app = &fixture.app;
    let owner = join(app, &fixture.owner_code, "Dono").await;
    let member = member(app, session(&owner)).await;
    let token = session(&owner);
    tokio::time::pause();
    let (cookie, _) = passkey_options(app, "/api/conta/passkeys/opcoes", Some(token)).await;
    tokio::time::advance(Duration::from_secs(120)).await;
    assert_eq!(
        result(
            app,
            passkey_request(
                "/api/conta/passkeys",
                Some(token),
                Some(&cookie),
                json!({"credencial":{}, "nome":"Autenticador"})
            )
        )
        .await
        .0,
        StatusCode::UNAUTHORIZED
    );
    tokio::time::resume();

    let key_id = auth::id();
    fixture
        .config
        .db
        .lock()
        .unwrap()
        .execute(
            "INSERT INTO passkeys (id, usuario_id, credential_id, chave_publica, contador, nome)
         VALUES (?1, ?2, X'12', X'34', 0, 'Autenticador')",
            rusqlite::params![key_id, id(&owner)],
        )
        .unwrap();
    let (status, list) = send(
        app,
        Method::GET,
        "/api/conta/passkeys",
        Some(token),
        Value::Null,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(list[0].as_object().unwrap().len(), 4);
    assert_eq!(list[0]["id"], key_id);
    assert_eq!(list[0]["ultimo_uso"], Value::Null);
    let path = format!("/api/conta/passkeys/{key_id}");
    assert_eq!(
        send(
            app,
            Method::DELETE,
            &path,
            Some(session(&member)),
            Value::Null
        )
        .await
        .0,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        send(app, Method::DELETE, &path, Some(token), Value::Null)
            .await
            .0,
        StatusCode::CONFLICT
    );
    assert_eq!(
        send(
            app,
            Method::PUT,
            "/api/conta/login",
            Some(token),
            json!({"login":"rafa.teste"})
        )
        .await
        .0,
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        send(
            app,
            Method::PUT,
            "/api/conta/senha",
            Some(token),
            json!({"nova":"senha da fixture"})
        )
        .await
        .0,
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        send(app, Method::DELETE, &path, Some(token), Value::Null)
            .await
            .0,
        StatusCode::NO_CONTENT
    );
}

#[tokio::test]
async fn passkey_recovery_ceremony_cannot_be_reused_and_error_preserves_link() {
    let fixture = fixture(false).await;
    let app = &fixture.app;
    let owner = join(app, &fixture.owner_code, "Dono").await;
    let target = member(app, session(&owner)).await;
    let (status, recovery) = send(
        app,
        Method::POST,
        &format!("/api/pessoas/{}/recuperacao", id(&target)),
        Some(session(&owner)),
        Value::Null,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let link = Url::parse(recovery["url"].as_str().unwrap()).unwrap();
    let code = link.path().strip_prefix("/r/").unwrap();
    let preview = format!("/api/recuperacoes/{code}");
    let path = format!("{preview}/passkey");
    let (cookie, _) = passkey_options(app, &format!("{path}/opcoes"), None).await;
    let request = || {
        passkey_request(
            &path,
            None,
            Some(&cookie),
            json!({"credencial":{}, "aparelho":"PC", "web":true}),
        )
    };
    assert_eq!(result(app, request()).await.0, StatusCode::BAD_REQUEST);
    assert_eq!(result(app, request()).await.0, StatusCode::UNAUTHORIZED);
    assert_eq!(
        send(app, Method::GET, &preview, None, Value::Null).await.0,
        StatusCode::OK
    );
}

async fn make_invite(app: &Router, owner: &str) -> Value {
    let (status, invite) = send(app, Method::POST, "/api/convites", Some(owner), json!({})).await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(invite["usos_max"], 1);
    invite
}

#[tokio::test]
async fn invite_login_conflict_keeps_invite_available_and_login_is_private() {
    let fixture = fixture(false).await;
    let app = &fixture.app;
    let owner = join(app, &fixture.owner_code, "Dono").await;
    let token = Some(session(&owner));
    assert_eq!(
        send(
            app,
            Method::PUT,
            "/api/conta/login",
            token,
            json!({"login":"dono.teste"})
        )
        .await
        .0,
        StatusCode::NO_CONTENT
    );
    let invite = make_invite(app, session(&owner)).await;
    let path = format!(
        "/api/convites/{}/aceitar",
        invite["codigo"].as_str().unwrap()
    );
    let accept = |login: &str| {
        send(
            app,
            Method::POST,
            &path,
            None,
            json!({"nome":"Amigo", "aparelho":"PC", "login":login}),
        )
    };
    assert_eq!(accept("inválido").await.0, StatusCode::BAD_REQUEST);
    assert_eq!(accept("dono.teste").await.0, StatusCode::CONFLICT);
    let (status, account) = accept("novo.amigo").await;
    assert_eq!(status, StatusCode::CREATED);
    let (status, me) = send(
        app,
        Method::GET,
        "/api/eu",
        Some(session(&account)),
        Value::Null,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(me["login"], "novo.amigo");
    assert_eq!(me["tem_senha"], false);
    assert_eq!(me["passkeys"], 0);
    let (status, people) = send(app, Method::GET, "/api/pessoas", token, Value::Null).await;
    assert_eq!(status, StatusCode::OK);
    let visible = people
        .as_array()
        .unwrap()
        .iter()
        .find(|person| person["id"] == id(&account))
        .unwrap();
    for field in [
        "login",
        "tem_senha",
        "passkeys",
        "senha_hash",
        "credential_id",
    ] {
        assert!(visible.get(field).is_none());
    }
}

#[tokio::test]
async fn new_account_methods_forbid_guests_and_recovery_rechecks_issuer_role() {
    let fixture = fixture(false).await;
    let app = &fixture.app;
    let owner = join(app, &fixture.owner_code, "Dono").await;
    let admin = member(app, session(&owner)).await;
    let target = member(app, session(&owner)).await;
    let guest = guest(app, &owner).await;
    let guest_token = Some(session(&guest));
    for (method, path, payload) in [
        (Method::PUT, "/api/conta/login", json!({"login":"visita"})),
        (
            Method::PUT,
            "/api/conta/senha",
            json!({"nova":"senha longa de teste"}),
        ),
        (
            Method::DELETE,
            "/api/conta/senha",
            json!({"atual":"senha longa de teste"}),
        ),
        (Method::GET, "/api/conta/passkeys", Value::Null),
        (Method::POST, "/api/conta/passkeys/opcoes", Value::Null),
        (
            Method::POST,
            "/api/conta/passkeys",
            json!({"credencial":{},"nome":"PC"}),
        ),
        (
            Method::DELETE,
            "/api/conta/passkeys/00000000000000000000000000000000",
            Value::Null,
        ),
    ] {
        assert_eq!(
            send(app, method, path, guest_token, payload).await.0,
            StatusCode::FORBIDDEN,
            "{path}"
        );
    }
    let role = format!("/api/pessoas/{}/cargo", id(&admin));
    assert_eq!(
        send(
            app,
            Method::PUT,
            &role,
            Some(session(&owner)),
            json!({"cargo":"admin"})
        )
        .await
        .0,
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        send(
            app,
            Method::POST,
            &format!("/api/pessoas/{}/recuperacao", id(&owner)),
            Some(session(&admin)),
            Value::Null
        )
        .await
        .0,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        send(
            app,
            Method::POST,
            &format!("/api/pessoas/{}/recuperacao", id(&guest)),
            Some(session(&owner)),
            Value::Null
        )
        .await
        .0,
        StatusCode::NOT_FOUND
    );
    let (status, recovery) = send(
        app,
        Method::POST,
        &format!("/api/pessoas/{}/recuperacao", id(&target)),
        Some(session(&owner)),
        Value::Null,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let recovery = Url::parse(recovery["url"].as_str().unwrap()).unwrap();
    let code = recovery.path().strip_prefix("/r/").unwrap();
    let preview = format!("/api/recuperacoes/{code}");
    assert_eq!(
        send(app, Method::GET, &preview, None, Value::Null).await.0,
        StatusCode::OK
    );
    fixture
        .config
        .db
        .lock()
        .unwrap()
        .execute(
            "UPDATE recuperacoes SET criado_por = ?1 WHERE codigo_hash = ?2",
            rusqlite::params![id(&admin), auth::hash(code)],
        )
        .unwrap();
    assert_eq!(
        send(app, Method::GET, &preview, None, Value::Null).await.0,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        send(
            app,
            Method::POST,
            &format!("{preview}/senha"),
            None,
            json!({"login":"fixo", "nova":"senha longa de teste", "aparelho":"PC"})
        )
        .await
        .0,
        StatusCode::NOT_FOUND
    );
}

#[tokio::test]
async fn local_recovery_restores_the_same_fixed_account_once_after_all_sessions_expire() {
    let fixture = fixture(false).await;
    let app = &fixture.app;
    let owner = join(app, &fixture.owner_code, "Dono").await;
    let removed = member(app, session(&owner)).await;
    let guest = guest(app, &owner).await;
    let (link, deadline) = {
        let mut conn = fixture.config.db.lock().unwrap();
        conn.execute(
            "UPDATE sessoes SET ultimo_uso = unixepoch() - 30 * 86400 WHERE usuario_id = ?1",
            [id(&owner)],
        )
        .unwrap();
        conn.execute(
            "UPDATE usuarios SET removido_em = unixepoch() WHERE id = ?1",
            [id(&removed)],
        )
        .unwrap();
        for account in [&guest, &removed] {
            assert!(
                auth::recover_device(&mut conn, &fixture.config.public_url, id(account))
                    .unwrap()
                    .is_none()
            );
        }
        let now = auth::unix_now();
        let link = auth::recover_device(&mut conn, &fixture.config.public_url, id(&owner))
            .unwrap()
            .unwrap();
        let deadline = conn.query_row(
            "SELECT expira_em FROM logins_aparelho WHERE usuario_id = ?1 AND sessao_origem_id IS NULL",
            [id(&owner)], |row| row.get::<_, i64>(0),
        ).unwrap();
        assert!(deadline >= now + 600);
        (link, deadline)
    };
    assert!(deadline <= auth::unix_now() + 600);
    let url = Url::parse(&link).unwrap();
    assert_eq!(url.scheme(), "stackcall");
    assert_eq!(url.host_str(), Some("aparelho"));
    let code = url
        .query_pairs()
        .find(|(key, _)| key == "codigo")
        .unwrap()
        .1;
    let (status, recovered) = pair_device(app, json!(code)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(id(&recovered), id(&owner));
    assert_eq!(recovered["usuario"]["papel"], "dono");
    assert_eq!(
        pair_device(app, json!(code)).await.0,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        send(
            app,
            Method::GET,
            "/api/eu",
            Some(session(&owner)),
            Value::Null
        )
        .await
        .0,
        StatusCode::UNAUTHORIZED
    );
}

async fn member(app: &Router, owner: &str) -> Value {
    let invite = make_invite(app, owner).await;
    join(app, invite["codigo"].as_str().unwrap(), "Membro").await
}

#[tokio::test]
async fn guest_invite_shows_room_and_expiration_in_profiles() {
    let fixture = fixture(false).await;
    let app = &fixture.app;
    let owner = join(app, &fixture.owner_code, "Dono").await;
    let owner_token = Some(session(&owner));
    let (_, rooms) = send(app, Method::GET, "/api/salas", owner_token, Value::Null).await;
    let room = rooms[0]["id"].as_str().unwrap();
    let before = auth::unix_now();
    let (status, invite) = send(
        app,
        Method::POST,
        "/api/convites",
        owner_token,
        json!({"tipo":"convidado", "sala_id":room}),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(invite["usos_max"], 10);
    let expected_expiry = (before + 86_400)..=(auth::unix_now() + 86_400);
    assert!(expected_expiry.contains(&invite["expira_em"].as_i64().unwrap()));
    let code = invite["codigo"].as_str().unwrap();
    let (status, preview) = send(
        app,
        Method::GET,
        &format!("/api/convites/{code}"),
        None,
        Value::Null,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(preview["tipo"], "convidado");
    assert_eq!(preview["sala"], json!({"id":room, "nome":"Geral"}));

    let (status, guest) = send(
        app,
        Method::POST,
        &format!("/api/convites/{code}/aceitar"),
        None,
        json!({"nome":"Visita"}),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(guest["sala_id"], room);
    assert_eq!(guest["usuario"]["papel"], "membro");
    let expires = guest["usuario"]["convidado_ate"].as_i64().unwrap();
    assert_eq!(
        expires,
        guest["usuario"]["criado_em"].as_i64().unwrap() + 86_400
    );
    let (status, me) = send(
        app,
        Method::GET,
        "/api/eu",
        Some(session(&guest)),
        Value::Null,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(me["convidado_ate"], expires);
    let (status, me) = send(app, Method::GET, "/api/eu", owner_token, Value::Null).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(me.get("convidado_ate"), Some(&Value::Null));

    let (status, people) = send(app, Method::GET, "/api/pessoas", owner_token, Value::Null).await;
    assert_eq!(status, StatusCode::OK);
    let profile = |account: &Value| {
        people
            .as_array()
            .unwrap()
            .iter()
            .find(|person| person["id"] == id(account))
            .unwrap()
    };
    assert_eq!(profile(&guest)["convidado_ate"], expires);
    assert_eq!(profile(&owner).get("convidado_ate"), Some(&Value::Null));
    assert_eq!(
        send(
            app,
            Method::DELETE,
            &format!("/api/salas/{room}"),
            owner_token,
            Value::Null
        )
        .await
        .0,
        StatusCode::NO_CONTENT,
    );
    let (_, preview) = send(
        app,
        Method::GET,
        &format!("/api/convites/{code}"),
        None,
        Value::Null,
    )
    .await;
    assert_eq!(preview.get("sala"), Some(&Value::Null));
    let mut browser = request(
        Method::POST,
        &format!("/api/convites/{code}/aceitar"),
        None,
        Body::from(r#"{"nome":"Outra visita"}"#),
        "192.0.2.200:80".parse().unwrap(),
    );
    browser
        .headers_mut()
        .insert(auth::WEB_HEADER, "1".parse().unwrap());
    let response = app.clone().oneshot(browser).await.unwrap();
    assert_eq!(response.status(), StatusCode::CREATED);
    let cookie = response.headers()[header::SET_COOKIE].to_str().unwrap();
    assert!(cookie.contains("HttpOnly"));
    let max_age: i64 = cookie.split_once("Max-Age=").unwrap().1.parse().unwrap();
    assert!((1..=86_400).contains(&max_age));
    let raw = to_bytes(response.into_body(), 4096).await.unwrap();
    let browser: Value = serde_json::from_slice(&raw).unwrap();
    assert!(browser.get("sessao").is_none());
    assert_eq!(browser.get("sala_id"), Some(&Value::Null));
}

async fn guest(app: &Router, owner: &Value) -> Value {
    let (status, invite) = send(
        app,
        Method::POST,
        "/api/convites",
        Some(session(owner)),
        json!({"tipo":"convidado"}),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    join(app, invite["codigo"].as_str().unwrap(), "Visita").await
}

#[tokio::test]
async fn guest_cannot_manage_or_initiate_social_actions() {
    let fixture = fixture(true).await;
    let app = &fixture.app;
    let (status, server) = send(app, Method::GET, "/api/servidor", None, Value::Null).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(server["membros_convidam"], true);
    let owner = join(app, &fixture.owner_code, "Dono").await;
    let member = member(app, session(&owner)).await;
    let invite = make_invite(app, session(&member)).await;
    let guest = guest(app, &owner).await;
    let token = Some(session(&guest));
    let (_, rooms) = send(app, Method::GET, "/api/salas", token, Value::Null).await;
    let room = rooms[0]["id"].as_str().unwrap();
    let person = id(&member);
    let guest_id = id(&guest);

    for (method, path, body) in [
        (Method::POST, "/api/salas".into(), json!({"nome":"Teste"})),
        (
            Method::PATCH,
            format!("/api/salas/{room}"),
            json!({"nome":"Teste"}),
        ),
        (Method::DELETE, format!("/api/salas/{room}"), Value::Null),
        (Method::POST, "/api/boras".into(), json!({})),
        (Method::POST, "/api/cutucar".into(), json!({"para":person})),
        (Method::POST, format!("/api/amigos/{person}"), Value::Null),
        (Method::POST, "/api/convites".into(), json!({})),
        (
            Method::DELETE,
            format!("/api/convites/{}", invite["id"].as_str().unwrap()),
            Value::Null,
        ),
        (
            Method::POST,
            format!("/api/salas/{room}/moderacao/silenciar"),
            json!({}),
        ),
        (
            Method::POST,
            format!("/api/salas/{room}/moderacao/mover"),
            json!({"usuario_id":person,"destino_id":room}),
        ),
        (
            Method::POST,
            format!("/api/salas/{room}/moderacao/retirar"),
            json!({"usuario_id":person}),
        ),
        (
            Method::DELETE,
            format!("/api/pessoas/{person}"),
            Value::Null,
        ),
        (
            Method::DELETE,
            format!("/api/pessoas/{person}/aparelhos"),
            Value::Null,
        ),
        (
            Method::PUT,
            format!("/api/pessoas/{person}/cargo"),
            json!({"cargo":"admin"}),
        ),
    ] {
        assert_eq!(
            send(app, method.clone(), &path, token, body).await.0,
            StatusCode::FORBIDDEN,
            "{method} {path}",
        );
    }
    let owner_token = Some(session(&owner));
    assert_eq!(
        send(
            app,
            Method::PUT,
            &format!("/api/pessoas/{guest_id}/cargo"),
            owner_token,
            json!({"cargo":"admin"})
        )
        .await
        .0,
        StatusCode::FORBIDDEN,
    );
    assert_eq!(
        send(
            app,
            Method::DELETE,
            &format!("/api/pessoas/{guest_id}"),
            owner_token,
            Value::Null
        )
        .await
        .0,
        StatusCode::OK,
    );
    assert_eq!(
        send(app, Method::GET, "/api/eu", token, Value::Null)
            .await
            .0,
        StatusCode::UNAUTHORIZED,
    );
}

#[tokio::test]
async fn guest_expiration_denies_access_before_cleanup_and_disconnects_the_call() {
    let fixture = fixture(false).await;
    let app = &fixture.app;
    let owner = join(app, &fixture.owner_code, "Dono").await;
    let guest = guest(app, &owner).await;
    let token = Some(session(&guest));
    let guest_id = id(&guest);
    fixture.online.lock().unwrap().push(guest_id.into());
    let (_, rooms) = send(app, Method::GET, "/api/salas", token, Value::Null).await;
    let path = format!("/api/salas/{}/token", rooms[0]["id"].as_str().unwrap());
    let deadline: i64 = fixture.config.db.lock().unwrap().query_row(
        "UPDATE usuarios SET convidado_ate = unixepoch() + 120 WHERE id = ?1 RETURNING convidado_ate",
        [guest_id],
        |row| row.get(0),
    ).unwrap();
    let (status, tokens) = send(app, Method::POST, &path, token, Value::Null).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(tokens.get("screen_token"), Some(&Value::Null));
    let voice = TokenVerifier::with_api_key("test_key", "test_secret")
        .verify(tokens["token"].as_str().unwrap())
        .unwrap();
    assert_eq!(voice.sub, guest_id);
    assert!(voice.video.room_join);
    assert_ne!(voice.video.can_subscribe, Some(false));
    assert_ne!(voice.video.can_publish_data, Some(false));
    assert_eq!(voice.video.can_publish_sources, ["microphone", "camera"]);
    assert!(voice.exp <= deadline.try_into().unwrap());

    let (_, login) = send(app, Method::POST, "/api/aparelhos/link", token, Value::Null).await;
    fixture
        .config
        .db
        .lock()
        .unwrap()
        .execute(
            "UPDATE usuarios SET convidado_ate = unixepoch() WHERE id = ?1",
            [guest_id],
        )
        .unwrap();
    for (method, route) in [(Method::GET, "/api/eu"), (Method::POST, path.as_str())] {
        assert_eq!(
            send(app, method, route, token, Value::Null).await.0,
            StatusCode::UNAUTHORIZED
        );
    }
    assert_eq!(
        send(
            app,
            Method::POST,
            "/api/aparelhos/entrar",
            None,
            json!({"codigo":login["codigo"],"aparelho":"Outro PC"})
        )
        .await
        .0,
        StatusCode::UNAUTHORIZED,
    );
    sleep::expire_guests(fixture.config.clone()).await.unwrap();
    sleep::retry_livekit_disconnects(fixture.config.clone())
        .await
        .unwrap();
    let (removed, sessions): (bool, i64) = fixture
        .config
        .db
        .lock()
        .unwrap()
        .query_row(
            "SELECT removido_em IS NOT NULL, (SELECT count(*) FROM sessoes WHERE usuario_id = ?1)
         FROM usuarios WHERE id = ?1",
            [guest_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert!(removed);
    assert_eq!(sessions, 0);
    assert!(
        fixture
            .kicked
            .lock()
            .unwrap()
            .iter()
            .any(|id| id == guest_id)
    );
}

#[tokio::test]
async fn only_the_owner_can_change_roles_and_changes_are_audited() {
    let fixture = fixture(false).await;
    let app = &fixture.app;
    let owner = join(app, &fixture.owner_code, "Dono").await;
    let target = member(app, session(&owner)).await;
    let other = member(app, session(&owner)).await;
    let change = |actor: Option<&str>, target: &str, cargo: &str| {
        let actor = actor.map(str::to_owned);
        let uri = format!("/api/pessoas/{target}/cargo");
        let body = json!({"cargo": cargo});
        async move { send(app, Method::PUT, &uri, actor.as_deref(), body).await.0 }
    };
    let owner_session = Some(session(&owner));
    let target_session = Some(session(&target));
    let profile = || async {
        let (status, people) = send(
            app,
            Method::GET,
            "/api/pessoas",
            target_session,
            Value::Null,
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        people
            .as_array()
            .unwrap()
            .iter()
            .find(|person| person["id"] == id(&target))
            .unwrap()
            .clone()
    };
    fixture
        .config
        .db
        .lock()
        .unwrap()
        .execute(
            "INSERT INTO moderacao_log (autor_id, acao, sala_id, usuario_id, destino_id, resultado)
         VALUES (?1, 'mover', 'origem', ?2, 'destino', 'reconectar')",
            [id(&owner), id(&target)],
        )
        .unwrap();
    assert_eq!(
        change(None, id(&target), "admin").await,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        change(target_session, id(&other), "admin").await,
        StatusCode::FORBIDDEN
    );
    assert_eq!(profile().await["papel"], "membro");
    assert_eq!(
        change(owner_session, id(&owner), "membro").await,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        change(owner_session, id(&target), "dono").await,
        StatusCode::UNPROCESSABLE_ENTITY
    );
    assert_eq!(
        change(owner_session, &auth::id(), "admin").await,
        StatusCode::NOT_FOUND
    );

    assert_eq!(
        change(owner_session, id(&target), "admin").await,
        StatusCode::NO_CONTENT
    );
    let promoted = profile().await;
    assert_eq!(promoted["papel"], "admin");
    assert_eq!(promoted["mudanca_sala"]["destino_id"], "destino");
    assert_eq!(
        change(target_session, id(&other), "admin").await,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        send(
            app,
            Method::POST,
            "/api/salas",
            target_session,
            json!({"nome":"Voz"})
        )
        .await
        .0,
        StatusCode::CREATED
    );
    assert_eq!(
        change(owner_session, id(&target), "admin").await,
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        change(owner_session, id(&target), "membro").await,
        StatusCode::NO_CONTENT
    );
    assert_eq!(profile().await["papel"], "membro");
    assert_eq!(
        send(
            app,
            Method::POST,
            "/api/salas",
            target_session,
            json!({"nome":"Voz"})
        )
        .await
        .0,
        StatusCode::FORBIDDEN
    );

    let db = fixture.config.db.lock().unwrap();
    let mut query = db.prepare(
        "SELECT autor_id, usuario_id, acao, resultado FROM moderacao_log WHERE sala_id = '' ORDER BY id",
    ).unwrap();
    let events = query
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
            ))
        })
        .unwrap()
        .collect::<rusqlite::Result<Vec<_>>>()
        .unwrap();
    assert_eq!(
        events,
        [
            (
                id(&owner).into(),
                id(&target).into(),
                "promover_admin".into(),
                "ok".into()
            ),
            (
                id(&owner).into(),
                id(&target).into(),
                "rebaixar_membro".into(),
                "ok".into()
            ),
        ]
    );
}

async fn server_sleep(app: &Router) -> Value {
    let (status, response) = send(app, Method::GET, "/api/servidor", None, Value::Null).await;
    assert_eq!(status, StatusCode::OK);
    response["dorme"].clone()
}

#[tokio::test]
async fn server_info_reports_public_sleep_configuration() {
    let disabled = fixture(false).await;
    assert_eq!(
        server_sleep(&disabled.app).await,
        json!({"ligado": false, "minutos": null, "dormindo": false})
    );
    let enabled = fixture_with_sleep(false, Some(Duration::from_secs(600))).await;
    assert_eq!(
        server_sleep(&enabled.app).await,
        json!({"ligado": true, "minutos": 10, "dormindo": false})
    );
    assert!(enabled.commands.lock().unwrap().is_empty());
}

#[tokio::test]
async fn livekit_sleeps_only_after_idle_and_starts_on_an_authenticated_token_request() {
    let fixture = fixture_with_sleep(false, Some(Duration::from_millis(20))).await;
    let app = &fixture.app;
    let owner = join(app, &fixture.owner_code, "Dono").await;
    let sleep = fixture.config.sleep.as_ref().unwrap();
    let livekit = &fixture.config.livekit;
    fixture
        .config
        .db
        .lock()
        .unwrap()
        .execute(
            "INSERT INTO salas (id, nome, ordem) VALUES ('room-in-use', 'Em uso', 99)",
            [],
        )
        .unwrap();
    sleep.check_idle(livekit).await;
    tokio::time::sleep(Duration::from_millis(30)).await;
    fixture
        .online
        .lock()
        .unwrap()
        .push(format!("{}:tela", id(&owner)));
    sleep.check_idle(livekit).await;
    assert!(fixture.commands.lock().unwrap().is_empty());
    fixture.online.lock().unwrap().clear();
    sleep.check_idle(livekit).await;
    tokio::time::sleep(Duration::from_millis(30)).await;
    sleep.check_idle(livekit).await;
    assert_eq!(*fixture.commands.lock().unwrap(), ["stop"]);
    assert_eq!(server_sleep(app).await["dormindo"], true);

    let uri = "/api/salas/room-in-use/token";
    assert_eq!(
        send(app, Method::POST, uri, None, Value::Null).await.0,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        send(
            app,
            Method::GET,
            "/api/salas",
            Some(session(&owner)),
            Value::Null
        )
        .await
        .0,
        StatusCode::OK
    );
    assert_eq!(*fixture.commands.lock().unwrap(), ["stop"]);
    let token = || send(app, Method::POST, uri, Some(session(&owner)), Value::Null);
    assert_eq!(
        token().await,
        (
            StatusCode::SERVICE_UNAVAILABLE,
            json!({"erro":"livekit_acordando"})
        )
    );
    let mut response = (StatusCode::SERVICE_UNAVAILABLE, Value::Null);
    for _ in 0..10 {
        tokio::time::sleep(Duration::from_millis(20)).await;
        response = token().await;
        if response.0 == StatusCode::OK {
            break;
        }
    }
    assert_eq!(response.0, StatusCode::OK);
    assert!(response.1["token"].is_string());
    assert_eq!(*fixture.commands.lock().unwrap(), ["stop", "start"]);
    assert_eq!(server_sleep(app).await["dormindo"], false);
}

#[tokio::test]
async fn cs2_rooms_have_stable_team_ids_and_are_listed_only_while_occupied() {
    let fixture = fixture(false).await;
    let app = &fixture.app;
    let owner = join(app, &fixture.owner_code, "Dono").await;
    let player = member(app, session(&owner)).await;
    let session = Some(session(&player));
    fixture
        .config
        .db
        .lock()
        .unwrap()
        .execute(
            "INSERT INTO salas (id, nome, ordem) VALUES ('cs', 'CS', 1)",
            [],
        )
        .unwrap();
    let enter = |room: &'static str, team: &'static str| async move {
        send(
            app,
            Method::POST,
            &format!("/api/salas/{room}/cs2/token"),
            session,
            json!({"time":team}),
        )
        .await
    };
    assert_eq!(
        enter("cs", "invalid").await.0,
        StatusCode::UNPROCESSABLE_ENTITY
    );
    assert_eq!(enter("missing", "ct").await.0, StatusCode::NOT_FOUND);
    assert_eq!(enter("cs:cs:ct", "ct").await.0, StatusCode::NOT_FOUND);
    let (status, ct) = enter("cs", "ct").await;
    assert_eq!(status, StatusCode::OK);
    let (status, tr) = enter("cs", "tr").await;
    assert_eq!(status, StatusCode::OK);
    assert_ne!(ct["sala_id"], tr["sala_id"]);
    assert_eq!(enter("cs", "ct").await.1["sala_id"], ct["sala_id"]);
    for field in ["token", "screen_token"] {
        let claims = TokenVerifier::with_api_key("test_key", "test_secret")
            .verify(ct[field].as_str().unwrap())
            .unwrap();
        assert_eq!(
            claims.video.room,
            default_media(ct["sala_id"].as_str().unwrap())
        );
    }
    let child = ct["sala_id"].as_str().unwrap();
    let rooms = || async {
        let (_, rooms) = send(app, Method::GET, "/api/salas", session, Value::Null).await;
        rooms
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["id"] == child)
            .cloned()
    };
    assert!(rooms().await.is_none());
    fixture.subrooms.lock().unwrap().insert(
        child.into(),
        vec![id(&player).into(), format!("{}:tela", id(&player))],
    );
    let room = rooms().await.unwrap();
    assert_eq!(room["nome"], "CS · CT");
    assert_eq!(room["pai_id"], "cs");
    assert_eq!(room["time"], "ct");
    assert_eq!(room["pessoas"], 1);
    assert_eq!(room["no_ar"], true);
    let (status, token) = send(
        app,
        Method::POST,
        &format!("/api/salas/{child}/token"),
        session,
        Value::Null,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(token["sala_id"], child);
    fixture
        .subrooms
        .lock()
        .unwrap()
        .get_mut(child)
        .unwrap()
        .clear();
    assert!(rooms().await.is_none());
    fixture
        .config
        .db
        .lock()
        .unwrap()
        .execute("DELETE FROM salas WHERE id = 'cs'", [])
        .unwrap();
    assert_eq!(enter("cs", "ct").await.0, StatusCode::NOT_FOUND);
    assert_eq!(
        send(
            app,
            Method::POST,
            &format!("/api/salas/{child}/token"),
            session,
            Value::Null
        )
        .await
        .0,
        StatusCode::NOT_FOUND
    );
}

async fn poke(app: &Router, sender: &Value, recipient: &str, note: &str) -> StatusCode {
    send(
        app,
        Method::POST,
        "/api/cutucar",
        Some(session(sender)),
        json!({"para":recipient,"recado":note}),
    )
    .await
    .0
}

async fn received_pokes(app: &Router, recipient: &Value) -> Vec<Value> {
    let (status, profiles) = send(
        app,
        Method::GET,
        "/api/pessoas",
        Some(session(recipient)),
        Value::Null,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let profiles = profiles.as_array().unwrap();
    assert!(
        profiles
            .iter()
            .filter(|person| person["id"] != id(recipient))
            .all(|person| person.get("cutucadas").is_none())
    );
    profiles
        .iter()
        .find(|person| person["id"] == id(recipient))
        .unwrap()["cutucadas"]
        .as_array()
        .unwrap()
        .clone()
}

#[tokio::test]
async fn poke_preferences_follow_the_recipients_friend_list_and_apply_at_delivery() {
    let fixture = fixture(false).await;
    let app = &fixture.app;
    let owner = join(app, &fixture.owner_code, "Dono").await;
    let recipient = member(app, session(&owner)).await;
    let stranger = member(app, session(&owner)).await;
    let settings = "/api/eu/cutucadas";
    let set = |value: &'static str| {
        send(
            app,
            Method::PUT,
            settings,
            Some(session(&recipient)),
            json!({"receber":value}),
        )
    };
    assert_eq!(
        send(
            app,
            Method::GET,
            settings,
            Some(session(&recipient)),
            Value::Null
        )
        .await,
        (StatusCode::OK, json!({"receber":"todos"}))
    );
    assert_eq!(set("invalid").await.0, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(set("amigos").await.0, StatusCode::NO_CONTENT);
    assert_eq!(
        poke(app, &owner, id(&recipient), "").await,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        send(
            app,
            Method::POST,
            &format!("/api/amigos/{}", id(&recipient)),
            Some(session(&owner)),
            Value::Null
        )
        .await
        .0,
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        poke(app, &owner, id(&recipient), "").await,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        send(
            app,
            Method::POST,
            &format!("/api/amigos/{}", id(&owner)),
            Some(session(&recipient)),
            Value::Null
        )
        .await
        .0,
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        poke(app, &owner, id(&recipient), "antes do bloqueio").await,
        StatusCode::NO_CONTENT
    );
    assert_eq!(set("ninguem").await.0, StatusCode::NO_CONTENT);
    assert_eq!(
        poke(app, &owner, id(&recipient), "").await,
        StatusCode::FORBIDDEN
    );
    assert!(received_pokes(app, &recipient).await.is_empty());
    assert_eq!(set("todos").await.0, StatusCode::NO_CONTENT);
    assert_eq!(
        send(
            app,
            Method::GET,
            settings,
            Some(session(&recipient)),
            Value::Null
        )
        .await,
        (StatusCode::OK, json!({"receber":"todos"}))
    );
    assert_eq!(
        poke(app, &stranger, id(&recipient), "  Oi!  ").await,
        StatusCode::NO_CONTENT
    );
    assert!(received_pokes(app, &owner).await.is_empty());
    let received = received_pokes(app, &recipient).await;
    assert_eq!(received.len(), 1);
    assert_eq!(received[0]["de"], id(&stranger));
    assert_eq!(received[0]["recado"], "Oi!");
    assert_eq!(
        poke(app, &owner, &auth::id(), "").await,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        poke(app, &owner, id(&owner), "").await,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        poke(app, &owner, id(&recipient), "linha\n").await,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        poke(app, &owner, id(&recipient), &"á".repeat(81)).await,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        send(
            app,
            Method::POST,
            "/api/chamar",
            Some(session(&owner)),
            json!({})
        )
        .await
        .0,
        StatusCode::NOT_FOUND
    );
}

#[tokio::test]
async fn pokes_enforce_pair_and_sender_limits_across_concurrent_requests() {
    let fixture = fixture(false).await;
    let app = &fixture.app;
    let owner = join(app, &fixture.owner_code, "Dono").await;
    let other_sender = member(app, session(&owner)).await;
    let recipients: Vec<_> = (0..10).map(|_| auth::id()).collect();
    {
        let db = fixture.config.db.lock().unwrap();
        for recipient in &recipients {
            db.execute(
                "INSERT INTO usuarios (id, nome, papel, criado_em)
                 VALUES (?1, 'Destinatário', 'membro', 0)",
                [recipient],
            )
            .unwrap();
            db.execute(
                "INSERT INTO membros_servidor (servidor_id, usuario_id, papel)
                 SELECT id, ?1, 'membro' FROM servidores WHERE padrao",
                [recipient],
            )
            .unwrap();
        }
    }
    let first = &recipients[0];
    let (one, two) = tokio::join!(poke(app, &owner, first, ""), poke(app, &owner, first, ""));
    let mut statuses = [one, two];
    statuses.sort();
    assert_eq!(
        statuses,
        [StatusCode::NO_CONTENT, StatusCode::TOO_MANY_REQUESTS]
    );

    fixture
        .config
        .db
        .lock()
        .unwrap()
        .execute(
            "UPDATE cutucadas SET criado_em = unixepoch('subsec') - 30",
            [],
        )
        .unwrap();
    assert_eq!(poke(app, &owner, first, "").await, StatusCode::NO_CONTENT);
    for recipient in &recipients[1..9] {
        assert_eq!(
            poke(app, &owner, recipient, "").await,
            StatusCode::NO_CONTENT
        );
    }
    let last = &recipients[9];
    assert_eq!(
        poke(app, &owner, last, "").await,
        StatusCode::TOO_MANY_REQUESTS
    );
    assert_eq!(
        poke(app, &other_sender, last, "").await,
        StatusCode::NO_CONTENT
    );

    fixture
        .config
        .db
        .lock()
        .unwrap()
        .execute(
            "UPDATE cutucadas SET criado_em = unixepoch('subsec') - 60
         WHERE id = (SELECT id FROM cutucadas WHERE remetente_id = ?1 ORDER BY criado_em LIMIT 1)",
            [id(&owner)],
        )
        .unwrap();
    assert_eq!(poke(app, &owner, last, "").await, StatusCode::NO_CONTENT);
}

#[tokio::test]
async fn presence_delivers_a_poke_once_and_ignores_expired_pokes() {
    let fixture = fixture(false).await;
    let app = &fixture.app;
    let owner = join(app, &fixture.owner_code, "Dono").await;
    let recipient = member(app, session(&owner)).await;
    let note = "🖐".repeat(80);
    assert_eq!(
        poke(app, &owner, id(&recipient), &note).await,
        StatusCode::NO_CONTENT
    );
    let (one, two) = tokio::join!(
        received_pokes(app, &recipient),
        received_pokes(app, &recipient)
    );
    let received: Vec<_> = one.into_iter().chain(two).collect();
    assert_eq!(received.len(), 1);
    assert_eq!(received[0]["de"], id(&owner));
    assert_eq!(received[0]["recado"], note);
    assert!(auth::is_hex(received[0]["id"].as_str().unwrap(), 32));
    assert!(received[0]["criado_em"].as_i64().unwrap() > 0);
    assert!(received_pokes(app, &recipient).await.is_empty());
    assert_eq!(
        poke(app, &owner, id(&recipient), "").await,
        StatusCode::TOO_MANY_REQUESTS
    );

    fixture
        .config
        .db
        .lock()
        .unwrap()
        .execute(
            "UPDATE cutucadas SET criado_em = unixepoch('subsec') - 120",
            [],
        )
        .unwrap();
    assert_eq!(
        poke(app, &owner, id(&recipient), "").await,
        StatusCode::NO_CONTENT
    );
    fixture
        .config
        .db
        .lock()
        .unwrap()
        .execute(
            "UPDATE cutucadas SET criado_em = unixepoch('subsec') - 120 WHERE entregue = 0",
            [],
        )
        .unwrap();
    assert!(received_pokes(app, &recipient).await.is_empty());
}

#[tokio::test]
async fn game_presence_expires_and_can_be_cleared() {
    let fixture = fixture(false).await;
    let app = &fixture.app;
    let owner = join(app, &fixture.owner_code, "Dono").await;
    let player = member(app, session(&owner)).await;
    let set = |name: Value| {
        send(
            app,
            Method::PUT,
            "/api/eu/jogo",
            Some(session(&player)),
            json!({"jogo":name}),
        )
    };
    let read = || async {
        let (status, profiles) = send(
            app,
            Method::GET,
            "/api/pessoas",
            Some(session(&owner)),
            Value::Null,
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        profiles
            .as_array()
            .unwrap()
            .iter()
            .find(|p| p["id"] == id(&player))
            .unwrap()["jogo"]
            .clone()
    };
    assert!(read().await.is_null());
    assert_eq!(set(json!("CS2\n")).await.0, StatusCode::BAD_REQUEST);
    assert_eq!(set(json!("a".repeat(61))).await.0, StatusCode::BAD_REQUEST);
    assert_eq!(set(json!(" CS2 ")).await.0, StatusCode::NO_CONTENT);
    assert_eq!(read().await, "CS2");
    fixture
        .config
        .db
        .lock()
        .unwrap()
        .execute(
            "UPDATE membros_servidor SET jogo_expira_em = unixepoch() WHERE usuario_id = ?1
                AND servidor_id = (SELECT id FROM servidores WHERE padrao)",
            [id(&player)],
        )
        .unwrap();
    assert!(read().await.is_null());
    assert_eq!(set(json!("CS2")).await.0, StatusCode::NO_CONTENT);
    assert_eq!(set(json!("")).await.0, StatusCode::NO_CONTENT);
    assert!(read().await.is_null());
}

#[tokio::test]
async fn room_moderation_checks_roles_and_keeps_the_target_in_the_group() {
    let fixture = fixture(false).await;
    let app = &fixture.app;
    let owner = join(app, &fixture.owner_code, "Dono").await;
    let admin = member(app, session(&owner)).await;
    let target = member(app, session(&owner)).await;
    {
        let db = fixture.config.db.lock().unwrap();
        db.execute(
            "UPDATE usuarios SET papel = 'admin' WHERE id = ?1",
            [id(&admin)],
        )
        .unwrap();
        db.execute(
            "INSERT INTO salas (id, nome, ordem) VALUES ('room-in-use', 'Em uso', 99), ('dest', 'Destino', 100)",
            [],
        )
        .unwrap();
    }
    *fixture.online.lock().unwrap() = vec![id(&target).into(), format!("{}:tela", id(&target))];
    for (path, payload) in [
        ("silenciar", json!({})),
        (
            "mover",
            json!({"usuario_id": id(&target), "destino_id": "dest"}),
        ),
        ("retirar", json!({"usuario_id": id(&target)})),
    ] {
        let uri = format!("/api/salas/room-in-use/moderacao/{path}");
        assert_eq!(
            send(
                app,
                Method::POST,
                &uri,
                Some(session(&target)),
                payload.clone()
            )
            .await
            .0,
            StatusCode::FORBIDDEN
        );
        for manager in [&owner, &admin] {
            let expected = if path == "mover" {
                StatusCode::ACCEPTED
            } else {
                StatusCode::NO_CONTENT
            };
            assert_eq!(
                send(
                    app,
                    Method::POST,
                    &uri,
                    Some(session(manager)),
                    payload.clone()
                )
                .await
                .0,
                expected
            );
        }
        if path == "mover" {
            let (_, people) = send(
                app,
                Method::GET,
                "/api/pessoas",
                Some(session(&target)),
                Value::Null,
            )
            .await;
            let own = people
                .as_array()
                .unwrap()
                .iter()
                .find(|person| person["id"] == id(&target))
                .unwrap();
            assert_eq!(own["mudanca_sala"]["destino_id"], "dest");
            let (_, people) = send(
                app,
                Method::GET,
                "/api/pessoas",
                Some(session(&owner)),
                Value::Null,
            )
            .await;
            assert!(
                people
                    .as_array()
                    .unwrap()
                    .iter()
                    .all(|person| person["mudanca_sala"].is_null())
            );
        }
    }
    assert_eq!(
        send(
            app,
            Method::GET,
            "/api/eu",
            Some(session(&target)),
            Value::Null
        )
        .await
        .0,
        StatusCode::OK
    );
    let (_, people) = send(
        app,
        Method::GET,
        "/api/pessoas",
        Some(session(&target)),
        Value::Null,
    )
    .await;
    let target_profile = people
        .as_array()
        .unwrap()
        .iter()
        .find(|person| person["id"] == id(&target))
        .unwrap();
    assert!(target_profile["mudanca_sala"].is_null());
    assert_eq!(fixture.kicked.lock().unwrap().len(), 8);
    assert_eq!(
        fixture
            .config
            .db
            .lock()
            .unwrap()
            .query_row(
                "SELECT count(*) FROM moderacao_log WHERE resultado IN ('ok', 'reconectar')",
                [],
                |row| row.get::<_, i64>(0)
            )
            .unwrap(),
        6
    );
}

#[tokio::test]
async fn joins_with_a_link_then_exchanges_one_device_code_and_logs_out() {
    let fixture = fixture(false).await;
    let app = &fixture.app;
    let code = &fixture.owner_code;
    let (status, preview) = send(
        app,
        Method::GET,
        &format!("/api/convites/{code}"),
        None,
        Value::Null,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(preview["servidor"], "Galera teste");
    assert_invite_redirect(app, code, code).await;
    let owner = join(app, code, "Dono").await;
    let token = session(&owner);
    assert_eq!(owner["usuario"]["papel"], "dono");
    let (status, me) = send(app, Method::GET, "/api/eu", Some(token), Value::Null).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(me["id"], id(&owner));

    let (status, link) = send(
        app,
        Method::POST,
        "/api/aparelhos/link",
        Some(token),
        Value::Null,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    assert!(
        link["url"]
            .as_str()
            .unwrap()
            .starts_with("stackcall://aparelho?")
    );
    let body = json!({"codigo": link["codigo"], "aparelho":"Outro PC"});
    let (status, account) = send(
        app,
        Method::POST,
        "/api/aparelhos/entrar",
        None,
        body.clone(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(id(&account), id(&owner));
    assert_ne!(token, session(&account));
    assert_eq!(
        send(app, Method::POST, "/api/aparelhos/entrar", None, body)
            .await
            .0,
        StatusCode::UNAUTHORIZED
    );
    let device = session(&account);
    assert_eq!(
        send(app, Method::POST, "/api/sair", Some(device), Value::Null)
            .await
            .0,
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        send(app, Method::GET, "/api/eu", Some(device), Value::Null)
            .await
            .0,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        send(app, Method::GET, "/api/eu", Some(token), Value::Null)
            .await
            .0,
        StatusCode::OK
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn admits_only_one_of_twenty_concurrent_invite_acceptances() {
    let fixture = fixture(false).await;
    let app = &fixture.app;
    let owner = join(app, &fixture.owner_code, "Dono").await;
    let invite = make_invite(app, session(&owner)).await;
    let uri = format!(
        "/api/convites/{}/aceitar",
        invite["codigo"].as_str().unwrap()
    );
    let results = futures_util::future::join_all((1..=20).map(|index| {
        result(
            app,
            request(
                Method::POST,
                &uri,
                None,
                Body::from(
                    json!({"nome": format!("Pessoa {index}"), "aparelho": "PC"}).to_string(),
                ),
                format!("192.0.2.{index}:1234").parse().unwrap(),
            ),
        )
    }))
    .await;
    assert_eq!(
        results
            .iter()
            .filter(|result| result.0 == StatusCode::CREATED)
            .count(),
        1
    );
    assert_eq!(
        results
            .iter()
            .filter(|result| result.0 == StatusCode::NOT_FOUND)
            .count(),
        19
    );
    let users: i64 = fixture
        .config
        .db
        .lock()
        .unwrap()
        .query_row("SELECT count(*) FROM usuarios", [], |row| row.get(0))
        .unwrap();
    assert_eq!(users, 2);
}

#[tokio::test]
async fn revoked_and_expired_invites_have_the_same_response() {
    let fixture = fixture(false).await;
    let app = &fixture.app;
    let owner = join(app, &fixture.owner_code, "Dono").await;
    let token = session(&owner);
    let revoked = make_invite(app, token).await;
    let expired = make_invite(app, token).await;
    assert_eq!(
        send(
            app,
            Method::DELETE,
            &format!("/api/convites/{}", revoked["id"].as_str().unwrap()),
            Some(token),
            Value::Null
        )
        .await
        .0,
        StatusCode::NO_CONTENT
    );
    fixture
        .config
        .db
        .lock()
        .unwrap()
        .execute(
            "UPDATE convites SET expira_em = unixepoch() - 1 WHERE id = ?1",
            [expired["id"].as_str().unwrap()],
        )
        .unwrap();
    for invite in [revoked, expired] {
        let path = format!("/api/convites/{}", invite["codigo"].as_str().unwrap());
        let expected = (
            StatusCode::NOT_FOUND,
            json!({"erro":"Convite indisponível"}),
        );
        assert_eq!(
            send(app, Method::GET, &path, None, Value::Null).await,
            expected
        );
        assert_eq!(
            send(
                app,
                Method::POST,
                &format!("{path}/aceitar"),
                None,
                json!({"nome":"Teste","aparelho":"PC"})
            )
            .await,
            expected
        );
    }
}

#[tokio::test]
async fn signs_scoped_livekit_tokens_and_checks_room_permissions() {
    let fixture = fixture(false).await;
    let app = &fixture.app;
    let owner = join(app, &fixture.owner_code, "Dono").await;
    let member = member(app, session(&owner)).await;
    let token = session(&member);
    let (status, rooms) = send(app, Method::GET, "/api/salas", Some(token), Value::Null).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(rooms[0]["nome"], "Geral");
    let room = rooms[0]["id"].as_str().unwrap();
    let path = format!("/api/salas/{room}/token");
    assert_eq!(
        send(app, Method::POST, &path, None, Value::Null).await.0,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        send(
            app,
            Method::POST,
            "/api/salas/ausente/token",
            Some(token),
            Value::Null
        )
        .await
        .0,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        send(
            app,
            Method::POST,
            "/api/salas",
            Some(token),
            json!({"nome":"Teste"})
        )
        .await
        .0,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        send(app, Method::POST, "/api/convites", Some(token), json!({}))
            .await
            .0,
        StatusCode::FORBIDDEN
    );
    let (status, tokens) = send(
        app,
        Method::POST,
        &path,
        Some(token),
        json!({"identity":"impostor", "sala":"outra"}),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let verifier = TokenVerifier::with_api_key("test_key", "test_secret");
    let voice = verifier.verify(tokens["token"].as_str().unwrap()).unwrap();
    let screen = verifier
        .verify(tokens["screen_token"].as_str().unwrap())
        .unwrap();
    assert_eq!(voice.sub, id(&member));
    assert_eq!(voice.video.room, default_media(room));
    assert!(voice.video.room_join);
    assert!(!voice.video.room_admin);
    assert!(voice.video.can_update_own_metadata());
    assert_eq!(screen.sub, format!("{}:tela", id(&member)));
    assert_eq!(screen.video.room, default_media(room));
    assert_eq!(voice.exp - voice.nbf, 600);
    assert_eq!(screen.exp - screen.nbf, 600);
    assert_eq!(
        screen.video.can_publish_sources,
        ["screen_share", "screen_share_audio"]
    );
    assert_eq!(screen.video.can_subscribe, Some(false));
    assert_eq!(screen.video.can_publish_data, Some(false));
    assert!(!screen.video.can_update_own_metadata());
}

#[tokio::test]
async fn livekit_signaling_rechecks_the_account_for_voice_screen_and_renewed_tokens() {
    use livekit_api::access_token::{AccessToken, VideoGrants};

    let fixture = fixture(false).await;
    let app = &fixture.app;
    let owner = join(app, &fixture.owner_code, "Dono").await;
    let member = member(app, session(&owner)).await;
    let guest = guest(app, &owner).await;
    let room: String = fixture
        .config
        .db
        .lock()
        .unwrap()
        .query_row("SELECT id FROM salas", [], |row| row.get(0))
        .unwrap();
    let tokens = fixture
        .config
        .livekit
        .tokens(id(&member), "Membro", default_media(&room), None, false)
        .unwrap();
    let tokens = serde_json::to_value(tokens).unwrap();
    let voice = tokens["token"].as_str().unwrap();
    let screen = tokens["screen_token"].as_str().unwrap();
    let minted = |identity: &str, signing_key: &str, grants: VideoGrants| {
        AccessToken::with_api_key(signing_key, "test_secret")
            .with_identity(identity)
            .with_ttl(Duration::from_secs(120))
            .with_grants(grants)
            .to_jwt()
            .unwrap()
    };
    let join_grants = || VideoGrants {
        room_join: true,
        room: default_media(&room),
        ..Default::default()
    };
    let status_for = |bearer: Option<&str>, query: &str| {
        let mut req = request(
            Method::GET,
            "/internal/livekit-join",
            None,
            Body::empty(),
            "127.0.0.1:10000".parse().unwrap(),
        );
        if let Some(token) = bearer {
            req.headers_mut().insert(
                header::AUTHORIZATION,
                format!("Bearer {token}").parse().unwrap(),
            );
        }
        req.headers_mut()
            .insert("x-forwarded-uri", query.parse().unwrap());
        async move { result(app, req).await.0 }
    };
    assert_eq!(
        status_for(Some(voice), "/rtc").await,
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        status_for(None, &format!("/rtc/v1?access_token={screen}")).await,
        StatusCode::NO_CONTENT
    );
    for (bearer, uri) in [
        (None, "/rtc".to_owned()),
        (Some("invalid"), "/rtc".to_owned()),
        (
            None,
            format!("/rtc?access_token={voice}&access_token={screen}"),
        ),
        (Some(voice), format!("/rtc?access_token={screen}")),
    ] {
        assert_eq!(status_for(bearer, &uri).await, StatusCode::UNAUTHORIZED);
    }
    let wrong_issuer = minted(id(&member), "other_key", join_grants());
    let management = minted(
        id(&member),
        "test_key",
        VideoGrants {
            room_list: true,
            ..Default::default()
        },
    );
    for token in [&wrong_issuer, &management] {
        assert_eq!(
            status_for(Some(token), "/rtc").await,
            StatusCode::UNAUTHORIZED
        );
    }
    let guest_token = minted(id(&guest), "test_key", join_grants());
    let legacy_token = minted(
        id(&guest),
        "test_key",
        VideoGrants {
            room: room.clone(),
            ..join_grants()
        },
    );
    assert_eq!(
        status_for(Some(&legacy_token), "/rtc/v1").await,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        status_for(Some(&guest_token), "/rtc/v1").await,
        StatusCode::NO_CONTENT
    );
    fixture
        .config
        .db
        .lock()
        .unwrap()
        .execute(
            "UPDATE usuarios SET convidado_ate = unixepoch() WHERE id = ?1",
            [id(&guest)],
        )
        .unwrap();
    assert_eq!(
        status_for(Some(&guest_token), "/rtc/v1").await,
        StatusCode::UNAUTHORIZED
    );

    assert_eq!(
        send(
            app,
            Method::DELETE,
            &format!("/api/pessoas/{}", id(&member)),
            Some(session(&owner)),
            Value::Null
        )
        .await
        .0,
        StatusCode::OK,
    );
    let renewed = minted(id(&member), "test_key", join_grants());
    for jwt in [voice, screen, &renewed] {
        assert_eq!(
            status_for(Some(jwt), "/rtc/v1?reconnect=1").await,
            StatusCode::UNAUTHORIZED
        );
    }
}

#[tokio::test]
async fn removal_revokes_every_device_and_disconnects_both_livekit_identities() {
    let fixture = fixture(false).await;
    let app = &fixture.app;
    let owner = join(app, &fixture.owner_code, "Dono").await;
    let member = member(app, session(&owner)).await;
    let token = session(&member);
    let (status, link) = send(
        app,
        Method::POST,
        "/api/aparelhos/link",
        Some(token),
        Value::Null,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let (status, second) = send(
        app,
        Method::POST,
        "/api/aparelhos/entrar",
        None,
        json!({"codigo": link["codigo"], "aparelho": "Outro PC"}),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let (_, pending) = send(
        app,
        Method::POST,
        "/api/aparelhos/link",
        Some(token),
        Value::Null,
    )
    .await;

    let uri = format!("/api/pessoas/{}", id(&member));
    assert_eq!(
        send(app, Method::DELETE, &uri, Some(token), Value::Null)
            .await
            .0,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        send(
            app,
            Method::DELETE,
            &uri,
            Some(session(&owner)),
            Value::Null
        )
        .await
        .0,
        StatusCode::OK
    );
    for session in [token, session(&second)] {
        assert_eq!(
            send(app, Method::GET, "/api/eu", Some(session), Value::Null)
                .await
                .0,
            StatusCode::UNAUTHORIZED
        );
    }
    assert_eq!(
        send(
            app,
            Method::POST,
            "/api/aparelhos/entrar",
            None,
            json!({"codigo": pending["codigo"], "aparelho":"Terceiro PC"})
        )
        .await
        .0,
        StatusCode::UNAUTHORIZED
    );
    let mut kicked = fixture.kicked.lock().unwrap().clone();
    kicked.sort();
    assert_eq!(
        kicked,
        [id(&member).to_owned(), format!("{}:tela", id(&member))]
    );
}

#[tokio::test]
async fn removal_succeeds_and_revokes_the_session_during_livekit_outage() {
    let fixture = fixture(false).await;
    let app = &fixture.app;
    let owner = join(app, &fixture.owner_code, "Dono").await;
    let member = member(app, session(&owner)).await;
    fixture.livekit.abort();

    let (status, _) = send(
        app,
        Method::DELETE,
        &format!("/api/pessoas/{}", id(&member)),
        Some(session(&owner)),
        Value::Null,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let (status, _) = send(
        app,
        Method::GET,
        "/api/eu",
        Some(session(&member)),
        Value::Null,
    )
    .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
}

struct TestDatabase(std::path::PathBuf);
impl Drop for TestDatabase {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

#[tokio::test]
async fn pending_livekit_disconnect_retries_after_database_reopen_and_confirms_again() {
    let database =
        TestDatabase(std::env::temp_dir().join(format!("sc-retry-{}.sqlite3", auth::id())));
    let fixture = fixture(false).await;
    let mut conn = db::open(&database.0).unwrap();
    let owner_code = invites::bootstrap(&mut conn, false).unwrap().unwrap();
    *fixture.config.db.lock().unwrap() = conn;
    let app = &fixture.app;
    let owner = join(app, &owner_code, "Dono").await;
    let member = member(app, session(&owner)).await;
    let id = id(&member);
    fixture.kick_status.store(502, Ordering::Relaxed);

    let (status, _) = send(
        app,
        Method::DELETE,
        &format!("/api/pessoas/{id}"),
        Some(session(&owner)),
        Value::Null,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    *fixture.config.db.lock().unwrap() = db::open(&database.0).unwrap();
    let pending = || {
        fixture.config.db.lock().unwrap().query_row(
        "SELECT confirmar, proxima_tentativa > unixepoch() FROM livekit_desconexoes WHERE usuario_id = ?1",
        [id], |row| Ok((row.get::<_, bool>(0)?, row.get::<_, bool>(1)?)),
    ).ok()
    };
    let make_due = || {
        fixture.config.db.lock().unwrap().execute(
        "UPDATE livekit_desconexoes SET proxima_tentativa = unixepoch() WHERE usuario_id = ?1", [id],
    ).unwrap()
    };
    assert_eq!(pending(), Some((false, false)));
    sleep::retry_livekit_disconnects(fixture.config.clone())
        .await
        .unwrap();
    assert_eq!(pending(), Some((false, true)));

    fixture.kick_status.store(404, Ordering::Relaxed);
    make_due();
    sleep::retry_livekit_disconnects(fixture.config.clone())
        .await
        .unwrap();
    assert_eq!(pending(), Some((true, true)));

    fixture.kick_status.store(200, Ordering::Relaxed);
    fixture.kicked.lock().unwrap().clear();
    make_due();
    sleep::retry_livekit_disconnects(fixture.config.clone())
        .await
        .unwrap();
    assert_eq!(pending(), None);
    let mut disconnected = fixture.kicked.lock().unwrap().clone();
    disconnected.sort();
    assert_eq!(disconnected, [id.to_owned(), format!("{id}:tela")]);
}

#[tokio::test]
async fn deleting_a_room_blocks_existing_tokens_and_persistently_closes_its_cs2_rooms() {
    let database =
        TestDatabase(std::env::temp_dir().join(format!("sc-room-{}.sqlite3", auth::id())));
    let fixture = fixture(false).await;
    let mut conn = db::open(&database.0).unwrap();
    let owner_code = invites::bootstrap(&mut conn, false).unwrap().unwrap();
    let parent: String = conn
        .query_row("SELECT id FROM salas", [], |row| row.get(0))
        .unwrap();
    *fixture.config.db.lock().unwrap() = conn;
    let app = &fixture.app;
    let owner = join(app, &owner_code, "Dono").await;
    let rooms = [
        parent.clone(),
        format!("{parent}:cs:ct"),
        format!("{parent}:cs:tr"),
    ];
    let mut tokens = Vec::new();
    for room in &rooms {
        fixture
            .subrooms
            .lock()
            .unwrap()
            .insert(room.clone(), vec![id(&owner).into()]);
        let tokens_for_room = fixture
            .config
            .livekit
            .tokens(id(&owner), "Dono", default_media(room), None, false)
            .unwrap();
        tokens.push(serde_json::to_value(tokens_for_room).unwrap());
    }
    let check_token = |token: &Value| {
        let mut req = request(
            Method::GET,
            "/internal/livekit-join",
            token.as_str(),
            Body::empty(),
            "127.0.0.1:10000".parse().unwrap(),
        );
        req.headers_mut()
            .insert("x-forwarded-uri", HeaderValue::from_static("/rtc"));
        async move { result(app, req).await.0 }
    };
    assert_eq!(
        check_token(&tokens[0]["token"]).await,
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        send(
            app,
            Method::DELETE,
            &format!("/api/salas/{parent}"),
            Some(session(&owner)),
            Value::Null
        )
        .await
        .0,
        StatusCode::NO_CONTENT
    );
    for token in &tokens {
        assert_eq!(check_token(&token["token"]).await, StatusCode::UNAUTHORIZED);
        assert_eq!(
            check_token(&token["screen_token"]).await,
            StatusCode::UNAUTHORIZED
        );
    }
    *fixture.config.db.lock().unwrap() = db::open(&database.0).unwrap();
    let due = || {
        fixture
            .config
            .db
            .lock()
            .unwrap()
            .execute(
                "UPDATE livekit_salas_exclusoes SET proxima_tentativa = unixepoch()",
                [],
            )
            .unwrap()
    };
    fixture.delete_status.store(502, Ordering::Relaxed);
    sleep::retry_livekit_disconnects(fixture.config.clone())
        .await
        .unwrap();
    assert_eq!(fixture.subrooms.lock().unwrap().len(), 3);
    assert_eq!(due(), 3);
    fixture.delete_status.store(200, Ordering::Relaxed);
    sleep::retry_livekit_disconnects(fixture.config.clone())
        .await
        .unwrap();
    assert!(fixture.subrooms.lock().unwrap().is_empty());
    assert_eq!(due(), 3);
    fixture.deleted_rooms.lock().unwrap().clear();
    sleep::retry_livekit_disconnects(fixture.config.clone())
        .await
        .unwrap();
    assert_eq!(due(), 0);
    let mut confirmation = fixture.deleted_rooms.lock().unwrap().clone();
    confirmation.sort();
    assert_eq!(confirmation, rooms.map(|room| default_media(&room)));
}

#[tokio::test]
async fn friendship_is_personal_and_presence_comes_from_livekit() {
    let fixture = fixture(true).await;
    let app = &fixture.app;
    let owner = join(app, &fixture.owner_code, "Dono").await;
    let member = member(app, session(&owner)).await;
    fixture
        .online
        .lock()
        .unwrap()
        .extend([id(&member).to_owned(), format!("{}:tela", id(&member))]);
    fixture
        .config
        .db
        .lock()
        .unwrap()
        .execute(
            "INSERT INTO salas (id, nome, ordem) VALUES ('room-in-use', 'Em uso', 99)",
            [],
        )
        .unwrap();
    let owner_token = session(&owner);
    let member_token = session(&member);
    make_invite(app, member_token).await;
    let uri = format!("/api/amigos/{}", id(&member));
    assert_eq!(
        send(app, Method::POST, &uri, Some(owner_token), Value::Null)
            .await
            .0,
        StatusCode::NO_CONTENT
    );
    let (status, people) = send(
        app,
        Method::GET,
        "/api/pessoas",
        Some(owner_token),
        Value::Null,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let entry = people
        .as_array()
        .unwrap()
        .iter()
        .find(|person| person["id"] == id(&member))
        .unwrap();
    assert_eq!(entry["amigo"], true);
    assert_eq!(entry["online"], true);
    assert_eq!(entry["sala"], "room-in-use");
    let (status, rooms) = send(
        app,
        Method::GET,
        "/api/salas",
        Some(owner_token),
        Value::Null,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let live = rooms
        .as_array()
        .unwrap()
        .iter()
        .find(|room| room["id"] == "room-in-use")
        .unwrap();
    assert_eq!(live["pessoas"], 1);
    assert_eq!(live["no_ar"], true);
    let (_, people) = send(
        app,
        Method::GET,
        "/api/pessoas",
        Some(member_token),
        Value::Null,
    )
    .await;
    let entry = people
        .as_array()
        .unwrap()
        .iter()
        .find(|person| person["id"] == id(&owner))
        .unwrap();
    assert_eq!(entry["amigo"], false);
    assert!(entry["sala"].is_null());
    assert_eq!(
        send(app, Method::DELETE, &uri, Some(owner_token), Value::Null)
            .await
            .0,
        StatusCode::NO_CONTENT
    );
}

#[tokio::test]
async fn lists_rooms_and_people_with_empty_presence_during_livekit_outage() {
    let fixture = fixture(false).await;
    let app = &fixture.app;
    let owner = join(app, &fixture.owner_code, "Dono").await;
    let owner_token = Some(session(&owner));
    fixture.livekit.abort();

    let (status, rooms) = send(app, Method::GET, "/api/salas", owner_token, Value::Null).await;
    assert_eq!(status, StatusCode::OK);
    let rooms = rooms.as_array().unwrap();
    assert!(!rooms.is_empty());
    for room in rooms {
        assert_eq!(room["pessoas"], 0);
        assert_eq!(room["no_ar"], false);
    }
    let (status, people) = send(app, Method::GET, "/api/pessoas", owner_token, Value::Null).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(people[0]["online"], false);
    assert!(people[0]["sala"].is_null());
}

#[tokio::test]
async fn images_are_checked_by_content_and_stored_as_cacheable_webp() {
    let fixture = fixture(false).await;
    let app = &fixture.app;
    let owner = join(app, &fixture.owner_code, "Dono").await;
    let token = session(&owner);
    let peer = "192.0.2.200:1234".parse().unwrap();
    for (payload, expected) in [
        (
            b"<svg xmlns='http://www.w3.org/2000/svg'/>".to_vec(),
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
        ),
        (vec![0; 1024 * 1024 + 1], StatusCode::PAYLOAD_TOO_LARGE),
    ] {
        let mut req = request(
            Method::PUT,
            "/api/eu/avatar",
            Some(token),
            Body::from(payload),
            peer,
        );
        req.headers_mut()
            .insert(header::CONTENT_TYPE, HeaderValue::from_static("image/png"));
        assert_eq!(result(app, req).await.0, expected);
    }
    let (status, profile) = send(
        app,
        Method::PATCH,
        "/api/eu/perfil",
        Some(token),
        json!({"bio": "Teste", "tema_perfil":"lima","cor":"#123456"}),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(profile["bio"], "Teste");
    assert_eq!(profile["tema_perfil"], "lima");
    assert_eq!(profile["cor"], "#123456");
    let (_, profile) = send(
        app,
        Method::PATCH,
        "/api/eu/perfil",
        Some(token),
        json!({"cor":null}),
    )
    .await;
    assert!(profile["cor"].is_null());

    let mut source = std::io::Cursor::new(Vec::new());
    image::DynamicImage::new_rgba8(16, 16)
        .write_to(&mut source, image::ImageFormat::Png)
        .unwrap();
    let (status, profile) = result(
        app,
        request(
            Method::PUT,
            "/api/eu/banner",
            Some(token),
            Body::from(source.into_inner()),
            peer,
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let url = profile["banner"].as_str().unwrap();
    let response = app
        .clone()
        .oneshot(request(Method::GET, url, None, Body::empty(), peer))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.headers()[header::CONTENT_TYPE], "image/webp");
    assert_eq!(
        response.headers()[header::CACHE_CONTROL],
        "public, max-age=31536000, immutable"
    );
    let webp = to_bytes(response.into_body(), 8192).await.unwrap();
    assert_eq!(
        image::guess_format(&webp).unwrap(),
        image::ImageFormat::WebP
    );
    use sha2::{Digest, Sha256};
    assert_eq!(
        url,
        format!("/media/{}.webp", auth::hex(&Sha256::digest(&webp)))
    );
}

#[tokio::test]
async fn an_expired_device_link_cannot_issue_a_session() {
    let fixture = fixture(false).await;
    let owner = join(&fixture.app, &fixture.owner_code, "Dono").await;
    let (_, link) = send(
        &fixture.app,
        Method::POST,
        "/api/aparelhos/link",
        Some(session(&owner)),
        Value::Null,
    )
    .await;
    let code = link["codigo"].as_str().unwrap();
    fixture
        .config
        .db
        .lock()
        .unwrap()
        .execute(
            "UPDATE logins_aparelho SET expira_em = unixepoch() - 1 WHERE codigo_hash = ?1",
            [auth::hash(code)],
        )
        .unwrap();
    assert_eq!(
        send(
            &fixture.app,
            Method::POST,
            "/api/aparelhos/entrar",
            None,
            json!({"codigo": code, "aparelho": "Outro"})
        )
        .await
        .0,
        StatusCode::UNAUTHORIZED
    );
}

#[tokio::test]
async fn invitation_limits_group_ipv6_addresses_by_prefix_and_keep_other_routes_available() {
    let fixture = fixture(false).await;
    let app = &fixture.app;
    let peer = "127.0.0.1:1234".parse().unwrap();
    let call = |uri, ip| {
        let mut req = request(Method::GET, uri, None, Body::empty(), peer);
        req.headers_mut()
            .insert("x-forwarded-for", HeaderValue::from_static(ip));
        app.clone().oneshot(req)
    };
    for _ in 0..10 {
        assert_eq!(
            call("/api/convites/invalido", "2001:db8:1::1")
                .await
                .unwrap()
                .status(),
            StatusCode::NOT_FOUND
        );
    }
    assert_eq!(
        call("/c/invalido", "2001:db8:1::2").await.unwrap().status(),
        StatusCode::TOO_MANY_REQUESTS
    );
    assert_eq!(
        call("/api/convites/invalido", "2001:db8:2::2")
            .await
            .unwrap()
            .status(),
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        call("/api/servidor", "2001:db8:1::2")
            .await
            .unwrap()
            .status(),
        StatusCode::OK
    );
}

#[tokio::test]
async fn invitation_management_keeps_working_after_anonymous_limit() {
    let fixture = fixture(false).await;
    let app = &fixture.app;
    let owner = join(app, &fixture.owner_code, "Dono").await;
    let token = Some(session(&owner));

    for _ in 0..9 {
        assert_eq!(
            send(
                app,
                Method::GET,
                "/api/convites/invalido",
                None,
                Value::Null
            )
            .await
            .0,
            StatusCode::NOT_FOUND
        );
    }
    assert_eq!(
        send(
            app,
            Method::POST,
            "/api/aparelhos/entrar",
            None,
            json!({"codigo": "invalido"})
        )
        .await
        .0,
        StatusCode::TOO_MANY_REQUESTS
    );
    assert_eq!(
        send(
            app,
            Method::POST,
            "/api/convites/invalid/aceitar",
            None,
            json!({})
        )
        .await
        .0,
        StatusCode::TOO_MANY_REQUESTS
    );

    let invite = make_invite(app, session(&owner)).await;
    assert_eq!(
        send(app, Method::GET, "/api/convites", token, Value::Null)
            .await
            .0,
        StatusCode::OK
    );
    let route = format!("/api/convites/{}", invite["id"].as_str().unwrap());
    assert_eq!(
        send(app, Method::DELETE, &route, token, Value::Null)
            .await
            .0,
        StatusCode::NO_CONTENT
    );
}

#[tokio::test(start_paused = true)]
async fn keeps_the_upload_probe_bounded_and_times_out_incomplete_bodies() {
    let fixture = fixture(false).await;
    let peer = "192.0.2.200:1234".parse().unwrap();
    let req = request(
        Method::POST,
        "/api/upload-test",
        None,
        Body::from(vec![0; 16 * 1024 * 1024 + 1]),
        peer,
    );
    assert_eq!(
        result(&fixture.app, req).await.0,
        StatusCode::PAYLOAD_TOO_LARGE
    );
    let body = Body::from_stream(futures_util::stream::pending::<
        Result<axum::body::Bytes, std::io::Error>,
    >());
    let req = request(Method::POST, "/api/upload-test", None, body, peer);
    assert_eq!(
        result(&fixture.app, req).await.0,
        StatusCode::REQUEST_TIMEOUT
    );
}

#[tokio::test]
async fn upload_routes_allow_desktop_bearer_preflight_without_a_session() {
    let fixture = fixture_with_flags(false, None, true, false).await;
    for path in ["/api/upload-test", "/api/upload-test/autorizacao"] {
        for origin in [
            "http://tauri.localhost",
            "https://tauri.localhost",
            "tauri://localhost",
            "http://127.0.0.1:1420",
            "https://example.invalid",
        ] {
            let preflight = Request::builder()
                .method(Method::OPTIONS)
                .uri(path)
                .header(header::ORIGIN, origin)
                .header(header::ACCESS_CONTROL_REQUEST_METHOD, "POST")
                .header(
                    header::ACCESS_CONTROL_REQUEST_HEADERS,
                    "authorization, content-type",
                )
                .body(Body::empty())
                .unwrap();
            let response = fixture.app.clone().oneshot(preflight).await.unwrap();
            let headers = response.headers();
            if origin == "https://example.invalid" {
                assert!(
                    !headers.contains_key(header::ACCESS_CONTROL_ALLOW_ORIGIN),
                    "{path}"
                );
                continue;
            }
            assert!(response.status().is_success(), "{origin} {path}");
            assert_eq!(
                headers
                    .get(header::ACCESS_CONTROL_ALLOW_ORIGIN)
                    .and_then(|h| h.to_str().ok()),
                Some(origin),
                "{origin} {path}"
            );
            let methods = headers[header::ACCESS_CONTROL_ALLOW_METHODS]
                .to_str()
                .unwrap();
            assert!(methods.split(',').any(|method| method.trim() == "POST"));
            let allowed = headers[header::ACCESS_CONTROL_ALLOW_HEADERS]
                .to_str()
                .unwrap();
            for header in ["authorization", "content-type"] {
                assert!(
                    allowed
                        .split(',')
                        .any(|value| value.trim().eq_ignore_ascii_case(header)),
                    "{header} {origin} {path}"
                );
            }
            assert!(!headers.contains_key(header::ACCESS_CONTROL_ALLOW_CREDENTIALS));
        }
        let mut post = request(
            Method::POST,
            path,
            None,
            Body::empty(),
            "192.0.2.200:1234".parse().unwrap(),
        );
        post.headers_mut().insert(
            header::ORIGIN,
            HeaderValue::from_static("http://tauri.localhost"),
        );
        let response = fixture.app.clone().oneshot(post).await.unwrap();
        assert_eq!(response.status(), StatusCode::UNAUTHORIZED, "{path}");
        assert_eq!(
            response.headers()[header::ACCESS_CONTROL_ALLOW_ORIGIN],
            "http://tauri.localhost"
        );
    }
}

#[tokio::test]
async fn strict_upload_requires_a_live_ticket_and_caps_parallel_bodies_and_total_bytes() {
    let fixture = fixture_with_flags(false, None, true, false).await;
    let app = &fixture.app;
    let owner = join(app, &fixture.owner_code, "Dono").await;
    let member = member(app, session(&owner)).await;
    let issue = |account: &Value| {
        let session = session(account).to_owned();
        async move {
            let (status, grant) = send(
                app,
                Method::POST,
                "/api/upload-test/autorizacao",
                Some(&session),
                Value::Null,
            )
            .await;
            assert_eq!(status, StatusCode::OK);
            assert!(grant["expira_em"].as_i64().unwrap() > auth::unix_now());
            grant["token"].as_str().unwrap().to_owned()
        }
    };
    let token = issue(&owner).await;
    let other_token = issue(&member).await;
    let upload =
        |token: Option<&str>, body, ip| request(Method::POST, "/api/upload-test", token, body, ip);
    let peer = "192.0.2.7:1234".parse().unwrap();
    let other_peer = "192.0.2.8:1234".parse().unwrap();
    assert_eq!(
        result(app, upload(None, Body::empty(), peer)).await.0,
        StatusCode::UNAUTHORIZED
    );
    let mut uploads = Vec::new();
    for _ in 0..4 {
        let (started, first_poll) = tokio::sync::oneshot::channel();
        let mut started = Some(started);
        let body = Body::from_stream(futures_util::stream::poll_fn(move |_| {
            if let Some(started) = started.take() {
                let _ = started.send(());
            }
            std::task::Poll::<Option<Result<axum::body::Bytes, std::io::Error>>>::Pending
        }));
        uploads.push(tokio::spawn(app.clone().oneshot(upload(
            Some(&token),
            body,
            peer,
        ))));
        first_poll.await.unwrap();
    }
    assert_eq!(
        result(app, upload(Some(&other_token), Body::empty(), other_peer))
            .await
            .0,
        StatusCode::TOO_MANY_REQUESTS
    );
    for task in uploads {
        task.abort();
        assert!(task.await.unwrap_err().is_cancelled());
    }
    let block = axum::body::Bytes::from(vec![0; 16 * 1024 * 1024]);
    for _ in 0..4 {
        assert_eq!(
            result(app, upload(Some(&token), Body::from(block.clone()), peer))
                .await
                .0,
            StatusCode::OK
        );
    }
    assert_eq!(
        result(app, upload(Some(&other_token), Body::from("x"), other_peer))
            .await
            .0,
        StatusCode::TOO_MANY_REQUESTS
    );
    assert_eq!(
        send(app, Method::GET, "/api/rtt", None, Value::Null)
            .await
            .0,
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        send(
            app,
            Method::POST,
            "/api/sair",
            Some(session(&owner)),
            Value::Null
        )
        .await
        .0,
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        result(app, upload(Some(&token), Body::empty(), peer))
            .await
            .0,
        StatusCode::UNAUTHORIZED
    );
    tokio::time::pause();
    tokio::time::advance(Duration::from_secs(21)).await;
    assert_eq!(
        result(app, upload(Some(&other_token), Body::empty(), other_peer))
            .await
            .0,
        StatusCode::UNAUTHORIZED
    );
}

#[tokio::test]
async fn session_media_requires_active_viewer_and_a_visible_profile_reference() {
    let fixture = fixture_with_flags(false, None, false, true).await;
    let app = &fixture.app;
    let owner = join(app, &fixture.owner_code, "Dono").await;
    let hash = "a".repeat(64);
    let path = format!("/media/{hash}.webp");
    let peer = "192.0.2.200:1234".parse().unwrap();
    let get = |bearer| request(Method::GET, &path, bearer, Body::empty(), peer);
    {
        let db = fixture.config.db.lock().unwrap();
        db.execute(
            "INSERT INTO midias (hash, webp) VALUES (?1, x'00')",
            [&hash],
        )
        .unwrap();
    }
    let bearer = session(&owner);
    assert_eq!(
        result(app, get(Some(bearer))).await.0,
        StatusCode::NOT_FOUND
    );
    fixture
        .config
        .db
        .lock()
        .unwrap()
        .execute(
            "UPDATE usuarios SET avatar = ?1 WHERE id = ?2",
            rusqlite::params![hash, id(&owner)],
        )
        .unwrap();
    assert_eq!(result(app, get(None)).await.0, StatusCode::UNAUTHORIZED);
    let response = app.clone().oneshot(get(Some(bearer))).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(
        response.headers()[header::CACHE_CONTROL],
        "private, no-store"
    );
    let mut cookie = get(None);
    cookie.headers_mut().insert(
        header::COOKIE,
        format!("{}={bearer}", auth::COOKIE).parse().unwrap(),
    );
    assert_eq!(result(app, cookie).await.0, StatusCode::OK);
    assert_eq!(
        send(app, Method::POST, "/api/sair", Some(bearer), Value::Null)
            .await
            .0,
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        result(app, get(Some(bearer))).await.0,
        StatusCode::UNAUTHORIZED
    );
}

#[tokio::test]
async fn stale_admin_context_cannot_mutate_or_enqueue_moderation() {
    let fixture = fixture(false).await;
    let app = &fixture.app;
    let owner = join(app, &fixture.owner_code, "Dono").await;
    let member = member(app, session(&owner)).await;
    let room: String = fixture
        .config
        .db
        .lock()
        .unwrap()
        .query_row("SELECT id FROM salas", [], |row| row.get(0))
        .unwrap();
    let role_path = format!("/api/pessoas/{}/cargo", id(&member));
    let owner_token = Some(session(&owner));
    assert_eq!(
        send(
            app,
            Method::PUT,
            &role_path,
            owner_token,
            json!({"cargo":"admin"})
        )
        .await
        .0,
        StatusCode::NO_CONTENT
    );
    let peer = "192.0.2.200:1234".parse().unwrap();
    let (mut parts, _) = request(
        Method::GET,
        "/api/eu",
        Some(session(&member)),
        Body::empty(),
        peer,
    )
    .into_parts();
    let stale = auth::User::from_request_parts(&mut parts, &fixture.config)
        .await
        .unwrap();
    assert_eq!(
        send(
            app,
            Method::PUT,
            &role_path,
            owner_token,
            json!({"cargo":"membro"})
        )
        .await
        .0,
        StatusCode::NO_CONTENT
    );
    for (method, path, body) in [
        (Method::DELETE, format!("/api/salas/{room}"), ""),
        (
            Method::POST,
            format!("/api/salas/{room}/moderacao/silenciar"),
            "{}",
        ),
        (Method::POST, "/api/convites".into(), "{}"),
    ] {
        let mut req = request(method, &path, None, Body::from(body), peer);
        req.extensions_mut()
            .insert(Ok::<_, StatusCode>(stale.clone()));
        assert_eq!(result(app, req).await.0, StatusCode::FORBIDDEN, "{path}");
    }
    let db = fixture.config.db.lock().unwrap();
    assert_eq!(
        db.query_row(
            "SELECT count(*) FROM moderacao_log WHERE acao = 'silenciar'",
            [],
            |row| row.get::<_, i64>(0)
        )
        .unwrap(),
        0
    );
    assert_eq!(
        db.query_row("SELECT count(*) FROM salas", [], |row| row.get::<_, i64>(0))
            .unwrap(),
        1
    );
}

#[tokio::test]
async fn replacing_initial_invite_invalidates_previous_code_and_stops_after_first_account() {
    let fixture = fixture(false).await;
    let replacement = invites::bootstrap(&mut fixture.config.db.lock().unwrap(), true)
        .unwrap()
        .unwrap();
    let old = format!("/api/convites/{}/aceitar", fixture.owner_code);
    assert_eq!(
        send(
            &fixture.app,
            Method::POST,
            &old,
            None,
            json!({"nome":"Antigo"})
        )
        .await
        .0,
        StatusCode::NOT_FOUND
    );
    join(&fixture.app, &replacement, "Dono").await;
    assert!(
        invites::bootstrap(&mut fixture.config.db.lock().unwrap(), true)
            .unwrap()
            .is_none()
    );
}

#[test]
fn strict_public_origins_require_tls_outside_loopback() {
    for url in [
        "http://192.168.0.10:8100",
        "http://0.0.0.0:8100",
        "http://localhost.example",
    ] {
        let url = origin(url).unwrap();
        assert!(secure_public_url(&url, "https", "http", false));
        assert!(!secure_public_url(&url, "https", "http", true));
    }
    for url in [
        "http://localhost",
        "http://127.0.0.1",
        "http://[::1]",
        "https://192.168.0.10",
    ] {
        assert!(secure_public_url(
            &origin(url).unwrap(),
            "https",
            "http",
            true
        ));
    }
    assert!(!secure_public_url(
        &"ws://192.168.0.10/rtc".parse().unwrap(),
        "wss",
        "ws",
        true
    ));
}

#[tokio::test]
async fn bora_call_takes_answers_and_one_open_call_per_author() {
    let fixture = fixture(false).await;
    let app = &fixture.app;
    let owner = join(app, &fixture.owner_code, "Dono").await;
    let friend = member(app, session(&owner)).await;
    let (status, created) = send(
        app,
        Method::POST,
        "/api/boras",
        Some(session(&owner)),
        json!({"recado":"premier"}),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{created}");
    let bora = created["id"].as_str().unwrap().to_owned();
    let uri = format!("/api/boras/{bora}/resposta");
    assert_eq!(
        send(
            app,
            Method::POST,
            &uri,
            Some(session(&friend)),
            json!({"resposta":"10min"})
        )
        .await
        .0,
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        send(
            app,
            Method::POST,
            &uri,
            Some(session(&friend)),
            json!({"resposta":"talvez"})
        )
        .await
        .0,
        StatusCode::BAD_REQUEST
    );
    let (_, list) = send(
        app,
        Method::GET,
        "/api/boras",
        Some(session(&friend)),
        Value::Null,
    )
    .await;
    assert_eq!(list.as_array().unwrap().len(), 1);
    let answers: Vec<_> = list[0]["respostas"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["resposta"].as_str().unwrap().to_owned())
        .collect();
    assert_eq!(answers, ["dentro", "10min"]);
    assert_eq!(list[0]["recado"], "premier");
    // A new call by the same author closes the first one.
    send(
        app,
        Method::POST,
        "/api/boras",
        Some(session(&owner)),
        json!({}),
    )
    .await;
    let (_, list) = send(
        app,
        Method::GET,
        "/api/boras",
        Some(session(&owner)),
        Value::Null,
    )
    .await;
    assert_eq!(list.as_array().unwrap().len(), 1);
    assert_ne!(list[0]["id"], bora);
    // Only the author (or a manager) closes it.
    let open = list[0]["id"].as_str().unwrap().to_owned();
    assert_eq!(
        send(
            app,
            Method::DELETE,
            &format!("/api/boras/{open}"),
            Some(session(&friend)),
            Value::Null
        )
        .await
        .0,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        send(
            app,
            Method::DELETE,
            &format!("/api/boras/{open}"),
            Some(session(&owner)),
            Value::Null
        )
        .await
        .0,
        StatusCode::NO_CONTENT
    );
    let (_, list) = send(
        app,
        Method::GET,
        "/api/boras",
        Some(session(&owner)),
        Value::Null,
    )
    .await;
    assert!(list.as_array().unwrap().is_empty());
    // Three calls in ten minutes at most.
    assert_eq!(
        send(
            app,
            Method::POST,
            "/api/boras",
            Some(session(&owner)),
            json!({})
        )
        .await
        .0,
        StatusCode::CREATED
    );
    assert_eq!(
        send(
            app,
            Method::POST,
            "/api/boras",
            Some(session(&owner)),
            json!({})
        )
        .await
        .0,
        StatusCode::TOO_MANY_REQUESTS
    );
}

#[tokio::test]
async fn web_login_uses_an_httponly_cookie_and_writes_need_the_web_header() {
    let fixture = fixture(false).await;
    let app = &fixture.app;
    let owner = join(app, &fixture.owner_code, "Dono").await;
    let (_, link) = send(
        app,
        Method::POST,
        "/api/aparelhos/link",
        Some(session(&owner)),
        json!({}),
    )
    .await;
    let url = url::Url::parse(link["url"].as_str().unwrap()).unwrap();
    let code = url
        .query_pairs()
        .find(|(k, _)| k == "codigo")
        .unwrap()
        .1
        .into_owned();
    let req = request(
        Method::POST,
        "/api/aparelhos/entrar",
        None,
        Body::from(json!({"codigo": code, "aparelho": "Celular", "web": true}).to_string()),
        "192.0.2.200:1234".parse().unwrap(),
    );
    let response = app.clone().oneshot(req).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let cookie = response
        .headers()
        .get(header::SET_COOKIE)
        .unwrap()
        .to_str()
        .unwrap()
        .to_owned();
    assert!(
        cookie.contains("HttpOnly")
            && cookie.contains("Secure")
            && cookie.contains("SameSite=Strict")
    );
    let body: Value =
        serde_json::from_slice(&to_bytes(response.into_body(), 64 * 1024).await.unwrap()).unwrap();
    assert!(
        body.get("sessao").is_none(),
        "the browser never sees the token"
    );
    let pair = cookie.split(';').next().unwrap().to_owned();
    let with_cookie = |method: Method, uri: &str, web: bool, value: Value| {
        let mut req = request(
            method,
            uri,
            None,
            Body::from(value.to_string()),
            "192.0.2.200:1234".parse().unwrap(),
        );
        req.headers_mut()
            .insert(header::COOKIE, pair.parse().unwrap());
        if web {
            req.headers_mut()
                .insert(auth::WEB_HEADER, "1".parse().unwrap());
        }
        req
    };
    assert_eq!(
        result(app, with_cookie(Method::GET, "/api/eu", false, Value::Null))
            .await
            .0,
        StatusCode::OK
    );
    assert_eq!(
        result(
            app,
            with_cookie(Method::POST, "/api/boras", false, json!({}))
        )
        .await
        .0,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        result(
            app,
            with_cookie(Method::POST, "/api/boras", true, json!({}))
        )
        .await
        .0,
        StatusCode::CREATED
    );
}
