use super::{
    User, clear_session_cookie, conta::Error, devices, is_hex, passkeys, profile, senha, unix_now,
};
use crate::{Config, RateKey, allow, db};
use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
    routing::{delete, get, post},
};
use base64::{Engine, engine::general_purpose::STANDARD};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    fs::{File, OpenOptions},
    io::{self, BufRead, BufReader, Write},
    path::Path,
    sync::Arc,
};

const GUEST_RETENTION: i64 = 14 * 86_400;

pub(super) fn routes() -> Router<Arc<Config>> {
    Router::new()
        .route("/api/eu/dados", get(export))
        .route("/api/eu/exclusao/passkey/opcoes", post(passkey_options))
        .route(
            "/api/eu/conta",
            delete(remove).layer(DefaultBodyLimit::max(32 * 1024)),
        )
}

async fn export(State(config): State<Arc<Config>>, user: User) -> Result<Response, Error> {
    let data = db::run(config, move |conn| {
        user.ensure_active(conn)?;
        let mut own = serde_json::to_value(profile(conn, &user.id).map_err(db::internal)?)
            .map_err(db::internal)?;
        let (login, preference, avatar, banner) = conn.query_row(
            "SELECT u.login, u.receber_cutucadas, a.webp, b.webp
             FROM usuarios u LEFT JOIN midias a ON a.hash = u.avatar LEFT JOIN midias b ON b.hash = u.banner
             WHERE u.id = ?1", [&user.id], |row| Ok((
                 row.get::<_, Option<String>>(0)?, row.get::<_, String>(1)?,
                 row.get::<_, Option<Vec<u8>>>(2)?, row.get::<_, Option<Vec<u8>>>(3)?,
             )),
        ).map_err(db::internal)?;
        own["login"] = json!(login);
        own["receber_cutucadas"] = json!(preference);
        for (field, image) in [("avatar", avatar), ("banner", banner)] {
            own[field] = json!(image.map(|bytes| format!("data:image/webp;base64,{}", STANDARD.encode(bytes))));
        }
        let mut messages = conn.prepare("SELECT id, sala_id, texto, criado_em FROM mensagens
            WHERE usuario_id = ?1 ORDER BY criado_em, id").map_err(db::internal)?;
        let messages = messages.query_map([&user.id], |row| Ok(json!({
            "id": row.get::<_, String>(0)?, "sala_id": row.get::<_, String>(1)?,
            "texto": row.get::<_, String>(2)?, "criado_em": row.get::<_, i64>(3)?,
        }))).map_err(db::internal)?.collect::<rusqlite::Result<Vec<_>>>().map_err(db::internal)?;
        Ok(json!({"exportado_em": unix_now(), "perfil": own, "aparelhos": devices(conn, &user)?, "mensagens": messages}))
    }).await?;
    Ok((
        [(
            header::CONTENT_DISPOSITION,
            "attachment; filename=\"stackcall-dados.json\"",
        )],
        Json(data),
    )
        .into_response())
}

fn removable(conn: &Connection, user: &User) -> Result<(), StatusCode> {
    match user.require_instance_owner(conn) {
        Ok(()) => return Err(StatusCode::CONFLICT),
        Err(StatusCode::FORBIDDEN) => {}
        Err(status) => return Err(status),
    }
    if super::owns_community(conn, &user.id).map_err(db::internal)? {
        return Err(StatusCode::LOCKED);
    }
    Ok(())
}

fn deletion_error(status: StatusCode) -> Error {
    if status == StatusCode::LOCKED {
        return Error::new(
            StatusCode::CONFLICT,
            "A conta ainda é dona de uma comunidade",
        )
        .with_code("transferencia_comunidade_necessaria");
    }
    if status == StatusCode::CONFLICT {
        Error::new(
            status,
            "Transfira a propriedade da instância antes de excluir a conta",
        )
        .with_code("transferencia_dono_necessaria")
    } else {
        status.into()
    }
}

