import { medirUpload, taxaUpload, uploadMedido } from './servidor';

test('upload rate ignores the requests under 1 MB', () => {
  const mb = 1024 * 1024;
  // 256 KB in 500 ms would drag the average down; only the 1 MB and 2 MB requests count.
  expect(taxaUpload([{ bytes: mb / 4, ms: 500 }, { bytes: mb, ms: 400 }, { bytes: 2 * mb, ms: 600 }]))
    .toBeCloseTo((3 * mb * 8) / 1e6, 5);
  expect(taxaUpload([{ bytes: mb / 4, ms: 1000 }])).toBeCloseTo((mb / 4 * 8) / 1e6, 5);
  expect(taxaUpload([])).toBe(0);
});

test('upload test keeps two requests in flight', async () => {
  let open = 0;
  let most = 0;
  vi.stubGlobal('fetch', async () => {
    most = Math.max(most, ++open);
    await new Promise((r) => setTimeout(r, 20));
    open--;
    return new Response(null, { status: 204 });
  });
  onTestFinished(() => { vi.unstubAllGlobals(); });
  expect(await medirUpload('https://srv.test/', 0.1)).toBeGreaterThan(0);
  expect(most).toBe(2);
});

test('upload test returns null when the server refuses', async () => {
  vi.stubGlobal('fetch', async () => new Response(null, { status: 500 }));
  onTestFinished(() => { vi.unstubAllGlobals(); });
  expect(await medirUpload('https://srv.test', 0.1)).toBeNull();
});

test('a ticket goes as Bearer on every sample of the same test', async () => {
  const auth: (string | null)[] = [];
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    auth.push(new Headers(init.headers).get('authorization'));
    await new Promise((r) => setTimeout(r, 10));
    return new Response(JSON.stringify({ bytes: 1, ms: 1 }), { status: 200 });
  });
  onTestFinished(() => { vi.unstubAllGlobals(); });
  expect(await medirUpload('https://srv.test', 0.05, 'tk1')).toBeGreaterThan(0);
  expect(auth.length).toBeGreaterThanOrEqual(2); // both connections, at least one sample each
  expect(new Set(auth)).toEqual(new Set(['Bearer tk1']));
});

test('no ticket (older server): no Authorization header', async () => {
  const auth: (string | null)[] = [];
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    auth.push(new Headers(init.headers).get('authorization'));
    return new Response(null, { status: 204 });
  });
  onTestFinished(() => { vi.unstubAllGlobals(); });
  await medirUpload('https://srv.test', 0.02, null);
  expect(new Set(auth)).toEqual(new Set([null]));
});

test('a window that ends before the first request still takes one sample per connection', async () => {
  let pedidos = 0;
  vi.stubGlobal('fetch', async () => {
    pedidos++;
    await new Promise((r) => setTimeout(r, 5));
    return new Response(null, { status: 204 });
  });
  onTestFinished(() => { vi.unstubAllGlobals(); });
  expect(await medirUpload('https://srv.test', 0, null)).toBeGreaterThan(0);
  expect(pedidos).toBe(2);
});

test('a fast connection fits the ticket budget even when several friends measure together', async () => {
  let bytes = 0;
  let now = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    bytes += (init.body as Uint8Array).byteLength;
    now += 50;
    return new Response(null, { status: bytes > 64 * 1024 * 1024 ? 429 : 200 });
  });
  onTestFinished(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
  expect(await medirUpload('https://srv.test', 5, 'ticket')).toBeGreaterThan(0);
  expect(bytes).toBeLessThanOrEqual(16 * 1024 * 1024);
});

test('a busy server keeps completed samples, but never invents an upload', async () => {
  let available = 6;
  vi.stubGlobal('fetch', async () => new Response(null, { status: available-- > 0 ? 200 : 429 }));
  onTestFinished(() => { vi.unstubAllGlobals(); });
  expect(await medirUpload('https://srv.test', 5, 'ticket')).toBeGreaterThan(0);
  expect(await medirUpload('https://srv.test', 5, 'ticket')).toBeNull();
});

test('an unresponsive server releases both requests and a stuck ticket allows retry', async () => {
  vi.useFakeTimers();
  onTestFinished(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
  const aborted = vi.fn();
  vi.stubGlobal('fetch', (_url: string, { signal }: RequestInit) => new Promise((_, reject) => {
    signal!.addEventListener('abort', () => { aborted(); reject(); });
  }));
  const url = 'https://stuck.test';
  const waiting = uploadMedido(url, true, () => new Promise(() => {}));
  await vi.advanceTimersByTimeAsync(5000);
  expect(await waiting).toBeNull();
  const retry = uploadMedido(url, true, async () => 'ticket');
  await vi.advanceTimersByTimeAsync(7000);
  expect(await retry).toBeNull();
  expect(aborted).toHaveBeenCalledTimes(2);
});
