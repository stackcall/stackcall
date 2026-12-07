# Multi-servidor · Plano da fase 2

Base lida na branch `feat/multiservidor-fase2`, commit `6e5ebbe`. Referência de produto em `E:/Repo/Pessoal/stackcall-wt/player/docs/specs/multiservidor.md`. A implementação começa após a entrada da fase 1 do Vitral e a aprovação deste plano.

A proposta é manter uma conta por instância e um vínculo por comunidade. Na mesma VPS, Galera e CS terão IDs, cargos, salas, convites e conversas próprios. A sessão, o login e a passkey continuam vinculados à origem da instância. Origens diferentes continuam com contas independentes. Por padrão, toda conta fixa ativa pode criar uma comunidade e vira dona dela. O dono da instância pode restringir a criação aos admins da instância. A infraestrutura continua sob as decisões D1 a D6.

## 1. Modelo, identidade e migração

**Hoje** — `server/migrations/001.sql:1–62` guarda cargo em `usuarios.papel`, tem um único dono no banco e guarda salas e convites sem comunidade. `010.sql:1–3` acrescenta a sala do convite e o vencimento do convidado. `014.sql:1–46` mantém login único, passkeys, recuperação e pareamento por conta. `server/src/db.rs:8–44,70–92` aplica a migração transacional e lê as configurações únicas. `server/src/main.rs:408–428` permite que `SERVIDOR_NOME` e `MEMBROS_CONVIDAM` configurem essa comunidade.

**Depois** — Adicionar a próxima migração após os extras e a fase 1. A revisão atual tem 14 migrações e o plano de exclusão de conta reserva `015.sql`. Preservar `usuarios.id`, sessão, dispositivos, passkey, preferência de cutucadas e perfil base por conta. Para uma pessoa fixa, a mesma conta pode entrar em várias comunidades. Uma conta temporária de convidado fica vinculada exclusivamente à comunidade do convite, com o `convidado_ate` existente e sem criação de comunidade, cargo de gestão, senha, login ou passkey. `usuarios.removido_em` continua representando bloqueio da conta na instância.

| Dados | Modelo proposto |
| --- | --- |
| Comunidades | `servidores(id, nome, membros_convidam, padrao, criado_em)`. ID opaco, com índice único parcial para a comunidade padrão. A criação também insere o vínculo do dono e a sala `Geral` em uma transação. |
| Vínculos | `membros_servidor(servidor_id, usuario_id, papel, entrou_em, removido_em, banido_em, silenciado_em, jogo, jogo_expira_em)`, chave `(servidor_id, usuario_id)`, índice de busca por conta e um dono ativo por comunidade. Uma restrição de banco impede vínculo adicional ou cargo de gestão para convidado. Jogo e sanções passam para o vínculo. |
| Administração da instância | `usuarios.papel_instancia` com `dono`, `admin` ou `conta`, separado de `membros_servidor.papel`. O dono legado ou a primeira conta do bootstrap assume `dono`. As demais começam como `conta`, preservando os cargos legados nos vínculos de Galera. Só o dono nomeia admins da instância. |
| Configuração de criação | No `config` da instância, `criacao_servidores` com `todos` ou `admins`, começando em `todos`. `max_servidores_por_pessoa` começa em 3, valor recomendado. Galera entra na contagem do seu dono. |
| Salas, convites e histórico | `salas`, `convites` e `mensagens` recebem `servidor_id`. Preservar IDs e a unicidade dos hashes dos convites na instância. Usar FK `(servidor_id, sala_id)` onde há sala referenciada. Na exclusão de sala, limpar a referência opcional em convites e Boras na mesma transação. Manter a relação existente de mensagens com a sala. |
| Moderação, presença e avisos | `moderacao_log`, `amizades`, `cutucadas` e `boras` recebem `servidor_id`. A auditoria mantém referências textuais a salas já apagadas. `bora_respostas` herda o escopo de `boras`. As desconexões pendentes ficam por `(servidor_id, usuario_id)` e as exclusões de mídia guardam o nome real do SFU. VAPID, inscrições push e blobs de perfil continuam na instância. |

