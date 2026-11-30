# Publicação da fase 0

Execute na VPS após a aprovação do Filippe. Os comandos partem da raiz do checkout.

## Preparar chaves e portas

Gere as credenciais com a imagem fixada no Compose e um convite aleatório. Transfira os valores diretamente para o arquivo privado, sem registrá-los no terminal compartilhado ou no Git.

```sh
docker compose -f infra/docker-compose.yml --env-file infra/.env.example run --rm --no-deps livekit generate-keys
openssl rand -hex 32
umask 077
mkdir -p ~/.config/stackcall
install -m 600 infra/.env.example ~/.config/stackcall/.env
chmod 600 ~/.config/stackcall/.env
```

Edite `~/.config/stackcall/.env` e preencha `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` e `STACKCALL_CONVITE_DEV`. O Compose monta `LIVEKIT_KEYS` com o mesmo par usado pelo porteiro. Mantenha `PORTEIRO_ADDR=0.0.0.0:8100` no contêiner. A publicação no host é restrita a loopback e o porteiro confia no gateway da rede privada do Compose para receber o IP informado pelo Caddy. Reserve a sub-rede `172.31.240.0/29` para esse serviço.

Confira as regras existentes antes de adicionar as que faltam.

```sh
sudo ufw allow 443/tcp
sudo ufw allow 7881/tcp
sudo ufw allow 7882/udp
sudo ufw allow 3478/udp
```

O Docker pode encaminhar portas publicadas antes das regras do UFW. Mantenha também a mesma lista no firewall do provedor, se houver. Use Docker Engine 28 ou mais recente para o isolamento das portas publicadas em loopback.

## Subir e verificar

Crie o diretório de atualizações e instale o bloco de configuração.

```sh
sudo install -d -m 0755 /srv/stackcall/updates
sudo install -m 0644 infra/caddy/stackcall.caddy /etc/caddy/stackcall.caddy
```

Adicione `import /etc/caddy/stackcall.caddy` ao Caddyfile do host. Valide e recarregue. A emissão do certificado pode usar o desafio TLS-ALPN pela porta 443/tcp.

```sh
sudo caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
sudo systemctl reload caddy

docker compose -p stackcall -f infra/docker-compose.yml --env-file ~/.config/stackcall/.env config --quiet
docker compose -p stackcall -f infra/docker-compose.yml --env-file ~/.config/stackcall/.env up -d --build
docker compose -p stackcall -f infra/docker-compose.yml --env-file ~/.config/stackcall/.env ps

curl --fail --silent --show-error http://127.0.0.1:7880/
curl --fail --silent --show-error https://stackcall.80-190-79-129.sslip.io/api/health
curl --fail --silent --show-error --output /dev/null --write-out '%{http_code}\n' https://stackcall.80-190-79-129.sslip.io/api/rtt
```

Espere `ok: true` na saúde do porteiro e HTTP 204 no RTT. Para P1, peça dois tokens em `POST /api/token` com o convite privado, nomes diferentes e a mesma sala. Use os tokens no LiveKit Meet e confirme voz nos dois sentidos. Para P5, execute `powershell -NoProfile -File scripts/medir-latencia.ps1 -Json` em duas ou três casas. A primeira amostra pode incluir DNS e TLS, e o cliente HTTP pode reutilizar a conexão nas amostras seguintes. Registre os resultados em `docs/fase0/resultados.md`.

## Desfazer

```sh
docker compose -p stackcall -f infra/docker-compose.yml --env-file ~/.config/stackcall/.env down
```

Remova o `import` do Caddyfile, valide e recarregue o Caddy com os comandos acima. Remova o arquivo `/etc/caddy/stackcall.caddy`. Remova apenas as regras de firewall criadas para o Stackcall, por exemplo `sudo ufw delete allow 7881/tcp`, `sudo ufw delete allow 7882/udp` e `sudo ufw delete allow 3478/udp`. Preserve o acesso HTTPS compartilhado. Se a retirada for definitiva, remova o arquivo de credenciais privado e arquive os arquivos de atualização antes de retirar o diretório.

## Suspensão opcional do LiveKit

