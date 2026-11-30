# Design do Stackcall

O Stackcall segue o padrão **Pôster** dos projetos pessoais do Filippe: papel claro com grade, tinta preta, janelas de borda fina com barra de título, manchete em Anton e um vermelho só para a ação principal. Fonte da verdade: skill `padrao-pessoal` (cópia do Fivestack). Os tokens ficam em `app/src/index.css`.

Tema claro por padrão; escuro como opção (Configurações › Aparência, chave `stackcall.tema`).

## O que o Stackcall acrescenta

- **Palco** (`palco`, `sobre-palco`, `sobre-palco-forte`, `borda-palco`): o vídeo e os controles sobre ele ficam sempre escuros, nos dois temas. Nada de cor fixa em hex no palco: use os tokens.
- **No ar**: a barra da janela fica em `destaque` (`barra-ar`) e um ponto vermelho marca quem transmite. É o único vermelho fora de botão.
- **Faixa** (`components/Faixa.tsx`): aviso ou erro em linha, com a ação que resolve ("Tentar de novo").
- **Selo**: rótulo mono com borda (convidado, este aparelho, dono, você). Sem cor de fundo.
- **Pincel**: no máximo uma palavra por tela ("ao vivo!", "voz primeiro").

## Organização da tela (desde a fase 1 do multi-servidor)

Inspirada na organização de salas de voz do Discord e do Fluxer, só como referência: nada de código, ícone ou texto deles.

- **Desktop** (768 px ou mais): barra de servidores (64 px) · coluna de salas (256 px; 232 px abaixo de 1280) · palco no meio · conversa à direita (320 px).
  - Abaixo de 1280 px, a conversa abre pelo botão "Conversa" no cabeçalho da sala, com o selo de novas.
- **Barra de servidores** (`components/BarraServidores.tsx`): quadrado de 44 px com as iniciais em Anton sobre a cor do endereço (`corDe`). O servidor aberto tem contorno e uma barra de tinta de 4 px à esquerda; nunca vermelho. Quadradinho lima no canto: tem gente em call. Número em tinta sobre lima: cutucadas e Bora? não vistos. Depois: `+` (outro servidor) e `?` (Como usar). Na web, só o servidor do endereço, sem `+`.
- **Coluna de salas** (`components/ColunaSalas.tsx`): nome do servidor com busca, clipes e configurações; Bora?; cada sala com quem está nela; a Galera fora de call (recolhível); o "Você" (microfone, som, Transmitir) e o perfil no pé, sempre no mesmo lugar.
- **Celular** (menos de 768 px): o topo de antes, com as salas em abas. Tocar no nome do servidor abre a lista de servidores.

## Regras que valem aqui

- Celular: alvos de 44 px e nada de rolagem para o lado em 390 px. Safari usa `dvh`, não `vh`.
- Texto de no mínimo 12 px. A exceção é a janela "quem fala", que fica sobre o jogo e tem tamanho próprio.
- Estados: vazio com o motivo e a próxima ação; carregando com skeleton; erro com saída.
- Movimento curto e desligado por `prefers-reduced-motion` (já em `index.css`).

## Não faça

Tudo da lista "Não faça" da `padrao-pessoal`. Em especial: roxo, gradiente, sombra e canto arredondado.
