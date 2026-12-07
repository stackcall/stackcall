# Plano Vitral: multi-servidor fase 1 + nova organização da tela (branch feat/multiservidor-fase1)

Contrato: `docs/specs/multiservidor.md`. Base: origin/main (v0.10.0, 6e5ebbe).
Direção travada: padrão Pôster (papel com grade, tinta, janela 1 px com barra, Anton nos títulos, vermelho só para ação e "no ar", canto reto, sem sombra).
Referência de organização: a captura do Fluxer que o Filippe mandou (barra de servidores, coluna de canais, conversa, membros). Fluxer (AGPL) e Discord: só a organização, nenhum código, ícone ou texto.
Fichas e regras: anti-slop (sem enfeite, sem ícone genérico, sem gradiente), `impeccable` em modo Operate (a pessoa faz uma tarefa: achar a sala, assistir, falar), `padrao-pessoal`, vídeo do Lucas Montano (3 direções, antes e depois).

## Hoje (antes)

Desktop, sala aberta (`screens/sala/Sala.tsx:273-335`, `components/Topo.tsx`):
```
+------------------------------------------------------------------------------+
| [STACKCALL | Galera 9 membros] [CS][Lobby][Cinema][Ranked]   [Bora?][≡][B]  |  Topo: servidor + salas em abas
+------------------------------------------------------------------------------+
| CS  4 na sala · no ar                         [Convidar] [⋯]                 |  linha de 36 px
+---------------------------------------------------+--------------------------+
|                                                   | [Na sala][Conversa][Galera]
|                 PALCO (tela de quem está no ar)   |  aba ativa (330 px)      |
|                                                   |                          |
+----------------------+----------------------------+--------------------------+
| VOCÊ (372 px)        |  Rafa  |  Duda  |  Léo  |  ... (faixa de pessoas)    |  rodapé de 164 px
+----------------------+-----------------------------------------------------+
```
- Só um servidor por vez. Trocar é em Configurações › Servidores (`App.tsx:231`, `trocarServidor`), escondido.
- A conversa e a lista da Galera disputam a mesma coluna de 330 px (abas). Quem está em qual sala só aparece no Saguão ou abrindo a aba.
- Saguão (`screens/Saguao.tsx:73`): o mesmo Topo, a grade de salas e a lista da Galera. Captura do antes: `scratchpad/onb/a-saguao-1440-v2.png`.
- Configurações: tela cheia com a navegação à esquerda (`screens/Settings.tsx`). Captura do antes: `scratchpad/onb/a-comousar-1440.png`.
- Celular (`SalaCompacta`): uma coluna, com abas Na sala, Conversa e Galera. Captura do antes: `scratchpad/conta/depois-faixa-390.png`.
- A captura da Sala no desktop sai na sessão do dev server, antes de mudar o código.

## Página para comparar e escolher (antes de qualquer código)

Arquivo: `E:\Repo\Pessoal\stackcall-wt\player\maquetes\multiservidor.html` (abre direto no navegador, sem servidor; pasta fora do git).
- As 3 direções lado a lado, cada uma em desktop largo (1440 px), estreito (1024 px) e celular (390 px), na mesma escala.
- Usa os tokens do `app/src/index.css` e as fontes reais do app (Anton, Hanken Grotesk e JetBrains Mono, copiadas para `maquetes/fontes/`).
- Botões: "Tamanho real" (1:1, para ler os textos) e "Trocar tema claro / escuro".
- Conferida no portal: as fontes carregam, e os 9 quadros aparecem.

Processo desta rodada (técnica do vídeo do Lucas Montano):
1. O Filippe escolhe a direção nessa página.
2. Para cada item visual (R1, R2, R3), atualizo a página com o antes (a captura real do app) e o depois (a maquete do item), para aprovar antes de codar.
3. Só então eu codo o item, e valido no portal como usuário.

## (a) 3 direções de layout

