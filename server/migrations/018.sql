ALTER TABLE livekit_desconexoes ADD COLUMN auditoria_id INTEGER REFERENCES moderacao_log(id);
