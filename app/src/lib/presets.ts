import type { Trial } from './sidecar';

export type Codec = 'av1' | 'h264';

export type Preset = {
  id: string;
  width: number;
  height: number;
  fps: number;
  /** Target bitrate in Mbit/s, H.264 / AV1 (docs/PLANO.md, 3.2). */
  mbps: Record<Codec, number>;
  note: string;
  /** Locked for everyone in this version, with the reason. */
  lockedReason?: string;
};

// shortcut: 1440p60 stays locked until the P6 test on the home PC proves it, then flip this.
export const P6_1440P60_VALIDATED = false;

export const PRESETS: Preset[] = [
  // Bitrates for fast games in fullscreen (25/11: 4.2 Mb/s at 1080p60 looked blocky full screen).
  // In line with common 1080p60 streaming (6-8 Mb/s H.264); AV1 needs about a third less.
  { id: '720p30', width: 1280, height: 720, fps: 30, mbps: { h264: 3.5, av1: 2.4 }, note: 'leve, bom para internet fraca' },
  { id: '1080p30', width: 1920, height: 1080, fps: 30, mbps: { h264: 7, av1: 5 }, note: 'texto e área de trabalho' },
  { id: '1080p60', width: 1920, height: 1080, fps: 60, mbps: { h264: 12, av1: 8 }, note: 'jogo com movimento' },
  {
    id: '1440p60', width: 2560, height: 1440, fps: 60, mbps: { h264: 18, av1: 12 }, note: 'mais nitidez, pede mais de quem assiste',
    lockedReason: P6_1440P60_VALIDATED ? undefined : 'Ainda não provado no WebView2. Libera quando o teste no PC de casa passar.',
  },
  { id: '4k30', width: 3840, height: 2160, fps: 30, mbps: { h264: 25, av1: 16 }, note: 'filme e série', lockedReason: 'O modo de reserva suporta até 1080p60.' },
  { id: '4k60', width: 3840, height: 2160, fps: 60, mbps: { h264: 40, av1: 25 }, note: 'jogo em 4K', lockedReason: 'O modo de reserva suporta até 1080p60.' },
];

export const resolutionOf = (p: Preset) => p.height === 2160 ? '4k' : `${p.height}p`;
export const presetLabel = (p: Preset) => `${p.height === 2160 ? '4K' : p.height + 'p'} ${p.fps} fps`;

/** What each viewer downloads per hour, in GB. */
export const gbPerHour = (mbps: number) => (mbps * 3600) / 8 / 1000;

export type Encoding = { supported: boolean; smooth: boolean };

export type PresetInput = {
  codec: Codec;
  /** Measured upload in Mbit/s; null = not measured. */
  uploadMbps: number | null;
  /** Height the chosen source can deliver; null = nothing chosen yet. */
  sourceHeight: number | null;
  sourceWidth?: number;
  /** MediaCapabilities result per preset; missing = not checked. */
  encoding: Record<string, Encoding>;
  trials?: Trial[];
};

/** `short` is the reason in a few words, for a 44 px row; `reason` is the full sentence. */
/** `codec`: the one this preset streams in (native mode tries AV1, then H.264, per preset). */
export type PresetCard = Preset & { codec: Codec; locked: boolean; reason?: string; short?: string; recommended: boolean; trial?: Trial };

const fmt = (n: number) => n.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

export function evaluatePresets({ codec: preferido, uploadMbps, sourceHeight, sourceWidth, encoding, trials }: PresetInput): PresetCard[] {
  const avaliar = (p: Preset, codec: Codec): PresetCard => {
    const enc = encoding[p.id];
    let reason: string | undefined;
    let short: string | undefined;
    let trial: Trial | undefined;
    const lock = (full: string, brief: string) => { reason = full; short = brief; };
    if (!trials && p.lockedReason) {
      lock(p.lockedReason, p.height > 1440 ? 'Só no modo nativo' : 'Ainda em teste');
    // In native mode the core scales any source to the chosen resolution, like a stream canvas,
    // so the source size only limits the WebView2 fallback.
    } else if (!trials && sourceHeight !== null && sourceHeight < p.height * 0.9) {
      lock(`A fonte escolhida tem ${sourceHeight} linhas. Escolha uma tela maior para ${p.height}p.`, `Fonte com ${sourceHeight} linhas`);
    } else if (!trials && sourceWidth !== undefined && sourceWidth < p.width * 0.9) {
      lock(`A fonte escolhida tem ${sourceWidth} pixels de largura. Escolha uma tela maior.`, `Fonte com ${sourceWidth} px de largura`);
    } else if (trials) {
      const label = codec === 'av1' ? 'AV1' : 'H.264';
      const matching = trials.filter((t) => t.ok && t.encoder.startsWith(codec + '_')
        && t.resolution === resolutionOf(p) && t.target_fps === p.fps);
      const smooth = matching.filter((t) => (t.fps ?? 0) >= p.fps * 0.95);
      trial = smooth.find((t) => (t.encoder_load_percent ?? Infinity) <= 80);
      if (!matching.length) lock(`A GPU não conseguiu codificar ${presetLabel(p)} em ${label}.`, `Placa não codifica em ${label}`);
      else if (!smooth.length) lock(`A GPU não sustentou ${p.fps} fps neste preset.`, `Placa não sustenta ${p.fps} fps`);
      else if (!trial) lock('O preset ultrapassa 80% de carga estimada do codificador.', 'Placa acima de 80% de carga');
      if (!reason && uploadMbps === null && p.id !== '720p30') {
        lock('Meça o upload para liberar esta qualidade.', 'Aguarda teste de rede');
      }
    } else if (enc && (!enc.supported || !enc.smooth)) {
      lock(`O WebView2 desta máquina não segura ${presetLabel(p)} em ${codec === 'av1' ? 'AV1' : 'H.264'}.`, 'WebView2 não segura');
    }
    // Single headroom (hotfix 0.3.1): 80% of the measured upload must cover 1.5x the bitrate plus audio.
    const requiredMbps = p.mbps[codec] * 1.5 + 0.3;
    if (!reason && uploadMbps !== null && uploadMbps * 0.8 < requiredMbps) {
      lock(`Seu upload medido (${fmt(uploadMbps)} Mb/s) não sustenta este preset. Ele pede cerca de ${fmt(requiredMbps)} Mb/s com folga.`,
        `Pede ${fmt(requiredMbps / 0.8)} Mb/s · seu upload ${fmt(uploadMbps)}`);
    }
    return { ...p, codec, locked: !!reason, reason, short, recommended: false, trial };
  };
  const outro: Codec = preferido === 'av1' ? 'h264' : 'av1';
  // Native: a GPU that passed AV1 only at 720p still streams 1080p60 in H.264. Locked in both: the
  // reason of the codec the GPU did hold (only the upload stops it), else the preferred one's.
  const cards = PRESETS.map((p) => {
    const card = avaliar(p, preferido);
    if (!card.locked || !trials) return card;
    const alternativa = avaliar(p, outro);
    return !alternativa.locked || (alternativa.trial && !card.trial) ? alternativa : card;
  });
  const best = cards.filter((c) => !c.locked && c.height <= 1080).at(-1);
  if (best) best.recommended = true;
  return cards;
}
