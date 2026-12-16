import { invoke, isTauri } from '@tauri-apps/api/core';
import { naWeb } from './ambiente';
import { store } from './config';

/**
 * Porteiro API (docs/PLANO-ABERTO.md). One server = one group of friends.
 * Real calls go through the Rust `api` command, which keeps the device session in the
 * Windows Credential Manager; the WebView never sees the token.
 */

export type Papel = 'dono' | 'admin' | 'membro';
export type TemaPerfil = 'papel' | 'noite' | 'lima';
export type Usuario = {
  id: string;
  nome: string;
  papel: Papel;
  avatar: string | null;
  banner: string | null;
  bio: string;
  tema: TemaPerfil;
  cor: string | null;
  /** Guest (docs/specs/convidado.md): access ends at this Unix second; null or absent for a fixed member. */
  convidadoAte?: number | null;
  /** Only from GET /api/eu (docs/specs/conta.md): login to sign in, whether a password exists, passkey count. */
  login?: string | null;
  temSenha?: boolean;
  passkeys?: number;
  /** Only from GET /api/eu on instances with communities: role in the whole instance (who sets who creates). */
  papelInstancia?: 'dono' | 'admin' | 'conta';
  /** Only from GET /api/eu on instances with communities: `permitido` is the policy; the screen compares `usados` with `limite`. */
  criacao?: { permitido: boolean; usados: number; limite: number };
};
/** Guests watch, listen and talk; the porteiro refuses rooms, Bora?, pokes, friends, invites, moderation and screen. */
export const ehConvidado = (u: Pick<Usuario, 'convidadoAte'> | null | undefined) => u?.convidadoAte != null;
/** `jogo`: game in the presence (docs/api-v05.md), null when none or older servers. */
export type Pessoa = Usuario & {
  online: boolean;
  amigo: boolean;
  sala: string | null;
  jogo: string | null;
  /** Only on my own profile: pokes waiting for me, consumed by this read (docs/api-v05.md, Cutucar). */
  cutucadas?: CutucadaPendente[];
  /** Microphone blocked by a manager in this community (phase 2): persists across reconnects. */
  silenciado?: boolean;
};
/**
 * Community inside one instance (docs/specs/multiservidor.md, phase 2): same origin and session, its own
 * rooms, people, invites and roles. `papel` is my role there.
 */
export type Comunidade = { id: string; nome: string; papel: Papel; convidadoAte: number | null; padrao: boolean; emCall: boolean; membrosConvidam?: boolean };
/** Which community a client talks to; the default one keeps the legacy routes (the desktop bridge knows them). */
export type Escopo = { id: string; padrao: boolean };
export type ConfigInstancia = { criacaoServidores: 'todos' | 'admins'; maxServidoresPorPessoa: number };
export type Banido = { usuarioId: string; nome: string; banidoEm: number };
/** Who may poke this person. Proposed route GET/PUT /api/eu/cutucadas (docs/design/v05-interface.md). */
export type ReceberCutucadas = 'todos' | 'amigos' | 'ninguem';
/** Item of `cutucadas` in my own profile: `de` is the sender's id, `criadoEm` Unix seconds. */
export type CutucadaPendente = { id: string; de: string; recado: string; criadoEm: number };
/** Room moderation (docs/api-v05.md): owner and admins only. `silenciar` acts on the whole room. */
export type AcaoModeracao = { acao: 'mover'; usuarioId: string; destinoId: string } | { acao: 'silenciar' } | { acao: 'retirar'; usuarioId: string };
/** `paiId` and `time`: CS2 sub-room ("CS · CT"), listed only while occupied (docs/api-v05.md). */
export type Sala = { id: string; nome: string; ordem: number; pessoas: number; noAr: boolean; paiId?: string | null; time?: 'ct' | 'tr' | null };
export type Convite = { id: string; link: string | null; expiraEm: string; usos: number; usosMax: number };
/** Voice server sleep (docs/api-v05.md): configured in the server .env, read only here. */
export type Dorme = { ligado: boolean; minutos: number | null; dormindo: boolean };
/** `membrosConvidam`: members may create single-use invites too (MEMBROS_CONVIDAM on the server). */
/** `comunidades` and `padraoId`: phase 2 instances only; an older one stays one icon per origin. */
export type InfoServidor = { nome: string; versao: string; dorme: Dorme | null; membrosConvidam?: boolean; comunidades?: boolean; padraoId?: string | null };
export type TipoConvite = 'membro' | 'convidado';
/** `tipo` and `sala` come from servers with guests (docs/specs/convidado.md); older ones send neither. `servidorId`: phase 2. */
export type Previa = { servidor: string; convidadoPor: string; tipo?: TipoConvite; sala?: { id: string; nome: string } | null; servidorId?: string | null };
export type TokenSala = { url: string; token: string; screen_token: string };
export type Perfil = Partial<Pick<Usuario, 'nome' | 'bio' | 'tema' | 'cor'>>;

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

const MENSAGENS: Record<number, string> = {
  0: 'Servidor fora do ar ou sem internet.',
  400: 'Dados inválidos. Confira o que digitou.',
  401: 'Sua sessão neste aparelho acabou. Peça um convite novo.',
  403: 'Só o dono ou um admin pode fazer isso.',
  404: 'Não encontrado. O link pode ter expirado ou sido revogado.',
  410: 'Este link já foi usado ou expirou. Peça outro.',
  413: 'Imagem grande demais. Escolha um arquivo menor.',
  415: 'Formato não aceito. Use uma imagem PNG, JPG ou WebP.',
  422: 'O servidor não conseguiu ler essa imagem. Tente outra.',
  429: 'Muitas tentativas. Espere um minuto.',
  500: 'O servidor teve um erro interno. Tente de novo em instantes.',
  502: 'O servidor de voz não respondeu. Tente de novo em instantes.',
  503: 'Servidor ocupado. Tente de novo em alguns segundos.',
  504: 'O servidor demorou demais para responder. Tente de novo.',
};

