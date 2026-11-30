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

async function listen(server) {
  server.listen(0, host);
  await once(server, 'listening');
  return server.address().port;
}

function get(port, path, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ hostname: host, port, path, headers }, (res) => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on('upgrade', (res, socket, head) => {
      const receive = (chunk) => {
        socket.destroy();
        try {
          assert.deepEqual(chunk.subarray(0, frame.length), frame);
          resolve(res.statusCode);
        } catch (error) {
          reject(error);
        }
      };
      if (head.length >= frame.length) {
        receive(head);
      } else {
        let received = head;
        socket.setTimeout(3000, () => socket.destroy(new Error('WebSocket frame timed out')));
        socket.on('error', reject);
        socket.on('data', (chunk) => {
          received = Buffer.concat([received, chunk]);
          if (received.length >= frame.length) receive(received);
        });
      }
    });
    req.on('error', reject);
    req.setTimeout(3000, () => req.destroy(new Error('HTTP request timed out')));
    req.end();
  });
}

const websocket = {
  Connection: 'Upgrade',
  Upgrade: 'websocket',
  'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
  'Sec-WebSocket-Version': '13',
};

for (const layout of ['stackcall', 'selfhost-routes']) {
  test(`Caddy ${layout} guards signaling and keeps WebSocket and the rest of the site working`, { timeout: 20000 }, async (t) => {
    const directory = await mkdtemp(join(tmpdir(), 'stackcall-caddy-test-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    let guard = 204;
    const authRequests = [];
    const upstreamPaths = [];
    const porteiro = createServer((req, res) => {
      if (new URL(req.url, `http://${host}`).pathname === '/api/health') {
        res.writeHead(200).end();
        return;
      }
      if (req.url.startsWith('/r/')) {
        res.writeHead(302, { Location: '/app/#recuperar=fixture-recuperacao' }).end();
        return;
      }
      if (req.url.startsWith('/c/') || req.url.startsWith('/api/convites/') ||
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
      const accept = createHash('sha1')
        .update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
        .digest('base64');
      socket.write(`HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
      socket.end(frame);
    });
    t.after(() => { porteiro.close(); sfu.close(); });
    const apiPort = await listen(porteiro);
    const sfuPort = await listen(sfu);
    const reservation = createServer();
    const port = await listen(reservation);
    await new Promise((resolve) => reservation.close(resolve));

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
    let startupError;
    let logs = '';
    let accessLogs = '';
    proxy.on('error', (error) => { startupError = error; });
    proxy.stderr.on('data', (chunk) => { logs = (logs + chunk).slice(-3000); });
    proxy.stdout.on('data', (chunk) => { accessLogs += chunk; });
    await new Promise((resolve) => proxy.once('spawn', resolve).once('error', resolve));
    if (startupError) throw startupError;
    const stopped = once(proxy, 'exit');
    t.after(async () => { proxy.kill(); await stopped; });
    const deadline = Date.now() + 5000;
    while (await get(port, '/api/health').catch(() => 0) !== 200) {
      if (proxy.exitCode !== null || Date.now() >= deadline) assert.fail(`Caddy startup failed: ${logs}`);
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
    assert.equal(await get(port, '/c/fixture-convite'), 404);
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
