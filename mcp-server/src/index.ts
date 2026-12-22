import { beginSetup, phoneCode, protect } from './pairing.js';
import { DebugChannelClient } from './debugChannel.js';
import {
  PACKAGE_NAME_PATTERN,
  assertValidPackageName,
  getDebugSnapshot,
  listRecentDebugEvents,
  markerFromLaunchReply,
  waitForDebugEvent,
  type AgentLoopChannel,
} from './agentLoop.js';
import { runDebugTestPlan } from './testRunner.js';
import { waitForInstall } from './install.js';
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

async function uploadApk(apkPath: string) {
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
  return out as any;
}

async function installApk(apkId: string) {
  return apiPost('/apk/install', { apkId }, true);
}

/**
 * Launch through the paired companion route, launcher activity only.
 * The reply carries newestReceiveSequence, the marker for waiting. The
 * companion marker wins because it is read at launch. When the reply has
 * no marker and automatic pairing is set up, debug status is the fallback,
 * read just after launch, so it may already include the first events from
 * the new run. With manual pairing only there is no debug channel, so the
 * marker stays null and the note says how to get one.
 */
async function launchApp(packageName: string) {
  assertValidPackageName(packageName);
  const reply = await apiPost('/app/launch', { packageName }, true);
  if (reply?.ok === false) {
    throw new Error(reply.error || reply.message || 'Launch failed for ' + packageName + '.');
  }
  let marker = markerFromLaunchReply(reply);
  let markerNote: string | undefined;
  if (marker === null) {
    if (setupKey) {
      try {
        const status = await debugClient.getStatus(await debugTarget());
        marker = status.newestReceiveSequence;
        markerNote = 'Marker read from debug status just after launch because the launch reply ' +
          'carried none. It may already include the first events from this run, so a wait for ' +
          'HELLO after it can miss the start event.';
      } catch {
        markerNote = 'The launch reply carried no marker and debug status could not be read. ' +
          'Call get_debug_status for a marker before the next test.';
      }
    } else {
      markerNote = 'Automatic pairing is not set up, so there is no debug marker. Run ' +
        'start_auto_pair, then call get_debug_status or get_debug_snapshot for a marker.';
    }
  }
  return {
    ...reply,
    launched: reply?.launched ?? true,
    packageName,
    newestReceiveSequence: marker,
    ...(markerNote ? { markerNote } : {}),
  };
}

const server = new McpServer({ name: 'droidbridge-mcp', version: '0.3.0-alpha.8' });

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
  try { return ok(await uploadApk(apkPath)); } catch (e: any) { return err(e); }
});

server.tool('install_apk', 'Install a previously uploaded APK on the connected Android device. Requires pairing token.', { apkId: z.string().describe('apkId returned by upload_apk') }, async ({ apkId }) => {
  try { return ok(await installApk(apkId)); } catch (e: any) { return err(e); }
});

server.tool('launch_app', 'Launch an installed app by package name through its launcher activity. Requires pairing. No accessibility service is used anywhere in DroidBridge. Returns newestReceiveSequence, the marker at launch. Record the marker before the test and wait only for events after it, so an old crash never counts as a new failure. A crash saved by the SDK is delivered on next launch, so relaunch with this tool, then wait_for_debug_event for CRASH after the marker to collect it.', {
  packageName: z.string().regex(PACKAGE_NAME_PATTERN).describe('Android package name, for example com.example.app')
}, async ({ packageName }) => {
  try { return ok(await launchApp(packageName)); } catch (e: any) { return err(e); }
});