O padrão é `LIVEKIT_IDLE_MINUTES=0`. Para ativar, defina um número de 1 a 10080 no `.env` privado, por exemplo `LIVEKIT_IDLE_MINUTES=10`, e rode `infra/instalar.sh` novamente. Para uma instalação manual, acrescente `-f infra/docker-compose.sleep.yml` aos seus comandos Compose, mantendo o mesmo nome de projeto. Use a convenção padrão do Compose para nomes de contêiner, com hífens e uma única instância de `livekit`. Para desativar manualmente, volte a `0`, execute `rm --force --stop livekit-control` com o arquivo adicional e volte a subir sem esse arquivo. O instalador faz a troca automaticamente.

O modo requer Linux com systemd, Python 3 e o Docker do host no socket padrão. Instale o serviço antes de habilitar `LIVEKIT_IDLE_MINUTES`:

```sh
sudo install -D -m 0644 infra/livekit-control/control.py /usr/local/libexec/stackcall-livekit-control.py
sudo install -m 0644 infra/livekit-control/stackcall-livekit-control.socket infra/livekit-control/stackcall-livekit-control.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now stackcall-livekit-control.socket
```

O serviço do host opera `stackcall-selfhost-livekit-1` por padrão. Para outro projeto, defina `STACKCALL_LIVEKIT_CONTAINER=<projeto>-livekit-1` em `/etc/stackcall/livekit-control`, gravável só por root, e reinicie o serviço se já estava ativo. O Caddy interno roda com UID/GID `65532` e recebe acesso ao socket restrito por grupo. Ele escuta em rede interna sem publicar portas. `POST /start` e `/stop` são as únicas operações, sempre para o contêiner fixado no host. O socket do Docker fica no host. Para desativar o serviço depois de remover o overlay, use `sudo systemctl disable --now stackcall-livekit-control.socket` e `sudo systemctl stop stackcall-livekit-control.service`.

## Sinalização e remoção de participantes

Nos Caddyfiles fornecidos, as entradas `/rtc` passam pela guarda do porteiro antes do proxy WebSocket. Use Caddy 2.8 ou mais novo para omitir dos logs de acesso as URIs de sinalização, que podem conter JWTs. Mantenha `7880/tcp` restrita à rede interna ou ao loopback. Proxies próprios devem aplicar a mesma guarda na URL pública e manter essa porta privada.

Excluir uma sala bloqueia novos ingressos e retomadas com os tokens antigos. O porteiro fecha a sala pai e as duas sub-salas CS2 no LiveKit, com retentativas persistentes se o SFU estiver indisponível.

Para atualizar uma instalação, primeiro suba o porteiro com a rota interna e valide a configuração do Caddy antes de aplicar a guarda à sinalização. A API comum e os arquivos do app ficam em rotas próprias.

Com Node.js e Caddy instalados, rode `node --test infra/tests/livekit-proxy.test.mjs` da raiz. Se o Caddy estiver fora do PATH, configure `CADDY_BIN` com o caminho do executável. O teste sobe um proxy local para cada Caddyfile, confirma o upgrade WebSocket e verifica a disponibilidade da API com a guarda em falha.

## Sessões e recuperação de aparelhos

Uma sessão dura até 90 dias desde a criação e vence após 30 dias sem uso. Os prazos também valem para sessões já gravadas. Ao atualizar, gere novos códigos de pareamento que ainda estiverem em aberto. Os códigos novos também vencem quando a sessão de origem expira ou é removida.

Se uma conta fixa ativa perder todos os aparelhos, confirme a identidade da pessoa por um canal conhecido. Em um terminal interativo no host, use o mesmo projeto e arquivos Compose da instalação e execute `docker compose exec porteiro porteiro recuperar-aparelho <usuario_id>`. O comando usa o banco e o endereço público já configurados para o porteiro. Entregue o link exibido diretamente à pessoa. Ele vale por até 10 minutos, permite um único uso e abre o pareamento na conta existente.

Execute a recuperação diretamente no terminal, com entrada e saída interativas. Evite captura ou gravação do terminal durante a entrega do link.

## Convite da primeira conta

Em instalação nova, o instalador interativo exibe o convite inicial depois da checagem de saúde. Para uma instalação ainda sem contas, use o mesmo projeto e arquivos Compose, em terminal interativo, com `docker compose exec porteiro porteiro convite-inicial`. Uma nova emissão substitui o convite inicial anterior. Se um convite ainda válido apareceu em log de uma versão antiga, emita outro pelo terminal. Os Caddyfiles omitem dos logs de acesso os caminhos que carregam código de convite. Aplique a mesma regra em proxy próprio e entregue o link diretamente ao dono.

### Passkeys e recuperação de conta