Legenda: `▣` servidor atual (barra de tinta à esquerda do ícone); `●` tem gente em call; `2` não lidas (cutucada e Bora?); `■` no ar (vermelho).

### A. Quatro colunas, fiel à referência (servidores · salas · palco e conversa · membros)
Largo (≥ 1280 px):
```
+----+------------------+-----------------------------------------+----------------+
|▣ GA| GALERA        ⚙  | CS  4 na sala · ■ no ar   [Convidar][⋯] | NA SALA · 4    |
|  CS| BORA? ─────────  +-----------------------------------------+ Rafa ■         |
|● FV| SALAS            |                                         | Duda           |
|    | ■ CS          4  |        PALCO                            | Léo            |
|    |   Lobby       2  |                                         | Nanda          |
|  + |   Cinema      1  +-----------------------------------------+ GALERA · ON    |
|    |   Ranked         | CONVERSA                                | Bia  (Lobby)   |
|  ? |                  |  Rafa: bora mais uma                    | Gus  (Lobby)   |
|    +------------------+  Duda: vai                              | OFFLINE        |
|    | VOCÊ  🎙 🔇 [Tr] |  [ escrever...                ]          | Caio           |
+----+------------------+-----------------------------------------+----------------+
 64     240                       flexível                            240
```
Estreito (768-1279 px): a coluna de membros vira um botão "Membros" no cabeçalho da sala, que abre um painel por cima.
```
+----+------------------+-----------------------------------------+
|▣ GA| GALERA        ⚙  | CS · ■ no ar      [Membros][Convidar][⋯]|
|  CS| SALAS            |        PALCO                            |
|● FV| ■ CS  4 ...      +-----------------------------------------+
|  + +------------------+ CONVERSA                                |
|  ? | VOCÊ             |                                         |
+----+------------------+-----------------------------------------+
```
Celular (390 px): uma tela por vez, com abas embaixo. A troca de servidor fica num botão no cabeçalho.
```
+----------------------------+
| [GA ▾] CS · ■ no ar    [⋯] |
|                            |
|          PALCO             |
|                            |
+----------------------------+
| conversa / membros (aba)   |
+----------------------------+
| Salas | Sala | Conversa | Galera |
+----------------------------+
```
- A favor: é o que a captura mostra. Cada coisa tem lugar fixo.
- Contra: o palco perde 240 px à direita para a lista de membros, e a conversa espreme o palco na vertical. Num app de assistir tela, o palco é o que mais precisa de espaço. A lista "Na sala" repete quem já aparece no palco e nas salas.

### B. Só a barra de servidores, sem mexer no resto
```
+----+-------------------------------------------------------------------------+
|▣ GA| [Galera] [CS][Lobby][Cinema][Ranked]                    [Bora?][≡][B]   |
|  CS+-------------------------------------------------------------------------+
|● FV| (sala como hoje: palco + abas de 330 px + rodapé)                        |
|  + |                                                                         |
+----+-------------------------------------------------------------------------+
```
- A favor: menor diff, sai rápido.
- Contra: não entrega a organização que o Filippe pediu. As salas continuam em abas no topo, e conversa e Galera continuam disputando a coluna.

