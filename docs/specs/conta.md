# Contrato: conta de verdade (passkey, senha opcional, recuperação pelo dono, sessão que renova)

Decisões do Filippe (30/11/2026): passkey + senha opcional + recuperação pelo dono + sessão que renova. Endereço continua o sslip.io por enquanto.

## Por quê
Hoje só entra num aparelho novo quem já tem outro aparelho logado (QR) ou um convite novo. Quem só usa navegador (ex.: Mac sem o app) fica preso. Referência de mercado: Discord/Slack (usuário + senha), Google/Apple/GitHub (passkey), WhatsApp Web (QR como atalho), Netflix/Steam na TV (código de aparelho), apps self-hosted (link de recuperação gerado pelo admin).

## Modelo de dados (migração `014.sql`)
- `usuarios.login TEXT NULL UNIQUE` (minúsculo, `[a-z0-9._-]{3,24}`). Separado de `nome` (nome de exibição, pode repetir).
- `usuarios.senha_hash TEXT NULL` (argon2id, parâmetros OWASP atuais).
- Tabela `passkeys(id, usuario_id → usuarios ON DELETE CASCADE, credential_id BLOB UNIQUE, chave_publica BLOB, contador INTEGER, nome TEXT, criado_em, ultimo_uso)`.
- Tabela `recuperacoes(id, usuario_id, codigo_hash UNIQUE, criado_por, expira_em, usado)`.
- Tabela `codigos_aparelho(id, codigo_hash UNIQUE, consulta_hash UNIQUE, nome_aparelho, criado_em, expira_em, usuario_id NULL, sessao_origem_id NULL, sessao_entregue)` para o fluxo de código curto (estilo TV).
- Convidado (`convidado_ate` não nulo) nunca tem login, senha nem passkey.

## Sessão que renova
- Sai o limite absoluto de 90 dias. Fica só o de 30 dias sem uso (já conferido antes de renovar `ultimo_uso`).
- Cookie da web renova o `Max-Age` (30 dias) no máximo uma vez por dia, a partir do uso.

## API (porteiro)
Respostas de sessão usam o mesmo `auth::deliver` do convite (cookie na web, token no corpo no desktop).

**Conta (autenticado, não convidado):**
- `PUT /api/conta/login {login}` → 204; 409 se já usado; 400 se inválido.
- `PUT /api/conta/senha {atual?, nova}` → 204. `nova` com 10+ caracteres. Se já existe senha, `atual` é obrigatório. `DELETE /api/conta/senha {atual}` → 204 (só se houver passkey). Senha atual incorreta → 403 `{erro}` nas duas rotas.
- `POST /api/conta/passkeys/opcoes` → JSON WebAuthn de registro com `residentKey: required` e `userVerification: required`. `POST /api/conta/passkeys {credencial, nome}` → 201 `{id}`. `GET /api/conta/passkeys` → `[{id, nome, criado_em, ultimo_uso}]`. `DELETE /api/conta/passkeys/{id}` → 204. A última passkey só pode ser removida se a conta já tiver login e senha. Caso contrário, retorna 409.
- `GET /api/eu` passa a incluir `login` (string ou null), `tem_senha` (bool) e `passkeys` (número).

**Entrar (anônimo):**
- `POST /api/entrar/senha {login, senha, aparelho, web}` → sessão. Erro genérico 401 "Usuário ou senha inválidos".
- `POST /api/entrar/passkey/opcoes {}` → JSON WebAuthn para entrada discoverable, sem digitar o usuário. `POST /api/entrar/passkey {credencial, aparelho, web}` → sessão.
- Limites: por IP e por login, com espera progressiva; tentativas não revelam se o login existe.

**Código de aparelho (estilo TV, para o app do PC entrar sem senha):**
- `POST /api/entrar/codigo {aparelho?}` (anônimo, do app) → `{codigo_curto: "ABCD-1234", consulta, expira_em}` (10 min). O app envia o nome do aparelho quando disponível. O padrão é `Stackcall`.
- `GET /api/aparelhos/autorizar/{codigo_curto}` (autenticado) → `{nome_aparelho, criado_em}`. A tela mostra a prévia e pede confirmação antes de autorizar.
- `POST /api/aparelhos/autorizar {codigo_curto}` (autenticado, num navegador logado) → 204.
- `POST /api/entrar/codigo/consulta {consulta, aparelho}` (app consulta a cada 2-3 s) → 202 enquanto espera; sessão quando autorizado; 410 se venceu.
- Prévia e autorização retornam 404 genérico para código curto incorreto ou vencido, com rate limit. Convidados podem parear a própria conta com o mesmo `convidado_ate`.

