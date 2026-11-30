# Stackcall

App de voz e transmissão de tela para um grupo de amigos. Cliente desktop em Tauri 2, mídia pelo LiveKit num servidor próprio.

- Salas de voz, transmissão de tela de 720p30 a 4K60 conforme a placa de vídeo, som do jogo junto e chat.
- Quem transmite codifica na própria GPU (NVENC, AMF ou Quick Sync); o servidor só repassa.
- Entrada só por convite.

O plano e as fases do projeto estão em [docs/PLANO.md](docs/PLANO.md). As referências ficam em [docs/pesquisa/](docs/pesquisa/).

## Como entrar

A primeira entrada é por convite: alguém do grupo manda o link. Depois, a conta entra de novo de três jeitos:

- **Passkey** (no navegador e no celular): a digital, o rosto ou o PIN do aparelho. Crie no passo depois do convite ou em Configurações › Segurança.
- **Usuário e senha** (opcional): também em Configurações › Segurança.
- **Entrar pelo navegador** (app do Windows): o app mostra um código curto, como `ABCD-1234`. No navegador onde você já entrou, abra Configurações › Aparelhos › Conectar um aparelho e digite o código.

Perdeu todas as formas de entrar? Peça ao dono do servidor (ou a um admin) um link de recuperação em Membros. Ele vale 24 h e uma vez só, e troca as formas antigas de entrar.

Escolha o caminho do seu aparelho:

| Aparelho | Fala e assiste | Transmite a tela | Som do jogo na transmissão |
|---|---|---|---|
| App do Windows | sim | sim, com a placa de vídeo | sim |
| Navegador do computador (Mac, Linux ou Windows) | sim | sim | não |
| Celular (navegador) | sim | não | — |

### Windows: app

