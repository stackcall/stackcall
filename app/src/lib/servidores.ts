import { onOpenUrl, getCurrent } from '@tauri-apps/plugin-deep-link';
import { isTauri } from '@tauri-apps/api/core';
import { lerConvite, type LinkConvite } from './convite';
import { naWeb } from './ambiente';

/** Our group's server. Others come in by invite link (one server = one group). */
export const SERVIDOR_OFICIAL = 'https://stackcall.189-24-41-150.sslip.io';

/** `comunidades`: last list seen on a phase 2 instance, so the bar shows one square per community. */
export type ServidorSalvo = { url: string; nome: string; comunidades?: { id: string; nome: string; padrao: boolean }[] };

// Only addresses and names: not secret. Sessions live in the Credential Manager.
const CHAVE = 'stackcall.servidores';
const ATUAL = 'stackcall.servidorAtual';
const COMUNIDADE = 'stackcall.comunidadeAtual';

/** Community last opened on each origin (phase 2); null for an older instance or the first visit. */
export function comunidadeAtual(url: string): string | null {
  try {
    const v = JSON.parse(localStorage.getItem(COMUNIDADE) ?? '{}')[new URL(url).origin];
    return typeof v === 'string' ? v : null;
  } catch {
    return null;
  }
}
export function escolherComunidade(url: string, id: string) {
  try {
    const mapa = JSON.parse(localStorage.getItem(COMUNIDADE) ?? '{}');
    localStorage.setItem(COMUNIDADE, JSON.stringify({ ...(mapa && typeof mapa === 'object' ? mapa : {}), [new URL(url).origin]: id }));
  } catch {
    localStorage.setItem(COMUNIDADE, JSON.stringify({ [new URL(url).origin]: id }));
  }
}
/** Key of one square on the bar: (origin, community). */
export const chaveServidor = (url: string, comunidade?: string | null) => (comunidade ? `${url}#${comunidade}` : url);

/**
 * Web push click (app/web-public/sw.js): `/app/#servidor=ID` (and `#bora&servidor=ID`) opens that
 * community of this origin. Read once, then gone from the address bar.
 */
export function comunidadeDoEndereco(): string | null {
  const id = new URLSearchParams(location.hash.slice(1)).get('servidor');
  if (!id || !/^[A-Za-z0-9_-]{1,128}$/.test(id)) return null;
  history.replaceState(null, '', location.pathname + location.search);
  return id;
}

export function lerServidores(): ServidorSalvo[] {
  try {
    const v = JSON.parse(localStorage.getItem(CHAVE) ?? '[]');
    return Array.isArray(v) ? v.filter((s) => typeof s?.url === 'string' && typeof s?.nome === 'string')
      .map((s) => (Array.isArray(s.comunidades) ? { ...s, comunidades: s.comunidades.filter((c: { id?: unknown; nome?: unknown }) => typeof c?.id === 'string' && typeof c?.nome === 'string') } : { url: s.url, nome: s.nome })) : [];
  } catch {
    return [];
  }
}

export function salvarServidor(s: ServidorSalvo) {
  const lista = [...lerServidores().filter((x) => x.url !== s.url), s];
  localStorage.setItem(CHAVE, JSON.stringify(lista));
  localStorage.setItem(ATUAL, s.url);
  return lista;
}

export function esquecerServidor(url: string) {
  const lista = lerServidores().filter((x) => x.url !== url);
  localStorage.setItem(CHAVE, JSON.stringify(lista));
  if (localStorage.getItem(ATUAL) === url) localStorage.removeItem(ATUAL);
  return lista;
}

/** Former official server (Contabo), gone with its data on 2026-12-14. */
export const SERVIDOR_ENCERRADO = 'https://stackcall.80-190-79-129.sslip.io';
// Drop it once from the saved list so no dead square stays on the bar.
for (const s of lerServidores()) if (mesmaOrigem(s.url, SERVIDOR_ENCERRADO)) esquecerServidor(s.url);
if (mesmaOrigem(localStorage.getItem(ATUAL) ?? '', SERVIDOR_ENCERRADO)) localStorage.removeItem(ATUAL);

// The web app belongs to the server that serves it.
export const servidorAtual = () => (naWeb() ? location.origin : localStorage.getItem(ATUAL) ?? lerServidores()[0]?.url ?? null);
export const escolherServidor = (url: string) => localStorage.setItem(ATUAL, url);

/** Calls `aoReceber` for `stackcall://entrar` links: the one that opened the app and later ones. */
export async function ouvirDeepLinks(aoReceber: (link: LinkConvite) => void) {
  if (naWeb()) {
    const link = linkDoEndereco();
    if (link) aoReceber(link);
    return () => undefined;
  }
  if (!isTauri()) return () => undefined;
  const tratar = (urls: string[] | null) => {
    for (const u of urls ?? []) {
      const link = lerConvite(u);
      if (link) aoReceber(link);
    }
  };
  tratar(await getCurrent().catch(() => null));
  return onOpenUrl(tratar).catch(() => () => undefined);
}

/**
 * Web app links: `/app/#convite=CODE` (invite opened on the phone) and `/app/#entrar=CODE`
 * (QR code from the PC). The code leaves the address bar as soon as it is read.
 */
export function linkDoEndereco(): LinkConvite | null {
  const params = new URLSearchParams(location.hash.slice(1));
  const convite = params.get('convite');
  const entrar = params.get('entrar');
  const codigo = convite ?? entrar;
  if (!codigo || !/^[A-Za-z0-9_-]{6,128}$/.test(codigo)) return null;
  history.replaceState(null, '', location.pathname);
  return { servidor: location.origin, codigo, aparelho: !convite };
}

/**
 * Recovery link (docs/specs/conta.md): the porteiro sends `/r/CODE` to `/app/#recuperar=CODE`, in the
 * fragment so the code stays out of logs and the Referer. Read once, then gone from the address bar.
 */
export function codigoRecuperacao(): string | null {
  const codigo = new URLSearchParams(location.hash.slice(1)).get('recuperar');
  if (!codigo || !/^[A-Za-z0-9_-]{6,128}$/.test(codigo)) return null;
  history.replaceState(null, '', location.pathname + location.search);
  return codigo;
}

/** Same server for two addresses ("https://x/" and "https://x" are one); a bad address never matches. */
export function mesmaOrigem(a: string, b: string | null) {
  try {
    return !!b && new URL(a).origin === new URL(b).origin;
  } catch {
    return false;
  }
}

/** Server square: "Galera" → "GA", "Fivestack CS" → "FC", "cs" → "CS". */
export function iniciaisServidor(nome: string) {
  const palavras = nome.trim().split(/\s+/).filter(Boolean);
  const s = palavras.length > 1 ? palavras[0][0] + palavras[1][0] : (palavras[0] ?? '?').slice(0, 2);
  return s.toUpperCase();
}
