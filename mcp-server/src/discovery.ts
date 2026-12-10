import { exec } from 'node:child_process';
import { promisify } from 'node:util';

const execAsync = promisify(exec);
const DEFAULT_PORT = 8765;
const TIMEOUT = 1500;

async function fetchWithTimeout(url: string, init: RequestInit = {}, timeoutMs = TIMEOUT): Promise<Response> {
  const controller = new AbortController();
  const t = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(t);
  }
}

export async function probeStatus(host: string, port: number = DEFAULT_PORT): Promise<any | null> {
  try {
    const res = await fetchWithTimeout(`http://${host}:${port}/status`);
    if (!res.ok) return null;
    const data = await res.json() as any;
    if (data && data.ok === true) return data;
    return null;
  } catch {
    return null;
  }
}

async function getDefaultGateways(): Promise<string[]> {
  if (process.platform === 'win32') {
    try {
      const { stdout } = await execAsync(
        'powershell -NoProfile -Command "Get-NetRoute -DestinationPrefix \'0.0.0.0/0\' | Sort-Object RouteMetric | Select-Object -ExpandProperty NextHop"',
        { timeout: 5000, windowsHide: true }
      );
      return stdout.split(/\r?\n/).map(s => s.trim()).filter(s => /^\d{1,3}(\.\d{1,3}){3}$/.test(s) && s !== '0.0.0.0');
    } catch { /* fallthrough */ }
  }
  try {
    const cmd = process.platform === 'darwin'
      ? "route -n get default | grep gateway | awk '{print $2}'"
      : "ip route | awk '/default/ {print $3; exit}'";
    const { stdout } = await execAsync(cmd, { timeout: 5000 });
    return stdout.split(/\r?\n/).map(s => s.trim()).filter(s => /^\d{1,3}(\.\d{1,3}){3}$/.test(s));
  } catch {
    return [];
  }
}

function unique<T>(arr: T[]): T[] { return [...new Set(arr)]; }

export async function discoverDevice(port: number = DEFAULT_PORT): Promise<{ host: string; port: number; status: any } | null> {
  const gateways = unique(await getDefaultGateways());
  const common = ['192.168.43.1', '192.168.49.1', '172.20.10.1', '10.0.0.1', '192.168.137.1'];
  for (const host of unique([...gateways, ...common])) {
    const status = await probeStatus(host, port);
    if (status) return { host, port, status };
  }
  return null;
}
