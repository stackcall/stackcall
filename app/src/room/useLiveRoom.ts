import { useCallback, useEffect, useRef, useState } from 'react';
import { lerDetalhes, type DetalhesImagem } from '../lib/detalhesImagem';
import { SEM_RESPOSTA, textoMotivo, type AmostraDiagnostico } from '../lib/diagnostico';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import {
  AudioPresets, Participant, RemoteParticipant, RemoteTrackPublication, Room, RoomEvent, Track, VideoQuality,
  type DisconnectReason,
} from 'livekit-client';
import { ATRIBUTO_REPLAY, FAIXA_LEVE, replay as nucleoReplay, TOPICO_TELA_LEVE } from '../lib/nucleo';
import { lerPreferencias, salvarPreferencias } from '../lib/preferencias';
import { tocarSom } from '../lib/sons';
import { ATRIBUTO_OUVE, ATRIBUTO_REDE, ouveLista, quemRecebe, redeDe } from './sala05';
import { interfaceAtiva, useInterfaceAtiva } from '../lib/leveza';
import { lerAmostra, linhaAssistir, type Amostra } from '../lib/qualidadeRecebida';
import { ehCelular } from '../lib/ambiente';
import { decodifica, vigiar } from './vigia';
import { telaPodeVoltar, VOLTA_TELA_MS } from './reconexao';
import type { Servidor } from '../lib/servidor';
import { resolutionOf, type Codec, type Preset } from '../lib/presets';
import { setTransmissionPaused, stopTransmission, type StreamEvent } from '../lib/sidecar';
import { AVISO_FORTE, aoMudarVoz, aplicarForte, capturaDe, lerVoz, salvarVoz } from '../lib/voz';
import { horaDe, type ChatMessage, type Person, type RoomActions, type RoomModel, type Stream } from './model';
import {
  ScreenAudience, supportsWatching, WATCH_ATTRIBUTE, WATCH_GRACE_MS, WATCH_HEARTBEAT_MS, WATCH_RESOURCE, WATCH_TOPIC,
} from './screenAudience';

export type Session = { servidor: Servidor };

const SCREEN = [Track.Source.ScreenShare, Track.Source.ScreenShareAudio];
const SCREEN_SUFFIX = ':tela';
const screenParticipant = (identity: string) => identity.endsWith(SCREEN_SUFFIX);
const screenOwner = (identity: string) => screenParticipant(identity) ? identity.slice(0, -SCREEN_SUFFIX.length) : identity;
/** On the sender's VOICE participant: "1" while the streamed game is minimized (the core resends the last frame). */
export const ATRIBUTO_TELA_MINIMIZADA = 'stackcall.tela-minimizada';
const streamInfo = (preset: Preset, codec: Codec) =>
  `${preset.height === 2160 ? '4K' : `${preset.height}P`}${preset.fps} · ${codec === 'av1' ? 'AV1' : 'H.264'}`;
const encoder = new TextEncoder();
/**
 * A native screen publishes "screen" and, while someone asks for it, "screen-low" (720p30), both as
 * ScreenShare. The one to show: the light one when asked and present, else the main one.
 */
const telaQuer = (p: Participant, leve: boolean) => {
  const videos = [...p.trackPublications.values()].filter((t) => t.source === Track.Source.ScreenShare);
  return (leve && videos.find((t) => t.trackName === FAIXA_LEVE)) || videos.find((t) => t.trackName !== FAIXA_LEVE) || videos[0];
};
const decoder = new TextDecoder();
const SEM_ORIGINAL = 'Este aparelho não abre o Original desta tela. Você recebe a Leve 720p, que abre em todos.';
const MAX_CHAT = 200;
type NativeStream = { id: string; info: string; ready: boolean; pauseRequested: boolean; paused: boolean; minimized?: boolean; semSomJogo?: boolean };
/** Hidden this long (game on top, tray, minimized): stop receiving the watched screen. */
export const VIDEO_OCULTO_MS = 10_000;
const MIC_ERROR = 'Microfone indisponível. Confira se ele está conectado e escolhido em Configurações › Voz e rede.';
export const MIC_BLOQUEADO = 'O Windows está bloqueando o microfone para apps. Ligue "Permitir que aplicativos da área de trabalho acessem o microfone" e tente de novo.';
// The app grants its own WebView2 prompt, so NotAllowedError means Windows' privacy switch.
const erroMic = (e: unknown) => ((e as DOMException)?.name === 'NotAllowedError' ? MIC_BLOQUEADO : MIC_ERROR);
/** Disconnects that a retry would only repeat: same account elsewhere, removed, room gone. */
const FIM: Partial<Record<number, string>> = {
  2: 'Você entrou nesta sala por outro aparelho.',
  4: 'Você foi tirado da sala.',
  5: 'A sala foi apagada.',
};

