import { lerAtalhos } from './atalhos';
import type { PaginaId } from './buscaConfig';
import { store } from './config';
import { savedProbe } from './sidecar';

/**
 * "Primeiros passos" in the lobby: what to set up before the first night. Each step is done when
 * the app can see it done (mic tested, a hotkey set, the GPU test saved); the web only has the mic.
 */
export type Passo = { id: 'mic' | 'atalho' | 'placa'; titulo: string; texto: string; acao: string; pagina: PaginaId; feito: boolean };

export const marcarMicTestado = () => store.set('passos.mic', '1');
export const esconderPassos = () => store.set('passos.oculto', '1');
export const passosOcultos = () => store.get('passos.oculto') === '1';

export function lerPassos(web: boolean): Passo[] {
  const todos: Passo[] = [
    { id: 'mic', titulo: 'Testar o microfone', texto: 'Fale e veja o medidor mexer: assim a galera ouve você na primeira noite.', acao: 'Testar', pagina: 'voz', feito: store.get('passos.mic') === '1' },
    { id: 'atalho', titulo: 'Escolher um atalho', texto: 'Mutar ou apertar para falar com o jogo na frente, sem sair dele.', acao: 'Escolher atalho', pagina: 'atalhos', feito: Object.keys(lerAtalhos().teclas).length > 0 },
    { id: 'placa', titulo: 'Testar a placa de vídeo', texto: 'Leva 15 s e libera as qualidades que o seu PC segura para transmitir.', acao: 'Testar a placa', pagina: 'sobre', feito: savedProbe() !== null },
  ];
  return web ? todos.filter((p) => p.id === 'mic') : todos;
}
