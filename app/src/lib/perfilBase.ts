import { store } from './config';

/**
 * "Perfil base" of this app (docs/specs/multiservidor.md, item 5): the name and photo offered when
 * joining a new server. Each server keeps its own copy; changing it later does not touch the others.
 * The photo is the 256 px WebP the app already makes (lib/imagem.ts), small enough for localStorage.
 */
export type PerfilBase = { nome: string; avatar: string | null };
const CHAVE = 'perfilBase';

export function lerPerfilBase(): PerfilBase | null {
  try {
    const o = JSON.parse(store.get(CHAVE) ?? 'null') as PerfilBase | null;
    return o && typeof o.nome === 'string' ? { nome: o.nome, avatar: typeof o.avatar === 'string' ? o.avatar : null } : null;
  } catch {
    return null;
  }
}

const paraDataUrl = (blob: Blob) => new Promise<string>((ok, falha) => {
  const r = new FileReader();
  r.onload = () => ok(String(r.result));
  r.onerror = () => falha(r.error);
  r.readAsDataURL(blob);
});

/** Saving the profile in any server updates the base; without a new photo, the old one stays. */
export async function guardarPerfilBase(nome: string, avatar?: Blob) {
  const atual = lerPerfilBase();
  const foto = avatar ? await paraDataUrl(avatar).catch(() => atual?.avatar ?? null) : atual?.avatar ?? null;
  try {
    store.set(CHAVE, JSON.stringify({ nome, avatar: foto }));
  } catch {
    // shortcut: a full localStorage keeps the name only; the photo is a convenience.
    store.set(CHAVE, JSON.stringify({ nome, avatar: null }));
  }
}

/** The saved photo back as a WebP Blob, by hand: the desktop CSP does not allow fetch on data: URLs. */
export function fotoBase(dataUrl: string): Blob {
  const [cabeca, dados] = dataUrl.split(',');
  const tipo = /data:([^;]+)/.exec(cabeca)?.[1] ?? 'image/webp';
  const bin = atob(dados ?? '');
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: tipo });
}
