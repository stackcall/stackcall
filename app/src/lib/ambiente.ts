import { useEffect, useState } from 'react';
import { isTauri } from '@tauri-apps/api/core';

/**
 * Where the interface runs:
 * - "app": the Windows app (Tauri). Everything is available.
 * - "web": the same interface in a browser or phone, served by the porteiro at /app/. The
 *   session is an HttpOnly cookie and the Windows-only parts (core, clips, hotkeys) are hidden.
 * - "demo": dev server with fake data (`?demo=1`).
 */
export type Ambiente = 'app' | 'web' | 'demo';

// Same rule as modoFalso (lib/falso.ts), repeated here so the transport does not import the fake server.
// Unit tests run like the demo (fake answers, no network).
const demo = () => import.meta.env.MODE === 'test' ||
  (import.meta.env.DEV && (import.meta.env.VITE_SERVIDOR_FALSO === '1' || new URLSearchParams(location.search).has('demo')));

// `?demo=1&web=1`: the dev server previews the web app's screens (the fake server still answers).
const previaWeb = () => import.meta.env.DEV && new URLSearchParams(location.search).has('web');
export const ambiente = (): Ambiente => (isTauri() ? 'app' : demo() && !previaWeb() ? 'demo' : 'web');
export const naWeb = () => ambiente() === 'web';
/** The core (stream, clips, game detection, overlay) exists only in the Windows app. */
export const temNucleo = () => ambiente() !== 'web';
/** Phone or tablet: decides the light screen by default and the compact layout. */
export const ehCelular = () => typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches;
/**
 * Screen capture in a desktop browser. Phones and tablets only watch: recent iOS exposes
 * getDisplayMedia, but a phone screen is not what the room wants to see.
 */
export const podeTransmitirNoNavegador = () =>
  typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getDisplayMedia && !ehCelular();


// A lying-down phone is wider than 767 px but too short for the desktop rows (36 px + stage + 164 px).
const ESTREITA = '(max-width: 767px), (pointer: coarse) and (max-height: 500px)';
const DEITADO = '(pointer: coarse) and (orientation: landscape) and (max-height: 500px)';

/** `semMedia`: the answer when the engine has no matchMedia (tests, very old WebViews). */
function useMedia(query: string, semMedia = false) {
  const [sim, setSim] = useState(() => (typeof matchMedia === 'undefined' ? semMedia : matchMedia(query).matches));
  useEffect(() => {
    if (typeof matchMedia === 'undefined') return;
    const mq = matchMedia(query);
    const mudar = () => setSim(mq.matches);
    mudar();
    mq.addEventListener('change', mudar);
    return () => mq.removeEventListener('change', mudar);
  }, [query]);
  return sim;
}

/** Phone-width layout (one column, controls at the bottom). Follows rotation and resizing. */
export const useCompacto = () => useMedia(ESTREITA);
/** Phone on its side: the watched screen takes the whole display. */
export const useDeitado = () => useMedia(DEITADO);
/** Wide desktop (≥ 1280 px): the room keeps the conversation as a fixed column. */
export const useLargo = () => useMedia('(min-width: 1280px)', true);
