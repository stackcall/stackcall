# Fase 2 · Item 5 · Salas e LiveKit

## Mensagem do commit

`feat: isola salas, presença e sinalização por comunidade no LiveKit`

## Arquivos

- `infra/README.md` e `server/migrations/019.sql`
- `server/src/api_tests.rs`, `server/src/api_tests/community_moderation.rs` e `server/src/api_tests/community_rooms.rs`
- `server/src/communities.rs`, `server/src/db.rs`, `server/src/db/migration_tests.rs` e `server/src/livekit.rs`
- `server/src/main.rs`, `server/src/moderation.rs`, `server/src/people.rs` e `server/src/rooms.rs`

Depois do item 4, use `git apply --cached "$env:TEMP/stackcall-fase2-item5.patch"` para preparar só este commit.

## Contrato

Sob `/api/servidores/{servidor_id}`, `GET/POST /salas`, `PATCH/DELETE /salas/{id}`, `POST /salas/{id}/token`, `POST /salas/{id}/cs2/token` e `POST /salas/{sala}/moderacao/{acao}` mantêm os formatos legados. Os caminhos antigos atuam em Galera. `sala_id`, `id` e `pai_id` são IDs lógicos. O nome no JWT e no SFU é `sc:<servidor_id>:<sala_id>`, com `:cs:ct` ou `:cs:tr` nos times. A identidade de voz e a de tela continuam separadas.

A guarda verifica a assinatura e depois confere sala, comunidade, vínculo, convidado e bloqueio de microfone. Os movimentos ficam na mesma comunidade. O chat permanece no canal de dados da sala. A migração 019 enfileira o encerramento dos antigos nomes de Galera, preservando nomes e tentativas já pendentes. A janela da virada requer reconexão, descrita no README de infra. O teto de 50 Mbit/s de saída do Stackcall e a reserva de 50 Mbit/s do Fivestack estão documentados.

## Verificação

- 72 testes do porteiro passaram offline. O novo teste integrou duas comunidades pelo router com SFU simulado por HTTP e conferiu os JWTs de voz e tela, CS2, presença, movimento rejeitado e fechamento das três salas após falha do SFU. Fmt e Clippy com `-D warnings` passaram.
- `node --test infra/tests/livekit-proxy.test.mjs` rodou. O teste da fixture passou. Os dois testes de integração pararam em `spawn caddy ENOENT`, pois o executável não está disponível nesta sessão.
- Em homologação, entrar em Galera e CS com dois clientes, trocar a sala e conferir a reconexão, a moderação e o chat isolado. Depois aferir a saída com várias transmissões, espectadores e TURN. O host, o Caddy real e a medição de banda ficaram para homologação.
