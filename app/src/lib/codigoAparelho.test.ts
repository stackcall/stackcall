import { esperarCodigo, validadeCodigo } from './codigoAparelho';
import type { ConsultaCodigo, Servidor } from './servidor';

const servidorCom = (respostas: (ConsultaCodigo | Error)[]) => {
  const consultarCodigo = vi.fn(async () => {
    const r = respostas.shift() ?? { estado: 'esperando' };
    if (r instanceof Error) throw r;
    return r;
  });
  return { s: { consultarCodigo } as unknown as Servidor, consultarCodigo };
};

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

test('waits through 202 and a network error, then signs in', async () => {
  const { s, consultarCodigo } = servidorCom([{ estado: 'esperando' }, new Error('offline'), { estado: 'entrou', eu: { id: 'u', nome: 'San' } as never }]);
  const aoEntrar = vi.fn();
  esperarCodigo(s, 'q', { aoEntrar, aoVencer: vi.fn() }, 2500);
  await vi.advanceTimersByTimeAsync(2500 * 3);
  expect(consultarCodigo).toHaveBeenCalledTimes(3);
  expect(aoEntrar).toHaveBeenCalledWith(expect.objectContaining({ nome: 'San' }));
  await vi.advanceTimersByTimeAsync(10_000);
  expect(consultarCodigo).toHaveBeenCalledTimes(3);
});

test('an expired code stops and says so', async () => {
  const { s, consultarCodigo } = servidorCom([{ estado: 'vencido' }]);
  const aoVencer = vi.fn();
  esperarCodigo(s, 'q', { aoEntrar: vi.fn(), aoVencer }, 2500);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(aoVencer).toHaveBeenCalledTimes(1);
  expect(consultarCodigo).toHaveBeenCalledTimes(1);
});

test('parar stops the poll', async () => {
  const { s, consultarCodigo } = servidorCom([]);
  const parar = esperarCodigo(s, 'q', { aoEntrar: vi.fn(), aoVencer: vi.fn() }, 2500);
  await vi.advanceTimersByTimeAsync(2500);
  parar();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(consultarCodigo).toHaveBeenCalledTimes(1);
});

test('minutes left', () => {
  expect(validadeCodigo(1000 + 9 * 60 + 30, 1000)).toBe('Vale por mais 9 min.');
  expect(validadeCodigo(1030, 1000)).toBe('Vale por menos de 1 min.');
});
