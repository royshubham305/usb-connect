import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import guard from '../server/guard.js';

const { isLocalRequest, targetError } = guard;
const host = '127.0.0.1:8787';

test('only the local page and local tools may use the API', () => {
  assert.equal(isLocalRequest({ host }, 8787), true);
  assert.equal(isLocalRequest({ host, origin: 'http://127.0.0.1:8787', 'sec-fetch-site': 'same-origin' }, 8787), true);
  assert.equal(isLocalRequest({ host, origin: 'http://localhost:5173' }, 8787), true);
  assert.equal(isLocalRequest({ host, origin: 'https://example.com' }, 8787), false);
  assert.equal(isLocalRequest({ host, origin: 'null' }, 8787), false);
  assert.equal(isLocalRequest({ host, 'sec-fetch-site': 'cross-site' }, 8787), false);
  assert.equal(isLocalRequest({ host, 'sec-fetch-site': 'same-site' }, 8787), false);
  assert.equal(isLocalRequest({ host: 'example.com:8787' }, 8787), false);
});

test('a host or port that could change the URL is refused', () => {
  assert.equal(targetError({ host: '192.168.43.1', port: '8765' }), null);
  assert.equal(targetError({}), null);
  for (const bad of ['127.0.0.1:9999/admin?x=', 'user@host', 'a..b', '-a', 'a#b', {}]) {
    assert.equal(targetError({ host: bad }), 'Invalid host');
  }
  for (const bad of ['0', '70000', '80/x', '1.5']) {
    assert.equal(targetError({ port: bad }), 'Invalid port');
  }
});

function call(port, path, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, method, headers }, res => {
      let text = '';
      res.on('data', chunk => { text += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

test('the running server applies the checks and still reaches the phone', async t => {
  const phone = http.createServer((req, res) => {
    if (req.url === '/screen') { res.writeHead(200, { 'Content-Type': 'image/jpeg' }); return res.end('frame'); }
    if (req.url === '/screen/restart') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"ok":true}'); }
    res.writeHead(404); res.end();
  });
  await new Promise(resolve => phone.listen(0, '127.0.0.1', resolve));
  t.after(() => phone.close());
  const phonePort = phone.address().port;

  const child = spawn(process.execPath, [fileURLToPath(new URL('../server/index.js', import.meta.url))], {
    env: { ...process.env, PORT: '18787', NO_OPEN: '1' }, stdio: ['ignore', 'pipe', 'inherit']
  });
  t.after(() => child.kill());
  const port = await new Promise((resolve, reject) => {
    child.once('exit', () => reject(new Error('server stopped')));
    child.stdout.on('data', data => {
      const found = /127\.0\.0\.1:(\d+)/.exec(String(data));
      if (found) resolve(Number(found[1]));
    });
  });

  const screen = '/api/screen?token=t&host=127.0.0.1&port=' + phonePort;
  const good = await call(port, screen);
  assert.equal(good.status, 200);
  assert.equal(good.text, 'frame');
  assert.equal(good.headers['access-control-allow-origin'], undefined);
  assert.equal((await call(port, screen, { headers: { Origin: 'https://example.com' } })).status, 403);
  assert.equal((await call(port, screen, { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
  assert.equal((await call(port, screen, { headers: { Host: 'example.com' } })).status, 403);
  const crafted = '/api/screen?token=t&host=' + encodeURIComponent('127.0.0.1:' + phonePort + '/screen?x=');
  assert.equal((await call(port, crafted)).status, 400);

  const restart = body => call(port, '/api/screen/restart', { method: 'POST', body: JSON.stringify(body) });
  assert.equal((await restart({ host: '127.0.0.1', port: phonePort, token: 't' })).status, 200);
  assert.equal((await restart({ host: '127.0.0.1/x?', port: phonePort, token: 't' })).status, 400);
});