Configure `SERVIDOR_URL` com o endereço público HTTPS usado pelo navegador. A passkey fica vinculada ao hostname e a cerimônia aceita apenas a origem configurada. Ao planejar trocar de hostname, confirme primeiro os métodos de entrada por senha ou de recuperação. Em LAN acessada por IP, use senha ou pareamento. Para testar passkeys na própria máquina, use o hostname `localhost`.

Se usar proxy próprio, encaminhe `/r/*` ao porteiro. Omita dos logs de acesso `/r/*`, `/api/recuperacoes/*` e `/api/aparelhos/autorizar/*`. Esses caminhos carregam códigos de autorização. O dono sem outro método de acesso pode usar `docker compose exec porteiro porteiro recuperar-aparelho` em um terminal interativo.

## Compatibilidade com o app 0.8.0

As três chaves são independentes. Use `true` ou `false` no `.env` privado e recrie o porteiro para aplicar. Ausentes ou `false`, os caminhos usados pela 0.8.0 continuam disponíveis.

| Chave | Quando ligar | Efeito com `true` |
| --- | --- | --- |
| `PORTEIRO_EXIGIR_AUTORIZACAO_UPLOAD` | Depois de atualizar e testar a medição no desktop de todos que usam a sonda. | `POST /api/upload-test/autorizacao` usa a sessão normal de uma conta fixa e retorna `{token, expira_em}` em Unix segundos. O ticket de 20 s é enviado como bearer só ao `POST /api/upload-test`. Até 4 corpos simultâneos e 64 MiB por janela global de 60 s. As requisições com ticket já recebem esses limites no modo compatível. |
| `PORTEIRO_EXIGIR_SESSAO_MIDIA` | Depois de validar avatar e banner com cliente desktop autenticado e com o app web. | `/media/{hash}.webp` exige sessão ativa e referência em perfil visível. Respostas usam `private, no-store`. Cópias públicas já guardadas pelo cliente continuam sujeitas ao prazo de cache anterior. |
| `PORTEIRO_EXIGIR_HTTPS_LAN` | Depois de configurar HTTPS/WSS e validar a confiança no certificado nos clientes da LAN. | Valida as origens públicas na partida. HTTP/WS ficam permitidos apenas no loopback. |

### HTTPS na LAN

Para instalação nova, use `infra/instalar.sh --https-lan --ip <IPv4>` ou `infra/instalar.ps1 -HttpsLan -Ip <IPv4>`. O Caddy usa uma CA local persistida no seu volume. O instalador exporta `lan-ca.crt` e confere `/api/health` com a CA. Distribua só esse certificado público por canal confiável, confirme a impressão digital e instale-o no repositório de confiança do sistema dos clientes. Abra `https://<IPv4>:8100` e confira a voz por WSS. `--local --ip 127.0.0.1` ou `-Ip 127.0.0.1` mantém o modo HTTP restrito à máquina.

Para migrar uma LAN existente, mantenha o projeto Compose, o IP e os volumes. No `.env` privado, altere `SERVIDOR_URL` para `https://<IPv4>:8100`, `LIVEKIT_PUBLIC_URL` para `wss://<IPv4>:8100/rtc` e `CADDY_SITE` para `selfhost-lan-tls.caddy`. Reaplique o instalador e valide a CA e a sessão no endereço novo. O app vincula a sessão ao endereço. Se precisar, use o pareamento ou a recuperação no terminal para a conta existente. Depois de conferir os clientes, ligue `PORTEIRO_EXIGIR_HTTPS_LAN=true` e recrie o porteiro.

## CI e README público

O workflow do README usa `RELEASES_README_TOKEN`, com permissão `Contents: write` no repositório `stackcall/releases`. Enquanto o segredo estiver ausente, o job termina sem sincronizar. Depois de configurar o segredo, execute o workflow manualmente na `main` ou aguarde a próxima alteração no README. A publicação de releases continua com sua credencial própria.

Em PR, Gitleaks bloqueia achados no range base..head. A varredura de histórico roda separadamente no agendamento. OSV lista advisories dos lockfiles e é informativo no PR. O job Linux também executa o teste WebSocket com a imagem Caddy fixada no selfhost.

O porteiro consulta a ocupação do SFU a cada 5 s e só para após observar o período configurado sem participantes, incluindo as telas. A primeira entrada por token inicia o contêiner. Uma conexão com token já emitido pode concorrer com a parada e precisar voltar ao fluxo de entrada do app. O tempo de subida depende do host e aparece como espera de até 20 s no app.
