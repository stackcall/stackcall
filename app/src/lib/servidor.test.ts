import { lerUsuario, mensagemDe } from './servidor';

type Chamada = { metodo: string; rota: string; corpo: unknown };

/** Real client against a fake Rust `api` command that answers `responder(chamada)`. */
async function servidorCom(responder: (c: Chamada) => { status: number; corpo?: unknown }) {
  const calls: Chamada[] = [];
  vi.resetModules();
  vi.doMock('@tauri-apps/api/core', () => ({
    isTauri: () => true,
    invoke: async (_cmd: string, { chamada }: { chamada: Chamada }) => {
      calls.push(chamada);
      return responder(chamada);
    },
  }));
  const mod = await import('./servidor');
  onTestFinished(() => vi.doUnmock('@tauri-apps/api/core'));
  return { mod, s: mod.servidorReal('https://galera.test'), calls };
}

test('creating an invite sends a JSON body (the porteiro answers 415 without one)', async () => {
  const { s, calls } = await servidorCom(() => ({ status: 201, corpo: { id: 'i', url: 'https://galera.test/c/abcdefgh', expira_em: 1, usos_max: 1 } }));
  await s.criarConvite();
  expect(calls[0]).toMatchObject({ metodo: 'POST', rota: '/api/convites', corpo: {} });
});

test('avatar and banner in the real porteiro format become absolute URLs', () => {
  const hash = 'b'.repeat(64);
  const u = lerUsuario({ id: '1', nome: 'R', papel: 'membro', avatar: `/media/${hash}.webp`, banner: `/media/${hash}.webp` }, 'https://galera.test');
  expect(u.avatar).toBe(`https://galera.test/media/${hash}.webp`);
  expect(u.banner).toBe(`https://galera.test/media/${hash}.webp`);
});

test('the people list carries absolute media URLs too', async () => {
  const { s } = await servidorCom(() => ({ status: 200, corpo: [{ id: 'p', nome: 'P', papel: 'membro', avatar: '/media/x.webp', online: true, sala: 'cs' }] }));
  expect(await s.pessoas()).toMatchObject([{ avatar: 'https://galera.test/media/x.webp', sala: 'cs' }]);
});

test('clear messages for every status the porteiro sends, and a readable fallback', async () => {
  for (const status of [413, 415, 422, 500, 502, 503, 504]) {
    expect(mensagemDe(status)).not.toMatch(/Erro do servidor/);
    expect(mensagemDe(status).length).toBeGreaterThan(20);
  }
  expect(mensagemDe(409)).toBe('O servidor recusou o pedido (código 409). Atualize o app e tente de novo.');
  const { s } = await servidorCom(() => ({ status: 503, corpo: null }));
  await expect(s.salas()).rejects.toMatchObject({ status: 503, message: 'Servidor ocupado. Tente de novo em alguns segundos.' });
});

test('the porteiro message wins over the generic one', async () => {
  const { s } = await servidorCom(() => ({ status: 413, corpo: { erro: 'Imagem acima de 4 MB.' } }));
  await expect(s.imagem('avatar', new Blob(['x']))).rejects.toThrow('Imagem acima de 4 MB.');
});

test('a 401 on an authenticated route ends the session centrally; a bad device code does not', async () => {
  const { mod, s } = await servidorCom(() => ({ status: 401 }));
  const perdeu = vi.fn();
  const parar = mod.aoPerderSessao(perdeu);
  await expect(s.entrarAparelho('c'.repeat(64))).rejects.toMatchObject({ status: 401 });
  await expect(s.aceitar('abcdefgh', 'Rafa')).rejects.toMatchObject({ status: 401 });
  expect(perdeu).not.toHaveBeenCalled();
  await expect(s.pessoas()).rejects.toMatchObject({ status: 401 });
  expect(perdeu).toHaveBeenCalledWith('https://galera.test');
  parar();
});

test('guest contract (docs/specs/convidado.md): preview, accept, invite body, me, people and token', async () => {
  const { s, calls } = await servidorCom(({ metodo, rota }) => {
    if (rota === '/api/convites/abcdefgh') return { status: 200, corpo: { servidor: 'G', convidado_por: 'F', tipo: 'convidado', sala: { id: 'cs', nome: 'CS' } } };
    if (rota.endsWith('/aceitar')) return { status: 200, corpo: { usuario: { id: 'u', nome: 'Ju', papel: 'membro', convidado_ate: 1800000000 }, sala_id: 'cs' } };
    if (rota === '/api/convites' && metodo === 'POST') return { status: 201, corpo: { id: 'i', url: 'https://galera.test/c/x', expira_em: 1, usos_max: 10 } };
    if (rota === '/api/pessoas') return { status: 200, corpo: [{ id: 'u', nome: 'Ju', papel: 'membro', convidado_ate: 1800000000 }, { id: 'r', nome: 'Rafa', papel: 'membro', convidado_ate: null }] };
    if (rota === '/api/servidor') return { status: 200, corpo: { nome: 'G', versao: '1', membros_convidam: true } };
    return { status: 200, corpo: { url: 'wss://lk', token: 't' } }; // guest token: no screen_token
  });
  expect(await s.previa('abcdefgh')).toMatchObject({ tipo: 'convidado', sala: { id: 'cs', nome: 'CS' } });
  expect(await s.aceitar('abcdefgh', 'Ju')).toMatchObject({ nome: 'Ju', convidadoAte: 1800000000, salaId: 'cs' });
  await s.criarConvite({ tipo: 'convidado', salaId: 'cs' });
  await s.criarConvite({ tipo: 'membro', salaId: 'cs' });
  const corpos = calls.filter((c) => c.rota === '/api/convites').map((c) => c.corpo);
  // Guest: the porteiro's defaults (1 day, 10 uses), so no usos_max/dias.
  expect(corpos).toEqual([{ tipo: 'convidado', sala_id: 'cs' }, { usos_max: 1, dias: 7, sala_id: 'cs' }]);
  expect((await s.pessoas()).map((p) => p.convidadoAte)).toEqual([1800000000, null]);
  expect((await s.info()).membrosConvidam).toBe(true);
  expect(await s.token('cs')).toEqual({ url: 'wss://lk', token: 't', screen_token: '' });
});

