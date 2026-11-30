CREATE TABLE livekit_desconexoes_015 (
    usuario_id TEXT PRIMARY KEY NOT NULL,
    proxima_tentativa INTEGER NOT NULL DEFAULT (unixepoch()),
    confirmar INTEGER NOT NULL DEFAULT 0 CHECK (confirmar IN (0, 1))
);
INSERT INTO livekit_desconexoes_015 SELECT * FROM livekit_desconexoes;
DROP TABLE livekit_desconexoes;
ALTER TABLE livekit_desconexoes_015 RENAME TO livekit_desconexoes;

CREATE TABLE moderacao_log_015 (
    id INTEGER PRIMARY KEY,
    autor_id TEXT REFERENCES usuarios(id) ON DELETE SET NULL,
    acao TEXT NOT NULL,
    sala_id TEXT NOT NULL,
    usuario_id TEXT REFERENCES usuarios(id) ON DELETE SET NULL,
    destino_id TEXT,
    criado_em INTEGER NOT NULL DEFAULT (unixepoch()),
    resultado TEXT NOT NULL DEFAULT 'pendente'
);
INSERT INTO moderacao_log_015 SELECT * FROM moderacao_log;
DROP TABLE moderacao_log;
ALTER TABLE moderacao_log_015 RENAME TO moderacao_log;
CREATE INDEX moderacao_usuario ON moderacao_log(usuario_id, id DESC);
CREATE INDEX mensagens_autor ON mensagens(usuario_id, criado_em, id);
CREATE INDEX usuarios_convidados_expira ON usuarios(convidado_ate) WHERE convidado_ate IS NOT NULL;
