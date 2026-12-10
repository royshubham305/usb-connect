import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { discoverDevice, probeStatus } from './discovery.js';

/**
 * DroidBridge MCP server.
 *
 * Env:
 *   DROIDBRIDGE_HOST  - phone/gateway IP (auto-discovered if omitted)
 *   DROIDBRIDGE_PORT  - default 8765
 *   DROIDBRIDGE_TOKEN - pairing token (required for authenticated endpoints)
 *
 * Token persistence:
 *   After a successful pair, host/port/token are saved to ~/.droidbridge-mcp.json
 *   so you don't need to re-set env vars every time. Env vars still override.
 */

const CONFIG_PATH = path.join(os.homedir(), '.droidbridge-mcp.json');

type SavedConfig = { host?: string; port?: number; token?: string; deviceName?: string; pairedAt?: string };

async function loadSavedConfig(): Promise<SavedConfig> {
  try { return JSON.parse(await fs.readFile(CONFIG_PATH, 'utf8')) as SavedConfig; } catch { return {}; }
}
async function saveConfig(cfg: SavedConfig): Promise<void> {
  await fs.writeFile(CONFIG_PATH, JSON.stringify(cfg, null, 2), 'utf8');
}

const saved = await loadSavedConfig();
let PORT = Number(process.env.DROIDBRIDGE_PORT || saved.port || '8765');
let cachedHost: string | null = process.env.DROIDBRIDGE_HOST || saved.host || null;
let cachedToken: string | null = process.env.DROIDBRIDGE_TOKEN || saved.token || null;

async function resolveHost(): Promise<{ host: string; port: number }> {
  if (cachedHost) {
    const s = await probeStatus(cachedHost, PORT);
    if (s) return { host: cachedHost, port: PORT };
  }
  const found = await discoverDevice(PORT);
  if (!found) {
    throw new Error(
      'No DroidBridge companion found. Connect the laptop to the phone hotspot and ensure the companion server is running. ' +
      'You can also set DROIDBRIDGE_HOST.'
    );
  }
  cachedHost = found.host;
  return { host: found.host, port: found.port };
}

function authHeaders(): Record<string, string> {
  if (!cachedToken) throw new Error('Not paired. Call the "pair" tool with the 6-digit code shown on the phone (or set DROIDBRIDGE_TOKEN).');
  return { Authorization: `Bearer ${cachedToken}` };
}

async function apiGet(p: string, auth = false): Promise<any> {
  const { host, port } = await resolveHost();
  const headers: Record<string, string> = auth ? authHeaders() : {};
  const res = await fetch(`http://${host}:${port}${p}`, { headers, signal: AbortSignal.timeout(10000) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as any).error || `HTTP ${res.status} for ${p}`);
  return data;
}

async function apiPost(p: string, body: any, auth = false): Promise<any> {
  const { host, port } = await resolveHost();
  const headers: Record<string, string> = { 'Content-Type': 'application/json', ...(auth ? authHeaders() : {}) };
  const res = await fetch(`http://${host}:${port}${p}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30000)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as any).error || `HTTP ${res.status} for ${p}`);
  return data;
}

async function apiGetBytes(p: string, auth = false): Promise<{ bytes: Buffer; contentType: string }> {
  const { host, port } = await resolveHost();
  const headers: Record<string, string> = auth ? authHeaders() : {};
  const res = await fetch(`http://${host}:${port}${p}`, { headers, signal: AbortSignal.timeout(15000) });
  const arr = Buffer.from(await res.arrayBuffer());
  if (!res.ok) {
    let msg = `HTTP ${res.status} for ${p}`;
    try { const j = JSON.parse(arr.toString('utf8')); msg = (j as any).error || msg; } catch {}
    throw new Error(msg);
  }
  return { bytes: arr, contentType: res.headers.get('content-type') || 'application/octet-stream' };
}

const server = new McpServer({ name: 'droidbridge-mcp', version: '0.2.0' });

function ok(data: any) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }] };
}
function err(e: any) {
  return { content: [{ type: 'text' as const, text: `Error: ${e?.message || String(e)}` }], isError: true };
}