### C. Organização de canal de voz: servidores · salas com quem está em cada uma · palco · conversa  *(recomendo)*
Largo (≥ 1280 px):
```
+----+--------------------+-----------------------------------------+-------------------+
|▣ GA| GALERA          ⚙  | CS  4 na sala · ■ no ar   [Convidar][⋯] | CONVERSA          |
|  CS| [ Bora? ]          +-----------------------------------------+ Rafa  21:40       |
|● FV| SALAS              |                                         | bora mais uma     |
|    | ■ CS            4  |                                         | Duda  21:41       |
|  2 |   Rafa ■ Duda      |        PALCO                            | vai               |
|    |   Léo  Nanda       |        (tela de Rafa)                   |                   |
|  + |   Lobby         2  |                                         |                   |
|    |   Bia  Gus         |                                         |                   |
|  ? |   Cinema  Ranked   +-----------------------------------------+                   |
|    | GALERA · 2 fora    | Rafa | Duda | Léo | Nanda  (volume)      | [ escrever... ]   |
|    +--------------------+                                         |                   |
|    | VOCÊ 🎙 🔇 [Transm]|                                         |                   |
+----+--------------------+-----------------------------------------+-------------------+
 64        256                         flexível                            320
```
- Cada sala mostra quem está nela, logo abaixo (como as salas de voz que o Filippe conhece). Isso tira a necessidade da coluna de membros: quem está fora de call fica num bloco "Galera" no fim da coluna de salas, que recolhe.
- A conversa ganha coluna própria e fixa, sem aba. O palco fica com toda a largura do meio.
- "Você" (microfone, som, Transmitir) desce para o pé da coluna de salas, sempre no mesmo lugar, em qualquer sala e no Saguão.
- O Saguão vira a "casa" do servidor: a mesma coluna de salas, com o meio mostrando "Escolha uma sala", Primeiros passos, Bora? e o cartão do app.

Estreito (768-1279 px): a conversa vira painel recolhível à direita (botão "Conversa · 3 novas" no cabeçalho).
```
+----+--------------------+-----------------------------------------+
|▣ GA| GALERA          ⚙  | CS · ■ no ar   [Conversa 3][Convidar][⋯]|
|  CS| SALAS              |                                         |
|● FV| ■ CS  4            |        PALCO                            |
|  + |   Rafa ■ Duda ...  |                                         |
|  ? | VOCÊ 🎙 🔇 [Tr]    | Rafa | Duda | Léo                       |
+----+--------------------+-----------------------------------------+
```
Celular (390 px): mesma ideia da tela compacta de hoje, com a troca de servidor no topo.
```
+----------------------------+
| [GA ▾] CS · ■ no ar    [⋯] |
|          PALCO             |
+----------------------------+
| Na sala | Conversa | Salas |   (abas que já existem, + "Salas")
+----------------------------+
| VOCÊ  🎙 🔇                |
+----------------------------+
```
- A favor: é a organização que o Filippe conhece do Discord e do Fluxer, ajustada ao que o Stackcall faz de melhor (assistir tela). Menos repetição. A conversa, que hoje fica escondida atrás de uma aba, passa a ficar sempre à vista.
- Contra: muda mais código que B (a casca da sala e do Saguão).

**Recomendação: C.** Se o Filippe quiser a coluna de membros literal da captura, a coluna de conversa de C pode ganhar uma aba "Membros", sem refazer o resto.

Detalhes Pôster da barra de servidores (vale para A e C):
- Ícone quadrado de 44 px (canto reto) com as iniciais em Anton, sobre a cor do servidor (derivada do endereço, como `corDe` já faz com as pessoas). Um avatar do servidor só se o porteiro passar a mandar um, na fase 2.
- Servidor atual: borda de tinta de 2 px e uma barra de tinta de 4 px à esquerda (não vermelha: vermelho é ação e "no ar").
- `●` lima no canto: tem gente em call. Número em tinta sobre lima: cutucadas e Bora? não vistos.
- `+` (colar convite de outro servidor) e `?` (Como usar) no fim da barra, com o mesmo tamanho.
- Na web, a barra mostra só o servidor do endereço, mais `?`. O `+` some, porque a web é presa ao próprio servidor.

## (b) Antes e depois das telas principais

