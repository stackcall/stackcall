CREATE TABLE livekit_desconexoes (
    usuario_id TEXT PRIMARY KEY NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
    proxima_tentativa INTEGER NOT NULL DEFAULT (unixepoch()),
    confirmar INTEGER NOT NULL DEFAULT 0 CHECK (confirmar IN (0, 1))
);

INSERT INTO livekit_desconexoes (usuario_id)
SELECT id FROM usuarios WHERE removido_em IS NOT NULL;
