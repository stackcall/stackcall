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

O porteiro consulta a ocupação do SFU a cada 5 s e só para após observar o período configurado sem participantes, incluindo as telas. A primeira entrada por token inicia o contêiner. Uma conexão com token já emitido pode concorrer com a parada e precisar voltar ao fluxo de entrada do app. O tempo de subida depende do host e aparece como espera de até 20 s no app.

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

## Comunidades na mesma instância e teto de mídia

Os nomes internos do LiveKit usam `sc:<servidor_id>:<sala_id>`. As salas de time acrescentam `:cs:ct` ou `:cs:tr`. Desktop e navegador mantêm os IDs lógicos retornados pela API. Na atualização, avise a janela de reconexão, pois a guarda passa a recusar os tokens dos nomes antigos. O porteiro enfileira o encerramento desses nomes e conserva as exclusões já pendentes. Deixe a guarda do Caddy na frente da sinalização e a entrada direta do WebSocket do LiveKit restrita à rede interna.

O orçamento da VPS para os dois serviços é de **100 Mbit/s**. Reserve **50 Mbit/s para o Fivestack** e limite a saída agregada da mídia do Stackcall a **50 Mbit/s**. Use uma classe de saída para todo o tráfego do LiveKit e do TURN, compartilhada por todas as comunidades e espectadores. O tempo de upload de um apresentador ou o bitrate de um único stream não medem o repasse total.

Na homologação, identifique o caminho da mídia na rede do contêiner e na interface pública, incluindo UDP, fallback TCP e retransmissão por TURN. Configure a classe de egress do host com identificação do serviço que permaneça válida após o NAT. Classificar só por porta de destino pode perder fluxos de retorno e relay. Confira os contadores da classe e da interface pública com duas comunidades transmitindo simultaneamente e vários espectadores. Repita com um espectador em TURN e verifique que a saída agregada fica sob o teto e que o Fivestack conserva sua reserva.

Este repositório documenta o procedimento. A instalação no host e a aferição são feitas pelo operador.

### Acesso a avatar e banner

Com comunidades adicionais, o porteiro exige sessão em `/media/{hash}.webp`. A sessão pode buscar a própria mídia ou a de um perfil com vínculo ativo em comum. A URL mantém o hash, e a resposta usa `Cache-Control: private, no-store`.

Em instalações com uma única comunidade, `PORTEIRO_EXIGIR_SESSAO_MIDIA=true` aplica a mesma proteção. Sem essa configuração, a compatibilidade pública permanece enquanto só existir a comunidade padrão. Um cliente antigo pode ter uma cópia já baixada no cache. Na homologação, confira as duas formas de autenticação e carregue avatar e banner antes e depois de remover o vínculo compartilhado.

## Backup diário do porteiro

No host Linux com Python 3 e systemd, rode os comandos a partir da raiz do repositório. Use o mesmo projeto e os mesmos argumentos do Compose que já opera o porteiro.

```bash
container=$(docker compose ps -q porteiro)
volume=$(docker inspect --format '{{range .Mounts}}{{if eq .Destination "/data"}}{{.Source}}{{end}}{{end}}' "$container")
if ! test -n "$volume" || ! sudo test -f "$volume/stackcall.sqlite3"; then
  echo 'Volume do porteiro ou banco ausente.' >&2
  exit 1
fi
sudo install -d -m 0700 /etc/stackcall /var/backups/stackcall/porteiro
sudo install -d -o 65532 -g 65532 -m 0700 /var/backups/stackcall/exclusoes
sudo install -D -m 0644 infra/sqlite-backup.py /usr/local/lib/stackcall/sqlite-backup.py
sudo install -m 0644 infra/systemd/stackcall-backup.{service,timer} /etc/systemd/system/
printf 'STACKCALL_DB_PATH="%s/stackcall.sqlite3"\n' "$volume" | sudo tee /etc/stackcall/backup.conf >/dev/null
sudo chmod 0600 /etc/stackcall/backup.conf
sudo systemctl daemon-reload
sudo systemctl start stackcall-backup.service
sudo systemctl enable --now stackcall-backup.timer
systemctl list-timers stackcall-backup.timer
```

