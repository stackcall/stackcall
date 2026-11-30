import { esconderPassos, lerPassos, marcarMicTestado, passosOcultos } from './passos';

beforeEach(() => localStorage.clear());

test('each step is done when the app can see it done', () => {
  expect(lerPassos(false).map((p) => p.feito)).toEqual([false, false, false]);
  marcarMicTestado();
  localStorage.setItem('stackcall.atalhos', JSON.stringify({ teclas: { mic: 'Ctrl+M' } }));
  localStorage.setItem('stackcall.placa', JSON.stringify({ gpu: { name: 'RTX', driver: '1' }, trials: [], at: 1 }));
  expect(lerPassos(false).map((p) => [p.id, p.feito])).toEqual([['mic', true], ['atalho', true], ['placa', true]]);
});

test('the web only has the mic step, and hiding sticks', () => {
  expect(lerPassos(true).map((p) => p.id)).toEqual(['mic']);
  expect(passosOcultos()).toBe(false);
  esconderPassos();
  expect(passosOcultos()).toBe(true);
});