**Migração** — Criar a comunidade padrão usando o nome e `membros_convidam` atuais. Assim, uma instalação chamada Galera começa com Galera. Popular os vínculos com os cargos, datas e estados atuais, inclusive tombstones de contas já removidas. Atribuir salas, convites, mensagens existentes, moderação, amizades, avisos e filas à comunidade padrão. Preservar consumo, validade, revogação, referências e identificadores. Aplicar a troca de tabelas em ordem de dependência, com FKs ligadas, `foreign_key_check` antes de concluir e atualização de `user_version` na transação. Em base vazia, o convite inicial continua criando a primeira conta como dona da comunidade padrão e operadora da instância. Configurações legadas por ambiente passam a atuar só sobre a comunidade padrão. A primeira migração deve sair junto dos ajustes nos leitores e escritores das tabelas alteradas.

**Arquivos previstos** — Criar `server/migrations/016.sql` se os extras ocuparem a `015.sql` e nenhum outro item entrar antes. Alterar `server/src/db.rs`, `main.rs`, `auth.rs`, `auth/conta.rs`, `auth/recuperacao.rs`, `invites.rs`, `rooms.rs`, `people.rs`, `profile.rs`, `moderation.rs`, `pokes.rs`, `boras.rs`, `sleep.rs` e `api_tests.rs`. Revalidar o inventário com o resultado dos extras, incluindo a exclusão da conta que possua comunidades.

**Contrato e prova** — Vitral preserva a sessão por origem ao trocar a comunidade selecionada. Testar o upgrade da versão após os extras com dono, admin, membro, convidado vigente e vencido, conta removida, perfil, sessões, passkey, convites em estados diferentes, salas, mensagens e filas. Verificar integridade, contagens, hashes, IDs e reabertura sem duplicação. Cobrir banco vazio, valores iniciais da política e falha transacional em cópia descartável.

## 2. API, cargos e fronteira de autorização

**Hoje** — `server/src/auth.rs:35–100,142–165` autentica a sessão e lê um cargo da conta. `server/src/main.rs:134–267` monta rotas e cotas sem comunidade. `server/src/people.rs:186–295` muda cargos globais e, ao remover uma pessoa, revoga sessões e convites da conta. `server/src/auth/recuperacao.rs:35–105,178–233` permite que um gestor recupere a conta e invalide todas as sessões dela.

**Depois** — `User` representa a conta. A composição das rotas em `main.rs` resolve a comunidade explícita e aplica o vínculo antes do handler. Reusar os controles de autenticação já usados pelos módulos. Leitura e mutação de objetos levam o `servidor_id` do contexto à consulta. Mutação revalida conta, vínculo, cargo e objetos no SQLite dentro da transação. Para ações no LiveKit, repetir a verificação antes da chamada externa. Falha de sessão recebe `401`. Sem vínculo, comunidade inexistente ou objeto de outra comunidade recebem o mesmo `404`. Vínculo ativo com cargo insuficiente recebe `403`. Cotas existentes de IP, conta e emissão de tokens se aplicam também às rotas novas.

| Rota proposta | Contrato |
| --- | --- |
| `GET /api/servidor` | Mantém os campos legados e anuncia `comunidades: true` e `servidor_padrao_id` só quando o suporte estiver pronto. |
| `GET /api/servidores` | Sessão da instância. Retorna somente vínculos ativos, `[{id, nome, papel, convidado_ate, padrao, em_call}]`. Agregar presença por comunidade a partir de uma leitura do SFU. |
| `POST /api/servidores {nome}` | Conta fixa ativa em `todos`. Em `admins`, só dono e admins expressamente nomeados da instância. Convidado recebe `403` nos dois modos. Cota cheia retorna `409 {erro, codigo: "limite_servidores_por_pessoa", limite}`. No sucesso, `201` com o item criado, `papel: "dono"` e `membros_convidam: false`. |
| `GET` e `PATCH /api/instancia/config` | Só o dono da instância. Retorna `{criacao_servidores, max_servidores_por_pessoa}`. `PATCH` aceita um ou ambos os campos, com `criacao_servidores` igual a `todos` ou `admins` e limite inteiro positivo. Política e cota valem nas criações seguintes. |
| `PUT /api/instancia/contas/{id}/cargo {cargo}` | Só o dono da instância. Nomeia ou revoga admin com `cargo: "admin"` ou `"conta"`, `204`. O alvo precisa ser conta fixa ativa. Cargo `dono` segue o fluxo próprio de transferência. |
| `GET` e `PATCH /api/servidores/{servidor_id}` | Leitura para membro com vínculo ativo. Alteração de `{nome?, membros_convidam?}` pelo dono daquela comunidade. Resposta `200` com o item e `membros_convidam`. |
| Sob `/api/servidores/{servidor_id}` | Reaproveitar formatos de `/salas` e sub-rotas de token, CS2 e moderação, `/pessoas` e cargo, `/convites` administrativos, `/amigos`, `/eu/jogo`, `/cutucar` e `/boras`. O papel nas respostas é o do vínculo. |
| `/api/eu` e sub-rotas de perfil e aparelhos, `/api/conta/*`, `/api/entrar/*`, `/api/aparelhos/*`, `/api/sair` | Continuam por origem. `/api/eu` acrescenta `papel_instancia` e `criacao_servidores: {permitido, usados, limite}`. `permitido` informa a política de criação, e a UI compara `usados` com `limite`. Durante a transição, `papel` no perfil legado representa só o vínculo padrão, ou `null` quando ausente. |

