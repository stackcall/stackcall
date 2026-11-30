import { modoFalso } from './falso';

/**
 * Passkeys (WebAuthn) on the web app (docs/specs/conta.md). The porteiro keeps the ceremony in an
 * HttpOnly cookie, so the page only turns its JSON options into a browser call and sends back
 * `PublicKeyCredential.toJSON()`. The desktop WebView (tauri.localhost) is not the RP ID: no passkey there.
 */

export type MotivoPasskey = 'cancelada' | 'ja-existe' | 'sem-suporte' | 'sem-bloqueio' | 'dominio' | 'outro';

export class FalhaPasskey extends Error {
  constructor(public motivo: MotivoPasskey, message: string) {
    super(message);
  }
}

const TEXTOS: Record<MotivoPasskey, string> = {
  // NotAllowedError is both "closed the prompt" and "timed out or blocked": the screen says it calmly, never in red.
  cancelada: 'A passkey não foi concluída: a janela fechou ou o tempo acabou. Tente de novo ou use usuário e senha.',
  'ja-existe': 'Esta passkey já está na sua conta.',
  'sem-suporte': 'Este navegador não tem passkey. Use usuário e senha.',
  'sem-bloqueio': 'Este aparelho não guarda passkey com bloqueio (digital, rosto ou PIN). Use usuário e senha, ou outro aparelho.',
  dominio: 'Este endereço não aceita passkey. Use usuário e senha.',
  outro: 'A passkey não funcionou. Tente de novo ou use usuário e senha.',
};

/** Fake server only: `?passkey=sem` hides passkeys, `?passkey=cancela` closes the prompt. */
const simulacao = () => (modoFalso() ? new URLSearchParams(location.search).get('passkey') : null);

export const passkeySuportada = () =>
  simulacao() !== 'sem' && typeof window !== 'undefined' && typeof window.PublicKeyCredential === 'function' && !!navigator.credentials;

/** Browser error to a reason the screen can show; `cancelada` means the person closed the prompt. */
export function erroPasskey(e: unknown): FalhaPasskey {
  if (e instanceof FalhaPasskey) return e;
  const nome = (e as { name?: string } | null)?.name;
  // userVerification and residentKey are 'required': an authenticator without them answers one of these.
  const motivo: MotivoPasskey = nome === 'NotAllowedError' || nome === 'AbortError' ? 'cancelada'
    : nome === 'InvalidStateError' ? 'ja-existe'
      : nome === 'NotSupportedError' || nome === 'ConstraintError' ? 'sem-bloqueio'
        : nome === 'SecurityError' ? 'dominio' : 'outro';
  return new FalhaPasskey(motivo, TEXTOS[motivo]);
}

export function paraBase64url(dados: ArrayBuffer | ArrayBufferView): string {
  const bytes = dados instanceof ArrayBuffer ? new Uint8Array(dados) : new Uint8Array(dados.buffer, dados.byteOffset, dados.byteLength);
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function deBase64url(texto: string): ArrayBuffer {
  const b64 = texto.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes.buffer;
}

type Obj = Record<string, unknown>;
/** webauthn-rs leaves unset options as null; the browser rejects null where it expects an enum. */
const semNulos = (v: unknown): unknown => (Array.isArray(v) ? v.map(semNulos)
  : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([, x]) => x != null).map(([k, x]) => [k, semNulos(x)])) : v);
const publicKeyDe = (opcoes: unknown) => semNulos((opcoes as Obj | null)?.publicKey ?? opcoes) as Obj;
const comId = (lista: unknown) => (Array.isArray(lista) ? lista.map((c: Obj) => ({ ...c, id: deBase64url(String(c.id)) })) : undefined);

/** webauthn-rs JSON (`{publicKey}`, binary as base64url) to what `navigator.credentials.create` takes. */
export function opcoesCriacao(opcoes: unknown): PublicKeyCredentialCreationOptions {
  const pk = publicKeyDe(opcoes);
  const user = pk.user as Obj;
  return {
    ...pk,
    challenge: deBase64url(String(pk.challenge)),
    user: { ...user, id: deBase64url(String(user.id)) },
    excludeCredentials: comId(pk.excludeCredentials),
  } as unknown as PublicKeyCredentialCreationOptions;
}

export function opcoesUso(opcoes: unknown): PublicKeyCredentialRequestOptions {
  const pk = publicKeyDe(opcoes);
  return { ...pk, challenge: deBase64url(String(pk.challenge)), allowCredentials: comId(pk.allowCredentials) } as unknown as PublicKeyCredentialRequestOptions;
}

/** `toJSON()` where the browser has it; the same shape by hand on older ones. */
export function credencialJSON(c: PublicKeyCredential): unknown {
  if (typeof c.toJSON === 'function') return c.toJSON();
  const r = c.response as AuthenticatorAttestationResponse & AuthenticatorAssertionResponse;
  const response: Obj = { clientDataJSON: paraBase64url(r.clientDataJSON) };
  if (r.attestationObject) {
    response.attestationObject = paraBase64url(r.attestationObject);
    response.transports = typeof r.getTransports === 'function' ? r.getTransports() : [];
  } else {
    response.authenticatorData = paraBase64url(r.authenticatorData);
    response.signature = paraBase64url(r.signature);
    if (r.userHandle) response.userHandle = paraBase64url(r.userHandle);
  }
  return { id: c.id, rawId: paraBase64url(c.rawId), type: c.type, response, clientExtensionResults: c.getClientExtensionResults(), authenticatorAttachment: c.authenticatorAttachment ?? undefined };
}

/** Fake server options carry `falso`: answer without the browser prompt (the portal has no Windows Hello). */
async function simular(opcoes: unknown): Promise<unknown | undefined> {
  const o = opcoes as Obj | null;
  if (!o?.falso) return undefined;
  await new Promise((r) => setTimeout(r, 300));
  if (simulacao() === 'cancela') throw new FalhaPasskey('cancelada', TEXTOS.cancelada);
  return { id: typeof o.credencial === 'string' ? o.credencial : `pk-${Math.random().toString(36).slice(2, 10)}`, type: 'public-key', falsa: true };
}

async function cerimonia(opcoes: unknown, chamar: () => Promise<Credential | null>): Promise<unknown> {
  try {
    const falsa = await simular(opcoes);
    if (falsa) return falsa;
    if (!passkeySuportada()) throw new FalhaPasskey('sem-suporte', TEXTOS['sem-suporte']);
    const c = await chamar();
    if (!c) throw new FalhaPasskey('cancelada', TEXTOS.cancelada);
    return credencialJSON(c as PublicKeyCredential);
  } catch (e) {
    throw erroPasskey(e);
  }
}

export const criarPasskey = (opcoes: unknown) => cerimonia(opcoes, () => navigator.credentials.create({ publicKey: opcoesCriacao(opcoes) }));
export const usarPasskey = (opcoes: unknown) => cerimonia(opcoes, () => navigator.credentials.get({ publicKey: opcoesUso(opcoes) }));

/** Default passkey name from this browser, editable later: "Windows · Chrome". */
export function nomePasskey(ua = navigator.userAgent) {
  const sistema = /iPhone|iPad/.test(ua) ? 'iPhone' : /Android/.test(ua) ? 'Android' : /Mac OS X/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : 'Aparelho';
  const navegador = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'navegador';
  return `${sistema} · ${navegador}`;
}
