# Transmissão após a migração da VPS

## O que aconteceu

Na noite de 15/12, o LiveKit registrou cinco publicações de microfone, incluindo reconexões, e nenhuma de vídeo. Não há registro HTTP das tentativas de medição daquela sessão. No dia seguinte, o servidor aceitou um POST de 256 KiB da rota de medição com a origem do app. Esse teste avulso não usou a conta de nenhum usuário.

Reproduzimos no cliente o bloqueio de todas as qualidades quando o teste devolvia HTTP 429. A versão 0.12.1 enviava blocos crescentes em duas conexões durante cinco segundos. Uma conexão rápida podia gastar sozinha a cota dos testes autorizados de todo o grupo. Um erro no fim descartava até as amostras que já tinham chegado. O sintoma é compatível com a falha relatada, mas não há evidência para atribuir a causa à troca de VPS.

## O que muda

- **Rede.** Cada medição usa até 16 MiB. O servidor mantém o limite de 64 MiB por minuto e quatro envios simultâneos para testes com autorização. Quatro medições cabem no orçamento de bytes, mas ainda podem disputar conexões. Em caso de 429, o cliente usa as amostras concluídas. A espera pela autorização termina em cinco segundos e o envio tem prazo de sete segundos.
- **Início.** Sem resultado de rede, o modo nativo oferece 720p a 30 fps se a placa passou nesse teste. Uma medição válida abaixo do mínimo continua bloqueando a qualidade. É possível repetir só a medição de rede. O servidor continua exigindo permissão de transmissão. Um convite de 24 h dá acesso a voz, conversa e visualização. Para transmitir, use uma conta fixa.
- **Grade.** Cada tela visível recebe sua própria indicação de audiência. Isso evita pausar uma transmissão que alguém assiste em grade. Só a faixa de áudio do jogo marcado é solicitada. A voz continua independente.
- **Desempenho.** Os medidores de voz ativos são atualizados a 20 Hz e param quando ocultos. O cliente reaproveita a leitura das estatísticas de vídeo e descarta respostas atrasadas ao trocar de pessoa. O núcleo volta à taxa escolhida mesmo quando faltam menos de 20%, desde que o aumento seja de pelo menos 5% e a recuperação dure três segundos.
- **Resolução.** 1080p descreve a saída. Uma janela de 1280×960 em 4:3 ocupa 1440×1080 no quadro, com 240 pixels de cada lado. Capturar o monitor ou uma janela que o núcleo identifica como tela cheia preenche 1920×1080. O redimensionamento não recupera o detalhe ausente na fonte. O seletor agora avisa quando há ampliação.

## Medições locais

O teste em Chromium usou uma instância local do porteiro com autorizações obrigatórias e banco temporário. As quatro contas fixas, em duas duplas, concluíram as medições. Foram 46 envios HTTP 200 e 58 MiB ao todo. O convidado recebeu HTTP 403 ao tentar obter uma autorização de teste.

No notebook Intel, o conjunto de 16 texturas NV12 falhava ao iniciar o D3D11 com erro 80070057. O H.264 ainda usava QSV, mas a conversão dos quadros passava para a CPU. Passamos a usar texturas individuais reaproveitadas pelo FFmpeg. A [discussão técnica do FFmpeg sobre superfícies D3D11](https://ffmpeg.org/pipermail/ffmpeg-devel/2021-August/284121.html) descreve a restrição de tamanho desse tipo de conjunto.

Comparamos os binários imediatamente antes e depois da mudança de texturas, com uma janela animada de 1280×960, saída 1920×1080, alvo de 60 fps, H.264 QSV a 12 Mb/s e captura nativa do Windows. O modo `publish --measure` não envia dados à sala.

| Duração por binário | Ordem | Conversão na CPU | Conversão na GPU |
| --- | --- | ---: | ---: |
| 6 segundos | CPU primeiro | 21,4 fps | 43,4 fps |
| 10 segundos | GPU primeiro | 47,4 fps | 55,1 fps |

Na rodada de dez segundos, o percentil 95 da latência local passou de 14,6 ms para 5,9 ms. A variação entre rodadas impede extrapolar um ganho fixo. Os testes incluem a inicialização e não medem uma partida, a rede ou a decodificação no computador de quem assiste.

## Validação em uma partida

1. Usar duas contas fixas e uma terceira para assistir. Verificar também a entrada por convite temporário e a ausência da ação de transmitir para o convidado.
2. Comparar a área de trabalho em 1080p a 30 fps com o jogo em 1080p a 60 fps. No CS2, comparar a janela de 1280×960 e o monitor. Conferir o placar e os movimentos rápidos com a opção Original no receptor.
3. Abrir os detalhes da imagem no receptor. Anotar resolução recebida, fps, codec, taxa de bits e perdas durante um minuto, incluindo o horário de eventuais travamentos. Conferir se a opção Leve está recebendo 720p.
4. Abrir duas transmissões em grade por um minuto. Alternar o som, voltar a uma tela, minimizar e restaurar a janela. Conferir se o vídeo volta, se o som corresponde à tela selecionada e se a voz continua audível.
5. Repetir após uma queda curta de conexão e após alternar entre o jogo e a área de trabalho. Separar a pausa de uma janela minimizada da perda de quadros enquanto o jogo está ativo.