test('an older preview without tipo or sala is a member invite', async () => {
  const { s } = await servidorCom(() => ({ status: 200, corpo: { servidor: 'G', convidado_por: 'F' } }));
  expect(await s.previa('abcdefgh')).toMatchObject({ tipo: 'membro', sala: null });
});

test('my devices follow the porteiro contract: GET /api/eu/aparelhos and DELETE by id', async () => {
  const { s, calls } = await servidorCom((c) => c.metodo === 'GET'
    ? { status: 200, corpo: [{ id: 'a/1', nome_aparelho: 'iPhone', criado_em: 100, ultimo_uso: 200, atual: false }, { id: 'a2', nome_aparelho: '', criado_em: 1, ultimo_uso: 300, atual: true }] }
    : { status: 204, corpo: null });
  expect(await s.aparelhos()).toEqual([
    { id: 'a/1', nomeAparelho: 'iPhone', criadoEm: 100, ultimoUso: 200, atual: false },
    { id: 'a2', nomeAparelho: 'Aparelho sem nome', criadoEm: 1, ultimoUso: 300, atual: true },
  ]);
  await s.removerAparelho('a/1');
  expect(calls.map((c) => `${c.metodo} ${c.rota}`)).toEqual(['GET /api/eu/aparelhos', 'DELETE /api/eu/aparelhos/a%2F1']);
});

test('upload test ticket: POST /api/upload-test/autorizacao; 404 means an older server without tickets', async () => {
  const { s, calls } = await servidorCom(() => ({ status: 200, corpo: { token: 'tk', expira_em: 20 } }));
  expect(await s.autorizarUpload()).toBe('tk');
  expect(calls[0]).toMatchObject({ metodo: 'POST', rota: '/api/upload-test/autorizacao' });
  const antigo = await servidorCom(() => ({ status: 404 }));
  expect(await antigo.s.autorizarUpload()).toBeNull();
  const cheio = await servidorCom(() => ({ status: 429 }));
  await expect(cheio.s.autorizarUpload()).rejects.toMatchObject({ status: 429 });
});

test('a refused ticket ends the measurement as "sem resposta" without sending samples', async () => {
  const { uploadMedido } = await import('./servidor');
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  onTestFinished(() => { vi.unstubAllGlobals(); });
  localStorage.removeItem('stackcall.upload');
  const autorizar = vi.fn().mockRejectedValue(new Error('429'));
  expect(await uploadMedido('https://b.test', true, autorizar)).toBeNull();
  expect(autorizar).toHaveBeenCalledOnce();
  expect(fetch).not.toHaveBeenCalled();
});

test('phase 2: a community client uses /api/servidores/{id}; the default one keeps the legacy routes', async () => {
  const { mod, calls } = await servidorCom((c) => ({ status: 200, corpo: c.rota.endsWith('/token') ? { url: 'wss://x', token: 't', screen_token: 's' } : [] }));
  const cs = mod.servidorReal('https://galera.test', { id: 'cs 1', padrao: false });
  const galera = mod.servidorReal('https://galera.test', { id: 'g', padrao: true });
  await cs.salas();
  await cs.token('geral');
  await cs.boras();
  await galera.salas();
  await galera.token('geral');
  expect(calls.map((c) => c.rota)).toEqual([
    '/api/servidores/cs%201/salas', '/api/servidores/cs%201/salas/geral/token', '/api/servidores/cs%201/boras',
    '/api/salas', '/api/salas/geral/token',
  ]);
  calls.length = 0;
  await galera.expulsar('p');
  await cs.banir('p', true);
  expect(calls).toMatchObject([{ metodo: 'DELETE', rota: '/api/servidores/g/pessoas/p' }, { metodo: 'PUT', rota: '/api/servidores/cs%201/pessoas/p/banimento', corpo: { banido: true } }]);
});

test('phase 2: instance info, my account with the creation quota, and the community list', async () => {
  const { s } = await servidorCom((c) => ({
    status: 200,
    corpo: c.rota === '/api/servidor' ? { nome: 'Galera', comunidades: true, servidor_padrao_id: 'g' }
      : c.rota === '/api/eu' ? { id: '1', nome: 'R', papel: null, papel_instancia: 'dono', criacao_servidores: { permitido: true, usados: 1, limite: 3 } }
        : [{ id: 'cs', nome: 'CS', papel: 'admin', convidado_ate: null, padrao: false, em_call: true }],
  }));
  expect(await s.info()).toMatchObject({ comunidades: true, padraoId: 'g' });
  expect(await s.eu()).toMatchObject({ papel: 'membro', papelInstancia: 'dono', criacao: { permitido: true, usados: 1, limite: 3 } });
  expect(await s.comunidades()).toEqual([{ id: 'cs', nome: 'CS', papel: 'admin', convidadoAte: null, padrao: false, emCall: true }]);
});
