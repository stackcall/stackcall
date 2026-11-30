import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RoomEvent, Track } from 'livekit-client';
import { servidorFalso } from '../lib/falso';
import type { CaptureSource } from '../lib/sidecar';
import type { PresetCard } from '../lib/presets';
import { ATRIBUTO_TELA_MINIMIZADA, useLiveRoom, type Session } from './useLiveRoom';

// Game minimized while streaming (Alt+Tab): the sender mirrors it on its voice participant, viewers wait on the frozen frame.

type TestRoom = {
  state: string;
  remoteParticipants: Map<string, ReturnType<typeof participant>>;
  emit: (event: RoomEvent, ...args: unknown[]) => void;
};

const mock = vi.hoisted(() => ({
  room: null as TestRoom | null,
  stream: null as ((e: { payload: Record<string, unknown> }) => void) | null,
  invoke: vi.fn(async (..._args: unknown[]) => undefined),
  setAttributes: vi.fn(async (_attributes: Record<string, string>) => undefined),
}));

vi.mock('livekit-client', async (load) => ({
  ...await load<typeof import('livekit-client')>(),
  Room: class implements TestRoom {
    state = 'connecting';
    options = {};
    remoteParticipants = new Map();
    handlers = new Map<RoomEvent, (...args: unknown[]) => void>();
    localParticipant = {
      identity: 'host', getTrackPublication: () => undefined,
      publishData: async () => undefined, setAttributes: mock.setAttributes, setMicrophoneEnabled: async () => {},
    };
    constructor() { mock.room = this; }
    on(event: RoomEvent, handler: (...args: unknown[]) => void) { this.handlers.set(event, handler); return this; }
    emit(event: RoomEvent, ...args: unknown[]) { this.handlers.get(event)?.(...args); }
    async connect() { this.state = 'connected'; }
    async disconnect() { this.state = 'disconnected'; }
    async startAudio() {}
  },
}));
vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => true, invoke: mock.invoke }));
vi.mock('@tauri-apps/api/event', () => ({
  listen: async (name: string, f: (e: { payload: Record<string, unknown> }) => void) => {
    if (name === 'stackcall-stream') mock.stream = f;
    return () => {};
  },
}));
vi.mock('../lib/leveza', () => ({ interfaceAtiva: () => true, useInterfaceAtiva: () => true }));

const session: Session = {
  servidor: { ...servidorFalso(), token: async () => ({ url: 'ws://localhost', token: 'voice', screen_token: 'screen' }) },
};
const source = { id: 'hmonitor:1' } as CaptureSource;
const preset = { height: 720, fps: 30, trial: { encoder: 'h264_qsv' }, mbps: { h264: 2 } } as PresetCard;

function participant(identity: string, attributes: Record<string, string> = {}, screen = false) {
  const pub = { source: Track.Source.ScreenShare, trackName: 'screen', setSubscribed: vi.fn(), setEnabled: vi.fn(), setVideoQuality: vi.fn() };
  return {
    identity, name: identity, attributes,
    getTrackPublication: (s: Track.Source) => screen && s === Track.Source.ScreenShare ? pub : undefined,
    trackPublications: new Map(screen ? [['screen', pub]] : []),
    audioTrackPublications: new Map(),
    setVolume: vi.fn(), audioLevel: 0,
  };
}

const tick = async (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const minimizada = () => mock.setAttributes.mock.calls
  .filter(([a]) => ATRIBUTO_TELA_MINIMIZADA in a).map(([a]) => a[ATRIBUTO_TELA_MINIMIZADA]);

describe('streamed game minimized', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
  });
  afterEach(() => vi.useRealTimers());

  it('the sender publishes "1" on its voice participant, clears it on restore and stop, and syncs again on reconnect', async () => {
    const { result, unmount } = renderHook(() => useLiveRoom(session, 'room'));
    await tick(0);
    await act(() => result.current.goLiveNative!(source, preset, 'h264', false));
    const id = (mock.invoke.mock.calls.find(([n]) => n === 'iniciar_transmissao')![1] as { args: { id: string } }).args.id;
    const evento = (payload: Record<string, unknown>) => act(() => mock.stream!({ payload: { id, ...payload } }));

    evento({ event: 'minimized', value: true });
    expect(minimizada()).toEqual(['1']);
    expect(result.current.gameMinimized).toBe(true);
    evento({ event: 'minimized', value: false });
    expect(minimizada()).toEqual(['1', '']);

    evento({ event: 'minimized', value: true });
    act(() => mock.room!.emit(RoomEvent.Reconnected));
    expect(minimizada()).toEqual(['1', '', '1', '1']);

    act(() => result.current.stopLive());
    expect(minimizada()).toEqual(['1', '', '1', '1', '']);
    unmount();
  });

  it('an error in the core clears the attribute', async () => {
    const { result, unmount } = renderHook(() => useLiveRoom(session, 'room'));
    await tick(0);
    await act(() => result.current.goLiveNative!(source, preset, 'h264', false));
    const id = (mock.invoke.mock.calls.find(([n]) => n === 'iniciar_transmissao')![1] as { args: { id: string } }).args.id;
    act(() => mock.stream!({ payload: { id, event: 'minimized', value: true } }));
    act(() => mock.stream!({ payload: { id, event: 'error', reason: 'caiu' } }));
    expect(minimizada()).toEqual(['1', '']);
    unmount();
  });

  it('the viewer keeps the stream, marks it minimized and never falls back to Leve or "falhou" meanwhile', async () => {
    const { result, unmount } = renderHook(() => useLiveRoom(session, 'room'));
    await tick(0);
    const room = mock.room!;
    // Started minimized: the attribute is already there when the screen shows up.
    const voz = participant('remote', { [ATRIBUTO_TELA_MINIMIZADA]: '1' });
    const tela = participant('remote:tela', {}, true);
    act(() => {
      for (const p of [voz, tela]) {
        room.remoteParticipants.set(p.identity, p);
        room.emit(RoomEvent.ParticipantConnected, p);
      }
    });
    act(() => result.current.watch('remote'));
    expect(result.current.streams[0]).toMatchObject({ watching: true, minimizada: true });

    await tick(60_000); // no frame for a minute: still waiting, still Original
    expect(result.current.qualidade?.remote).toBeUndefined();
    expect(result.current.imagemFalhou).toBe(false);

    voz.attributes = {};
    act(() => room.emit(RoomEvent.ParticipantAttributesChanged, { [ATRIBUTO_TELA_MINIMIZADA]: '' }, voz));
    expect(result.current.streams[0].minimizada).toBe(false);
    // Back from minimized with no frame: the usual watch resumes and falls back to Leve.
    await tick(12_000);
    expect(result.current.qualidade?.remote).toBe('leve');
    unmount();
  });
});

