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
const montar = (m = model()) =>
  render(<Palco model={m} stage={stage} reconexao={{ falhas: 0, esgotou: false }} onPick={vi.fn()} onRetry={vi.fn()} />);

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
