import { render, screen } from '@testing-library/react';
import { QuemFalaLista } from '../components/QuemFalaLista';
import { JanelaQuemFala } from './QuemFala';
import { ESTADO_EXEMPLO, publicarQuemFala } from '../lib/quemfala';
import { PREFERENCIAS_PADRAO, salvarPreferencias } from '../lib/preferencias';

beforeEach(() => localStorage.clear());

/**
 * BroadcastChannel confined to this file. Node delivers a real BroadcastChannel across worker_threads,
 * and vitest runs files in threads (pool: 'threads'): a room rendered by another test file published on
 * "stackcall.quem-fala" and answered this window's request, so the window got a foreign state now and then.
 */
class CanalDoArquivo {
  static abertos = new Set<CanalDoArquivo>();
  private ouvintes = new Set<(e: { data: unknown }) => void>();
  constructor(readonly name: string) { CanalDoArquivo.abertos.add(this); }
  addEventListener(_tipo: 'message', f: (e: { data: unknown }) => void) { this.ouvintes.add(f); }
  postMessage(data: unknown) {
    for (const c of CanalDoArquivo.abertos) {
      if (c !== this && c.name === this.name) queueMicrotask(() => c.ouvintes.forEach((f) => f({ data })));
    }
  }
  close() { CanalDoArquivo.abertos.delete(this); }
}
beforeEach(() => vi.stubGlobal('BroadcastChannel', CanalDoArquivo));
afterEach(() => { vi.unstubAllGlobals(); CanalDoArquivo.abertos.clear(); });

test('lista: opacidade, ping, aviso de replay e quem fala dito em texto', () => {
  render(<QuemFalaLista estado={ESTADO_EXEMPLO} prefs={{ ...PREFERENCIAS_PADRAO, quemFalaOpacidade: 40 }} />);
  const lista = screen.getByLabelText('Quem está falando');
  expect(lista).toHaveStyle({ opacity: '0.4' });
  expect(screen.getAllByText('falando')).toHaveLength(2);
  expect(screen.getByText('mudo')).toBeInTheDocument();
  expect(screen.getByText('CS · 142 ms')).toBeInTheDocument();
  expect(screen.getByText('● replay')).toBeInTheDocument();
});

test('lista: "só quem fala" com ninguém falando não desenha nada', () => {
  const calada = { ...ESTADO_EXEMPLO, pessoas: ESTADO_EXEMPLO.pessoas.map((p) => ({ ...p, falando: false })) };
  const { container } = render(<QuemFalaLista estado={calada} prefs={{ ...PREFERENCIAS_PADRAO, quemFalaConteudo: 'falando' }} />);
  expect(container).toBeEmptyDOMElement();
});

test('janela: recebe o estado da sala pelo canal e segue a preferência salva em outra janela', async () => {
  salvarPreferencias({ quemFalaConteudo: 'falando' });
  render(<JanelaQuemFala />);
  expect(screen.queryByLabelText('Quem está falando')).not.toBeInTheDocument();
  publicarQuemFala(ESTADO_EXEMPLO);
  expect(await screen.findByText('Duda')).toBeInTheDocument();
  expect(screen.queryByText('Léo')).not.toBeInTheDocument();
});
