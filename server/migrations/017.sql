-- The invite transaction now inserts the membership in its actual community.
DROP TRIGGER usuarios_ingresso_legado;

CREATE VIEW membros_padrao AS
SELECT m.usuario_id, m.papel
FROM membros_servidor m
JOIN servidores s ON s.id = m.servidor_id AND s.padrao
JOIN usuarios u ON u.id = m.usuario_id
WHERE m.removido_em IS NULL AND m.banido_em IS NULL AND u.removido_em IS NULL
    AND (u.convidado_ate IS NULL OR u.convidado_ate > unixepoch());