| Tela | Antes | Depois (C) |
|---|---|---|
| Saguão | Topo com abas de salas; grade de cartões de sala; lista da Galera embaixo (`Saguao.tsx:73-160`) | Barra de servidores + coluna de salas com quem está em cada uma; o meio mostra "Escolha uma sala", Primeiros passos, Bora? e o cartão do app; a grade de cartões continua no meio, mais estreita |
| Sala | Topo com abas; palco + coluna de 330 px com abas Na sala / Conversa / Galera; rodapé com Você e a faixa de pessoas (`Sala.tsx:273-335`) | Barra + coluna de salas (Você no pé) + palco com a faixa de pessoas embaixo + conversa fixa à direita |
| Configurações | Tela cheia com navegação à esquerda | Igual, mais um grupo "Servidores" que lista os servidores com "Sair deste servidor"; abre pelo `⚙` da coluna de salas (as configurações do servidor) e pelo avatar (as suas) |
| Celular | Uma coluna com abas Na sala / Conversa / Galera | Igual, com a troca de servidor no topo e "Salas" nas abas |

As capturas de antes e depois (390 e 1440 px, claro e escuro) saem na sessão do dev server. A maquete de C em HTML fica para quando o item R1 existir: a captura real substitui a maquete.

## (c) Plano da fase 1 (um commit por item)

### 0. Sessão por servidor (pré-requisito, sem mudança visual)
- Hoje: `App.tsx:160-177` trata qualquer 401 (`aoPerderSessao`) e o evento nativo `sessao-encerrada` como o fim da sessão do servidor aberto, sem olhar a origem.
- Depois: só trata se a origem for a do servidor aberto. Um 401 de outro servidor marca aquele ícone como "entre de novo".
- Arquivos: `App.tsx`.
- Teste: `app.test.tsx`: 401 de outro servidor não tira a pessoa da sala.

### R1. Casca nova: barra de servidores + coluna de salas (item 1 do contrato)
- Hoje: `components/Topo.tsx` (servidor e salas em abas), usado no Saguão e na Sala.
- Depois:
  - `components/BarraServidores.tsx` (novo): lista `lerServidores()` com o atual marcado, `+`, `?`.
  - `components/ColunaSalas.tsx` (novo): nome do servidor e `⚙`, Bora?, salas com quem está em cada uma (de `pessoas[].sala`, que já existe), bloco Galera recolhível, Você no pé.
  - O Topo sai do desktop largo e estreito, e continua no celular.
- Arquivos: `components/BarraServidores.tsx`, `components/ColunaSalas.tsx`, `lib/servidores.ts` (iniciais e cor por endereço), `screens/Saguao.tsx`, `screens/Room.tsx` (a casca), `App.tsx`.
- Teste: `components/barra.test.tsx` (servidor atual marcado; web mostra um só e sem `+`); `lib/servidores.test.ts` (iniciais: "Galera" → "GA", "Fivestack CS" → "FC").

### R2. Sala reorganizada: palco no meio, conversa fixa à direita
- Hoje: `Sala.tsx:303-335` (palco + abas de 330 px + rodapé).
- Depois: o meio fica com o palco e a faixa de pessoas; a direita fica com a conversa (o `Conversa` que já existe, sem aba). No estreito, a conversa vira painel com o selo de novas (o `useNovas` que já existe).
- Arquivos: `screens/sala/Sala.tsx`.
- Teste: os de `Conversa`, `abas` e `Palco` atualizados; um novo: no estreito, "Conversa 3" abre o painel.

### 2. Trocar de servidor sem recarregar
- Hoje: `trocarServidor` (`App.tsx:231`) já troca sem recarregar a página, mas só por Configurações.
- Depois: clicar no ícone troca. Enquanto carrega, a tela mostra o skeleton que já existe, sem piscar a entrada. Cada servidor usa a própria sessão (o cofre por origem que já existe).
- **Decisão do líder:** na voz num servidor, clicar em outro:
  - (i) pergunta "Você está na voz em Galera. Trocar sai da voz." *(recomendo para a fase 1: menor e sem surpresa)*;
  - (ii) mantém a voz e mostra "Em call em Galera · Voltar" (como o Discord). Precisa separar "servidor da voz" de "servidor na tela" no App: é bem maior.
- Arquivos: `App.tsx`, `components/BarraServidores.tsx`.
- Teste: trocar no modo falso carrega as salas do outro servidor; na voz, a pergunta aparece.

