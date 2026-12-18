import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';

/**
 * Encrypted debug channel client (protocol version 1).
 *
 * Wire format, shared with the phone companion:
 * - Public keys are SPKI DER, base64 with padding. Nonces are 32 random bytes, base64.
 * - Proofs are HMAC SHA256 keyed with the raw 20 byte automatic pairing secret.
 * - Session keys come from ECDH P 256 plus HKDF SHA256.
 * - Frames are AES 256 GCM with a 128 bit tag appended to the ciphertext, base64.
 * There is no plain fallback. Any failure drops the session.
 */

export const DEBUG_VERSION = '1';

export type DebugDirection = 'client' | 'phone';

export interface DebugFrame {
  version: string;
  sessionId: string;
  sequence: number;
  ciphertext: string;
}

export interface DebugStatus {
  requestId: string;
  ok: boolean;
  operation: string;
  companionVersion: string;
  debugProtocolVersion: string;
  sessionExpiresAt: number | string;
  /** Real count from stage 4 phones. Null when an older phone does not report it. */
  storedEventCount: number | null;
  droppedEventCount: number | null;
  crashCount: number | null;
  /** Stage 6 counts. Null when the phone does not report them. */
  freezeCount: number | null;
  networkFailureCount: number | null;
  approvedAppCount: number | null;
  pendingAppCount: number | null;
  newestReceiveSequence: number | null;
  storedEventsNote?: string;
  [key: string]: unknown;
}

/** One debug event as recorded by the SDK inside the tested app. */
export interface DebugEvent {
  protocol: string;
  version: string | number;
  event_id: string;
  session_id: string;
  build_id: string;
  package: string;
  timestamp: number | string;
  sequence: number;
  type: string;
  severity: string;
  recovered: boolean;
  payload: Record<string, unknown>;
  [key: string]: unknown;
}

/** An event plus the companion receive sequence, the paging cursor. */
export interface DebugEventRecord {
  receiveSequence: number;
  event: DebugEvent;
}

export interface ListEventsParams {
  afterSequence?: number;
  limit?: number;
  packageName?: string;
  type?: string;
}

export interface ListEventsResult {
  requestId: string;
  ok: true;
  operation: 'list_events';
  events: DebugEventRecord[];
  nextCursor: number | null;
  hasMore: boolean;
  [key: string]: unknown;
}

export interface GetEventResult {
  requestId: string;
  ok: true;
  operation: 'get_event';
  event: DebugEventRecord;
  [key: string]: unknown;
}

export interface GetLatestCrashResult {
  requestId: string;
  ok: true;
  operation: 'get_latest_crash';
  event: DebugEventRecord | null;
  [key: string]: unknown;
}

export interface GetLatestFreezeResult {
  requestId: string;
  ok: true;
  operation: 'get_latest_freeze';
  event: DebugEventRecord | null;
  [key: string]: unknown;
}

export interface GetPerfSummaryParams {
  packageName?: string;
  /** How many recent samples the phone aggregates. */
  count?: number;
}

/**
 * Perf summary reply, kept loose on purpose. The phone computes the newest
 * sample plus heap and CPU min, max and average over recent samples. A
 * latest sample record, when present, is validated like any other event
 * record, and the stats fields pass through as the phone sent them.
 */
export interface GetPerfSummaryResult {
  requestId: string;
  ok: true;
  operation: 'get_perf_summary';
  [key: string]: unknown;
}

export interface ListNetworkFailuresParams {
  packageName?: string;
  /** Most failed or slow events to return, newest first. Default 20. */
  limit?: number;
}

