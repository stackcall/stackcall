use crate::{
    Config,
    auth::{self, OptionalSession, User},
    db, valid_name,
};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
    routing::{delete, get, post},
};
use rusqlite::{Connection, OptionalExtension, Row, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::sync::Arc;
use url::Url;

const DAY: i64 = 86_400;

pub fn routes() -> Router<Arc<Config>> {
    Router::new()
        .route("/api/convites", get(list).post(create))
        .route("/api/convites/{codigo}", get(preview).delete(revoke))
        .route("/api/convites/{codigo}/aceitar", post(accept))
        .route("/api/convites/{codigo}/participar", post(participate))
        .route(
            "/api/servidores/{servidor_id}/convites",
            get(list_scoped).post(create_scoped),
        )
        .route(
            "/api/servidores/{servidor_id}/convites/{id}",
            delete(revoke_scoped),
        )
        .route("/c/{codigo}", get(page))
}

pub fn bootstrap(conn: &mut Connection, replace: bool) -> rusqlite::Result<Option<String>> {
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let exists: bool = tx.query_row(
        "SELECT EXISTS (SELECT 1 FROM usuarios)
             OR (NOT ?1 AND EXISTS (SELECT 1 FROM convites WHERE inicial AND NOT revogado AND expira_em > unixepoch()))",
        [replace], |row| row.get(0),
    )?;
    if exists {
        return Ok(None);
    }
    tx.execute("DELETE FROM convites WHERE inicial", [])?;
    tx.execute(
        "INSERT INTO salas (id, nome, ordem) SELECT ?1, 'Geral', 0 WHERE NOT EXISTS (SELECT 1 FROM salas)",
        [auth::id()],
    )?;
    let code = auth::id();
    tx.execute(
        "INSERT INTO convites (id, codigo_hash, expira_em, usos_max, inicial)
         VALUES (?1, ?2, unixepoch() + ?3, 1, 1)",
        params![auth::id(), auth::hash(&code), 7 * DAY],
    )?;
    tx.commit()?;
    Ok(Some(code))
}

pub fn invite_url(public_url: &Url, code: &str) -> Url {
    let mut url = public_url.clone();
    url.set_path(&format!("/c/{code}"));
    url
}

#[derive(Deserialize)]
struct InviteInput {
    dias: Option<i64>,
    usos_max: Option<i64>,
    #[serde(default)]
    tipo: InviteKind,
    sala_id: Option<String>,
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "lowercase")]
enum InviteKind {
    #[default]
    Membro,
    Convidado,
}

#[derive(Serialize)]
struct Invite {
    id: String,
    criado_por: String,
    expira_em: i64,
    usos_max: i64,
    usos: i64,
    revogado: bool,
}

impl Invite {
    fn from_row(row: &Row<'_>) -> rusqlite::Result<Self> {
        Ok(Self {
            id: row.get(0)?,
            criado_por: row.get(1)?,
            expira_em: row.get(2)?,
            usos_max: row.get(3)?,
            usos: row.get(4)?,
            revogado: row.get(5)?,
        })
    }
}

struct InviteScope {
    id: String,
    manager: bool,
    members_can_invite: bool,
}

fn scope(
    conn: &Connection,
    user: &User,
    requested: Option<&str>,
) -> Result<InviteScope, StatusCode> {
    user.ensure_active(conn)?;
    conn.query_row(
        "SELECT s.id, m.papel IN ('dono', 'admin'), s.membros_convidam
         FROM servidores s JOIN membros_servidor m ON m.servidor_id = s.id
         WHERE s.id = COALESCE(?2, (SELECT id FROM servidores WHERE padrao = 1))
           AND m.usuario_id = ?1 AND m.removido_em IS NULL AND m.banido_em IS NULL",
        params![user.id, requested],
        |row| {
            Ok(InviteScope {
                id: row.get(0)?,
                manager: row.get(1)?,
                members_can_invite: row.get(2)?,
            })
        },
    )
    .optional()
    .map_err(db::internal)?
    .ok_or(StatusCode::NOT_FOUND)
}

fn require_manager(scope: &InviteScope) -> Result<(), StatusCode> {
    if scope.manager {
        Ok(())
    } else {
        Err(StatusCode::FORBIDDEN)
    }
}

async fn list(
    State(config): State<Arc<Config>>,
    user: User,
) -> Result<Json<Vec<Invite>>, StatusCode> {
    list_in(config, user, None).await
}

async fn list_scoped(
    State(config): State<Arc<Config>>,
    user: User,
    Path(id): Path<String>,
) -> Result<Json<Vec<Invite>>, StatusCode> {
    list_in(config, user, Some(id)).await
}

