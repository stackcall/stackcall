import { LOGIN_PATTERN, codigoCurtoValido, normalizarCodigoCurto, sugerirLogin } from './conta';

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