**Permissões** — O criador vira dono da comunidade, configura salas, cargos e convites. Dono e admin comunitários gerenciam salas, moderam e emitem convites conforme a hierarquia local. Membro fixo emite convite individual quando `membros_convidam` permite. Convidado entra, usa voz e chat conforme a regra atual e recebe `screen_token: null`. Revalidar conta fixa, política e cota na mesma transação que cria comunidade, dono e sala `Geral`. Contar as comunidades em que a pessoa é dona. Reduzir a cota ou trocar de modo preserva as comunidades existentes e pode impedir novas criações. Recuperação e revogação dos aparelhos de outra pessoa continuam nas rotas de instância existentes, reservadas ao dono da instância. Ao usar um link de recuperação, revalidar o emissor e o alvo fixo ativo. A concessão de admin da instância para criação não concede acesso a comunidades nem a recuperação de conta.

**Arquivos previstos** — Novo `server/src/communities.rs` para cadastro e configurações. Alterar `server/src/main.rs`, `auth.rs`, `auth/conta.rs`, `auth/recuperacao.rs`, `people.rs`, `db.rs` e `api_tests.rs`. As demais áreas adotam o contexto nas etapas abaixo. Os módulos de domínio usam a autorização comum já existente e a integração permanece no router e no estado da aplicação.

**Contrato e prova** — Vitral usa `papel` para ações comunitárias e `papel_instancia` para configurações globais. Mostrar a criação conforme `criacao_servidores`, e tratar `403` ou `409` mesmo se o cadastro da tela estiver desatualizado. Testar criação por conta fixa comum, criador dono, convidado recusado nos dois modos, dono comunitário recusado em `admins`, concessão e revogação pelo dono da instância e duas criações concorrentes para a última vaga. Cobrir troca de política durante uma criação, cota reduzida abaixo do uso atual e recuperação de terceiros sem atribuição.

## 3. Convites e compatibilidade com clientes da fase 1

**Hoje** — `server/src/invites.rs:21–47,100–186,201–340` guarda hash único, usa uma configuração global e cria uma nova conta no aceite. `GET /c/{codigo}` já usa o fragmento `/app/#convite=...`. `server/src/main.rs:140–171` classifica as cotas pelos caminhos atuais.

**Depois** — A prévia pública existente acrescenta `servidor_id` e `servidor_nome` ao corpo atual. A gestão de convites fica sob a comunidade. Validade, limite, tipo, sala e eventual banimento são verificados com o mesmo escopo na transação. O código permanece no fragmento e os caminhos existentes continuam nas regras de omissão de log do Caddy. Recomendo `POST /api/convites/{codigo}/participar` como aceite compatível com contas existentes. Passar `nome?`, `login?`, `aparelho?`, `web?` somente conforme o fluxo. Sessão fixa válida e convite fixo criam ou reutilizam o vínculo e retornam `200 {usuario, servidor_id, sala_id}`. Um aceite repetido por membro ativo de um link vigente retorna o vínculo sem consumir outro uso. Sem sessão, exigir o nome, criar conta e vínculo e retornar `201` com o formato de sessão de hoje e `servidor_id` no topo. Credencial apresentada e inválida retorna `401`. Convite de visita cria identidade temporária sem sessão prévia. Uma pessoa com sessão fixa precisa de convite fixo para entrar pela própria conta, e convidado nunca vira fixo pelo endpoint.

