use super::{Connection, MIGRATIONS, migrate, open};
use std::path::PathBuf;

struct Snapshot(PathBuf);

impl Drop for Snapshot {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

fn legacy() -> Connection {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch("PRAGMA foreign_keys = ON").unwrap();
    for migration in &MIGRATIONS[..15] {
        conn.execute_batch(migration).unwrap();
    }
    conn.pragma_update(None, "user_version", 15).unwrap();
    conn.execute_batch(
        "INSERT INTO config VALUES ('nome','Galera'), ('membros_convidam','true');
         INSERT INTO usuarios (id,nome,papel,criado_em,removido_em,convidado_ate,login) VALUES
            ('owner','Dono','dono',10,NULL,NULL,'dono.galera'),
            ('admin','Gestor','admin',11,NULL,NULL,NULL),
            ('member','Membro','membro',12,NULL,NULL,'membro.galera'),
            ('guest','Visita','membro',13,NULL,unixepoch()+3600,NULL),
            ('expired','Vencido','membro',14,20,19,NULL),
            ('removed','Removido','membro',15,21,NULL,NULL);
         INSERT INTO midias VALUES ('pic', X'AA');
         UPDATE usuarios SET avatar = 'pic', bio = 'sobre', jogo = 'CS2', jogo_expira_em = 40
            WHERE id = 'member';
         INSERT INTO sessoes (id,usuario_id,token_hash,nome_aparelho,criado_em,ultimo_uso,cookie_renovado_em)
            VALUES ('device','member',X'0102','Navegador',30,31,32);
         INSERT INTO passkeys (id,usuario_id,credential_id,chave_publica,contador,nome)
            VALUES ('passkey','member',X'0304',X'0506',8,'PIN');
         INSERT INTO salas VALUES ('general','Geral',0), ('game','CS2',1);
         INSERT INTO mensagens VALUES ('message','game','member','texto',33);
         INSERT INTO convites (id,criado_por,codigo_hash,expira_em,usos_max,usos,revogado,tipo,sala_id) VALUES
            ('guest-link','admin',X'11',unixepoch()+3600,4,2,0,'convidado','game'),
            ('expired-link','owner',X'12',1,2,1,0,'membro',NULL),
            ('revoked-link','removed',X'13',unixepoch()+3600,1,0,1,'membro',NULL);
         INSERT INTO amizades VALUES ('member','admin',34);
         INSERT INTO cutucadas VALUES ('poke','member','admin','oi',35,0);
         INSERT INTO boras VALUES ('bora','admin','game','bora',36,37);
         INSERT INTO bora_respostas VALUES ('bora','member','dentro',38);
         INSERT INTO moderacao_log (id,autor_id,acao,sala_id,usuario_id,criado_em,resultado)
            VALUES (7,'owner','expulsar','old-room','removed',39,'ok');
         INSERT INTO livekit_desconexoes VALUES ('removed',41,0), ('erased',42,1);
         INSERT INTO livekit_salas_exclusoes VALUES ('old-room',43,1);",
    )
    .unwrap();
    conn
}

fn number(conn: &Connection, sql: &str) -> i64 {
    conn.query_row(sql, [], |row| row.get(0)).unwrap()
}

#[test]
fn upgrades_a_disposable_v15_snapshot_without_losing_data() {
    let snapshot =
        Snapshot(std::env::temp_dir().join(format!("stackcall-v15-{}.sqlite3", crate::auth::id())));
    legacy()
        .execute("VACUUM INTO ?1", [&snapshot.0.to_string_lossy()])
        .unwrap();
    let conn = open(&snapshot.0).unwrap();
    assert_eq!(number(&conn, "PRAGMA user_version"), 19);
    for (sql, expected) in [
        ("SELECT count(*) FROM pragma_foreign_key_check", 0),
        (
            "SELECT count(*) FROM livekit_salas_exclusoes WHERE sala_id IN ('game', 'game:cs:ct', 'game:cs:tr')",
            3,
        ),
        (
            "SELECT count(*) FROM servidores WHERE nome = 'Galera' AND membros_convidam AND padrao",
            1,
        ),
        (
            "SELECT count(*) FROM config WHERE (chave = 'criacao_servidores' AND valor = 'todos') OR (chave = 'max_servidores_por_pessoa' AND valor = '3')",
            2,
        ),
        (
            "SELECT count(*) FROM membros_servidor m JOIN usuarios u ON u.id = m.usuario_id JOIN servidores s ON s.id = m.servidor_id WHERE s.padrao AND m.papel = u.papel AND m.entrou_em = u.criado_em AND m.removido_em IS u.removido_em AND m.jogo IS u.jogo AND m.jogo_expira_em IS u.jogo_expira_em",
            6,
        ),
        (
            "SELECT count(*) FROM usuarios WHERE (id = 'owner' AND papel_instancia = 'dono') OR (id <> 'owner' AND papel_instancia = 'conta')",
            6,
        ),
        (
            "SELECT count(*) FROM usuarios WHERE id = 'member' AND avatar = 'pic' AND bio = 'sobre' AND login = 'membro.galera'",
            1,
        ),
        (
            "SELECT count(*) FROM sessoes WHERE id = 'device' AND token_hash = X'0102' AND ultimo_uso = 31 AND cookie_renovado_em = 32",
            1,
        ),
        (
            "SELECT count(*) FROM passkeys WHERE id = 'passkey' AND credential_id = X'0304' AND chave_publica = X'0506' AND contador = 8",
            1,
        ),
        (
            "SELECT count(*) FROM convites WHERE (id = 'guest-link' AND codigo_hash = X'11' AND usos = 2 AND usos_max = 4 AND NOT revogado AND sala_id = 'game' AND tipo = 'convidado') OR (id = 'expired-link' AND expira_em = 1 AND NOT revogado) OR (id = 'revoked-link' AND revogado)",
            3,
        ),
        (
            "SELECT count(*) FROM salas WHERE (id = 'general' AND ordem = 0) OR (id = 'game' AND ordem = 1)",
            2,
        ),
        (
            "SELECT count(*) FROM mensagens WHERE id = 'message' AND sala_id = 'game' AND usuario_id = 'member' AND texto = 'texto'",
            1,
        ),
        (
            "SELECT count(*) FROM amizades WHERE usuario_id = 'member' AND amigo_id = 'admin' AND criado_em = 34",
            1,
        ),
        (
            "SELECT count(*) FROM cutucadas WHERE id = 'poke' AND NOT entregue",
            1,
        ),
        (
            "SELECT count(*) FROM boras JOIN bora_respostas ON boras.id = bora_respostas.bora_id WHERE boras.id = 'bora' AND sala_id = 'game' AND resposta = 'dentro'",
            1,
        ),
        (
            "SELECT count(*) FROM moderacao_log WHERE id = 7 AND sala_id = 'old-room' AND resultado = 'ok'",
            1,
        ),
        (
            "SELECT count(*) FROM livekit_desconexoes WHERE (usuario_id = 'removed' AND proxima_tentativa = 41) OR (usuario_id = 'erased' AND confirmar)",
            2,
        ),
        (
            "SELECT count(*) FROM livekit_salas_exclusoes WHERE sala_id = 'old-room' AND proxima_tentativa = 43 AND confirmar",
            1,
        ),
    ] {
        assert_eq!(number(&conn, sql), expected, "{sql}");
    }
    drop(conn);
    let conn = open(&snapshot.0).unwrap();
    assert_eq!(number(&conn, "SELECT count(*) FROM servidores"), 1);
    assert_eq!(number(&conn, "SELECT count(*) FROM membros_servidor"), 6);
    conn.execute(
        "INSERT INTO servidores (id,nome) VALUES ('other','Outro')",
        [],
    )
    .unwrap();
    for sql in [
        "INSERT INTO membros_servidor (servidor_id,usuario_id,papel) VALUES ('other','guest','membro')",
        "UPDATE membros_servidor SET papel = 'admin' WHERE usuario_id = 'guest'",
        "INSERT INTO mensagens (id,servidor_id,sala_id,usuario_id,texto,criado_em) VALUES ('wrong','other','game','member','texto',43)",
        "UPDATE boras SET servidor_id = 'other' WHERE id = 'bora'",
        "UPDATE convites SET servidor_id = 'other' WHERE id = 'guest-link'",
    ] {
        assert!(conn.execute(sql, []).is_err(), "{sql}");
    }
    conn.execute("DELETE FROM salas WHERE id = 'game'", [])
        .unwrap();
    assert_eq!(number(&conn, "SELECT count(*) FROM mensagens"), 0);
    assert_eq!(
        number(
            &conn,
            "SELECT count(*) FROM convites WHERE id = 'guest-link' AND sala_id IS NULL"
        ),
        1
    );
    assert_eq!(
        number(
            &conn,
            "SELECT count(*) FROM boras WHERE id = 'bora' AND sala_id IS NULL"
        ),
        1
    );
}

#[test]
fn rolls_back_upgrade_if_the_legacy_data_breaks_a_foreign_key() {
    let mut conn = legacy();
    conn.execute_batch("PRAGMA foreign_keys = OFF; UPDATE sessoes SET usuario_id = 'missing'; PRAGMA foreign_keys = ON;")
        .unwrap();
    assert!(migrate(&mut conn).is_err());
    assert_eq!(number(&conn, "PRAGMA user_version"), 15);
    assert_eq!(
        number(
            &conn,
            "SELECT count(*) FROM sqlite_schema WHERE name = 'servidores'"
        ),
        0
    );
    assert_eq!(number(&conn, "SELECT count(*) FROM convites"), 3);
}