async fn list_in(
    config: Arc<Config>,
    user: User,
    requested: Option<String>,
) -> Result<Json<Vec<Invite>>, StatusCode> {
    db::run(config, move |conn| {
        let scope = scope(conn, &user, requested.as_deref())?;
        require_manager(&scope)?;
        let mut query = conn
            .prepare(
                "SELECT id, criado_por, expira_em, usos_max, usos, revogado
             FROM convites WHERE NOT inicial AND servidor_id = ?1 ORDER BY expira_em DESC, id",
            )
            .map_err(db::internal)?;
        let invites = query
            .query_map([scope.id], Invite::from_row)
            .map_err(db::internal)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(db::internal)?;
        Ok(Json(invites))
    })
    .await
}

async fn create(
    State(config): State<Arc<Config>>,
    user: User,
    headers: HeaderMap,
    Json(input): Json<InviteInput>,
) -> Result<(StatusCode, Json<Value>), StatusCode> {
    user.protect_write(&config, &headers)?;
    create_in(config, user, None, input).await
}

async fn create_scoped(
    State(config): State<Arc<Config>>,
    user: User,
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(input): Json<InviteInput>,
) -> Result<(StatusCode, Json<Value>), StatusCode> {
    user.protect_write(&config, &headers)?;
    create_in(config, user, Some(id), input).await
}

async fn create_in(
    config: Arc<Config>,
    user: User,
    requested: Option<String>,
    input: InviteInput,
) -> Result<(StatusCode, Json<Value>), StatusCode> {
    let (kind, default_days, default_limit) = match input.tipo {
        InviteKind::Membro => ("membro", 7, 1),
        InviteKind::Convidado => ("convidado", 1, 10),
    };
    let days = input.dias.unwrap_or(default_days);
    let limit = input.usos_max.unwrap_or(default_limit);
    if !(1..=365).contains(&days)
        || !(1..=1000).contains(&limit)
        || input
            .sala_id
            .as_ref()
            .is_some_and(|id| !auth::is_hex(id, 32))
    {
        return Err(StatusCode::BAD_REQUEST);
    }
    let code = auth::id();
    let url = invite_url(&config.public_url, &code);
    db::run(config, move |conn| {
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate).map_err(db::internal)?;
        let scope = scope(&tx, &user, requested.as_deref())?;
        user.not_guest()?;
        if !scope.members_can_invite || limit > 1 {
            require_manager(&scope)?;
        }
        if let Some(room) = &input.sala_id {
            crate::rooms::ensure_exists_in(&tx, room, Some(&scope.id))?;
        }
        let id = auth::id();
        let expires: i64 = tx.query_row(
            "INSERT INTO convites (id, criado_por, codigo_hash, expira_em, usos_max, tipo, sala_id, servidor_id)
             VALUES (?1, ?2, ?3, unixepoch() + ?4, ?5, ?6, ?7, ?8) RETURNING expira_em",
            params![id, user.id, auth::hash(&code), days * DAY, limit, kind, input.sala_id, scope.id], |row| row.get(0),
        ).map_err(db::internal)?;
        tx.commit().map_err(db::internal)?;
        Ok((StatusCode::CREATED, Json(json!({"id": id, "codigo": code, "url": url.as_str(), "expira_em": expires, "usos_max": limit}))))
    }).await
}

async fn revoke(
    State(config): State<Arc<Config>>,
    user: User,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Result<StatusCode, StatusCode> {
    user.protect_write(&config, &headers)?;
    revoke_in(config, user, None, id).await
}

async fn revoke_scoped(
    State(config): State<Arc<Config>>,
    user: User,
    Path((server, id)): Path<(String, String)>,
    headers: HeaderMap,
) -> Result<StatusCode, StatusCode> {
    user.protect_write(&config, &headers)?;
    revoke_in(config, user, Some(server), id).await
}

async fn revoke_in(
    config: Arc<Config>,
    user: User,
    requested: Option<String>,
    id: String,
) -> Result<StatusCode, StatusCode> {
    db::run(config, move |conn| {
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db::internal)?;
        let scope = scope(&tx, &user, requested.as_deref())?;
        require_manager(&scope)?;
        let changed = tx.execute(
            "UPDATE convites SET revogado = 1 WHERE id = ?1 AND NOT inicial AND servidor_id = ?2",
            params![id, scope.id],
        ).map_err(db::internal)?;
        if changed == 0 {
            return Err(StatusCode::NOT_FOUND);
        }
        tx.commit().map_err(db::internal)?;
        Ok(StatusCode::NO_CONTENT)
    })
    .await
}

fn invite_hash(code: &str) -> Result<[u8; 32], StatusCode> {
    auth::is_hex(code, 32)
        .then(|| auth::hash(code))
        .ok_or(StatusCode::NOT_FOUND)
}

