use super::conta::Error;
use crate::{Config, RateKey, client_ip, db};
use axum::{
    extract::{ConnectInfo, FromRequestParts},
    http::{StatusCode, request::Parts},
};
use std::{collections::HashMap, net::SocketAddr, sync::Mutex, time::Duration};
use tokio::time::Instant;

const WINDOW: Duration = Duration::from_secs(60);
const CAPACITY: usize = 4096;

pub(super) struct Ip(pub(super) RateKey);

impl FromRequestParts<std::sync::Arc<Config>> for Ip {
    type Rejection = StatusCode;

    async fn from_request_parts(
        parts: &mut Parts,
        config: &std::sync::Arc<Config>,
    ) -> Result<Self, StatusCode> {
        let peer = parts
            .extensions
            .get::<ConnectInfo<SocketAddr>>()
            .ok_or(StatusCode::INTERNAL_SERVER_ERROR)?
            .0;
        Ok(Self(client_ip(config, peer, &parts.headers)?.into()))
    }
}

#[derive(Default)]
pub(super) struct LoginLimits(Mutex<Entries>);

#[derive(Default)]
struct Entries {
    ips: HashMap<RateKey, Attempt>,
    logins: HashMap<String, Attempt>,
}

#[derive(Clone, Copy)]
struct Attempt {
    expires: Instant,
    next: Instant,
    count: u8,
}

impl Attempt {
    fn new(now: Instant) -> Self {
        Self {
            expires: now + WINDOW,
            next: now,
            count: 0,
        }
    }

    fn wait(self, now: Instant, cap: u8) -> Duration {
        if self.count >= cap {
            self.expires.saturating_duration_since(now)
        } else {
            self.next.saturating_duration_since(now)
        }
    }
}

impl LoginLimits {
    pub(super) fn admit(&self, ip: RateKey, login: Option<&str>) -> Result<(), Error> {
        let mut entries = self.0.lock().map_err(db::internal)?;
        let now = Instant::now();
        entries.ips.retain(|_, v| v.expires > now);
        entries.logins.retain(|_, v| v.expires > now);
        let ip_state = entries.ips.get(&ip).copied().unwrap_or(Attempt::new(now));
        let login_state = login.map(|login| {
            entries
                .logins
                .get(login)
                .copied()
                .unwrap_or(Attempt::new(now))
        });
        let wait = ip_state
            .wait(now, 30)
            .max(login_state.map_or(Duration::ZERO, |entry| entry.wait(now, 8)));
        if !wait.is_zero() {
            return Err(Error::retry(wait.as_secs() + 1));
        }
        if (!entries.ips.contains_key(&ip) && entries.ips.len() >= CAPACITY)
            || login.is_some_and(|login| {
                !entries.logins.contains_key(login) && entries.logins.len() >= CAPACITY
            })
        {
            return Err(Error::retry(60));
        }
        entries.ips.insert(
            ip,
            Attempt {
                count: ip_state.count + 1,
                ..ip_state
            },
        );
        if let Some((login, state)) = login.zip(login_state) {
            let next = now + Duration::from_secs((1_u64 << state.count).min(30));
            entries.logins.insert(
                login.to_owned(),
                Attempt {
                    count: state.count + 1,
                    next,
                    ..state
                },
            );
        }
        Ok(())
    }

    pub(super) fn success(&self, login: &str) {
        if let Ok(mut entries) = self.0.lock() {
            entries.logins.remove(login);
        }
    }
}
