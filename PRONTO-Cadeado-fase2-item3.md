# Fase 2 · Item 3 · Convites por comunidade

## Mensagem do commit

`feat: vincula convites e aceites à comunidade de destino`

## Arquivos do commit

- `server/migrations/017.sql`
- `server/src/api_tests.rs`
- `server/src/api_tests/community_invites.rs`
- `server/src/auth.rs`
- `server/src/boras.rs`
- `server/src/db.rs`
- `server/src/db/migration_tests.rs`
- `server/src/invites.rs`
- `server/src/main.rs`
- `server/src/moderation.rs`
- `server/src/people.rs`
- `server/src/pokes.rs`
- `server/src/rooms.rs`

## Contrato para o Vitral

| Rota | Entrada e resposta |
| --- | --- |
| `GET /api/convites/{codigo}` | Prévia pública `{servidor, servidor_id, servidor_nome, convidado_por, tipo, sala}`. `servidor` continua sendo o nome, `tipo` é `membro` ou `convidado` e `sala` é `{id, nome}` ou `null`. Inválido, revogado, vencido ou esgotado recebe `404`. |
| `POST /api/convites/{codigo}/participar` com sessão de conta fixa e convite fixo | Envie JSON `{}`. Retorna `200 {usuario, servidor_id, sala_id}`. Preserva a sessão e o aparelho. Se o vínculo estiver ativo, repetir o aceite de um link ainda válido por data e revogação devolve `200`, inclusive após o último uso. `usuario.papel` reflete o vínculo da comunidade do convite. |
| `POST /api/convites/{codigo}/participar` sem sessão | JSON `{nome, login?, aparelho?, web?}`. Retorna `201 {usuario, servidor_id, sala_id, sessao?}`. No desktop, `sessao` vem no JSON. Na web, a sessão usa o cookie HttpOnly. Uma visita só pode usar esse fluxo e não pode informar login. |
| `POST /api/convites/{codigo}/aceitar` legado | Galera mantém o cadastro legado e inclui `servidor_id` no JSON. Link disponível de outra comunidade recebe `409 {erro, codigo: "atualizacao_necessaria"}` e conserva o uso. |
| `GET/POST /api/servidores/{servidor_id}/convites` | GET lista para gestores no formato legado `[{id, criado_por, expira_em, usos_max, usos, revogado}]`. POST recebe `{tipo?, sala_id?, dias?, usos_max?}` e retorna `201 {id, codigo, url, expira_em, usos_max}`. Membro fixo cria convite de um uso se a comunidade permitir. Convidado recebe `403` na própria comunidade. |
| `DELETE /api/servidores/{servidor_id}/convites/{id}` | Gestor local revoga e recebe `204`. Vínculo ausente ou convite de outra comunidade recebe `404`. |

`sala_id` é o ID da sala ou `null`. Sessão web autenticada usa a origem da instância e `X-Stackcall-Web: 1`. Sessão inválida, com credencial apresentada, recebe `401`. Conta banida na comunidade, convidado tentando usar sessão para entrar e convite de visita com sessão fixa recebem `403`. Login já ocupado recebe `409` e login inválido recebe `400`. Nome é obrigatório para cadastro sem sessão. A validade padrão continua em 7 dias e um uso para convite fixo e em 1 dia e 10 usos para visita.

## Migração e compatibilidade

A `017.sql` retira o gatilho de ingresso automático em Galera. Conta, vínculo, consumo do convite e sessão são gravados na mesma transação. O upgrade preserva os vínculos existentes. O código continua em `/app/#convite=...`. A regra existente de omissão de logs já cobre a rota nova.

A listagem de pessoas e os acessos legados a salas e ações sociais verificam a comunidade padrão. O caminho legado de remoção recusa com `409` quando a conta tem vínculo em outra comunidade, protegendo a sessão e os vínculos até a expulsão local do item 4. `/api/servidor` ainda mantém o anúncio de capacidade da fase 2 reservado para os itens restantes.

## Verificação

- `cargo test --locked --offline -p porteiro` passou com 69 testes. Os três testes novos falharam antes da implementação e passaram depois. Cobrem concorrência pela última vaga, reaceite, cookie e bearer, origem web incorreta, sala alheia, banimento, tentativas sem consumo, validade e revogação.
- `cargo fmt -p porteiro --check`, `cargo clippy --locked --offline -p porteiro --all-targets -- -D warnings`, build offline e `git diff --check` passaram.
- Pelo binário em loopback, criei CS, confirmei a prévia, recebi `409` pelo caminho legado, cadastrei uma conta com cookie e repeti o aceite pela mesma sessão. A conta só listou CS e ficou ausente da lista legada de Galera. O banco descartável foi removido ao fim.
- Para validar no cliente em homologação, abra um link de CS numa instalação de ensaio com duas contas. Aceite com sessão fixa e confira os dois vínculos na mesma origem. Abra em janela sem sessão e confira que a nova conta pertence só a CS. Faça o mesmo pelo cliente legado e confira a indicação de atualizar. A validação com as telas do Vitral, LiveKit e mídia por vínculo compartilhado fica para os próximos itens.
