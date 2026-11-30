use crate::{
    Attempts, Config, RateKey, WINDOW, allow,
    auth::{self, User},
    client_ip, db,
};
use axum::{
    Json, Router,
    extract::{ConnectInfo, Request, State},
    http::{StatusCode, header},
    routing::post,
};
use futures_util::StreamExt;
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    net::SocketAddr,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{
    sync::Semaphore,
    time::{self, Instant},
};

const TICKET_TTL: Duration = Duration::from_secs(20);
const MAX_TICKETS: usize = 4096;
const MAX_BODY: usize = 16 * 1024 * 1024;
const MAX_GLOBAL_BYTES: usize = 64 * 1024 * 1024;
const READ_TIMEOUT: Duration = Duration::from_secs(20);

#[derive(Clone)]
struct Ticket {
    user: User,
    expires: Instant,
}

pub struct Uploads {
    require_ticket: bool,
    legacy_attempts: Mutex<Attempts>,
    issue_attempts: Mutex<Attempts>,
    tickets: Mutex<HashMap<[u8; 32], Ticket>>,
    in_flight: Semaphore,
    bytes: Mutex<(Instant, usize)>,
}

impl Uploads {
    pub fn new(require_ticket: bool) -> Self {
        Self {
            require_ticket,
            legacy_attempts: Mutex::default(),
            issue_attempts: Mutex::default(),
            tickets: Mutex::default(),
            in_flight: Semaphore::new(4),
            bytes: Mutex::new((Instant::now(), 0)),
        }
    }

    fn account_bytes(&self, bytes: usize) -> Result<(), StatusCode> {
        let mut window = self.bytes.lock().map_err(db::internal)?;
        let now = Instant::now();
        if now.duration_since(window.0) >= WINDOW {
            *window = (now, 0);
        }
        if bytes > MAX_GLOBAL_BYTES - window.1 || window.1 == MAX_GLOBAL_BYTES {
            window.1 = MAX_GLOBAL_BYTES;
            return Err(StatusCode::TOO_MANY_REQUESTS);
        }
        window.1 += bytes;
        Ok(())
    }
}

pub fn routes() -> Router<Arc<Config>> {
    Router::new()
        .route("/api/upload-test/autorizacao", post(authorize))
        .route("/api/upload-test", post(upload))
}

async fn authorize(
    State(config): State<Arc<Config>>,
    user: User,
) -> Result<Json<Value>, StatusCode> {
    user.not_guest()?;
    allow(
        &config.uploads.issue_attempts,
        RateKey::Account(user.id.clone()),
        2,
    )?;
    let now = Instant::now();
    let token = auth::id();
    let mut tickets = config.uploads.tickets.lock().map_err(db::internal)?;
    tickets.retain(|_, ticket| ticket.expires > now);
    if tickets.len() >= MAX_TICKETS {
        return Err(StatusCode::TOO_MANY_REQUESTS);
    }
    tickets.insert(
        auth::hash(&token),
        Ticket {
            user,
            expires: now + TICKET_TTL,
        },
    );
    Ok(Json(
        json!({"token": token, "expira_em": auth::unix_now() + TICKET_TTL.as_secs() as i64}),
    ))
}

async fn upload(
    State(config): State<Arc<Config>>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    request: Request,
) -> Result<Json<Value>, StatusCode> {
    let ticketed = if let Some(value) = request.headers().get(header::AUTHORIZATION) {
        let token = value
            .to_str()
            .ok()
            .and_then(|s| s.strip_prefix("Bearer "))
            .filter(|token| auth::is_hex(token, 32))
            .ok_or(StatusCode::UNAUTHORIZED)?;
        let ticket = config
            .uploads
            .tickets
            .lock()
            .map_err(db::internal)?
            .get(&auth::hash(token))
            .filter(|ticket| ticket.expires > Instant::now())
            .cloned()
            .ok_or(StatusCode::UNAUTHORIZED)?;
        db::run(config.clone(), move |conn| {
            if ticket.expires <= Instant::now() {
                return Err(StatusCode::UNAUTHORIZED);
            }
            ticket.user.ensure_active(conn)
        })
        .await?;
        true
    } else {
        if config.uploads.require_ticket {
            return Err(StatusCode::UNAUTHORIZED);
        }
        allow(
            &config.uploads.legacy_attempts,
            client_ip(&config, peer, request.headers())?.into(),
            60,
        )?;
        false
    };
    let _permit = if ticketed {
        let permit = config
            .uploads
            .in_flight
            .try_acquire()
            .map_err(|_| StatusCode::TOO_MANY_REQUESTS)?;
        config.uploads.account_bytes(0)?;
        Some(permit)
    } else {
        None
    };
    let start = Instant::now();
    let bytes = time::timeout(READ_TIMEOUT, async {
        let mut bytes = 0usize;
        let mut stream = request.into_body().into_data_stream();
        while let Some(chunk) = stream.next().await {
            let chunk = chunk.map_err(|_| StatusCode::BAD_REQUEST)?;
            if ticketed {
                config.uploads.account_bytes(chunk.len())?;
            }
            bytes += chunk.len();
            if bytes > MAX_BODY {
                return Err(StatusCode::PAYLOAD_TOO_LARGE);
            }
        }
        Ok(bytes)
    })
    .await
    .map_err(|_| StatusCode::REQUEST_TIMEOUT)??;
    Ok(Json(
        json!({"bytes": bytes, "ms": start.elapsed().as_millis() as u64}),
    ))
}
