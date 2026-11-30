use crate::{
    Config, db,
    livekit::{LiveKit, Presence},
    origin, required,
};
use axum::http::StatusCode;
use rusqlite::TransactionBehavior;
use std::{env, io, sync::Arc, time::Duration};
use tokio::{
    sync::Mutex,
    time::{self, Instant},
};
use url::Url;

const POLL: Duration = Duration::from_secs(5);
const WAKE_LIMIT: Duration = Duration::from_secs(20);

#[derive(Clone, Copy, PartialEq, Eq)]
enum Power {
    Unknown,
    Running,
    Stopped,
    Waking,
}

struct Activity {
    power: Power,
    idle_since: Option<Instant>,
}

pub struct Sleep {
    idle: Duration,
    controller: Url,
    client: reqwest::Client,
    activity: Mutex<Activity>,
}

#[derive(Default, serde::Serialize)]
pub struct Status {
    ligado: bool,
    minutos: Option<u64>,
    dormindo: bool,
}

pub async fn status(config: &Config) -> Status {
    let Some(sleep) = &config.sleep else {
        return Status::default();
    };
    Status {
        ligado: true,
        minutos: Some(sleep.idle.as_secs() / 60),
        dormindo: sleep.activity.lock().await.power == Power::Stopped,
    }
}

impl Sleep {
    pub fn from_env() -> io::Result<Option<Self>> {
        let minutes = env::var("LIVEKIT_IDLE_MINUTES")
            .unwrap_or_else(|_| "0".into())
            .parse::<u64>()
            .ok()
            .filter(|minutes| *minutes <= 10_080)
            .ok_or_else(|| io::Error::other("LIVEKIT_IDLE_MINUTES deve estar entre 0 e 10080"))?;
        if minutes == 0 {
            return Ok(None);
        }
        Self::new(
            Duration::from_secs(minutes * 60),
            origin(&required("LIVEKIT_CONTROL_URL")?)?,
        )
        .map(Some)
    }

    pub(crate) fn new(idle: Duration, controller: Url) -> io::Result<Self> {
        Ok(Self {
            idle,
            controller,
            client: reqwest::Client::builder()
                .no_proxy()
                .redirect(reqwest::redirect::Policy::none())
                .timeout(Duration::from_secs(8))
                .build()
                .map_err(io::Error::other)?,
            activity: Mutex::new(Activity {
                power: Power::Unknown,
                idle_since: None,
            }),
        })
    }

    async fn control(&self, command: &str) -> bool {
        let mut url = self.controller.clone();
        url.set_path(command);
        self.client.post(url).send().await.is_ok_and(|reply| {
            reply.status().is_success() || reply.status() == StatusCode::NOT_MODIFIED
        })
    }

    pub(crate) async fn check_idle(&self, livekit: &LiveKit) {
        let mut activity = self.activity.lock().await;
        if matches!(activity.power, Power::Stopped | Power::Waking) {
            return;
        }
        let Ok(Ok(online)) = time::timeout(Duration::from_secs(3), livekit.try_online()).await
        else {
            activity.power = Power::Unknown;
            activity.idle_since = None;
            return;
        };
        activity.power = Power::Running;
        if online.occupied() {
            activity.idle_since = None;
            return;
        }
        if activity
            .idle_since
            .get_or_insert_with(Instant::now)
            .elapsed()
            < self.idle
        {
            return;
        }
        if self.control("/stop").await {
            activity.power = Power::Stopped;
        } else {
            activity.power = Power::Unknown;
            eprintln!("Aviso: não foi possível parar o LiveKit pelo controlador");
        }
        activity.idle_since = None;
    }

    async fn wake(&self, livekit: &LiveKit) {
        let started = time::timeout(WAKE_LIMIT, async {
            if !self.control("/start").await {
                return false;
            }
            while !livekit.ready().await {
                time::sleep(Duration::from_millis(500)).await;
            }
            true
        })
        .await;
        let mut activity = self.activity.lock().await;
        if matches!(started, Ok(true)) {
            activity.power = Power::Running;
            activity.idle_since = Some(Instant::now());
        } else {
            activity.power = Power::Unknown;
            eprintln!("Aviso: o LiveKit não respondeu dentro da tentativa de despertar");
        }
    }
}

pub fn monitor(config: Arc<Config>) {
    tokio::spawn(async move {
        let mut timer = time::interval(POLL);
        timer.set_missed_tick_behavior(time::MissedTickBehavior::Skip);
        loop {
            timer.tick().await;
            if let Err(status) = expire_guests(config.clone()).await {
                eprintln!("Aviso: falha ao limpar contas de convidados vencidas ({status})");
            }
            if let Some(sleep) = &config.sleep {
                sleep.check_idle(&config.livekit).await;
            }
        }
    });
}

pub(crate) async fn expire_guests(config: Arc<Config>) -> Result<(), StatusCode> {
    let expired = db::run(config.clone(), |conn| {
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db::internal)?;
        let ids = {
            let mut update = tx
                .prepare(
                    "UPDATE usuarios SET removido_em = unixepoch()
                 WHERE removido_em IS NULL AND convidado_ate <= unixepoch()
                 RETURNING id",
                )
                .map_err(db::internal)?;
            update
                .query_map([], |row| row.get::<_, String>(0))
                .map_err(db::internal)?
                .collect::<rusqlite::Result<Vec<_>>>()
                .map_err(db::internal)?
        };
        for id in &ids {
            tx.execute("DELETE FROM sessoes WHERE usuario_id = ?1", [id])
                .map_err(db::internal)?;
            tx.execute("DELETE FROM logins_aparelho WHERE usuario_id = ?1", [id])
                .map_err(db::internal)?;
        }
        tx.commit().map_err(db::internal)?;
        Ok(ids)
    })
    .await?;
    for id in expired {
        if let Err(status) = config.livekit.kick(&id).await {
            eprintln!("Aviso: falha ao desconectar convidado vencido do LiveKit ({status})");
        }
    }
    Ok(())
}

pub async fn token_ready(config: &Arc<Config>) -> bool {
    let Some(sleep) = &config.sleep else {
        return true;
    };
    let mut activity = sleep.activity.lock().await;
    if activity.power == Power::Running {
        activity.idle_since = Some(Instant::now());
        return true;
    }
    if activity.power != Power::Waking {
        activity.power = Power::Waking;
        let config = config.clone();
        tokio::spawn(async move {
            let sleep = config.sleep.as_ref().expect("configured sleeper");
            sleep.wake(&config.livekit).await;
        });
    }
    false
}

pub async fn presence(config: &Config) -> Presence {
    if let Some(sleep) = &config.sleep
        && matches!(
            sleep.activity.lock().await.power,
            Power::Stopped | Power::Waking
        )
    {
        return Presence::default();
    }
    config
        .livekit
        .try_online()
        .await
        .inspect_err(|status| {
            eprintln!("Aviso: presença do LiveKit indisponível ({status})");
        })
        .unwrap_or_default()
}
