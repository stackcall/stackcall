CREATE VIEW membros_ativos AS
SELECT m.servidor_id, m.usuario_id, m.papel, m.jogo, m.jogo_expira_em, m.silenciado_em, u.convidado_ate
FROM membros_servidor m JOIN usuarios u ON u.id = m.usuario_id
WHERE m.removido_em IS NULL AND m.banido_em IS NULL AND u.removido_em IS NULL
    AND (u.convidado_ate IS NULL OR u.convidado_ate > unixepoch());

DROP VIEW membros_padrao;
CREATE VIEW membros_padrao AS
SELECT m.usuario_id, m.papel FROM membros_ativos m JOIN servidores s ON s.id = m.servidor_id AND s.padrao;

DROP TRIGGER usuarios_vinculo_legado;
CREATE TRIGGER usuarios_vinculo_legado AFTER UPDATE OF papel, removido_em ON usuarios
BEGIN
    UPDATE membros_servidor SET
        papel = CASE WHEN OLD.papel <> NEW.papel THEN NEW.papel ELSE papel END,
        removido_em = CASE WHEN OLD.removido_em IS NOT NEW.removido_em THEN NEW.removido_em ELSE removido_em END
    WHERE servidor_id = (SELECT id FROM servidores WHERE padrao) AND usuario_id = NEW.id;
END;
