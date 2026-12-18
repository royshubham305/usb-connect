/**
 * DroidBridge desktop (no-Electron) server.
 * - Serves the built React UI
 * - Exposes /api/* endpoints that discover/pair with the phone companion over the hotspot
 *
 * Run: node server/index.js   (after `npm run build`)
 * Or:  npm run dev:web        (serves API + Vite dev proxy)
 */

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { exec } = require('node:child_process');
const { promisify } = require('node:util');

const execAsync = promisify(exec);
const DEFAULT_PORT = 8765;
const PROBE_TIMEOUT_MS = 1500;
const VERSION = require('../package.json').version;
const HOME_PORT = Number(process.env.PORT || 8787);
let UI_PORT = HOME_PORT;
const appMode = !!process.versions.bun && process.env.NO_OPEN !== '1';
const windows = new Map();
let lastUse = Date.now();
let inFlight = 0;

async function fetchWithTimeout(url, init = {}, timeoutMs = PROBE_TIMEOUT_MS) {
  const controller = new AbortController();
  const t = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(t);
  }
}

async function probeStatus(host, port = DEFAULT_PORT) {
  const url = `http://${host}:${port}/status`;
  try {
    const res = await fetchWithTimeout(url, { method: 'GET' }, PROBE_TIMEOUT_MS);
    if (!res.ok) return null;
    const data = await res.json();
    if (data && data.ok === true && typeof data.device === 'string') return data;
    return null;
  } catch {
    return null;
  }
}

async function getDefaultGateways() {
  if (process.platform === 'win32') {
    try {
      const { stdout } = await execAsync(
        "powershell -NoProfile -Command \"Get-NetRoute -DestinationPrefix '0.0.0.0/0' | Sort-Object RouteMetric | Select-Object -ExpandProperty NextHop\"",
        { timeout: 5000, windowsHide: true }
      );
      return stdout
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter((s) => /^\d{1,3}(\.\d{1,3}){3}$/.test(s) && s !== '0.0.0.0');
    } catch {
      // fall back to ipconfig
    }
    try {
      const { stdout } = await execAsync('ipconfig', { timeout: 5000, windowsHide: true });
      const gateways = [];
      for (const line of stdout.split(/\r?\n/)) {
        const m = line.match(/Default Gateway[ .:]*([0-9.]+)/i);
        if (m && m[1] && m[1] !== '0.0.0.0') gateways.push(m[1].trim());
      }
      return gateways;
    } catch {
      return [];
    }
  }
  try {
    const cmd = process.platform === 'darwin'
      ? "route -n get default | grep gateway | awk '{print $2}'"
      : "ip route | awk '/default/ {print $3; exit}'";
    const { stdout } = await execAsync(cmd, { timeout: 5000 });
    return stdout.split(/\r?\n/).map((s) => s.trim()).filter((s) => /^\d{1,3}(\.\d{1,3}){3}$/.test(s));
  } catch {
    return [];
  }
}

function unique(items) {
  return [...new Set(items)];
}

async function discoverDevice(port = DEFAULT_PORT) {
  const gateways = unique(await getDefaultGateways());
  const common = ['192.168.43.1', '192.168.49.1', '172.20.10.1', '10.0.0.1', '192.168.137.1'];
  const candidates = unique([...gateways, ...common]);
  const tried = [];

  const gatewayChecks = gateways.map(async (host) => {
    tried.push(host);
    const status = await probeStatus(host, port);
    return { host, status };
  });
  const gatewayResults = await Promise.all(gatewayChecks);
  for (const r of gatewayResults) {
    if (r.status) return { found: true, host: r.host, port, status: r.status, tried, gateways };
  }

  for (const host of common) {
    if (gateways.includes(host)) continue;
    tried.push(host);
    const status = await probeStatus(host, port);
    if (status) return { found: true, host, port, status, tried, gateways };
  }

  return { found: false, port, tried, gateways };
}

async function getDeviceInfo(host, port, token) {
  const url = `http://${host}:${port}/device/info`;
  const res = await fetchWithTimeout(url, {
    method: 'GET',
    headers: { 'Authorization': `Bearer ${token}` }
  }, 3000);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data?.error || data?.message || `HTTP ${res.status}`;
    throw new Error(String(msg));
  }
  return data;
}

