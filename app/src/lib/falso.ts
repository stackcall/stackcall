import { ApiError, type Aparelho, type Bora, type Convite, type Pessoa, type ReceberCutucadas, type Sala, type Servidor, type Usuario } from './servidor';

/**
 * Fake server for development and tests (`?demo=1` or VITE_SERVIDOR_FALSO=1 in dev).
 * Same contract as the porteiro; data lives in memory.
 */
export const modoFalso = () =>
  import.meta.env.DEV && (import.meta.env.VITE_SERVIDOR_FALSO === '1' || new URLSearchParams(location.search).has('demo'));

const espera = (ms = 250) => (import.meta.env.MODE === 'test' ? Promise.resolve() : new Promise((r) => setTimeout(r, ms)));

const pessoa = (id: string, nome: string, p: Partial<Pessoa> = {}): Pessoa => ({
  id, nome, papel: 'membro', avatar: null, banner: null, bio: '', tema: 'papel', cor: null,
  online: true, amigo: false, sala: 'cs', jogo: null, ...p,
});

export function servidorFalso(url = 'https://galera.exemplo'): Servidor {
  // Only the demo's own server starts signed in; another server (an invite from outra.turma) has
  // no credential on this PC, like the real app.
  let sessao = url === 'https://galera.exemplo' && new URLSearchParams(location.search).get('tela') !== 'entrada';
  // ?convidado=1: I am a guest whose access ends in 24 h (docs/specs/convidado.md).
  const souConvidado = new URLSearchParams(location.search).has('convidado');
  const ate = () => Math.floor(Date.now() / 1000) + 86_400;
  let eu: Usuario = souConvidado
    ? { id: 'bronze', nome: 'bronze', papel: 'membro', avatar: null, banner: null, bio: '', tema: 'papel', cor: null, convidadoAte: ate() }
    : { id: 'bronze', nome: 'bronze', papel: 'dono', avatar: null, banner: null, bio: 'entro de awp', tema: 'papel', cor: '#c8191f', convidadoAte: null };
  /** The porteiro answers 403 to a guest here (User::not_guest). */
  const convidadoPedido = (o?: { tipo?: string }) => o?.tipo === 'convidado';
  const naoConvidado = () => {
    if (eu.convidadoAte != null) throw new ApiError(403, 'Convidado não pode fazer isso.');
  };
  // ?grupo=pequeno: the real common case (one room, nobody in voice, one friend offline).
  const pequeno = new URLSearchParams(location.search).get('grupo') === 'pequeno';
  const pessoas: Pessoa[] = pequeno ? [pessoa('caio', 'Caio', { online: false, sala: null, amigo: true })] : [
    pessoa('rafa', 'Rafa', { amigo: true, bio: 'clutch ou nada', tema: 'noite', cor: '#ff5a5f', jogo: 'Counter-Strike 2' }),
    pessoa('duda', 'Duda', { amigo: true, tema: 'lima', bio: 'mira de rifle, coração de pistol', jogo: 'Counter-Strike 2' }),
    pessoa('leo', 'Léo', { sala: 'cs', jogo: 'Counter-Strike 2' }),
    pessoa('nanda', 'Nanda', { papel: 'admin', jogo: 'Counter-Strike 2' }),
    pessoa('bia', 'Bia', { sala: 'lobby', amigo: true }),
    pessoa('gus', 'Gus', { sala: 'lobby', jogo: 'Forza Horizon 5' }),
    pessoa('tati', 'Tati', { sala: null }),
    pessoa('caio', 'Caio', { online: false, sala: null }),
    pessoa('ju', 'Ju', { sala: 'cinema', convidadoAte: Math.floor(Date.now() / 1000) + 5 * 3600 }),
  ];
  const cutucou = new Map<string, number>();
  // ?cutucada=1: Bia (in the Lobby) poked me. Like the porteiro, my own profile carries it once.
  let pendentes = new URLSearchParams(location.search).has('cutucada') ? [{ id: 'k-demo', de: 'bia', recado: 'a sala tá pronta', criadoEm: 0 }] : [];
  const comPendentes = (lista: Pessoa[]) => {
    if (!pendentes.length) return lista;
    const minhas = pendentes;
    pendentes = [];
    return [...lista, { ...eu, online: true, amigo: false, sala: null, jogo: null, cutucadas: minhas }];
  };
  let salas: Sala[] = pequeno ? [{ id: 'geral', nome: 'Geral', ordem: 1, pessoas: 0, noAr: false }] : [
    { id: 'cs', nome: 'CS', ordem: 1, pessoas: 5, noAr: true },
    { id: 'lobby', nome: 'Lobby', ordem: 2, pessoas: 2, noAr: false },
    { id: 'cinema', nome: 'Cinema', ordem: 3, pessoas: 0, noAr: false },
    { id: 'ranked', nome: 'Ranked', ordem: 4, pessoas: 0, noAr: false },
  ];
  let receber: ReceberCutucadas = 'todos';
  // ?bora=1: Rafa called the group to play, Duda is in.
  let boras: Bora[] = new URLSearchParams(location.search).has('bora') ? [{
    id: 'b-demo', autor: 'rafa', sala: 'cs', recado: 'premier agora', criadoEm: Date.now() / 1000 - 300, expiraEm: Date.now() / 1000 + 6900,
    respostas: [{ usuario: 'rafa', resposta: 'dentro', em: 0 }, { usuario: 'duda', resposta: '10min', em: 1 }],
  }] : [];
  let convites: Convite[] = [{ id: 'c1', link: null, expiraEm: '2026-12-01T21:00:00Z', usos: 0, usosMax: 1 }];
  const agora = () => Math.floor(Date.now() / 1000);
  let aparelhos: Aparelho[] = [
    { id: 'a1', nomeAparelho: 'PC do quarto', criadoEm: agora() - 20 * 86400, ultimoUso: agora(), atual: true },
    { id: 'a2', nomeAparelho: 'iPhone (Safari)', criadoEm: agora() - 86400, ultimoUso: agora() - 3 * 3600, atual: false },
    { id: 'a3', nomeAparelho: 'Notebook da sala', criadoEm: agora() - 40 * 86400, ultimoUso: agora() - 9 * 86400, atual: false },
  ];
  const exigeSessao = () => {
    if (!sessao) throw new ApiError(401, 'Sua sessão neste aparelho acabou. Peça um convite novo.');
  };
  const entrar = (nome: string) => {
    if (!nome.trim()) throw new ApiError(400, 'Digite um nome.');
    sessao = true;
    eu = { ...eu, nome: nome.trim() };
    return eu;
  };
  return {
    url,
    temSessao: async () => sessao,
    info: async () => (await espera(), { nome: 'Galera', versao: '0.3.0', dorme: { ligado: true, minutos: 30, dormindo: false }, membrosConvidam: false }),
    previa: async (codigo) => {
      await espera();
      if (codigo === 'expirado') throw new ApiError(410, 'Este link já foi usado ou expirou. Peça outro.');
      // Codes starting with "convidado": a guest invite to CS, like the porteiro's preview.
      return codigo.startsWith('convidado')
        ? { servidor: 'Galera', convidadoPor: 'Filippe', tipo: 'convidado', sala: { id: 'cs', nome: 'CS' } }
        : { servidor: 'Galera', convidadoPor: 'Filippe', tipo: 'membro', sala: null };
    },
    aceitar: async (codigo, nome) => {
      await espera();
      const convidado = codigo.startsWith('convidado');
      eu = { ...eu, papel: convidado ? 'membro' : eu.papel, convidadoAte: convidado ? ate() : null };
      return { ...entrar(nome), salaId: convidado ? 'cs' : null };
    },
    // Same shape as the porteiro (POST /api/aparelhos/link): a stackcall:// link with server and code.
    linkAparelho: async () => (exigeSessao(), `stackcall://aparelho?servidor=${encodeURIComponent(url)}&codigo=aparelho${Math.random().toString(36).slice(2, 10)}`),
    entrarAparelho: async () => (await espera(), entrar(eu.nome)),
    aparelhos: async () => (await espera(), exigeSessao(), aparelhos.map((a) => ({ ...a }))),
    autorizarUpload: async () => null,
    removerAparelho: async (id) => {
      await espera();
      exigeSessao();
      if (aparelhos.find((a) => a.id === id)?.atual) throw new ApiError(409, 'Este é o aparelho que você está usando.');
      aparelhos = aparelhos.filter((a) => a.id !== id);
    },
    sair: async () => void (sessao = false),
    eu: async () => (await espera(), exigeSessao(), eu),
    perfil: async (dados) => (await espera(), (eu = { ...eu, ...dados })),
    imagem: async (tipo, webp) => {
      await espera();
      const link = URL.createObjectURL(webp);
      eu = tipo === 'avatar' ? { ...eu, avatar: link } : { ...eu, banner: link };
      return eu;
    },
    pessoas: async () => (await espera(), exigeSessao(), comPendentes(pessoas.map((p) => ({ ...p })))),
    amigo: async (id, sim) => {
      naoConvidado();
      const p = pessoas.find((x) => x.id === id);
      if (p) p.amigo = sim;
    },
    cargo: async (id, cargo) => {
      const p = pessoas.find((x) => x.id === id);
      if (!p || p.papel === 'dono') throw new ApiError(403, 'Só o dono pode fazer isso.');
      p.papel = cargo;
    },
    remover: async (id) => {
      const i = pessoas.findIndex((x) => x.id === id);
      if (i >= 0) pessoas.splice(i, 1);
    },
    // Counts come from the people list, so a card never says "2 pessoas" without their names.
    salas: async () => (await espera(), exigeSessao(), salas.map((s) => ({ ...s, pessoas: pessoas.filter((p) => p.online && p.sala === s.id).length }))),
    criarSala: async (nome) => {
      naoConvidado();
      const s = { id: `sala-${salas.length + 1}`, nome, ordem: salas.length + 1, pessoas: 0, noAr: false };
      salas = [...salas, s];
      return s;
    },
    renomearSala: async (id, nome) => {
      salas = salas.map((s) => (s.id === id ? { ...s, nome } : s));
      return salas.find((s) => s.id === id)!;
    },
    apagarSala: async (id) => void (salas = salas.filter((s) => s.id !== id)),
    token: async () => {
      throw new ApiError(0, 'Servidor falso: a sala usa dados de demonstração.');
    },
    tokenCs2: async (paiId, time) => (await espera(), `${paiId}:cs:${time}`),
    convites: async () => (await espera(), convites.map((c) => ({ ...c }))),
    criarConvite: async (opcoes) => {
      naoConvidado();
      if (eu.papel === 'membro' && (convidadoPedido(opcoes) || (opcoes?.usos ?? 1) > 1)) throw new ApiError(403, 'Só o dono ou um admin pode fazer isso.');
      const convidado = opcoes?.tipo === 'convidado';
      const prefixo = convidado ? 'convidado' : '';
      const c = { id: `c${convites.length + 1}`, link: `${url}/c/${prefixo}${Math.random().toString(36).slice(2, 12)}`,
        expiraEm: new Date(Date.now() + (convidado ? 1 : opcoes?.dias ?? 7) * 86_400_000).toISOString(), usos: 0, usosMax: convidado ? 10 : opcoes?.usos ?? 1 };
      convites = [c, ...convites];
      return c;
    },
    revogarConvite: async (id) => void (convites = convites.filter((c) => c.id !== id)),
    jogo: async () => undefined,
    cutucadas: async () => (await espera(), receber),
    salvarCutucadas: async (r) => void (receber = r),
    cutucar: async (para) => {
      await espera();
      naoConvidado();
      if (Date.now() - (cutucou.get(para) ?? 0) < 30_000) throw new ApiError(429, 'Espere 30 s para cutucar essa pessoa de novo.');
      cutucou.set(para, Date.now());
    },
    boras: async () => (await espera(), boras.map((b) => ({ ...b, respostas: [...b.respostas] }))),
    criarBora: async ({ sala, recado }) => {
      await espera();
      naoConvidado();
      boras = boras.filter((b) => b.autor !== eu.id);
      const b: Bora = { id: `b${Date.now()}`, autor: eu.id, sala: sala ?? null, recado: recado ?? '', criadoEm: Date.now() / 1000, expiraEm: Date.now() / 1000 + 7200,
        respostas: [{ usuario: eu.id, resposta: 'dentro', em: Date.now() / 1000 }] };
      boras = [b, ...boras];
      return b.id;
    },
    responderBora: async (id, resposta) => {
      const b = boras.find((x) => x.id === id);
      if (!b) throw new ApiError(404, 'Esse Bora? já acabou.');
      b.respostas = [...b.respostas.filter((r) => r.usuario !== eu.id), { usuario: eu.id, resposta, em: Date.now() / 1000 }];
    },
    encerrarBora: async (id) => void (boras = boras.filter((b) => b.id !== id)),
    pushChave: async () => 'BFakeKeyForTheDemoOnly',
    pushInscrever: async () => undefined,
    pushRemover: async () => undefined,
    moderar: async (_salaId, a) => {
      await espera();
      naoConvidado();
      if (a.acao === 'silenciar') return;
      const p = pessoas.find((x) => x.id === a.usuarioId);
      if (!p) throw new ApiError(404, 'Não encontrado.');
      p.sala = a.acao === 'mover' ? a.destinoId : null;
    },
  };
}
