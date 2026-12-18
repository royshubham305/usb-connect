/**
 * Encrypted debug channel client (protocol version 1), browser side.
 *
 * Wire format, shared with the phone companion:
 * - Public keys are SPKI DER, base64 with padding. Nonces are 32 random bytes, base64.
 * - Proofs are HMAC SHA256 signed with the stored non exportable debug key,
 *   which was imported from the raw 20 byte automatic pairing secret.
 * - Session keys come from ECDH P 256 plus HKDF SHA256.
 * - Frames are AES 256 GCM with a 128 bit tag appended to the ciphertext, base64.
 * There is no plain fallback. Any failure drops the session.
 *
 * Transport is injected so this module stays free of DOM and fetch details.
 * The panel passes a transport that goes through the local server proxy.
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
 * sample plus heap and CPU min, max and average over recent samples, and
 * the workspace parser tolerates flat and nested field shapes. A latest
 * sample record, when present, is validated like any other event record.
 */
export interface GetPerfSummaryResult {
  requestId: string;
  ok: true;
  operation: 'get_perf_summary';
  [key: string]: unknown;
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
    event: data.event === null ? null : validateEventRecord(data.event)
  };
}

function normalizePerfSummaryResult(data: any): GetPerfSummaryResult {
  const result = { ...data } as GetPerfSummaryResult;
  // Validate a latest sample record when the phone sends one, in whichever
  // field it uses. Bare stats shapes pass through for the workspace parser.
  for (const key of ['latestSample', 'latest', 'event', 'sample', 'newestSample']) {
    const value = (data as any)[key];
    if (value && typeof value === 'object' && !Array.isArray(value) && 'receiveSequence' in value) {
      result[key] = value === null ? null : validateEventRecord(value);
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

export type DebugTransport = (path: string, payload: unknown) => Promise<any>;

type Bytes = Uint8Array<ArrayBuffer>;

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function base64ToBytes(value: string): Bytes {
  const binary = atob(value);
  const bytes: Bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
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
    parts.sessionId
  ].join('|');
}

export async function proofWithKey(debugKey: CryptoKey, role: DebugDirection, transcript: string): Promise<string> {
  const signature = await crypto.subtle.sign(
    'HMAC',
    debugKey,
    new TextEncoder().encode(role + '|' + transcript)
  );
  return bytesToBase64(new Uint8Array(signature));
}

/** Verify by signing locally and comparing every byte, with no early exit. */
export async function verifyProofWithKey(
  debugKey: CryptoKey,
  role: DebugDirection,
  transcript: string,
  proof: unknown
): Promise<boolean> {
  if (typeof proof !== 'string' || !proof) return false;
  let actual: Bytes;
  try {
    actual = base64ToBytes(proof);
  } catch {
    return false;
  }
  if (bytesToBase64(actual) !== proof) return false;
  const expected = base64ToBytes(await proofWithKey(debugKey, role, transcript));
  let difference = actual.length ^ expected.length;
  const length = Math.max(actual.length, expected.length);
  for (let i = 0; i < length; i++) {
    difference |= (actual[i] ?? 0) ^ (expected[i] ?? 0);
  }
  return difference === 0;
}

export async function deriveSessionKeyBytes(
  sharedSecret: Bytes,
  clientNonce: Bytes,
  phoneNonce: Bytes,
  sessionId: string
): Promise<Bytes> {
  const salt = new Uint8Array(clientNonce.length + phoneNonce.length);
  salt.set(clientNonce, 0);
  salt.set(phoneNonce, clientNonce.length);
  const baseKey = await crypto.subtle.importKey('raw', sharedSecret, 'HKDF', false, ['deriveBits']);
  const material = await crypto.subtle.deriveBits(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt,
      info: new TextEncoder().encode('DroidBridge debug v1|' + sessionId)
    },
    baseKey,
    512
  );
  return new Uint8Array(material);
}

export async function deriveSessionKeys(
  sharedSecret: Bytes,
  clientNonce: Bytes,
  phoneNonce: Bytes,
  sessionId: string
): Promise<{ clientToPhone: CryptoKey; phoneToClient: CryptoKey }> {
  const material = await deriveSessionKeyBytes(sharedSecret, clientNonce, phoneNonce, sessionId);
  try {
    const [clientToPhone, phoneToClient] = await Promise.all([
      crypto.subtle.importKey('raw', material.subarray(0, 32), { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']),
      crypto.subtle.importKey('raw', material.subarray(32, 64), { name: 'AES-GCM' }, false, ['encrypt', 'decrypt'])
    ]);
    return { clientToPhone, phoneToClient };
  } finally {
    material.fill(0);
  }
}

export function frameNonce(direction: DebugDirection, sequence: number): Bytes {
  if (!Number.isSafeInteger(sequence) || sequence < 1) throw new Error('Invalid debug frame sequence.');
  const nonce: Bytes = new Uint8Array(12);
  nonce.set(new TextEncoder().encode(direction === 'client' ? 'CLNT' : 'PHON'), 0);
  new DataView(nonce.buffer).setBigUint64(4, BigInt(sequence), false);
  return nonce;
}

export function frameAad(sessionId: string, direction: DebugDirection, sequence: number): string {
  return DEBUG_VERSION + '|' + sessionId + '|' + direction + '|' + sequence;
}

/** Raw AES 256 GCM. WebCrypto returns ciphertext with the 128 bit tag appended. */
export async function encryptRaw(
  key: CryptoKey,
  nonce: Bytes,
  aad: string,
  plaintext: Bytes | string
): Promise<Bytes> {
  const data = typeof plaintext === 'string' ? new TextEncoder().encode(plaintext) : plaintext;
  const result = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: nonce, additionalData: new TextEncoder().encode(aad), tagLength: 128 },
    key,
    data
  );
  return new Uint8Array(result);
}

export async function decryptRaw(
  key: CryptoKey,
  nonce: Bytes,
  aad: string,
  ciphertextWithTag: Bytes
): Promise<Bytes> {
  const result = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: nonce, additionalData: new TextEncoder().encode(aad), tagLength: 128 },
    key,
    ciphertextWithTag
  );
  return new Uint8Array(result);
}

