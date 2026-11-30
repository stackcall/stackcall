ALTER TABLE usuarios ADD COLUMN login TEXT CHECK (
    login IS NULL OR (convidado_ate IS NULL AND length(login) BETWEEN 3 AND 24
                      AND login NOT GLOB '*[^a-z0-9._-]*')
);
CREATE UNIQUE INDEX usuarios_login ON usuarios(login) WHERE login IS NOT NULL;
ALTER TABLE usuarios ADD COLUMN senha_hash TEXT CHECK (senha_hash IS NULL OR convidado_ate IS NULL);
ALTER TABLE sessoes ADD COLUMN cookie_renovado_em INTEGER NOT NULL DEFAULT 0;

CREATE TABLE passkeys (
    id TEXT PRIMARY KEY NOT NULL,
    usuario_id TEXT NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
    credential_id BLOB NOT NULL UNIQUE,
    chave_publica BLOB NOT NULL,
    contador INTEGER NOT NULL CHECK (contador BETWEEN 0 AND 4294967295),
    nome TEXT NOT NULL,
    criado_em INTEGER NOT NULL DEFAULT (unixepoch()),
    ultimo_uso INTEGER
);
CREATE INDEX passkeys_usuario ON passkeys(usuario_id);
CREATE TRIGGER passkeys_sem_convidado BEFORE INSERT ON passkeys
WHEN (SELECT convidado_ate FROM usuarios WHERE id = NEW.usuario_id) IS NOT NULL
BEGIN
    SELECT RAISE(ABORT, 'convidado sem passkey');
END;

CREATE TABLE recuperacoes (
    id TEXT PRIMARY KEY NOT NULL,
    usuario_id TEXT NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
    codigo_hash BLOB NOT NULL UNIQUE CHECK (length(codigo_hash) = 32),
    criado_por TEXT NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
    expira_em INTEGER NOT NULL,
    usado INTEGER NOT NULL DEFAULT 0 CHECK (usado IN (0, 1))
);
CREATE INDEX recuperacoes_usuario ON recuperacoes(usuario_id);
CREATE INDEX recuperacoes_expira ON recuperacoes(expira_em);

CREATE TABLE codigos_aparelho (
    id TEXT PRIMARY KEY NOT NULL,
    codigo_hash BLOB NOT NULL UNIQUE CHECK (length(codigo_hash) = 32),
    consulta_hash BLOB NOT NULL UNIQUE CHECK (length(consulta_hash) = 32),
    nome_aparelho TEXT NOT NULL,
    criado_em INTEGER NOT NULL DEFAULT (unixepoch()),
    expira_em INTEGER NOT NULL,
    usuario_id TEXT REFERENCES usuarios(id) ON DELETE CASCADE,
    sessao_origem_id TEXT REFERENCES sessoes(id) ON DELETE CASCADE,
    sessao_entregue INTEGER NOT NULL DEFAULT 0 CHECK (sessao_entregue IN (0, 1)),
    CHECK ((usuario_id IS NULL) = (sessao_origem_id IS NULL))
);
CREATE INDEX codigos_aparelho_expira ON codigos_aparelho(expira_em);
CREATE INDEX codigos_aparelho_sessao ON codigos_aparelho(sessao_origem_id);
