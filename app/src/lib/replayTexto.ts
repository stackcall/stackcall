import type { Efetivo } from './nucleo';

/** "1080p60 · AV1" from what the core reports. */
export const qualidadeDe = (e: NonNullable<Efetivo>) => `${e.altura === 2160 ? '4K' : `${e.altura}p`}${e.fps} · ${e.codec === 'av1' ? 'AV1' : 'H.264'}`;

/** "1080p60 · AV1 · últimos 58 s · da transmissão", or "parado". */
export function descreverEfetivo(e: Efetivo) {
  if (!e) return 'parado';
  return `${qualidadeDe(e)} · últimos ${Math.round(e.duracao)} s · ${e.origem === 'transmissao' ? 'da transmissão' : 'da tela'}`;
}