async fn passkey_options(
    State(config): State<Arc<Config>>,
    user: User,
    headers: HeaderMap,
) -> Result<Response, Error> {
    user.not_guest()?;
    super::conta::web_write(&config, &headers, user.used_cookie)?;
    let actor = user.clone();
    db::run(config.clone(), move |conn| removable(conn, &actor))
        .await
        .map_err(deletion_error)?;
    allow(
        &config.accounts.deletions,
        RateKey::Account(user.id.clone()),
        8,
    )?;
    passkeys::deletion_options(config, user, &headers).await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Confirmation {
    senha_atual: Option<String>,
    credencial: Option<Value>,
}

enum Proof {
    Password(String),
    Passkey(passkeys::DeletionProof),
}

async fn remove(
    State(config): State<Arc<Config>>,
    user: User,
    headers: HeaderMap,
    input: Result<Json<Confirmation>, JsonRejection>,
) -> Result<Response, Error> {
    user.not_guest()?;
    super::conta::web_write(&config, &headers, user.used_cookie)?;
    let Json(input) = input.map_err(|error| match error.status() {
        StatusCode::UNPROCESSABLE_ENTITY => StatusCode::BAD_REQUEST,
        status => status,
    })?;
    let actor = user.clone();
    let hash: Option<String> = db::run(config.clone(), move |conn| {
        removable(conn, &actor)?;
        conn.query_row(
            "SELECT senha_hash FROM usuarios WHERE id = ?1",
            [&actor.id],
            |row| row.get(0),
        )
        .map_err(db::internal)
    })
    .await
    .map_err(deletion_error)?;
    allow(
        &config.accounts.deletions,
        RateKey::Account(user.id.clone()),
        8,
    )?;
    let proof = match (input.senha_atual, input.credencial) {
        (Some(password), None) => {
            let check = hash.clone();
            if !senha::work(&config, move || senha::matches(&password, check.as_deref())).await? {
                return Err(StatusCode::FORBIDDEN.into());
            }
            Proof::Password(hash.ok_or(StatusCode::FORBIDDEN)?)
        }
        (None, Some(credential)) => Proof::Passkey(
            passkeys::confirm_deletion(config.clone(), &user, &headers, credential).await?,
        ),
        _ => return Err(StatusCode::BAD_REQUEST.into()),
    };
    db::run(config.clone(), move |conn| {
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db::internal)?;
        removable(&tx, &user)?;
        let valid = match proof {
            Proof::Password(hash) => tx
                .query_row(
                    "SELECT senha_hash = ?2 FROM usuarios WHERE id = ?1",
                    params![user.id, hash],
                    |row| row.get::<_, Option<bool>>(0),
                )
                .map_err(db::internal)?
                .unwrap_or(false),
            Proof::Passkey(proof) => proof.is_current(&tx, &user.id)?,
        };
        if !valid {
            return Err(StatusCode::FORBIDDEN);
        }
        erase_user(&tx, &user.id).map_err(db::internal)?;
        record_erasure(&config.erasure_log, &user.id).map_err(db::internal)?;
        tx.commit().map_err(db::internal)
    })
    .await
    .map_err(deletion_error)?;
    Ok(clear_session_cookie())
}

fn erase_user(conn: &Connection, id: &str) -> rusqlite::Result<()> {
    let Some((role, avatar, banner)) = conn
        .query_row(
            "SELECT papel_instancia, avatar, banner FROM usuarios WHERE id = ?1",
            [id],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, Option<String>>(1)?,
                    row.get::<_, Option<String>>(2)?,
                ))
            },
        )
        .optional()?
    else {
        return Ok(());
    };
    if role == "dono" || super::owns_community(conn, id)? {
        return Err(rusqlite::Error::InvalidQuery);
    }
    for query in [
        "DELETE FROM convites WHERE criado_por = ?1",
        "DELETE FROM mensagens WHERE usuario_id = ?1",
        "DELETE FROM cutucadas WHERE remetente_id = ?1 OR destinatario_id = ?1",
        "DELETE FROM boras WHERE autor_id = ?1",
        "DELETE FROM bora_respostas WHERE usuario_id = ?1",
        "DELETE FROM push_inscricoes WHERE usuario_id = ?1",
        "DELETE FROM usuarios WHERE id = ?1",
    ] {
        conn.execute(query, [id])?;
    }
    db::queue_livekit_disconnect(conn, id)?;
    conn.execute(
        "DELETE FROM midias WHERE hash IN (?1, ?2)
         AND NOT EXISTS (SELECT 1 FROM usuarios WHERE avatar = midias.hash OR banner = midias.hash)",
        params![avatar, banner],
    )?;
    Ok(())
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Erasure {
    id: String,
    instante: i64,
}

