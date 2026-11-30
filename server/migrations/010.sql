ALTER TABLE convites ADD COLUMN tipo TEXT NOT NULL DEFAULT 'membro' CHECK (tipo IN ('membro', 'convidado'));
ALTER TABLE convites ADD COLUMN sala_id TEXT NULL REFERENCES salas(id) ON DELETE SET NULL;
ALTER TABLE usuarios ADD COLUMN convidado_ate INTEGER NULL;
