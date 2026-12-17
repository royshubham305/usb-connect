export interface StatusResponse {
  ok: boolean;
  name: string;
  device: string;
  androidVersion: string;
  sdkInt: number;
  serverVersion: string;
  port: number;
  pairingRequired?: boolean;
  phoneProof?: string;
}

export interface DiscoveryResult {
  found: boolean;
  host?: string;
  port: number;
  status?: StatusResponse;
  tried: string[];
  gateways: string[];
}

export interface PairResult {
  ok: boolean;
  token?: string;
  expiresAt?: number;
  deviceName?: string;
  error?: string;
}

export interface DeviceInfo {
  name: string;
  model: string;
  manufacturer: string;
  androidVersion: string;
  sdkInt: number;
  abi: string;
  batteryPercent?: number | null;
  freeStorageMb: number;
  addresses: string[];
  appVersion: string;
}

export interface ApkUploadResult {
  ok: boolean;
  apkId: string;
  name: string;
  size: number;
  sha256: string;
}

export interface InstallResult {
  ok: boolean;
  apkId: string;
  sessionId?: number;
  status: string;
  message?: string;
}