server.tool('install_and_launch', 'Upload an APK, install it, then launch the app, in one call. Returns the upload result, install result, launch result and newestReceiveSequence, the fresh marker for waiting. Record the marker and wait only for events after it, so an old crash never counts as a new failure. Android asks for install confirmation on the phone, so tell the user to confirm it there. This waits up to 45 seconds for that and launches only after the install succeeded. If it times out, confirm the install on the phone, then call launch_app.', {
  apkPath: z.string().describe('Absolute path to APK on this machine'),
  packageName: z.string().regex(PACKAGE_NAME_PATTERN).describe('Android package name of the app in the APK, for example com.example.app')
}, async ({ apkPath, packageName }) => {
  try {
    assertValidPackageName(packageName);
    let upload: any;
    let install: any;
    let stage = 'Upload';
    try {
      upload = await uploadApk(apkPath);
      if (!upload?.apkId) throw new Error('Upload reply carried no apkId.');
      stage = 'Install';
      install = await installApk(upload.apkId);
      if (install?.ok === false) {
        throw new Error(install.error || install.message || 'install failed');
      }
      const apkId = encodeURIComponent(upload.apkId);
      install = { ...install, ...await waitForInstall(async () => {
        const current = await apiGet('/apk/status?apkId=' + apkId, true);
        return { status: current.apk?.lastInstallStatus, message: current.apk?.lastInstallMessage };
      }) };
    } catch (e: any) {
      throw new Error(
        stage + ' failed: ' + (e?.message || String(e)) +
        '. Check the companion is running and paired, and confirm any install prompt on the phone.'
      );
    }
    let launch: any;
    try {
      launch = await launchApp(packageName);
    } catch (e: any) {
      throw new Error('Install finished but launch failed: ' + (e?.message || String(e)));
    }
    return ok({
      ok: true,
      packageName,
      upload,
      install,
      launch,
      newestReceiveSequence: launch.newestReceiveSequence,
      note: 'Record newestReceiveSequence as the marker and wait only for events after it.',
    });
  } catch (e: any) { return err(e); }
});

server.tool('get_screen_status', 'Get screen capture status (running, width, height, canRestart). Requires pairing token.', {}, async () => {
  try { return ok(await apiGet('/screen/status', true)); } catch (e: any) { return err(e); }
});

server.tool('restart_screen_capture', 'Fit screen capture to the current screen size. Use after phone rotation (e.g. landscape game). No phone tap is needed while screen sharing is running. On Android 14 and later a stopped share must be started again on the phone.', {}, async () => {
  try { return ok(await apiPost('/screen/restart', {}, true)); } catch (e: any) { return err(e); }
});

server.tool('get_screenshot', 'Capture the latest screen frame as a JPEG image. Requires screen sharing active on phone and pairing token.', {}, async () => {
  try {
    const { bytes, contentType } = await apiGetBytes('/screen', true);
    const mimeType = contentType.split(';')[0].trim();
    return { content: [{ type: 'image' as const, data: bytes.toString('base64'), mimeType }] };
  } catch (e: any) { return err(e); }
});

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

