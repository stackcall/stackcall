import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

const host = '127.0.0.1';
const caddy = process.env.CADDY_BIN ?? 'caddy';
const frame = Buffer.from([0x81, 0x02, 0x6f, 0x6b]);
const requestTimeout = 3000;

async function listen(server) {
  server.listen(0, host);
  await once(server, 'listening');
  return server.address().port;
}

function closeFixture(server) {
  const sockets = new Set();
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  return () => new Promise((resolve) => {
    server.close(resolve);
    for (const socket of sockets) socket.destroy();
  });
}

async function stopCaddy(proxy, closed) {
  proxy.kill('SIGTERM');
  const force = setTimeout(() => proxy.kill('SIGKILL'), 1000);
  try {
    if (!await Promise.race([closed, delay(3000, false, { ref: false })])) {
      assert.fail('Caddy did not close its process and pipes after SIGKILL');
    }
  } finally {
    clearTimeout(force);
    proxy.stdout.destroy();
    proxy.stderr.destroy();
    proxy.unref();
  }
}

function get(port, path, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ hostname: host, port, path, headers, agent: false });
    let upgraded;
    let finished = false;
    const deadline = setTimeout(() => finish(new Error(`Proxy response timed out after ${requestTimeout} ms`)), requestTimeout);
    function finish(error, status) {
      if (finished) return;
      finished = true;
      clearTimeout(deadline);
      upgraded?.destroy();
      req.destroy();
      if (error) reject(error);
      else resolve(status);
    }
    req.once('response', (res) => {
      res.once('error', finish);
      res.once('end', () => finish(null, res.statusCode));
      res.resume();
    });
    req.once('upgrade', (res, socket, head) => {
      upgraded = socket;
      let received = Buffer.alloc(0);
      socket.once('error', finish);
      socket.once('close', () => finish(new Error('WebSocket closed before the expected frame')));
      const receive = (chunk) => {
        received = Buffer.concat([received, chunk]);
        if (received.length < frame.length) return;
        try {
          assert.deepEqual(received.subarray(0, frame.length), frame);
          finish(null, res.statusCode);
        } catch (error) {
          finish(error);
        }
      };
      socket.on('data', receive);
      receive(head);
    });
    req.once('error', finish);
    req.end();
  });
}

const websocket = {
  Connection: 'Upgrade',
  Upgrade: 'websocket',
  'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
  'Sec-WebSocket-Version': '13',
};

function upgrade(req, socket) {
  const accept = createHash('sha1')
    .update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
    .digest('base64');
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
}

test('Proxy fixture bounds a stalled HTTP body and rejects an early WebSocket close', { timeout: 6000 }, async (t) => {
  const server = createServer((_req, res) => res.writeHead(200).write('unfinished'));
  server.on('upgrade', (req, socket) => {
    upgrade(req, socket);
    socket.end();
  });
  t.after(closeFixture(server));
  const port = await listen(server);
  await Promise.all([
    assert.rejects(get(port, '/r/fixture'), /Proxy response timed out/),
    assert.rejects(get(port, '/rtc', websocket), /WebSocket closed before the expected frame/),
  ]);
});

