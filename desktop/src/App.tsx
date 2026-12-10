import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as api from './api';
import type { ApkUploadResult, DeviceInfo, DiscoveryResult, StatusResponse } from './types';

const DEFAULT_PORT = 8765;
const STORAGE_KEY = 'droidbridge.connection';

type ConnState = {
  host: string;
  port: number;
  token: string | null;
  deviceName: string | null;
};

function loadSaved(): ConnState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) throw new Error('no');
    const p = JSON.parse(raw);
    return {
      host: typeof p.host === 'string' ? p.host : '',
      port: typeof p.port === 'number' ? p.port : DEFAULT_PORT,
      token: typeof p.token === 'string' ? p.token : null,
      deviceName: typeof p.deviceName === 'string' ? p.deviceName : null
    };
  } catch {
    return { host: '', port: DEFAULT_PORT, token: null, deviceName: null };
  }
}

function saveConn(s: ConnState) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(s));
}

export default function App() {
  const saved = useMemo(loadSaved, []);
  const [host, setHost] = useState(saved.host);
  const [port, setPort] = useState<number>(saved.port);
  const [token, setToken] = useState<string | null>(saved.token);
  const [deviceName, setDeviceName] = useState<string | null>(saved.deviceName);
  const [status, setStatus] = useState<StatusResponse | null>(null);
  const [info, setInfo] = useState<DeviceInfo | null>(null);
  const [pairCode, setPairCode] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ kind: 'ok' | 'err' | 'muted'; text: string } | null>(null);
  const [log, setLog] = useState<string[]>([]);
  const [selectedApk, setSelectedApk] = useState<File | null>(null);
  const [uploadProgress, setUploadProgress] = useState<number>(0);
  const [lastUpload, setLastUpload] = useState<ApkUploadResult | null>(null);
  const [installStatus, setInstallStatus] = useState<string>('');
  const [screenOn, setScreenOn] = useState(false);
  const [screenImg, setScreenImg] = useState<string | null>(null);
  const [screenError, setScreenError] = useState<string | null>(null);
  const [controlEnabled, setControlEnabled] = useState(false);
  const [inputStatus, setInputStatus] = useState<string>('unknown');
  const [textToSend, setTextToSend] = useState('');
  const pollRef = useRef<number | null>(null);
  const screenTimerRef = useRef<number | null>(null);
  const pointerStartRef = useRef<{ x: number; y: number; t: number } | null>(null);

  const appendLog = useCallback((line: string) => {
    const ts = new Date().toLocaleTimeString();
    setLog((prev) => [`[${ts}] ${line}`, ...prev].slice(0, 200));
  }, []);

  const persist = useCallback((next: Partial<ConnState>) => {
    const merged: ConnState = {
      host: next.host ?? host,
      port: next.port ?? port,
      token: next.token !== undefined ? next.token : token,
      deviceName: next.deviceName !== undefined ? next.deviceName : deviceName
    };
    saveConn(merged);
  }, [host, port, token, deviceName]);

  const doProbe = useCallback(async (h: string, p: number, silent = false) => {
    if (!h) return null;
    try {
      const s = await api.probe(h, p);
      setStatus(s);
      if (s) {
        if (!silent) setMessage({ kind: 'ok', text: `Connected to ${s.device} (${h}:${p})` });
        return s;
      } else {
        if (!silent) setMessage({ kind: 'err', text: `No DroidBridge server at http://${h}:${p}` });
        return null;
      }
    } catch (e: any) {
      setStatus(null);
      if (!silent) setMessage({ kind: 'err', text: `Probe failed: ${e?.message || e}` });
      return null;
    }
  }, []);

  const fetchInfo = useCallback(async (h: string, p: number, t: string) => {
    try {
      const d = await api.deviceInfo({ host: h, port: p, token: t });
      setInfo(d);
      return d;
    } catch (e: any) {
      setInfo(null);
      const msg = String(e?.message || e);
      if (msg.toLowerCase().includes('unauthorized')) {
        setToken(null);
        persist({ token: null });
        setMessage({ kind: 'err', text: 'Session expired or invalid. Pair again.' });
      } else {
        setMessage({ kind: 'err', text: `Device info failed: ${msg}` });
      }
      return null;
    }
  }, [persist]);

  const handleDiscover = useCallback(async () => {
    setBusy('discover');
    setMessage({ kind: 'muted', text: 'Discovering phone on hotspot network...' });
    appendLog('Discovery started (gateway-first)');
    try {
      const r: DiscoveryResult = await api.discover(port);
      appendLog(`Gateways seen: ${r.gateways.join(', ') || '(none)'}`);
      appendLog(`Tried: ${r.tried.join(', ')}`);
      if (r.found && r.host && r.status) {
        setHost(r.host);
        setStatus(r.status);
        persist({ host: r.host, port: r.port });
        setMessage({ kind: 'ok', text: `Found ${r.status.device} at http://${r.host}:${r.port}` });
        appendLog(`FOUND ${r.host}:${r.port} (${r.status.device})`);
        if (token) {
          await fetchInfo(r.host, r.port, token);
        }
      } else {
        setStatus(null);
        setMessage({ kind: 'err', text: 'No DroidBridge companion found. Make sure the phone hotspot is on, the laptop is connected to it, and the companion app server is running.' });
        appendLog('Not found');
      }
    } catch (e: any) {
      setMessage({ kind: 'err', text: `Discovery error: ${e?.message || e}` });
      appendLog(`Discovery error: ${e?.message || e}`);
    } finally {
      setBusy(null);
    }
  }, [appendLog, fetchInfo, persist, port, token]);

  const handleProbeManual = useCallback(async () => {
    if (!host) { setMessage({ kind: 'err', text: 'Enter a host/IP first.' }); return; }
    setBusy('probe');
    appendLog(`Probe http://${host}:${port}/status`);
    await doProbe(host, port, false);
    if (token) await fetchInfo(host, port, token);
    persist({ host, port });
    setBusy(null);
  }, [host, port, token, doProbe, fetchInfo, persist, appendLog]);

  const handlePair = useCallback(async () => {
    if (!host) { setMessage({ kind: 'err', text: 'Set the device host first (Discover or enter IP).' }); return; }
    if (!/^[0-9]{6}$/.test(pairCode.trim())) { setMessage({ kind: 'err', text: 'Enter the 6-digit pairing code shown on the phone.' }); return; }
    setBusy('pair');
    appendLog(`Pairing with ${host}:${port}...`);
    try {
      const res = await api.pair({
        host,
        port,
        code: pairCode.trim(),
        clientName: `windows-${navigator.platform || 'desktop'}`
      });
      if (res.ok && res.token) {
        setToken(res.token);
        setDeviceName(res.deviceName || null);
        setPairCode('');
        persist({ host, port, token: res.token, deviceName: res.deviceName || null });
        setMessage({ kind: 'ok', text: `Paired with ${res.deviceName || host}.` });
        appendLog('Paired successfully');
        await fetchInfo(host, port, res.token);
      } else {
        setMessage({ kind: 'err', text: res.error || 'Pairing failed' });
        appendLog(`Pairing failed: ${res.error || 'unknown'}`);
      }
    } catch (e: any) {
      setMessage({ kind: 'err', text: `Pairing error: ${e?.message || e}` });
      appendLog(`Pairing error: ${e?.message || e}`);
    } finally {
      setBusy(null);
    }
  }, [host, port, pairCode, appendLog, fetchInfo, persist]);

  const handleDisconnect = useCallback(() => {
    setToken(null);
    setDeviceName(null);
    setInfo(null);
    persist({ token: null, deviceName: null });
    setMessage({ kind: 'muted', text: 'Local session cleared. (Device is still reachable.)' });
    appendLog('Local pairing cleared');
  }, [appendLog, persist]);

  const handleUpload = useCallback(async () => {
    if (!host) { setMessage({ kind: 'err', text: 'Connect to a device first.' }); return; }
    if (!token) { setMessage({ kind: 'err', text: 'Pair first (token required).'}); return; }
    if (!selectedApk) { setMessage({ kind: 'err', text: 'Choose an APK file first.' }); return; }
    setBusy('upload');
    setUploadProgress(0);
    setInstallStatus('');
    setMessage({ kind: 'muted', text: `Uploading ${selectedApk.name}...` });
    appendLog(`Uploading APK: ${selectedApk.name} (${Math.round(selectedApk.size / 1024 / 1024)} MB)`);
    try {
      const res = await api.uploadApk({
        host, port, token, file: selectedApk,
        onProgress: (p) => setUploadProgress(p)
      });
      setLastUpload(res);
      setUploadProgress(100);
      setMessage({ kind: 'ok', text: `Upload complete: ${res.name} (sha256 verified).` });
      appendLog(`Upload OK. apkId=${res.apkId} sha256=${res.sha256}`);
    } catch (e: any) {
      setMessage({ kind: 'err', text: `Upload failed: ${e?.message || e}` });
      appendLog(`Upload failed: ${e?.message || e}`);
    } finally {
      setBusy(null);
    }
  }, [host, port, token, selectedApk, appendLog]);

  const handleInstall = useCallback(async () => {
    if (!host || !token) { setMessage({ kind: 'err', text: 'Connect and pair first.' }); return; }
    if (!lastUpload?.apkId) { setMessage({ kind: 'err', text: 'Upload an APK first.' }); return; }
    setBusy('install');
    setMessage({ kind: 'muted', text: 'Requesting install on phone...' });
    appendLog(`Install requested for apkId=${lastUpload.apkId}`);
    try {
      const res = await api.installApk({ host, port, token, apkId: lastUpload.apkId });
      setInstallStatus(res.status + (res.message ? `: ${res.message}` : ''));
      setMessage({ kind: 'ok', text: `Install request sent. Confirm on the phone. (${res.status})` });
      appendLog(`Install response: ${res.status} ${res.message || ''}`);
    } catch (e: any) {
      setMessage({ kind: 'err', text: `Install failed: ${e?.message || e}` });
      appendLog(`Install failed: ${e?.message || e}`);
    } finally {
      setBusy(null);
    }
  }, [host, port, token, lastUpload, appendLog]);

  const sendTap = useCallback(async (nx: number, ny: number) => {
    if (!host || !token) return;
    try {
      await api.inputTap({ host, port, token, nx, ny });
      appendLog(`Tap sent (${nx.toFixed(3)}, ${ny.toFixed(3)})`);
    } catch (e: any) {
      setMessage({ kind: 'err', text: `Tap failed: ${e?.message || e}` });
    }
  }, [host, port, token, appendLog]);

  const sendSwipe = useCallback(async (nx1: number, ny1: number, nx2: number, ny2: number, durationMs: number) => {
    if (!host || !token) return;
    try {
      await api.inputSwipe({ host, port, token, nx1, ny1, nx2, ny2, durationMs });
      appendLog(`Swipe sent`);
    } catch (e: any) {
      setMessage({ kind: 'err', text: `Swipe failed: ${e?.message || e}` });
    }
  }, [host, port, token, appendLog]);

  const sendKey = useCallback(async (action: string) => {
    if (!host || !token) return;
    try {
      await api.inputKey({ host, port, token, action });
      appendLog(`Key sent: ${action}`);
    } catch (e: any) {
      setMessage({ kind: 'err', text: `Key failed: ${e?.message || e}` });
    }
  }, [host, port, token, appendLog]);

  const sendText = useCallback(async () => {
    if (!host || !token) return;
    if (!textToSend) return;
    try {
      await api.inputText({ host, port, token, text: textToSend });
      appendLog(`Text sent (${textToSend.length} chars)`);
      setTextToSend('');
    } catch (e: any) {
      setMessage({ kind: 'err', text: `Text failed: ${e?.message || e}` });
    }
  }, [host, port, token, textToSend, appendLog]);

  const onScreenPointerDown = useCallback((e: React.PointerEvent<HTMLImageElement>) => {
    if (!controlEnabled) return;
    const rect = (e.currentTarget as HTMLImageElement).getBoundingClientRect();
    pointerStartRef.current = { x: (e.clientX - rect.left) / rect.width, y: (e.clientY - rect.top) / rect.height, t: Date.now() };
  }, [controlEnabled]);

  const onScreenPointerUp = useCallback(async (e: React.PointerEvent<HTMLImageElement>) => {
    if (!controlEnabled) return;
    const start = pointerStartRef.current;
    pointerStartRef.current = null;
    if (!start) return;
    const rect = (e.currentTarget as HTMLImageElement).getBoundingClientRect();
    const end = { x: (e.clientX - rect.left) / rect.width, y: (e.clientY - rect.top) / rect.height, t: Date.now() };
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const dist = Math.sqrt(dx * dx + dy * dy);
    const dur = Math.max(80, end.t - start.t);
    if (dist < 0.03) {
      await sendTap(end.x, end.y);
    } else {
      await sendSwipe(start.x, start.y, end.x, end.y, Math.min(1200, Math.max(150, dur)));
    }
  }, [controlEnabled, sendTap, sendSwipe]);

  // Auto-discover on launch when no host is saved.
  useEffect(() => {
    if (!saved.host) {
      handleDiscover();
    } else {
      // Probe saved host.
      doProbe(saved.host, saved.port, true).then((s) => {
        if (s && saved.token) fetchInfo(saved.host, saved.port, saved.token);
        if (!s) appendLog(`Saved host ${saved.host}:${saved.port} not reachable (will retry).`);
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Poll status while we have a host.
  useEffect(() => {
    if (pollRef.current) window.clearInterval(pollRef.current);
    if (!host) return;
    pollRef.current = window.setInterval(async () => {
      const s = await api.probe(host, port).catch(() => null);
      setStatus(s);
      if (s && token && !info) {
        fetchInfo(host, port, token);
      }
    }, 5000);
    return () => { if (pollRef.current) window.clearInterval(pollRef.current); };
  }, [host, port, token, info, fetchInfo]);

  // Screen stream (MJPEG - stable)
  useEffect(() => {
    if (!screenOn || !host || !token) {
      setScreenImg(null);
      setScreenError(null);
      return;
    }
    setScreenError(null);
    const url = api.screenStreamUrl({ host, port, token }) + `&r=${Date.now()}`;
    setScreenImg(url);
  }, [screenOn, host, port, token]);

  const connected = !!status?.ok;
  const paired = !!token && !!info;

  const refreshInputStatus = useCallback(async () => {
    if (!host || !token) return;
    try {
      const r = await api.inputStatus({ host, port, token });
      setInputStatus(r?.accessibilityEnabled ? 'enabled' : 'disabled');
    } catch {
      setInputStatus('unknown');
    }
  }, [host, port, token]);

  useEffect(() => { if (connected && paired) refreshInputStatus(); }, [connected, paired, refreshInputStatus]);

  return (
    <div className="app">
      <header>
        <div>
          <h1>DroidBridge</h1>
          <div className="sub">Test Android apps over your phone's hotspot. No USB. No ADB. No router.</div>
        </div>
        <div className={`badge ${connected ? 'ok' : 'bad'}`}>
          {connected ? `Connected: ${status?.device}` : 'Not connected'}
        </div>
      </header>

      <div className="grid">
        <div className="panel">
          <h2>1. Connect (Phase 1)</h2>
          <div className="field">
            <label>Phone IP / hotspot gateway (auto-detected)</label>
            <div className="row">
              <input value={host} onChange={(e) => setHost(e.target.value.trim())} placeholder="e.g. 192.168.43.1" style={{ flex: 1 }} />
              <input value={String(port)} onChange={(e) => setPort(Number(e.target.value) || DEFAULT_PORT)} style={{ width: 100 }} />
            </div>
            <div className="muted small" style={{ marginTop: 6 }}>
              Tip: connect this laptop to the phone's hotspot. The phone is usually the default gateway.
            </div>
          </div>
          <div className="row">
            <button onClick={handleDiscover} disabled={busy !== null}>{busy === 'discover' ? 'Discovering...' : 'Auto-detect phone'}</button>
            <button className="secondary" onClick={handleProbeManual} disabled={busy !== null}>Probe</button>
          </div>

          <div className="divider" />

          <h2>2. Pair</h2>
          <div className="field">
            <label>6-digit code shown on the phone</label>
            <div className="row">
              <input value={pairCode} onChange={(e) => setPairCode(e.target.value.replace(/\D/g, '').slice(0, 6))} placeholder="123456" style={{ maxWidth: 180, letterSpacing: 4, fontSize: 18 }} />
              <button onClick={handlePair} disabled={busy !== null || !connected}>{busy === 'pair' ? 'Pairing...' : 'Pair'}</button>
              {token && <button className="secondary" onClick={handleDisconnect}>Clear session</button>}
            </div>
          </div>

          {message && <div className={`status-line ${message.kind}`}>{message.text}</div>}

          <div className="divider" />
          <h2>3. APK install (Phase 2)</h2>
          <div className="field">
            <label>APK file</label>
            <input
              type="file"
              accept=".apk,application/vnd.android.package-archive"
              onChange={(e) => {
                const f = e.target.files?.[0] || null;
                setSelectedApk(f);
                setUploadProgress(0);
                setLastUpload(null);
                setInstallStatus('');
              }}
            />
            <div className="muted small" style={{ marginTop: 6 }}>
              {selectedApk ? `Selected: ${selectedApk.name} (${(selectedApk.size / (1024 * 1024)).toFixed(2)} MB)` : 'Pick a built .apk to send to the phone.'}
            </div>
          </div>
          <div className="row">
            <button onClick={handleUpload} disabled={busy !== null || !connected || !paired || !selectedApk}>
              {busy === 'upload' ? `Uploading ${uploadProgress}%` : 'Upload APK'}
            </button>
            <button className="secondary" onClick={handleInstall} disabled={busy !== null || !connected || !paired || !lastUpload?.apkId}>
              {busy === 'install' ? 'Requesting...' : 'Install on phone'}
            </button>
          </div>
          {(busy === 'upload' || uploadProgress > 0) && (
            <div className="status-line muted">Upload progress: {uploadProgress}%</div>
          )}
          {lastUpload && (
            <div className="status-line ok">Uploaded: {lastUpload.name} ({Math.round(lastUpload.size/1024)} KB) sha256 {lastUpload.sha256.slice(0, 12)}â€¦</div>
          )}
          {installStatus && <div className="status-line muted">Install: {installStatus}</div>}
          <div className="muted small" style={{ marginTop: 8 }}>
            After â€œInstall on phoneâ€, confirm the system prompt on the phone. â€œInstall unknown appsâ€ permission may be required for DroidBridge Companion.
          </div>
        </div>

        <div className="panel">
          <h2>Device</h2>
          {!connected && <div className="muted">No device connected. Start the DroidBridge Companion app on your phone (server running) and connect this laptop to the phone's hotspot, then click <b>Auto-detect phone</b>.</div>}
          {connected && (
            <div className="kv">
              <div className="k">Status</div><div className="v"><span className="pill">online</span></div>
              <div className="k">Device</div><div className="v">{status?.device}</div>
              <div className="k">Android</div><div className="v">{status?.androidVersion} (SDK {status?.sdkInt})</div>
              <div className="k">Server</div><div className="v">{status?.name} v{status?.serverVersion}</div>
              <div className="k">Endpoint</div><div className="v">http://{host}:{port}</div>
              <div className="k">Paired</div><div className="v">{paired ? `yes (${deviceName || 'desktop'})` : (token ? 'token saved (verifying...)' : 'no - enter code')}</div>
            </div>
          )}

          {info && (
            <>
              <div className="divider" />
              <h2>Device info (authenticated)</h2>
              <div className="kv">
                <div className="k">Name</div><div className="v">{info.name}</div>
                <div className="k">Model</div><div className="v">{info.manufacturer} {info.model}</div>
                <div className="k">ABI</div><div className="v">{info.abi}</div>
                <div className="k">Battery</div><div className="v">{info.batteryPercent == null ? 'unknown' : `${info.batteryPercent}%`}</div>
                <div className="k">Free storage</div><div className="v">{info.freeStorageMb} MB</div>
                <div className="k">Device IPs</div><div className="v">{info.addresses.join(', ') || '-'}</div>
                <div className="k">App version</div><div className="v">{info.appVersion}</div>
              </div>
            </>
          )}
        </div>
      </div>

      <div className="panel" style={{ marginTop: 16 }}>
        <h2>4. Screen & control (Phase 3/4)</h2>
        <div className="muted small" style={{ marginBottom: 10 }}>
          On the phone tap <b>Start screen share</b> and accept the capture prompt. For remote control, enable the <b>DroidBridge</b> Accessibility Service on the phone (Settings â†’ Accessibility).
        </div>
        <div className="row" style={{ marginBottom: 10 }}>
          <button onClick={() => setScreenOn(true)} disabled={!connected || !paired || screenOn}>Start screen view</button>
          <button className="secondary" onClick={() => { setScreenOn(false); setScreenImg(null); setScreenError(null); }} disabled={!screenOn}>Stop</button>
          <button className="secondary" onClick={() => setControlEnabled(v => !v)} disabled={!connected || !paired}>
            {controlEnabled ? 'Disable control' : 'Enable control'}
          </button>
          <button className="secondary" onClick={refreshInputStatus} disabled={!connected || !paired}>Check accessibility</button>
          <span className="muted small">Input: {inputStatus}</span>
          {screenOn && <span className="muted small">{screenError ? `Status: ${screenError}` : 'Live stream'}</span>}
        </div>
        <div className="row" style={{ marginBottom: 10 }}>
          <button className="secondary" onClick={() => sendKey('back')} disabled={!connected || !paired}>Back</button>
          <button className="secondary" onClick={() => sendKey('home')} disabled={!connected || !paired}>Home</button>
          <button className="secondary" onClick={() => sendKey('recents')} disabled={!connected || !paired}>Recents</button>
          <button className="secondary" onClick={async () => { try { await api.screenRestart({ host, port, token: token || '' }); setMessage({kind:'ok', text:'Screen capture restarted (use after rotation/landscape).'});} catch(e:any){ setMessage({kind:'err', text:`Restart failed: ${e?.message||e}`}); } }} disabled={!connected || !paired}>Restart screen (landscape)</button>
          <input value={textToSend} onChange={(e) => setTextToSend(e.target.value)} placeholder="Type text to send..." style={{ flex: 1, minWidth: 180 }} />
          <button className="secondary" onClick={sendText} disabled={!connected || !paired || !textToSend}>Send text</button>
        </div>
        <div style={{ background: '#0b100d', border: '1px solid #223028', borderRadius: 10, minHeight: 240, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 8 }}>
          {screenImg === '__canvas__' ? (
            <canvas
              ref={canvasRef}
              style={{ maxWidth: '100%', maxHeight: 720, borderRadius: 6, cursor: controlEnabled ? 'crosshair' : 'default', touchAction: 'none' }}
              onPointerDown={onScreenPointerDown as any}
              onPointerUp={onScreenPointerUp as any}
            />
          ) : screenImg ? (
            <img
              src={screenImg}
              alt="Phone screen"
              style={{ maxWidth: '100%', maxHeight: 720, borderRadius: 6, cursor: controlEnabled ? 'crosshair' : 'default', touchAction: 'none' }}
              onPointerDown={onScreenPointerDown}
              onPointerUp={onScreenPointerUp}
              onError={() => setScreenError('Stream disconnected / no frames. Make sure screen share is active on the phone.')}
              draggable={false}
            />
          ) : (
            <div className="muted">{screenOn ? 'Waiting for frames... (accept the screen-capture prompt on the phone)' : 'Screen preview stopped.'}</div>
          )}
        </div>
        <div className="muted small" style={{ marginTop: 8 }}>
          Control is click/tap + drag/swipe on the image. It requires the Accessibility service to be enabled on the phone (Android limitation, cannot be bypassed).
        </div>
      </div>

      <div className="panel" style={{ marginTop: 16 }}>
        <h2>Log</h2>
        <div className="log">{log.length ? log.join('\n') : 'No events yet. Click "Auto-detect phone" to begin.'}</div>
      </div>
    </div>
  );
}