/** Text for an HTTP status the porteiro sent without its own `erro` message. */
export const mensagemDe = (status: number) =>
  MENSAGENS[status] ?? `O servidor recusou o pedido (código ${status}). Atualize o app e tente de novo.`;

/**
 * Central 401: the Rust side already dropped the device session. App listens and goes to the
 * entry screen. Routes that answer 401 for a bad code (not a dead session) are left out.
 */
const ouvintesSessao = new Set<(servidor: string) => void>();
export function aoPerderSessao(f: (servidor: string) => void) {
  ouvintesSessao.add(f);
  return () => void ouvintesSessao.delete(f);
}
const rotaDeCodigo = (metodo: string, rota: string) =>
  rota === '/api/aparelhos/entrar' || rota.startsWith('/api/entrar/') || rota.startsWith('/api/recuperacoes/') || /^\/api\/convites\/[^/]+\/aceitar$/.test(rota) || (metodo === 'GET' && /^\/api\/convites\/[^/]+$/.test(rota));

export type RespostaBora = 'dentro' | '10min' | 'nao';
export type Bora = {
  id: string; autor: string; sala: string | null; recado: string; criadoEm: number; expiraEm: number;
  respostas: { usuario: string; resposta: RespostaBora; em: number }[];
};
const RESPOSTAS: readonly RespostaBora[] = ['dentro', '10min', 'nao'];
export const lerBora = (o: Record<string, unknown>): Bora => ({
  id: String(o.id ?? ''),
  autor: String(o.autor ?? ''),
  sala: typeof o.sala === 'string' ? o.sala : null,
  recado: typeof o.recado === 'string' ? o.recado : '',
  criadoEm: Number(o.criado_em) || 0,
  expiraEm: Number(o.expira_em) || 0,
  respostas: (Array.isArray(o.respostas) ? o.respostas : [])
    .map((r: Record<string, unknown>) => ({ usuario: String(r.usuario ?? ''), resposta: r.resposta as RespostaBora, em: Number(r.em) || 0 }))
    .filter((r) => RESPOSTAS.includes(r.resposta)),
});

/** One of my logged-in devices (GET /api/eu/aparelhos). Times in Unix seconds. */
export type Aparelho = { id: string; nomeAparelho: string; criadoEm: number; ultimoUso: number; atual: boolean };
export const lerAparelho = (o: Record<string, unknown>): Aparelho => ({
  id: String(o.id ?? ''),
  nomeAparelho: typeof o.nome_aparelho === 'string' && o.nome_aparelho ? o.nome_aparelho : 'Aparelho sem nome',
  criadoEm: Number(o.criado_em) || 0,
  ultimoUso: Number(o.ultimo_uso) || 0,
  atual: o.atual === true,
});

/** One of my passkeys (GET /api/conta/passkeys). Times in Unix seconds. */
export type PasskeyConta = { id: string; nome: string; criadoEm: number; ultimoUso: number };
/** Short device code for the PC app (POST /api/entrar/codigo); `consulta` is what the app polls with. */
export type CodigoAparelho = { codigoCurto: string; consulta: string; expiraEm: number };
export type ConsultaCodigo = { estado: 'esperando' } | { estado: 'vencido' } | { estado: 'entrou'; eu: Usuario };
export type PreviaAparelho = { nomeAparelho: string; criadoEm: number };
export type PreviaRecuperacao = { nome: string; login: string | null; expiraEm: number };
export type LinkRecuperacao = { url: string; expiraEm: number };