### 3. Convite de outra instância pelo `+`
- Hoje: Configurações › Servidores › colar convite leva para a entrada com "Voltar" (`App.tsx:426`).
- Depois: o `+` abre o campo do convite por cima da tela atual. Ao entrar, o servidor ganha o seu ícone e fica aberto. Na voz, vale a mesma decisão do item 2.
- Arquivos: `components/BarraServidores.tsx`, `App.tsx`, reaproveitando `ColarLink`/`ComLink` de `screens/Entrada.tsx`.
- Teste: colar um link de outro servidor no modo falso adiciona o ícone.

### 4. Avisos entre servidores (só no app do Windows)
- Hoje: cutucadas e Bora? só do servidor aberto (`components/Camada05.tsx:44`, `lib/bora.ts:35`).
- Depois: `lib/vigia.ts` (novo) consulta cada outro servidor salvo a cada 30 s (`pessoas()` e `boras()`, as rotas que já existem). Com o resultado:
  - Cutucada: mostra a faixa e o aviso do Windows, que já existem, com "em Galera" e o botão "Ir", que troca de servidor.
  - Bora?: o aviso do Windows, que já existe, com o nome do servidor.
  - "Fulano entrou em call": compara a sala de cada pessoa com a consulta anterior. Gera um aviso só para quem é amigo (a marca de amigo que já existe), para não virar barulho. Uma preferência nova em Sons e avisos liga ou desliga.
  - A barra mostra `●` (alguém em call) e o número (cutucadas e Bora? não vistos).
- Limite que preciso deixar claro: a conversa vive no LiveKit e não fica guardada no servidor, então não dá para contar mensagens não lidas de outro servidor sem conectar na sala. O número conta só cutucadas e Bora?.
- A consulta para quando a janela fica escondida há muito tempo? Não: aviso é justamente para quando a janela não está à vista. Ela segue a cada 30 s, com no máximo 2 pedidos por servidor.
- Arquivos: `lib/vigia.ts` (novo), `lib/cutucar.ts` (campo do servidor na `Cutucada`), `components/FaixaCutucada.tsx`, `lib/bora.ts`, `lib/preferencias.ts`, `App.tsx`.
- Teste: `lib/vigia.test.ts` (relógio falso: cutucada de outro servidor gera aviso com o nome; entrada em call só de amigo; 401 marca o servidor e não derruba o atual).

### 5. Perfil base do app
- Hoje: o nome digitado fica em `store.get('nome')` e preenche o próximo convite; a foto, não.
- Depois: o app guarda o nome e a foto da última vez que a pessoa salvou o perfil (a foto em WebP, até 1 MB, que é o limite do porteiro). Ao entrar num servidor novo, a prévia do convite mostra "Usar meu nome e foto" (marcado). Depois do aceite, o app manda a foto com `imagem('avatar', …)`, que já existe. Cada servidor guarda a sua cópia; trocar depois não afeta os outros.
- Arquivos: `lib/perfilBase.ts` (novo; IndexedDB para a foto, porque o localStorage tem pouco espaço), `screens/Perfil.tsx` (guarda a base ao salvar), `screens/Entrada.tsx` (a caixa na prévia).
- Teste: `lib/perfilBase.test.ts` (salva e lê); `entrada`: com a caixa marcada, o avatar sobe depois do aceite.

### R3. Celular e estreito
- Ajustes de R1 e R2 em 390 e 768-1279 px: a troca de servidor no topo do celular; a aba "Salas".
- Arquivos: `screens/sala/Sala.tsx` (`SalaCompacta`), `components/Topo.tsx`.
- Teste: os de abas atualizados.

### 6. Documentação
- `DESIGN.md`: a nova organização (barra, coluna de salas, palco, conversa) e as regras do ícone de servidor.
- `README.md`: "Vários servidores no app do Windows" (como adicionar, trocar e sair).

Ordem: 0, R1, 2, 3, R2, 4, 5, R3, 6.

## (d) O que precisa de outros donos

