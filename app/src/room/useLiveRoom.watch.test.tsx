import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DisconnectReason, RoomEvent, Track } from 'livekit-client';
import { servidorFalso } from '../lib/falso';
import type { CaptureSource } from '../lib/sidecar';
import type { PresetCard } from '../lib/presets';
import { WATCH_ATTRIBUTE, WATCH_EXPIRY_MS, WATCH_GRACE_MS, WATCH_HEARTBEAT_MS, WATCH_TOPIC } from './screenAudience';
import { useLiveRoom, type Session } from './useLiveRoom';
import { VOLTA_TELA_MS } from './reconexao';

type TestParticipant = ReturnType<typeof participant>;
type TestRoom = {
  remoteParticipants: Map<string, TestParticipant>;
  emit: (event: RoomEvent, ...args: unknown[]) => void;
};

const mock = vi.hoisted(() => ({
  room: null as TestRoom | null,
  invoke: vi.fn(async (..._args: unknown[]) => undefined),
  publishData: vi.fn(async (_data: Uint8Array, _options: { reliable: boolean; topic: string }) => undefined),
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
      publishData: mock.publishData, setAttributes: mock.setAttributes, setMicrophoneEnabled: async () => {},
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
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }));
vi.mock('../lib/leveza', () => ({ interfaceAtiva: () => true, useInterfaceAtiva: () => true }));

const session: Session = {
  servidor: { ...servidorFalso(), token: async () => ({ url: 'ws://localhost', token: 'voice', screen_token: 'screen' }) },
};
const source = { id: 'hmonitor:1' } as CaptureSource;
const preset = { height: 720, fps: 30, trial: { encoder: 'h264_qsv' }, mbps: { h264: 2 } } as PresetCard;

function participant(identity: string, upgraded: boolean, screen = false) {
  const pub = { source: Track.Source.ScreenShare, setSubscribed: vi.fn(), setEnabled: vi.fn() };
  return {
    identity, attributes: upgraded ? { [WATCH_ATTRIBUTE]: 'assistindo' } : {},
    getTrackPublication: (source: Track.Source) => screen && source === Track.Source.ScreenShare ? pub : undefined,
    trackPublications: new Map(screen ? [['screen', pub]] : []),
    audioTrackPublications: new Map(),
    setVolume: vi.fn(), audioLevel: 0,
  };
}