async function pairDevice(host, port, code, clientName) {
  const url = `http://${host}:${port}/pair/confirm`;
  const res = await fetchWithTimeout(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code, clientName })
  }, 4000);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data?.error || data?.message || `HTTP ${res.status}`;
    throw new Error(String(msg));
  }
  return data;
}

async function uploadApk(host, port, token, fileName, source) {
  // source: { filePath, sha256, size }
  const { filePath, sha256, size } = source;
  const urlPath = `/apk/upload?name=${encodeURIComponent(fileName)}&sha256=${sha256}&job=${encodeURIComponent(source.job || "")}`;
  console.log(`[apk/upload] forwarding ${size} bytes to phone ${host}:${port} sha256=${sha256}`);

  return await new Promise((resolve, reject) => {
    const req = http.request({
      hostname: host,
      port,
      path: urlPath,
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/vnd.android.package-archive',
        'Content-Length': size,
        'X-Sha256': sha256
      },
      timeout: 10 * 60 * 1000
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        let data = {};
        try { data = JSON.parse(raw || '{}'); } catch { data = { raw }; }
        if (res.statusCode >= 200 && res.statusCode < 300) resolve(data);
        else reject(new Error(data?.error || data?.message || `HTTP ${res.statusCode}`));
      });
    });
    req.on('timeout', () => { req.destroy(new Error('Upload to phone timed out')); });
    req.on('error', reject);

    const stream = fs.createReadStream(filePath);
    stream.on('error', (e) => { req.destroy(e); });
    stream.pipe(req);
  });
}

async function installApk(host, port, token, apkId) {
  const url = `http://${host}:${port}/apk/install`;
  const res = await fetchWithTimeout(url, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${token}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ apkId })
  }, 30000);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data?.error || data?.message || `HTTP ${res.status}`;
    throw new Error(String(msg));
  }
  return data;
}

async function apkStatus(host, port, token, apkId) {
  const url = `http://${host}:${port}/apk/status?apkId=${encodeURIComponent(apkId)}`;
  const res = await fetchWithTimeout(url, {
    method: 'GET',
    headers: { 'Authorization': `Bearer ${token}` }
  }, 5000);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data?.error || data?.message || `HTTP ${res.status}`;
    throw new Error(String(msg));
  }
  return data;
}

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Filename, X-Sha256'
  });
  res.end(payload);
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString('utf8');
  if (!raw) return {};
  try { return JSON.parse(raw); } catch { return {}; }
}

// Debug proxy bodies are small JSON frames. readBody has no size limit, so
// debug routes use this capped reader instead. Token and payload are never logged.
const DEBUG_PROXY_PATHS = {
  '/api/debug/handshake/start': '/debug/handshake/start',
  '/api/debug/handshake/finish': '/debug/handshake/finish',
  '/api/debug/request': '/debug/request'
};

async function readBodyLimited(req, limitBytes) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > limitBytes) throw new Error('Request body too large');
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  if (!raw) return {};
  try { return JSON.parse(raw); } catch { return {}; }
}

async function debugProxy(req, res, phonePath) {
  let body;
  try {
    body = await readBodyLimited(req, 512 * 1024);
  } catch {
    return sendJson(res, 413, { ok: false, error: 'Debug request too large' });
  }
  const host = typeof body.host === 'string' ? body.host : '';
  const port = Number(body.port || DEFAULT_PORT);
  const token = typeof body.token === 'string' ? body.token : '';
  const payload = body.payload;
  if (!/^[A-Za-z0-9][A-Za-z0-9.-]*$/.test(host) || host.length > 253 || host.includes('..')) {
    return sendJson(res, 400, { ok: false, error: 'Invalid host' });
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return sendJson(res, 400, { ok: false, error: 'Invalid port' });
  }
  if (!token || token.length > 4096) {
    return sendJson(res, 400, { ok: false, error: 'host and token are required' });
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return sendJson(res, 400, { ok: false, error: 'Invalid debug payload' });
  }
  const payloadJson = JSON.stringify(payload);
  if (payloadJson.length > 400 * 1024) {
    return sendJson(res, 413, { ok: false, error: 'Debug request too large' });
  }
  const result = await fetchWithTimeout('http://' + host + ':' + port + phonePath, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token },
    body: payloadJson,
    redirect: 'error'
  }, 10000);
  const data = await result.json().catch(() => null);
  if (!data || typeof data !== 'object') {
    return sendJson(res, 502, { ok: false, error: 'Invalid response from the phone. Update the phone app and try again.' });
  }
  return sendJson(res, result.status, data);
}

