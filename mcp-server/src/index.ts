import { beginSetup, phoneCode, protect } from './pairing.js';
import { DebugChannelClient } from './debugChannel.js';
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
 *   DROIDBRIDGE_TOKEN - optional explicit token override
 *
 * Token persistence:
 *   After a successful pair, host/port/token are saved to ~/.droidbridge-mcp.json
 *   so you don't need to re-set env vars every time. Env vars still override.
 */

const CONFIG_PATH = path.join(os.homedir(), '.droidbridge-mcp.json');

type SavedConfig = { setupKey?: string; host?: string; port?: number; token?: string; deviceName?: string; pairedAt?: string };

async function loadSavedConfig(): Promise<SavedConfig> {
  try { return JSON.parse(await fs.readFile(CONFIG_PATH, 'utf8')) as SavedConfig; } catch { return {}; }
}
async function saveConfig(cfg: SavedConfig): Promise<void> {
  const tmp = CONFIG_PATH + '.' + process.pid + '.tmp';
  await fs.writeFile(tmp, JSON.stringify(cfg, null, 2), { mode: 0o600 });
  await fs.rename(tmp, CONFIG_PATH);
}

const saved = await loadSavedConfig();
let PORT = Number(process.env.DROIDBRIDGE_PORT || saved.port || '8765');
let cachedHost: string | null = process.env.DROIDBRIDGE_HOST || saved.host || null;
let cachedToken: string | null = process.env.DROIDBRIDGE_TOKEN || saved.token || null;

let setupKey: Buffer | null = !process.env.DROIDBRIDGE_TOKEN && saved.setupKey ? Buffer.from(protect(saved.setupKey, true), 'base64') : null;
let pending = false;
let setupError: string | undefined;
let renewing: Promise<void> | undefined;
let lastAttempt = -1;
const debugClient = new DebugChannelClient('opencode-mcp');

async function resolveHost() {
  if (cachedHost) {
    const s = await probeStatus(cachedHost, PORT);
    if (s) return { host: cachedHost, port: PORT, status: s };
  }
  const found = await discoverDevice(PORT);
  if (!found) {
    throw new Error(
      'No DroidBridge companion found. Connect the laptop to the phone hotspot and ensure the companion server is running. ' +
      'You can also set DROIDBRIDGE_HOST.'
    );
  }
  return found;
}

type Target = Awaited<ReturnType<typeof resolveHost>>;

async function pairAt(host: string, port: number, code: string, key: Buffer | null) {
  const res = await fetch('http://' + host + ':' + port + '/pair/confirm', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code, clientName: 'opencode-mcp' }),
    signal: AbortSignal.timeout(10000), redirect: 'error'
  });
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok || !data.token) throw new Error(data.error || 'Pairing failed.');
  const cfg = { host, port, token: data.token, deviceName: data.deviceName,
    pairedAt: new Date().toISOString(), setupKey: key ? protect(key.toString('base64')) : undefined };
  await saveConfig(cfg);
  cachedHost = host;
  PORT = port;
  cachedToken = data.token;
  setupKey = key;
  debugClient.dropSession();
  setupError = undefined;
  return data.deviceName;
}

async function renew(target: Target) {
  if (renewing) return renewing;
  if (!setupKey) throw new Error('Session missing or expired. Use start_auto_pair or pair.');
  const step = Math.floor(Date.now()/30000);
  const code = phoneCode(setupKey, target.status.phoneProof, step);
  if (step === lastAttempt) throw new Error('Waiting for the next 30-second code. Retry shortly.');
  lastAttempt = step;
  renewing = pairAt(target.host, target.port, code, setupKey).then(() => {}).finally(() => { renewing = undefined; });
  return renewing;
}

async function request(p: string, init: RequestInit, auth: boolean, timeout: number, target?: Target) {
  const t = target ?? await resolveHost();
  const url = 'http://' + t.host + ':' + t.port + p;
  if (auth && pending) throw new Error('Finish pairing on the phone before using device tools.');
  if (auth && setupKey) phoneCode(setupKey, t.status.phoneProof);
  if (auth && !setupKey && cachedHost && cachedHost !== t.host) throw new Error('Phone address changed. Pair again.');
  if (auth && !cachedToken) await renew(t);
  const send = () => fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(timeout),
    headers: { ...init.headers, ...(auth ? { Authorization: 'Bearer ' + cachedToken } : {}) } });
  const sentToken = cachedToken;
  let res = await send();
  if (auth && res.status === 401 && setupKey) {
    await res.body?.cancel();
    if (sentToken === cachedToken) await renew(t);
    res = await send();
  }
  return res;
}

async function jsonResponse(res: Response) {
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'HTTP ' + res.status);
  return data;
}

async function apiGet(p: string, auth = false) {
  return jsonResponse(await request(p, {}, auth, 10000));
}

async function apiPost(p: string, body: any, auth = false) {
  return jsonResponse(await request(p, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  }, auth, 30000));
}