export interface Servidor {
  readonly url: string;
  /** Community this client talks to (phase 2); absent on an older instance. */
  readonly escopo?: Escopo;
  temSessao(): Promise<boolean>;
  // Communities (phase 2). Instance-wide: the list, creation and the instance settings (instance owner).
  comunidades(): Promise<Comunidade[]>;
  /** 201 with me as owner; 403 by policy or for a guest; 409 `limite_servidores_por_pessoa`. */
  criarComunidade(nome: string): Promise<Comunidade>;
  configInstancia(): Promise<ConfigInstancia>;
  salvarInstancia(dados: Partial<ConfigInstancia>): Promise<ConfigInstancia>;
  // This community (needs `escopo`): settings (owner) and moderation (owner and admins, local hierarchy).
  configComunidade(): Promise<Comunidade>;
  salvarComunidade(dados: { nome?: string; membrosConvidam?: boolean }): Promise<Comunidade>;
  /** Kicks from this community: voice and screen end; a fixed account may come back by invite. */
  expulsar(id: string): Promise<void>;
  /** Ban also kicks and blocks any invite until unbanned. */
  banir(id: string, banido: boolean): Promise<void>;
  /** Blocks publishing the microphone here, also after reconnecting; listening and chat stay. */
  silenciar(id: string, silenciado: boolean): Promise<void>;
  banimentos(): Promise<Banido[]>;
  /**
   * Phase 2 accept: with a fixed session it joins with my own account (`{}`); without one it creates the
   * account (`nome`, `login?`). `servidorId`: the community to open.
   */
  participar(codigo: string, conta?: { nome: string; login?: string }): Promise<Usuario & { salaId?: string | null; servidorId: string | null }>;
  info(): Promise<InfoServidor>;
  previa(codigo: string): Promise<Previa>;
  /** `salaId`: the invite's room, where the app goes straight in (null: the first room). */
  aceitar(codigo: string, nome: string, login?: string): Promise<Usuario & { salaId?: string | null }>;
  // Account (docs/specs/conta.md). WebAuthn options are the porteiro's JSON; the ceremony rides an HttpOnly cookie.
  definirLogin(login: string): Promise<void>;
  /** `atual` is required when a password exists; a wrong one is 403. */
  definirSenha(nova: string, atual?: string): Promise<void>;
  removerSenha(atual: string): Promise<void>;
  passkeys(): Promise<PasskeyConta[]>;
  opcoesPasskey(): Promise<unknown>;
  registrarPasskey(credencial: unknown, nome: string): Promise<string>;
  /** 409 when it is the last way in and there is no password. */
  removerPasskey(id: string): Promise<void>;
  /** 401 is always "Usuário ou senha inválidos": the screen never says whether the login exists. */
  entrarSenha(login: string, senha: string): Promise<Usuario>;
  opcoesEntrarPasskey(): Promise<unknown>;
  entrarPasskey(credencial: unknown): Promise<Usuario>;
  pedirCodigo(): Promise<CodigoAparelho>;
  consultarCodigo(consulta: string): Promise<ConsultaCodigo>;
  /** 404 (generic) for a wrong or expired code. */
  previaAparelho(codigoCurto: string): Promise<PreviaAparelho>;
  autorizarAparelho(codigoCurto: string): Promise<void>;
  /** Owner for anyone, admin for members: a one-time link valid for 24 h. */
  gerarRecuperacao(id: string): Promise<LinkRecuperacao>;
  previaRecuperacao(codigo: string): Promise<PreviaRecuperacao>;
  opcoesRecuperacao(codigo: string): Promise<unknown>;
  /** Both replace the old ways in and end the other sessions. `login` is required when the account has none. */
  recuperarPasskey(codigo: string, credencial: unknown): Promise<Usuario>;
  recuperarSenha(codigo: string, nova: string, login?: string): Promise<Usuario>;
  /** My data as JSON (GET /api/eu/dados), for "Baixar meus dados". */
  dados(): Promise<unknown>;
  /** Options to confirm the deletion with one of my passkeys (ceremony in a cookie, like sign-in). */
  opcoesExclusao(): Promise<unknown>;
  /** DELETE /api/eu/conta: 204; 403 refused proof; 409 for the owner (transfer ownership first); 429. */
  excluirConta(prova: { senha_atual: string } | { credencial: unknown }): Promise<void>;
  linkAparelho(): Promise<string>;
  entrarAparelho(codigo: string): Promise<Usuario>;
  /** My devices, most recently used first; the porteiro answers 409 for the current one on DELETE. */
  aparelhos(): Promise<Aparelho[]>;
  removerAparelho(id: string): Promise<void>;
  /** Ticket for one upload test (20 s, tied to the session); null on an older server (404), which takes no ticket. */
  autorizarUpload(): Promise<string | null>;
  sair(): Promise<void>;
  eu(): Promise<Usuario>;
  perfil(dados: Perfil): Promise<Usuario>;
  imagem(tipo: 'avatar' | 'banner', webp: Blob): Promise<Usuario>;
  pessoas(): Promise<Pessoa[]>;
  amigo(id: string, sim: boolean): Promise<void>;
  remover(id: string): Promise<void>;
  /** Owner only: PUT /api/pessoas/{id}/cargo. */
  cargo(id: string, cargo: 'admin' | 'membro'): Promise<void>;
  salas(): Promise<Sala[]>;
  criarSala(nome: string): Promise<Sala>;
  renomearSala(id: string, nome: string): Promise<Sala>;
  apagarSala(id: string): Promise<void>;
  token(salaId: string): Promise<TokenSala>;
  /** POST /api/salas/{pai}/cs2/token: the id of the team sub-room (the voice token comes from `token`). */
  tokenCs2(paiId: string, time: 'ct' | 'tr'): Promise<string>;
  convites(): Promise<Convite[]>;
  /**
   * `usos` > 1 makes a group link (owner and admins only). Defaults: 1 use, 7 days.
   * `tipo: 'convidado'` uses the porteiro's guest defaults (1 day, 10 uses); `salaId` is where the person lands.
   */
  criarConvite(opcoes?: { usos?: number; dias?: number; tipo?: TipoConvite; salaId?: string | null }): Promise<Convite>;
  revogarConvite(id: string): Promise<void>;
  /** PUT /api/eu/jogo; "" clears. */
  jogo(nome: string): Promise<void>;
  cutucadas(): Promise<ReceberCutucadas>;
  salvarCutucadas(receber: ReceberCutucadas): Promise<void>;
  /** POST /api/cutucar. 429 = the 30 s limit for that person, 403 = their preference refused. */
  cutucar(para: string, recado: string): Promise<void>;
  moderar(salaId: string, acao: AcaoModeracao): Promise<void>;
  /** "Bora?": open calls to play (2 h), newest first. */
  boras(): Promise<Bora[]>;
  criarBora(opcoes: { sala?: string; recado?: string }): Promise<string>;
  responderBora(id: string, resposta: RespostaBora): Promise<void>;
  encerrarBora(id: string): Promise<void>;
  /** Web Push (phone notices): the server key, then this browser's subscription. */
  pushChave(): Promise<string>;
  pushInscrever(inscricao: { endpoint: string; p256dh: string; auth: string }): Promise<void>;
  pushRemover(endpoint: string): Promise<void>;
}