/** One debug target per tool call, adapted to the agent loop helpers. */
async function agentLoopChannel(): Promise<AgentLoopChannel> {
  const target = await debugTarget();
  return {
    getStatus: () => debugClient.getStatus(target),
    listEvents: params => debugClient.listEvents(target, params),
    getLatestCrash: packageName => debugClient.getLatestCrash(target, packageName),
    getLatestFreeze: packageName => debugClient.getLatestFreeze(target, packageName),
    getPerfSummary: params => debugClient.getPerfSummary(target, params),
    listNetworkFailures: params => debugClient.listNetworkFailures(target, params),
  };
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

server.tool('list_debug_events', 'List debug events stored on the phone over the encrypted debug channel, oldest first, paged by receive sequence. For the latest evidence use list_recent_debug_events instead, it returns newest first. Use this tool for full history paging. Requires automatic pairing setup. Pass nextCursor from the previous reply as afterSequence to read the next page while hasMore is true.', {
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

server.tool('wait_for_debug_event', 'Wait for a new debug event after a marker, polling about every 2 seconds. Requires automatic pairing setup. Pass afterSequence as the marker from launch_app, install_and_launch, get_debug_snapshot or get_debug_status, and only events after it count, so an old crash never counts as a new failure. If afterSequence is omitted, the current newest sequence becomes the marker and only events arriving from now on count. timeoutSeconds defaults to 60 and is capped at 120. Returns found true with the event, or found false with newestReceiveSequence and counts. No crash in the window plus a HELLO after the marker means the app started and did not crash in that window, never proof it is fixed for good.', {
  types: z.array(z.string().min(1)).min(1).describe('Event types to wait for, for example ["CRASH", "FREEZE"] or ["HELLO"]'),
  packageName: z.string().regex(PACKAGE_NAME_PATTERN).optional().describe('Only count events from this app package'),
  afterSequence: z.number().int().min(0).optional().describe('Marker sequence. Only events received after it count. Omit to use the current newest sequence as the marker'),
  timeoutSeconds: z.number().int().min(1).max(120).optional().describe('How long to wait, default 60, capped at 120')
}, async (args) => {
  try {
    return ok(await waitForDebugEvent(await agentLoopChannel(), args));
  } catch (e: any) { return err(e); }
});

server.tool('get_debug_snapshot', 'One call diagnosis picture over the encrypted debug channel: status counts, latest crash, latest freeze, perf summary, recent network failures and the newest few events, each trimmed with stack traces capped at 4000 characters and a note when capped. Requires automatic pairing setup. Start diagnosis here instead of five separate calls. Returns newestReceiveSequence, the marker to record before the next test. Wait only for events after the marker, so an old crash never counts as a new failure. A section an older phone cannot serve comes back as an error note field instead of failing the whole snapshot. Read a full stack trace with get_latest_crash or get_latest_freeze.', {
  packageName: z.string().regex(PACKAGE_NAME_PATTERN).optional().describe('Only include evidence from this app package')
}, async ({ packageName }) => {
  try {
    return ok(await getDebugSnapshot(await agentLoopChannel(), { packageName }));
  } catch (e: any) { return err(e); }
});

server.tool('list_recent_debug_events', 'List the newest debug events first over the encrypted debug channel. Requires automatic pairing setup. Use this for latest evidence. Use list_debug_events for full history paging from the oldest event. Limit defaults to 20 and is capped at 50. Returns newestReceiveSequence, the marker to record before the next test.', {
  limit: z.number().int().min(1).max(50).optional().describe('Most events to return, default 20, capped at 50'),
  packageName: z.string().regex(PACKAGE_NAME_PATTERN).optional().describe('Only return events from this app package'),
  type: z.string().min(1).optional().describe('Only return events of this type, for example CRASH, HELLO, FREEZE or NETWORK')
}, async (args) => {
  try {
    return ok(await listRecentDebugEvents(await agentLoopChannel(), args));
  } catch (e: any) { return err(e); }
});

server.tool('run_debug_test_plan', 'Run an automated debug test plan in order and return an assertion report. Steps can launch an app, wait for an event after the launch marker, assert no event in a window, capture a snapshot, or assert a debug count. Stops at the first failed step. No event in a window is evidence for that window only, never proof a bug is fixed for good. Requires automatic pairing setup.', {
  name: z.string().min(1).describe('Plan name for the report'),
  packageName: z.string().regex(PACKAGE_NAME_PATTERN).optional().describe('Default app package for wait and snapshot steps'),
  steps: z.array(z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('launch'), packageName: z.string().regex(PACKAGE_NAME_PATTERN) }),
    z.object({ kind: z.literal('waitForEvent'), types: z.array(z.string().min(1)).min(1), packageName: z.string().regex(PACKAGE_NAME_PATTERN).optional(), timeoutSeconds: z.number().int().min(1).max(120).optional(), messageContains: z.string().optional() }),
    z.object({ kind: z.literal('assertNoEvent'), types: z.array(z.string().min(1)).min(1), packageName: z.string().regex(PACKAGE_NAME_PATTERN).optional(), timeoutSeconds: z.number().int().min(1).max(120).optional() }),
    z.object({ kind: z.literal('snapshot'), packageName: z.string().regex(PACKAGE_NAME_PATTERN).optional() }),
    z.object({ kind: z.literal('assertCount'), field: z.enum(['storedEventCount','droppedEventCount','crashCount','freezeCount','networkFailureCount','approvedAppCount','pendingAppCount']), equals: z.number().int().min(0).optional(), atLeast: z.number().int().min(0).optional(), atMost: z.number().int().min(0).optional() }),
  ])).min(1).max(50).describe('Ordered test steps, at most 50'),
}, async (plan) => {
  try {
    return ok(await runDebugTestPlan(plan, {
      channel: await agentLoopChannel(),
      launch: packageName => launchApp(packageName),
    }));
  } catch (e: any) { return err(e); }
});

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error('DroidBridge MCP server running on stdio');
}

main().catch((err) => { console.error('Fatal:', err); process.exit(1); });
