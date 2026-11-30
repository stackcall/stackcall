import { lerUsuario } from './servidor';

type Chamada = { metodo: string; rota: string; corpo: unknown };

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

test('/api/eu brings login, password and passkey count; other lists leave them out', () => {
  expect(lerUsuario({ id: '1', nome: 'San', login: 'san', tem_senha: false, passkeys: 2 })).toMatchObject({ login: 'san', temSenha: false, passkeys: 2 });
  expect(lerUsuario({ id: '1', nome: 'San', login: null, tem_senha: true, passkeys: 0 })).toMatchObject({ login: null, temSenha: true, passkeys: 0 });
  expect(lerUsuario({ id: '1', nome: 'San' })).not.toHaveProperty('login');
});

test('a wrong password does not drop the session: only "Usuário ou senha inválidos"', async () => {
  const { mod, s } = await servidorCom(() => ({ status: 401, corpo: { erro: 'Usuário ou senha inválidos' } }));
  const perdeu = vi.fn();
  onTestFinished(mod.aoPerderSessao(perdeu));
  await expect(s.entrarSenha('san', 'errada-errada')).rejects.toMatchObject({ status: 401, message: 'Usuário ou senha inválidos' });
  await expect(s.recuperarSenha('codigo', 'nova-senha-123')).rejects.toMatchObject({ status: 401 });
  expect(perdeu).not.toHaveBeenCalled();
});

test('passkey calls send only the credential: the ceremony rides the cookie', async () => {
  const { s, calls } = await servidorCom((c) => (c.rota.endsWith('/opcoes')
    ? { status: 200, corpo: { publicKey: { challenge: 'AQID' } } } : { status: 200, corpo: { id: 'u', nome: 'San' } }));
  expect(await s.opcoesEntrarPasskey()).toEqual({ publicKey: { challenge: 'AQID' } });
  await s.entrarPasskey({ id: 'cred' });
  expect(calls[1]).toMatchObject({ metodo: 'POST', rota: '/api/entrar/passkey', corpo: { credencial: { id: 'cred' }, web: false } });
  expect(calls[1].corpo).not.toHaveProperty('cerimonia');
});

test('the device code poll reads 202 as waiting, 410 as expired and a session as signed in', async () => {
  let status = 202;
  const { s } = await servidorCom(() => (status === 200 ? { status, corpo: { usuario: { id: 'u', nome: 'San' } } } : { status, corpo: status === 410 ? { erro: 'venceu' } : {} }));
  expect(await s.consultarCodigo('q')).toEqual({ estado: 'esperando' });
  status = 410;
  expect(await s.consultarCodigo('q')).toEqual({ estado: 'vencido' });
  status = 200;
  expect(await s.consultarCodigo('q')).toMatchObject({ estado: 'entrou', eu: { nome: 'San' } });
});

test('recovery by password sends the login only when the screen asks for one', async () => {
  const { s, calls } = await servidorCom(() => ({ status: 200, corpo: { id: 'u', nome: 'Caio' } }));
  await s.recuperarSenha('abc', 'nova-senha-123');
  await s.recuperarSenha('abc', 'nova-senha-123', 'caio');
  expect(calls[0].corpo).not.toHaveProperty('login');
  expect(calls[1]).toMatchObject({ rota: '/api/recuperacoes/abc/senha', corpo: { login: 'caio', nova: 'nova-senha-123' } });
});

test('the PC asks for a short code with its device name, so the browser preview can show it', async () => {
  const { s, calls } = await servidorCom(() => ({ status: 200, corpo: { codigo_curto: 'ABCD-1234', consulta: 'q', expira_em: 1 } }));
  await s.pedirCodigo();
  expect(calls[0]).toMatchObject({ metodo: 'POST', rota: '/api/entrar/codigo', corpo: { aparelho: expect.any(String) } });
});
