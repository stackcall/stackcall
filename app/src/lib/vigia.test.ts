import { criarVigia } from './vigia';
import { ApiError, type Bora, type Pessoa, type Servidor } from './servidor';

const pessoa = (id: string, nome: string, p: Partial<Pessoa> = {}): Pessoa => ({
  id, nome, papel: 'membro', avatar: null, banner: null, bio: '', tema: 'papel', cor: null, online: true, amigo: false, sala: null, jogo: null, ...p,
});
const bora = (id: string, autor: string): Bora => ({ id, autor, sala: null, recado: '', criadoEm: 0, expiraEm: 0, respostas: [] });

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

test('pokes and new Bora? from another server notify with its name; a friend joining a call too', async () => {
  let rodada = 0;
  const fv: Partial<Servidor> = {
    pessoas: async () => {
      rodada++;
      return [
        pessoa('eu', 'bronze', { cutucadas: rodada === 2 ? [{ id: 'k1', de: 'rafa', recado: 'bora', criadoEm: 0 }] : [] }),
        pessoa('rafa', 'Rafa', { amigo: true, sala: rodada >= 2 ? 'cs' : null }),
        pessoa('gus', 'Gus', { sala: rodada >= 2 ? 'cs' : null }),
      ];
    },
    boras: async () => (rodada >= 2 ? [bora('b0', 'gus'), bora('b1', 'rafa')] : [bora('b0', 'gus')]),
  };
  const ev = { aoCutucada: vi.fn(), aoBora: vi.fn(), aoEntrouCall: vi.fn(), aoMudar: vi.fn() };
  const v = criarVigia(() => [{ url: 'https://fv', nome: 'Fivestack' }], () => fv as Servidor, ev, 1000);
  await vi.advanceTimersByTimeAsync(0);
  // First round only records: no notice for the Bora? that already existed.
  expect(ev.aoBora).not.toHaveBeenCalled();
  expect(ev.aoMudar).toHaveBeenLastCalledWith(new Map([['https://fv', { call: false, avisos: 0, semSessao: false }]]));
  await vi.advanceTimersByTimeAsync(1000);
  expect(ev.aoCutucada).toHaveBeenCalledWith(expect.objectContaining({ de: 'Rafa', recado: 'bora', servidor: { url: 'https://fv', nome: 'Fivestack' } }));
  expect(ev.aoBora).toHaveBeenCalledTimes(1);
  expect(ev.aoBora.mock.calls[0][1]).toBe('Rafa');
  // Only the friend (Rafa) joining a call notifies; Gus is not a friend.
  expect(ev.aoEntrouCall).toHaveBeenCalledTimes(1);
  expect(ev.aoEntrouCall.mock.calls[0][0]).toMatchObject({ nome: 'Rafa' });
  expect(ev.aoMudar).toHaveBeenLastCalledWith(new Map([['https://fv', { call: true, avisos: 2, semSessao: false }]]));
  v.limpar('https://fv');
  expect(ev.aoMudar).toHaveBeenLastCalledWith(new Map([['https://fv', { call: true, avisos: 0, semSessao: false }]]));
  v.parar();
});

test('a dead session on another server marks it and keeps polling the rest', async () => {
  const morto: Partial<Servidor> = { pessoas: async () => { throw new ApiError(401, 'acabou'); }, boras: async () => [] };
  const ev = { aoCutucada: vi.fn(), aoBora: vi.fn(), aoEntrouCall: vi.fn(), aoMudar: vi.fn() };
  const v = criarVigia(() => [{ url: 'https://x', nome: 'X' }], () => morto as Servidor, ev, 1000);
  await vi.advanceTimersByTimeAsync(0);
  expect(ev.aoMudar).toHaveBeenLastCalledWith(new Map([['https://x', { call: false, avisos: 0, semSessao: true }]]));
  v.parar();
});

test('phase 2: each community of the same origin is watched with its own client, and its notices carry it', async () => {
  const servidorDe = vi.fn((_url: string, escopo?: { id: string }) => ({
    pessoas: async () => [pessoa('eu', 'bronze', { cutucadas: escopo?.id === 'cs' ? [{ id: 'k9', de: 'rafa', recado: '', criadoEm: 0 }] : [] }), pessoa('rafa', 'Rafa')],
    boras: async () => [],
  }) as unknown as Servidor);
  const ev = { aoCutucada: vi.fn(), aoBora: vi.fn(), aoEntrouCall: vi.fn(), aoMudar: vi.fn() };
  const cs = { url: 'https://galera', nome: 'CS', comunidade: 'cs', padrao: false };
  const v = criarVigia(() => [cs, { url: 'https://galera', nome: 'Galera', comunidade: 'g', padrao: true }], servidorDe, ev, 1000);
  await vi.advanceTimersByTimeAsync(0);
  v.parar();
  expect(servidorDe).toHaveBeenCalledWith('https://galera', { id: 'cs', padrao: false });
  expect(servidorDe).toHaveBeenCalledWith('https://galera', { id: 'g', padrao: true });
  expect(ev.aoCutucada).toHaveBeenCalledTimes(1);
  expect(ev.aoCutucada).toHaveBeenCalledWith(expect.objectContaining({ servidor: cs }));
  const estado = ev.aoMudar.mock.lastCall?.[0] as Map<string, { avisos: number }> | undefined;
  expect(estado?.get('https://galera#cs')?.avisos).toBe(1);
  expect(estado?.get('https://galera#g')?.avisos).toBe(0);
});
