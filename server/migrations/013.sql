CREATE TABLE livekit_salas_exclusoes (
    sala_id TEXT PRIMARY KEY NOT NULL,
    proxima_tentativa INTEGER NOT NULL DEFAULT (unixepoch()),
    confirmar INTEGER NOT NULL DEFAULT 0 CHECK (confirmar IN (0, 1))
);