export function useLiveRoom(session: Session, roomId: string, onPresenceChange?: () => void): RoomModel & RoomActions {
  const roomRef = useRef<Room | null>(null);
  const [, setTick] = useState(0);
  const rerender = useCallback(() => setTick((t) => t + 1), []);
  const [state, setState] = useState<RoomModel['state']>('connecting');
  const [error, setError] = useState<string>();
  const [autoRetry, setAutoRetry] = useState(true);
  const [micError, setMicError] = useState<string>();
  const [streamError, setStreamError] = useState<string>();
  const [chat, setChat] = useState<ChatMessage[]>([]);
  const ativa = useInterfaceAtiva();
  const [ping, setPing] = useState<number | null>(null);
  const [detalhesImagem, setDetalhesImagem] = useState<DetalhesImagem | null>(null);
  const [deafened, setDeafened] = useState(false);
  const [micVersao, setMicVersao] = useState(0);
  const deafRef = useRef(false);
  const micBeforeDeafen = useRef(true);
  const volumes = useRef(new Map<string, number>());
  const legacyWatchers = useRef(new Map<string, string>());
  const audience = useRef(new ScreenAudience());
  const watchingRef = useRef<string | null>(null);
  const gridRef = useRef(false);
  const announcedScreens = useRef(new Set<string>());
  const watchedVideoEnabled = useRef(true);
  const checkPauseRef = useRef<(() => void) | null>(null);
  const live = useRef<{ track: MediaStreamTrack; info: string } | null>(null);
  const native = useRef<NativeStream | null>(null);
  const redeRuimRef = useRef(lerPreferencias().redeRuim);
  const qualidadeRef = useRef<Record<string, 'original' | 'leve'>>({});
  const somTelaRef = useRef<string | null>(null);
  const nomeVendo = useRef<string | null>(null);
  const publicarOuveRef = useRef<() => void>(() => undefined);
  const publicarMinimizadaRef = useRef<(forcar?: boolean) => void>(() => undefined);
  const diagnosticos = useRef(new Map<string, { ok(a: AmostraDiagnostico[]): void; erro(motivo: string): void }>());
  /** The sender of this screen says its game is minimized: the frozen last frame is expected, not a failure. */
  const telaMinimizada = (owner: string) => roomRef.current?.remoteParticipants.get(owner)?.attributes?.[ATRIBUTO_TELA_MINIMIZADA] === '1';
  /** Video may come in: window visible and bad internet mode off. */
  const videoPermitido = () => watchedVideoEnabled.current && !redeRuimRef.current;
  // Subscribe to the one screen track to show (light or main) and drop the other.
  const escolherFaixa = (p: RemoteParticipant, on: boolean) => {
    const escolha = qualidadeRef.current[screenOwner(p.identity)];
    const leve = escolha === 'leve';
    const quer = telaQuer(p, leve);
    p.trackPublications.forEach((pub) => {
      if (pub.source !== Track.Source.ScreenShare) return;
      const sim = on && pub === quer;
      if (pub.isDesired !== sim) pub.setSubscribed(sim);
      if (sim) {
        pub.setEnabled(videoPermitido());
        // Browser screens have no "screen-low": the SFU low layer is the light one there.
        if (escolha && !screenParticipant(p.identity)) pub.setVideoQuality(leve ? VideoQuality.LOW : VideoQuality.HIGH);
      }
    });
  };
  const assistindo = (owner: string) => gridRef.current || watchingRef.current === owner;
  const screenAudio = (owner: string) => (gridRef.current ? somTelaRef.current : watchingRef.current) === owner;
  const pedirLeve = (owner: string, assistir: boolean) => {
    void roomRef.current?.localParticipant.publishData(encoder.encode(JSON.stringify({ tela: owner + SCREEN_SUFFIX, assistir })),
      { reliable: true, topic: TOPICO_TELA_LEVE }).catch(() => undefined);
  };
  // Watched screen without a frame yet: since when (see vigia.ts), and what the person is told.
  const esperaRef = useRef<number | null>(null);
  const [imagemFalhou, setImagemFalhou] = useState(false);
  const [avisoImagem, setAvisoImagem] = useState<string | null>(null);
  const originalAbre = (owner: string) => {
    const p = roomRef.current?.remoteParticipants.get(owner + SCREEN_SUFFIX) ?? roomRef.current?.remoteParticipants.get(owner);
    return decodifica(p && telaQuer(p, false)?.mimeType);
  };
  const trocarQualidade = (ownerId: string, q: 'original' | 'leve') => {
    qualidadeRef.current = { ...qualidadeRef.current, [ownerId]: q };
    // Native screens: ask the sender's core for "screen-low", then switch when it appears (TrackPublished).
    if (roomRef.current?.remoteParticipants.has(ownerId + SCREEN_SUFFIX) && assistindo(ownerId)) {
      pedirLeve(ownerId, q === 'leve');
    }
    for (const identity of [ownerId, ownerId + SCREEN_SUFFIX]) {
      const p = roomRef.current?.remoteParticipants.get(identity);
      if (p && assistindo(ownerId)) escolherFaixa(p, true);
    }
    if (watchingRef.current === ownerId) esperaRef.current = performance.now();
    setImagemFalhou(false);
    rerender();
  };

  const applyVolume = (p: RemoteParticipant) => {
    const v = deafRef.current ? 0 : volumes.current.get(screenOwner(p.identity)) ?? 1;
    p.setVolume(v, Track.Source.Microphone);
    // Grid: only the marked screen plays its sound.
    p.setVolume(somTelaRef.current && somTelaRef.current !== screenOwner(p.identity) ? 0 : v, Track.Source.ScreenShareAudio);
  };

  const sendWatch = (room: Room, target: string | null, to?: string[]) =>
    room.localParticipant
      .publishData(encoder.encode(JSON.stringify({ target })), { reliable: true, topic: 'watch', destinationIdentities: to })
      .catch(() => undefined);

  const announceWatch = (room: Room, repeat = false) => {
    if (roomRef.current !== room || room.state !== 'connected') return;
    const screens = new Set<string>();
    if (videoPermitido()) {
      const owner = watchingRef.current;
      if (gridRef.current) {
        for (const p of room.remoteParticipants.values()) {
          if (screenOwner(p.identity) !== room.localParticipant.identity && p.getTrackPublication(Track.Source.ScreenShare)) {
            screens.add(p.identity);
          }
        }
      } else if (owner) {
        const screen = [owner + SCREEN_SUFFIX, owner].find((id) =>
          room.remoteParticipants.get(id)?.getTrackPublication(Track.Source.ScreenShare));
        if (screen) screens.add(screen);
      }
    }
    const previous = announcedScreens.current;
    const send = (screen: string, watching: boolean) => {
      void room.localParticipant.publishData(encoder.encode(JSON.stringify({ screen, watching })),
        { reliable: true, topic: WATCH_TOPIC }).catch(() => undefined);
    };
    for (const screen of previous) if (!screens.has(screen)) send(screen, false);
    for (const screen of screens) if (repeat || !previous.has(screen)) send(screen, true);
    announcedScreens.current = screens;
    if (previous.size !== screens.size || [...screens].some((s) => !previous.has(s))) rerender();
  };

  useEffect(() => {
    if (!isTauri()) return;
    const unsubscribe = listen<StreamEvent>('stackcall-stream', ({ payload }) => {
      const current = native.current;
      if (current?.id !== payload.id) return;
      if (payload.event === 'diagnostico' || payload.event === 'diagnostico_erro') {
        const espera = payload.pedido ? diagnosticos.current.get(payload.pedido) : undefined;
        if (!espera) return;
        if (payload.event === 'diagnostico') espera.ok(payload.amostras ?? []);
        else espera.erro(textoMotivo(payload.motivo ?? ''));
      } else if (payload.event === 'error' || payload.event === 'stopped') {
        for (const espera of [...diagnosticos.current.values()]) espera.erro(textoMotivo('encerrado'));
        native.current = null;
        onPresenceChange?.();
        if (payload.event === 'error') setStreamError(payload.reason ?? 'O núcleo de transmissão foi encerrado.');
        publicarMinimizadaRef.current();
        rerender();
      } else if (payload.event === 'pause_changed' && typeof payload.paused === 'boolean') {
        current.paused = payload.paused;
        rerender();
      } else if (payload.event === 'minimized' && typeof payload.value === 'boolean') {
        current.minimized = payload.value;
        publicarMinimizadaRef.current();
        rerender();
      } else if (payload.event === 'audio_unavailable') {
        // Lives on this stream only: a new or stopped stream drops it (native.current changes).
        current.semSomJogo = true;
        rerender();
      }
    });
    return () => { void unsubscribe.then((unlisten) => unlisten()); };
  }, [rerender, onPresenceChange]);

  useEffect(() => {
    const room = new Room({
      webAudioMix: true, // lets per-person gain go above 100%
      adaptiveStream: true,
      dynacast: true,
      audioCaptureDefaults: capturaDe(lerVoz()),
      audioOutput: lerVoz().saida ? { deviceId: lerVoz().saida } : undefined,
      // Opus 48 kbps with DTX (silence costs nothing) and RED (redundancy against packet loss).
      publishDefaults: { audioPreset: AudioPresets.music, dtx: true, red: true },
    });
    roomRef.current = room;
    let closed = false;
    let falando = '';
    let minimizadaPublicada = '';
    let conectadoEm = Infinity;
    const audioElements = new Set<HTMLMediaElement>();
    setState('connecting');
    setError(undefined);
    setAutoRetry(true);
    setStreamError(undefined);
    // The chat stays across retries (same room, new session); another room remounts LiveRoom (key).
    legacyWatchers.current.clear();
    const viewers = new ScreenAudience();
    audience.current = viewers;
    // watchingRef survives a retry (same room, new Room): the screen plays again once it is back.
    announcedScreens.current.clear();
    watchedVideoEnabled.current = interfaceAtiva();

    let emptySince: number | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let retryControl: ReturnType<typeof setTimeout> | undefined;
    let pendingControl = Promise.resolve();
    // Serialize control so a pause already in transit cannot arrive after its resume.
    const requestPause = (stream: NativeStream, paused: boolean) => {
      if (stream.pauseRequested === paused) return;
      stream.pauseRequested = paused;
      pendingControl = pendingControl.then(async () => {
        if (closed || native.current !== stream || stream.pauseRequested !== paused) return;
        await setTransmissionPaused(stream.id, paused);
      }).catch(() => {
        if (!closed && native.current === stream && stream.pauseRequested === paused) {
          stream.pauseRequested = !paused;
          clearTimeout(retryControl);
          retryControl = setTimeout(checkPause, 1000);
        }
      });
    };
    const checkPause = () => {
      clearTimeout(timer);
      if (closed) return;
      const stream = native.current;
      const now = performance.now();
      if (viewers.expire(now)) rerender();
      let next = viewers.nextExpiry();
      const canPause = stream?.ready && room.state === 'connected' &&
        viewers.canPause(room.localParticipant.identity + SCREEN_SUFFIX, [...room.remoteParticipants.values()].filter((p) =>
          !screenParticipant(p.identity)));
      if (!canPause || !stream) {
        emptySince = null;
        if (stream?.ready) requestPause(stream, false);
      } else {
        emptySince ??= now;
        const pauseAt = emptySince + WATCH_GRACE_MS;
        if (pauseAt > now) next = Math.min(next, pauseAt);
        else requestPause(stream, true);
      }
      if (Number.isFinite(next)) timer = setTimeout(checkPause, next - now);
    };
    checkPauseRef.current = checkPause;
    const heartbeat = setInterval(() => announceWatch(room, true), WATCH_HEARTBEAT_MS);
    const advertise = () => {
      void room.localParticipant.setAttributes({ [WATCH_ATTRIBUTE]: WATCH_RESOURCE }).catch(() => undefined);
    };

    // Voice and cameras subscribe at once; a screen only after "Assistir", to save bandwidth.
    const subscribeDefault = (pub: RemoteTrackPublication, p: RemoteParticipant) => {
      const owner = screenOwner(p.identity);
      const ownScreen = screenParticipant(p.identity) && owner === room.localParticipant.identity;
      if (ownScreen) {
        if (pub.source === Track.Source.ScreenShare && pub.trackName !== FAIXA_LEVE) pub.setSubscribed(true);
      } else if (pub.source === Track.Source.ScreenShare) {
        if (gridRef.current || watchingRef.current === owner) escolherFaixa(p, true);
      } else if (!SCREEN.includes(pub.source) || screenAudio(owner)) {
        pub.setSubscribed(true);
      }
    };

    const clearWatch = (owner: string) => {
      if (closed || watchingRef.current !== owner) return;
      watchingRef.current = null;
      setDetalhesImagem(null);
      void sendWatch(room, null);
      announceWatch(room);
      rerender();
    };
    const temTela = (owner: string) => [owner + SCREEN_SUFFIX, owner].some((id) =>
      room.remoteParticipants.get(id)?.getTrackPublication(Track.Source.ScreenShare));
    // The watched screen went away. A drop (sender's network, my full reconnect) keeps the watch for
    // VOLTA_TELA_MS; a final leave ends it now.
    let voltaTimer: ReturnType<typeof setTimeout> | undefined;
    const telaSumiu = (owner: string, reason?: DisconnectReason) => {
      if (closed || watchingRef.current !== owner || temTela(owner)) return;
      if (!telaPodeVoltar(reason)) return clearWatch(owner);
      esperaRef.current = null; // no frame is due while it is gone: the gap must not end in Leve or "falhou"
      clearTimeout(voltaTimer);
      voltaTimer = setTimeout(() => { if (!temTela(owner)) clearWatch(owner); }, VOLTA_TELA_MS);
      rerender();
    };
    const telaVoltou = (owner: string) => {
      clearTimeout(voltaTimer);
      esperaRef.current = performance.now();
      if (qualidadeRef.current[owner] === 'leve') pedirLeve(owner, true);
    };

    room
      .on(RoomEvent.TrackPublished, (pub, p) => {
        subscribeDefault(pub, p);
        const owner = screenOwner(p.identity);
        if (pub.source === Track.Source.ScreenShare && pub.trackName !== FAIXA_LEVE && watchingRef.current === owner) telaVoltou(owner);
        if (pub.source === Track.Source.ScreenShare) {
          announceWatch(room);
          if (!closed) onPresenceChange?.();
        }
        rerender();
      })
      .on(RoomEvent.TrackUnpublished, (pub, p) => {
        // The light track went away (nobody asks for it any more): back to the main one.
        if (pub.trackName === FAIXA_LEVE) {
          if (gridRef.current || watchingRef.current === screenOwner(p.identity)) escolherFaixa(p, true);
        } else if (pub.source === Track.Source.ScreenShare) {
          // Still in the room: the sender stopped this screen. Leaving: ParticipantDisconnected decides.
          if (room.remoteParticipants.get(p.identity) === p) clearWatch(screenOwner(p.identity));
          announceWatch(room);
          if (!closed) onPresenceChange?.();
        }
        rerender();
      })
      .on(RoomEvent.TrackSubscribed, (track) => {
        if (track.kind === Track.Kind.Audio) {
          const el = track.attach();
          audioElements.add(el);
          document.body.appendChild(el);
        }
        rerender();
      })
      .on(RoomEvent.TrackUnsubscribed, (track) => {
        for (const el of track.detach()) {
          audioElements.delete(el);
          el.remove();
        }
        rerender();
      })
      .on(RoomEvent.ParticipantConnected, (p) => {
        if (closed) return;
        onPresenceChange?.();
        if (!screenParticipant(p.identity)) {
          somEntrada('entrou');
          publicarOuve();
        }
        applyVolume(p);
        const mine = watchingRef.current;
        if (mine && !screenParticipant(p.identity)) void sendWatch(room, mine, [p.identity]);
        checkPause();
        rerender();
      })
      .on(RoomEvent.ParticipantActive, (p) => {
        if (!screenParticipant(p.identity)) announceWatch(room, true);
      })
      .on(RoomEvent.ParticipantAttributesChanged, (changed, p) => {
        if (closed) return;
        if (supportsWatching(p.attributes) && legacyWatchers.current.delete(p.identity)) rerender();
        else if (ATRIBUTO_OUVE in changed || ATRIBUTO_REPLAY in changed || ATRIBUTO_REDE in changed) rerender();
        if (ATRIBUTO_TELA_MINIMIZADA in changed) {
          // Minimized or back: the wait for a frame starts over (no Leve, no "falhou" for the frozen game).
          if (esperaRef.current !== null) esperaRef.current = performance.now();
          rerender();
        }
        checkPause();
      })
      .on(RoomEvent.ParticipantDisconnected, (p, reason?: DisconnectReason) => {
        if (closed) return;
        onPresenceChange?.();
        if (!screenParticipant(p.identity)) {
          somEntrada('saiu');
          publicarOuve();
        }
        legacyWatchers.current.delete(p.identity);
        viewers.leave(p.identity);
        if (gridRef.current) announceWatch(room);
        if (screenParticipant(p.identity) || !room.remoteParticipants.has(p.identity + SCREEN_SUFFIX)) {
          telaSumiu(screenOwner(p.identity), reason);
        }
        checkPause();
        rerender();
      })
      .on(RoomEvent.DataReceived, (payload, participant, _kind, topic) => {
        if (closed || !participant || screenParticipant(participant.identity) ||
            !room.remoteParticipants.has(participant.identity)) return;
        let msg: { text?: unknown; target?: unknown; screen?: unknown; watching?: unknown; tela?: unknown; assistir?: unknown } | null;
        try {
          msg = JSON.parse(decoder.decode(payload));
        } catch {
          return;
        }
        if (!msg) return;
        if (topic === 'chat' && typeof msg.text === 'string' && msg.text.trim()) {
          const text = msg.text.slice(0, 2000);
          const who = participant.name || participant.identity;
          setChat((c) => [...c.slice(-MAX_CHAT + 1), { id: crypto.randomUUID(), who, hora: horaDe(new Date()), text, mine: false }]);
        } else if (topic === TOPICO_TELA_LEVE && typeof msg.tela === 'string' && typeof msg.assistir === 'boolean') {
          // Someone asks for my light track: the core encodes it while at least one asks (docs/api-v05-app.md).
          const n = native.current;
          if (n?.ready && msg.tela === room.localParticipant.identity + SCREEN_SUFFIX) {
            void invoke('mudar_faixa_leve', { id: n.id, participante: participant.identity, assistir: msg.assistir }).catch(() => undefined);
          }
        } else if (topic === WATCH_TOPIC && typeof msg.screen === 'string' && typeof msg.watching === 'boolean') {
          // Only remember actual participants, including my sidecar before its publication arrives.
          if (msg.watching && msg.screen !== room.localParticipant.identity + SCREEN_SUFFIX &&
              msg.screen !== room.localParticipant.identity && !room.remoteParticipants.has(msg.screen)) return;
          if (viewers.announce(participant.identity, msg.screen, msg.watching, performance.now())) rerender();
          checkPause();
        } else if (topic === 'watch' && !supportsWatching(participant.attributes)) {
          if (typeof msg.target === 'string') legacyWatchers.current.set(participant.identity, msg.target);
          else legacyWatchers.current.delete(participant.identity);
          rerender();
        }
      })
      // Re-render only when who is speaking changes; the meters read the level themselves.
      // Nothing to draw while hidden; showing the window re-renders once (useInterfaceAtiva).
      .on(RoomEvent.ActiveSpeakersChanged, (speakers) => {
        const ids = speakers.map((p) => p.identity).sort().join(' ');
        if (ids === falando || !interfaceAtiva()) return;
        falando = ids;
        rerender();
      })
      // Rare (quality steps), not continuous: fine to re-render.
      .on(RoomEvent.ConnectionQualityChanged, rerender)
      .on(RoomEvent.TrackSubscribed, () => publicarOuve())
      .on(RoomEvent.TrackMuted, rerender)
      .on(RoomEvent.TrackUnmuted, rerender)
      .on(RoomEvent.LocalTrackPublished, (pub) => {
        if (!closed && pub.source === Track.Source.ScreenShare) onPresenceChange?.();
        rerender();
      })
      .on(RoomEvent.LocalTrackUnpublished, (pub) => {
        if (!closed && pub.source === Track.Source.ScreenShare) onPresenceChange?.();
        rerender();
      })
      .on(RoomEvent.ConnectionStateChanged, checkPause)
      .on(RoomEvent.Reconnecting, () => setState('reconnecting'))
      .on(RoomEvent.Reconnected, () => {
        if (closed) return;
        onPresenceChange?.();
        advertise();
        lerReplay();
        publicarMinimizada(true);
        announceWatch(room, true);
        setState('connected');
      })
      .on(RoomEvent.Disconnected, (reason?: DisconnectReason) => {
        if (closed) return;
        onPresenceChange?.();
        if (native.current) void stopTransmission(native.current.id).catch(() => undefined);
        const fim = reason !== undefined ? FIM[reason] : undefined;
        setAutoRetry(!fim);
        setState('error');
        setError(fim ?? 'A conexão com a sala caiu.');
      });

    (async () => {
      try {
        const { url, token } = await session.servidor.token(roomId);
        if (closed) return;
        await room.connect(url, token, { autoSubscribe: false });
        if (closed) return void room.disconnect();
        onPresenceChange?.();
        advertise();
        lerReplay();
        conectadoEm = performance.now();
        publicarOuve();
        room.remoteParticipants.forEach((p) => {
          applyVolume(p);
          p.trackPublications.forEach((pub) => subscribeDefault(pub, p));
        });
        const vendo = watchingRef.current;
        if (vendo) {
          if (temTela(vendo)) telaVoltou(vendo);
          else telaSumiu(vendo);
          void sendWatch(room, vendo);
        }
        announceWatch(room);
        setState('connected');
        await room.startAudio().catch(() => undefined);
        try {
          await room.localParticipant.setMicrophoneEnabled(true);
          // Push to talk: the track is published (permission asked, fast to open) but starts closed.
          if (lerVoz().modo === 'ptt') await room.localParticipant.setMicrophoneEnabled(false);
          setMicError(undefined);
          if (lerVoz().forte) forte(true);
        } catch (e) {
          setMicError(erroMic(e));
        }
        rerender();
      } catch (e) {
        if (closed) return;
        setState('error');
        setError(e instanceof Error ? e.message : String(e));
      }
    })();

    // My replay on or off, for the others (attribute stackcall.replay = "1"), at connect and on every change.
    const publicarReplay = (ativo: boolean) => {
      if (!closed && room.state === 'connected') void room.localParticipant.setAttributes({ [ATRIBUTO_REPLAY]: ativo ? '1' : '' }).catch(() => undefined);
    };
    function lerReplay() {
      void nucleoReplay.atual().then(publicarReplay, () => undefined);
    }
    const pararReplay = nucleoReplay.aoEvento((e) => e.event === 'state' && publicarReplay(e.ativo));
    // Light track asked every 20 s while I watch that screen in "Leve"; the core forgets after 45 s.
    const leveTimer = setInterval(() => {
      if (!videoPermitido()) return;
      for (const [owner, q] of Object.entries(qualidadeRef.current)) {
        if (q === 'leve' && assistindo(owner) && room.remoteParticipants.has(owner + SCREEN_SUFFIX)) pedirLeve(owner, true);
      }
    }, 20_000);

    // Join and leave sound (Settings > Sons e avisos); not for the people already there when I arrive.
    function somEntrada(som: 'entrou' | 'saiu') {
      const p = lerPreferencias();
      if (p.somEntradaSaida && !deafRef.current && performance.now() - conectadoEm > 1500) tocarSom(som, p.somEntradaSaidaVolume / 100);
    }
    // "Quem me ouve": publish whose microphone I receive, grouping changes that come close together.
    let ouveTimer: ReturnType<typeof setTimeout> | undefined;
    let ouvePublicado = '';
    function publicarOuve() {
      clearTimeout(ouveTimer);
      ouveTimer = setTimeout(() => {
        if (closed || room.state !== 'connected') return;
        const vozes = [...room.remoteParticipants.keys()].filter((id) => !screenParticipant(id));
        const valor = JSON.stringify(ouveLista(vozes, deafRef.current));
        if (valor === ouvePublicado) return;
        ouvePublicado = valor;
        void room.localParticipant.setAttributes({ [ATRIBUTO_OUVE]: valor }).catch(() => undefined);
      }, 400);
    }
    publicarOuveRef.current = publicarOuve;

    // My streamed game minimized, for the viewers (contract with the core, PR #53): "1" or "".
    function publicarMinimizada(forcar = false) {
      if (closed || room.state !== 'connected') return;
      const valor = native.current?.minimized ? '1' : '';
      if (valor === minimizadaPublicada && !forcar) return;
      minimizadaPublicada = valor;
      void room.localParticipant.setAttributes({ [ATRIBUTO_TELA_MINIMIZADA]: valor }).catch(() => undefined);
    }
    publicarMinimizadaRef.current = publicarMinimizada;

    // My round trip and loss for the others' channels; republished only on a real change, at most every 10 s.
    let redePublicada = { ms: -1, perda: -1, em: -Infinity };
    function publicarRede(ms: number | null, perda: number | null) {
      if (ms === null) return;
      const p = perda ?? 0;
      const mudou = Math.abs(ms - redePublicada.ms) > 25 || Math.abs(p - redePublicada.perda) > 0.01;
      if (!mudou || performance.now() - redePublicada.em < 10_000) return;
      redePublicada = { ms, perda: p, em: performance.now() };
      void room.localParticipant.setAttributes({ [ATRIBUTO_REDE]: JSON.stringify({ ms, perda: Math.round(p * 1000) / 1000 }) }).catch(() => undefined);
    }

    // Strong suppression (RNNoise): on failure the mic is back to normal; say so and turn the option off.
    function forte(ligar: boolean) {
      const mic = room.localParticipant.getTrackPublication(Track.Source.Microphone)?.audioTrack;
      if (!mic) return;
      void aplicarForte(mic, ligar).then((r) => {
        if (r !== 'falhou' || closed) return;
        setMicError(AVISO_FORTE);
        salvarVoz({ forte: false });
      });
    }

    // Settings > Voz: devices and processing change without leaving the room.
    const pararVoz = aoMudarVoz((v, antes) => {
      room.options.audioCaptureDefaults = capturaDe(v);
      if (v.saida !== antes.saida) void room.switchActiveDevice('audiooutput', v.saida || 'default').catch(() => undefined);
      const mic = room.localParticipant.getTrackPublication(Track.Source.Microphone)?.audioTrack;
      if (!mic) return;
      if (v.modo !== antes.modo) void room.localParticipant.setMicrophoneEnabled(v.modo === 'voz').catch(() => undefined).finally(rerender);
      const trocouForte = v.forte !== antes.forte;
      const trocouEntrada = v.entrada !== antes.entrada;
      if (trocouForte || trocouEntrada || v.eco !== antes.eco || v.ganho !== antes.ganho || v.ruido !== antes.ruido) {
        // Replay: close the old mic now; it opens again from the restarted track (micVersao).
        if (trocouEntrada) void nucleoReplay.microfone(false).catch(() => undefined);
        // The strong toggle also flips the browser's suppression (capturaDe), so the track restarts first.
        void mic.restartTrack(capturaDe(v))
          .then(() => { if (!trocouForte) setMicError(undefined); }, (e) => setMicError(erroMic(e)))
          .finally(() => {
            if (trocouForte) forte(v.forte);
            if (trocouEntrada && !closed) setMicVersao((n) => n + 1);
          });
      }
    });

    // Real ping and stage numbers from WebRTC stats every 2 s, only while someone can see them.
    let lastTrack: Track | undefined;
    let lastDetalhes: DetalhesImagem | null = null;
    // One line a minute in logs/assistir.log with what this viewer really received.
    let minuto: { dono: string; amostra: Amostra } | null = null;
    const registrarMinuto = async (owner: string, video: RTCStatsReport) => {
      const telaAudio = room.remoteParticipants.get(owner + SCREEN_SUFFIX)?.getTrackPublication(Track.Source.ScreenShareAudio)?.track;
      const audio = await telaAudio?.getRTCStatsReport().catch(() => undefined);
      const amostra = lerAmostra(video, audio, performance.now());
      if (!amostra) return;
      if (minuto?.dono !== owner) minuto = { dono: owner, amostra };
      if (amostra.at - minuto.amostra.at < 60_000) return;
      const quem = room.remoteParticipants.get(owner)?.name || owner;
      void invoke('registrar_assistir', { linha: linhaAssistir(quem, amostra, minuto.amostra) }).catch(() => undefined);
      minuto = { dono: owner, amostra };
    };
    const sampleStats = async () => {
      if (!interfaceAtiva() || room.state !== 'connected') {
        minuto = null; // the paused minute would read as a drop
        if (esperaRef.current !== null) esperaRef.current = performance.now(); // hidden time is not a failure
        return;
      }
      let track: Track | undefined = room.localParticipant.getTrackPublication(Track.Source.Microphone)?.track;
      if (!track) {
        for (const participant of room.remoteParticipants.values()) {
          track = participant.getTrackPublication(Track.Source.Microphone)?.track;
          if (track) break;
        }
      }
      const audio = await track?.getRTCStatsReport().catch(() => undefined);
      if (closed) return;
      const rtt = audio ? rttOf(audio) : null;
      setPing(rtt);
      publicarRede(rtt, audio ? perdaDe(audio) : null);
      if (!watchingRef.current && !lastTrack) { // nothing watched: skip the stats object
        minuto = null;
        return;
      }
      const owner = watchingRef.current;
      const screen = owner
        ? [room.remoteParticipants.get(owner + SCREEN_SUFFIX), room.remoteParticipants.get(owner)]
          .map((p) => p && telaQuer(p, qualidadeRef.current[owner] === 'leve')?.videoTrack).find((t) => !!t)
        : undefined;
      const report = await screen?.getRTCStatsReport().catch(() => undefined);
      if (closed || owner !== watchingRef.current) return;
      if (lastTrack !== screen) {
        // Never compute a bitrate from two different publishers or layers.
        lastTrack = screen;
        lastDetalhes = null;
        minuto = null;
      }
      if (report && owner && isTauri()) await registrarMinuto(owner, report);
      else minuto = null;
      if (closed || owner !== watchingRef.current) return;
      lastDetalhes = report ? lerDetalhes(report, lastDetalhes, performance.now()) : null;
      setDetalhesImagem(lastDetalhes);
      if (!owner) return;
      if (!videoPermitido() || telaMinimizada(owner)) {
        if (esperaRef.current !== null) esperaRef.current = performance.now();
        return;
      }
      const passo = vigiar(esperaRef.current, !!lastDetalhes?.altura, performance.now(), qualidadeRef.current[owner] === 'leve');
      if (passo === 'ok') esperaRef.current = null;
      else if (passo === 'leve') {
        trocarQualidade(owner, 'leve');
        setAvisoImagem('A imagem Original não abriu neste aparelho. Mudei para Leve 720p.');
      } else if (passo === 'falhou') {
        esperaRef.current = null;
        setImagemFalhou(true);
      }
    };
    let sampling = false;
    const stats = setInterval(async () => {
      if (sampling) return;
      sampling = true;
      try { await sampleStats(); } finally { sampling = false; }
    }, 2000);
    return () => {
      closed = true;
      clearTimeout(ouveTimer);
      pararVoz();
      clearInterval(stats);
      clearInterval(leveTimer);
      pararReplay();
      clearInterval(heartbeat);
      clearTimeout(timer);
      clearTimeout(retryControl);
      clearTimeout(voltaTimer);
      checkPauseRef.current = null;
      live.current?.track.stop();
      live.current = null;
      const publishing = native.current;
      native.current = null;
      if (publishing) void stopTransmission(publishing.id).then(onPresenceChange, () => undefined);
      void room.disconnect().then(onPresenceChange, () => onPresenceChange?.());
      audioElements.forEach((el) => el.remove());
      roomRef.current = null;
    };
  }, [session, roomId, rerender, onPresenceChange]);

  // Nobody sees the screen for VIDEO_OCULTO_MS: pause the watched video (no download, no decode).
  useEffect(() => {
    const room = roomRef.current;
    if (!room) return;
    const telas = () => [...room.remoteParticipants.values()].flatMap((p) =>
      [...p.trackPublications.values()].filter((pub) => pub.source === Track.Source.ScreenShare && pub.isSubscribed));
    if (ativa) {
      watchedVideoEnabled.current = true;
      telas().forEach((pub) => pub.setEnabled(videoPermitido()));
      announceWatch(room);
      return;
    }
    const t = setTimeout(() => {
      watchedVideoEnabled.current = false;
      telas().forEach((pub) => pub.setEnabled(false));
      announceWatch(room);
    }, VIDEO_OCULTO_MS);
    return () => clearTimeout(t);
  }, [ativa, state]);

  const room = roomRef.current;
  const lp = room?.localParticipant;
  // Replay: the core puts my voice in the clip only while my microphone is really open
  // (mute, silenciar tudo, push to talk, leaving the room).
  const micAberto = state === 'connected' && !!lp?.isMicrophoneEnabled && !deafened;
  // ...and the very mic LiveKit publishes (its label), not the system default; a lost track closes it.
  const micTrack = lp?.getTrackPublication(Track.Source.Microphone)?.audioTrack?.mediaStreamTrack;
  const micReplay = micAberto && micTrack?.readyState === 'live' ? micTrack.label : null;
  useEffect(() => void nucleoReplay.microfone(micReplay !== null, micReplay ?? undefined).catch(() => undefined), [micReplay, micVersao]);
  useEffect(() => () => void nucleoReplay.microfone(false).catch(() => undefined), []);
  const participants: Participant[] = room && lp ? [lp, ...room.remoteParticipants.values()] : [];
  const screenByOwner = new Map<string, Participant>();
  for (const p of participants) {
    if (p.getTrackPublication(Track.Source.ScreenShare)) {
      const owner = screenOwner(p.identity);
      if (!screenByOwner.has(owner) || screenParticipant(p.identity)) screenByOwner.set(owner, p);
    }
  }

  const people: Person[] = participants.filter((p) => !screenParticipant(p.identity)).map((p) => {
    const cam = p.getTrackPublication(Track.Source.Camera);
    return {
      id: p.identity,
      name: p.name || p.identity,
      isLocal: p === lp,
      speaking: p.isSpeaking,
      muted: !p.isMicrophoneEnabled,
      level: Math.min(1, p.audioLevel * 2),
      nivel: () => Math.min(1, p.audioLevel * 2),
      volume: volumes.current.get(p.identity) ?? 1,
      camera: cam?.videoTrack && !cam.isMuted ? cam.videoTrack : undefined,
      live: screenByOwner.has(p.identity) || (p === lp && native.current !== null),
      rede: redeDe(String(p.connectionQuality), p.attributes),
      replay: p.attributes?.[ATRIBUTO_REPLAY] === '1',
    };
  });
  // Who watches my screen, for "Quem recebe você".
  const minhaTela = lp ? screenByOwner.get(lp.identity) : undefined;
  const meVeem = new Set<string>(room && lp && minhaTela ? [...room.remoteParticipants.keys()].filter((id) =>
    audience.current.watching(id, minhaTela.identity) || legacyWatchers.current.get(id) === lp.identity) : []);
  const receptores = room && lp ? quemRecebe([...room.remoteParticipants.values()].filter((p) => !screenParticipant(p.identity)).map((p) => ({
    id: p.identity, nome: p.name || p.identity, attributes: p.attributes, conectado: true,
  })), lp.identity, meVeem) : [];

  // Watched screen gone for a moment (see telaSumiu): the stage says so and waits.
  const vendo = watchingRef.current;
  if (vendo && screenByOwner.has(vendo)) nomeVendo.current = people.find((p) => p.id === vendo)?.name ?? nomeVendo.current;
  const telaCaiu = vendo && !screenByOwner.has(vendo)
    ? { id: vendo, nome: people.find((p) => p.id === vendo)?.name ?? nomeVendo.current ?? vendo } : null;

  const streams: Stream[] = [...screenByOwner].map(([id, p]) => {
    const owner = people.find((p) => p.id === id) ?? {
      id, name: p.name || id, isLocal: false, speaking: false, muted: true, level: 0, volume: volumes.current.get(id) ?? 1, live: true,
    };
    const pub = telaQuer(p, qualidadeRef.current[id] === 'leve')!;
    const dims = pub.dimensions;
    return {
      owner,
      track: owner.isLocal || pub.isSubscribed ? pub.videoTrack : undefined,
      watching: owner.isLocal || assistindo(id),
      minimizada: !owner.isLocal && telaMinimizada(id),
      watchers: audience.current.count(p.identity) + Number(announcedScreens.current.has(p.identity))
        + [...legacyWatchers.current].filter(([viewer, target]) => target === owner.id && !audience.current.has(viewer)).length,
      info: (owner.isLocal ? native.current?.info ?? live.current?.info : undefined) ?? (dims ? `${dims.height}P` : ''),
    };
  });

  const subscribeSound = (p: RemoteParticipant, on: boolean) => {
    p.trackPublications.forEach((pub) => {
      if (pub.source === Track.Source.ScreenShareAudio && pub.isDesired !== on) pub.setSubscribed(on);
    });
  };
  const setScreenSubscribed = (id: string, on: boolean) => {
    for (const identity of [id, id + SCREEN_SUFFIX]) {
      const p = room?.remoteParticipants.get(identity);
      if (!p) continue;
      subscribeSound(p, on && screenAudio(id));
      escolherFaixa(p, on);
    }
    if (qualidadeRef.current[id] === 'leve' && room?.remoteParticipants.has(id + SCREEN_SUFFIX)) pedirLeve(id, on);
  };

  // Changing the audible screen drops the other audio subscriptions, without touching voice.
  const syncScreenAudio = () => {
    room?.remoteParticipants.forEach((p) => {
      const owner = screenOwner(p.identity);
      if (owner === lp?.identity) return;
      subscribeSound(p, screenAudio(owner));
      applyVolume(p);
    });
  };

  const actions: RoomActions = {
    toggleMic: () => {
      if (!lp) return;
      lp.setMicrophoneEnabled(!lp.isMicrophoneEnabled)
        .then(() => setMicError(undefined), (e) => setMicError(erroMic(e)))
        .finally(rerender);
    },
    setMic: (on) => {
      const p = roomRef.current?.localParticipant;
      if (!p || p.isMicrophoneEnabled === on) return;
      p.setMicrophoneEnabled(on)
        .then(() => setMicError(undefined), (e) => setMicError(erroMic(e)))
        .finally(rerender);
    },
    toggleDeafen: () => {
      if (!room || !lp) return;
      const next = !deafRef.current;
      deafRef.current = next;
      setDeafened(next);
      room.remoteParticipants.forEach(applyVolume);
      publicarOuveRef.current();
      // Deafen also mutes the mic; undeafen restores the previous mic state.
      if (next) micBeforeDeafen.current = lp.isMicrophoneEnabled;
      void lp.setMicrophoneEnabled(next ? false : micBeforeDeafen.current).catch(() => undefined).finally(rerender);
    },
    toggleCamera: () => {
      if (lp) void lp.setCameraEnabled(!lp.isCameraEnabled).catch(() => undefined).finally(rerender);
    },
    setVolume: (id, volume) => {
      volumes.current.set(id, volume);
      const p = room?.remoteParticipants.get(id);
      if (p) applyVolume(p);
      const screen = room?.remoteParticipants.get(id + SCREEN_SUFFIX);
      if (screen) applyVolume(screen);
      rerender();
    },
    watch: (id) => {
      if (!room) return;
      if (!gridRef.current && watchingRef.current && watchingRef.current !== id) setScreenSubscribed(watchingRef.current, false);
      if (watchingRef.current !== id) setDetalhesImagem(null);
      watchingRef.current = id;
      // Phones get the light 720p H.264 screen by default: every phone decodes it and it costs
      // a third of the data. The person can switch to Original on Wi-Fi.
      // A device that cannot decode the main codec (AV1 on most iPhones) also gets the light one.
      const semOriginal = !originalAbre(id);
      const virarLeve = qualidadeRef.current[id] !== 'leve' && (semOriginal || (ehCelular() && qualidadeRef.current[id] === undefined));
      if (virarLeve) qualidadeRef.current = { ...qualidadeRef.current, [id]: 'leve' };
      setScreenSubscribed(id, true);
      esperaRef.current = performance.now();
      setImagemFalhou(false);
      setAvisoImagem(semOriginal ? SEM_ORIGINAL : null);
      void sendWatch(room, id);
      announceWatch(room);
      rerender();
    },
    unwatch: (id) => {
      if (!room) return;
      if (!gridRef.current) setScreenSubscribed(id, false);
      if (watchingRef.current !== id) return;
      watchingRef.current = null;
      setDetalhesImagem(null);
      esperaRef.current = null;
      setImagemFalhou(false);
      setAvisoImagem(null);
      void sendWatch(room, null);
      announceWatch(room);
      rerender();
    },
    sendChat: (raw) => {
      // Reads the current room: the memoized chat keeps the first sendChat it got.
      const lp = roomRef.current?.localParticipant;
      const text = raw.trim().slice(0, 2000);
      if (!text || !lp) return;
      void lp.publishData(encoder.encode(JSON.stringify({ text })), { reliable: true, topic: 'chat' });
      const who = lp.name || lp.identity;
      setChat((c) => [...c.slice(-MAX_CHAT + 1), { id: crypto.randomUUID(), who, hora: horaDe(new Date()), text, mine: true }]);
    },
    goLive: async (track: MediaStreamTrack, preset: Preset, codec: Codec) => {
      if (!lp) throw new Error('Sem conexão com a sala.');
      track.contentHint = 'motion';
      await track
        .applyConstraints({
          width: { ideal: preset.width, max: preset.width },
          height: { ideal: preset.height, max: preset.height },
          frameRate: { ideal: preset.fps, max: preset.fps },
        })
        .catch(() => undefined);
      await lp.publishTrack(track, {
        source: Track.Source.ScreenShare,
        name: 'tela',
        videoCodec: codec,
        simulcast: true,
        // WebView2 fallback: keep the resolution sharp and give it more bitrate than the native encoder.
        screenShareEncoding: { maxBitrate: preset.mbps[codec] * 1.5e6, maxFramerate: preset.fps },
        backupCodec: codec === 'av1' ? { codec: 'h264' } : false,
        degradationPreference: 'maintain-resolution',
      });
      live.current = { track, info: streamInfo(preset, codec) };
      track.addEventListener('ended', () => actions.stopLive(), { once: true });
      rerender();
    },
    goLiveNative: async (source, preset, codec, audio) => {
      if (!room || !lp || !preset.trial) throw new Error('Sem conexão com a sala ou preset indisponível.');
      // The screen token lasts 1 h: ask a new one at every go live (bugs.md 2.5).
      const fresh = await session.servidor.token(roomId);
      if (roomRef.current !== room) throw new Error('A sala mudou. Escolha a fonte novamente.');
      const access = { url: fresh.url, token: fresh.screen_token };
      const id = crypto.randomUUID();
      const stream: NativeStream = { id, info: streamInfo(preset, codec), ready: false, pauseRequested: false, paused: false };
      native.current = stream;
      checkPauseRef.current?.();
      setStreamError(undefined);
      try {
        await invoke('iniciar_transmissao', { args: {
          id, source: source.id, resolution: resolutionOf(preset), fps: preset.fps, codec,
          encoder: preset.trial.encoder.split('_')[1], kbps: Math.round(preset.mbps[codec] * 1000),
          game_audio: audio, url: access.url, token: access.token,
        } });
        if (roomRef.current !== room) {
          await stopTransmission(id);
          throw new Error('A sala mudou. Escolha a fonte novamente.');
        }
        stream.ready = true;
        onPresenceChange?.();
        checkPauseRef.current?.();
        rerender();
      } catch (error) {
        if (native.current?.id === id) native.current = null;
        publicarMinimizadaRef.current();
        throw error;
      }
    },
    clearStreamError: () => setStreamError(undefined),
    diagnosticar: native.current?.ready ? () => {
      const id = native.current!.id;
      const pedido = crypto.randomUUID();
      return new Promise<AmostraDiagnostico[]>((resolve, reject) => {
        // shortcut: 30 s without an answer gives up; the core normally answers in about 5 s.
        const prazo = setTimeout(() => fim(() => reject(new Error(SEM_RESPOSTA))), 30_000);
        const fim = (f: () => void) => {
          if (!diagnosticos.current.delete(pedido)) return;
          clearTimeout(prazo);
          f();
        };
        diagnosticos.current.set(pedido, { ok: (a) => fim(() => resolve(a)), erro: (m) => fim(() => reject(new Error(m))) });
        invoke('diagnosticar_transmissao', { id, pedido }).catch((e: unknown) => fim(() => reject(new Error(textoMotivo(String(e))))));
      });
    } : undefined,
    setRedeRuim: (on) => {
      redeRuimRef.current = on;
      salvarPreferencias({ redeRuim: on });
      room?.remoteParticipants.forEach((p) => p.trackPublications.forEach((pub) => {
        if (pub.source === Track.Source.ScreenShare && pub.isSubscribed) pub.setEnabled(videoPermitido());
      }));
      if (room) announceWatch(room);
      rerender();
    },
    setQualidade: (ownerId, q) => {
      if (q === 'original' && !originalAbre(ownerId)) return setAvisoImagem(SEM_ORIGINAL);
      setAvisoImagem(null);
      trocarQualidade(ownerId, q);
    },
    fecharAvisoImagem: () => setAvisoImagem(null),
    assistirTodas: (on) => {
      if (gridRef.current === on) return;
      gridRef.current = on;
      if (!on) somTelaRef.current = null;
      for (const s of streams) if (!s.owner.isLocal && s.owner.id !== watchingRef.current) setScreenSubscribed(s.owner.id, on);
      syncScreenAudio();
      if (room) announceWatch(room);
      rerender();
    },
    setSomTela: (ownerId) => {
      if (somTelaRef.current === ownerId) return;
      somTelaRef.current = ownerId;
      if (gridRef.current) syncScreenAudio();
      rerender();
    },
    stopLive: () => {
      if (native.current) {
        native.current.minimized = false;
        publicarMinimizadaRef.current();
        void stopTransmission(native.current.id).catch(() => setStreamError('Falha ao encerrar a transmissão.'));
      }
      const current = live.current;
      live.current = null;
      if (current && lp) void lp.unpublishTrack(current.track, true).finally(rerender);
      current?.track.stop();
    },
  };

  const stageStats = detalhesImagem?.altura ? {
    height: detalhesImagem.altura, fps: detalhesImagem.fps, mbps: detalhesImagem.mbps,
    codec: detalhesImagem.codec === 'H264' ? 'H.264' : detalhesImagem.codec,
  } : null;
  return {
    room: roomId, state, error, autoRetry, people, streams, chat, deafened, micError, streamError, ping, stageStats, detalhesImagem,
    videoPaused: native.current?.paused,
    gameMinimized: native.current?.minimized,
    somJogoIndisponivel: native.current?.semSomJogo,
    receptores, redeRuim: redeRuimRef.current, qualidade: qualidadeRef.current, somTela: somTelaRef.current,
    imagemFalhou, avisoImagem, telaCaiu,
    micOn: !!lp?.isMicrophoneEnabled,
    cameraOn: !!lp?.isCameraEnabled,
    ...actions,
  };
}

/** Round trip of the selected ICE candidate pair, in ms. */
function rttOf(report: RTCStatsReport) {
  let rtt: number | null = null;
  report.forEach((s) => {
    if (s.type === 'candidate-pair' && (s.nominated || s.selected) && typeof s.currentRoundTripTime === 'number') {
      rtt = Math.round(s.currentRoundTripTime * 1000);
    }
  });
  return rtt;
}

/** Loss (0..1) the SFU reports for my outgoing audio (remote-inbound-rtp fractionLost). */
function perdaDe(report: RTCStatsReport) {
  let perda: number | null = null;
  report.forEach((s) => {
    if (s.type === 'remote-inbound-rtp' && s.kind === 'audio' && typeof s.fractionLost === 'number') perda = s.fractionLost;
  });
  return perda;
}