async function readBodyToFile(req, destPath, limitBytes = 2 * 1024 * 1024 * 1024) {
  // Stream to disk and compute sha256 on the fly to avoid holding 300MB+ in RAM.
  return await new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const out = fs.createWriteStream(destPath);
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > limitBytes) {
        req.destroy();
        out.destroy();
        reject(new Error(`Upload too large (>${Math.round(limitBytes / (1024 * 1024))}MB)`));
        return;
      }
      hash.update(chunk);
      if (!out.write(chunk)) req.pause();
    });
    out.on('drain', () => req.resume());
    req.on('end', () => {
      out.end(() => resolve({ size: total, sha256: hash.digest('hex') }));
    });
    req.on('error', (e) => { out.destroy(); reject(e); });
    out.on('error', (e) => { req.destroy(); reject(e); });
  });
}

function contentType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  switch (ext) {
    case '.html': return 'text/html; charset=utf-8';
    case '.js': return 'text/javascript; charset=utf-8';
    case '.css': return 'text/css; charset=utf-8';
    case '.json': return 'application/json; charset=utf-8';
    case '.svg': return 'image/svg+xml';
    case '.png': return 'image/png';
    case '.ico': return 'image/x-icon';
    default: return 'application/octet-stream';
  }
}

// Only the Bun executable should use the snapshot from build:exe.
const EMBEDDED_ASSETS = process.versions.bun ? require('./embedded-assets.cjs') : null;