**Compatibilidade** — As rotas comunitárias antigas usam exclusivamente a comunidade padrão. O `/aceitar` antigo preserva o comportamento para Galera. Para convite de outra comunidade, responde `409` com instrução de atualizar e preserva o uso. O cliente novo consulta a capacidade antes de escolher o aceite. Instâncias da fase 1 continuam com um ícone por origem. O servidor não grava seleção da comunidade na sessão.

**Arquivos previstos** — `server/src/invites.rs`, `auth.rs`, `main.rs`, `rooms.rs` para a verificação de sala e `api_tests.rs`. Vitral integra pela API proposta no item 7.

**Contrato e prova** — Vitral usa a prévia para identificar o destino, permite entrar com conta existente antes do aceite e seleciona `servidor_id` sem duplicar a origem. Testar convite apontando a sala alheia, link expirado/revogado, dois aceites simultâneos no último uso, reaceite idempotente, tentativa de escalada por convidado, nova conta com login repetido e link de CS no cliente legado. Usos e vínculos ficam consistentes em todos os erros.

## 4. Moderação por comunidade

**Hoje** — `server/src/moderation.rs:16–55,59–155` oferece ações por sala, incluindo retirar da chamada e silenciar a sala. `server/src/people.rs:238–295` remove a conta da instância. `server/src/livekit.rs:311–337,385–409` silencia faixas e desconecta participantes. `server/migrations/003.sql:1–11` guarda a auditoria sem comunidade.

**Depois** — Dono modera admins, membros e convidados da própria comunidade. Admin modera membros e convidados. Revalidar o cargo do autor, o alvo e o escopo na transação. O dono da comunidade fica protegido de expulsão e banimento. Guardar a ação e seu resultado na auditoria da comunidade. Os comandos abaixo usam o prefixo `/api/servidores/{servidor_id}`.

| Ação e rota | Efeito |
| --- | --- |
| Expulsar, `DELETE /pessoas/{id}` | Marca o vínculo como removido, revoga os convites criados ali pela pessoa e encerra voz e tela em salas e CS2 daquela comunidade. A conta fixa pode voltar por convite válido. |
| Banir ou desbanir, `PUT /pessoas/{id}/banimento {banido}` | Aplica a expulsão e bloqueia reentrada da mesma conta, inclusive por convite válido e JWT antigo. Desbanir permite novo aceite por convite e preserva o estado removido até lá. `GET /banimentos` lista `[{usuario_id, nome, banido_em}]` para os gestores locais. |
| Silenciar ou liberar, `PUT /pessoas/{id}/silencio {silenciado}` | Persiste o bloqueio de publicar microfone nesta comunidade, inclusive após reconectar. A permissão de voz é atualizada para sessões atuais e aplicada na emissão e na guarda de tokens. Preservar escuta, chat e permissões de tela previstas pelo cargo. Liberar devolve a permissão e o cliente continua controlando o botão do microfone. |

Expulsão e banimento preservam as sessões e os outros vínculos da conta fixa. A remoção do convidado revoga os acessos da conta temporária. Reutilizar a fila persistente para desligamento e aplicação de sanções quando o SFU falhar. Recusar reconexão com permissão antiga enquanto houver sanção. As operações comunitárias respondem `204` quando aplicadas e `202` quando a medida no SFU ainda está pendente. Mantêm-se `404` para alvo fora do escopo e `403` para cargo insuficiente.

**Arquivos previstos** — `server/src/people.rs`, `moderation.rs`, `auth.rs`, `invites.rs`, `rooms.rs`, `livekit.rs`, `sleep.rs`, `db.rs`, `api_tests.rs` e a migração do item 1. Vitral ajusta `app/src/lib/servidor.ts` e os menus comunitários que resultarão da fase 1.

**Contrato e prova** — Vitral oferece as ações de acordo com o cargo local e distingue tirar da sala, expulsar e banir. Testar expulsão seguida de novo convite, banimento bloqueando o mesmo aceite, desbanimento permitindo o aceite, bloqueio do microfone na mesma comunidade e na reconexão, e continuidade de voz e sessão em outra comunidade. Testar tentativa por cargo inferior, alvo alheio, SFU fora do ar e aplicação posterior na fila.