export interface ListNetworkFailuresResult {
  ok: true;
  operation: 'list_network_failures';
  /** Failed or slow NETWORK events, newest first. */
  events: DebugEventRecord[];
  /** How many NETWORK events were scanned in the recent window. */
  scannedNetworkEventCount: number;
  slowThresholdMs: number;
  note: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function countOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function normalizeStatus(data: any): DebugStatus {
  if (
    typeof data.companionVersion !== 'string' ||
    (typeof data.debugProtocolVersion !== 'string' && typeof data.debugProtocolVersion !== 'number') ||
    (typeof data.sessionExpiresAt !== 'number' && typeof data.sessionExpiresAt !== 'string')
  ) {
    throw new Error('Unexpected debug status response from the phone.');
  }
  return {
    ...data,
    debugProtocolVersion: String(data.debugProtocolVersion),
    storedEventCount: countOrNull(data.storedEventCount),
    droppedEventCount: countOrNull(data.droppedEventCount),
    crashCount: countOrNull(data.crashCount),
    freezeCount: countOrNull(data.freezeCount ?? data.freezeEventCount),
    networkFailureCount: countOrNull(
      data.networkFailureCount ?? data.networkFailures ?? data.networkFailureEventCount
    ),
    approvedAppCount: countOrNull(data.approvedAppCount),
    pendingAppCount: countOrNull(data.pendingAppCount),
    newestReceiveSequence: countOrNull(data.newestReceiveSequence),
    storedEventsNote: typeof data.storedEventsNote === 'string' ? data.storedEventsNote : undefined
  } as DebugStatus;
}

function validateEventRecord(value: unknown): DebugEventRecord {
  if (!isRecord(value) || typeof value.receiveSequence !== 'number' || !Number.isFinite(value.receiveSequence) || !isRecord(value.event)) {
    throw new Error('Unexpected debug event response from the phone.');
  }
  const event = value.event;
  if (
    typeof event.event_id !== 'string' || !event.event_id ||
    typeof event.package !== 'string' || !event.package ||
    typeof event.type !== 'string' || !event.type ||
    (typeof event.timestamp !== 'number' && typeof event.timestamp !== 'string')
  ) {
    throw new Error('Unexpected debug event response from the phone.');
  }
  return {
    receiveSequence: value.receiveSequence,
    event: { ...event, payload: isRecord(event.payload) ? event.payload : {} } as DebugEvent
  };
}

function cleanListParams(params: ListEventsParams): Record<string, unknown> {
  const clean: Record<string, unknown> = {};
  if (params.afterSequence !== undefined) {
    if (!Number.isSafeInteger(params.afterSequence) || params.afterSequence < 0) {
      throw new Error('afterSequence must be a whole number of 0 or more.');
    }
    clean.afterSequence = params.afterSequence;
  }
  if (params.limit !== undefined) {
    if (!Number.isSafeInteger(params.limit) || params.limit < 1) {
      throw new Error('limit must be a whole number of 1 or more.');
    }
    clean.limit = params.limit;
  }
  if (params.packageName !== undefined) {
    if (typeof params.packageName !== 'string' || !params.packageName) throw new Error('packageName must not be empty.');
    clean.packageName = params.packageName;
  }
  if (params.type !== undefined) {
    if (typeof params.type !== 'string' || !params.type) throw new Error('type must not be empty.');
    clean.type = params.type;
  }
  return clean;
}

export function cleanPackageParams(packageName?: string): Record<string, unknown> {
  const clean: Record<string, unknown> = {};
  if (packageName !== undefined) {
    if (typeof packageName !== 'string' || !packageName) throw new Error('packageName must not be empty.');
    clean.packageName = packageName;
  }
  return clean;
}

export function cleanPerfSummaryParams(params: GetPerfSummaryParams = {}): Record<string, unknown> {
  const clean = cleanPackageParams(params.packageName);
  if (params.count !== undefined) {
    if (!Number.isSafeInteger(params.count) || params.count < 1) {
      throw new Error('count must be a whole number of 1 or more.');
    }
    clean.count = params.count;
  }
  return clean;
}

function normalizeLatestEventResult(data: any, label: string): any {
  if (!('event' in data)) throw new Error('Unexpected debug ' + label + ' response from the phone.');
  return {
    ...data,
    event: data.event === null ? null : validateEventRecord(data.event),
  };
}

function normalizePerfSummaryResult(data: any): GetPerfSummaryResult {
  const result = { ...data } as GetPerfSummaryResult;
  for (const key of ['latestSample', 'latest', 'event', 'sample', 'newestSample']) {
    const value = (data as any)[key];
    if (value && typeof value === 'object' && !Array.isArray(value) && 'receiveSequence' in value) {
      result[key] = validateEventRecord(value);
    }
  }
  const summary = (data as any).summary;
  if (summary && typeof summary === 'object' && !Array.isArray(summary)) {
    const cleanSummary = { ...summary };
    for (const key of ['latestSample', 'latest', 'event', 'sample', 'newestSample']) {
      const value = summary[key];
      if (value && typeof value === 'object' && !Array.isArray(value) && 'receiveSequence' in value) {
        cleanSummary[key] = validateEventRecord(value);
      }
    }
    result.summary = cleanSummary;
  }
  return result;
}

/**
 * Stage 6 network failure rules, shared with the desktop workspace.
 * Payload assumptions: method, host, path, statusCode [status],
 * durationMs, failureType [errorType, error]. A failure is a failure
 * type, status 0 (no response), or status 400 and above. Slow is a
 * duration at or above SLOW_NETWORK_MS, counted even when it succeeded.
 */
export const SLOW_NETWORK_MS = 3000;
export const DEFAULT_NETWORK_FAILURE_LIMIT = 20;

function payloadNumber(payload: Record<string, unknown>, keys: string[]): number | null {
  for (const key of keys) {
    const value = payload[key];
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) {
      return Number(value);
    }
  }
  return null;
}

