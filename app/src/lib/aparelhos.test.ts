import { usadoEm } from './aparelhos';

test('last use reads as now, minutes, hours, yesterday or the date', () => {
  const agora = new Date(2026, 11, 1, 22, 0);
  const s = (d: Date) => d.getTime() / 1000;
  expect(usadoEm(s(agora) - 30, agora)).toBe('agora');
  expect(usadoEm(s(agora) - 12 * 60, agora)).toBe('há 12 min');
  expect(usadoEm(s(agora) - 3 * 3600, agora)).toBe('há 3 h');
  expect(usadoEm(s(new Date(2026, 10, 30, 21, 40)), agora)).toBe('ontem 21:40');
  expect(usadoEm(s(new Date(2026, 10, 25, 9, 0)), agora)).toBe('25/11/2026');
});
