import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { RoomActions, RoomModel, Stream } from '../../room/model';
import { Palco } from './Sala';

const track = { attach: (el: HTMLMediaElement) => el, detach: (el: HTMLMediaElement) => el };
const stage: Stream = {
  owner: { id: 'rafa', name: 'Rafa', isLocal: false, speaking: false, muted: false, level: 0, volume: 1, live: true },
  track, watching: true, watchers: 1, info: '1080P60',
};
const model = (p: Partial<RoomModel> = {}) => ({
  room: 'cs', state: 'connected', people: [stage.owner], streams: [stage], chat: [], micOn: true, deafened: false, cameraOn: false,
  ping: 30, stageStats: null, toggleMic: vi.fn(), toggleDeafen: vi.fn(), toggleCamera: vi.fn(), setVolume: vi.fn(), watch: vi.fn(),
  unwatch: vi.fn(), sendChat: vi.fn(), goLive: vi.fn(), stopLive: vi.fn(), setQualidade: vi.fn(), ...p,
}) as RoomModel & RoomActions;
const montar = (m = model(), palco: Stream | null = stage) =>
  render(<Palco model={m} stage={palco ?? undefined} reconexao={{ falhas: 0, esgotou: false }} onPick={vi.fn()} onRetry={vi.fn()} />);

afterEach(() => vi.restoreAllMocks());

test('zoom buttons keep working above 100%: a control never starts the drag', async () => {
  const captura = vi.fn();
  HTMLElement.prototype.setPointerCapture = captura;
  montar();
  await userEvent.click(screen.getByRole('button', { name: 'Aumentar zoom' }));
  expect(screen.getByText('125%')).toBeInTheDocument();
  // WebView2 sends the click to the element holding the capture: the button would never see it.
  fireEvent.pointerDown(screen.getByRole('button', { name: 'Aumentar zoom' }), { button: 0, pointerId: 1 });
  fireEvent.pointerDown(screen.getByRole('button', { name: 'Diminuir zoom' }), { button: 0, pointerId: 1 });
  expect(captura).not.toHaveBeenCalled();
  // The video itself still drags when zoomed.
  fireEvent.pointerDown(screen.getByLabelText('Tela de Rafa'), { button: 0, pointerId: 1 });
  expect(captura).toHaveBeenCalledTimes(1);
});

test('two quick clicks on a zoom button do not toggle full screen', () => {
  const cheia = vi.fn(async () => undefined);
  HTMLElement.prototype.requestFullscreen = cheia;
  Object.defineProperty(document, 'fullscreenEnabled', { value: true, configurable: true });
  montar();
  fireEvent.doubleClick(screen.getByRole('button', { name: 'Aumentar zoom' }));
  expect(cheia).not.toHaveBeenCalled();
  fireEvent.doubleClick(screen.getByLabelText('Tela de Rafa'));
  expect(cheia).toHaveBeenCalledTimes(1);
});

test('a dropped watched screen waits on the stage and can be left', async () => {
  const m = model({ streams: [], telaCaiu: { id: 'rafa', nome: 'Rafa' } });
  montar(m, null);
  expect(screen.getByText('A tela de Rafa caiu')).toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: 'Parar de assistir' }));
  expect(m.unwatch).toHaveBeenCalledWith('rafa');
});

test('my own reconnect shows on the stage, over the video or in place of it', () => {
  const { unmount } = montar(model({ state: 'reconnecting' }));
  expect(screen.getByText('Reconectando…')).toBeInTheDocument();
  unmount();
  montar(model({ state: 'reconnecting', streams: [], telaCaiu: { id: 'rafa', nome: 'Rafa' } }), null);
  expect(screen.getByText('Reconectando…')).toBeInTheDocument();
  expect(screen.getByText(/volta sozinha quando a sala reconectar/)).toBeInTheDocument();
});

test('sender minimized the game: the frozen video stays, with the notice over it and the controls free', () => {
  montar(model(), { ...stage, minimizada: true });
  expect(screen.getByLabelText('Tela de Rafa').querySelector('video')).not.toBeNull();
  expect(screen.getByText('Rafa saiu do jogo, volta já')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Tela cheia' })).toBeVisible();
  expect(screen.queryByText(/Abrindo a imagem/)).toBeNull();
});

test('stream started minimized: the notice takes the place of "Abrindo a imagem", also on the compact stage', () => {
  const semImagem = { ...stage, track: undefined, minimizada: true };
  const { unmount } = montar(model(), semImagem);
  expect(screen.getByText('Rafa saiu do jogo, volta já')).toBeInTheDocument();
  expect(screen.queryByText(/Abrindo a imagem/)).toBeNull();
  unmount();
  render(<Palco model={model()} stage={semImagem} reconexao={{ falhas: 0, esgotou: false }} onPick={vi.fn()} onRetry={vi.fn()} compacto />);
  expect(screen.getByText('Rafa saiu do jogo, volta já')).toBeInTheDocument();
});

test('Detalhes da imagem: the i button or key opens the viewer panel with the warning', async () => {
  const detalhesImagem = {
    codec: 'AV1', decodificador: 'libdav1d', placa: false, largura: 1920, altura: 1080, fps: 40, quadrosPerdidos: 12, quadrosDecodificados: 988,
    travadas: 2, travadasS: 1.5, pacotesPerdidos: 0, pacotesRecebidos: 100, jitterMs: 8, mbps: 7.5, bytes: 0, at: 0,
  };
  montar(model({ detalhesImagem }));
  expect(screen.queryByRole('region', { name: 'Detalhes da imagem' })).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'Detalhes da imagem' }));
  expect(screen.getByRole('alert')).toHaveTextContent('decodificando no processador');
  expect(screen.getByText('processador')).toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: 'Fechar detalhes' }));
  expect(screen.queryByRole('region', { name: 'Detalhes da imagem' })).toBeNull();
  fireEvent.keyDown(screen.getByLabelText('Tela de Rafa'), { key: 'i' });
  expect(screen.getByRole('region', { name: 'Detalhes da imagem' })).toBeInTheDocument();
});
