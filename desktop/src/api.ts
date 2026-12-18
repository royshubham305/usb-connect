import type { ApkUploadResult, DeviceInfo, DiscoveryResult, InstallResult, PairResult, StatusResponse } from './types';

async function asJson<T>(res: Response): Promise<T> {
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = (data as any)?.error || (data as any)?.message || `HTTP ${res.status}`;
    throw new Error(String(msg));
  }
  return data as T;
}

export async function discover(port?: number): Promise<DiscoveryResult> {
  const q = port ? `?port=${encodeURIComponent(String(port))}` : '';
  const res = await fetch(`/api/discover${q}`);
  return asJson<DiscoveryResult>(res);
}

export async function probe(host: string, port?: number): Promise<StatusResponse | null> {
  const params = new URLSearchParams({ host, port: String(port ?? 8765) });
  const res = await fetch(`/api/probe?${params.toString()}`);
  const data = await asJson<{ ok: boolean; status: StatusResponse | null }>(res);
  return data.status ?? null;
}

export async function pair(args: { host: string; port?: number; code: string; clientName: string }): Promise<PairResult> {
  const res = await fetch('/api/pair', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(args)
  });
  return asJson<PairResult>(res);
}

export async function deviceInfo(args: { host: string; port?: number; token: string }): Promise<DeviceInfo> {
  const params = new URLSearchParams({
    host: args.host,
    port: String(args.port ?? 8765),
    token: args.token
  });
  const res = await fetch(`/api/device-info?${params.toString()}`);
  return asJson<DeviceInfo>(res);
}

export async function uploadApk(args: {
  host: string;
  port?: number;
  token: string;
  file: File;
  onProgress?: (percent: number) => void;
}): Promise<ApkUploadResult> {
  const params = new URLSearchParams({
    host: args.host,
    port: String(args.port ?? 8765),
    token: args.token,
    name: args.file.name,
    job: crypto.randomUUID()
  });

  // Use XHR for upload progress.
  const result = await new Promise<ApkUploadResult>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/api/apk/upload?${params.toString()}`);
    xhr.responseType = 'text';
    let live = true;
    let timer: number;
    async function sample() {
      try {
        const query = new URLSearchParams({ host:args.host, port:String(args.port ?? 8765), job:params.get('job')! });
        const res = await fetch('/api/files/progress?' + query, {
          method:'POST', headers: { 'X-DroidBridge':'files', Authorization:'Bearer ' + args.token }
        });
        const {bytes} = await res.json();
        if (live && Number.isFinite(bytes)) args.onProgress?.(Math.min(99, Math.floor(bytes * 100 / Math.max(1,args.file.size))));
      } catch { /* Progress is optional on earlier companions. */ }
      if (live) timer = window.setTimeout(sample, 250);
    }
    xhr.onloadend = () => { live = false; window.clearTimeout(timer); };
    timer = window.setTimeout(sample, 250);
    xhr.onerror = () => reject(new Error('Upload failed (network error)'));
    xhr.onload = () => {
      live = false;
      try {
        const data = JSON.parse(xhr.responseText || '{}');
        if (xhr.status >= 200 && xhr.status < 300) resolve(data as ApkUploadResult);
        else reject(new Error(data?.error || data?.message || `HTTP ${xhr.status}`));
      } catch (e: any) {
        reject(new Error(e?.message || `HTTP ${xhr.status}`));
      }
    };
    xhr.send(args.file);
  });
  return result;
}

export async function installApk(args: { host: string; port?: number; token: string; apkId: string }): Promise<InstallResult> {
  const res = await fetch('/api/apk/install', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(args)
  });
  return asJson<InstallResult>(res);
}

export async function apkStatus(args: { host: string; port?: number; token: string; apkId: string }): Promise<any> {
  const params = new URLSearchParams({
    host: args.host,
    port: String(args.port ?? 8765),
    token: args.token,
    apkId: args.apkId
  });
  const res = await fetch(`/api/apk/status?${params.toString()}`);
  return asJson<any>(res);
}

export function screenFrameUrl(args: { host: string; port?: number; token: string }): string {
  const params = new URLSearchParams({
    host: args.host,
    port: String(args.port ?? 8765),
    token: args.token,
    t: String(Date.now())
  });
  return `/api/screen?${params.toString()}`;
}

export function screenStreamUrl(args: { host: string; port?: number; token: string }): string {
  const params = new URLSearchParams({
    host: args.host,
    port: String(args.port ?? 8765),
    token: args.token
  });
  return `/api/screen/stream?${params.toString()}`;
}

export async function screenStatus(args: { host: string; port?: number; token: string }): Promise<any> {
  const params = new URLSearchParams({
    host: args.host,
    port: String(args.port ?? 8765),
    token: args.token
  });
  const res = await fetch(`/api/screen/status?${params.toString()}`);
  return asJson<any>(res);
}

export async function inputStatus(args: { host: string; port?: number; token: string }): Promise<any> {
  const params = new URLSearchParams({ host: args.host, port: String(args.port ?? 8765), token: args.token });
  const res = await fetch(`/api/input/status?${params.toString()}`);
  return asJson<any>(res);
}

export async function inputTap(args: { host: string; port?: number; token: string; nx: number; ny: number }): Promise<any> {
  const res = await fetch('/api/input/tap', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(args) });
  return asJson<any>(res);
}

export async function inputSwipe(args: { host: string; port?: number; token: string; nx1: number; ny1: number; nx2: number; ny2: number; durationMs?: number }): Promise<any> {
  const res = await fetch('/api/input/swipe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(args) });
  return asJson<any>(res);
}

export async function inputKey(args: { host: string; port?: number; token: string; action: string }): Promise<any> {
  const res = await fetch('/api/input/key', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(args) });
  return asJson<any>(res);
}

export async function inputText(args: { host: string; port?: number; token: string; text: string }): Promise<any> {
  const res = await fetch('/api/input/text', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(args) });
  return asJson<any>(res);
}

export async function screenRestart(args: { host: string; port?: number; token: string }): Promise<any> {
  const res = await fetch('/api/screen/restart', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(args)
  });
  return asJson<any>(res);
}

export async function debugPost(path: string, host: string, port: number, token: string, payload: unknown): Promise<any> {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ host, port, token, payload })
  });
  return asJson<any>(res);
}
