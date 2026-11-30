import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { RoomEvent } from 'livekit-client';
import { servidorFalso } from '../lib/falso';
import { useLiveRoom, type Session } from './useLiveRoom';

// The room chat survives a retry (same room, new session): the auto reconnect and "Reconectar" used to wipe it.

const mock = vi.hoisted(() => ({ room: null as null | { remoteParticipants: Map<string, unknown>; emit(e: RoomEvent, ...a: unknown[]): void } }));

vi.mock('livekit-client', async (load) => ({
  ...await load<typeof import('livekit-client')>(),
  Room: class {
    state = 'connecting';
    options = {};
    remoteParticipants = new Map();
    handlers = new Map<RoomEvent, (...args: unknown[]) => void>();
    localParticipant = {
      identity: 'eu', getTrackPublication: () => undefined,
      publishData: async () => undefined, setAttributes: async () => undefined, setMicrophoneEnabled: async () => {},
    };
    constructor() { mock.room = this; }
    on(event: RoomEvent, handler: (...args: unknown[]) => void) { this.handlers.set(event, handler); return this; }
    emit(event: RoomEvent, ...args: unknown[]) { this.handlers.get(event)?.(...args); }
    async connect() { this.state = 'connected'; }
    async disconnect() { this.state = 'disconnected'; }
    async startAudio() {}
  },
}));
vi.mock('../lib/leveza', () => ({ interfaceAtiva: () => true, useInterfaceAtiva: () => true }));

const nova = (): Session => ({
  servidor: { ...servidorFalso(), token: async () => ({ url: 'ws://localhost', token: 'voice', screen_token: 'screen' }) },
});
const tick = async () => act(async () => { await vi.advanceTimersByTimeAsync(0); });

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it('keeps the messages when the room reconnects with a new session', async () => {
  const { result, rerender, unmount } = renderHook(({ s }) => useLiveRoom(s, 'cs'), { initialProps: { s: nova() } });
  await tick();
  const ju = { identity: 'ju', name: 'Ju', attributes: {}, getTrackPublication: () => undefined, audioLevel: 0, setVolume: vi.fn(), trackPublications: new Map(), audioTrackPublications: new Map() };
  act(() => {
    mock.room!.remoteParticipants.set('ju', ju);
    mock.room!.emit(RoomEvent.DataReceived, new TextEncoder().encode(JSON.stringify({ text: 'bora?' })), ju, undefined, 'chat');
  });
  act(() => result.current.sendChat('bora'));
  expect(result.current.chat.map((m) => m.text)).toEqual(['bora?', 'bora']);

  rerender({ s: nova() }); // what LiveRoom does on every retry (Room.tsx: tentativa)
  await tick();
  expect(result.current.chat.map((m) => m.text)).toEqual(['bora?', 'bora']);
  unmount();
});
