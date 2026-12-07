# Fase 2 multi-servidor no desktop

Branch `feat/multiservidor-fase2-desktop`, base `98c946e`. Arquivo para o commit: `app/src-tauri/src/conta.rs`.

```text
fix: corrige transmissão e sessão do desktop entre comunidades

Co-Authored-By: Codex <noreply@openai.com>
```

## Alterações

- A ponte registra o par `url` e `screen_token` das rotas `POST /api/salas/{sala_id}/token` e `POST /api/servidores/{servidor_id}/salas/{sala_id}/token`, além das variantes `/cs2/token`. A sessão da origem precisa continuar válida no momento do registro. [Registro](app/src-tauri/src/conta.rs#L417)
- O caminho solicitado é validado antes de confiar na resposta. IDs aceitam letras ASCII, dígitos, hífen e sublinhado. O endpoint `/token` também aceita o sufixo lógico `:cs:ct` ou `:cs:tr`, inclusive com os dois-pontos codificados pelo app. O matcher recusa travessia, separadores codificados, segmentos vazios e sufixos extras. [Validação](app/src-tauri/src/conta.rs#L288)
- A lista autenticada cobre as rotas `/api/servidores` do contrato do Cadeado. Respostas `401` acionam a limpeza da sessão da origem. Respostas `404` de vínculo preservam a sessão. [Rotas autenticadas](app/src-tauri/src/conta.rs#L240)

## Verificação

- Os três testes novos falharam antes da correção e passaram depois. Suíte completa do Tauri no Windows com **38 aprovados, 2 ignorados e nenhuma falha**.
- `cargo fmt --all` e `cargo fmt --manifest-path app/src-tauri/Cargo.toml` passaram, inclusive com `--check`.
- `cargo clippy --offline --locked --manifest-path app/src-tauri/Cargo.toml --all-targets -- -D warnings` e `cargo test --offline --locked --manifest-path app/src-tauri/Cargo.toml` passaram. Usei `TAURI_CONFIG` nesses comandos para dispensar o sidecar e os recursos de empacotamento ausentes no worktree.
- Pendente em homologação: transmitir em Galera e em outra comunidade, repetir em uma sala de time do CS2 e conferir que a perda de vínculo em uma comunidade mantém a sessão nas demais.