fn erasure_file(path: &Path) -> io::Result<File> {
    let mut options = OpenOptions::new();
    options.append(true).create(true).read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let file = options.open(path)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if file.metadata()?.permissions().mode() & 0o077 != 0 {
            return Err(io::Error::other(
                "O registro de exclusões exige permissões privadas.",
            ));
        }
    }
    Ok(file)
}

fn record_erasure(path: &Path, id: &str) -> io::Result<()> {
    let mut record = serde_json::to_vec(&Erasure {
        id: id.into(),
        instante: unix_now(),
    })?;
    record.push(b'\n');
    let mut file = erasure_file(path)?;
    file.write_all(&record)?;
    file.sync_all()
}

pub(crate) fn replay_erasures(conn: &mut Connection, path: &Path) -> io::Result<()> {
    let file = erasure_file(path)?;
    #[cfg(unix)]
    {
        let parent = path
            .parent()
            .filter(|parent| !parent.as_os_str().is_empty())
            .unwrap_or_else(|| Path::new("."));
        File::open(parent)?.sync_all()?;
    }
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(io::Error::other)?;
    for line in BufReader::new(file).lines() {
        let record: Erasure = serde_json::from_str(&line?)
            .map_err(|_| io::Error::other("Registro de exclusões inválido."))?;
        if !is_hex(&record.id, 32) || record.instante <= 0 {
            return Err(io::Error::other("Registro de exclusões inválido."));
        }
        erase_user(&tx, &record.id).map_err(|_| io::Error::other(
            "Falha ao reaplicar exclusões. Se a cópia contém um antigo dono excluído, transfira a propriedade pelo terminal antes de iniciar."
        ))?;
    }
    tx.commit().map_err(io::Error::other)
}

pub(crate) async fn purge_expired_guests(config: Arc<Config>) -> Result<(), StatusCode> {
    let log = config.erasure_log.clone();
    db::run(config, move |conn| {
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db::internal)?;
        let ids = {
            let mut query = tx
                .prepare("SELECT id FROM usuarios WHERE convidado_ate <= unixepoch() - ?1 LIMIT 32")
                .map_err(db::internal)?;
            query
                .query_map([GUEST_RETENTION], |row| row.get::<_, String>(0))
                .map_err(db::internal)?
                .collect::<rusqlite::Result<Vec<_>>>()
                .map_err(db::internal)?
        };
        for id in ids {
            erase_user(&tx, &id).map_err(db::internal)?;
            record_erasure(&log, &id).map_err(db::internal)?;
        }
        tx.commit().map_err(db::internal)
    })
    .await
}

pub(crate) fn transfer_owner(conn: &mut Connection, user: &str) -> Result<(), StatusCode> {
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(db::internal)?;
    let eligible: bool = tx.query_row(
        "SELECT EXISTS (SELECT 1 FROM usuarios u WHERE id = ?1 AND papel <> 'dono'
        AND removido_em IS NULL AND convidado_ate IS NULL AND ((login IS NOT NULL AND senha_hash IS NOT NULL)
             OR EXISTS (SELECT 1 FROM passkeys WHERE usuario_id = u.id)))", [user], |row| row.get(0),
    ).map_err(db::internal)?;
    if !eligible {
        return Err(StatusCode::CONFLICT);
    }
    let former: String = tx
        .query_row(
            "UPDATE usuarios SET papel = 'membro', papel_instancia = 'conta'
             WHERE papel_instancia = 'dono' RETURNING id",
            [],
            |row| row.get(0),
        )
        .optional()
        .map_err(db::internal)?
        .ok_or(StatusCode::CONFLICT)?;
    tx.execute(
        "UPDATE usuarios SET papel = 'dono', papel_instancia = 'dono' WHERE id = ?1",
        [user],
    )
    .map_err(db::internal)?;
    tx.execute("DELETE FROM recuperacoes WHERE criado_por = ?1", [former])
        .map_err(db::internal)?;
    tx.commit().map_err(db::internal)
}