server.tool('pair', 'Pair with the DroidBridge phone using the 6-digit code shown on the phone. Saves the token locally so you do not need to re-pair every time.', {
  code: z.string().describe('6-digit pairing code shown on the DroidBridge phone app'),
  host: z.string().optional().describe('Phone/gateway IP (auto-discovered if omitted)'),
  port: z.number().optional().describe('Port (default 8765)')
}, async ({ code, host, port }) => {
  try {
    if (host) cachedHost = host;
    const p = port || PORT;
    const { host: resolvedHost } = host ? { host } : await resolveHost();
    PORT = p;
    const res = await fetch(`http://${resolvedHost}:${p}/pair/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: code.trim(), clientName: 'opencode-mcp' }),
      signal: AbortSignal.timeout(10000)
    });
    const data: any = await res.json().catch(() => ({}));
    if (!res.ok || !data?.ok || !data?.token) {
      throw new Error(data?.error || `Pairing failed (HTTP ${res.status})`);
    }
    cachedHost = resolvedHost;
    cachedToken = data.token;
    const toSave: SavedConfig = { host: resolvedHost, port: p, token: data.token, deviceName: data.deviceName, pairedAt: new Date().toISOString() };
    await saveConfig(toSave);
    return ok({ ok: true, host: resolvedHost, port: p, deviceName: data.deviceName, message: 'Paired. Token saved to ~/.droidbridge-mcp.json for future sessions.' });
  } catch (e: any) { return err(e); }
});

server.tool('connection_status', 'Show current DroidBridge connection config (host/port/paired).', {}, async () => {
  try {
    const { host, port } = await resolveHost().catch(() => ({ host: cachedHost || '(unknown)', port: PORT }));
    let device: any = null;
    try { device = await apiGet('/status', false); } catch {}
    return ok({ host, port, paired: !!cachedToken, tokenSaved: !!(await loadSavedConfig()).token, device });
  } catch (e: any) { return err(e); }
});

server.tool('list_devices', 'Discover DroidBridge companion devices reachable over the phone hotspot network.', {}, async () => {
  try {
    const found = await discoverDevice(PORT);
    if (!found) return ok({ devices: [], note: 'No device found. Ensure laptop is connected to phone hotspot and companion server is running.' });
    return ok({ devices: [{ host: found.host, port: found.port, ...found.status }] });
  } catch (e: any) { return err(e); }
});

server.tool('get_device_info', 'Get detailed info about the connected Android device (requires DROIDBRIDGE_TOKEN).', {}, async () => {
  try { return ok(await apiGet('/device/info', true)); } catch (e: any) { return err(e); }
});

server.tool('upload_apk', 'Upload an APK file to the connected Android device. Requires pairing token.', { apkPath: z.string().describe('Absolute path to APK on this machine') }, async ({ apkPath }) => {
  try {
    const { host, port } = await resolveHost();
    if (!cachedToken) throw new Error('Not paired. Call the "pair" tool with the 6-digit code shown on the phone.');
    const abs = path.resolve(apkPath);
    const data = await fs.readFile(abs);
    const name = path.basename(abs);
    const { createHash } = await import('node:crypto');
    const sha256 = createHash('sha256').update(data).digest('hex');
    const res = await fetch(`http://${host}:${port}/apk/upload?name=${encodeURIComponent(name)}&sha256=${sha256}`, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${cachedToken}`, 'Content-Type': 'application/vnd.android.package-archive', 'X-Filename': name, 'X-Sha256': sha256 },
      body: data,
      signal: AbortSignal.timeout(10 * 60 * 1000)
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error((out as any).error || `HTTP ${res.status}`);
    return ok(out);
  } catch (e: any) { return err(e); }
});

server.tool('install_apk', 'Install a previously uploaded APK on the connected Android device. Requires pairing token.', { apkId: z.string().describe('apkId returned by upload_apk') }, async ({ apkId }) => {
  try { return ok(await apiPost('/apk/install', { apkId }, true)); } catch (e: any) { return err(e); }
});

server.tool('get_screen_status', 'Get screen capture status (running, width, height, canRestart). Requires pairing token.', {}, async () => {
  try { return ok(await apiGet('/screen/status', true)); } catch (e: any) { return err(e); }
});

server.tool('restart_screen_capture', 'Restart screen capture using the consent already granted on the phone. Use after phone rotation (e.g. landscape game). No phone tap needed if consent was granted once before.', {}, async () => {
  try { return ok(await apiPost('/screen/restart', {}, true)); } catch (e: any) { return err(e); }
});

server.tool('get_screenshot', 'Capture the latest screen frame as a JPEG (base64). Requires screen sharing active on phone and pairing token.', {}, async () => {
  try {
    const { bytes, contentType } = await apiGetBytes('/screen', true);
    return ok({ ok: true, contentType, bytes: bytes.length, base64: bytes.toString('base64') });
  } catch (e: any) { return err(e); }
});

server.tool('tap', 'Tap the device screen. Use normalized nx,ny (0..1). Requires Accessibility service enabled on phone.', {
  nx: z.number().min(0).max(1).optional().describe('Normalized X 0..1'),
  ny: z.number().min(0).max(1).optional().describe('Normalized Y 0..1'),
  x: z.number().optional().describe('Absolute X px'),
  y: z.number().optional().describe('Absolute Y px')
}, async (args) => { try { return ok(await apiPost('/input/tap', args, true)); } catch (e: any) { return err(e); } });

server.tool('swipe', 'Swipe on device screen using normalized coords (0..1). Requires Accessibility service enabled.', {
  nx1: z.number().min(0).max(1), ny1: z.number().min(0).max(1),
  nx2: z.number().min(0).max(1), ny2: z.number().min(0).max(1),
  durationMs: z.number().int().min(50).max(5000).optional()
}, async (args) => { try { return ok(await apiPost('/input/swipe', args, true)); } catch (e: any) { return err(e); } });

server.tool('input_key', 'Send global action (back, home, recents, notifications, quick_settings, lock). Requires Accessibility service.', {
  action: z.enum(['back','home','recents','overview','notifications','quick_settings','lock'])
}, async ({ action }) => { try { return ok(await apiPost('/input/key', { action }, true)); } catch (e: any) { return err(e); } });

server.tool('input_text', 'Type text into the currently focused field. Requires Accessibility service and a focused editable field.', {
  text: z.string()
}, async ({ text }) => { try { return ok(await apiPost('/input/text', { text }, true)); } catch (e: any) { return err(e); } });

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error('DroidBridge MCP server running on stdio');
}

main().catch((err) => { console.error('Fatal:', err); process.exit(1); });
