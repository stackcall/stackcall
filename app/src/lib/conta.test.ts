import { LOGIN_PATTERN, adiarProteger, codigoCurtoValido, normalizarCodigoCurto, precisaProteger, sugerirLogin } from './conta';

test('login rule and suggestion from the display name', () => {
  expect(sugerirLogin('João Pé')).toBe('joao.pe');
  expect(sugerirLogin('San!')).toBe('san');
  expect(LOGIN_PATTERN.test('san')).toBe(true);
  expect(LOGIN_PATTERN.test('Sa')).toBe(false);
  expect(LOGIN_PATTERN.test('com espaço')).toBe(false);
});

test('short code as typed becomes ABCD-1234', () => {
  expect(normalizarCodigoCurto('abcd1234')).toBe('ABCD-1234');
  expect(normalizarCodigoCurto(' abcd - 1234 ')).toBe('ABCD-1234');
  expect(normalizarCodigoCurto('ab')).toBe('AB');
  expect(codigoCurtoValido('ABCD-1234')).toBe(true);
  expect(codigoCurtoValido('ABCD-12')).toBe(false);
});

test('"Proteja sua conta" shows for an old account and hides for 7 days after "Depois"', () => {
  localStorage.clear();
  const antiga = { convidadoAte: null, login: null, passkeys: 0 };
  expect(precisaProteger(antiga, 1000)).toBe(true);
  expect(precisaProteger({ ...antiga, login: 'san' }, 1000)).toBe(false);
  expect(precisaProteger({ ...antiga, passkeys: 1 }, 1000)).toBe(false);
  expect(precisaProteger({ ...antiga, convidadoAte: 5 }, 1000)).toBe(false);
  expect(precisaProteger({ convidadoAte: null }, 1000)).toBe(false);
  adiarProteger(1000);
  expect(precisaProteger(antiga, 1000 + 6 * 86_400_000)).toBe(false);
  expect(precisaProteger(antiga, 1000 + 7 * 86_400_000)).toBe(true);
});
