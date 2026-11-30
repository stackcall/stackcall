import { acessoAte, faltaAcesso } from './convidado';

const s = (d: Date) => d.getTime() / 1000;

test('access end shows the hour, with "amanhã" or the date when it is not today', () => {
  const agora = new Date(2026, 10, 30, 21, 40);
  expect(acessoAte(s(new Date(2026, 10, 30, 23, 5)), agora)).toBe('23:05');
  expect(acessoAte(s(new Date(2026, 11, 1, 21, 40)), agora)).toBe('amanhã 21:40');
  expect(acessoAte(s(new Date(2026, 11, 3, 8, 0)), agora)).toBe('03/12 08:00');
});

test('time left rounds up and ends in "acabou"', () => {
  const agora = new Date(2026, 10, 30, 12, 0).getTime();
  expect(faltaAcesso(agora / 1000 + 24 * 3600, agora)).toBe('24 h');
  expect(faltaAcesso(agora / 1000 + 61 * 60, agora)).toBe('2 h');
  expect(faltaAcesso(agora / 1000 + 40 * 60 - 5, agora)).toBe('40 min');
  expect(faltaAcesso(agora / 1000 - 1, agora)).toBe('acabou');
});
