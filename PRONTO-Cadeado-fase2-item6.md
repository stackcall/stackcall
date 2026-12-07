# Fase 2 · Item 6 · Pessoas, avisos e mídia de perfil

## Mensagem do commit

`feat: isola pessoas, avisos e mídia de perfil por comunidade`

## Arquivos

- `infra/README.md` e `server/migrations/020.sql`
- `server/src/api_tests.rs`, `server/src/api_tests/communities.rs`, `server/src/api_tests/community_invites.rs` e `server/src/api_tests/community_social.rs`
- `server/src/auth.rs`, `server/src/boras.rs`, `server/src/communities.rs`, `server/src/db.rs` e `server/src/db/migration_tests.rs`
- `server/src/main.rs`, `server/src/people.rs`, `server/src/pokes.rs`, `server/src/profile.rs`, `server/src/push.rs` e `server/src/rooms.rs`

Depois dos itens 4 e 5, use `git apply --cached "$env:TEMP/stackcall-fase2-item6.patch"` para preparar este commit. A sequência dos três patches foi conferida sobre uma cópia descartável da base.

## Contrato para o Vitral

`GET /api/servidor` anuncia `comunidades: true` e `servidor_padrao_id`. Os caminhos antigos continuam em Galera.

| Rota sob `/api/servidores/{servidor_id}` | Contrato |
| --- | --- |
| `GET /pessoas` | Lista os vínculos ativos. `papel`, `silenciado`, `jogo`, `amigo`, `online` e `sala` refletem esta comunidade. O próprio item traz as cutucadas pendentes da comunidade e, quando houver, o movimento de sala. Cada cutucada contém `{id, de, recado, criado_em, servidor_id}`. |
| `PUT /eu/jogo` | Recebe `{jogo}` e devolve `204`. Uma string vazia limpa o jogo e o estado expira após 120 s. |
| `POST/DELETE /amigos/{id}` | Marca ou desmarca o favorito pessoal na comunidade, com `204`. |
| `PUT /pessoas/{id}/cargo` | O dono local pode alterar `{cargo: "admin"}` ou `{cargo: "membro"}`, com `204`. |
| `POST /cutucar` | Recebe `{para, recado?}` e devolve `204`. Aplica a preferência do destinatário e o favorito daquela comunidade. |
| `GET/POST /boras` | O GET mantém os campos atuais e acrescenta `servidor_id`. O POST recebe `{sala?, recado?}` e devolve `201 {id, servidor_id}`. |
| `POST /boras/{id}/resposta` e `DELETE /boras/{id}` | Mantêm formato e status legados. Os alvos são resolvidos só dentro da comunidade. |

O push inclui `origem` e `servidor_id` junto aos campos atuais. A entrega revalida os vínculos de remetente e destinatário e a preferência do destinatário. A preferência pessoal de cutucadas e a inscrição push continuam na instância.

Com mais de uma comunidade, avatar e banner exigem sessão e perfil próprio ou vínculo ativo compartilhado. Sem esse vínculo, o caminho do hash devolve `404`. Respostas autorizadas usam `private, no-store`. Em instalações com uma comunidade, `PORTEIRO_EXIGIR_SESSAO_MIDIA` continua controlando a compatibilidade de mídia.

## Verificação

- 74 testes do porteiro passaram offline, com fmt, Clippy em `-D warnings`, build e `git diff --check` verdes.
- Os testes isolam favoritos e jogo, exercitam Bora e cutucadas, provam que ler Galera não consome avisos de CS e verificam avatar e banner sem sessão, com vínculo e após expulsão.
- Pelo binário em loopback, aceitei um convite de CS, abri um Bora, consumi a cutucada no escopo certo e validei o JWT da sala na guarda. Com o SFU fora do ar, a expulsão retornou `202`, o JWT passou a receber `401` e a sessão da conta continuou válida.
- Para homologar no cliente, inscreva dois aparelhos, deixe um perfil apenas em Galera e outro também em CS. Envie os avisos a partir de CS, abra a comunidade indicada no clique e confirme que Galera conservou sua própria caixa. Expulse o vínculo de CS e repita a consulta ao avatar e banner de um perfil que está só ali. A entrega externa pelo Web Push e esse fluxo nas telas ficam para a homologação.