export async function encryptFrame(
  key: CryptoKey,
  sessionId: string,
  direction: DebugDirection,
  sequence: number,
  plaintext: string
): Promise<DebugFrame> {
  const combined = await encryptRaw(
    key,
    frameNonce(direction, sequence),
    frameAad(sessionId, direction, sequence),
    plaintext
  );
  return { version: DEBUG_VERSION, sessionId, sequence, ciphertext: bytesToBase64(combined) };
}

export async function decryptFrame(
  key: CryptoKey,
  sessionId: string,
  direction: DebugDirection,
  frame: unknown
): Promise<string> {
  if (!frame || typeof frame !== 'object') throw new Error('Invalid debug frame from the phone.');
  const f = frame as Partial<DebugFrame>;
  if (f.version !== DEBUG_VERSION) throw new Error('Unsupported debug protocol version from the phone.');
  if (f.sessionId !== sessionId) throw new Error('Debug frame session mismatch.');
  if (!Number.isSafeInteger(f.sequence) || (f.sequence as number) < 1) {
    throw new Error('Invalid debug frame sequence from the phone.');
  }
  if (typeof f.ciphertext !== 'string' || !f.ciphertext) throw new Error('Invalid debug frame from the phone.');
  let combined: Bytes;
  try {
    combined = base64ToBytes(f.ciphertext);
  } catch {
    throw new Error('Invalid debug frame from the phone.');
  }
  if (combined.length <= 16 || bytesToBase64(combined) !== f.ciphertext) {
    throw new Error('Invalid debug frame from the phone.');
  }
  try {
    const plaintext = await decryptRaw(
      key,
      frameNonce(direction, f.sequence as number),
      frameAad(sessionId, direction, f.sequence as number),
      combined
    );
    return new TextDecoder().decode(plaintext);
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
  clientToPhone: CryptoKey;
  phoneToClient: CryptoKey;
  clientSequence: number;
  phoneGuard: SequenceGuard;
}

export class DebugChannelClient {
  private session: Session | null = null;
  private readonly clientName: string;
  private readonly debugKey: CryptoKey;
  private readonly transport: DebugTransport;

  constructor(clientName: string, debugKey: CryptoKey, transport: DebugTransport) {
    this.clientName = clientName;
    this.debugKey = debugKey;
    this.transport = transport;
  }

  dropSession(): void {
    this.session = null;
  }

  private async handshake(): Promise<Session> {
    const keys = await crypto.subtle.generateKey(
      { name: 'ECDH', namedCurve: 'P-256' },
      false,
      ['deriveBits']
    );
    const clientPublicKey = bytesToBase64(
      new Uint8Array(await crypto.subtle.exportKey('spki', keys.publicKey))
    );
    const clientNonce = crypto.getRandomValues(new Uint8Array(32));
    const clientNonceB64 = bytesToBase64(clientNonce);

    const start = await this.transport('/api/debug/handshake/start', {
      version: DEBUG_VERSION,
      clientName: this.clientName,
      publicKey: clientPublicKey,
      nonce: clientNonceB64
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
    let phoneNonce: Bytes;
    try {
      phoneNonce = base64ToBytes(start.nonce);
    } catch {
      throw new Error('Invalid debug handshake nonce from the phone.');
    }
    if (phoneNonce.length !== 32 || bytesToBase64(phoneNonce) !== start.nonce) {
      throw new Error('Invalid debug handshake nonce from the phone.');
    }
    const transcript = buildTranscript({
      clientName: this.clientName,
      clientPublicKey,
      clientNonce: clientNonceB64,
      phonePublicKey: start.publicKey,
      phoneNonce: start.nonce,
      sessionId: start.sessionId
    });
    if (!await verifyProofWithKey(this.debugKey, 'phone', transcript, start.proof)) {
      throw new Error('Phone proof mismatch for the debug channel. Check the phone and pairing, then try again.');
    }

    let sharedSecret: Bytes;
    try {
      const phonePublicKey = await crypto.subtle.importKey(
        'spki',
        base64ToBytes(start.publicKey),
        { name: 'ECDH', namedCurve: 'P-256' },
        false,
        []
      );
      sharedSecret = new Uint8Array(
        await crypto.subtle.deriveBits({ name: 'ECDH', public: phonePublicKey }, keys.privateKey, 256)
      );
    } catch {
      throw new Error('Invalid debug public key from the phone.');
    }
    const derived = await deriveSessionKeys(sharedSecret, clientNonce, phoneNonce, start.sessionId);
    sharedSecret.fill(0);

    const finish = await this.transport('/api/debug/handshake/finish', {
      sessionId: start.sessionId,
      proof: await proofWithKey(this.debugKey, 'client', transcript)
    });
    if (finish?.sessionId !== start.sessionId) {
      throw new Error('Invalid debug handshake finish response from the phone.');
    }
    return {
      sessionId: start.sessionId,
      expiresAtMs: parseExpiresAt(finish.expiresAt ?? start.expiresAt),
      clientToPhone: derived.clientToPhone,
      phoneToClient: derived.phoneToClient,
      clientSequence: 0,
      phoneGuard: new SequenceGuard()
    };
  }

  private async requestOnce(operation: string, params: Record<string, unknown>): Promise<any> {
    if (!this.session || (this.session.expiresAtMs !== null && Date.now() > this.session.expiresAtMs - 5000)) {
      this.dropSession();
      this.session = await this.handshake();
    }
    const session = this.session;
    const requestId = crypto.randomUUID();
    session.clientSequence += 1;
    const frame = await encryptFrame(
      session.clientToPhone,
      session.sessionId,
      'client',
      session.clientSequence,
      JSON.stringify({ requestId, operation, params })
    );
    const responseFrame = await this.transport('/api/debug/request', frame);
    if (!responseFrame || typeof responseFrame !== 'object') {
      throw new Error('Invalid debug response from the phone.');
    }
    session.phoneGuard.check(responseFrame.sequence);
    const plaintext = await decryptFrame(session.phoneToClient, session.sessionId, 'phone', responseFrame);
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
    operation: string,
    params: Record<string, unknown>,
    normalize: (data: any) => T
  ): Promise<T> {
    try {
      return normalize(await this.requestOnce(operation, params));
    } catch (firstError) {
      this.dropSession();
      try {
        return normalize(await this.requestOnce(operation, params));
      } catch {
        throw firstError instanceof Error ? firstError : new Error(String(firstError));
      }
    }
  }

  async getStatus(): Promise<DebugStatus> {
    return this.request('get_status', {}, normalizeStatus);
  }

  async listEvents(params: ListEventsParams = {}): Promise<ListEventsResult> {
    return this.request('list_events', cleanListParams(params), normalizeListResult);
  }

  async getEvent(eventId: string): Promise<GetEventResult> {
    if (typeof eventId !== 'string' || !eventId) throw new Error('eventId must not be empty.');
    return this.request('get_event', { eventId }, data => ({
      ...data,
      event: validateEventRecord(data.event)
    }) as GetEventResult);
  }

  async getLatestCrash(packageName?: string): Promise<GetLatestCrashResult> {
    return this.request(
      'get_latest_crash',
      cleanPackageParams(packageName),
      data => normalizeLatestEventResult(data, 'crash') as GetLatestCrashResult
    );
  }

  /** Stage 6. Older phones refuse this operation; callers fall back to loaded events. */
  async getLatestFreeze(packageName?: string): Promise<GetLatestFreezeResult> {
    return this.request(
      'get_latest_freeze',
      cleanPackageParams(packageName),
      data => normalizeLatestEventResult(data, 'freeze') as GetLatestFreezeResult
    );
  }

  /** Stage 6. Older phones refuse this operation; callers fall back to loaded events. */
  async getPerfSummary(params: GetPerfSummaryParams = {}): Promise<GetPerfSummaryResult> {
    return this.request(
      'get_perf_summary',
      cleanPerfSummaryParams(params),
      normalizePerfSummaryResult
    );
  }
}
