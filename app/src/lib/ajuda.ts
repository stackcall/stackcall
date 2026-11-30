import { isTauri } from '@tauri-apps/api/core';
import { ambiente, ehCelular } from './ambiente';
import type { PaginaId } from './buscaConfig';
import { store } from './config';

/**
 * "Como usar" (Configurações › App): one entry per task, with the text for the platform in use.
 * Every sentence was checked against the code; do not promise what the app does not do.
 */
export type Plataforma = 'app' | 'navegador' | 'celular';
export type Linha = { quando: Plataforma | 'todos'; texto: string };
export type Tarefa = {
  id: string;
  titulo: string;
  linhas: Linha[];
  apelidos: string[];
  /** Settings page that does it; the button shows only when the page is visible to this person. */
  destino?: { rotulo: string; pagina: PaginaId; so?: Plataforma };
  /** Shows the "Baixar o app para Windows" link outside the Windows app. */
  baixar?: boolean;
};

/** The installer's name changes every version, so the link goes to the releases page. */
export const LINK_BAIXAR = 'https://github.com/stackcall/releases/releases/latest';
/** Every release with its notes (the full changelog), and the notes of one version (tag vX.Y.Z, .github/workflows/release.yml). */
export const LINK_VERSOES = 'https://github.com/stackcall/releases/releases';
export const linkNotas = (versao: string) => `${LINK_VERSOES}/tag/v${versao.replace(/^v/, '')}`;

/** The palette shortcut as this keyboard writes it (the code accepts Ctrl and Cmd alike). */
export const teclaPaleta = () => (/Mac|iPhone|iPad/.test(navigator.userAgent) ? '⌘K' : 'Ctrl+K');

export function plataformaAtual(): Plataforma {
  if (isTauri() || ambiente() === 'demo') return 'app';
  return ehCelular() ? 'celular' : 'navegador';
}