O serviço usa a API de backup on-line do SQLite e valida a cópia antes de publicá-la. A execução diária às 03:00 UTC mantém a janela de 14 dias em `/var/backups/stackcall/porteiro`. As cópias contêm os dados que já estão no SQLite, incluindo as mídias. O serviço registra o arquivo produzido e seu tamanho no journal, que também indica falhas. O diretório fica no mesmo host e cobre restauração local.

Na configuração privada da VPS, defina `STACKCALL_EXCLUSOES_DIR=/var/backups/stackcall/exclusoes` e recrie o porteiro com o mesmo projeto Compose. O registro `exclusoes.jsonl` é criado no primeiro boot e contém apenas ID e horário das exclusões. Preserve esse arquivo separado quando restaurar o volume. Se a instalação já usava o volume `porteiro-exclusoes`, pare o porteiro e mova o arquivo existente para o diretório do host, com UID/GID `65532` e modo `0600`, antes de trocar a montagem.

### Ensaiar a restauração

Em uma instalação descartável, escolha uma cópia `porteiro-*.sqlite3` presente no diretório de backup e um banco de destino novo.

```bash
sudo python3 /usr/local/lib/stackcall/sqlite-backup.py restore \
  --backup-dir /var/backups/stackcall/porteiro \
  --snapshot "$copia" --db "$destino"
sudo chown 65532:65532 "$destino"
```

Suba o porteiro de ensaio apontando `PORTEIRO_DB` para o destino. Confira saúde, salas e imagens e entre com uma sessão nova. A restauração invalida sessões e códigos pendentes do snapshot. Para restaurar no volume em uso, pare **só** o porteiro, confira que o banco está sem escritor e repita o comando com o caminho real de `/data`, `--db "$volume/stackcall.sqlite3"` e `--replace`. O script grava uma cópia `porteiro-resgate-*.sqlite3` antes de substituir o banco existente. Se o banco atual estiver corrompido, mantenha o serviço parado, preserve o banco e seus sidecars em diretório privado e restaure para um caminho vazio. Confirme proprietário, modo `0600` e saúde ao reabrir. Para reverter, mantenha o porteiro parado e use a cópia de resgate como origem do mesmo procedimento.

Use a versão do porteiro que reaplica exclusões e aponte `PORTEIRO_EXCLUSOES_ARQUIVO` para o registro da mesma instância. O script exige a presença do registro irmão. O porteiro reaplica as linhas ao abrir o banco, antes de escutar a porta. Se a cópia trouxer uma conta já excluída como dona, o porteiro recusa a partida. Com o serviço parado, restaure a propriedade para um sucessor fixo ativo com senha ou passkey via `docker compose run --rm --no-deps porteiro transferir-dono <usuario_id>` em terminal interativo e tente abrir novamente. Na operação normal, `docker compose exec porteiro porteiro transferir-dono <usuario_id>` usa a mesma confirmação. Confira o ID do sucessor antes de confirmar.

## Aviso de indisponibilidade

No repositório público `stackcall/releases`, instale `infra/monitor/stackcall-health.yml` como `.github/workflows/stackcall-health.yml`. Configure o secret `STACKCALL_HEALTH_URL` com a origem HTTPS do Stackcall, sem caminho nem credencial. O runner Linux padrão verifica a API e espera que `/rtc` sem token seja recusado pela guarda. Isso funciona com o LiveKit em modo dormir e mede a disponibilidade pública da API e da guarda.

O GitHub agendará o job a cada 15 min na branch padrão e enviará a notificação agendada a quem alterou o cron por último, conforme as preferências de notificação. Filippe deve instalar o cron pela própria conta e habilitar os avisos de falha. Use **Run workflow** para testar em uma origem de homologação saudável e depois em uma origem indisponível. Confira a falha do job, o recebimento do aviso e uma execução disparada pelo agendamento antes de confiar no monitor.