1. Na [página de versões](https://github.com/stackcall/releases/releases/latest), baixe o arquivo que termina em `_x64-setup.exe`.
2. O instalador ainda não é assinado. Se o Windows mostrar o aviso do SmartScreen, clique em **Mais informações** e depois em **Executar assim mesmo**.
3. O PC com o **Smart App Control** ligado bloqueia o instalador. Nesse caso, use o navegador.
4. Abra o link do convite neste PC: o app entra sozinho. Ou abra o Stackcall, escolha **Tenho um link de convite** e cole o link. Quem já tem conta usa **Entrar pelo navegador** ou **Entrar com usuário e senha**.

Para transmitir, a placa de vídeo precisa codificar por hardware (NVIDIA NVENC, AMD AMF ou Intel Quick Sync). Na primeira vez, o app testa a placa por 15 segundos e mostra as qualidades que o seu PC segura.

### Mac, Linux ou qualquer computador: navegador

1. Abra o link do convite no navegador. Não precisa instalar nada.
2. Na sala, **Transmitir** compartilha a tela ou uma janela, sem o som do jogo.

### Celular: navegador

1. Abra o link do convite no navegador. No iPhone, use o Safari; no Android, o Chrome.
2. Para receber os avisos do Bora? e das cutucadas no iPhone, toque em **Compartilhar** › **Adicionar à Tela de Início** e abra pelo ícone.
3. O celular fala e assiste, mas não transmite.

### Vários servidores no mesmo app

Cada servidor é uma instância própria (um grupo, uma VPS). O app do Windows junta todos os servidores em que você entrou numa barra à esquerda:

- **Entrar em outro**: o botão **+** da barra; cole o convite do outro servidor. Ao entrar, o app oferece o mesmo nome e foto que você usa nos outros.
- **Trocar**: clique no quadrado do servidor. Se você estiver numa call, o app pergunta antes, porque trocar sai da voz.
- **Avisos**: cutucadas, Bora? e amigo que entra em call nos outros servidores avisam mesmo com outro aberto. A conversa dos outros servidores não conta como não lida.
- **Celular e navegador**: um servidor por endereço.

Dentro do Stackcall, **Configurações › Como usar** explica cada função para o aparelho em uso. A busca de Configurações e a paleta (Ctrl+K, ou ⌘K no Mac) também acham as funções pelo nome.

## Estrutura

| Pasta | Conteúdo |
|---|---|
| `app/` | Cliente Tauri 2: interface React + Vite + TypeScript + Tailwind, voz e assistir pelo `livekit-client` |
| `core/` | Núcleo Rust "Go Live": captura WGC, codificação na GPU pelo FFmpeg, som do jogo por process loopback, publicação pré-codificada no LiveKit |
| `sonda/` | Processo separado que testa os codificadores da placa e devolve JSON |
| `server/` | Porteiro em Rust com Axum. A prova atual valida convites e emite tokens do LiveKit |
| `infra/` | Configuração do `livekit-server`, do Caddy e do Docker Compose da VPS |
| `spikes/` | Provas técnicas isoladas |
| `scripts/` | Versionamento, geração de changelog e medição de latência |
| `releases-repo/` | README sincronizado com a página pública de downloads |

## Rodar localmente

### App

Quando `app/` estiver na sua branch, use Windows com Node.js 24, Rust estável, Visual Studio Build Tools com C++ e WebView2.

```powershell
cd app
npm ci
npm run tauri dev
```

Com o app aberto, rode `.\scripts\medir-leveza.ps1 -Situacao parado` a partir da raiz para medir CPU e memória por 60 segundos. O CSV e o resumo ficam em `docs/medidas/`.

### Porteiro

Na raiz, configure o par de chaves do seu LiveKit, a URL pública e o convite de desenvolvimento no ambiente da sessão. Para um LiveKit rodando na mesma máquina, use `ws://localhost:7880` como URL.

```powershell
$env:LIVEKIT_API_KEY = '<chave do LiveKit local>'
$env:LIVEKIT_API_SECRET = '<segredo do LiveKit local>'
$env:LIVEKIT_PUBLIC_URL = 'ws://localhost:7880'
$env:STACKCALL_CONVITE_DEV = '<convite de desenvolvimento>'
cargo run -p porteiro
```

O porteiro escuta em `127.0.0.1:8100` por padrão. Para subir a infraestrutura junto, consulte o [guia de infraestrutura](infra/README.md).

## Hospedar seu próprio servidor

Use uma VPS Linux com pelo menos 2 GB de RAM, Docker com Compose, Git, curl e OpenSSL. Se usar um domínio próprio, aponte o DNS para a VPS antes de instalar. Libere **443/tcp, 7881/tcp, 7882/udp e 3478/udp**.

Leia o [script de instalação](infra/instalar.sh) antes de rodar.

```bash
curl -fsSL https://raw.githubusercontent.com/stackcall/stackcall/main/infra/instalar.sh | bash
```

Informe o domínio ou pressione Enter para usar `<ip-publico>.sslip.io`. Guarde em privado o convite do dono que aparece quando o servidor responde.

- O app aceita LiveKit em HTTP/WS para testes no próprio computador em `localhost` ou `127.0.0.1`. Para usar o app em outros computadores da rede local, instale com `bash infra/instalar.sh --dominio <domínio>` e sirva HTTPS/WSS pelo Caddy. As instalações com `--local` no Linux e `infra/instalar.ps1` no Windows servem HTTP no IPv4 da rede e não habilitam mídia no app por esse endereço.
- Para fazer **backup**, pare o porteiro e copie `stackcall.sqlite3` do volume `stackcall-selfhost_porteiro-data`, junto de `stackcall.sqlite3-wal` se existir. Guarde também o `.env` privado, por padrão em `~/.config/stackcall/` no Linux ou `%LOCALAPPDATA%\Stackcall\selfhost\` no Windows. Reinicie o porteiro após a cópia.
- Para **atualizar**, acrescente `-s -- --atualizar` ao `bash` do comando acima ou rode `.\infra\instalar.ps1 -Atualizar` no Windows. Os contêineres são recriados com o mesmo banco e as mesmas credenciais.

## Soltar uma versão

1. Na branch da versão, rode os comandos abaixo na raiz. Use git-cliff 2.14.2 para atualizar o histórico que fica no repositório.

   ```sh
   node scripts/versao.mjs X.Y.Z
   git-cliff --offline --use-branch-tags --tag vX.Y.Z --output CHANGELOG.md
   git add app/src-tauri/tauri.conf.json app/src-tauri/Cargo.toml app/package.json CHANGELOG.md
   git commit -m "chore: bump version to X.Y.Z"
   ```

2. Abra o PR da versão. Se quiser escrever as notas à mão, inclua `docs/release-notes/vX.Y.Z.md` no PR.
3. Depois do merge, atualize sua `main`, marque o commit da versão e envie as tags.

   ```sh
   git switch main
   git pull --ff-only
   git tag vX.Y.Z
   git push --tags
   ```

O Actions confere as versões, gera as notas e o histórico e monta o instalador NSIS no Windows. Quando a SignPath está configurada, assina os executáveis e o instalador. Na publicação por tag, o Tauri gera a assinatura do atualizador sobre o instalador final. A release fica em rascunho até o instalador, o manifesto e o changelog estarem anexados. Tags como `v0.2.0-teste.1` saem como pré-release. Para testar a compilação sem publicar, execute o workflow **Release** manualmente com a versão já gravada no app, sem o prefixo `v`. O instalador fica nos artefatos da execução.

Os instaladores e o histórico público ficam em [Stackcall Releases](https://github.com/stackcall/releases/releases). O updater consulta [o manifesto da versão estável](https://github.com/stackcall/releases/releases/latest/download/latest.json).

## Assinatura de código

Os instaladores ainda não têm assinatura Authenticode. O pedido à SignPath Foundation foi recusado em 25/11/2026 por pouca visibilidade pública do projeto; o workflow já está pronto para ligar a assinatura se ela for aprovada depois. Enquanto isso, cada versão é enviada à Microsoft para revisão do SmartScreen.

[Política de assinatura](CODE_SIGNING_POLICY.md) · [Configuração e teste da assinatura](docs/assinatura.md)

## Licença

O Stackcall é licenciado sob [GNU AGPL-3.0](LICENSE). Consulte [NOTICE](NOTICE) para as licenças dos componentes distribuídos com o app.
