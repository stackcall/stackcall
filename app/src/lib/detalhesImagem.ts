/**
 * "Detalhes da imagem": what the viewer's own browser or app does with the screen it receives
 * (codec, who decodes it, dropped frames, freezes, loss). Proof from the viewer side when a
 * stream stutters; no personal data, only the inbound video numbers.
 */
export type DetalhesImagem = {
  codec: string;
  decodificador: string;
  /** true: video card (hardware); false: processor (software); null: the browser did not say. */
  placa: boolean | null;
  largura: number;
  altura: number;
  fps: number;
  quadrosPerdidos: number;
  quadrosDecodificados: number;
  travadas: number;
  travadasS: number;
  pacotesPerdidos: number;
  pacotesRecebidos: number;
  jitterMs: number;
  /** Received rate since the previous reading; null on the first one. */
  mbps: number | null;
  bytes: number;
  at: number;
};

type Stat = Record<string, number | string | boolean | undefined>;

const num = (v: Stat[string]) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

// Software decoders WebRTC names in decoderImplementation; hardware ones are the rest we know.
const SOFTWARE = /libvpx|dav1d|libaom|ffmpeg|openh264|libgav1/i;
const HARDWARE = /external|d3d11|dxva|videotoolbox|mediacodec|vaapi|v4l2|nvdec|hardware/i;

export function decodificaNaPlaca(impl: string, eficiente: boolean | undefined): boolean | null {
  if (typeof eficiente === 'boolean') return eficiente;
  if (HARDWARE.test(impl)) return true;
  if (SOFTWARE.test(impl)) return false;
  return null;
}

/** Reads the inbound video entry of a receiver's stats report. `antes`: the previous reading, for the rate. */
export function lerDetalhes(report: RTCStatsReport, antes: DetalhesImagem | null, at: number): DetalhesImagem | null {
  let v: Stat | undefined;
  report.forEach((s: Stat) => {
    if (s.type === 'inbound-rtp' && s.kind === 'video') v = s;
  });
  if (!v) return null;
  const mime = String((report.get(String(v.codecId)) as Stat | undefined)?.mimeType ?? '');
  const impl = typeof v.decoderImplementation === 'string' ? v.decoderImplementation : '';
  const bytes = num(v.bytesReceived);
  const seg = antes ? (at - antes.at) / 1000 : 0;
  return {
    codec: mime.split('/')[1]?.toUpperCase() ?? '',
    decodificador: impl,
    placa: decodificaNaPlaca(impl, typeof v.powerEfficientDecoder === 'boolean' ? v.powerEfficientDecoder : undefined),
    largura: num(v.frameWidth),
    altura: num(v.frameHeight),
    fps: Math.round(num(v.framesPerSecond)),
    quadrosPerdidos: num(v.framesDropped),
    quadrosDecodificados: num(v.framesDecoded),
    travadas: num(v.freezeCount),
    travadasS: num(v.totalFreezesDuration),
    pacotesPerdidos: Math.max(0, num(v.packetsLost)),
    pacotesRecebidos: num(v.packetsReceived),
    jitterMs: Math.round(num(v.jitter) * 1000),
    mbps: antes && seg > 0 && bytes >= antes.bytes ? ((bytes - antes.bytes) * 8) / seg / 1e6 : null,
    bytes,
    at,
  };
}

const pct = (parte: number, total: number) => (total > 0 ? `${((100 * parte) / total).toFixed(1).replace('.', ',')}%` : '0%');
const um = (x: number) => x.toFixed(1).replace('.', ',');

/** The readable rows of the panel, in order; the copied text uses the same rows. */
export function rotulosDetalhes(d: DetalhesImagem): [string, string][] {
  const quem = d.placa === null ? 'não informado' : d.placa ? 'placa de vídeo' : 'processador';
  return [
    ['Codec', d.codec || 'sem dado'],
    ['Decodifica no', quem],
    ['Decodificador', d.decodificador || 'sem dado'],
    ['Resolução', d.largura && d.altura ? `${d.largura}×${d.altura}` : 'sem dado'],
    ['Quadros por segundo', String(d.fps)],
    ['Recebendo', d.mbps === null ? 'medindo' : `${um(d.mbps)} Mb/s`],
    ['Quadros perdidos', `${d.quadrosPerdidos} (${pct(d.quadrosPerdidos, d.quadrosPerdidos + d.quadrosDecodificados)})`],
    ['Travadas', `${d.travadas} (${um(d.travadasS)} s no total)`],
    ['Pacotes perdidos', `${d.pacotesPerdidos} (${pct(d.pacotesPerdidos, d.pacotesPerdidos + d.pacotesRecebidos)})`],
    ['Variação de chegada', `${d.jitterMs} ms`],
  ];
}

/** The one plain sentence for the viewer: software decoding that already lost frames. */
export function alertaDetalhes(d: DetalhesImagem): string | null {
  return d.placa === false && d.quadrosPerdidos > 0 ? 'Seu computador está decodificando no processador; a imagem pode travar.' : null;
}

/** Plain text for "Copiar detalhes", to paste in the chat. */
export function textoDetalhes(d: DetalhesImagem, quem: string): string {
  const alerta = alertaDetalhes(d);
  return [`Detalhes da imagem (tela de ${quem})`, ...rotulosDetalhes(d).map(([r, v]) => `${r}: ${v}`), ...(alerta ? [alerta] : [])].join('\n');
}
