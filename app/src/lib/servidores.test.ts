import { mesmaOrigem } from './servidores';

test('same server whatever the trailing slash; a bad address never matches', () => {
  expect(mesmaOrigem('https://galera.exemplo/', 'https://galera.exemplo')).toBe(true);
  expect(mesmaOrigem('https://galera.exemplo', 'https://outra.turma')).toBe(false);
  expect(mesmaOrigem('não é url', 'https://galera.exemplo')).toBe(false);
  expect(mesmaOrigem('https://galera.exemplo', null)).toBe(false);
});

test('server initials', async () => {
  const { iniciaisServidor } = await import('./servidores');
  expect(iniciaisServidor('Galera')).toBe('GA');
  expect(iniciaisServidor('Fivestack CS')).toBe('FC');
  expect(iniciaisServidor('cs')).toBe('CS');
});

test('phase 2: the community opened last is kept per origin, and a push link opens one community', async () => {
  const { comunidadeAtual, escolherComunidade, comunidadeDoEndereco, chaveServidor } = await import('./servidores');
  escolherComunidade('https://galera.exemplo/', 'cs');
  escolherComunidade('https://outra.exemplo', 'x');
  expect(comunidadeAtual('https://galera.exemplo')).toBe('cs');
  expect(comunidadeAtual('https://nova.exemplo')).toBeNull();
  expect(chaveServidor('https://galera.exemplo', 'cs')).not.toBe(chaveServidor('https://galera.exemplo'));
  history.replaceState(null, '', '/app/#bora&servidor=cs-1');
  expect(comunidadeDoEndereco()).toBe('cs-1');
  expect(location.hash).toBe('');
  history.replaceState(null, '', '/app/#servidor=../x');
  expect(comunidadeDoEndereco()).toBeNull();
});

test('the dead Contabo server leaves the saved list when the app loads', async () => {
  localStorage.setItem('stackcall.servidores', JSON.stringify([
    { url: 'https://stackcall.80-190-79-129.sslip.io/', nome: 'Velho' },
    { url: 'https://galera.exemplo', nome: 'Galera' },
  ]));
  localStorage.setItem('stackcall.servidorAtual', 'https://stackcall.80-190-79-129.sslip.io');
  vi.resetModules();
  const { lerServidores } = await import('./servidores');
  expect(lerServidores().map((s) => s.nome)).toEqual(['Galera']);
  expect(localStorage.getItem('stackcall.servidorAtual')).toBeNull();
});
