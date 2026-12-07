# Fase 2 · Item 1 · Modelo e migração

## Mensagem do commit

`feat: migra o porteiro para o modelo de comunidades`

## Arquivos do commit

- `server/migrations/016.sql`
- `server/src/db.rs`
- `server/src/db/migration_tests.rs`
- `server/src/auth/dados.rs`
- `server/src/people.rs`
- `server/src/rooms.rs`
- `server/src/api_tests.rs`

Se o índice ainda estiver na base v0.11.0, o patch abaixo seleciona só as mudanças deste item nos cinco arquivos que também aparecem no item 2. Validei o patch com `git apply --check --cached`. Os outros dois arquivos são novos.

```powershell
git apply --cached "$env:TEMP/stackcall-fase2-item1-compartilhados.patch"
git add -- server/migrations/016.sql server/src/db/migration_tests.rs
```

## Entrega

A migração converte a instalação em uma instância com comunidade padrão. Preserva o nome existente, a política de convites, contas, sessões, passkeys, perfis, cargos locais, salas, convites, histórico e filas. O dono legado é também o primeiro dono da instância. As demais contas começam com papel de instância `conta`. A política inicial de criação é `todos`, com cota de três comunidades por conta.

O banco separa o vínculo e valida o escopo de salas em mensagens, convites e Boras. Convidados têm um único vínculo de membro. A comunidade padrão tem um ID reservado, identificado junto da origem. Os escritores legados continuam sincronizando o vínculo padrão durante a transição. A migração preserva os nomes antigos na fila de mídia para a virada do item 5. As variáveis de ambiente de nome e convites afetam a comunidade padrão.

A migração se completa em uma transação com `foreign_key_check` antes de gravar a versão. Se a checagem falhar, a versão 15 e os dados anteriores permanecem intactos. O binário antigo exige o snapshot anterior para rollback.

## Verificação

- `cargo fmt -p porteiro --check`, `cargo clippy --locked --offline -p porteiro --all-targets -- -D warnings` e `git diff --check` passaram.
- `cargo test --locked --offline -p porteiro` passou com 64 testes. Os dois testes novos falharam na base antes da implementação e passaram depois.
- O teste abriu um snapshot SQLite descartável da versão 15 via `db::open`. A cópia incluía dono, admin, membro, convidado vigente e vencido, conta removida, perfil, sessão, passkey, convites em estados diferentes, salas, mensagens, avisos e filas. Verificou vínculos, IDs, hashes, integridade, reabertura e restrições entre comunidades. Outro teste comprovou rollback com referência de sessão inconsistente.
- A suíte também executou o bootstrap e rotas legadas em banco vazio. A prova com desktop da fase 1 e uma chamada LiveKit real fica para homologação em uma instância descartável. A API e a liberação para múltiplas comunidades seguem nos próximos itens.
