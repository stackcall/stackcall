use crate::Config;
use axum::http::StatusCode;
use std::sync::Arc;

use rusqlite::{Connection, TransactionBehavior};
use std::{path::Path, time::Duration};

const MIGRATIONS: &[&str] = &[
    include_str!("../migrations/001.sql"),
    include_str!("../migrations/002.sql"),
    include_str!("../migrations/003.sql"),
    include_str!("../migrations/004.sql"),
    include_str!("../migrations/005.sql"),
    include_str!("../migrations/006.sql"),
    include_str!("../migrations/007.sql"),
    include_str!("../migrations/008.sql"),
    include_str!("../migrations/009.sql"),
    include_str!("../migrations/010.sql"),
    include_str!("../migrations/011.sql"),
    include_str!("../migrations/012.sql"),
    include_str!("../migrations/013.sql"),
    include_str!("../migrations/014.sql"),
    include_str!("../migrations/015.sql"),
    include_str!("../migrations/016.sql"),
    include_str!("../migrations/017.sql"),
    include_str!("../migrations/018.sql"),
    include_str!("../migrations/019.sql"),
    include_str!("../migrations/020.sql"),
];

pub fn open(path: impl AsRef<Path>) -> rusqlite::Result<Connection> {
    let mut db = Connection::open(path)?;
    db.busy_timeout(Duration::from_secs(5))?;
    db.execute_batch(
        "PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA secure_delete = ON;",
    )?;
    migrate(&mut db)?;
    Ok(db)
}

fn migrate(db: &mut Connection) -> rusqlite::Result<()> {
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let version: usize = tx.pragma_query_value(None, "user_version", |row| row.get(0))?;
    let pending = MIGRATIONS
        .get(version..)
        .ok_or(rusqlite::Error::InvalidQuery)?;
    for migration in pending {
        tx.execute_batch(migration)?;
    }
    if !pending.is_empty() {
        let broken: bool = tx.query_row(
            "SELECT EXISTS (SELECT 1 FROM pragma_foreign_key_check)",
            [],
            |row| row.get(0),
        )?;
        if broken {
            return Err(rusqlite::Error::InvalidQuery);
        }
        tx.pragma_update(None, "user_version", MIGRATIONS.len())?;
    }
    tx.commit()
}

pub fn internal(_: impl std::fmt::Debug) -> StatusCode {
    StatusCode::INTERNAL_SERVER_ERROR
}

pub fn queue_livekit_disconnect(conn: &Connection, user_id: &str) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO livekit_desconexoes (usuario_id) VALUES (?1)
         ON CONFLICT(servidor_id, usuario_id) DO UPDATE SET auditoria_id = NULL,
            proxima_tentativa = unixepoch(), confirmar = 0
         WHERE livekit_desconexoes.auditoria_id IS NOT NULL",
        [user_id],
    )?;
    Ok(())
}

pub async fn run<T: Send + 'static>(
    config: Arc<Config>,
    work: impl FnOnce(&mut Connection) -> Result<T, StatusCode> + Send + 'static,
) -> Result<T, StatusCode> {
    tokio::task::spawn_blocking(move || {
        let mut db = config.db.lock().map_err(internal)?;
        work(&mut db)
    })
    .await
    .map_err(internal)?
}

pub fn settings(
    conn: &mut Connection,
    name: Option<&str>,
    members: Option<&str>,
) -> rusqlite::Result<(String, bool)> {
    conn.query_row(
        "UPDATE servidores
         SET nome = COALESCE(?1, nome), membros_convidam = COALESCE(?2 = 'true', membros_convidam)
         WHERE padrao = 1 RETURNING nome, membros_convidam",
        rusqlite::params![name, members],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )
}

pub(crate) fn default_settings(conn: &Connection) -> rusqlite::Result<(String, bool)> {
    conn.query_row(
        "SELECT nome, membros_convidam FROM servidores WHERE padrao = 1",
        [],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )
}

#[cfg(test)]
mod migration_tests;

