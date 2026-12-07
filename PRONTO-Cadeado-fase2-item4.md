# Fase 2 · Item 4 · Moderação por comunidade

## Mensagem do commit

`feat: adiciona expulsão, banimento e silêncio por comunidade`

## Arquivos

- `server/migrations/018.sql`
- `server/src/api_tests.rs` e `server/src/api_tests/community_moderation.rs`
- `server/src/communities.rs`, `server/src/db.rs` e `server/src/db/migration_tests.rs`
- `server/src/invites.rs`, `server/src/livekit.rs`, `server/src/rooms.rs` e `server/src/sleep.rs`
- `server/src/moderation.rs` e `server/src/moderation/members.rs`

Patch isolado e validado sobre o item 3. Use `git apply --cached "$env:TEMP/stackcall-fase2-item4.patch"` para preparar o commit após as alterações dos itens seguintes.

## Contrato

Sob `/api/servidores/{servidor_id}`, `DELETE /pessoas/{id}` expulsa, `PUT /pessoas/{id}/banimento` recebe `{banido}` e `PUT /pessoas/{id}/silencio` recebe `{silenciado}`. `GET /banimentos` retorna `[{usuario_id, nome, banido_em}]`, com horário em Unix segundos. Alvo ou comunidade fora do escopo recebe `404`. Cargo insuficiente recebe `403`.

Expulsar ou banir encerra voz e tela naquela comunidade e revoga os convites emitidos ali pelo alvo. Contas fixas conservam a sessão e os outros vínculos. Para voltar, é preciso um convite válido e, em caso de banimento, desbanir antes. Convidados expulsos perdem a sessão temporária.

O servidor revalida o vínculo e o bloqueio de microfone antes de aceitar um token no proxy. Atualiza as permissões da voz no SFU e mantém escuta, chat e tela. O desbloqueio devolve permissão de publicação. A fila registra o resultado da moderação e faz nova tentativa se o SFU falhar, inclusive uma confirmação após a primeira aplicação. As mutações devolvem `204` quando aplicadas e `202` quando o SFU ainda está pendente. [API do Room Service](https://docs.livekit.io/reference/other/roomservice-api/#updateparticipant)

## Verificação

- 71 testes do porteiro passaram offline. Os fluxos novos provam expulsão, readmissão, banimento, preservação da outra comunidade, recusa de um JWT anterior ao silêncio, emissão com microfone bloqueado e reaplicação da fila após falha do SFU.
- Fmt e Clippy com `-D warnings` passaram.
- Os endpoints Twirp foram exercitados por HTTP com uma fixture local. Falta repetir o cenário com dois clientes e um SFU real, após ligar as chamadas no namespace do item 5.
