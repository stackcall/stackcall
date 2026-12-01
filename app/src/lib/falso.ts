import { ApiError, type Aparelho, type Banido, type Comunidade, type ConfigInstancia, type Escopo, type PasskeyConta, type Bora, type Convite, type Pessoa, type ReceberCutucadas, type Sala, type Servidor, type Usuario } from './servidor';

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

/** ?servidores=1: two more saved servers in the demo (multi-server), each with its own data and session. */
export const SERVIDORES_DEMO = [{ url: 'https://fivestack.exemplo', nome: 'Fivestack' }, { url: 'https://cs.exemplo', nome: 'CS da firma' }];
export const comServidoresDemo = () => modoFalso() && new URLSearchParams(location.search).has('servidores');

/** ?comunidades=1: Galera's instance has communities (phase 2): Galera (default, I own it) and Mix de sexta (I am admin). */
export const comComunidadesDemo = () => modoFalso() && new URLSearchParams(location.search).has('comunidades');
// One instance per address, shared by the clients of each community (like one porteiro database).
type Instancia = { comunidades: Comunidade[]; config: ConfigInstancia; banidos: Map<string, Banido[]> };
const instancias = new Map<string, Instancia>();
const comunidade = (id: string, nome: string, papel: Comunidade['papel'], extra: Partial<Comunidade> = {}): Comunidade =>
  ({ id, nome, papel, convidadoAte: null, padrao: false, emCall: false, membrosConvidam: false, ...extra });
function instancia(url: string) {
  let i = instancias.get(url);
  if (!i) {
    i = {
      comunidades: [comunidade('galera', 'Galera', 'dono', { padrao: true, emCall: true }), comunidade('mix', 'Mix de sexta', 'admin', { emCall: true })],
      config: { criacaoServidores: 'todos', maxServidoresPorPessoa: 3 },
      banidos: new Map([['galera', [{ usuarioId: 'zeca', nome: 'Zeca', banidoEm: Math.floor(Date.now() / 1000) - 86_400 }]]]),
    };
    instancias.set(url, i);
  }
  return i;
}

