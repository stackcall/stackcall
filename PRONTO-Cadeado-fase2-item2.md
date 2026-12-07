# Fase 2 · Item 2 · API e papéis

## Mensagem do commit

`feat: adiciona a API de comunidades e separa os cargos da instância`

## Arquivos do commit

Aplicar depois do commit do item 1. Esta lista inclui as alterações restantes nos arquivos compartilhados.

- `server/src/communities.rs`
- `server/src/main.rs`
- `server/src/auth.rs`
- `server/src/auth/conta.rs`
- `server/src/auth/dados.rs`
- `server/src/auth/recuperacao.rs`
- `server/src/db.rs`
- `server/src/invites.rs`
- `server/src/rooms.rs`
- `server/src/boras.rs`
- `server/src/people.rs`
- `server/src/api_tests.rs`
- `server/src/api_tests/communities.rs`

## Contrato

| Rota | Resultado |
| --- | --- |
| `GET /api/servidores` | Lista só vínculos ativos com `{id, nome, papel, convidado_ate, padrao, em_call}`. |
| `POST /api/servidores` | Recebe `{nome}`. Cria comunidade, vínculo de dono e sala Geral na mesma transação. Retorna o item criado e `membros_convidam: false` com `201`. Convidado ou conta barrada pela política recebe `403`. Cota cheia recebe `409 {erro, codigo: "limite_servidores_por_pessoa", limite}`. |
| `GET /api/servidores/{servidor_id}` | Retorna o item e `membros_convidam`. Sem vínculo ativo recebe `404`. |
| `PATCH /api/servidores/{servidor_id}` | O dono local pode alterar `{nome?, membros_convidam?}`. Retorna o mesmo formato do GET. |
| `GET/PATCH /api/instancia/config` | Só para o dono da instância. Retorna `{criacao_servidores, max_servidores_por_pessoa}`. O PATCH aceita um ou ambos os campos. |
| `PUT /api/instancia/contas/{id}/cargo` | Só para o dono da instância. Recebe `{cargo: "admin"}` ou `{cargo: "conta"}` e devolve `204`. |
| `GET /api/eu` | Acrescenta `papel_instancia` e `criacao_servidores: {permitido, usados, limite}`. `papel` reflete o vínculo padrão ativo e pode ser `null`. |

A sessão continua por origem. As operações de instância não concedem vínculo nem autoridade em outra comunidade. Só o dono da instância pode recuperar conta ou revogar aparelhos de outro titular. Links de recuperação antigos são revalidados na abertura e no uso.

As rotas legadas de salas e convites usam a comunidade padrão. `/api/servidor` conserva os campos legados e lê as configurações atuais dela. O anúncio `comunidades: true` e `servidor_padrao_id` entram depois da matriz de isolamento dos itens restantes. Neste estágio, as comunidades criadas via API têm cadastro e sala inicial. Convites, chamadas, moderação e avisos nas rotas comunitárias entram nos itens 3 a 6.

A conta que ainda é a dona de uma comunidade recebe `409 {erro, codigo: "transferencia_comunidade_necessaria"}` ao tentar se excluir. Isso preserva a comunidade até a definição do fluxo de transferência local. A remoção legada dessa conta também recebe `409`.

## Verificação

- `cargo fmt -p porteiro --check`, `cargo clippy --locked --offline -p porteiro --all-targets -- -D warnings` e `git diff --check` passaram.
- `cargo test --locked --offline -p porteiro` passou com 66 testes. Os dois novos falharam antes da implementação e passaram depois.
- Exercitei criação por conta fixa, concorrência pela última vaga, seleção de vínculos, configuração por cargo, bloqueio de convidado nos dois modos, proteção de dono local, recuperação restrita e recusa de acesso a sala alheia pelo caminho legado. A suíte também repetiu os testes de upgrade do item 1.
- Em homologação, entrar com conta fixa, criar CS, confirmar a sala Geral e repetir com a política `admins`. Conferir que Galera permanece acessível pela sessão da mesma origem. A validação com o cliente da fase 2, a chamada no LiveKit e o teto de banda ficam para os itens restantes.