function payloadString(payload: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const value = payload[key];
    if (typeof value === 'string' && value) return value;
  }
  return '';
}

export function isNetworkFailure(record: DebugEventRecord): boolean {
  if (record.event.type !== 'NETWORK') return false;
  const payload = record.event.payload;
  if (payloadString(payload, ['failureType', 'errorType', 'error'])) return true;
  const status = payloadNumber(payload, ['statusCode', 'status']);
  return status !== null && (status === 0 || status >= 400);
}

export function isNetworkSlow(record: DebugEventRecord): boolean {
  if (record.event.type !== 'NETWORK') return false;
  const duration = payloadNumber(record.event.payload, ['durationMs', 'durationMillis']);
  return duration !== null && duration >= SLOW_NETWORK_MS;
}

export function isNetworkFailureOrSlow(record: DebugEventRecord): boolean {
  return isNetworkFailure(record) || isNetworkSlow(record);
}

/** Failed or slow events from a scanned list, newest first, capped. */
export function filterNetworkFailures(
  events: DebugEventRecord[],
  limit: number = DEFAULT_NETWORK_FAILURE_LIMIT,
): DebugEventRecord[] {
  if (!Number.isSafeInteger(limit) || limit < 1) {
    throw new Error('limit must be a whole number of 1 or more.');
  }
  return events
    .filter(isNetworkFailureOrSlow)
    .sort((a, b) => b.receiveSequence - a.receiveSequence)
    .slice(0, limit);
}

/**
 * First list_events request for a network failure scan. The scan covers a
 * recent window ending at the newest stored event, sized from the limit
 * so sparse failures still surface, capped so one tool call stays cheap.
 */
export function networkFailureScanWindow(limit: number): number {
  if (!Number.isSafeInteger(limit) || limit < 1) {
    throw new Error('limit must be a whole number of 1 or more.');
  }
  return Math.min(1000, Math.max(200, limit * 25));
}

export function networkFailuresListParams(
  params: ListNetworkFailuresParams,
  newestReceiveSequence: number | null,
): ListEventsParams {
  const limit = params.limit ?? DEFAULT_NETWORK_FAILURE_LIMIT;
  const window = networkFailureScanWindow(limit);
  const clean = cleanPackageParams(params.packageName);
  return {
    afterSequence: newestReceiveSequence === null
      ? 0
      : Math.max(0, newestReceiveSequence - window),
    limit: 100,
    ...(clean.packageName ? { packageName: clean.packageName as string } : {}),
    type: 'NETWORK',
  };
}

function normalizeListResult(data: any): ListEventsResult {
  if (!Array.isArray(data.events) || typeof data.hasMore !== 'boolean') {
    throw new Error('Unexpected debug event list response from the phone.');
  }
  if (data.nextCursor !== undefined && data.nextCursor !== null && typeof data.nextCursor !== 'number') {
    throw new Error('Unexpected debug event list response from the phone.');
  }
  const events = data.events.map(validateEventRecord);
  return {
    ...data,
    events,
    nextCursor: data.nextCursor === undefined
      ? (events.length ? events[events.length - 1].receiveSequence : null)
      : data.nextCursor,
    hasMore: data.hasMore
  } as ListEventsResult;
}

