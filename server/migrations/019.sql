-- Retire the former SFU names, retaining already queued names and their retries.
INSERT INTO livekit_salas_exclusoes (sala_id, servidor_id)
SELECT salas.id || legacy.suffix, salas.servidor_id
FROM salas JOIN servidores ON servidores.id = salas.servidor_id
CROSS JOIN (SELECT '' AS suffix UNION ALL SELECT ':cs:ct' UNION ALL SELECT ':cs:tr') legacy
WHERE servidores.padrao
ON CONFLICT (sala_id) DO NOTHING;