**Recuperação pelo dono:**
- `POST /api/pessoas/{id}/recuperacao` (dono para qualquer um; admin só para membro) → `{url, expira_em}` (24 h, uso único). Não vale para convidado nem para conta removida.
- `GET /r/{codigo}` → 302 para `/app/#recuperar=<codigo>`, com `Referrer-Policy: no-referrer`. O app abre a tela **Recuperar acesso**. Os caminhos com código ficam fora dos logs de acesso.
- `GET /api/recuperacoes/{codigo}` → `{nome, login, expira_em}`. Código inválido, vencido ou consumido → 404 genérico.
- `POST /api/recuperacoes/{codigo}/passkey/opcoes` → JSON WebAuthn de registro. `POST /api/recuperacoes/{codigo}/passkey {credencial, aparelho, web}` cria a passkey e entrega a sessão.
- `POST /api/recuperacoes/{codigo}/senha {login?, nova, aparelho, web}` cria a senha e entrega a sessão. Exige que a conta termine com login. A conta pode usar o login existente ou definir outro válido e livre.
- A conclusão substitui métodos antigos, invalida sessões e autorizações anteriores e consome o código na mesma transação. O servidor reconfirma os papéis atuais do emissor e do alvo. Erro não consome o código de recuperação.
- O dono que perder tudo continua com `porteiro recuperar-aparelho` na VPS.

**Convite:** o aceite de "Amigo fixo" aceita `login` opcional. Login inválido → 400. Login já usado → 409, com o convite ainda válido.

**WebAuthn:** RP ID igual ao host de `SERVIDOR_URL` e origem igual à origem dessa URL. `webauthn-rs` 0.6.2 é uma dependência MPL-2.0 usada sem modificação, conforme o item 1a de `AGENTS.md` e a atribuição no `NOTICE`. As opções são o JSON de `webauthn-rs` em formato WebAuthn, com campos binários em base64url. `credencial` é `PublicKeyCredential.toJSON()`. O estado fica no servidor e é vinculado ao cookie `__Host-stackcall_cerimonia` (`Path=/`, `Secure`, `SameSite=Strict`, `HttpOnly`, `Max-Age=120`). O desafio é de uso único. O cliente envia `credencial` e os campos do endpoint. A cerimônia não tem identificador no JSON. Trocar o domínio invalida as passkeys. Senha e recuperação continuam disponíveis.

## Telas (app)
- **Web sem sessão (`/app/`):** tela "Entrar" com botão **Entrar com passkey**, campos usuário + senha, e "Tenho um link de convite".
- **Desktop sem sessão:** "Entrar com usuário e senha" ou **"Entrar pelo navegador"**: mostra o código curto `ABCD-1234` e o endereço; a pessoa abre no navegador onde já está logada (ou entra lá com passkey) e digita o código em Configurações › Aparelhos › **Conectar um aparelho**. O app consulta até entrar.
- **Configurações › Segurança (novo):** usuário (definir/trocar), passkeys (listar, adicionar, remover), senha (definir/trocar/remover).
- **Configurações › Aparelhos:** ganha "Conectar um aparelho". A pessoa digita o código curto, confere o nome e a data de criação do pedido e confirma a conexão.
- **Membros (dono/admin):** "Gerar link de recuperação" no menu da pessoa, com copiar e aviso de uso único.
- **Faixa para contas antigas:** quem não tem login nem passkey vê "Proteja sua conta: crie seu usuário e uma passkey", com Depois.
- Depois do aceite de convite: na web, passo "Crie sua passkey" (Touch ID/Face ID/Windows Hello). No desktop, passo de senha. Os dois permitem pular. Em Segurança no desktop, **Criar passkey no navegador** abre o app web. A origem `tauri.localhost` fica fora do RP ID.

## Donos
- Servidor (`server/`, migração, testes): **Cadeado**, branch `feat/conta-servidor`.
- Telas (`app/src/`): **Vitral**, branch `feat/conta-telas`, depois do contrato do servidor fechado.
- Desktop (`app/src-tauri/`): só se o fluxo exigir algo nativo (não deve: WebAuthn fica na web; o desktop usa senha ou código curto). Ferrugem de reserva.

## Fora do escopo
E-mail/link mágico, login social, 2FA por SMS, troca de domínio.