for (const layout of ['stackcall', 'selfhost-routes']) {
  test(`Caddy ${layout} guards signaling and keeps WebSocket and the rest of the site working`, { timeout: 20000 }, async (t) => {
    const directory = await mkdtemp(join(tmpdir(), 'stackcall-caddy-test-'));
    let guard = 204;
    const authRequests = [];
    const upstreamPaths = [];
    const porteiro = createServer((req, res) => {
      if (new URL(req.url, `http://${host}`).pathname === '/api/health') {
        res.writeHead(200).end();
        return;
      }
      if (req.url === '/c/fixture-convite-queda') {
        req.destroy();
        return;
      }
      if (req.url.startsWith('/r/') || req.url.startsWith('/c/')) {
        const fragment = req.url.startsWith('/r/') ? 'recuperar' : 'convite';
        res.writeHead(302, { Location: `/app/#${fragment}=${req.url.slice(3)}` }).end();
        return;
      }
      if (req.url.startsWith('/api/convites/') ||
          req.url.startsWith('/api/recuperacoes/') || req.url.startsWith('/api/aparelhos/autorizar/')) {
        res.writeHead(404).end();
        return;
      }
      const original = new URL(req.headers['x-forwarded-uri'] ?? '/', `http://${host}`);
      authRequests.push({
        method: req.method,
        target: req.url,
        path: original.pathname,
        upgrade: req.headers.upgrade,
        connectionUpgrade: /(?:^|,)\s*upgrade\s*(?:,|$)/i.test(req.headers.connection ?? ''),
      });
      if (req.url !== '/internal/livekit-join') {
        res.writeHead(404).end();
        return;
      }
      const credential = req.headers.authorization ?? original.searchParams.get('access_token');
      res.writeHead(credential === 'fixture' || credential === 'Bearer fixture' ? guard : 401).end();
    });
    const sfu = createServer((req, res) => {
      upstreamPaths.push(req.url);
      res.writeHead(200).end();
    });
    sfu.on('upgrade', (req, socket) => {
      upstreamPaths.push(req.url);
      upgrade(req, socket);
      socket.end(frame);
    });
    const reservation = createServer();
    const closePorteiro = closeFixture(porteiro);
    const closeSfu = closeFixture(sfu);
    const closeReservation = closeFixture(reservation);
    let stopProxy;
    t.after(async () => {
      try {
        await Promise.all([closePorteiro(), closeSfu(), closeReservation(), stopProxy?.()]);
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    });
    const apiPort = await listen(porteiro);
    const sfuPort = await listen(sfu);
    const port = await listen(reservation);
    await closeReservation();

    const source = await readFile(new URL(`../caddy/${layout}.caddy`, import.meta.url), 'utf8');
    const site = `http://${host}:${port} {\n  log {\n    output stdout\n  }\n`;
    // Keep the production route blocks. Replace only TLS and the endpoints with local fixtures.
    const header = source.indexOf('\n\theader {');
    if (layout === 'stackcall') assert.ok(header >= 0, 'VPS site header block');
    const routes = layout === 'stackcall' ? site + source.slice(header) : `${site}\n${source}\n}`;
    const config = join(directory, 'Caddyfile');
    await writeFile(config, `{\n  admin off\n  persist_config off\n}\n${routes}`
      .replace(/127\.0\.0\.1:8100|porteiro:8100/g, `${host}:${apiPort}`)
      .replace(/127\.0\.0\.1:7880|livekit:7880/g, `${host}:${sfuPort}`));

    const proxy = spawn(caddy, ['run', '--config', config, '--adapter', 'caddyfile'], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, XDG_DATA_HOME: directory, XDG_CONFIG_HOME: directory },
    });
    const closed = new Promise((resolve) => proxy.once('close', () => resolve(true)));
    let startupError;
    let logs = '';
    let accessLogs = '';
    stopProxy = async () => {
      await stopCaddy(proxy, closed);
      assert.ok(!logs.includes('fixture-convite-queda'), 'Invite codes must stay out of error logs');
    };
    proxy.on('error', (error) => { startupError = error; });
    proxy.stderr.on('data', (chunk) => { logs += chunk; });
    proxy.stdout.on('data', (chunk) => { accessLogs += chunk; });
    const deadline = Date.now() + 5000;
    while (await get(port, '/api/health').catch(() => 0) !== 200) {
      if (startupError) throw startupError;
      if (proxy.exitCode !== null || proxy.signalCode !== null || Date.now() >= deadline) {
        assert.fail(`Caddy startup failed: ${logs.slice(-3000)}`);
      }
      await delay(50);
    }

    const status = await get(port, '/rtc?access_token=fixture', websocket);
    assert.deepEqual(authRequests[0], {
      method: 'GET', target: '/internal/livekit-join', path: '/rtc', upgrade: undefined, connectionUpgrade: false,
    });
    assert.equal(status, 101);
    assert.equal(await get(port, '/rtc/rtc?access_token=fixture', websocket), 101);
    assert.equal(await get(port, '/rtc/rtc/v1', { ...websocket, Authorization: 'Bearer fixture' }), 101);
    assert.equal(await get(port, '/rtc/rtc/v1/validate?access_token=fixture'), 200);
    assert.equal(await get(port, '/rtc/rtc/v1', {
      ...websocket, 'X-Forwarded-Uri': '/rtc/v1?access_token=fixture',
    }), 401);
    guard = 503;
    assert.equal(await get(port, '/rtc/rtc/v1?access_token=fixture', websocket), 503);
    assert.equal(await get(port, '/api/health'), 200);
    assert.equal(await get(port, '/internal/livekit-join?access_token=fixture'), 404);
    assert.equal(await get(port, '/c/fixture-convite'), 302);
    assert.equal(await get(port, '/c/fixture-convite-queda'), 502);
    assert.equal(await get(port, '/api/convites/fixture-convite/aceitar'), 404);
    assert.equal(await get(port, '/r/fixture-recuperacao'), 302);
    assert.equal(await get(port, '/api/recuperacoes/fixture-recuperacao'), 404);
    assert.equal(await get(port, '/api/aparelhos/autorizar/fixture-aparelho'), 404);
    assert.equal(await get(port, '/api/health?log=sentinela'), 200);
    const logDeadline = Date.now() + 3000;
    while (!accessLogs.includes('log=sentinela')) {
      if (Date.now() >= logDeadline) assert.fail('Caddy did not write the control access log');
      await delay(20);
    }
    assert.ok(!accessLogs.includes('fixture-convite'), 'Invite codes must stay out of access logs');
    assert.ok(!accessLogs.includes('fixture-recuperacao'), 'Recovery codes must stay out of access logs');
    assert.ok(!accessLogs.includes('fixture-aparelho'), 'Device codes must stay out of access logs');
    assert.deepEqual(upstreamPaths, [
      '/rtc?access_token=fixture', '/rtc?access_token=fixture', '/rtc/v1', '/rtc/v1/validate?access_token=fixture',
    ]);
    assert.deepEqual(authRequests.map(({ path }) => path), ['/rtc', '/rtc', '/rtc/v1', '/rtc/v1/validate', '/rtc/v1', '/rtc/v1']);
  });
}
