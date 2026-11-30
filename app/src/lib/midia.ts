import { useEffect, useState, useSyncExternalStore } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { aoPerderSessao } from './servidor';

/**
 * Avatars and banners on the desktop (contract with the core, PR #63): the porteiro's /media/... needs the
 * session, which lives in Rust, so the app asks `midia_carregar` for the bytes and shows a blob URL.
 * The web keeps the plain URL (the cookie goes along).
 * Errors (MIDIA_DESTINO_INVALIDO, MIDIA_SEM_SESSAO, MIDIA_NAO_ENCONTRADA, MIDIA_INDISPONIVEL) end as null:
 * the caller draws the initials.
 */

/** "https://galera.test/media/x.webp" → base used to log in and the /media route; null for anything else. */
export function partesMidia(url: string): { servidor: string; rota: string } | null {
  if (!/^https?:\/\//.test(url)) return null;
  const i = url.indexOf('/media/', url.indexOf('//') + 2);
  return i > 0 ? { servidor: url.slice(0, i), rota: url.slice(i) } : null;
}

// A lost session drops every blob: the next render asks again (or shows the initials).
let versao = 0;
const ouvintes = new Set<() => void>();
const assinar = (f: () => void) => (ouvintes.add(f), () => void ouvintes.delete(f));
aoPerderSessao(() => {
  versao++;
  for (const e of cache.values()) e.url.then((u) => u && URL.revokeObjectURL(u));
  cache.clear();
  ouvintes.forEach((f) => f());
});

type Entrada = { url: Promise<string | null>; usos: number };
const cache = new Map<string, Entrada>();

/** One load per image for every avatar on screen; the blob URL is revoked when the last one lets go. */
function pegar(chave: string, partes: { servidor: string; rota: string }) {
  let e = cache.get(chave);
  if (!e) {
    const url = invoke<ArrayBuffer>('midia_carregar', partes)
      .then((bytes) => URL.createObjectURL(new Blob([bytes], { type: 'image/webp' })), () => null);
    e = { url, usos: 0 };
    cache.set(chave, e);
  }
  e.usos++;
  return e;
}
function soltar(chave: string, e: Entrada) {
  if (--e.usos > 0 || cache.get(chave) !== e) return;
  cache.delete(chave);
  void e.url.then((u) => u && URL.revokeObjectURL(u));
}

/** The URL to put in <img src>: the blob on the desktop (null while loading or on error), the plain URL elsewhere. */
export function useMidia(url: string | null | undefined): string | null {
  const v = useSyncExternalStore(assinar, () => versao);
  const partes = url && isTauri() ? partesMidia(url) : null;
  const [blob, setBlob] = useState<{ chave: string; url: string | null } | null>(null);
  const chave = partes ? `${v} ${partes.servidor} ${partes.rota}` : '';
  useEffect(() => {
    if (!partes) return;
    let vivo = true;
    const e = pegar(chave, partes);
    void e.url.then((u) => vivo && setBlob({ chave, url: u }));
    return () => {
      vivo = false;
      soltar(chave, e);
    };
  }, [chave]);
  if (!url) return null;
  if (!partes) return url;
  return blob?.chave === chave ? blob.url : null;
}
