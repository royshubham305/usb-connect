import { ArrowRightLeft, Smartphone, Monitor, Package, Activity, Wifi, Battery, ChevronRight, Bug } from 'lucide-react';
import { FileTransfer } from './FileTransfer';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { codeAt, requestSetup, matchesPhone, stepNow, storedDebugKey, storedKey } from './pairing';
import { DebugPage } from './DebugPanel';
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
  const [setup, setSetup] = useState('');
  const setupRequest = useRef<AbortController | null>(null);
  const [key, setKey] = useState<CryptoKey | null | undefined>(undefined);
  const attempted = useRef(-1);
  const endpoint = useRef('');
  endpoint.current = host + ':' + port;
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
      if (endpoint.current !== h + ':' + p) return null;
      setInfo(d);
      return d;
    } catch (e: any) {
      if (endpoint.current !== h + ':' + p) return null;
      setInfo(null);
      const msg = String(e?.message || e);
      if (msg.toLowerCase().includes('unauthorized')) {
        setToken(null);
        setDeviceName(null);
        persist({ host: h, port: p, token: null, deviceName: null });
        setMessage(key ? { kind: 'muted', text: 'Session expired. Waiting for a fresh code…' } : { kind: 'err', text: 'Session expired or invalid. Pair again.' });
      } else {
        setMessage({ kind: 'err', text: `Device info failed: ${msg}` });
      }
      return null;
    }
  }, [persist, key]);

  const handleDiscover = useCallback(async () => {
    setBusy('discover');
    setMessage({ kind: 'muted', text: 'Discovering phone on hotspot network...' });
    appendLog('Discovery started (gateway-first)');
    try {
      const r: DiscoveryResult = await api.discover(port);
      appendLog(`Gateways seen: ${r.gateways.join(', ') || '(none)'}`);
      appendLog(`Tried: ${r.tried.join(', ')}`);
      if (r.found && r.host && r.status) {
        if (r.host !== host || r.port !== port) {
          setInfo(null);
          setScreenOn(false);
          setToken(null);
          setDeviceName(null);
          persist({ host: r.host, port: r.port, token: null, deviceName: null });
        } else {
          persist({ host: r.host, port: r.port });
        }
        setPort(r.port);
        setHost(r.host);
        setStatus(r.status);
        setMessage({ kind: 'ok', text: `Found ${r.status.device} at http://${r.host}:${r.port}` });
        appendLog(`FOUND ${r.host}:${r.port} (${r.status.device})`);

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
  }, [appendLog, persist, host, port]);

  const handleProbeManual = useCallback(async () => {
    if (!host) { setMessage({ kind: 'err', text: 'Enter a host/IP first.' }); return; }
    setBusy('probe');
    appendLog(`Probe http://${host}:${port}/status`);
    persist({ host, port });
    await doProbe(host, port, false);
    setBusy(null);
  }, [host, port, doProbe, persist, appendLog]);

  const handlePair = useCallback(async (code: string) => {
    if (!host) { setMessage({ kind: 'err', text: 'Set the device host first (Discover or enter IP).' }); return; }
    if (!/^[0-9]{6}$/.test(code.trim())) { setMessage({ kind: 'err', text: 'Enter the 6-digit pairing code shown on the phone.' }); return; }
    setBusy('pair');
    appendLog(`Pairing with ${host}:${port}...`);
    try {
      const res = await api.pair({
        host,
        port,
        code: code.trim(),
        clientName: `windows-${navigator.platform || 'desktop'}`
      });
      if (endpoint.current !== host + ':' + port) return;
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
  }, [host, port, appendLog, fetchInfo, persist]);

  const clearSession = useCallback(() => {
    setScreenOn(false);
    setToken(null);
    setDeviceName(null);
    setInfo(null);
    persist({ token: null, deviceName: null });
  }, [persist]);

  const handleDisconnect = useCallback(() => {
    clearSession();
    setMessage({ kind: 'muted', text: 'Local session cleared. (Device is still reachable.)' });
    appendLog('Local pairing cleared');
  }, [appendLog, clearSession]);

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
      setUploadProgress(0);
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

  async function configureAutomatic(enable: boolean) {
    setBusy('setup');
    setMessage(null);
    const controller = new AbortController();
    setupRequest.current = controller;
    try {
      const next = enable ? await requestSetup(host, port, setSetup, controller.signal) : null;
      if (next) {
        const current = await api.probe(host, port);
        if (!current || !await matchesPhone(next.codeKey, current.phoneProof, stepNow())) {
          throw new Error('Could not verify the phone. Check automatic time on both devices and try again.');
        }
        setStatus(current);
      }
      controller.signal.throwIfAborted();
      await storedKey(next?.codeKey ?? null);
      await storedDebugKey(next?.debugKey ?? null);
      attempted.current = -1;
      setKey(next?.codeKey ?? null);
      setSetup('');
      if (!next) handleDisconnect();
      setMessage({ kind: 'ok', text: enable ? 'Automatic pairing enabled.' : 'Setup key and session removed from this PC.' });
    } catch (e) {
      setMessage(controller.signal.aborted
        ? { kind: 'muted', text: 'Setup cancelled. Close the setup dialog on the phone.' }
        : { kind: 'err', text: String(e) });
    } finally {
      setupRequest.current = null;
      setSetup('');
      setBusy(null);
    }
  }

  useEffect(() => {
    storedKey().then(setKey).catch(() => {
      setKey(null);
      setMessage({ kind: 'err', text: 'Cannot read the saved setup key in this browser.' });
    });
  }, []);

  // Auto-discover on launch when no host is saved.
  useEffect(() => {
    let active = true;
    if (!saved.host) {
      handleDiscover();
    } else {
      // Probe saved host.
      doProbe(saved.host, saved.port, true).then((s) => {
        if (!active) return;
        if (!s) handleDiscover();
        if (!s) appendLog(`Saved host ${saved.host}:${saved.port} not reachable (will retry).`);
      });
    }
    return () => { active = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!host) return;
    let active = true;
    const timer = window.setInterval(async () => {
      const next = await api.probe(host, port).catch(() => null);
      if (active) setStatus(next);
    }, 5000);
    return () => { active = false; window.clearInterval(timer); };
  }, [host, port]);

  // A hotspot may come back with a different gateway.
  useEffect(() => {
    if (!key || status || busy) return;
    const timer = window.setTimeout(handleDiscover, 15000);
    return () => window.clearTimeout(timer);
  }, [key, status, busy, handleDiscover]);

  // Recheck saved sessions on each probe, including after a phone restart.
  useEffect(() => {
    if (!host || !status || key === undefined || busy) return;
    let active = true;
    async function reconnect() {
      const step = stepNow();
      if (key && !await matchesPhone(key, status?.phoneProof, step)) {
        if (!active) return;
        setInfo(null);
        setScreenOn(false);
        setMessage({ kind: 'err', text: 'Phone does not match the saved key. Check both clocks or forget this phone and set up again.' });
        return;
      }
      if (!active) return;
      if (token) {
        await fetchInfo(host, port, token);
      } else if (key && attempted.current !== step) {
        const code = await codeAt(key, step);
        if (!active) return;
        attempted.current = step;
        await handlePair(code);
      }
    }
    reconnect().catch(e => { if (active) setMessage({ kind: 'err', text: String(e) }); });
    return () => { active = false; };
  }, [status, host, port, key, token, busy, fetchInfo, handlePair]);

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

  const pages = [
    { name: 'File transfer', icon: ArrowRightLeft },
    { name: 'Connection', icon: Smartphone },
    { name: 'Debug', icon: Bug },
    { name: 'Screen mirror', icon: Monitor },
    { name: 'APK installer', icon: Package },
    { name: 'Activity', icon: Activity }
  ];
  const [page, setPage] = useState(0);
  const online = connected && paired;
  const phone = status?.device || deviceName || 'No phone connected';
  return <div className="shell">
    <aside>
      <div className="brand"><img src="./bridge.svg" alt="" />DroidBridge</div>
      <nav aria-label="Workspace">
        {pages.map(({name,icon: Icon},i) =>
          <button key={name} aria-current={page === i ? 'page' : undefined} onClick={()=>setPage(i)}>
            <Icon size={19}/>{name}
          </button>)}
      </nav>
      <button className="sidephone" onClick={()=>setPage(1)}>
        <Smartphone size={22}/><span>{phone}<small>{online ? 'Paired' : connected ? 'Needs pairing' : 'Offline'}</small></span>
        <ChevronRight size={16}/>
      </button>
    </aside>
    <main>
      <header>
        <h1>{pages[page].name}</h1>
        <div className="row">
          {online && info?.batteryPercent != null && <span className="row battery"><Battery size={19}/>{info.batteryPercent}%</span>}
          <button className={'badge ' + (online ? 'online' : '')} onClick={()=>setPage(1)}>
            <Wifi size={16}/>{online ? 'Connected' : connected ? 'Pair phone' : 'Offline'}
          </button>
        </div>
      </header>
      <div className="workspace">
        {!online && import.meta.env.PROD && location.port !== '8787' && <div className="notice">
          Another app is using port 8787. This window uses port {location.port} and may need separate pairing.
        </div>}
        {!online && page !== 1 && <div className="prompt">
          <Smartphone/><div><b>{connected ? phone : 'Connect your phone'}</b>
          <p>{connected ? 'Pair this device to start using DroidBridge.' : 'Join your phone’s hotspot and open DroidBridge on Android.'}</p></div>
          <button onClick={()=>setPage(1)}>{connected ? 'Pair phone' : 'Set up connection'} <ChevronRight size={16}/></button>
        </div>}
        {message && (page === 1 || page === 4 || page === 3 || message.kind === 'err' && online) &&
          <div role="status" className={'notice ' + message.kind}>{message.text}</div>}
        <div hidden={page !== 0}>
          <FileTransfer key={host + ":" + port + ":" + token} host={host} port={port} token={online ? token : null} />
        </div>
        <div className="grid" hidden={page !== 1}>
          <section className="panel">
          <h2>Find your phone</h2>
          <div className="field">
            <label>Phone address and port</label>
            <div className="row">
              <input aria-label="Phone address" value={host} disabled={!!busy} onChange={(e) => { setStatus(null); clearSession(); setHost(e.target.value.trim()); }} placeholder="e.g. 192.168.43.1" style={{ flex: 1 }} />
              <input aria-label="Port" value={String(port)} disabled={!!busy} onChange={(e) => { setStatus(null); clearSession(); setPort(Number(e.target.value) || DEFAULT_PORT); }} style={{ width: 100 }} />
            </div>
            <div className="muted small" style={{ marginTop: 6 }}>
              Connect Windows to your phone’s hotspot before searching.
            </div>
          </div>
          <div className="row">
            <button onClick={handleDiscover} disabled={busy !== null}>{busy === 'discover' ? 'Discovering...' : 'Auto-detect phone'}</button>
            <button className="secondary" onClick={handleProbeManual} disabled={busy !== null}>Check address</button>
          </div>

          <div className="divider" />

          <h2>Pairing</h2>
          {key ? (
            <div className="row">
              <span>{paired ? 'Automatically paired' : 'Automatic pairing enabled'}</span>
              <button className="secondary" disabled={!!busy} onClick={() => configureAutomatic(false)}>Forget phone</button>
            </div>
          ) : (
            <div className="field">
              {busy === 'setup' ? (
                <>
                  {setup ? (
                    <>
                      <strong style={{ fontSize: 30, letterSpacing: 3 }}>{setup.slice(0, 3)} {setup.slice(3)}</strong>
                      <p>Tap Approve on your phone only if both codes match.</p>
                    </>
                  ) : <p>Connecting to the phone…</p>}
                  <button className="secondary" onClick={() => setupRequest.current?.abort()}>Cancel setup</button>
                </>
              ) : (
                <>
                  <p>Tap “Set up automatic pairing” on your phone, then compare the six digits.</p>
                  <button disabled={!!busy || !connected || key === undefined} onClick={() => configureAutomatic(true)}>Enable auto-pair</button>
                </>
              )}
            </div>
          )}
          {!key && busy !== 'setup' && <div className="field">
            <label>Manual pairing only · Enter the rotating phone code</label>
            <div className="row">
              <input aria-label="Manual code" value={pairCode} onChange={(e) => setPairCode(e.target.value.replace(/\D/g, '').slice(0, 6))} placeholder="123456" style={{ maxWidth: 180, letterSpacing: 4, fontSize: 18 }} />
              <button onClick={() => handlePair(pairCode)} disabled={busy !== null || !connected}>{busy === 'pair' ? 'Pairing...' : 'Pair'}</button>
              {token && <button className="secondary" onClick={handleDisconnect}>Clear session</button>}
            </div>
          </div>}

          </section>
          <section className="panel">
          <h2>Device</h2>
          {!connected && <div className="muted">Connect a phone to view device details.</div>}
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
              <h2>Phone details</h2>
              <div className="kv">
                <div className="k">Name</div><div className="v">{info.name}</div>
                <div className="k">Model</div><div className="v">{info.manufacturer} {info.model}</div>
                <div className="k">ABI</div><div className="v">{info.abi}</div>
                <div className="k">Battery</div><div className="v">{info.batteryPercent == null ? 'unknown' : `${info.batteryPercent}%`}</div>
                <div className="k">Free storage</div><div className="v">{(info.freeStorageMb / 1024).toFixed(1)} GB</div>
                <div className="k">Device IPs</div><div className="v">{info.addresses.join(', ') || '-'}</div>
                <div className="k">App version</div><div className="v">{info.appVersion}</div>
              </div>
            </>
          )}
          </section>
        </div>
        <div hidden={page !== 2}>
          <DebugPage host={host} port={port} token={token} paired={paired} connected={connected} clientName={`windows-${navigator.platform || 'desktop'}`} onOpenConnection={() => setPage(1)} />
        </div>
        <section className="panel" hidden={page !== 3}>
        <h2>Screen controls</h2>
        <div className="muted small" style={{ marginBottom: 10 }}>
          Tap <b>Start screen share</b> on Android. For remote control, enable DroidBridge in Settings → Accessibility.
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
          <button className="secondary" onClick={async () => { try { await api.screenRestart({ host, port, token: token || '' }); setMessage({kind:'ok', text:'Screen capture restarted (use after rotation/landscape).'});} catch(e:any){ setMessage({kind:'err', text:`Restart failed: ${e?.message||e}`}); } }} disabled={!connected || !paired}>Reset rotation</button>
          <input value={textToSend} onChange={(e) => setTextToSend(e.target.value)} placeholder="Type text to send" style={{ flex: 1, minWidth: 180 }} />
          <button className="secondary" onClick={sendText} disabled={!connected || !paired || !textToSend}>Send text</button>
        </div>
        <div style={{ background: '#142443', border: '1px solid #162647', borderRadius: 10, minHeight: 240, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 8 }}>
          {screenImg ? (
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
          Click to tap or drag to swipe on the live screen.
        </div>
        </section>
        <section className="panel" hidden={page !== 4}>
          <h2>Install an Android app</h2>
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
            <div className="status-line muted"><div className="track"><i style={{ width: uploadProgress + "%" }} /></div>{uploadProgress === 100 ? 'Uploaded' : 'Uploading'} · {uploadProgress}%</div>
          )}
          {lastUpload && (
            <div className="status-line ok">Uploaded: {lastUpload.name} ({Math.round(lastUpload.size/1024)} KB) sha256 {lastUpload.sha256.slice(0, 12)}…</div>
          )}
          {installStatus && <div className="status-line muted">Install: {installStatus}</div>}
          <div className="muted small" style={{ marginTop: 8 }}>
            Confirm the installation on Android. You may need to allow DroidBridge to install unknown apps.
          </div>
        </section>
        <section className="panel" hidden={page !== 5}>
          <h2>Connection history</h2>
          <div className="log">{log.length ? log.join('\n') : 'No activity yet.'}</div>
        </section>
      </div>
    </main>
  </div>;
}