export function servidorFalso(url = 'https://galera.exemplo', escopo?: Escopo): Servidor {
  const demoExtra = SERVIDORES_DEMO.find((d) => d.url === url);
  const temComunidades = comComunidadesDemo() && url === 'https://galera.exemplo';
  const inst = () => instancia(url);
  const daqui = () => {
    if (!escopo) throw new ApiError(404, 'Este servidor ainda não tem comunidades. Atualize o servidor.');
    const c = inst().comunidades.find((x) => x.id === escopo.id);
    if (!c) throw new ApiError(404, 'Não encontrado.');
    return c;
  };
  const gestor = () => {
    const c = daqui();
    if (c.papel === 'membro') throw new ApiError(403, 'Só o dono ou um admin pode fazer isso.');
    return c;
  };
  // Only the demo's own servers start signed in; another server (an invite from outra.turma) has
  // no credential on this PC, like the real app.
  let sessao = (url === 'https://galera.exemplo' && new URLSearchParams(location.search).get('tela') !== 'entrada') || (!!demoExtra && comServidoresDemo());
  // ?convidado=1: I am a guest whose access ends in 24 h (docs/specs/convidado.md).
  const souConvidado = new URLSearchParams(location.search).has('convidado');
  const ate = () => Math.floor(Date.now() / 1000) + 86_400;
  let eu: Usuario = souConvidado
    ? { id: 'bronze', nome: 'bronze', papel: 'membro', avatar: null, banner: null, bio: '', tema: 'papel', cor: null, convidadoAte: ate() }
    // ?papel=membro: I am a plain member (who can delete the account; the owner must transfer first).
    : { id: 'bronze', nome: 'bronze', papel: new URLSearchParams(location.search).get('papel') === 'membro' ? 'membro' : 'dono', avatar: null, banner: null, bio: 'entro de awp', tema: 'papel', cor: '#c8191f', convidadoAte: null };
  /** The porteiro answers 403 to a guest here (User::not_guest). */
  const convidadoPedido = (o?: { tipo?: string }) => o?.tipo === 'convidado';
  const naoConvidado = () => {
    if (eu.convidadoAte != null) throw new ApiError(403, 'Convidado não pode fazer isso.');
  };
  // ?grupo=pequeno: the real common case (one room, nobody in voice, one friend offline).
  const pequeno = new URLSearchParams(location.search).get('grupo') === 'pequeno' || !!demoExtra || (!!escopo && !escopo.padrao);
  const pessoas: Pessoa[] = pequeno ? [pessoa('caio', 'Caio', { online: false, sala: null, amigo: true }), ...(escopo && !escopo.padrao ? [pessoa('rafa', 'Rafa', { sala: 'geral' })] : [])] : [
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
  let pendentes = new URLSearchParams(location.search).has('cutucada') ? [{ id: `k-demo-${url}`, de: 'bia', recado: 'a sala tá pronta', criadoEm: 0 }] : [];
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
  if (temComunidades && escopo) eu = { ...eu, papel: inst().comunidades.find((x) => x.id === escopo.id)?.papel ?? eu.papel };
  const exigeSessao = () => {
    if (!sessao) throw new ApiError(401, 'Sua sessão neste aparelho acabou. Peça um convite novo.');
  };
  const entrar = (nome: string) => {
    if (!nome.trim()) throw new ApiError(400, 'Digite um nome.');
    sessao = true;
    eu = { ...eu, nome: nome.trim() };
    return eu;
  };

  // Real account (docs/specs/conta.md). Rafa already has login "rafa", password "senha-do-rafa" and a passkey;
  // ?conta=protegida gives me (bronze) a login and a passkey too, so the "Proteja sua conta" strip hides.
  type Conta = { usuario: Usuario; login: string | null; senha: string | null; passkeys: PasskeyConta[] };
  const protegida = new URLSearchParams(location.search).get('conta') === 'protegida';
  const contas = new Map<string, Conta>([
    ['bronze', { usuario: eu, login: protegida ? 'bronze' : null, senha: null,
      passkeys: protegida ? [{ id: 'pk-bronze', nome: 'Windows · Chrome', criadoEm: agora() - 30 * 86400, ultimoUso: agora() - 3600 }] : [] }],
    ['rafa', { usuario: { ...pessoas.find((p) => p.id === 'rafa') ?? pessoa('rafa', 'Rafa'), convidadoAte: null }, login: 'rafa', senha: 'senha-do-rafa',
      passkeys: [{ id: 'pk-rafa', nome: 'iPhone · Safari', criadoEm: agora() - 10 * 86400, ultimoUso: agora() - 86400 }] }],
  ]);
  const minha = () => {
    const c = contas.get(eu.id) ?? { usuario: eu, login: null, senha: null, passkeys: [] };
    contas.set(eu.id, c);
    return c;
  };
  const comConta = (u: Usuario): Usuario => {
    const extra: Partial<Usuario> = temComunidades ? {
      papelInstancia: u.convidadoAte != null ? 'conta' : 'dono',
      criacao: { permitido: u.convidadoAte == null, usados: inst().comunidades.filter((x) => x.papel === 'dono').length, limite: inst().config.maxServidoresPorPessoa },
    } : {};
    if (u.convidadoAte != null) return { ...u, ...extra };
    const c = minha();
    return { ...u, ...extra, login: c.login, temSenha: !!c.senha, passkeys: c.passkeys.length };
  };
  const entrarComo = (c: Conta) => {
    sessao = true;
    eu = { ...c.usuario };
    return comConta(eu);
  };
  let falhasSenha = 0;
  const loginLivre = (login: string, dono?: string) => {
    if (!/^[a-z0-9._-]{3,24}$/.test(login)) throw new ApiError(400, 'Usuário inválido: use de 3 a 24 letras minúsculas, números, ponto, hífen ou sublinhado.');
    if ([...contas.entries()].some(([id, c]) => c.login === login && id !== dono)) throw new ApiError(409, 'Este usuário já existe. Escolha outro.');
  };
  const senhaValida = (nova: string) => {
    if (nova.length < 10) throw new ApiError(400, 'A senha precisa de pelo menos 10 caracteres.');
  };
  /** Options for the fake ceremony: lib/passkey.ts answers `falso` without the browser prompt. */
  const opcoesFalsas = (credencial?: string) => ({ falso: true, ...(credencial ? { credencial } : {}) });
  const credId = (credencial: unknown) => String((credencial as { id?: unknown } | null)?.id ?? '');
  const novaPasskey = (credencial: unknown, nome: string): PasskeyConta => ({ id: credId(credencial) || `pk-${Date.now()}`, nome, criadoEm: agora(), ultimoUso: agora() });
  // Short device codes: ?codigo=auto authorizes mine after three polls (there is no second browser in the demo).
  const codigos = new Map<string, { consulta: string; expiraEm: number; autorizado: boolean; consultas: number; nomeAparelho: string }>([
    ['ABCD-1234', { consulta: 'q-demo', expiraEm: agora() + 600, autorizado: false, consultas: 0, nomeAparelho: 'PC com Windows' }],
  ]);
  const autoAutorizar = new URLSearchParams(location.search).get('codigo') === 'auto';
  const recuperacoes = new Map<string, string>();
  return {
    url,
    escopo,
    temSessao: async () => sessao,
    info: async () => (await espera(), {
      nome: demoExtra?.nome ?? 'Galera', versao: '0.3.0', dorme: { ligado: true, minutos: 30, dormindo: false }, membrosConvidam: false,
      ...(temComunidades ? { comunidades: true, padraoId: 'galera' } : {}),
    }),
    comunidades: async () => (await espera(), exigeSessao(), inst().comunidades.map((c) => ({ ...c }))),
    criarComunidade: async (nome) => {
      await espera();
      exigeSessao();
      if (eu.convidadoAte != null) throw new ApiError(403, 'Convidado não pode criar comunidade.');
      const i = inst();
      if (i.comunidades.filter((x) => x.papel === 'dono').length >= i.config.maxServidoresPorPessoa) throw new ApiError(409, 'Limite de comunidades atingido');
      if (!nome.trim()) throw new ApiError(400, 'Dê um nome para a comunidade.');
      const c = comunidade(`com-${Date.now()}`, nome.trim(), 'dono');
      i.comunidades = [...i.comunidades, c];
      return { ...c };
    },
    configInstancia: async () => (await espera(), { ...inst().config }),
    salvarInstancia: async (d) => {
      await espera();
      const i = inst();
      i.config = { ...i.config, ...d };
      return { ...i.config };
    },
    configComunidade: async () => (await espera(), { ...daqui() }),
    salvarComunidade: async (d) => {
      await espera();
      const c = daqui();
      if (c.papel !== 'dono') throw new ApiError(403, 'Só o dono da comunidade pode fazer isso.');
      if (d.nome !== undefined && !d.nome.trim()) throw new ApiError(400, 'Dê um nome para a comunidade.');
      Object.assign(c, d.nome !== undefined ? { nome: d.nome.trim() } : {}, d.membrosConvidam !== undefined ? { membrosConvidam: d.membrosConvidam } : {});
      return { ...c };
    },
    expulsar: async (id) => {
      await espera();
      gestor();
      const i = pessoas.findIndex((x) => x.id === id);
      if (i < 0) throw new ApiError(404, 'Não encontrado.');
      pessoas.splice(i, 1);
    },
    banir: async (id, banido) => {
      await espera();
      const c = gestor();
      const lista = inst().banidos.get(c.id) ?? [];
      if (banido) {
        const i = pessoas.findIndex((x) => x.id === id);
        if (i < 0) throw new ApiError(404, 'Não encontrado.');
        lista.push({ usuarioId: id, nome: pessoas[i].nome, banidoEm: Math.floor(Date.now() / 1000) });
        pessoas.splice(i, 1);
        inst().banidos.set(c.id, lista);
      } else inst().banidos.set(c.id, lista.filter((b) => b.usuarioId !== id));
    },
    silenciar: async (id, silenciado) => {
      await espera();
      gestor();
      const p = pessoas.find((x) => x.id === id);
      if (!p) throw new ApiError(404, 'Não encontrado.');
      p.silenciado = silenciado;
    },
    banimentos: async () => (await espera(), (inst().banidos.get(gestor().id) ?? []).map((b) => ({ ...b }))),
    participar: async (codigo, conta) => {
      await espera();
      const destino = codigo.startsWith('cs') ? { id: 'cs-amigos', nome: 'CS dos amigos' } : { id: 'galera', nome: 'Galera' };
      if (conta) entrar(conta.nome);
      else exigeSessao();
      const i = inst();
      if (!i.comunidades.some((x) => x.id === destino.id)) i.comunidades = [...i.comunidades, comunidade(destino.id, destino.nome, 'membro')];
      return { ...comConta({ ...eu, papel: 'membro' }), salaId: null, servidorId: destino.id };
    },
    previa: async (codigo) => {
      await espera();
      if (codigo === 'expirado') throw new ApiError(410, 'Este link já foi usado ou expirou. Peça outro.');
      // Codes starting with "convidado": a guest invite to CS, like the porteiro's preview.
      // Codes starting with "cs": an invite to another community of this instance (phase 2).
      if (codigo.startsWith('cs')) return { servidor: 'CS dos amigos', servidorId: 'cs-amigos', convidadoPor: 'Rafa', tipo: 'membro', sala: null };
      return codigo.startsWith('convidado')
        ? { servidor: 'Galera', convidadoPor: 'Filippe', tipo: 'convidado', sala: { id: 'cs', nome: 'CS' } }
        : { servidor: 'Galera', convidadoPor: 'Filippe', tipo: 'membro', sala: null };
    },
    aceitar: async (codigo, nome, login) => {
      await espera();
      const convidado = codigo.startsWith('convidado');
      if (login && !convidado) loginLivre(login, eu.id);
      eu = { ...eu, papel: convidado ? 'membro' : eu.papel, convidadoAte: convidado ? ate() : null };
      const u = entrar(nome);
      // A fresh account: the demo reuses my id, so the old login, password and passkeys go away.
      contas.set(eu.id, { usuario: u, login: convidado ? null : login ?? null, senha: null, passkeys: [] });
      return { ...comConta(u), salaId: convidado ? 'cs' : null };
    },
    definirLogin: async (login) => {
      await espera();
      exigeSessao();
      naoConvidado();
      loginLivre(login, eu.id);
      minha().login = login;
    },
    definirSenha: async (nova, atual) => {
      await espera();
      exigeSessao();
      naoConvidado();
      const c = minha();
      if (c.senha && atual !== c.senha) throw new ApiError(403, 'A senha atual não confere.');
      senhaValida(nova);
      c.senha = nova;
    },
    removerSenha: async (atual) => {
      await espera();
      exigeSessao();
      const c = minha();
      if (atual !== c.senha) throw new ApiError(403, 'A senha atual não confere.');
      if (!c.passkeys.length) throw new ApiError(409, 'Crie uma passkey antes de remover a senha.');
      c.senha = null;
    },
    passkeys: async () => (await espera(), exigeSessao(), minha().passkeys.map((p) => ({ ...p }))),
    opcoesPasskey: async () => (await espera(), exigeSessao(), naoConvidado(), opcoesFalsas()),
    registrarPasskey: async (credencial, nome) => {
      await espera();
      exigeSessao();
      const p = novaPasskey(credencial, nome);
      minha().passkeys.push(p);
      return p.id;
    },
    removerPasskey: async (id) => {
      await espera();
      exigeSessao();
      const c = minha();
      // The last passkey goes only when the account already has a login and a password.
      if (c.passkeys.length === 1 && c.passkeys[0].id === id && !(c.login && c.senha)) throw new ApiError(409, 'Esta é a sua única passkey.');
      c.passkeys = c.passkeys.filter((p) => p.id !== id);
    },
    entrarSenha: async (login, senha) => {
      await espera(400);
      if (falhasSenha >= 5) throw new ApiError(429, 'Muitas tentativas. Espere um pouco e tente de novo.');
      const c = [...contas.values()].find((x) => x.login === login && x.senha && x.senha === senha);
      if (!c) {
        falhasSenha++;
        throw new ApiError(401, 'Usuário ou senha inválidos.');
      }
      falhasSenha = 0;
      return entrarComo(c);
    },
    // The fake prompt answers with the most recent passkey, like a phone offering its only one.
    opcoesEntrarPasskey: async () => (await espera(), opcoesFalsas([...contas.values()].flatMap((c) => c.passkeys).sort((a, b) => b.criadoEm - a.criadoEm)[0]?.id)),
    entrarPasskey: async (credencial) => {
      await espera();
      const id = credId(credencial);
      const c = [...contas.values()].find((x) => x.passkeys.some((p) => p.id === id));
      if (!c) throw new ApiError(401, 'Esta passkey não é deste servidor.');
      c.passkeys = c.passkeys.map((p) => (p.id === id ? { ...p, ultimoUso: agora() } : p));
      return entrarComo(c);
    },
    pedirCodigo: async () => {
      await espera();
      const codigoCurto = `${Math.random().toString(36).slice(2, 6)}-${Math.floor(1000 + Math.random() * 9000)}`.toUpperCase();
      const vencido = new URLSearchParams(location.search).get('codigo') === 'vencido';
      const consulta = `q-${codigoCurto}`;
      codigos.set(codigoCurto, { consulta, expiraEm: agora() + (vencido ? 6 : 600), autorizado: false, consultas: 0, nomeAparelho: 'PC com Windows' });
      return { codigoCurto, consulta, expiraEm: agora() + (vencido ? 6 : 600) };
    },
    consultarCodigo: async (consulta) => {
      const c = [...codigos.values()].find((x) => x.consulta === consulta);
      if (!c || c.expiraEm < agora()) return { estado: 'vencido' };
      c.consultas++;
      if (autoAutorizar && c.consultas >= 3) c.autorizado = true;
      if (!c.autorizado) return { estado: 'esperando' };
      codigos.forEach((v, k) => v === c && codigos.delete(k));
      sessao = true;
      return { estado: 'entrou', eu: comConta(eu) };
    },
    previaAparelho: async (codigo) => {
      await espera();
      exigeSessao();
      const c = codigos.get(codigo);
      if (!c || c.expiraEm < agora() || c.autorizado) throw new ApiError(404, 'Código errado ou vencido. Gere outro no aparelho.');
      return { nomeAparelho: c.nomeAparelho, criadoEm: c.expiraEm - 600 };
    },
    autorizarAparelho: async (codigo) => {
      await espera();
      exigeSessao();
      const c = codigos.get(codigo);
      if (!c || c.expiraEm < agora() || c.autorizado) throw new ApiError(404, 'Código errado ou vencido. Gere outro no aparelho.');
      c.autorizado = true;
      aparelhos = [{ id: `a${Date.now()}`, nomeAparelho: c.nomeAparelho, criadoEm: agora(), ultimoUso: agora(), atual: false }, ...aparelhos];
    },
    gerarRecuperacao: async (id) => {
      await espera();
      exigeSessao();
      const alvo = pessoas.find((p) => p.id === id);
      if (!alvo || alvo.convidadoAte != null) throw new ApiError(404, 'Não encontrado.');
      if (eu.papel === 'membro' || (eu.papel === 'admin' && alvo.papel !== 'membro')) throw new ApiError(403, 'Só o dono ou um admin pode fazer isso.');
      const codigo = `rec${Math.random().toString(36).slice(2, 12)}`;
      recuperacoes.set(codigo, id);
      return { url: `${url}/r/${codigo}`, expiraEm: agora() + 86400 };
    },
    // Any code but "vencido" works in the demo, as Caio (who has no login yet).
    previaRecuperacao: async (codigo) => {
      await espera();
      if (codigo === 'vencido') throw new ApiError(404, 'Este link já foi usado ou venceu. Peça outro para o dono do servidor.');
      const c = contas.get(recuperacoes.get(codigo) ?? 'caio');
      const p = pessoas.find((x) => x.id === (recuperacoes.get(codigo) ?? 'caio')) ?? pessoa('caio', 'Caio');
      return { nome: c?.usuario.nome ?? p.nome, login: c?.login ?? null, expiraEm: agora() + 20 * 3600 };
    },
    opcoesRecuperacao: async () => (await espera(), opcoesFalsas()),
    recuperarPasskey: async (codigo, credencial) => {
      await espera();
      const id = recuperacoes.get(codigo) ?? 'caio';
      const p = pessoas.find((x) => x.id === id) ?? pessoa('caio', 'Caio');
      const c: Conta = { usuario: { ...p, convidadoAte: null }, login: contas.get(id)?.login ?? null, senha: null, passkeys: [novaPasskey(credencial, 'Passkey')] };
      contas.set(id, c);
      recuperacoes.delete(codigo);
      return entrarComo(c);
    },
    dados: async () => (await espera(), exigeSessao(), { usuario: comConta(eu), aparelhos, exportado_em: agora() }),
    opcoesExclusao: async () => {
      await espera();
      exigeSessao();
      if (eu.papel === 'dono') throw new ApiError(409, 'Transfira a propriedade da instância antes de excluir a conta');
      return opcoesFalsas(minha().passkeys[0]?.id);
    },
    excluirConta: async (prova) => {
      await espera();
      exigeSessao();
      if (eu.papel === 'dono') throw new ApiError(409, 'Transfira a propriedade da instância antes de excluir a conta');
      const c = minha();
      const ok = 'senha_atual' in prova ? !!c.senha && prova.senha_atual === c.senha
        : c.passkeys.some((p) => p.id === String((prova.credencial as { id?: unknown } | null)?.id ?? ''));
      if (!ok) throw new ApiError(403, 'A confirmação não conferiu.');
      contas.delete(eu.id);
      sessao = false;
    },
    recuperarSenha: async (codigo, nova, login) => {
      await espera();
      const id = recuperacoes.get(codigo) ?? 'caio';
      const atual = contas.get(id)?.login ?? null;
      if (!atual && !login) throw new ApiError(400, 'Escolha um usuário para entrar com senha.');
      if (login) loginLivre(login, id);
      senhaValida(nova);
      const p = pessoas.find((x) => x.id === id) ?? pessoa('caio', 'Caio');
      const c: Conta = { usuario: { ...p, convidadoAte: null }, login: login ?? atual, senha: nova, passkeys: [] };
      contas.set(id, c);
      recuperacoes.delete(codigo);
      return entrarComo(c);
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
    eu: async () => (await espera(), exigeSessao(), comConta(eu)),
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