function serveStatic(req, res) {
  const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);

  // 1) Embedded assets (single-exe build)
  if (EMBEDDED_ASSETS) {
    const key = urlPath === '/' ? '/index.html' : urlPath;
    const asset = EMBEDDED_ASSETS[key] || EMBEDDED_ASSETS['/index.html'];
    if (asset) {
      const body = Buffer.from(asset.data, 'base64');
      res.writeHead(200, { 'Content-Type': asset.type, 'Cache-Control': 'no-cache' });
      res.end(body);
      return;
    }
  }

  // 2) Dist folder next to exe (packaged) or relative to source
  const candidates = [
    path.join(__dirname, '..', 'dist'),
    path.join(path.dirname(process.execPath), 'dist'),
    path.join(process.cwd(), 'dist'),
  ];
  let distDir = null;
  for (const c of candidates) { if (fs.existsSync(path.join(c, 'index.html'))) { distDir = c; break; } }
  if (!distDir) distDir = candidates[0];

  let filePath = path.join(distDir, urlPath === '/' ? 'index.html' : urlPath);
  if (!filePath.startsWith(distDir)) {
    res.writeHead(403); res.end('Forbidden'); return;
  }
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    filePath = path.join(distDir, 'index.html');
  }
  if (!fs.existsSync(filePath)) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('UI not built. Run: npm run build  (then npm run start) and open http://localhost:8787\nFor dev mode: npm run dev  (then open http://localhost:5173)');
    return;
  }
  const data = fs.readFileSync(filePath);
  res.writeHead(200, { 'Content-Type': contentType(filePath), 'Cache-Control': 'no-cache' });
  res.end(data);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://localhost:${UI_PORT}`);
  try {
    if (req.method === 'POST' && url.pathname === '/api/window') {
      const id = url.searchParams.get('id');
      if (!id || !/^[a-f0-9-]{36}$/.test(id) || req.headers.origin !== 'http://127.0.0.1:' + UI_PORT) {
        res.writeHead(403); res.end(); return;
      }
      lastUse = Date.now();
      if (url.searchParams.has('close')) windows.delete(id);
      else windows.set(id, lastUse);
      res.writeHead(204); res.end(); return;
    }
    if (appMode && url.pathname !== '/api/health') {
      lastUse = Date.now();
      inFlight++;
      let complete = false;
      const done = () => {
        if (complete) return;
        complete = true;
        inFlight--;
        lastUse = Date.now();
      };
      res.once('finish', done);
      res.once('close', done);
    }
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Filename, X-Sha256',
        'Access-Control-Max-Age': '86400'
      });
      return res.end();
    }
    if (req.method === 'POST' && url.pathname.startsWith('/api/files/')) {
      const data = await require('./files.js').transfer(req, url, UI_PORT);
      return sendJson(res, 200, data);
    }
    if (req.method === 'GET' && url.pathname === '/api/health') {
      return sendJson(res, 200, { ok: true, name: 'droidbridge-desktop', version: VERSION, uiPort: UI_PORT });
    }
    if (req.method === 'GET' && url.pathname === '/api/discover') {
      const port = Number(url.searchParams.get('port') || DEFAULT_PORT);
      const result = await discoverDevice(port);
      return sendJson(res, 200, result);
    }
    if (req.method === 'GET' && url.pathname === '/api/probe') {
      const host = String(url.searchParams.get('host') || '');
      const port = Number(url.searchParams.get('port') || DEFAULT_PORT);
      if (!host) return sendJson(res, 400, { error: 'host is required' });
      const status = await probeStatus(host, port);
      return sendJson(res, 200, { ok: !!status, status });
    }
    if (req.method === 'POST' && DEBUG_PROXY_PATHS[url.pathname]) {
      return await debugProxy(req, res, DEBUG_PROXY_PATHS[url.pathname]);
    }
    if (req.method === 'POST' && ['/api/pair/setup/start', '/api/pair/setup/result'].includes(url.pathname)) {
      const { host, port = DEFAULT_PORT, value } = await readBody(req);
      if (!host || typeof value !== 'string' || !value || value.length > 800) {
        return sendJson(res, 400, { error: 'Invalid setup request' });
      }
      const result = await fetchWithTimeout('http://' + host + ':' + Number(port) + url.pathname.slice(4), {
        method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: value, redirect: 'error'
      }, 5000);
      const data = await result.json().catch(() => ({ error: 'Update the Android app to use automatic pairing.' }));
      return sendJson(res, result.status, data);
    }
    if (req.method === 'POST' && url.pathname === '/api/pair') {
      const body = await readBody(req);
      const host = String(body.host || '');
      const port = Number(body.port || DEFAULT_PORT);
      const code = String(body.code || '');
      const clientName = String(body.clientName || 'windows-desktop');
      if (!host || !code) return sendJson(res, 400, { ok: false, error: 'host and code are required' });
      const result = await pairDevice(host, port, code, clientName);
      return sendJson(res, 200, result);
    }
    if (req.method === 'GET' && url.pathname === '/api/device-info') {
      const host = String(url.searchParams.get('host') || '');
      const port = Number(url.searchParams.get('port') || DEFAULT_PORT);
      const token = String(url.searchParams.get('token') || (req.headers['authorization'] || '').replace(/^Bearer\s+/i, ''));
      if (!host || !token) return sendJson(res, 400, { error: 'host and token are required' });
      const info = await getDeviceInfo(host, port, token);
      return sendJson(res, 200, info);
    }

    if (req.method === 'POST' && url.pathname === '/api/apk/upload') {
      const host = String(url.searchParams.get('host') || '');
      const port = Number(url.searchParams.get('port') || DEFAULT_PORT);
      const token = String(url.searchParams.get('token') || (req.headers['authorization'] || '').replace(/^Bearer\s+/i, ''));
      const name = String(url.searchParams.get('name') || req.headers['x-filename'] || 'upload.apk');
      if (!host || !token) return sendJson(res, 400, { ok: false, error: 'host and token are required' });
      console.log(`[apk/upload] start name=${name} host=${host}:${port}`);

      const tmpDir = path.join(os.tmpdir(), 'droidbridge-uploads');
      fs.mkdirSync(tmpDir, { recursive: true });
      const tmpFile = path.join(tmpDir, `${Date.now()}-${Math.random().toString(16).slice(2)}.apk`);
      try {
        const { size, sha256 } = await readBodyToFile(req, tmpFile);
        console.log(`[apk/upload] received ${size} bytes (sha256=${sha256}), forwarding to phone...`);
        if (!size) return sendJson(res, 400, { ok: false, error: 'Empty upload body' });
        const result = await uploadApk(host, port, token, name, { filePath: tmpFile, sha256, size, job: url.searchParams.get('job') });
        console.log(`[apk/upload] success apkId=${result?.apkId || '?'}`);
        return sendJson(res, 200, result);
      } finally {
        try { fs.unlinkSync(tmpFile); } catch {}
      }
    }

    if (req.method === 'POST' && url.pathname === '/api/apk/install') {
      const body = await readBody(req);
      const host = String(body.host || '');
      const port = Number(body.port || DEFAULT_PORT);
      const token = String(body.token || (req.headers['authorization'] || '').replace(/^Bearer\s+/i, ''));
      const apkId = String(body.apkId || '');
      if (!host || !token || !apkId) return sendJson(res, 400, { ok: false, error: 'host, token, apkId are required' });
      const result = await installApk(host, port, token, apkId);
      return sendJson(res, 200, result);
    }

    if (req.method === 'GET' && url.pathname === '/api/apk/status') {
      const host = String(url.searchParams.get('host') || '');
      const port = Number(url.searchParams.get('port') || DEFAULT_PORT);
      const token = String(url.searchParams.get('token') || (req.headers['authorization'] || '').replace(/^Bearer\s+/i, ''));
      const apkId = String(url.searchParams.get('apkId') || '');
      if (!host || !token || !apkId) return sendJson(res, 400, { ok: false, error: 'host, token, apkId are required' });
      const result = await apkStatus(host, port, token, apkId);
      return sendJson(res, 200, result);
    }

    if (req.method === 'GET' && url.pathname === '/api/screen') {
      const host = String(url.searchParams.get('host') || '');
      const port = Number(url.searchParams.get('port') || DEFAULT_PORT);
      const token = String(url.searchParams.get('token') || (req.headers['authorization'] || '').replace(/^Bearer\s+/i, ''));
      if (!host || !token) return sendJson(res, 400, { ok: false, error: 'host and token are required' });
      try {
        const r = await fetchWithTimeout(`http://${host}:${port}/screen`, {
          headers: { 'Authorization': `Bearer ${token}` }
        }, 5000);
        const buf = Buffer.from(await r.arrayBuffer());
        if (!r.ok) {
          let msg = `HTTP ${r.status}`;
          try { const j = JSON.parse(buf.toString('utf8')); msg = j.error || j.message || msg; } catch {}
          res.writeHead(r.status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' });
          return res.end(JSON.stringify({ ok: false, error: msg }));
        }
        res.writeHead(200, {
          'Content-Type': r.headers.get('content-type') || 'image/jpeg',
          'Cache-Control': 'no-store',
          'Access-Control-Allow-Origin': '*',
          'X-Frame-Width': r.headers.get('x-frame-width') || '',
          'X-Frame-Height': r.headers.get('x-frame-height') || ''
        });
        return res.end(buf);
      } catch (e) {
        return sendJson(res, 502, { ok: false, error: e?.message || String(e) });
      }
    }

    if (req.method === 'GET' && url.pathname === '/api/screen/status') {
      const host = String(url.searchParams.get('host') || '');
      const port = Number(url.searchParams.get('port') || DEFAULT_PORT);
      const token = String(url.searchParams.get('token') || (req.headers['authorization'] || '').replace(/^Bearer\s+/i, ''));
      if (!host || !token) return sendJson(res, 400, { ok: false, error: 'host and token are required' });
      const r = await fetchWithTimeout(`http://${host}:${port}/screen/status`, { headers: { 'Authorization': `Bearer ${token}` } }, 4000);
      const data = await r.json().catch(() => ({}));
      return sendJson(res, r.status, data);
    }

    if (req.method === 'POST' && url.pathname === '/api/screen/restart') {
      const body = await readBody(req);
      const host = String(body.host || ''); const port = Number(body.port || DEFAULT_PORT);
      const token = String(body.token || (req.headers['authorization'] || '').replace(/^Bearer\s+/i, ''));
      if (!host || !token) return sendJson(res, 400, { ok: false, error: 'host and token are required' });
      const r = await fetchWithTimeout(`http://${host}:${port}/screen/restart`, { method: 'POST', headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: body.mode }) }, 8000);
      const data = await r.json().catch(() => ({}));
      return sendJson(res, r.status, data);
    }
    if (req.method === 'GET' && url.pathname === '/api/screen/stream') {
      const host = String(url.searchParams.get('host') || '');
      const port = Number(url.searchParams.get('port') || DEFAULT_PORT);
      const token = String(url.searchParams.get('token') || (req.headers['authorization'] || '').replace(/^Bearer\s+/i, ''));
      if (!host || !token) return sendJson(res, 400, { ok: false, error: 'host and token are required' });

      const upstream = http.request({
        hostname: host,
        port,
        path: `/screen/stream?token=${encodeURIComponent(token)}`,
        method: 'GET',
        headers: { 'Authorization': `Bearer ${token}` }
      }, (up) => {
        res.writeHead(up.statusCode || 200, {
          'Content-Type': up.headers['content-type'] || 'multipart/x-mixed-replace; boundary=frame',
          'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
          'Pragma': 'no-cache',
          'Connection': 'close',
          'Access-Control-Allow-Origin': '*'
        });
        up.pipe(res);
        up.on('error', () => { try { res.end(); } catch {} });
      });
      upstream.on('error', (e) => {
        if (!res.headersSent) sendJson(res, 502, { ok: false, error: e?.message || String(e) });
        else { try { res.end(); } catch {} }
      });
      req.on('close', () => { try { upstream.destroy(); } catch {} });
      upstream.end();
      return;
    }

    // Phase 4: input (requires Accessibility service enabled on phone)
    if (req.method === 'GET' && url.pathname === '/api/input/status') {
      const host = String(url.searchParams.get('host') || '');
      const port = Number(url.searchParams.get('port') || DEFAULT_PORT);
      const token = String(url.searchParams.get('token') || (req.headers['authorization'] || '').replace(/^Bearer\s+/i, ''));
      if (!host || !token) return sendJson(res, 400, { ok: false, error: 'host and token are required' });
      const r = await fetchWithTimeout(`http://${host}:${port}/input/status`, { headers: { 'Authorization': `Bearer ${token}` } }, 4000);
      const data = await r.json().catch(() => ({}));
      return sendJson(res, r.status, data);
    }

    if (req.method === 'POST' && url.pathname === '/api/input/tap') {
      const body = await readBody(req);
      const host = String(body.host || ''); const port = Number(body.port || DEFAULT_PORT);
      const token = String(body.token || (req.headers['authorization'] || '').replace(/^Bearer\s+/i, ''));
      if (!host || !token) return sendJson(res, 400, { ok: false, error: 'host and token are required' });
      const r = await fetchWithTimeout(`http://${host}:${port}/input/tap`, { method: 'POST', headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ nx: body.nx, ny: body.ny, x: body.x, y: body.y }) }, 5000);
      const data = await r.json().catch(() => ({}));
      return sendJson(res, r.status, data);
    }

    if (req.method === 'POST' && url.pathname === '/api/input/swipe') {
      const body = await readBody(req);
      const host = String(body.host || ''); const port = Number(body.port || DEFAULT_PORT);
      const token = String(body.token || (req.headers['authorization'] || '').replace(/^Bearer\s+/i, ''));
      if (!host || !token) return sendJson(res, 400, { ok: false, error: 'host and token are required' });
      const r = await fetchWithTimeout(`http://${host}:${port}/input/swipe`, { method: 'POST', headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ nx1: body.nx1, ny1: body.ny1, nx2: body.nx2, ny2: body.ny2, durationMs: body.durationMs }) }, 6000);
      const data = await r.json().catch(() => ({}));
      return sendJson(res, r.status, data);
    }

    if (req.method === 'POST' && url.pathname === '/api/input/key') {
      const body = await readBody(req);
      const host = String(body.host || ''); const port = Number(body.port || DEFAULT_PORT);
      const token = String(body.token || (req.headers['authorization'] || '').replace(/^Bearer\s+/i, ''));
      if (!host || !token) return sendJson(res, 400, { ok: false, error: 'host and token are required' });
      const r = await fetchWithTimeout(`http://${host}:${port}/input/key`, { method: 'POST', headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ action: body.action }) }, 5000);
      const data = await r.json().catch(() => ({}));
      return sendJson(res, r.status, data);
    }

    if (req.method === 'POST' && url.pathname === '/api/input/text') {
      const body = await readBody(req);
      const host = String(body.host || ''); const port = Number(body.port || DEFAULT_PORT);
      const token = String(body.token || (req.headers['authorization'] || '').replace(/^Bearer\s+/i, ''));
      const text = String(body.text || '');
      if (!host || !token) return sendJson(res, 400, { ok: false, error: 'host and token are required' });
      const r = await fetchWithTimeout(`http://${host}:${port}/input/text`, { method: 'POST', headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) }, 5000);
      const data = await r.json().catch(() => ({}));
      return sendJson(res, r.status, data);
    }

    // Static UI (built) or helpful message.
    if (req.method === 'GET') return serveStatic(req, res);
    res.writeHead(404); res.end('Not found');
  } catch (e) {
    const msg = e && e.message ? e.message : String(e);
    return sendJson(res, 500, { ok: false, error: msg });
  }
});