#[cfg(test)]
mod tests {
    #[test]
    fn upgrading_from_thirteen_preserves_accounts_sessions_and_invites() {
        let mut conn = super::Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
        for migration in &super::MIGRATIONS[..13] {
            conn.execute_batch(migration).unwrap();
        }
        conn.pragma_update(None, "user_version", 13).unwrap();
        conn.execute_batch(
            "INSERT INTO usuarios (id, nome, papel, criado_em, convidado_ate) VALUES
                ('owner', 'Dono', 'dono', 5, NULL), ('member', 'Amigo', 'membro', 6, NULL),
                ('guest', 'Visita', 'membro', 7, 1000);
             INSERT INTO sessoes (id, usuario_id, token_hash, nome_aparelho, criado_em, ultimo_uso)
                VALUES ('device', 'member', X'01', 'PC', 10, 20);
             INSERT INTO convites (id, criado_por, codigo_hash, expira_em, usos_max, usos)
                VALUES ('invite', 'owner', X'02', 200, 4, 1);",
        )
        .unwrap();
        super::migrate(&mut conn).unwrap();
        let state: (i64, i64, i64, i64) = conn
            .query_row(
                "SELECT (SELECT count(*) FROM usuarios WHERE login IS NULL AND senha_hash IS NULL),
                    (SELECT ultimo_uso FROM sessoes WHERE id = 'device'),
                    (SELECT cookie_renovado_em FROM sessoes WHERE id = 'device'),
                    (SELECT usos FROM convites WHERE id = 'invite')",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )
            .unwrap();
        assert_eq!(state, (3, 20, 0, 1));
        assert!(
            conn.execute("UPDATE usuarios SET login = 'guest' WHERE id = 'guest'", [])
                .is_err()
        );
        assert!(conn.execute("INSERT INTO passkeys (id, usuario_id, credential_id, chave_publica, contador, nome)
            VALUES ('key', 'guest', X'03', X'04', 0, 'PC')", []).is_err());
    }

    #[test]
    fn upgrading_from_version_ten_preserves_sessions_and_invalidates_legacy_pairing_codes() {
        let mut conn = super::Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
        for migration in &super::MIGRATIONS[..10] {
            conn.execute_batch(migration).unwrap();
        }
        conn.pragma_update(None, "user_version", 10).unwrap();
        conn.execute_batch(
            "INSERT INTO usuarios (id, nome, papel, criado_em, removido_em) VALUES
                ('active', 'Ativo', 'dono', 10, NULL), ('removed', 'Removido', 'membro', 10, 20);
             INSERT INTO sessoes VALUES ('device', 'active', X'01', 'PC', 10, 20);
             INSERT INTO logins_aparelho VALUES ('old-code', 'active', X'02', unixepoch() + 600, 0);",
        ).unwrap();
        super::migrate(&mut conn).unwrap();
        let state = conn
            .query_row(
                "SELECT (SELECT ultimo_uso FROM sessoes WHERE id = 'device'),
                    (SELECT count(*) FROM logins_aparelho),
                    (SELECT count(*) FROM livekit_desconexoes WHERE usuario_id = 'removed')",
                [],
                |row| {
                    Ok((
                        row.get::<_, i64>(0)?,
                        row.get::<_, i64>(1)?,
                        row.get::<_, i64>(2)?,
                    ))
                },
            )
            .unwrap();
        assert_eq!(state, (20, 0, 1));
    }

    #[test]
    fn removes_stored_sounds_when_upgrading_from_version_six() {
        let mut db = super::Connection::open_in_memory().unwrap();
        for migration in &super::MIGRATIONS[..6] {
            db.execute_batch(migration).unwrap();
        }
        db.pragma_update(None, "user_version", 6).unwrap();
        db.execute(
            "INSERT INTO sons VALUES ('som', 'Sino', '🔔', 'audio/ogg', 20, X'4F676753')",
            [],
        )
        .unwrap();

        super::migrate(&mut db).unwrap();

        let (sounds, rooms): (bool, bool) = db
            .query_row(
                "SELECT EXISTS (SELECT 1 FROM sqlite_schema WHERE name = 'sons'),
                        EXISTS (SELECT 1 FROM sqlite_schema WHERE name = 'salas')",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert!(!sounds);
        assert!(rooms);
    }

    #[test]
    fn creates_the_schema_with_foreign_keys_enabled() {
        let db = super::open(":memory:").unwrap();
        assert_eq!(
            db.query_row(
                "SELECT count(*) FROM sqlite_schema WHERE type = 'table' AND name = 'moderacao_log'",
                [],
                |row| row.get::<_, u32>(0)
            )
            .unwrap(),
            1
        );
        assert!(
            db.execute(
                "INSERT INTO sessoes (id, usuario_id, token_hash, nome_aparelho, criado_em, ultimo_uso)
                 VALUES ('s', 'missing', 'hash', 'PC', 0, 0)",
                []
            )
            .is_err()
        );
    }
}