async function apiGetBytes(p: string, auth = false): Promise<{ bytes: Buffer; contentType: string }> {
  const res = await request(p, {}, auth, 15000);
  const arr = Buffer.from(await res.arrayBuffer());
  if (!res.ok) {
    let msg = `HTTP ${res.status} for ${p}`;
    try { const j = JSON.parse(arr.toString('utf8')); msg = (j as any).error || msg; } catch {}
    throw new Error(msg);
  }
  return { bytes: arr, contentType: res.headers.get('content-type') || 'application/octet-stream' };
}

const server = new McpServer({ name: 'droidbridge-mcp', version: '0.3.0-alpha.4' });

function ok(data: any) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }] };
}
function err(e: any) {
  return { content: [{ type: 'text' as const, text: `Error: ${e?.message || String(e)}` }], isError: true };
}

server.tool('pair', 'Manual pairing with the current 6-digit phone code. Replaces saved automatic pairing with a single session. Use start_auto_pair for automatic reconnection.', {
  code: z.string().regex(/^[0-9]{6}$/).describe('6-digit pairing code shown on the DroidBridge phone app'),
  host: z.string().optional().describe('Phone/gateway IP (auto-discovered if omitted)'),
  port: z.number().optional().describe('Port (default 8765)')
}, async ({ code, host, port }) => {
  try {
    if (pending || renewing) throw new Error('Pairing already in progress.');
    const resolvedHost = host || (await resolveHost()).host;
    const p = port || PORT;
    const deviceName = await pairAt(resolvedHost, p, code.trim(), null);
    return ok({ ok: true, host: resolvedHost, port: p, deviceName });
  } catch (e: any) { return err(e); }
});

server.tool('start_auto_pair', 'After the user opens Set up automatic pairing on the phone, display the returned six digits to them. They must approve matching digits on the phone. Keep MCP running and check connection_status.', {}, async () => {
  if (pending || renewing) return err(new Error('Pairing already in progress.'));
  if (process.env.DROIDBRIDGE_TOKEN) return err(new Error('Remove DROIDBRIDGE_TOKEN before enabling automatic pairing.'));
  pending = true;
  setupError = undefined;
  try {
    const { host, port } = await resolveHost();
    const challenge = await beginSetup('http://' + host + ':' + port);
    challenge.waitForApproval().then(async key => {
      const status = await probeStatus(host, port);
      phoneCode(key, status?.phoneProof);
      await saveConfig({host, port, setupKey: protect(key.toString('base64'))});
      cachedHost = host;
      PORT = port;
      cachedToken = null;
      setupKey = key;
      debugClient.dropSession();
      lastAttempt = -1;
      await renew({host, port, status});
    }).catch(e => { setupError = e.message; }).finally(() => { pending = false; });
    return ok({ matchCode: challenge.digits, message: 'Approve only matching digits on the phone. Then call connection_status.' });
  } catch (e) { pending = false; return err(e); }
});

server.tool('connection_status', 'Verify the phone session and show automatic pairing status.', {}, async () => {
  const target = await resolveHost().catch(() => null);
  let paired = false;
  let error = setupError;
  if (target && !pending && (cachedToken || setupKey)) {
    try {
      const res = await request('/device/info', {}, true, 10000, target);
      const info = await jsonResponse(res);
      paired = typeof info.model === 'string';
    } catch (e: any) { error = e.message; }
  }
  return ok({ host: target?.host ?? cachedHost, port: PORT, paired, automatic: !!setupKey, pending,
    tokenSaved: !!(await loadSavedConfig()).token, device: target?.status ?? null, error });
});

server.tool('list_devices', 'Discover DroidBridge companion devices reachable over the phone hotspot network.', {}, async () => {
  try {
    const found = await discoverDevice(PORT);
    if (!found) return ok({ devices: [], note: 'No device found. Ensure laptop is connected to phone hotspot and companion server is running.' });
    return ok({ devices: [{ host: found.host, port: found.port, ...found.status }] });
  } catch (e: any) { return err(e); }
});

server.tool('get_device_info', 'Get detailed info about the connected Android device (requires pairing).', {}, async () => {
  try { return ok(await apiGet('/device/info', true)); } catch (e: any) { return err(e); }
});