describe('game sound unavailable', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
  });
  afterEach(() => vi.useRealTimers());

  it('marks only the active stream, even before it starts, and drops the notice when it ends or another starts', async () => {
    const { result, unmount } = renderHook(() => useLiveRoom(session, 'room'));
    await tick(0);
    let resolver: () => void = () => undefined;
    mock.invoke.mockImplementationOnce(() => new Promise<undefined>((r) => { resolver = () => r(undefined); }));
    const indo = result.current.goLiveNative!(source, preset, 'h264', false); // no act around it: its renders would wait
    await tick(0);
    const id = (mock.invoke.mock.calls.find(([n]) => n === 'iniciar_transmissao')![1] as { args: { id: string } }).args.id;
    act(() => mock.stream!({ payload: { id: 'outra', event: 'audio_unavailable' } }));
    expect(result.current.somJogoIndisponivel).toBeFalsy();
    act(() => mock.stream!({ payload: { id, event: 'audio_unavailable' } })); // before "started"
    expect(result.current.somJogoIndisponivel).toBe(true);
    await act(async () => { resolver(); await indo; });
    expect(result.current.somJogoIndisponivel).toBe(true); // not fatal: the stream stays

    act(() => mock.stream!({ payload: { id, event: 'stopped' } }));
    expect(result.current.somJogoIndisponivel).toBeFalsy();
    await act(() => result.current.goLiveNative!(source, preset, 'h264', false));
    expect(result.current.somJogoIndisponivel).toBeFalsy();
    unmount();
  });
});

describe('stream diagnostic', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
  });
  afterEach(() => vi.useRealTimers());

  const noAr = async () => {
    const hook = renderHook(() => useLiveRoom(session, 'room'));
    await tick(0);
    expect(hook.result.current.diagnosticar).toBeUndefined(); // only while streaming natively
    await act(() => hook.result.current.goLiveNative!(source, preset, 'h264', false));
    const id = (mock.invoke.mock.calls.find(([n]) => n === 'iniciar_transmissao')![1] as { args: { id: string } }).args.id;
    return { ...hook, id };
  };
  const pedidoDe = () => (mock.invoke.mock.calls.filter(([n]) => n === 'diagnosticar_transmissao').at(-1)![1] as { id: string; pedido: string });

  it('asks the core with a fresh request id and resolves with the samples of that request only', async () => {
    const { result, unmount, id } = await noAr();
    const amostras = [{ fps_captura: 60 }, { fps_captura: 59 }];
    const prometido = result.current.diagnosticar!();
    await tick(0);
    const { pedido, id: alvo } = pedidoDe();
    expect(alvo).toBe(id);
    expect(pedido).toMatch(/^[0-9a-f-]{36}$/);
    act(() => mock.stream!({ payload: { id, pedido: 'outro', event: 'diagnostico', amostras: [] } }));
    act(() => mock.stream!({ payload: { id, pedido, event: 'diagnostico', amostras } }));
    await expect(prometido).resolves.toEqual(amostras);
    unmount();
  });

  it('turns the reasons into sentences: busy, ended, unavailable', async () => {
    const { result, unmount, id } = await noAr();
    const ocupado = result.current.diagnosticar!();
    await tick(0);
    act(() => mock.stream!({ payload: { id, pedido: pedidoDe().pedido, event: 'diagnostico_erro', motivo: 'ocupado' } }));
    await expect(ocupado).rejects.toThrow('Já há um diagnóstico em andamento');

    mock.invoke.mockRejectedValueOnce('indisponivel');
    await expect(result.current.diagnosticar!()).rejects.toThrow('não está disponível');

    const fim = result.current.diagnosticar!();
    await tick(0);
    act(() => mock.stream!({ payload: { id, event: 'stopped' } }));
    await expect(fim).rejects.toThrow('terminou antes do fim');
    unmount();
  });
});