fn preview_data(conn: &Connection, code: &str) -> Result<Value, StatusCode> {
    conn.query_row(
        "SELECT COALESCE(u.nome, community.nome), c.tipo, s.id, s.nome, community.nome, c.servidor_id
         FROM convites c LEFT JOIN usuarios u ON u.id = c.criado_por
         LEFT JOIN salas s ON s.id = c.sala_id AND s.servidor_id = c.servidor_id
         JOIN servidores community ON community.id = c.servidor_id
         WHERE c.codigo_hash = ?1 AND NOT c.revogado
           AND c.usos < c.usos_max AND c.expira_em > unixepoch()",
        [invite_hash(code)?],
        |row| {
            let creator: String = row.get(0)?;
            let kind: String = row.get(1)?;
            let room_id: Option<String> = row.get(2)?;
            let room_name: Option<String> = row.get(3)?;
            let server_name: String = row.get(4)?;
            let server_id: String = row.get(5)?;
            let room = room_id.zip(room_name).map(|(id, name)| json!({"id": id, "nome": name}));
            Ok(json!({"servidor": server_name, "servidor_nome": server_name, "servidor_id": server_id,
                "convidado_por": creator, "tipo": kind, "sala": room}))
        },
    ).optional().map_err(db::internal)?.ok_or(StatusCode::NOT_FOUND)
}

struct InviteError(StatusCode);

impl IntoResponse for InviteError {
    fn into_response(self) -> Response {
        if self.0 == StatusCode::NOT_FOUND {
            (self.0, Json(json!({"erro": "Convite indisponível"}))).into_response()
        } else {
            self.0.into_response()
        }
    }
}

async fn preview(
    State(config): State<Arc<Config>>,
    Path(code): Path<String>,
) -> Result<Json<Value>, InviteError> {
    db::run(config, move |conn| preview_data(conn, &code).map(Json))
        .await
        .map_err(InviteError)
}

#[derive(Deserialize)]
struct Join {
    nome: Option<String>,
    login: Option<String>,
    aparelho: Option<String>,
    #[serde(default)]
    web: bool,
}

async fn accept(
    State(config): State<Arc<Config>>,
    Path(code): Path<String>,
    headers: HeaderMap,
    Json(input): Json<Join>,
) -> Result<Response, InviteError> {
    join(config, code, headers, input, None, true).await
}

async fn participate(
    State(config): State<Arc<Config>>,
    Path(code): Path<String>,
    OptionalSession(user): OptionalSession,
    headers: HeaderMap,
    Json(input): Json<Join>,
) -> Result<Response, InviteError> {
    if let Some(user) = &user {
        user.protect_write(&config, &headers).map_err(InviteError)?;
    }
    join(config, code, headers, input, user, false).await
}

struct PendingInvite {
    id: String,
    server: String,
    room: Option<String>,
    initial: bool,
    guest: bool,
    default_server: bool,
    available: bool,
}

impl PendingInvite {
    fn consume(&self, conn: &Connection) -> Result<(), StatusCode> {
        if !self.available
            || conn
                .execute(
                    "UPDATE convites SET usos = usos + 1
             WHERE id = ?1 AND usos < usos_max AND NOT revogado AND expira_em > unixepoch()",
                    [&self.id],
                )
                .map_err(db::internal)?
                == 0
        {
            return Err(StatusCode::NOT_FOUND);
        }
        Ok(())
    }
}

