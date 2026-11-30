ALTER TABLE logins_aparelho ADD COLUMN sessao_origem_id TEXT REFERENCES sessoes(id) ON DELETE CASCADE;

-- Discard old pairing codes before NULL becomes reserved for local recovery.
DELETE FROM logins_aparelho WHERE sessao_origem_id IS NULL;
CREATE INDEX logins_aparelho_origem ON logins_aparelho(sessao_origem_id);