## 5. LiveKit, salas, CS2, chat e banda

**Hoje** — `server/src/rooms.rs:26–150,184–221,273–369` valida o usuário e a sala global, monta sub-salas `:cs:ct` e `:cs:tr` e emite tokens pelo ID lógico. `server/src/livekit.rs:64–93,118–195,385–409` usa presença por sala e faz desconexão global por usuário. `server/src/sleep.rs:174–267` processa expiração e filas. `server/src/moderation.rs:35–55,94–154` valida e guarda movimentos. O chat ativo usa o tópico `chat` da própria conexão (`app/src/room/useLiveRoom.ts:398–411,844–852`). A tabela `mensagens` vem de `001.sql:51–58` e está sem rota de histórico no porteiro atual.

**Depois** — Nome do SFU `sc:<servidor_id>:<sala_id>` e, para times, acrescer `:cs:ct` ou `:cs:tr`. Preservar IDs lógicos da API e identidades de mídia `usuario_id` e `usuario_id:tela`. A guarda decodifica o nome da sala somente depois de verificar o JWT. Exige par comunidade/sala e vínculo atuais, tanto na emissão como na sinalização e na reconexão. Presença, atribuição de sala, moderação e destino de movimento usam os dois IDs. Desconectar o membro removido apenas das salas e sub-salas da comunidade afetada, com a fila persistente e tentativas atuais. A exclusão de sala fecha as três salas reais do SFU. Manter o chat em tempo real naquela sala e transportar as linhas SQLite existentes na migração. Um novo histórico persistente fica como decisão de produto.

**Teto de banda** — Hoje D1 define o teto agregado em `docs/PLANO.md:13` e `infra/docker-compose.selfhost.yml:7–27` expõe os transportes de mídia, sem um teto próprio por comunidade. Proponho começar com **50 Mbit/s de saída para a mídia do Stackcall** e reservar os outros **50 Mbit/s** do orçamento de 100 Mbit/s ao Fivestack. O teto vale para a instância inteira e inclui o repasse do SFU a todos os espectadores e o TURN. Aplicar controle de tráfego no host, com classe identificada pela rede do serviço, validada também após NAT e para todos os transportes habilitados. O operador ajusta a divisão respeitando o orçamento. Medir na saída pública e verificar o teto com mais de uma comunidade em chamada. A cota de criação de 3 comunidades por conta é adicional a esse limite de tráfego.

**Arquivos previstos** — `server/src/rooms.rs`, `livekit.rs`, `moderation.rs`, `people.rs`, `sleep.rs`, `db.rs`, `api_tests.rs` e `infra/README.md` para o procedimento de configurar e verificar o teto no host. A rota interna `/internal/livekit-join` e os caminhos `/rtc` do Caddy continuam sendo a fronteira da sinalização. Executar `infra/tests/livekit-proxy.test.mjs` na validação.

**Contrato e prova** — Vitral recebe a URL e os tokens no formato atual e identifica salas por `(origem, servidor_id, sala_id)`. Ferrugem valida o par URL/token no IPC e a conexão do núcleo. Testar duas salas `Geral`, tokens com escopo distinto e guardas de voz, tela e CS2. Testar reconexão depois de remoção, movimento entre comunidades recusado, presença isolada, delete com LiveKit fora e reprocessamento da fila. Na troca do namespace, usar uma janela de reconexão em Galera e enfileirar os nomes antigos ainda existentes, inclusive os nomes de exclusões já pendentes.

## 6. Perfil, amizade e avisos

**Hoje** — `server/src/people.rs:40–176` combina presença, favoritos, jogo e avisos numa lista global. `server/src/pokes.rs:80–193` seleciona e consome cutucadas por conta. `server/src/boras.rs:46–195,215–263` lista e notifica sem comunidade. `server/src/push.rs:30–33,261–327` usa inscrições por conta. `server/src/profile.rs:212–247` pode servir mídia pública e a versão protegida verifica a existência de um perfil visível sem comunidade.