const nomeAparelho = () => {
  const ua = navigator.userAgent;
  if (/iPhone|iPad|iPod/.test(ua)) return 'iPhone (navegador)';
  if (/Android/.test(ua)) return 'Celular Android (navegador)';
  if (naWeb()) return 'Navegador';
  return ua.includes('Windows') ? 'PC com Windows' : 'Computador';
};

// The porteiro is written in another thread; accept snake_case and short names alike.
const str = (v: unknown) => (typeof v === 'string' ? v : v == null ? '' : String(v));
const opt = (v: unknown) => (typeof v === 'string' && v ? v : null);

/**
 * Avatar and banner: the porteiro sends the relative path `/media/<hash>.webp` (older builds a
 * bare hash). Both become an absolute URL on the server; a relative path would hit tauri.localhost.
 */
const midia = (v: unknown, base?: string) => {
  const s = opt(v);
  if (!s || !base) return s;
  if (/^[0-9a-f]{64}$/.test(s)) return `${base}/media/${s}.webp`;
  return s.startsWith('/media/') ? base + s : s;
};

export function lerUsuario(o: Record<string, unknown>, base?: string): Usuario {
  const tema = str(o.tema_perfil ?? o.tema);
  const papel = str(o.papel);
  return {
    id: str(o.id),
    nome: str(o.nome),
    papel: papel === 'dono' || papel === 'admin' ? papel : 'membro',
    avatar: midia(o.avatar ?? o.avatar_url, base),
    banner: midia(o.banner ?? o.banner_url, base),
    bio: str(o.bio),
    tema: tema === 'noite' || tema === 'lima' ? tema : 'papel',
    cor: opt(o.cor),
    convidadoAte: typeof o.convidado_ate === 'number' ? o.convidado_ate : null,
    ...('login' in o || 'tem_senha' in o || 'passkeys' in o
      ? { login: opt(o.login), temSenha: o.tem_senha === true, passkeys: Number(o.passkeys) || 0 } : {}),
    ...(typeof o.papel_instancia === 'string'
      ? { papelInstancia: o.papel_instancia === 'dono' || o.papel_instancia === 'admin' ? o.papel_instancia : 'conta' } : {}),
    ...(o.criacao_servidores && typeof o.criacao_servidores === 'object' ? { criacao: lerCriacao(o.criacao_servidores as Record<string, unknown>) } : {}),
  };
}
const lerCriacao = (o: Record<string, unknown>) => ({ permitido: o.permitido === true, usados: Number(o.usados) || 0, limite: Number(o.limite) || 0 });
export const lerComunidade = (o: Record<string, unknown>): Comunidade => {
  const papel = str(o.papel);
  return {
    id: str(o.id),
    nome: str(o.nome),
    papel: papel === 'dono' || papel === 'admin' ? papel : 'membro',
    convidadoAte: typeof o.convidado_ate === 'number' ? o.convidado_ate : null,
    padrao: o.padrao === true,
    emCall: o.em_call === true,
    ...(typeof o.membros_convidam === 'boolean' ? { membrosConvidam: o.membros_convidam } : {}),
  };
};
const lerInstancia = (o: Record<string, unknown>): ConfigInstancia => ({
  criacaoServidores: o.criacao_servidores === 'admins' ? 'admins' : 'todos',
  maxServidoresPorPessoa: Number(o.max_servidores_por_pessoa) || 1,
});
const lerCutucada = (o: Record<string, unknown>): CutucadaPendente => ({
  id: str(o.id),
  de: str(o.de),
  recado: str(o.recado).slice(0, 80),
  criadoEm: Number(o.criado_em) || 0,
});
const lerPessoa = (o: Record<string, unknown>, base?: string): Pessoa => ({
  ...lerUsuario(o, base),
  online: !!o.online,
  amigo: !!o.amigo,
  sala: opt(o.sala ?? o.sala_id),
  jogo: opt(o.jogo),
  ...(typeof o.silenciado === 'boolean' ? { silenciado: o.silenciado } : {}),
  cutucadas:Array.isArray(o.cutucadas) ? (o.cutucadas as Record<string, unknown>[]).map(lerCutucada).filter((c) => c.id && c.de) : undefined,
});
const receberDe = (v: unknown): ReceberCutucadas => (v === 'amigos' || v === 'ninguem' ? v : 'todos');
/** Older servers have no `dorme`: null, and the page says the server does not report it. */
export const lerDorme = (v: unknown): Dorme | null => {
  const o = v as Record<string, unknown> | null;
  if (!o || typeof o !== 'object' || typeof o.ligado !== 'boolean') return null;
  return { ligado: o.ligado, minutos: typeof o.minutos === 'number' ? o.minutos : null, dormindo: o.dormindo === true };
};
const lerSala = (o: Record<string, unknown>): Sala => ({
  id: str(o.id),
  nome: str(o.nome),
  ordem: Number(o.ordem) || 0,
  pessoas: Number(o.pessoas) || 0,
  noAr: !!(o.no_ar ?? o.noAr),
  paiId: opt(o.pai_id),
  time: o.time === 'ct' || o.time === 'tr' ? o.time : null,
});
// expira_em comes in Unix seconds from the porteiro.
const quando = (v: unknown) => (typeof v === 'number' ? new Date(v * 1000).toISOString() : str(v));
const lerConvite = (o: Record<string, unknown>): Convite => ({
  id: str(o.id),
  link: opt(o.link ?? o.url),
  expiraEm: quando(o.expira_em ?? o.expiraEm),
  usos: Number(o.usos) || 0,
  usosMax: Number(o.usos_max ?? o.usosMax) || 1,
});
type Obj = Record<string, unknown>;
const lista = (v: unknown, chave: string): Obj[] =>
  Array.isArray(v) ? v : Array.isArray((v as Obj | null)?.[chave]) ? ((v as Obj)[chave] as Obj[]) : [];

