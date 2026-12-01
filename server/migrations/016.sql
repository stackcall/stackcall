CREATE TABLE servidores (
    id TEXT PRIMARY KEY NOT NULL,
    nome TEXT NOT NULL,
    membros_convidam INTEGER NOT NULL DEFAULT 0 CHECK (membros_convidam IN (0, 1)),
    padrao INTEGER NOT NULL DEFAULT 0 CHECK (padrao IN (0, 1)),
    criado_em INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE UNIQUE INDEX servidores_padrao ON servidores(padrao) WHERE padrao = 1;

-- Reserved bootstrap ID. Public IDs are interpreted together with the instance origin.
INSERT INTO servidores (id, nome, membros_convidam, padrao, criado_em)
VALUES (
    '00000000000000000000000000000000',
    COALESCE((SELECT valor FROM config WHERE chave = 'nome'), 'Stackcall'),
    COALESCE((SELECT valor = 'true' FROM config WHERE chave = 'membros_convidam'), 0),
    1,
    COALESCE((SELECT min(criado_em) FROM usuarios), unixepoch())
);
INSERT INTO config VALUES ('criacao_servidores', 'todos'), ('max_servidores_por_pessoa', '3');

ALTER TABLE usuarios ADD COLUMN papel_instancia TEXT NOT NULL DEFAULT 'conta'
    CHECK (papel_instancia IN ('dono', 'admin', 'conta')
        AND (convidado_ate IS NULL OR papel_instancia = 'conta'));
UPDATE usuarios SET papel_instancia = 'dono' WHERE papel = 'dono';
CREATE UNIQUE INDEX usuarios_dono_instancia ON usuarios(papel_instancia) WHERE papel_instancia = 'dono';

CREATE TABLE membros_servidor (
    servidor_id TEXT NOT NULL REFERENCES servidores(id) ON DELETE CASCADE,
    usuario_id TEXT NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
    papel TEXT NOT NULL CHECK (papel IN ('dono', 'admin', 'membro')),
    entrou_em INTEGER NOT NULL DEFAULT (unixepoch()),
    removido_em INTEGER,
    banido_em INTEGER,
    silenciado_em INTEGER,
    jogo TEXT,
    jogo_expira_em INTEGER,
    PRIMARY KEY (servidor_id, usuario_id)
);
CREATE INDEX membros_servidor_conta ON membros_servidor(usuario_id, servidor_id);
CREATE UNIQUE INDEX membros_servidor_dono ON membros_servidor(servidor_id)
    WHERE papel = 'dono' AND removido_em IS NULL AND banido_em IS NULL;
INSERT INTO membros_servidor (servidor_id, usuario_id, papel, entrou_em, removido_em, jogo, jogo_expira_em)
SELECT '00000000000000000000000000000000', id, papel, criado_em, removido_em, jogo, jogo_expira_em
FROM usuarios;

CREATE TRIGGER membros_servidor_visita_inserir BEFORE INSERT ON membros_servidor
WHEN (SELECT convidado_ate FROM usuarios WHERE id = NEW.usuario_id) IS NOT NULL
    AND (NEW.papel <> 'membro'
        OR EXISTS (SELECT 1 FROM membros_servidor WHERE usuario_id = NEW.usuario_id))
BEGIN
    SELECT RAISE(ABORT, 'visita exige um unico vinculo de membro');
END;
CREATE TRIGGER membros_servidor_visita_alterar BEFORE UPDATE OF papel, servidor_id, usuario_id ON membros_servidor
WHEN (SELECT convidado_ate FROM usuarios WHERE id = NEW.usuario_id) IS NOT NULL
    AND (NEW.papel <> 'membro' OR NEW.servidor_id <> OLD.servidor_id
        OR EXISTS (SELECT 1 FROM membros_servidor WHERE usuario_id = NEW.usuario_id
                   AND (servidor_id <> OLD.servidor_id OR usuario_id <> OLD.usuario_id)))
BEGIN
    SELECT RAISE(ABORT, 'visita exige um unico vinculo de membro');
END;
CREATE TRIGGER usuarios_tipo_fixo BEFORE UPDATE OF convidado_ate ON usuarios
WHEN (OLD.convidado_ate IS NULL) <> (NEW.convidado_ate IS NULL)
BEGIN
    SELECT RAISE(ABORT, 'tipo da conta imutavel');
END;

-- Keep the old default-community writers working during the staged rollout.
CREATE TRIGGER usuarios_ingresso_legado AFTER INSERT ON usuarios
BEGIN
    INSERT INTO membros_servidor (servidor_id, usuario_id, papel, entrou_em, removido_em, jogo, jogo_expira_em)
    SELECT id, NEW.id, NEW.papel, NEW.criado_em, NEW.removido_em, NEW.jogo, NEW.jogo_expira_em
    FROM servidores WHERE padrao;
    UPDATE usuarios SET papel_instancia = 'dono' WHERE id = NEW.id AND NEW.papel = 'dono';
END;
CREATE TRIGGER usuarios_vinculo_legado AFTER UPDATE OF papel, removido_em, jogo, jogo_expira_em ON usuarios
BEGIN
    UPDATE membros_servidor
    SET papel = NEW.papel, removido_em = NEW.removido_em, jogo = NEW.jogo, jogo_expira_em = NEW.jogo_expira_em
    WHERE servidor_id = '00000000000000000000000000000000' AND usuario_id = NEW.id;
END;

CREATE TABLE salas_016 (
    id TEXT PRIMARY KEY NOT NULL,
    nome TEXT NOT NULL,
    ordem INTEGER NOT NULL,
    servidor_id TEXT NOT NULL DEFAULT '00000000000000000000000000000000'
        REFERENCES servidores(id),
    UNIQUE (servidor_id, id)
);
INSERT INTO salas_016 (id, nome, ordem) SELECT id, nome, ordem FROM salas;

CREATE TABLE convites_016 (
    id TEXT PRIMARY KEY NOT NULL,
    criado_por TEXT REFERENCES usuarios(id),
    codigo_hash BLOB NOT NULL UNIQUE,
    expira_em INTEGER NOT NULL,
    usos_max INTEGER NOT NULL CHECK (usos_max > 0),
    usos INTEGER NOT NULL DEFAULT 0 CHECK (usos BETWEEN 0 AND usos_max),
    revogado INTEGER NOT NULL DEFAULT 0 CHECK (revogado IN (0, 1)),
    inicial INTEGER NOT NULL DEFAULT 0 CHECK (inicial IN (0, 1)),
    tipo TEXT NOT NULL DEFAULT 'membro' CHECK (tipo IN ('membro', 'convidado')),
    sala_id TEXT,
    servidor_id TEXT NOT NULL DEFAULT '00000000000000000000000000000000'
        REFERENCES servidores(id),
    FOREIGN KEY (servidor_id, sala_id) REFERENCES salas_016(servidor_id, id)
);
INSERT INTO convites_016 (id, criado_por, codigo_hash, expira_em, usos_max, usos, revogado, inicial, tipo, sala_id)
SELECT id, criado_por, codigo_hash, expira_em, usos_max, usos, revogado, inicial, tipo, sala_id FROM convites;

CREATE TABLE mensagens_016 (
    id TEXT PRIMARY KEY NOT NULL,
    sala_id TEXT NOT NULL,
    usuario_id TEXT NOT NULL REFERENCES usuarios(id),
    texto TEXT NOT NULL,
    criado_em INTEGER NOT NULL,
    servidor_id TEXT NOT NULL DEFAULT '00000000000000000000000000000000',
    FOREIGN KEY (servidor_id, sala_id) REFERENCES salas_016(servidor_id, id) ON DELETE CASCADE
);
INSERT INTO mensagens_016 (id, sala_id, usuario_id, texto, criado_em)
SELECT id, sala_id, usuario_id, texto, criado_em FROM mensagens;

CREATE TABLE boras_016 (
    id TEXT PRIMARY KEY NOT NULL,
    autor_id TEXT NOT NULL REFERENCES usuarios(id),
    sala_id TEXT,
    recado TEXT NOT NULL DEFAULT '',
    criado_em INTEGER NOT NULL,
    expira_em INTEGER NOT NULL,
    servidor_id TEXT NOT NULL DEFAULT '00000000000000000000000000000000'
        REFERENCES servidores(id),
    FOREIGN KEY (servidor_id, sala_id) REFERENCES salas_016(servidor_id, id)
);
INSERT INTO boras_016 (id, autor_id, sala_id, recado, criado_em, expira_em)
SELECT id, autor_id, sala_id, recado, criado_em, expira_em FROM boras;

CREATE TABLE bora_respostas_016 (
    bora_id TEXT NOT NULL REFERENCES boras_016(id) ON DELETE CASCADE,
    usuario_id TEXT NOT NULL REFERENCES usuarios(id),
    resposta TEXT NOT NULL CHECK (resposta IN ('dentro', '10min', 'nao')),
    em INTEGER NOT NULL,
    PRIMARY KEY (bora_id, usuario_id)
);
INSERT INTO bora_respostas_016 (bora_id, usuario_id, resposta, em)
SELECT bora_id, usuario_id, resposta, em FROM bora_respostas;

DROP TABLE convites;
DROP TABLE mensagens;
DROP TABLE bora_respostas;
DROP TABLE boras;
DROP TABLE salas;
ALTER TABLE salas_016 RENAME TO salas;
ALTER TABLE convites_016 RENAME TO convites;
ALTER TABLE mensagens_016 RENAME TO mensagens;
ALTER TABLE boras_016 RENAME TO boras;
ALTER TABLE bora_respostas_016 RENAME TO bora_respostas;

CREATE INDEX salas_servidor ON salas(servidor_id, ordem, id);
CREATE UNIQUE INDEX convites_inicial ON convites(inicial) WHERE inicial = 1;
CREATE INDEX convites_servidor_sala ON convites(servidor_id, sala_id);
CREATE INDEX mensagens_sala ON mensagens(servidor_id, sala_id, criado_em);
CREATE INDEX mensagens_autor ON mensagens(usuario_id, criado_em, id);
CREATE INDEX boras_autor ON boras(autor_id, criado_em);
CREATE INDEX boras_ativos ON boras(servidor_id, expira_em);
CREATE INDEX boras_servidor_sala ON boras(servidor_id, sala_id);

CREATE TRIGGER salas_limpar_referencias BEFORE DELETE ON salas
BEGIN
    UPDATE convites SET sala_id = NULL WHERE servidor_id = OLD.servidor_id AND sala_id = OLD.id;
    UPDATE boras SET sala_id = NULL WHERE servidor_id = OLD.servidor_id AND sala_id = OLD.id;
END;

CREATE TABLE amizades_016 (
    usuario_id TEXT NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
    amigo_id TEXT NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
    criado_em INTEGER NOT NULL,
    servidor_id TEXT NOT NULL DEFAULT '00000000000000000000000000000000'
        REFERENCES servidores(id),
    PRIMARY KEY (servidor_id, usuario_id, amigo_id),
    CHECK (usuario_id <> amigo_id)
);
INSERT INTO amizades_016 (usuario_id, amigo_id, criado_em)
SELECT usuario_id, amigo_id, criado_em FROM amizades;
DROP TABLE amizades;
ALTER TABLE amizades_016 RENAME TO amizades;
CREATE INDEX amizades_conta ON amizades(usuario_id, servidor_id);
CREATE INDEX amizades_amigo ON amizades(amigo_id, servidor_id);

CREATE TABLE cutucadas_016 (
    id TEXT PRIMARY KEY NOT NULL,
    remetente_id TEXT NOT NULL REFERENCES usuarios(id),
    destinatario_id TEXT NOT NULL REFERENCES usuarios(id),
    recado TEXT NOT NULL,
    criado_em REAL NOT NULL,
    entregue INTEGER NOT NULL DEFAULT 0 CHECK (entregue IN (0, 1)),
    servidor_id TEXT NOT NULL DEFAULT '00000000000000000000000000000000'
        REFERENCES servidores(id)
);
INSERT INTO cutucadas_016 (id, remetente_id, destinatario_id, recado, criado_em, entregue)
SELECT id, remetente_id, destinatario_id, recado, criado_em, entregue FROM cutucadas;
DROP TABLE cutucadas;
ALTER TABLE cutucadas_016 RENAME TO cutucadas;
CREATE INDEX cutucadas_envio ON cutucadas(remetente_id, criado_em);
CREATE INDEX cutucadas_pendentes ON cutucadas(destinatario_id, servidor_id, criado_em) WHERE entregue = 0;

CREATE TABLE moderacao_log_016 (
    id INTEGER PRIMARY KEY,
    autor_id TEXT REFERENCES usuarios(id) ON DELETE SET NULL,
    acao TEXT NOT NULL,
    sala_id TEXT NOT NULL,
    usuario_id TEXT REFERENCES usuarios(id) ON DELETE SET NULL,
    destino_id TEXT,
    criado_em INTEGER NOT NULL DEFAULT (unixepoch()),
    resultado TEXT NOT NULL DEFAULT 'pendente',
    servidor_id TEXT NOT NULL DEFAULT '00000000000000000000000000000000'
        REFERENCES servidores(id)
);
INSERT INTO moderacao_log_016 (id, autor_id, acao, sala_id, usuario_id, destino_id, criado_em, resultado)
SELECT id, autor_id, acao, sala_id, usuario_id, destino_id, criado_em, resultado FROM moderacao_log;
DROP TABLE moderacao_log;
ALTER TABLE moderacao_log_016 RENAME TO moderacao_log;
CREATE INDEX moderacao_usuario ON moderacao_log(usuario_id, servidor_id, id DESC);

CREATE TABLE livekit_desconexoes_016 (
    usuario_id TEXT NOT NULL,
    proxima_tentativa INTEGER NOT NULL DEFAULT (unixepoch()),
    confirmar INTEGER NOT NULL DEFAULT 0 CHECK (confirmar IN (0, 1)),
    servidor_id TEXT NOT NULL DEFAULT '00000000000000000000000000000000'
        REFERENCES servidores(id),
    PRIMARY KEY (servidor_id, usuario_id)
);
INSERT INTO livekit_desconexoes_016 (usuario_id, proxima_tentativa, confirmar)
SELECT usuario_id, proxima_tentativa, confirmar FROM livekit_desconexoes;
DROP TABLE livekit_desconexoes;
ALTER TABLE livekit_desconexoes_016 RENAME TO livekit_desconexoes;

-- The old SFU room name is the original room ID. Keep pending entries intact.
CREATE TABLE livekit_salas_exclusoes_016 (
    sala_id TEXT PRIMARY KEY NOT NULL,
    proxima_tentativa INTEGER NOT NULL DEFAULT (unixepoch()),
    confirmar INTEGER NOT NULL DEFAULT 0 CHECK (confirmar IN (0, 1)),
    servidor_id TEXT NOT NULL DEFAULT '00000000000000000000000000000000'
        REFERENCES servidores(id)
);
INSERT INTO livekit_salas_exclusoes_016 (sala_id, proxima_tentativa, confirmar)
SELECT sala_id, proxima_tentativa, confirmar FROM livekit_salas_exclusoes;
DROP TABLE livekit_salas_exclusoes;
ALTER TABLE livekit_salas_exclusoes_016 RENAME TO livekit_salas_exclusoes;
