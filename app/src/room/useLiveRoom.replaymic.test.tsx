import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Track } from 'livekit-client';
import { servidorFalso } from '../lib/falso';
import { salvarVoz } from '../lib/voz';
import { useLiveRoom, type Session } from './useLiveRoom';

// Replay records the same microphone the voice publishes (contract with the core: replay_microfone {ativo, dispositivo}).

const mock = vi.hoisted(() => ({
  invoke: vi.fn(async (..._args: unknown[]) => undefined as unknown),
  mic: { label: 'Headset', readyState: 'live' },
  enabled: true,
}));

vi.mock('livekit-client', async (load) => ({
  ...await load<typeof import('livekit-client')>(),
  Room: class {
    state = 'connecting';
    options = {};
    remoteParticipants = new Map();
    localParticipant = {
      identity: 'eu',
      get isMicrophoneEnabled() { return mock.enabled; },
      getTrackPublication: (s: Track.Source) => s === Track.Source.Microphone ? {
        audioTrack: {
          get mediaStreamTrack() { return mock.mic; },
          restartTrack: async () => { mock.mic = { label: 'USB', readyState: 'live' }; },
        },
      } : undefined,
      publishData: async () => undefined, setAttributes: async () => undefined,
      setMicrophoneEnabled: async (on: boolean) => { mock.enabled = on; },
    };
    on() { return this; }
    async connect() { this.state = 'connected'; }
    async disconnect() { this.state = 'disconnected'; }
    async startAudio() {}
  },
}));
vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => true, invoke: mock.invoke }));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }));
vi.mock('../lib/leveza', () => ({ interfaceAtiva: () => true, useInterfaceAtiva: () => true }));
vi.mock('../lib/voz', async (load) => ({ ...await load<typeof import('../lib/voz')>(), aplicarForte: async () => 'ok' }));

const session: Session = {
  servidor: { ...servidorFalso(), token: async () => ({ url: 'ws://localhost', token: 'voice', screen_token: 'screen' }) },
};
const tick = async () => act(async () => { await vi.advanceTimersByTimeAsync(0); });
const replay = () => mock.invoke.mock.calls.filter(([n]) => n === 'replay_microfone').map(([, a]) => a);

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  localStorage.clear();
  salvarVoz({ forte: false });
  mock.mic = { label: 'Headset', readyState: 'live' };
  mock.enabled = true;
});
afterEach(() => vi.useRealTimers());

it('opens with the published track label, closes on mute and before an input change, reopens with the new track', async () => {
  const { result, unmount } = renderHook(() => useLiveRoom(session, 'cs'));
  await tick();
  await tick();
  expect(replay().at(-1)).toEqual({ ativo: true, dispositivo: 'Headset' });

  act(() => result.current.toggleMic());
  await tick();
  expect(replay().at(-1)).toEqual({ ativo: false });
  act(() => result.current.toggleMic());
  await tick();
  expect(replay().at(-1)).toEqual({ ativo: true, dispositivo: 'Headset' });

  mock.invoke.mockClear();
  act(() => salvarVoz({ entrada: 'usb-id' }));
  await tick();
  await tick();
  expect(replay()).toEqual([{ ativo: false }, { ativo: true, dispositivo: 'USB' }]);

  mock.invoke.mockClear();
  unmount();
  await tick();
  expect(replay().at(-1)).toEqual({ ativo: false });
});

it('a lost track closes the replay mic', async () => {
  mock.mic = { label: 'Headset', readyState: 'ended' };
  renderHook(() => useLiveRoom(session, 'cs'));
  await tick();
  await tick();
  expect(replay()).not.toContainEqual(expect.objectContaining({ ativo: true }));
});
