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
