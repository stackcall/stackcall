import { act, render, screen } from '@testing-library/react';
import type { EventoReplay } from '../../lib/nucleo';
import { salvarPreferencias } from '../../lib/preferencias';
import { PaginaClipes } from './Paginas';

// Clipes e replay shows what the core really records, and when 720p does not apply (contract with the core).

const mock = vi.hoisted(() => ({ ouvir: null as ((e: EventoReplay) => void) | null }));
vi.mock('../../lib/nucleo', async (load) => {
  const real = await load<typeof import('../../lib/nucleo')>();
  return {
    ...real,
    replay: {
      ...real.replay,
      detalhado: async () => ({ ativo: true, efetivo: { origem: 'local', codec: 'h264', largura: 1280, altura: 720, fps: 30, duracao: 60 } }),
      aoEvento: (f: (e: EventoReplay) => void) => { mock.ouvir = f; return () => undefined; },
    },
  };
});

beforeEach(() => localStorage.clear());

test('shows the live quality and warns that 720p does not apply while streaming', async () => {
  salvarPreferencias({ replayQualidade: '720p' });
  render(<PaginaClipes />);
  expect(await screen.findByText('720p30 · H.264 · últimos 60 s · da tela')).toBeInTheDocument();
  expect(screen.queryByRole('note')).toBeNull();

  act(() => mock.ouvir!({ event: 'state', ativo: true, efetivo: { origem: 'transmissao', codec: 'av1', largura: 1920, altura: 1080, fps: 60, duracao: 58.4 } }));
  expect(screen.getByText('1080p60 · AV1 · últimos 58 s · da transmissão')).toBeInTheDocument();
  expect(screen.getByRole('note')).toHaveTextContent('Você está no ar: este clipe sai em 1080p60 · AV1, igual à transmissão.');

  act(() => mock.ouvir!({ event: 'state', ativo: false }));
  expect(screen.getByText('parado')).toBeInTheDocument();
});