export const TAREFAS: Tarefa[] = [
  {
    id: 'entrar', titulo: 'Entrar e voltar a entrar',
    linhas: [
      { quando: 'todos', texto: 'A primeira vez é pelo link de convite de alguém do grupo. Depois, você entra com a passkey (digital, rosto ou PIN do aparelho) ou com usuário e senha.' },
      { quando: 'app', texto: 'No app do Windows, "Entrar pelo navegador" mostra um código curto. Digite esse código em Configurações › Aparelhos › Conectar um aparelho, num navegador onde você já entrou.' },
      { quando: 'todos', texto: 'Perdeu todas as formas de entrar? Peça ao dono do servidor um link de recuperação.' },
    ],
    apelidos: ['login', 'entrar', 'senha', 'passkey', 'esqueci a senha', 'perdi o acesso', 'recuperar', 'código'],
    destino: { rotulo: 'Abrir Segurança', pagina: 'seguranca' },
  },
  {
    id: 'baixar', titulo: 'Baixar o app do Windows',
    linhas: [
      { quando: 'todos', texto: 'Na página de versões, baixe o arquivo que termina em _x64-setup.exe e abra.' },
      { quando: 'todos', texto: 'O instalador ainda não é assinado. Se o Windows avisar, clique em Mais informações e depois em Executar assim mesmo. Com o Smart App Control ligado, o Windows bloqueia: use o navegador.' },
      { quando: 'celular', texto: 'No celular não há app: o Stackcall roda no navegador.' },
    ],
    apelidos: ['baixar', 'instalar', 'download', 'instalador', 'windows', 'smartscreen', 'app'],
    baixar: true,
  },
  {
    id: 'assistir', titulo: 'Assistir à tela de alguém',
    linhas: [
      { quando: 'todos', texto: 'Entre na sala. Quem está transmitindo aparece no ar: clique em Assistir, ou dê um clique duplo na pessoa.' },
    ],
    apelidos: ['assistir', 'ver a tela', 'ver tela', 'tela de alguém', 'live', 'stream'],
  },
  {
    id: 'transmitir', titulo: 'Transmitir a sua tela',
    linhas: [
      { quando: 'app', texto: 'Na sala, clique em Transmitir (ou aperte T). Na primeira vez, o app testa a placa de vídeo por 15 segundos e só oferece as qualidades que o seu PC segura. Vai com o som do jogo.' },
      { quando: 'navegador', texto: 'Na sala, clique em Transmitir (ou aperte T) e escolha a tela ou a janela. Pelo navegador vai sem o som do jogo; com o som, só pelo app do Windows.' },
      { quando: 'celular', texto: 'O celular não transmite: ele fala e assiste.' },
      { quando: 'todos', texto: 'Quem entrou como convidado assiste e fala, mas não transmite.' },
    ],
    apelidos: ['transmitir', 'compartilhar tela', 'compartilhar', 'live', 'stream', 'ao vivo', 'mostrar a tela'],
    // The GPU test exists only in the Windows app (the Sobre page itself shows on the web too).
    destino: { rotulo: 'Testar a placa', pagina: 'sobre', so: 'app' },
    baixar: true,
  },
  {
    id: 'replay', titulo: 'Replay e clipes',
    linhas: [
      { quando: 'app', texto: 'Ligue o replay em Configurações › Clipes e replay. Depois, na sala, use Salvar clipe (ou o seu atalho) para guardar o que acabou de acontecer.' },
      { quando: 'navegador', texto: 'Replay e clipes só existem no app do Windows.' },
      { quando: 'celular', texto: 'Replay e clipes só existem no app do Windows.' },
    ],
    apelidos: ['replay', 'clipe', 'clip', 'gravar', 'salvar jogada'],
    destino: { rotulo: 'Abrir Clipes e replay', pagina: 'clipes' },
    baixar: true,
  },
  {
    id: 'cutucar', titulo: 'Cutucar e chamar com Bora?',
    linhas: [
      { quando: 'todos', texto: 'Cutucar: clique na pessoa e escolha Cutucar, com um recado curto. Ela recebe um aviso.' },
      { quando: 'todos', texto: 'Bora?: o botão Bora? no topo chama a galera para jogar. Cada um responde Tô dentro, Em 10 min ou Hoje não.' },
      { quando: 'celular', texto: 'No iPhone, os avisos chegam se você adicionar o Stackcall à Tela de Início (Compartilhar › Adicionar à Tela de Início) e abrir pelo ícone.' },
    ],
    apelidos: ['cutucar', 'cutucada', 'chamar', 'bora', 'bora?', 'convocar', 'avisar a galera', 'notificação'],
    destino: { rotulo: 'Quem pode me cutucar', pagina: 'cutucadas' },
  },
  {
    id: 'atalhos', titulo: 'Atalhos de teclado',
    linhas: [
      { quando: 'todos', texto: 'Na sala, sem configurar nada: M liga e desliga o microfone, S silencia tudo e T abre Transmitir.' },
      { quando: 'app', texto: 'Em Configurações › Atalhos, escolha teclas para mutar, apertar para falar e salvar clipe. Elas funcionam com o jogo na frente.' },
      { quando: 'navegador', texto: 'Atalhos com o jogo na frente só existem no app do Windows.' },
    ],
    apelidos: ['atalho', 'tecla', 'push to talk', 'ptt', 'apertar para falar', 'mutar'],
    destino: { rotulo: 'Abrir Atalhos', pagina: 'atalhos' },
  },
  {
    id: 'convidar', titulo: 'Convidar alguém',
    linhas: [
      { quando: 'todos', texto: 'No Saguão, clique em Convidar e mande o link. Amigo fixo entra no grupo de vez; Convidado entra por 24 horas.' },
      { quando: 'todos', texto: 'Convidado e link para várias pessoas são só para o dono e os admins. Membro convida um amigo por vez, se o dono liberou.' },
    ],
    apelidos: ['convidar', 'convite', 'link', 'chamar amigo', 'adicionar pessoa'],
    destino: { rotulo: 'Abrir Geral e convites', pagina: 'geral' },
  },
  {
    id: 'seguranca', titulo: 'Proteger a conta e ver os aparelhos',
    linhas: [
      { quando: 'todos', texto: 'Em Segurança, crie o seu usuário, uma passkey e, se quiser, uma senha. Em Aparelhos, veja onde a sua conta está aberta e remova o que não é seu.' },
    ],
    apelidos: ['segurança', 'aparelhos', 'sessões', 'proteger conta', 'celular perdido'],
    destino: { rotulo: 'Abrir Aparelhos', pagina: 'aparelhos' },
  },
  {
    id: 'diagnostico', titulo: 'A transmissão engasgou',
    linhas: [
      { quando: 'app', texto: 'Enquanto transmite, abra o botão Mais, ao lado de Sair da sala, e escolha Diagnóstico da transmissão. Copie o texto e mande para quem cuida do servidor.' },
      { quando: 'todos', texto: 'Para ver a sua conexão, use o teste de rede em Configurações › Voz e rede.' },
    ],
    apelidos: ['diagnóstico', 'travando', 'engasgou', 'lag', 'ping', 'internet ruim', 'problema'],
    destino: { rotulo: 'Abrir Voz e rede', pagina: 'voz' },
  },
];

export const linhasPara = (t: Tarefa, p: Plataforma) => t.linhas.filter((l) => l.quando === 'todos' || l.quando === p);

const ADIAR_BAIXAR = 'baixarDepois';
const MES_MS = 30 * 86_400_000;

/**
 * "Baixe o app" card in the lobby: only in a Windows computer's browser (the app is Windows-only;
 * a Mac or phone browser has nothing to download). "Agora não" hides it for 30 days.
 */
export function mostrarBaixarApp(plataforma: Plataforma, ua = navigator.userAgent, agora = Date.now()) {
  return plataforma === 'navegador' && /Windows/.test(ua) && agora >= Number(store.get(ADIAR_BAIXAR) ?? 0);
}
export const adiarBaixarApp = (agora = Date.now()) => store.set(ADIAR_BAIXAR, String(agora + MES_MS));
