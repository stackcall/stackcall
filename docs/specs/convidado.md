# Contrato: convidado + convite fácil (itens 4 e 5)

Decisões do Filippe (30/11/2026): os dois modelos; convidado assiste, ouve e fala.

## Modelo de dados (migração `server/migrations/010.sql`)
- `convites.tipo TEXT NOT NULL DEFAULT 'membro' CHECK (tipo IN ('membro','convidado'))`
- `convites.sala_id TEXT NULL REFERENCES salas(id) ON DELETE SET NULL`: sala onde a pessoa cai ao entrar (opcional nos dois tipos).
- `usuarios.convidado_ate INTEGER NULL`: preenchido só para convidado. O `papel` continua `'membro'` (o CHECK da tabela não muda).

## Regras do convidado
- Acesso dura **24 h a partir do aceite** (`convidado_ate = unixepoch() + 86400`).
- Depois disso: `ensure_active` recusa (401) e uma limpeza periódica (não existe hoje; pode ir junto do timer de `sleep.rs`) marca `removido_em` e apaga as sessões.
- Pode: entrar em salas de voz, falar, ouvir, assistir tela, chat.
- Não pode (403): criar/editar/apagar sala, criar bora, cutucar, adicionar amigo, criar convite, moderar, mudar cargo. Implementar como `User::not_guest()` ao lado de `manager()`.
- Token LiveKit: mesmas permissões do membro, sem publicar tela (`<usuario>:tela`). A resposta traz `screen_token: null` para convidados.
- Aparece em Pessoas com o selo "convidado" e o tempo que falta; dono/admin pode remover na hora.

## API
- `POST /api/convites` aceita `tipo` (`membro` padrão) e `sala_id` opcional. Dono/admin podem criar convites. Com `membros_convidam=true`, membros fixos continuam podendo criar convites de uso único. Convidados recebem 403.
  - Padrões: membro = como hoje; convidado = expira em 1 dia, `usos_max` 10.
- `GET /api/convites/{codigo}` (prévia) devolve também `tipo` e `sala` (`{id, nome}` ou null).
- `POST /api/convites/{codigo}/aceitar` exige `nome` e aceita `aparelho` e `web` opcionais por compatibilidade. A resposta inclui `sala_id` (ou null) para o app entrar direto.
- `GET /api/eu` inclui `convidado_ate` (null para pessoa fixa).
- Cada item de `GET /api/pessoas` inclui `convidado_ate` (Unix em segundos, null para pessoa fixa), como em `/api/eu`.

## Página do link `/c/{codigo}` e app web
- Botão principal **"Assistir no navegador"**, que abre `/app/` com o convite. Botão secundário "Abrir no app".
- No navegador: tela única com "Seu nome" + Entrar → cai direto na sala do convite (ou na primeira sala).
- Convidado vê uma faixa discreta "Convidado · acesso até HH:MM".
- Funciona em Safari/Chrome no Mac: se o navegador não decodifica o codec Original, o fallback Leve que já existe (vigia.ts) assume.

## Convidar fica fácil (dentro do app)
- Botão "Convidar" no cabeçalho da sala: escolhe **Convidado (24 h)** ou **Amigo fixo**. Gera o link já com a sala atual, com botões Copiar e QR code **do convite**.
- O QR de "entrar na sua conta em outro aparelho" ganha o aviso: "Isto entra na SUA conta. Não envie para ninguém."

## Donos
- Servidor (`server/`, migração, testes em `api_tests.rs`, página `/c/`): agente Codex, branch `feat/convidado-servidor`.
- Telas (`app/src/`): Vitral, branch `feat/convidado-telas`, depois dos itens 1 e 2.
- O servidor entra primeiro; as telas usam os campos acima.

## Fora do escopo
- Conta com senha, login social, convidado transmitindo tela, convite por e-mail.