export function buildTranscript(parts: {
  clientName: string;
  clientPublicKey: string;
  clientNonce: string;
  phonePublicKey: string;
  phoneNonce: string;
  sessionId: string;
}): string {
  return [
    DEBUG_VERSION,
    parts.clientName,
    parts.clientPublicKey,
    parts.clientNonce,
    parts.phonePublicKey,
    parts.phoneNonce,
    parts.sessionId,
  ].join('|');
}

export function proofFor(secret: Buffer, role: DebugDirection, transcript: string): string {
  if (secret.length !== 20) throw new Error('Automatic pairing secret must be 20 bytes.');
  return createHmac('sha256', secret).update(role + '|' + transcript, 'utf8').digest('base64');
}

export function verifyProof(secret: Buffer, role: DebugDirection, transcript: string, proof: unknown): boolean {
  if (typeof proof !== 'string' || !proof) return false;
  const expected = Buffer.from(proofFor(secret, role, transcript), 'base64');
  let actual: Buffer;
  try {
    actual = Buffer.from(proof, 'base64');
  } catch {
    return false;
  }
  // Reject non canonical base64 too, so the proof bytes are exactly what was sent.
  if (actual.toString('base64') !== proof) return false;
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function deriveSessionKeys(
  sharedSecret: Buffer,
  clientNonce: Buffer,
  phoneNonce: Buffer,
  sessionId: string,
): { clientToPhone: Buffer; phoneToClient: Buffer } {
  const material = Buffer.from(
    hkdfSync(
      'sha256',
      sharedSecret,
      Buffer.concat([clientNonce, phoneNonce]),
      Buffer.from('DroidBridge debug v1|' + sessionId, 'utf8'),
      64,
    ),
  );
  return {
    clientToPhone: material.subarray(0, 32),
    phoneToClient: material.subarray(32, 64),
  };
}

export function frameNonce(direction: DebugDirection, sequence: number): Buffer {
  if (!Number.isSafeInteger(sequence) || sequence < 1) throw new Error('Invalid debug frame sequence.');
  const nonce = Buffer.alloc(12);
  nonce.write(direction === 'client' ? 'CLNT' : 'PHON', 0, 'ascii');
  nonce.writeBigUInt64BE(BigInt(sequence), 4);
  return nonce;
}

export function frameAad(sessionId: string, direction: DebugDirection, sequence: number): string {
  return DEBUG_VERSION + '|' + sessionId + '|' + direction + '|' + sequence;
}

/** Raw AES 256 GCM. Returns ciphertext and tag separately. Used by the fixed test vector. */
export function encryptRaw(
  key: Buffer,
  nonce: Buffer,
  aad: string,
  plaintext: Buffer | string,
): { ciphertext: Buffer; tag: Buffer } {
  const cipher = createCipheriv('aes-256-gcm', key, nonce, { authTagLength: 16 });
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const ciphertext = Buffer.concat([
    cipher.update(typeof plaintext === 'string' ? Buffer.from(plaintext, 'utf8') : plaintext),
    cipher.final(),
  ]);
  return { ciphertext, tag: cipher.getAuthTag() };
}

export function decryptRaw(key: Buffer, nonce: Buffer, aad: string, ciphertext: Buffer, tag: Buffer): Buffer {
  const decipher = createDecipheriv('aes-256-gcm', key, nonce, { authTagLength: 16 });
  decipher.setAAD(Buffer.from(aad, 'utf8'));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

export function encryptFrame(
  key: Buffer,
  sessionId: string,
  direction: DebugDirection,
  sequence: number,
  plaintext: string,
): DebugFrame {
  const { ciphertext, tag } = encryptRaw(
    key,
    frameNonce(direction, sequence),
    frameAad(sessionId, direction, sequence),
    plaintext,
  );
  return {
    version: DEBUG_VERSION,
    sessionId,
    sequence,
    ciphertext: Buffer.concat([ciphertext, tag]).toString('base64'),
  };
}

export function decryptFrame(
  key: Buffer,
  sessionId: string,
  direction: DebugDirection,
  frame: unknown,
): string {
  if (!frame || typeof frame !== 'object') throw new Error('Invalid debug frame from the phone.');
  const f = frame as Partial<DebugFrame>;
  if (f.version !== DEBUG_VERSION) throw new Error('Unsupported debug protocol version from the phone.');
  if (f.sessionId !== sessionId) throw new Error('Debug frame session mismatch.');
  if (!Number.isSafeInteger(f.sequence) || (f.sequence as number) < 1) {
    throw new Error('Invalid debug frame sequence from the phone.');
  }
  if (typeof f.ciphertext !== 'string' || !f.ciphertext) throw new Error('Invalid debug frame from the phone.');
  const combined = Buffer.from(f.ciphertext, 'base64');
  if (combined.length <= 16 || combined.toString('base64') !== f.ciphertext) {
    throw new Error('Invalid debug frame from the phone.');
  }
  const sequence = f.sequence as number;
  try {
    return decryptRaw(
      key,
      frameNonce(direction, sequence),
      frameAad(sessionId, direction, sequence),
      combined.subarray(0, combined.length - 16),
      combined.subarray(combined.length - 16),
    ).toString('utf8');
  } catch {
    throw new Error('Debug frame failed its integrity check. Session dropped.');
  }
}

/** Rejects replayed or non increasing sequences in one direction. */
export class SequenceGuard {
  private last = 0;

  check(sequence: number): void {
    if (!Number.isSafeInteger(sequence) || sequence < 1 || sequence <= this.last) {
      throw new Error('Replayed or out of order debug frame. Session dropped.');
    }
  }

  accept(sequence: number): void {
    this.check(sequence);
    this.last = sequence;
  }

  get lastAccepted(): number {
    return this.last;
  }
}

/** expiresAt may arrive as epoch milliseconds, epoch seconds, or an ISO string. */
export function parseExpiresAt(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return value < 1e12 ? value * 1000 : value;
  }
  if (typeof value === 'string' && value) {
    const numeric = Number(value);
    if (Number.isFinite(numeric) && numeric > 0) return numeric < 1e12 ? numeric * 1000 : numeric;
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

interface Session {
  sessionId: string;
  expiresAtMs: number | null;
  clientToPhone: Buffer;
  phoneToClient: Buffer;
  clientSequence: number;
  phoneGuard: SequenceGuard;
  host: string;
  port: number;
  token: string;
  setupKey: Buffer;
}

export interface DebugTarget {
  host: string;
  port: number;
  token: string;
  setupKey: Buffer;
}

export class DebugChannelClient {
  private session: Session | null = null;

  constructor(private readonly clientName: string = 'opencode-mcp') {}

  dropSession(): void {
    if (this.session) {
      this.session.clientToPhone.fill(0);
      this.session.phoneToClient.fill(0);
      this.session = null;
    }
  }

  private async post(target: DebugTarget, path: string, body: unknown): Promise<any> {
    const res = await fetch('http://' + target.host + ':' + target.port + path, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + target.token,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10000),
      redirect: 'error',
    });
    const data: any = await res.json().catch(() => ({}));
    if (!res.ok || data?.ok === false) {
      throw new Error(
        typeof data?.error === 'string' && data.error ? data.error : 'Debug channel request failed (HTTP ' + res.status + ').',
      );
    }
    return data;
  }

  private async handshake(target: DebugTarget): Promise<Session> {
    if (!target.setupKey || target.setupKey.length !== 20) {
      throw new Error(
        'Automatic pairing setup is required for the debug channel. A manual code is not enough. Run start_auto_pair first.',
      );
    }
    const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const clientPublicKey = keys.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
    const clientNonce = randomBytes(32);
    const clientNonceB64 = clientNonce.toString('base64');

    const start = await this.post(target, '/debug/handshake/start', {
      version: DEBUG_VERSION,
      clientName: this.clientName,
      publicKey: clientPublicKey,
      nonce: clientNonceB64,
    });
    if (
      start?.version !== DEBUG_VERSION ||
      typeof start.sessionId !== 'string' ||
      !start.sessionId ||
      typeof start.publicKey !== 'string' ||
      typeof start.nonce !== 'string'
    ) {
      throw new Error('Invalid debug handshake response from the phone. Update the phone app and try again.');
    }
    const phoneNonce = Buffer.from(start.nonce, 'base64');
    if (phoneNonce.length !== 32 || phoneNonce.toString('base64') !== start.nonce) {
      throw new Error('Invalid debug handshake nonce from the phone.');
    }
    const transcript = buildTranscript({
      clientName: this.clientName,
      clientPublicKey,
      clientNonce: clientNonceB64,
      phonePublicKey: start.publicKey,
      phoneNonce: start.nonce,
      sessionId: start.sessionId,
    });
    if (!verifyProof(target.setupKey, 'phone', transcript, start.proof)) {
      throw new Error('Phone proof mismatch for the debug channel. Check the phone and pairing, then try again.');
    }

    let sharedSecret: Buffer;
    try {
      const phonePublicKey = createPublicKey({
        key: Buffer.from(start.publicKey, 'base64'),
        format: 'der',
        type: 'spki',
      });
      if (phonePublicKey.asymmetricKeyType !== 'ec' || phonePublicKey.asymmetricKeyDetails?.namedCurve !== 'prime256v1') {
        throw new Error('wrong curve');
      }
      sharedSecret = diffieHellman({ privateKey: keys.privateKey, publicKey: phonePublicKey });
    } catch {
      throw new Error('Invalid debug public key from the phone.');
    }
    const derived = deriveSessionKeys(sharedSecret, clientNonce, phoneNonce, start.sessionId);
    sharedSecret.fill(0);

    const finish = await this.post(target, '/debug/handshake/finish', {
      sessionId: start.sessionId,
      proof: proofFor(target.setupKey, 'client', transcript),
    });
    if (finish?.sessionId !== start.sessionId) {
      derived.clientToPhone.fill(0);
      derived.phoneToClient.fill(0);
      throw new Error('Invalid debug handshake finish response from the phone.');
    }
    return {
      sessionId: start.sessionId,
      expiresAtMs: parseExpiresAt(finish.expiresAt ?? start.expiresAt),
      clientToPhone: derived.clientToPhone,
      phoneToClient: derived.phoneToClient,
      clientSequence: 0,
      phoneGuard: new SequenceGuard(),
      host: target.host,
      port: target.port,
      token: target.token,
      setupKey: Buffer.from(target.setupKey),
    };
  }

  private sessionUsable(target: DebugTarget): boolean {
    const s = this.session;
    if (!s) return false;
    if (s.host !== target.host || s.port !== target.port || s.token !== target.token) return false;
    if (!s.setupKey.equals(target.setupKey)) return false;
    // Leave a small margin so a session does not expire mid request.
    if (s.expiresAtMs !== null && Date.now() > s.expiresAtMs - 5000) return false;
    return true;
  }

  private async requestOnce(target: DebugTarget, operation: string, params: Record<string, unknown>): Promise<any> {
    if (!this.sessionUsable(target)) {
      this.dropSession();
      this.session = await this.handshake(target);
    }
    const session = this.session as Session;
    const requestId = randomUUID();
    session.clientSequence += 1;
    const frame = encryptFrame(
      session.clientToPhone,
      session.sessionId,
      'client',
      session.clientSequence,
      JSON.stringify({ requestId, operation, params }),
    );
    const responseFrame = await this.post(target, '/debug/request', frame);
    if (!responseFrame || typeof responseFrame !== 'object') {
      throw new Error('Invalid debug response from the phone.');
    }
    // Check the phone sequence before decrypting, record it only after the tag verifies.
    session.phoneGuard.check(responseFrame.sequence);
    const plaintext = decryptFrame(session.phoneToClient, session.sessionId, 'phone', responseFrame);
    session.phoneGuard.accept(responseFrame.sequence);
    let data: any;
    try {
      data = JSON.parse(plaintext);
    } catch {
      throw new Error('Invalid debug response from the phone.');
    }
    if (!data || data.requestId !== requestId || data.operation !== operation) {
      throw new Error('Unexpected debug response from the phone.');
    }
    if (data.ok === false) {
      throw new Error(typeof data.error === 'string' && data.error ? data.error : 'The phone refused the debug request.');
    }
    if (data.ok !== true) {
      throw new Error('Unexpected debug response from the phone.');
    }
    return data;
  }

  /**
   * Every debug operation here is read only, so one retry with a fresh
   * handshake is safe after any failure. The retry never reuses a sequence
   * or a session, and the first error is the one reported.
   */
  private async request<T>(
    target: DebugTarget,
    operation: string,
    params: Record<string, unknown>,
    normalize: (data: any) => T,
  ): Promise<T> {
    try {
      return normalize(await this.requestOnce(target, operation, params));
    } catch (firstError) {
      this.dropSession();
      try {
        return normalize(await this.requestOnce(target, operation, params));
      } catch {
        throw firstError instanceof Error ? firstError : new Error(String(firstError));
      }
    }
  }

  async getStatus(target: DebugTarget): Promise<DebugStatus> {
    return this.request(target, 'get_status', {}, normalizeStatus);
  }

  async listEvents(target: DebugTarget, params: ListEventsParams = {}): Promise<ListEventsResult> {
    return this.request(target, 'list_events', cleanListParams(params), normalizeListResult);
  }

  async getEvent(target: DebugTarget, eventId: string): Promise<GetEventResult> {
    if (typeof eventId !== 'string' || !eventId) throw new Error('eventId must not be empty.');
    return this.request(target, 'get_event', { eventId }, data => ({
      ...data,
      event: validateEventRecord(data.event),
    }) as GetEventResult);
  }

  async getLatestCrash(target: DebugTarget, packageName?: string): Promise<GetLatestCrashResult> {
    return this.request(
      target,
      'get_latest_crash',
      cleanPackageParams(packageName),
      data => normalizeLatestEventResult(data, 'crash') as GetLatestCrashResult,
    );
  }

  /** Stage 6. Older phones refuse this operation with their own error. */
  async getLatestFreeze(target: DebugTarget, packageName?: string): Promise<GetLatestFreezeResult> {
    return this.request(
      target,
      'get_latest_freeze',
      cleanPackageParams(packageName),
      data => normalizeLatestEventResult(data, 'freeze') as GetLatestFreezeResult,
    );
  }

  /** Stage 6. Older phones refuse this operation with their own error. */
  async getPerfSummary(
    target: DebugTarget,
    params: GetPerfSummaryParams = {},
  ): Promise<GetPerfSummaryResult> {
    return this.request(
      target,
      'get_perf_summary',
      cleanPerfSummaryParams(params),
      normalizePerfSummaryResult,
    );
  }

  /**
   * Recent failed or slow NETWORK events. There is no channel operation
   * for this in the stage 6 design, so it scans a recent window through
   * list_events with type NETWORK and filters here. Failure means a
   * failure type, status 0, or status 400 and above. Slow means a
   * duration at or above SLOW_NETWORK_MS.
   */
  async listNetworkFailures(
    target: DebugTarget,
    params: ListNetworkFailuresParams = {},
  ): Promise<ListNetworkFailuresResult> {
    const limit = params.limit ?? DEFAULT_NETWORK_FAILURE_LIMIT;
    // Validate before any phone request.
    networkFailureScanWindow(limit);
    cleanPackageParams(params.packageName);
    const status = await this.getStatus(target);
    let pageParams = networkFailuresListParams(params, status.newestReceiveSequence);
    const scanned: DebugEventRecord[] = [];
    const seen = new Set<number>();
    for (let page = 0; page < 20; page++) {
      const result = await this.listEvents(target, pageParams);
      for (const record of result.events) {
        if (!seen.has(record.receiveSequence)) {
          seen.add(record.receiveSequence);
          scanned.push(record);
        }
      }
      if (!result.hasMore || result.nextCursor === null ||
          result.nextCursor <= (pageParams.afterSequence ?? 0)) {
        break;
      }
      pageParams = { ...pageParams, afterSequence: result.nextCursor };
    }
    return {
      ok: true,
      operation: 'list_network_failures',
      events: filterNetworkFailures(scanned, limit),
      scannedNetworkEventCount: scanned.length,
      slowThresholdMs: SLOW_NETWORK_MS,
      note: 'Failed means a failure type, status 0, or status 400 and above. ' +
        'Slow means durationMs at or above ' + SLOW_NETWORK_MS + '. ' +
        'Scanned the most recent stored events window through list_events.',
    };
  }
}