**Depois** — Escopar amizades, atividade de jogo, consultas e consumo de avisos. Calcular destinatários de Bora e cutucada só entre vínculos ativos daquela comunidade. No push e no estado do cliente, carregar `servidor_id` ao lado da identidade da origem. Revalidar o destinatário antes de entregar ações pendentes. Manter a preferência de cutucadas por conta. Para habilitar múltiplas comunidades, a mídia de perfil exige sessão e só serve o próprio perfil ou o de alguém com quem o solicitante compartilha vínculo ativo. Preservar o armazenamento por hash e `private, no-store`.

**Arquivos previstos** — `server/src/people.rs`, `pokes.rs`, `boras.rs`, `push.rs`, `profile.rs`, `main.rs` e `api_tests.rs`. Documentar o novo requisito de mídia no `infra/README.md`. Conservar a chave de compatibilidade de mídia para instalações com uma comunidade até a habilitação da fase 2.

**Contrato e prova** — Vitral roteia clique, não lidas e nome do aviso por origem e comunidade. `app/web-public/sw.js:18–35` hoje abre o app ou o fragmento `#bora` e passa a incluir a comunidade do aviso. Testar que alguém de CS e Galera recebe um aviso de CS com o destino certo, que um membro apenas de Galera fica fora e que carregar Galera não consome cutucadas de CS. Cobrir avatar e banner por hash com sessão, sem sessão, com vínculo compartilhado e após remoção.

## 7. Cliente, ordem de entrega e validação como usuário

**Hoje** — `app/src/lib/servidores.ts:12–35,45–73` armazena e resolve a instância por origem. `app/src/App.tsx:48–51,115–122,399–431` carrega uma instância e entrega dados à sala. `app/src/lib/servidor.ts:448–458` busca tokens nos caminhos legados. `app/src-tauri/src/conta.rs:83–120,240–254,285–352` guarda sessão por origem, classifica `401` e só registra tokens das rotas de sala conhecidas. `core/src/publish.rs:939` conecta usando URL e token.

**Depois** — Após a fase 1, Vitral mantém uma entrada de credencial por origem e usa `(origem, servidor_id)` para ícones, dados, polling e avisos. Instância antiga fica com a apresentação atual. Na web, a origem atual lista seus próprios vínculos. Trocar de comunidade limpa a sala ativa, o chat visível e as respostas atrasadas da seleção anterior. Recomendo sair da chamada e parar a transmissão ao trocar, com indicação na interface. Ferrugem acrescenta apenas os novos caminhos ao reconhecimento de rotas autenticadas e de emissão de tokens no IPC, com testes do cofre e do par URL/token. `404` de vínculo não limpa a sessão da origem.

**Arquivos previstos por dono** — Cadeado ajusta o contrato e as rotas nos arquivos acima. Vitral parte de `app/src/lib/servidores.ts`, `app/src/lib/servidor.ts`, `app/src/App.tsx`, `app/src/screens/Entrada.tsx`, `app/src/room/useLiveRoom.ts`, `app/web-public/sw.js` e dos componentes de barra e avisos da fase 1. Validar o ponto exato desses novos componentes quando ela entrar. Ferrugem ajusta `app/src-tauri/src/conta.rs`, incluindo seus testes. O teste de conexão do núcleo usa o contrato atual de URL/token.

**Ordem** — Primeiro integrar a fase 1. Ensaiar a migração com o tráfego legado restrito à comunidade padrão. Liberar a criação de outras comunidades no servidor e no cliente após a matriz de isolamento passar. Ensaiar backup consistente do SQLite em homologação e fechar as chamadas antigas na virada. Guardar o snapshot pré-migração com os escritores parados. Depois de aceitar gravações em CS, a volta para o servidor antigo requer preservar os dados gravados após o snapshot. Um commit por item, com as mudanças de esquema e seus consumidores mantidas em conjunto.

**Prova em homologação**