/** Web app: same-origin fetch; the session cookie goes along and writes carry the web header. */
async function viaNavegador(url: string, metodo: string, rota: string, corpo?: unknown, webp?: Blob) {
  const resposta = await fetch(`${url.replace(/\/+$/, '')}${rota}`, {
    method: metodo,
    credentials: 'same-origin',
    cache: 'no-store',
    redirect: 'error',
    headers: { 'x-stackcall-web': '1', ...(webp ? { 'content-type': 'image/webp' } : corpo !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: webp ?? (corpo !== undefined ? JSON.stringify(corpo) : undefined),
  });
  const texto = await resposta.text();
  let json: unknown = null;
  try {
    json = texto ? JSON.parse(texto) : null;
  } catch {
    json = null;
  }
  return { status: resposta.status, corpo: json };
}

const lerPasskey = (o: Obj): PasskeyConta => ({
  id: str(o.id), nome: str(o.nome) || 'Passkey', criadoEm: Number(o.criado_em) || 0, ultimoUso: Number(o.ultimo_uso) || 0,
});
/** Options may come bare (`{publicKey}`) or wrapped in `opcoes`. */
const opcoesDe = (o: Obj) => (o.opcoes && typeof o.opcoes === 'object' ? o.opcoes : o);

export function servidorReal(url: string, escopo?: Escopo): Servidor {
  async function chamar(metodo: string, rota: string, corpo?: unknown, webp?: Blob): Promise<Obj> {
    return (await bruto(metodo, rota, corpo, webp)).corpo;
  }
  /** Like `chamar`, keeping the status (202 "still waiting" on the device code). */
  async function bruto(metodo: string, rota: string, corpo?: unknown, webp?: Blob): Promise<{ status: number; corpo: Obj }> {
    if (!isTauri() && !naWeb()) throw new ApiError(0, 'Abra pelo app do Stackcall.');
    let r: { status: number; corpo: unknown };
    try {
      r = naWeb() ? await viaNavegador(url, metodo, rota, corpo, webp) : await invoke('api', {
        chamada: {
          servidor: url, metodo, rota, corpo: corpo ?? null,
          bytes: webp ? Array.from(new Uint8Array(await webp.arrayBuffer())) : null,
          tipo: webp ? 'image/webp' : null,
        },
      });
    } catch (e) {
      throw new ApiError(0, typeof e === 'string' ? e : MENSAGENS[0]);
    }
    if (r.status >= 400) {
      if (r.status === 401 && !rotaDeCodigo(metodo, rota)) ouvintesSessao.forEach((f) => f(url));
      const msg = (r.corpo as Obj | null)?.erro;
      throw new ApiError(r.status, typeof msg === 'string' && msg ? msg : mensagemDe(r.status));
    }
    return { status: r.status, corpo: (r.corpo ?? {}) as Obj };
  }
  const base = url.replace(/\/+$/, '');
  const usuarioDe = (o: Obj) => lerUsuario((o.usuario as Obj) ?? o, base);
  const c = encodeURIComponent;
  // Community routes: the default community keeps the legacy paths (they act on it, and the desktop
  // bridge registers screen tokens only from /api/salas/{id}/token); any other goes under /api/servidores/{id}.
  const com = escopo ? `/api/servidores/${c(escopo.id)}` : null;
  const p = escopo && !escopo.padrao ? com! : '/api';
  const daComunidade = () => {
    if (!com) throw new ApiError(404, 'Este servidor ainda não tem comunidades. Atualize o servidor.');
    return com;
  };
  return {
    url,
    escopo,
    comunidades: async () => lista(await chamar('GET', '/api/servidores'), 'servidores').map(lerComunidade),
    criarComunidade: async (nome) => lerComunidade(await chamar('POST', '/api/servidores', { nome })),
    configInstancia: async () => lerInstancia(await chamar('GET', '/api/instancia/config')),
    salvarInstancia: async (d) => lerInstancia(await chamar('PATCH', '/api/instancia/config', {
      ...(d.criacaoServidores ? { criacao_servidores: d.criacaoServidores } : {}),
      ...(d.maxServidoresPorPessoa ? { max_servidores_por_pessoa: d.maxServidoresPorPessoa } : {}),
    })),
    configComunidade: async () => lerComunidade(await chamar('GET', daComunidade())),
    salvarComunidade: async (d) => lerComunidade(await chamar('PATCH', daComunidade(), {
      ...(d.nome !== undefined ? { nome: d.nome } : {}),
      ...(d.membrosConvidam !== undefined ? { membros_convidam: d.membrosConvidam } : {}),
    })),
    expulsar: async (id) => void (await chamar('DELETE', `${daComunidade()}/pessoas/${c(id)}`)),
    banir: async (id, banido) => void (await chamar('PUT', `${daComunidade()}/pessoas/${c(id)}/banimento`, { banido })),
    silenciar: async (id, silenciado) => void (await chamar('PUT', `${daComunidade()}/pessoas/${c(id)}/silencio`, { silenciado })),
    banimentos: async () => lista(await chamar('GET', `${daComunidade()}/banimentos`), 'banimentos')
      .map((o) => ({ usuarioId: str(o.usuario_id), nome: str(o.nome) || 'Sem nome', banidoEm: Number(o.banido_em) || 0 })),
    participar: async (codigo, conta) => {
      const o = await chamar('POST', `/api/convites/${c(codigo)}/participar`, conta
        ? { nome: conta.nome, ...(conta.login ? { login: conta.login } : {}), aparelho: nomeAparelho(), web: naWeb() } : {});
      return { ...usuarioDe(o), salaId: opt(o.sala_id), servidorId: opt(o.servidor_id) };
    },
    // On the web the HttpOnly cookie is invisible to the page: asking /api/eu is the only check.
    temSessao: async () => (isTauri() ? invoke<boolean>('sessao_existe', { servidor: url }).catch(() => false)
      : naWeb() ? viaNavegador(url, 'GET', '/api/eu').then((r) => r.status === 200, () => false) : false),
    info: async () => {
      const o = await chamar('GET', '/api/servidor');
      return {
        nome: str(o.nome) || new URL(url).hostname, versao: str(o.versao), dorme: lerDorme(o.dorme), membrosConvidam: o.membros_convidam === true,
        comunidades: o.comunidades === true, padraoId: opt(o.servidor_padrao_id),
      };
    },
    previa: async (codigo) => {
      const o = await chamar('GET', `/api/convites/${c(codigo)}`);
      const sala = o.sala as Obj | null | undefined;
      return {
        servidor: str(o.servidor_nome ?? o.servidor ?? o.nome), servidorId: opt(o.servidor_id), convidadoPor: str(o.convidado_por ?? o.convidadoPor),
        tipo: o.tipo === 'convidado' ? 'convidado' : 'membro',
        sala: sala && typeof sala === 'object' && str(sala.id) ? { id: str(sala.id), nome: str(sala.nome) } : null,
      };
    },
    aceitar: async (codigo, nome, login) => {
      const o = await chamar('POST', `/api/convites/${c(codigo)}/aceitar`, { nome, ...(login ? { login } : {}), aparelho: nomeAparelho(), web: naWeb() });
      return { ...usuarioDe(o), salaId: opt(o.sala_id) };
    },
    definirLogin: async (login) => void (await chamar('PUT', '/api/conta/login', { login })),
    definirSenha: async (nova, atual) => void (await chamar('PUT', '/api/conta/senha', atual ? { atual, nova } : { nova })),
    removerSenha: async (atual) => void (await chamar('DELETE', '/api/conta/senha', { atual })),
    passkeys: async () => lista(await chamar('GET', '/api/conta/passkeys'), 'passkeys').map(lerPasskey),
    opcoesPasskey: async () => opcoesDe(await chamar('POST', '/api/conta/passkeys/opcoes', {})),
    registrarPasskey: async (credencial, nome) => str((await chamar('POST', '/api/conta/passkeys', { credencial, nome })).id),
    removerPasskey: async (id) => void (await chamar('DELETE', `/api/conta/passkeys/${c(id)}`)),
    entrarSenha: async (login, senha) => usuarioDe(await chamar('POST', '/api/entrar/senha', { login, senha, aparelho: nomeAparelho(), web: naWeb() })),
    opcoesEntrarPasskey: async () => opcoesDe(await chamar('POST', '/api/entrar/passkey/opcoes', {})),
    entrarPasskey: async (credencial) => usuarioDe(await chamar('POST', '/api/entrar/passkey', { credencial, aparelho: nomeAparelho(), web: naWeb() })),
    pedirCodigo: async () => {
      const o = await chamar('POST', '/api/entrar/codigo', { aparelho: nomeAparelho() });
      if (typeof o.codigo_curto !== 'string' || typeof o.consulta !== 'string') throw new ApiError(502, 'Resposta inesperada do servidor.');
      return { codigoCurto: o.codigo_curto, consulta: o.consulta, expiraEm: Number(o.expira_em) || 0 };
    },
    consultarCodigo: async (consulta) => {
      try {
        const r = await bruto('POST', '/api/entrar/codigo/consulta', { consulta, aparelho: nomeAparelho() });
        return r.status === 202 ? { estado: 'esperando' } : { estado: 'entrou', eu: usuarioDe(r.corpo) };
      } catch (e) {
        if (e instanceof ApiError && e.status === 410) return { estado: 'vencido' };
        throw e;
      }
    },
    previaAparelho: async (codigo) => {
      const o = await chamar('GET', `/api/aparelhos/autorizar/${c(codigo)}`);
      return { nomeAparelho: str(o.nome_aparelho) || 'Aparelho sem nome', criadoEm: Number(o.criado_em) || 0 };
    },
    autorizarAparelho: async (codigo) => void (await chamar('POST', '/api/aparelhos/autorizar', { codigo_curto: codigo })),
    gerarRecuperacao: async (id) => {
      const o = await chamar('POST', `/api/pessoas/${c(id)}/recuperacao`, {});
      return { url: str(o.url), expiraEm: Number(o.expira_em) || 0 };
    },
    previaRecuperacao: async (codigo) => {
      const o = await chamar('GET', `/api/recuperacoes/${c(codigo)}`);
      return { nome: str(o.nome), login: opt(o.login), expiraEm: Number(o.expira_em) || 0 };
    },
    opcoesRecuperacao: async (codigo) => opcoesDe(await chamar('POST', `/api/recuperacoes/${c(codigo)}/passkey/opcoes`, {})),
    recuperarPasskey: async (codigo, credencial) => usuarioDe(await chamar('POST', `/api/recuperacoes/${c(codigo)}/passkey`, { credencial, aparelho: nomeAparelho(), web: naWeb() })),
    dados: async () => chamar('GET', '/api/eu/dados'),
    opcoesExclusao: async () => opcoesDe(await chamar('POST', '/api/eu/exclusao/passkey/opcoes', {})),
    excluirConta: async (prova) => void (await chamar('DELETE', '/api/eu/conta', prova)),
    recuperarSenha: async (codigo, nova, login) => usuarioDe(await chamar('POST', `/api/recuperacoes/${c(codigo)}/senha`, { ...(login ? { login } : {}), nova, aparelho: nomeAparelho(), web: naWeb() })),
    linkAparelho: async () => {
      const o = await chamar('POST', '/api/aparelhos/link');
      return str(o.url ?? o.link);
    },
    entrarAparelho: async (codigo) => usuarioDe(await chamar('POST', '/api/aparelhos/entrar', { codigo, aparelho: nomeAparelho(), web: naWeb() })),
    aparelhos: async () => {
      const o = await chamar('GET', '/api/eu/aparelhos');
      return (Array.isArray(o) ? o : []).map(lerAparelho);
    },
    removerAparelho: async (id) => void (await chamar('DELETE', `/api/eu/aparelhos/${c(id)}`)),
    autorizarUpload: async () => {
      try {
        const token = (await chamar('POST', '/api/upload-test/autorizacao', {})).token;
        if (typeof token !== 'string' || !token) throw new ApiError(502, 'Resposta inesperada do servidor.');
        return token;
      } catch (e) {
        if (e instanceof ApiError && e.status === 404) return null;
        throw e;
      }
    },
    sair: async () => void (await chamar('POST', '/api/sair').catch(() => undefined)),
    eu: async () => usuarioDe(await chamar('GET', '/api/eu')),
    perfil: async ({ tema, ...resto }) => usuarioDe(await chamar('PATCH', '/api/eu/perfil', tema ? { ...resto, tema_perfil: tema } : resto)),
    imagem: async (tipo, webp) => usuarioDe(await chamar('PUT', `/api/eu/${tipo}`, undefined, webp)),
    pessoas: async () => lista(await chamar('GET', `${p}/pessoas`), 'pessoas').map((o) => lerPessoa(o, base)),
    amigo: async (id, sim) => void (await chamar(sim ? 'POST' : 'DELETE', `${p}/amigos/${c(id)}`)),
    remover: async (id) => void (await chamar('DELETE', `/api/pessoas/${c(id)}`)),
    cargo: async (id, cargo) => void (await chamar('PUT', `${p}/pessoas/${c(id)}/cargo`, { cargo })),
    salas: async () => lista(await chamar('GET', `${p}/salas`), 'salas').map(lerSala).sort((a, b) => a.ordem - b.ordem),
    criarSala: async (nome) => lerSala(await chamar('POST', `${p}/salas`, { nome })),
    renomearSala: async (id, nome) => lerSala(await chamar('PATCH', `${p}/salas/${c(id)}`, { nome })),
    apagarSala: async (id) => void (await chamar('DELETE', `${p}/salas/${c(id)}`)),
    token: async (salaId) => {
      const o = await chamar('POST', `${p}/salas/${c(salaId)}/token`);
      if (typeof o.url !== 'string' || typeof o.token !== 'string') throw new ApiError(502, 'Resposta inesperada do servidor.');
      // A guest may get no screen token (no screen publishing, docs/specs/convidado.md); the app hides "Transmitir" then.
      return { url: o.url, token: o.token, screen_token: typeof o.screen_token === 'string' ? o.screen_token : '' };
    },
    tokenCs2: async (paiId, time) => {
      const o = await chamar('POST', `${p}/salas/${c(paiId)}/cs2/token`, { time });
      if (typeof o.sala_id !== 'string') throw new ApiError(502, 'Resposta inesperada do servidor.');
      return o.sala_id;
    },
    convites: async () => lista(await chamar('GET', `${p}/convites`), 'convites')
      .filter((o) => !o.revogado && !(typeof o.expira_em === 'number' && o.expira_em * 1000 < Date.now()) && Number(o.usos) < Number(o.usos_max ?? 1))
      .map(lerConvite),
    // The porteiro reads a JSON body here (axum answers 415 without one), so send an empty object.
    criarConvite: async (opcoes) => {
      const sala = opcoes?.salaId ? { sala_id: opcoes.salaId } : {};
      // Guest: no usos_max/dias, so the porteiro applies its guest defaults (1 day, 10 uses).
      const corpo = opcoes?.tipo === 'convidado' ? { tipo: 'convidado', ...sala } : { usos_max: opcoes?.usos ?? 1, dias: opcoes?.dias ?? 7, ...sala };
      return lerConvite(await chamar('POST', `${p}/convites`, corpo));
    },
    revogarConvite: async (id) => void (await chamar('DELETE', `${p}/convites/${c(id)}`)),
    jogo: async (nome) => void (await chamar('PUT', `${p}/eu/jogo`, { jogo: nome })),
    cutucadas: async () => receberDe((await chamar('GET', '/api/eu/cutucadas')).receber),
    salvarCutucadas: async (receber) => void (await chamar('PUT', '/api/eu/cutucadas', { receber })),
    cutucar: async (para, recado) => void (await chamar('POST', `${p}/cutucar`, { para, recado })),
    moderar: async (salaId, a) => void (await chamar('POST', `${p}/salas/${c(salaId)}/moderacao/${a.acao}`,
      a.acao === 'mover' ? { usuario_id: a.usuarioId, destino_id: a.destinoId } : a.acao === 'retirar' ? { usuario_id: a.usuarioId } : {})),
    boras: async () => {
      const o = await chamar('GET', `${p}/boras`);
      return (Array.isArray(o) ? o : []).map(lerBora);
    },
    criarBora: async ({ sala, recado }) => str((await chamar('POST', `${p}/boras`, { ...(sala ? { sala } : {}), recado: recado ?? '' })).id),
    responderBora: async (id, resposta) => void (await chamar('POST', `${p}/boras/${c(id)}/resposta`, { resposta })),
    encerrarBora: async (id) => void (await chamar('DELETE', `${p}/boras/${c(id)}`)),
    pushChave: async () => str((await chamar('GET', '/api/push/chave')).chave),
    pushInscrever: async (inscricao) => void (await chamar('POST', '/api/push', inscricao)),
    pushRemover: async (endpoint) => void (await chamar('DELETE', '/api/push', { endpoint })),
  };
}

const MB = 1024 * 1024;
const UPLOAD_VALE_MS = 24 * 60 * 60 * 1000;
let medindo: { servidor: string; promessa: Promise<number | null> } | null = null;

/** Upload measured for this server in the last 24 h, or null. */
export function uploadGuardado(servidor: string): number | null {
  try {
    const o = JSON.parse(store.get('upload') ?? 'null') as { mbps: number; at: number; servidor: string } | null;
    return o && o.servidor === servidor && Date.now() - o.at < UPLOAD_VALE_MS && o.mbps > 0 ? o.mbps : null;
  } catch {
    return null;
  }
}

/**
 * Saved upload when fresh; otherwise one test at a time per server, saved for 24 h. `autorizar` asks the
 * porteiro for the test ticket (null: older server, no ticket); a refused ticket ends as "sem resposta".
 */
export function uploadMedido(servidor: string, refazer = false, autorizar?: () => Promise<string | null>): Promise<number | null> {
  const guardado = refazer ? null : uploadGuardado(servidor);
  if (guardado !== null) return Promise.resolve(guardado);
  if (medindo?.servidor === servidor) return medindo.promessa;
  const medir = async () => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      // The desktop authorization runs over IPC and cannot take a fetch signal.
      const ticket = autorizar ? await Promise.race([
        autorizar(),
        new Promise<never>((_, reject) => { timer = setTimeout(reject, 5000); }),
      ]) : null;
      clearTimeout(timer);
      const mbps = await medirUpload(servidor, 5, ticket);
      if (mbps !== null) {
        try { store.set('upload', JSON.stringify({ mbps, at: Date.now(), servidor })); } catch { /* optional cache */ }
      }
      return mbps;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  };
  const promessa = medir().finally(() => {
    if (medindo?.promessa === promessa) medindo = null;
  });
  medindo = { servidor, promessa };
  return promessa;
}

/** Mbit/s of one connection, counting only requests of 1 MB or more (the slow TCP start is left out). */
export function taxaUpload(amostras: { bytes: number; ms: number }[]) {
  const grandes = amostras.filter((a) => a.bytes >= MB);
  const usadas = grandes.length ? grandes : amostras;
  const bytes = usadas.reduce((t, a) => t + a.bytes, 0);
  const ms = usadas.reduce((t, a) => t + a.ms, 0);
  return ms > 0 ? (bytes * 8) / (ms / 1000) / 1e6 : 0;
}

/**
 * Upload speed in Mbit/s against `POST /api/upload-test`, two connections in parallel; null when unreachable.
 * `ticket` (from POST /api/upload-test/autorizacao) goes as a Bearer token on every sample of this test.
 */
export async function medirUpload(url: string, segundos = 5, ticket?: string | null) {
  const alvo = url.replace(/\/+$/, '') + '/api/upload-test';
  const fim = performance.now() + segundos * 1000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), segundos * 1000 + 2000);
  const conexao = async () => {
    const amostras: { bytes: number; ms: number }[] = [];
    // Two lanes of at most 8 MiB leave room for four tests in the server's 64 MiB/min window.
    for (let size = MB / 4, sentBytes = 0; sentBytes + size <= 8 * MB;) {
      const sent = performance.now();
      const response = await fetch(alvo, {
        method: 'POST', body: new Uint8Array(size), cache: 'no-store', signal: controller.signal,
        headers: ticket ? { authorization: `Bearer ${ticket}` } : undefined,
      });
      if (response.status === 429) break;
      if (!response.ok) throw new Error(String(response.status));
      const ms = performance.now() - sent;
      amostras.push({ bytes: size, ms });
      sentBytes += size;
      if (performance.now() >= fim) break;
      if (ms < 1000) size *= 2;
    }
    return taxaUpload(amostras);
  };
  try {
    const [a, b] = await Promise.all([conexao(), conexao()]);
    return a + b || null;
  } catch {
    controller.abort(); // stop the other lane if one failed
    return null;
  } finally {
    clearTimeout(timer);
  }
}