fn join_existing(
    conn: &Connection,
    user: &User,
    invite: &PendingInvite,
) -> Result<auth::Profile, StatusCode> {
    user.ensure_active(conn)?;
    user.not_guest()?;
    if invite.guest || invite.initial {
        return Err(StatusCode::FORBIDDEN);
    }
    let membership: Option<(String, bool, bool)> = conn
        .query_row(
            "SELECT papel, removido_em IS NOT NULL, banido_em IS NOT NULL
         FROM membros_servidor WHERE servidor_id = ?1 AND usuario_id = ?2",
            params![invite.server, user.id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()
        .map_err(db::internal)?;
    let role = match membership {
        Some((_, _, true)) => return Err(StatusCode::FORBIDDEN),
        Some((role, false, false)) => role,
        _ => {
            invite.consume(conn)?;
            conn.execute(
                "UPDATE moderacao_log SET resultado = 'superado' WHERE resultado = 'pendente' AND id = (
                    SELECT auditoria_id FROM livekit_desconexoes WHERE servidor_id = ?1 AND usuario_id = ?2
                ) AND acao IN ('expulsar', 'banir')",
                params![invite.server, user.id],
            ).map_err(db::internal)?;
            conn.execute(
                "DELETE FROM livekit_desconexoes WHERE servidor_id = ?1 AND usuario_id = ?2
                  AND auditoria_id IN (SELECT id FROM moderacao_log WHERE acao IN ('expulsar', 'banir'))",
                params![invite.server, user.id],
            ).map_err(db::internal)?;
            conn.execute(
                "INSERT INTO membros_servidor (servidor_id, usuario_id, papel)
                 VALUES (?1, ?2, 'membro')
                 ON CONFLICT(servidor_id, usuario_id) DO UPDATE SET
                    papel = 'membro', removido_em = NULL, entrou_em = unixepoch()",
                params![invite.server, user.id],
            )
            .map_err(db::internal)?;
            "membro".into()
        }
    };
    let mut profile = auth::profile(conn, &user.id).map_err(db::internal)?;
    profile.papel = Some(role);
    Ok(profile)
}

async fn join(
    config: Arc<Config>,
    code: String,
    headers: HeaderMap,
    input: Join,
    user: Option<User>,
    legacy: bool,
) -> Result<Response, InviteError> {
    let _serialized = if user.is_some() {
        Some(config.livekit.membership_sync.lock().await)
    } else {
        None
    };
    let web = input.web
        || headers
            .get(auth::WEB_HEADER)
            .is_some_and(|value| value == "1");
    let hash = invite_hash(&code).map_err(InviteError)?;
    db::run(config.clone(), move |conn| {
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate).map_err(db::internal)?;
        let invite = tx.query_row(
            "SELECT c.id, c.servidor_id, c.sala_id, c.inicial, c.tipo = 'convidado', s.padrao, c.usos < c.usos_max
             FROM convites c JOIN servidores s ON s.id = c.servidor_id
             WHERE c.codigo_hash = ?1 AND NOT c.revogado AND c.expira_em > unixepoch()",
            [hash],
            |row| Ok(PendingInvite {
                id: row.get(0)?, server: row.get(1)?, room: row.get(2)?, initial: row.get(3)?,
                guest: row.get(4)?, default_server: row.get(5)?, available: row.get(6)?,
            }),
        ).optional().map_err(db::internal)?.ok_or(StatusCode::NOT_FOUND)?;
        if legacy && !invite.default_server {
            if !invite.available { return Err(StatusCode::NOT_FOUND); }
            return Ok((StatusCode::CONFLICT, Json(json!({
                "erro": "Atualize o Stackcall para entrar nesta comunidade",
                "codigo": "atualizacao_necessaria",
            }))).into_response());
        }
        if let Some(room) = &invite.room {
            crate::rooms::ensure_exists_in(&tx, room, Some(&invite.server))?;
        }
        let response = if let Some(user) = user {
            let profile = join_existing(&tx, &user, &invite)?;
            Json(json!({"usuario":profile, "servidor_id":invite.server, "sala_id":invite.room})).into_response()
        } else {
            let name = input.nome.as_deref().map(str::trim).filter(|name| valid_name(name))
                .ok_or(StatusCode::BAD_REQUEST)?;
            if input.login.as_deref().is_some_and(|login| invite.guest || !auth::valid_login(login)) {
                return Err(StatusCode::BAD_REQUEST);
            }
            let device = auth::device(input.aparelho.unwrap_or_else(|| if web { "Navegador" } else { "Stackcall" }.into()))?;
            invite.consume(&tx)?;
            let id = auth::id();
            let initial = invite.initial && invite.default_server && !invite.guest;
            let role = if initial { "dono" } else { "membro" };
            let instance_role = if initial { "dono" } else { "conta" };
            tx.execute(
                "INSERT INTO usuarios (id, nome, papel, criado_em, convidado_ate, login, papel_instancia)
                 VALUES (?1, ?2, ?3, unixepoch(), CASE WHEN ?4 THEN unixepoch() + ?5 END, ?6, ?7)",
                params![id, name, role, invite.guest, DAY, input.login, instance_role],
            ).map_err(auth::login_conflict)?;
            tx.execute(
                "INSERT INTO membros_servidor (servidor_id, usuario_id, papel) VALUES (?1, ?2, ?3)",
                params![invite.server, id, role],
            ).map_err(db::internal)?;
            let session = auth::issue_session(&tx, &id, &device).map_err(db::internal)?;
            auth::deliver(StatusCode::CREATED, session, web, Some((invite.server, invite.room)))
        };
        tx.commit().map_err(db::internal)?;
        Ok(response)
    }).await.map_err(InviteError)
}

async fn page(Path(code): Path<String>) -> Response {
    // The web app only opens fragments accepted by linkDoEndereco.
    let code = if (6..=128).contains(&code.len())
        && code
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
    {
        code.as_str()
    } else {
        "invalido"
    };
    (
        StatusCode::FOUND,
        [
            (header::LOCATION, format!("/app/#convite={code}")),
            (header::REFERRER_POLICY, "no-referrer".into()),
            (header::CACHE_CONTROL, "no-store".into()),
        ],
    )
        .into_response()
}