1. Atualizar uma cópia de Galera e entrar com a sessão anterior pelo desktop da fase 1. Conferir salas, perfis e um convite antigo vigente. Abrir voz e compartilhar a tela.
2. Entrar no cliente novo. Com uma conta fixa comum, criar CS, conferir o cargo de dono, configurar uma sala e convidar um amigo. Conferir os dois ícones na mesma origem e os cargos de cada comunidade. Repetir como convidado e com a política `admins`. Abrir o convite de CS pelo cliente antigo e conferir a instrução de atualizar.
3. Usar pelo menos três contas, uma nas duas comunidades e uma exclusiva em cada. Alternar as salas, falar, transmitir e mandar chat e Bora. Conferir que o lado errado fica sem mensagens, mídia, presença e aviso. Abrir um destino de aviso e conferir a comunidade escolhida.
4. Expulsar e depois banir de CS uma conta que pertence às duas. Conferir voz, tela, CS2 e a diferença no aceite de convite, com Galera ainda acessível. Em outra conta, silenciar o microfone em CS e testar a reconexão e a voz em Galera. Testar um convidado até a expiração e uma passkey da conta fixa após as trocas.
5. Simular indisponibilidade do SFU durante remoção e exclusão de sala, restaurar o SFU e conferir que a fila atinge somente as salas previstas. Executar `cargo test -p porteiro`, Clippy, o teste do Caddy e os testes do Vitral e Ferrugem ligados aos fluxos.
6. Com chamadas e espectadores em Galera e CS, medir a saída do host até alcançar o teto de mídia. Repetir com TURN. Confirmar a reserva do Fivestack e observar a experiência de voz e transmissão no limite.

Nesta rodada conferi a especificação, as rotas, o esquema e os consumidores no código. Apliquei os 14 arquivos SQL atuais em SQLite em memória e `foreign_key_check` voltou sem violações. A migração proposta, os testes novos e a validação com clientes e LiveKit ficam para depois da aprovação.

## Decisões em aberto

| Decisão | Recomendação |
| --- | --- |
| Conta por instância ou por comunidade | Uma conta por origem com vários vínculos. Evita duplicar login, passkey e cofre. Cada comunidade decide acesso e cargo. |
| Valores iniciais das cotas | Proponho 3 comunidades por conta e 50 Mbit/s de saída de mídia para o Stackcall dentro dos 100 Mbit/s compartilhados. Ajustar depois da aferição em homologação. A política de criação começa em `todos`, por decisão do Filippe. |
| Quem pode recuperar contas | Somente o dono da instância. Assim a gestão de CS não pode recuperar uma credencial que também dá acesso a Galera. Isso reduz o acesso dos admins legados à recuperação e à revogação de aparelhos de terceiros. |
| Convites e readmissão | Convite fixo reaproveita conta fixa, visita continua temporária e isolada. Expulsão permite novo aceite por convite válido e banimento exige desbanimento explícito. |
| Perfil entre comunidades | Manter nome e mídia de perfil por origem e isolar jogo, amizade e avisos por comunidade. |
| Chamada ao trocar de comunidade | Encerrar chamada e transmissão na troca do cliente. A remoção pelo servidor continua dirigida à comunidade, inclusive com dois aparelhos conectados. |
| Histórico e propriedade | Isolar o chat em tempo real e preservar dados já gravados. Deixar novo histórico, transferência do último dono e exclusão integral de comunidade para decisão própria. |
| Virada dos nomes do SFU | Namespaces também em Galera, com janela curta e reconexão coordenada. Evita manter duas formas de autorizar a mesma sala. |

## Riscos de entrega

| Risco | Controle e evidência |
| --- | --- |
| ID de comunidade trocado ou cargo desatualizado | Escopo na consulta e revalidação na mutação. Matriz com uma conta em dois cargos e concorrência no teste. |
| Admin assumir conta de outra comunidade | Manter recuperação no escopo da instância e revalidar links pendentes. |
| Rollback, perda de dados e clientes antigos | Snapshot testado, migração atômica, rotas legadas presas à comunidade padrão e prova em cliente da fase 1. |
| Vazamento por cache, presença, mídia ou notificações | Usar as chaves de escopo em API, SFU e cliente. Medir polling e reutilizar a mesma leitura de presença, com limites por conta e atuação agregada no LiveKit. |
| Encerramento de chamadas na mudança de namespace | Avisar a janela, fechar as salas antigas com a fila já usada pelo servidor e confirmar reconexão em voz, tela e CS2. |
| Várias comunidades saturarem a VPS | Testar cota de criação transacional e verificar o teto agregado de saída com chamadas simultâneas e espectadores por TURN. |
