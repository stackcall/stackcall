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
