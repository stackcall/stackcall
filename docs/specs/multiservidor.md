# Contrato (rascunho): vários servidores no app + nova organização da tela

Decisões do Filippe (30/11/2026): Stackcall só auto-hospedado, sem serviço central. O app junta as instâncias em que a pessoa entrou, como Discord/Fluxer. Redesign "organizado como Discord/Fluxer", mantendo a identidade Pôster (Stackcall/Fivestack). Fluxer (AGPL) e Discord (fechado) só como referência de organização: nada de código, ícones ou textos.

## Hoje
- O app do PC já guarda vários servidores (`app/src/lib/servidores.ts`, chave `stackcall.servidores`) e troca por Configurações › Servidores. A web mostra um servidor só (o do próprio endereço).
- Cada instância tem conta própria (sessão, passkey presa ao domínio dela).

## Fase 1: cliente (sem mudar servidor)
1. **Barra de servidores** à esquerda (desktop; na web só o servidor atual): ícone por instância (avatar do servidor ou iniciais), indicador de "tem gente em call" e de não lidas, botão **+** (colar convite de outra instância) e atalho Como usar.
2. **Trocar de servidor** sem recarregar o app; cada servidor mantém a própria sessão (cofre por origem, que já existe).
3. **Convite de outra instância** no app: abre a prévia e, ao entrar, adiciona o ícone.
4. **Avisos entre servidores:** cutucada, Bora? e "fulano entrou em call" de qualquer servidor aparecem para o desktop, com o nome do servidor.
5. **Perfil base no app:** nome e avatar que o app oferece ao entrar num servidor novo (copiado; cada servidor guarda o seu).

## Fase 2: servidor (opcional, decide depois da fase 1)
6. **Vários servidores na mesma instância** (ex.: "Galera" e "CS" na mesma VPS), com convites e cargos por servidor. Muda o modelo de dados; contrato próprio.

## Nova organização da tela (junto da fase 1)
Quatro colunas claras no desktop largo, que recolhem no estreito/celular:
- barra de servidores · salas e canais · conversa/palco · quem está na sala.
Identidade Pôster mantida: papel com grade, tinta preta, janelas de 1 px com barra de título, vermelho só para ação e "no ar", Anton nos títulos, canto reto, sem sombra. O Vitral traz 3 direções com antes e depois antes de codar.

## Donos
- Fase 1 e redesign: Vitral (`app/src/`). Se precisar de algo nativo (avisos do sistema, cofre por origem), Ferrugem em `app/src-tauri/`.
- Fase 2: Cadeado (`server/`), só após aprovação.

## Fora do escopo
Serviço central, diretório público de servidores, conta global.