server.tool('upload_apk', 'Upload an APK file to the connected Android device. Requires pairing token.', { apkPath: z.string().describe('Absolute path to APK on this machine') }, async ({ apkPath }) => {
  try {
    const abs = path.resolve(apkPath);
    const data = await fs.readFile(abs);
    const name = path.basename(abs);
    const { createHash } = await import('node:crypto');
    const sha256 = createHash('sha256').update(data).digest('hex');
    const res = await request(`/apk/upload?name=${encodeURIComponent(name)}&sha256=${sha256}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/vnd.android.package-archive', 'X-Filename': name, 'X-Sha256': sha256 },
      body: data
    }, true, 10 * 60 * 1000);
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

async function debugTarget() {
  if (pending) throw new Error('Finish pairing on the phone before using device tools.');
  const key = setupKey;
  if (!key || key.length !== 20) {
    throw new Error('Automatic pairing setup is required for the debug channel. A manual code is not enough. Run start_auto_pair first.');
  }
  const target = await resolveHost();
  // Ensure the bearer token is valid first, renewing it through the existing flow if needed.
  await jsonResponse(await request('/device/info', {}, true, 10000, target));
  const token = cachedToken;
  if (!token) throw new Error('Session missing or expired. Use start_auto_pair or pair.');
  return { host: target.host, port: target.port, token, setupKey: key };
}

server.tool('get_debug_status', 'Check the encrypted debug channel status on the phone. Requires automatic pairing setup. Returns companion and debug protocol versions, session expiry, stored, dropped and crash event counts, freeze and network failure counts when the phone reports them (null on older phones), approved and pending app counts, and the newest receive sequence.', {}, async () => {
  try {
    return ok(await debugClient.getStatus(await debugTarget()));
  } catch (e: any) { return err(e); }
});

server.tool('get_latest_crash', 'Read the newest crash event stored on the phone over the encrypted debug channel, with its full stack trace in the payload. Requires automatic pairing setup. Returns a null event when no crash is stored. Pass packageName to limit the search to one app.', {
  packageName: z.string().min(1).optional().describe('Only return a crash from this app package')
}, async ({ packageName }) => {
  try {
    return ok(await debugClient.getLatestCrash(await debugTarget(), packageName));
  } catch (e: any) { return err(e); }
});

server.tool('list_debug_events', 'List debug events stored on the phone over the encrypted debug channel, oldest first, paged by receive sequence. Requires automatic pairing setup. Pass nextCursor from the previous reply as afterSequence to read the next page while hasMore is true.', {
  afterSequence: z.number().int().min(0).optional().describe('Return events received after this sequence number'),
  limit: z.number().int().min(1).optional().describe('Most events to return in one page, the phone may return fewer to fit one reply'),
  packageName: z.string().min(1).optional().describe('Only return events from this app package'),
  type: z.string().min(1).optional().describe('Only return events of this type, for example CRASH, LOG, PERF_SAMPLE, FREEZE, FRAME, LIFECYCLE or NETWORK')
}, async (args) => {
  try {
    return ok(await debugClient.listEvents(await debugTarget(), args));
  } catch (e: any) { return err(e); }
});

server.tool('get_debug_event', 'Read one debug event stored on the phone by its event ID over the encrypted debug channel. Requires automatic pairing setup.', {
  eventId: z.string().min(1).describe('Event ID from list_debug_events, get_latest_crash, get_latest_freeze or list_network_failures')
}, async ({ eventId }) => {
  try {
    return ok(await debugClient.getEvent(await debugTarget(), eventId));
  } catch (e: any) { return err(e); }
});

server.tool('get_latest_freeze', 'Read the newest main thread freeze event stored on the phone over the encrypted debug channel, with its block duration and main thread stack trace in the payload. Requires automatic pairing setup and a stage 6 phone. Returns a null event when no freeze is stored. Pass packageName to limit the search to one app.', {
  packageName: z.string().min(1).optional().describe('Only return a freeze from this app package')
}, async ({ packageName }) => {
  try {
    return ok(await debugClient.getLatestFreeze(await debugTarget(), packageName));
  } catch (e: any) { return err(e); }
});

server.tool('get_perf_summary', 'Read the performance summary for an app from the phone over the encrypted debug channel: the newest performance sample plus heap and CPU minimum, maximum and average over recent samples, computed on the phone. Requires automatic pairing setup and a stage 6 phone. Pass packageName to pick one app and count to set how many recent samples are aggregated.', {
  packageName: z.string().min(1).optional().describe('Only summarise samples from this app package'),
  count: z.number().int().min(1).max(1000).optional().describe('How many recent samples the phone aggregates')
}, async (args) => {
  try {
    return ok(await debugClient.getPerfSummary(await debugTarget(), args));
  } catch (e: any) { return err(e); }
});

server.tool('list_network_failures', 'List recent failed or slow network events stored on the phone over the encrypted debug channel, newest first. Failed means a failure type is present, the status code is 0, or the status code is 400 and above. Slow means durationMs is at or above 3000, even when the call succeeded. Requires automatic pairing setup. Only calls the app recorded through the SDK network capture appear here, with host and path only, never headers or bodies.', {
  packageName: z.string().min(1).optional().describe('Only return network events from this app package'),
  limit: z.number().int().min(1).max(200).optional().describe('Most failed or slow events to return, default 20')
}, async (args) => {
  try {
    return ok(await debugClient.listNetworkFailures(await debugTarget(), args));
  } catch (e: any) { return err(e); }
});

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error('DroidBridge MCP server running on stdio');
}

main().catch((err) => { console.error('Fatal:', err); process.exit(1); });