- **Ferrugem (nativo): nada obrigatório.** Os avisos usam a `Notification` da WebView, que já funciona no Windows (`lib/cutucar.ts:38`, `lib/bora.ts:31`). A sessão e a mídia por origem já existem (`app/src-tauri/src/conta.rs`). O comando `api` já chama qualquer origem com a sessão dela.
  - Opcional: clicar no aviso do Windows trazer a janela para a frente. Na WebView isso não é garantido; se o Filippe quiser, é um comando pequeno do Ferrugem.
- **Cadeado (servidor): nada na fase 1.** Opcional, para depois: `GET /api/servidor` mandar um `icone` (imagem do servidor), para a barra não ficar só com iniciais. Sem isso, as iniciais e a cor resolvem.

## Fora deste plano
Fase 2 (vários servidores na mesma instância), conta global, diretório de servidores, chat não lido entre servidores (ver item 4).

## Linha de chegada (validar como usuário)
1. No app (modo falso com 2 servidores salvos): ver os dois ícones; clicar no segundo; ver as salas dele sem a tela de entrada piscar.
2. Pelo `+`: colar um convite de um terceiro servidor; entrar com "Usar meu nome e foto"; ver o ícone novo e a foto lá.
3. Com a janela em outro servidor: uma cutucada no primeiro mostra a faixa "Rafa te cutucou · em Galera"; "Ir" troca de servidor.
4. Na voz, clicar em outro servidor: a pergunta aparece (ou a faixa "Em call em…", se o líder escolher a opção ii).
5. Larguras: 1440, 1024 e 390 px, claro e escuro, sem rolagem de lado e com alvos de 44 px no celular.
Limite: o modo falso tem um servidor só em memória; para o teste de 2 servidores, o `falso.ts` passa a responder por endereço (um conjunto de dados por servidor).

## Antes e depois para aprovar (direção C escolhida)
Arquivo: `E:\Repo\Pessoal\stackcall-wt\player\maquetes\fase1.html` (abre direto no navegador).
- Antes: capturas reais do app de hoje (`maquetes/antes/`, modo falso, 30/11/2026).
- Depois: maquetes de R1 (Saguão), R2 (Sala), R3 (celular), item 4 (cutucada de outro servidor), item 5 (perfil base na prévia) e item 7 (link do app, versões e notas em Sobre e no Convidar).
- Itens 0, 2, 3 e 6 não mudam a aparência além do que R1 já mostra (o `+` abre o campo do convite que já existe).
- Decisão aplicada: na call, trocar de servidor pergunta e sai da call.

### Item 7 (novo): link do app, versões e notas
- Hoje: Sobre e atualizações mostra a versão e o histórico com "Ver notas" (notas dentro do app). Nenhum link para o GitHub, nenhum jeito de mandar o app para um amigo. O painel Convidar só tem o convite.
- Depois:
  - Sobre ganha a janela "Baixar e versões": "Copiar link para baixar o app" (https://github.com/stackcall/releases/releases/latest), "Abrir no GitHub" e "Todas as versões e notas" (https://github.com/stackcall/releases/releases).
  - Cada linha do histórico ganha "Notas no GitHub" (https://github.com/stackcall/releases/releases/tag/vX.Y.Z; a tag segue o `release.yml`).
  - Convidar ganha "Vai usar no Windows? Mande também o link do app" com "Copiar link para baixar o app".
  - Como usar › Baixar o app ganha o mesmo botão de copiar.
- Arquivos: `lib/ajuda.ts` (os links), `components/CopiarLinkApp.tsx` (novo, botão com retorno "Link copiado"), `screens/Settings.tsx` (`SecaoSobre`), `components/Convidar.tsx`, `screens/config/Ajuda.tsx`.
- Teste: os links certos (latest, lista, tag da versão); o botão copia o link e mostra "Link copiado".
- Ordem: entra depois do item 5 (0, R1, 2, 3, R2, 4, 5, 7, R3, 6).