const tick = async (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const pauseCalls = () => mock.invoke.mock.calls.filter(([name]) => name === 'mudar_pausa_transmissao')
  .map(([, args]) => (args as { paused: boolean }).paused);
const watchPackets = () => mock.publishData.mock.calls.filter(([, opts]) => opts.topic === WATCH_TOPIC)
  .map(([data, opts]) => ({ ...JSON.parse(new TextDecoder().decode(data)), reliable: opts.reliable }));

describe('LiveKit screen watching in the room', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
  });
  afterEach(() => vi.useRealTimers());

  it('signals presence changes after voice and screen events', async () => {
    const changed = vi.fn();
    const { unmount } = renderHook(() => useLiveRoom(session, 'room', changed));
    await tick(0);
    expect(changed).toHaveBeenCalledTimes(1);
    const room = mock.room!;
    const remote = participant('remote', true);
    const screen = { source: Track.Source.ScreenShare };
    act(() => {
      room.remoteParticipants.set(remote.identity, remote);
      room.emit(RoomEvent.ParticipantConnected, remote);
      room.emit(RoomEvent.TrackPublished, screen, remote);
      room.emit(RoomEvent.TrackUnpublished, screen, remote);
      room.remoteParticipants.delete(remote.identity);
      room.emit(RoomEvent.ParticipantDisconnected, remote);
    });
    expect(changed).toHaveBeenCalledTimes(5);
    unmount();
    await tick(0);
    expect(changed).toHaveBeenCalledTimes(6);
  });

  it('pauses with an idle capable participant, resumes on watch and protects an old app', async () => {
    const { result, unmount } = renderHook(() => useLiveRoom(session, 'room'));
    await tick(0);
    expect(mock.setAttributes).toHaveBeenCalledWith({ [WATCH_ATTRIBUTE]: 'assistindo' });
    const room = mock.room!;
    const viewer = participant('viewer', true);
    const add = (p: TestParticipant) => {
      room.remoteParticipants.set(p.identity, p);
      room.emit(RoomEvent.ParticipantConnected, p);
    };
    act(() => add(viewer));
    await act(() => result.current.goLiveNative!(source, preset, 'h264', false));
    await tick(WATCH_GRACE_MS - 1);
    expect(pauseCalls()).toEqual([]);
    await tick(1);
    expect(pauseCalls()).toEqual([true]);

    await act(async () => room.emit(RoomEvent.DataReceived,
      new TextEncoder().encode(JSON.stringify({ screen: 'host:tela', watching: true })),
      viewer, undefined, WATCH_TOPIC));
    expect(pauseCalls()).toEqual([true, false]);
    await tick(WATCH_EXPIRY_MS + WATCH_GRACE_MS);
    expect(pauseCalls()).toEqual([true, false, true]);

    await act(async () => add(participant('old-app', false)));
    expect(pauseCalls()).toEqual([true, false, true, false]);
    await tick(WATCH_GRACE_MS);
    expect(pauseCalls()).toHaveLength(4);
    unmount();
  });

  it('announces the screen identity, refreshes every 20 seconds and sends stop', async () => {
    const { result, unmount } = renderHook(() => useLiveRoom(session, 'room'));
    await tick(0);
    const room = mock.room!;
    const screen = participant('remote:tela', false, true);
    act(() => {
      room.remoteParticipants.set(screen.identity, screen);
      room.emit(RoomEvent.ParticipantConnected, screen);
    });
    act(() => result.current.watch('remote'));
    const watching = { screen: 'remote:tela', watching: true, reliable: true };
    expect(watchPackets()).toEqual([watching]);
    await tick(WATCH_HEARTBEAT_MS);
    expect(watchPackets()).toEqual([watching, watching]);
    act(() => result.current.unwatch('remote'));
    expect(watchPackets()).toEqual([watching, watching, { ...watching, watching: false }]);
    unmount();
  });
  it('resets received bitrate when switching screens and ignores a late report', async () => {
    const { result, unmount } = renderHook(() => useLiveRoom(session, 'room'));
    await tick(0);
    const watch = (id: string, bytes: number) => {
      const p = participant(id + ':tela', true, true);
      const report = new Map([['v', { type: 'inbound-rtp', kind: 'video', frameHeight: 1080, framesPerSecond: 60, bytesReceived: bytes }]]);
      const getRTCStatsReport = vi.fn(async () => report);
      Object.assign(p.trackPublications.get('screen')!, { videoTrack: { getRTCStatsReport } });
      mock.room!.remoteParticipants.set(p.identity, p);
      act(() => result.current.watch(id));
      return getRTCStatsReport;
    };
    const first = watch('first', 10);
    await tick(2000);
    expect(result.current.stageStats).toMatchObject({ height: 1080, fps: 60, mbps: null });
    first.mockImplementationOnce(async () => {
      await new Promise(r => setTimeout(r, 3000));
      return new Map();
    });
    await tick(2000);
    watch('second', 500000);
    expect(result.current.stageStats).toBeNull();
    await tick(4000);
    expect(result.current.stageStats).toMatchObject({ height: 1080, mbps: null });
    unmount();
  });

  it('keeps every remote grid screen active, including new shares, then releases them', async () => {
    const { result, unmount } = renderHook(() => useLiveRoom(session, 'room'));
    await tick(0);
    const room = mock.room!;
    const share = (id: string) => {
      const p = participant(id, true, true);
      act(() => {
        room.remoteParticipants.set(id, p);
        room.emit(RoomEvent.TrackPublished, p.trackPublications.get('screen'), p);
      });
      return p.trackPublications.get('screen')!;
    };
    share('host:tela');
    share('one:tela');
    share('two:tela');
    act(() => result.current.assistirTodas!(true));
    expect(watchPackets().map(p => p.screen)).toEqual(['one:tela', 'two:tela']);
    expect(share('three:tela').setSubscribed).toHaveBeenCalledWith(true);
    await tick(WATCH_HEARTBEAT_MS);
    expect(watchPackets().slice(-3).map(p => p.screen)).toEqual(['one:tela', 'two:tela', 'three:tela']);
    act(() => result.current.assistirTodas!(false));
    expect(watchPackets().slice(-3).map(p => p.watching)).toEqual([false, false, false]);
    unmount();
  });

  it('downloads only the selected game audio in the grid and restores the original on exit', async () => {
    const { result, unmount } = renderHook(() => useLiveRoom(session, 'room'));
    await tick(0);
    const room = mock.room!;
    const share = (identity: string) => {
      const p = participant(identity, true, true);
      const audio = { source: Track.Source.ScreenShareAudio, setSubscribed: vi.fn(), setEnabled: vi.fn() };
      p.trackPublications.set('sound', audio);
      act(() => {
        room.remoteParticipants.set(identity, p);
        room.emit(RoomEvent.TrackPublished, p.trackPublications.get('screen'), p);
        room.emit(RoomEvent.TrackPublished, audio, p);
      });
      return audio.setSubscribed;
    };
    const first = share('one:tela');
    const second = share('two:tela');
    act(() => result.current.watch('one'));
    act(() => result.current.assistirTodas!(true));
    act(() => result.current.setSomTela!('two'));
    expect(first).toHaveBeenLastCalledWith(false);
    expect(second).toHaveBeenLastCalledWith(true);
    expect(share('three:tela')).not.toHaveBeenCalledWith(true);
    act(() => result.current.assistirTodas!(false));
    expect(first).toHaveBeenLastCalledWith(true);
    expect(second).toHaveBeenLastCalledWith(false);
    unmount();
  });

  describe('watched screen that drops', () => {
    const montar = async () => {
      const hook = renderHook(() => useLiveRoom(session, 'room'));
      await tick(0);
      const room = mock.room!;
      const entra = () => {
        const s = participant('remote:tela', false, true);
        act(() => {
          room.remoteParticipants.set(s.identity, s);
          room.emit(RoomEvent.ParticipantConnected, s);
          room.emit(RoomEvent.TrackPublished, s.getTrackPublication(Track.Source.ScreenShare), s);
        });
        return s.getTrackPublication(Track.Source.ScreenShare)!;
      };
      // LiveKit unpublishes the tracks, then removes the participant (handleParticipantDisconnected).
      const sai = (reason?: DisconnectReason) => act(() => {
        const s = room.remoteParticipants.get('remote:tela')!;
        room.remoteParticipants.delete(s.identity);
        room.emit(RoomEvent.TrackUnpublished, s.getTrackPublication(Track.Source.ScreenShare), s);
        room.emit(RoomEvent.ParticipantDisconnected, s, reason);
      });
      entra();
      act(() => hook.result.current.watch('remote'));
      return { ...hook, entra, sai };
    };

    it('keeps watching through a drop and plays the screen again when it comes back', async () => {
      const { result, unmount, entra, sai } = await montar();
      sai(); // the sender's network, or my own full reconnect: no final reason
      expect(result.current.telaCaiu).toEqual({ id: 'remote', nome: 'remote' });
      await tick(VOLTA_TELA_MS - 2000);
      const volta = entra();
      expect(volta.setSubscribed).toHaveBeenLastCalledWith(true);
      expect(result.current.telaCaiu).toBeNull();
      expect(result.current.streams[0]?.watching).toBe(true);
      // The gap is not a codec failure: no switch to Leve.
      expect(result.current.qualidade?.remote).toBeUndefined();
      await tick(VOLTA_TELA_MS);
      expect(result.current.streams[0]?.watching).toBe(true);
      unmount();
    });

    it('stops watching when the sender ends the stream', async () => {
      const { result, unmount, entra, sai } = await montar();
      sai(DisconnectReason.CLIENT_INITIATED);
      expect(result.current.telaCaiu).toBeNull();
      const nova = entra();
      expect(nova.setSubscribed).not.toHaveBeenCalledWith(true);
      unmount();
    });

    it('gives up waiting after a while', async () => {
      const { result, unmount, entra, sai } = await montar();
      sai();
      await tick(VOLTA_TELA_MS);
      expect(result.current.telaCaiu).toBeNull();
      const nova = entra();
      expect(nova.setSubscribed).not.toHaveBeenCalledWith(true);
      unmount();
    });
  });
});
