import { store } from './config';
import type { Usuario } from './servidor';

/** Rules of the real account (docs/specs/conta.md), shared by the screens. */

/** Same rule as the porteiro: lowercase, 3 to 24 of a-z 0-9 . _ - */
export const LOGIN_PATTERN = /^[a-z0-9._-]{3,24}$/;
export const SENHA_MIN = 10;

export const normalizarLogin = (s: string) => s.trim().toLowerCase();

/** Login suggested from the display name: "João Pé" → "joao.pe". */
export const sugerirLogin = (nome: string) => nome.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim()
  .replace(/\s+/g, '.').replace(/[^a-z0-9._-]/g, '').slice(0, 24);

/** Short device code as the person types it ("abcd 1234", "abcd1234") to the server's "ABCD-1234". */
export function normalizarCodigoCurto(s: string) {
  const limpo = s.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
  return limpo.length > 4 ? `${limpo.slice(0, 4)}-${limpo.slice(4)}` : limpo;
}
export const codigoCurtoValido = (s: string) => /^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(s);

const ADIAR = 'protejaDepois';
const SEMANA_MS = 7 * 86_400_000;

/**
 * "Proteja sua conta": an older account with neither login nor passkey. `login` undefined means a
 * server without real accounts, which shows nothing. "Depois" hides it for 7 days.
 */
export function precisaProteger(u: Pick<Usuario, 'convidadoAte' | 'login' | 'passkeys'>, agora = Date.now()) {
  if (u.convidadoAte != null || u.login !== null || (u.passkeys ?? 0) > 0) return false;
  return agora >= Number(store.get(ADIAR) ?? 0);
}
export const adiarProteger = (agora = Date.now()) => store.set(ADIAR, String(agora + SEMANA_MS));