function openAppWindow(url) {
  const { spawn } = require('node:child_process');
  const candidates = [
    { cmd: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', args: ['--app=' + url] },
    { cmd: 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe', args: ['--app=' + url] },
  ];
  for (const c of candidates) {
    if (fs.existsSync(c.cmd)) {
      try { const child = spawn(c.cmd, c.args, { detached: true, stdio: 'ignore' }); child.unref(); return true; } catch {}
    }
  }
  try { spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true }).unref(); return true; } catch {}
  return false;
}

// Large transfers may run longer than Node's default request limit.
server.requestTimeout = 0;

function listen(port) {
  return new Promise((resolve, reject) => {
    const failed = err => { server.off('listening', ready); reject(err); };
    const ready = () => { server.off('error', failed); resolve(); };
    server.once('error', failed);
    server.once('listening', ready);
    try { server.listen(port, '127.0.0.1'); }
    catch (err) { server.off('error', failed); failed(err); }
  });
}

async function launch() {
  for (let offset = 0; offset < 10; offset++) {
    UI_PORT = HOME_PORT + offset;
    const url = 'http://127.0.0.1:' + UI_PORT;
    // Check before binding. Some Windows runtimes throw before emitting 'error'.
    const existing = await fetchWithTimeout(url + '/api/health', {redirect:'error'}, 800)
      .then(r => r.json()).catch(() => null);
    if (existing?.name === 'droidbridge-desktop' && existing.version === VERSION) {
      if (process.env.NO_OPEN !== '1') openAppWindow(url);
      return;
    }
    if (existing) continue;
    try { await listen(UI_PORT); }
    catch (err) {
      if (err.code === 'EADDRINUSE' || err.code === 'EACCES' || /in use/i.test(err.message)) continue;
      throw err;
    }
    console.log('DroidBridge running at ' + url);
    if (process.env.NO_OPEN !== '1') openAppWindow(url);
    if (appMode) {
      lastUse = Date.now();
      const timer = setInterval(() => {
        const now = Date.now();
        for (const [id, last] of windows) if (now - last > 180000) windows.delete(id);
        if (!windows.size && !inFlight && now - lastUse > 30000) {
          clearInterval(timer);
          server.close(() => process.exit(0));
        }
      }, 5000);
      timer.unref();
    }
    return;
  }
  throw new Error('No local DroidBridge port available.');
}

launch().catch(error => { console.error(error.message); process.exitCode = 1; });
