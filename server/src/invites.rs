use crate::{
    Config,
    auth::{self, User},
    db, valid_name,
};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::{HeaderMap, StatusCode, header},
    response::{Html, IntoResponse, Response},
    routing::{get, post},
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

async fn list(
    State(config): State<Arc<Config>>,
    user: User,
) -> Result<Json<Vec<Invite>>, StatusCode> {
    user.manager()?;
    db::run(config, move |conn| {
        user.ensure_manager(conn)?;
        let mut query = conn
            .prepare(
                "SELECT id, criado_por, expira_em, usos_max, usos, revogado
             FROM convites WHERE NOT inicial ORDER BY expira_em DESC, id",
            )
            .map_err(db::internal)?;
        let invites = query
            .query_map([], Invite::from_row)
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
    Json(input): Json<InviteInput>,
) -> Result<(StatusCode, Json<Value>), StatusCode> {
    user.not_guest()?;
    if !config.members_can_invite {
        user.manager()?;
    }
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
    // A group link (more than one use) can spread beyond the group: only managers create it.
    if limit > 1 {
        user.manager()?;
    }
    let code = auth::id();
    let url = invite_url(&config.public_url, &code);
    let manager_required = !config.members_can_invite || limit > 1;
    db::run(config, move |conn| {
        if manager_required {
            user.ensure_manager(conn)?;
        } else {
            user.ensure_active(conn)?;
        }
        if let Some(room) = &input.sala_id {
            crate::rooms::ensure_exists(conn, room)?;
        }
        let id = auth::id();
        let expires: i64 = conn.query_row(
            "INSERT INTO convites (id, criado_por, codigo_hash, expira_em, usos_max, tipo, sala_id)
             VALUES (?1, ?2, ?3, unixepoch() + ?4, ?5, ?6, ?7) RETURNING expira_em",
            params![id, user.id, auth::hash(&code), days * DAY, limit, kind, input.sala_id], |row| row.get(0),
        ).map_err(db::internal)?;
        Ok((StatusCode::CREATED, Json(json!({"id": id, "codigo": code, "url": url.as_str(), "expira_em": expires, "usos_max": limit}))))
    }).await
}

async fn revoke(
    State(config): State<Arc<Config>>,
    user: User,
    Path(id): Path<String>,
) -> Result<StatusCode, StatusCode> {
    user.manager()?;
    db::run(config, move |conn| {
        user.ensure_manager(conn)?;
        let changed = conn
            .execute(
                "UPDATE convites SET revogado = 1 WHERE id = ?1 AND NOT inicial",
                [id],
            )
            .map_err(db::internal)?;
        if changed == 0 {
            return Err(StatusCode::NOT_FOUND);
        }
        Ok(StatusCode::NO_CONTENT)
    })
    .await
}

fn invite_hash(code: &str) -> Result<[u8; 32], StatusCode> {
    auth::is_hex(code, 32)
        .then(|| auth::hash(code))
        .ok_or(StatusCode::NOT_FOUND)
}

fn preview_data(conn: &Connection, code: &str, server_name: &str) -> Result<Value, StatusCode> {
    conn.query_row(
        "SELECT COALESCE(u.nome, ?2), c.tipo, s.id, s.nome
         FROM convites c LEFT JOIN usuarios u ON u.id = c.criado_por
         LEFT JOIN salas s ON s.id = c.sala_id
         WHERE c.codigo_hash = ?1 AND NOT c.revogado AND c.usos < c.usos_max AND c.expira_em > unixepoch()",
        params![invite_hash(code)?, server_name],
        |row| {
            let creator: String = row.get(0)?;
            let kind: String = row.get(1)?;
            let room_id: Option<String> = row.get(2)?;
            let room_name: Option<String> = row.get(3)?;
            let room = room_id.zip(room_name).map(|(id, name)| json!({"id": id, "nome": name}));
            Ok(json!({"servidor": server_name, "convidado_por": creator, "tipo": kind, "sala": room}))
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
    let server_name = config.server_name.clone();
    db::run(config, move |conn| {
        preview_data(conn, &code, &server_name).map(Json)
    })
    .await
    .map_err(InviteError)
}

#[derive(Deserialize)]
struct Join {
    nome: String,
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
    let web = input.web
        || headers
            .get(auth::WEB_HEADER)
            .is_some_and(|value| value == "1");
    let name = input.nome.trim().to_owned();
    if !valid_name(&name) {
        return Err(InviteError(StatusCode::BAD_REQUEST));
    }
    if input
        .login
        .as_deref()
        .is_some_and(|login| !auth::valid_login(login))
    {
        return Err(InviteError(StatusCode::BAD_REQUEST));
    }
    let device = auth::device(
        input
            .aparelho
            .unwrap_or_else(|| if web { "Navegador" } else { "Stackcall" }.into()),
    )
    .map_err(InviteError)?;
    let hash = invite_hash(&code).map_err(InviteError)?;
    db::run(config, move |conn| {
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db::internal)?;
        let (initial, guest, room): (bool, bool, Option<String>) = tx
            .query_row(
                "UPDATE convites SET usos = usos + 1
             WHERE codigo_hash = ?1 AND NOT revogado AND usos < usos_max AND expira_em > unixepoch()
             RETURNING inicial, tipo = 'convidado', sala_id",
                [hash],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()
            .map_err(db::internal)?
            .ok_or(StatusCode::NOT_FOUND)?;
        let id = auth::id();
        let role = if initial && !guest { "dono" } else { "membro" };
        if guest && input.login.is_some() {
            return Err(StatusCode::BAD_REQUEST);
        }
        tx.execute(
            "INSERT INTO usuarios (id, nome, papel, criado_em, convidado_ate, login)
             VALUES (?1, ?2, ?3, unixepoch(), CASE WHEN ?4 THEN unixepoch() + ?5 END, ?6)",
            params![id, name, role, guest, DAY, input.login],
        )
        .map_err(auth::login_conflict)?;
        let session = auth::issue_session(&tx, &id, &device).map_err(db::internal)?;
        tx.commit().map_err(db::internal)?;
        Ok(auth::deliver(StatusCode::CREATED, session, web, Some(room)))
    })
    .await
    .map_err(InviteError)
}

async fn page(
    State(config): State<Arc<Config>>,
    Path(code): Path<String>,
) -> Result<Response, InviteError> {
    let server = config.public_url.origin().ascii_serialization();
    let mut link = Url::parse("stackcall://entrar").expect("valid deep link");
    link.query_pairs_mut()
        .append_pair("servidor", &server)
        .append_pair("codigo", &code);
    let name = config.server_name.clone();
    let code_for_page = code.clone();
    db::run(config, move |conn| preview_data(conn, &code, &name))
        .await
        .map_err(InviteError)?;
    let link = link.as_str().replace('&', "&amp;");
    let html = format!(
        r#"<!doctype html>
<html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Convite do Stackcall</title>
<h1>Convite do Stackcall</h1>
<p><strong><a id="web" href="/app/#convite={code_for_page}">Assistir no navegador</a></strong></p>
<p><a id="abrir" href="{link}">Abrir no app</a></p>
<p><a href="https://github.com/stackcall/releases/releases/latest">Baixar o Stackcall para Windows</a></p>
</html>"#
    );
    Ok((
        [
            (
                header::CONTENT_SECURITY_POLICY,
                "default-src 'none'; base-uri 'none'; frame-ancestors 'none'",
            ),
            (header::REFERRER_POLICY, "no-referrer"),
            (header::CACHE_CONTROL, "no-store"),
        ],
        Html(html),
    )
        .into_response())
}
