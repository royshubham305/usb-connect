import type {
  DebugEventRecord,
  DebugStatus,
  GetLatestCrashResult,
  GetLatestFreezeResult,
  GetPerfSummaryParams,
  GetPerfSummaryResult,
  ListEventsParams,
  ListEventsResult,
  ListNetworkFailuresParams,
  ListNetworkFailuresResult,
} from './debugChannel.js';

/**
 * Stage 7 agent loop helpers, composed in the MCP server from the existing
 * encrypted debug channel operations. No channel operation changes here.
 *
 * Marker rule: record newestReceiveSequence before a test, then wait only
 * for events after that marker, so an old crash never counts as a new
 * failure. Every wait and snapshot reply carries newestReceiveSequence.
 *
 * The channel is an interface so tests can drive these helpers with a fake
 * channel. Calls stay sequential on purpose. The real channel client
 * numbers its frames, and parallel calls could send them out of order.
 */
export interface AgentLoopChannel {
  getStatus(): Promise<DebugStatus>;
  listEvents(params: ListEventsParams): Promise<ListEventsResult>;
  getLatestCrash(packageName?: string): Promise<GetLatestCrashResult>;
  getLatestFreeze(packageName?: string): Promise<GetLatestFreezeResult>;
  getPerfSummary(params: GetPerfSummaryParams): Promise<GetPerfSummaryResult>;
  listNetworkFailures(params: ListNetworkFailuresParams): Promise<ListNetworkFailuresResult>;
}

export const MAX_WAIT_TIMEOUT_SECONDS = 120;
export const DEFAULT_WAIT_TIMEOUT_SECONDS = 60;
export const WAIT_POLL_INTERVAL_MS = 2000;
export const MAX_RECENT_LIMIT = 50;
export const DEFAULT_RECENT_LIMIT = 20;
export const SNAPSHOT_STACK_TRACE_CAP_CHARS = 4000;
export const SNAPSHOT_RECENT_LIMIT = 10;
export const SNAPSHOT_NETWORK_FAILURE_LIMIT = 5;

const PAGE_LIMIT = 100;
const MAX_WAIT_PAGES_PER_POLL = 50;
const MAX_RECENT_PAGES = 60;

/** Android package name, for example com.example.app. */
export const PACKAGE_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/;

export function assertValidPackageName(packageName: string): string {
  if (
    typeof packageName !== 'string' ||
    packageName.length > 255 ||
    !PACKAGE_NAME_PATTERN.test(packageName)
  ) {
    throw new Error(
      'packageName must be an Android package name like com.example.app, got: ' + String(packageName),
    );
  }
  return packageName;
}

/**
 * Marker from a companion launch reply. The companion route returns
 * newestReceiveSequence. A few other field names are accepted so an older
 * or newer phone still gives a usable marker. Null when none is present.
 */
export function markerFromLaunchReply(reply: unknown): number | null {
  if (!reply || typeof reply !== 'object') return null;
  const data = reply as Record<string, unknown>;
  for (const key of ['newestReceiveSequence', 'markerSequence', 'receiveSequence', 'sequence']) {
    const value = data[key];
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return value;
  }
  return null;
}

function countsFromStatus(status: DebugStatus): Record<string, number | null> {
  return {
    storedEventCount: status.storedEventCount,
    droppedEventCount: status.droppedEventCount,
    crashCount: status.crashCount,
    freezeCount: status.freezeCount,
    networkFailureCount: status.networkFailureCount,
    approvedAppCount: status.approvedAppCount,
    pendingAppCount: status.pendingAppCount,
  };
}

function normalizeTypes(types: string[]): string[] {
  if (!Array.isArray(types) || types.length === 0) {
    throw new Error('types must list at least one event type, for example ["CRASH", "FREEZE"].');
  }
  const clean: string[] = [];
  for (const type of types) {
    if (typeof type !== 'string' || !type.trim()) {
      throw new Error('types must list at least one event type, for example ["CRASH", "FREEZE"].');
    }
    const upper = type.trim().toUpperCase();
    if (!clean.includes(upper)) clean.push(upper);
  }
  return clean;
}

function matchesType(record: DebugEventRecord, types: string[]): boolean {
  return types.includes(record.event.type.toUpperCase());
}

export interface WaitForDebugEventParams {
  types: string[];
  packageName?: string;
  /**
   * Marker. Only events received after this sequence count. When omitted,
   * the current newest sequence from debug status becomes the marker, so
   * only events that arrive from now on can match.
   */
  afterSequence?: number;
  /** Capped at 120. Default 60. */
  timeoutSeconds?: number;
}

export interface WaitForDebugEventOptions {
  pollIntervalMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export interface WaitForDebugEventResult {
  found: boolean;
  event: DebugEventRecord | null;
  types: string[];
  packageName: string | null;
  /** The marker this wait used. Only events after it counted. */
  afterSequence: number;
  /** True when afterSequence came from debug status because none was given. */
  markerFromStatus: boolean;
  newestReceiveSequence: number | null;
  counts: Record<string, number | null> | null;
  timeoutSeconds: number;
  waitedMs: number;
  note: string;
}

const defaultSleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

/**
 * Poll list_events after the marker until a matching event arrives or the
 * timeout passes. Never hangs forever. The scan cursor only moves forward,
 * so each poll reads new events, and a match is the earliest matching event
 * after the marker. Package filtering happens on the phone. Type filtering
 * happens here because one wait can watch several types.
 */
export async function waitForDebugEvent(
  channel: AgentLoopChannel,
  params: WaitForDebugEventParams,
  options: WaitForDebugEventOptions = {},
): Promise<WaitForDebugEventResult> {
  const types = normalizeTypes(params.types);
  const packageName = params.packageName === undefined
    ? undefined
    : assertValidPackageName(params.packageName);
  const timeoutSeconds = params.timeoutSeconds ?? DEFAULT_WAIT_TIMEOUT_SECONDS;
  if (
    typeof timeoutSeconds !== 'number' ||
    !Number.isFinite(timeoutSeconds) ||
    timeoutSeconds <= 0 ||
    timeoutSeconds > MAX_WAIT_TIMEOUT_SECONDS
  ) {
    throw new Error('timeoutSeconds must be more than 0 and at most ' + MAX_WAIT_TIMEOUT_SECONDS + '.');
  }
  if (
    params.afterSequence !== undefined &&
    (!Number.isSafeInteger(params.afterSequence) || params.afterSequence < 0)
  ) {
    throw new Error('afterSequence must be a whole number of 0 or more.');
  }

  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? defaultSleep;
  const pollIntervalMs = options.pollIntervalMs ?? WAIT_POLL_INTERVAL_MS;
  const startedAt = now();
  const deadline = startedAt + timeoutSeconds * 1000;

  let marker = params.afterSequence;
  let markerFromStatus = false;
  if (marker === undefined) {
    const status = await channel.getStatus();
    marker = status.newestReceiveSequence ?? 0;
    markerFromStatus = true;
  }

  let cursor = marker;
  let newestSeen: number | null = null;

  for (;;) {
    for (let page = 0; page < MAX_WAIT_PAGES_PER_POLL; page++) {
      const result = await channel.listEvents({
        afterSequence: cursor,
        limit: PAGE_LIMIT,
        ...(packageName ? { packageName } : {}),
      });
      for (const record of result.events) {
        if (newestSeen === null || record.receiveSequence > newestSeen) {
          newestSeen = record.receiveSequence;
        }
        if (record.receiveSequence > marker && matchesType(record, types)) {
          // One status read gives the true newest sequence and counts. If
          // it fails, the found event still stands on its own.
          let newestReceiveSequence: number | null = record.receiveSequence;
          let counts: Record<string, number | null> | null = null;
          try {
            const status = await channel.getStatus();
            newestReceiveSequence = status.newestReceiveSequence ?? newestReceiveSequence;
            counts = countsFromStatus(status);
          } catch {
            // Keep the event. The note below stays true either way.
          }
          return {
            found: true,
            event: record,
            types,
            packageName: packageName ?? null,
            afterSequence: marker,
            markerFromStatus,
            newestReceiveSequence,
            counts,
            timeoutSeconds,
            waitedMs: Math.max(0, now() - startedAt),
            note: 'Matching event received after the marker. Record newestReceiveSequence ' +
              'as the marker before the next test.',
          };
        }
      }
      const nextCursor = result.nextCursor;
      if (!result.hasMore || nextCursor === null || nextCursor <= cursor) break;
      cursor = nextCursor;
    }

    const remainingMs = deadline - now();
    if (remainingMs <= 0) break;
    await sleep(Math.min(pollIntervalMs, remainingMs));
  }

  const status = await channel.getStatus();
  return {
    found: false,
    event: null,
    types,
    packageName: packageName ?? null,
    afterSequence: marker,
    markerFromStatus,
    newestReceiveSequence: status.newestReceiveSequence ?? newestSeen,
    counts: countsFromStatus(status),
    timeoutSeconds,
    waitedMs: Math.max(0, now() - startedAt),
    note: 'No matching event arrived after the marker within ' + timeoutSeconds +
      ' seconds. That is no event in this window, not proof the problem is gone for good.',
  };
}

export interface ListRecentDebugEventsParams {
  /** Default 20, capped at 50. */
  limit?: number;
  packageName?: string;
  type?: string;
}

export interface ListRecentDebugEventsResult {
  events: DebugEventRecord[];
  count: number;
  limit: number;
  packageName: string | null;
  type: string | null;
  newestReceiveSequence: number | null;
  /** Oldest sequence the scan reached. Events before it were not read. */
  scannedFromSequence: number;
  /** True when the scan stopped at its page cap and older matches may exist. */
  scanTruncated: boolean;
  note: string;
}

/**
 * Newest events first. list_events only pages forward from a sequence, so
 * this starts in a recent window ending at the newest stored event and
 * widens the window backwards while matches are still short of the limit.
 * Filtered scans start wider because matches can be sparse. Package
 * filtering happens on the phone, type filtering here so case never hides
 * an event. A page cap keeps one call cheap, and scanTruncated says plainly
 * when that cap stopped the scan.
 */
export async function listRecentDebugEvents(
  channel: AgentLoopChannel,
  params: ListRecentDebugEventsParams = {},
  knownStatus?: DebugStatus,
): Promise<ListRecentDebugEventsResult> {
  const rawLimit = params.limit ?? DEFAULT_RECENT_LIMIT;
  if (!Number.isSafeInteger(rawLimit) || rawLimit < 1) {
    throw new Error('limit must be a whole number of 1 or more.');
  }
  const limit = Math.min(rawLimit, MAX_RECENT_LIMIT);
  const packageName = params.packageName === undefined
    ? undefined
    : assertValidPackageName(params.packageName);
  const type = params.type === undefined ? undefined : normalizeTypes([params.type])[0];

  const status = knownStatus ?? (await channel.getStatus());
  const newest = status.newestReceiveSequence;

  let pagesUsed = 0;
  let scanTruncated = false;

  // Read one forward range, from afterSequence up to but not including
  // beforeSequence when given. Returns matching records oldest first.
  async function scanRange(
    afterSequence: number,
    beforeSequence: number | null,
  ): Promise<DebugEventRecord[]> {
    const matches: DebugEventRecord[] = [];
    let cursor = afterSequence;
    for (;;) {
      if (pagesUsed >= MAX_RECENT_PAGES) {
        scanTruncated = true;
        break;
      }
      pagesUsed += 1;
      const result = await channel.listEvents({
        afterSequence: cursor,
        limit: PAGE_LIMIT,
        ...(packageName ? { packageName } : {}),
      });
      let reachedBoundary = false;
      for (const record of result.events) {
        if (beforeSequence !== null && record.receiveSequence >= beforeSequence) {
          reachedBoundary = true;
          break;
        }
        if (!type || matchesType(record, [type])) matches.push(record);
      }
      if (reachedBoundary) break;
      const nextCursor = result.nextCursor;
      if (!result.hasMore || nextCursor === null || nextCursor <= cursor) break;
      cursor = nextCursor;
    }
    return matches;
  }

  const filtered = packageName !== undefined || type !== undefined;
  let window = filtered ? Math.max(500, limit * 25) : Math.max(100, limit * 5);
  let start = newest === null ? 0 : Math.max(0, newest - window);
  let matches = await scanRange(start, null);

  while (matches.length < limit && start > 0 && !scanTruncated) {
    window *= 2;
    const earlierStart = Math.max(0, start - window);
    const earlier = await scanRange(earlierStart, start);
    matches = earlier.concat(matches);
    start = earlierStart;
  }

  const events = matches
    .slice()
    .sort((a, b) => b.receiveSequence - a.receiveSequence)
    .slice(0, limit);
  const newestSeen = matches.length
    ? Math.max(...matches.map(record => record.receiveSequence))
    : null;

  return {
    events,
    count: events.length,
    limit,
    packageName: packageName ?? null,
    type: type ?? null,
    newestReceiveSequence: newest ?? newestSeen,
    scannedFromSequence: start,
    scanTruncated,
    note: scanTruncated
      ? 'Newest first. The scan hit its page cap, so older matching events may exist beyond scannedFromSequence.'
      : 'Newest first. Use list_debug_events for full history paging from the oldest event.',
  };
}

/**
 * Cap long strings, stack traces first of all, so one crash cannot flood
 * the agent context. Returns the trimmed value plus the field paths that
 * were cut. The full text stays on the phone for get_latest_crash and
 * get_latest_freeze.
 */
export function trimLongStrings(
  value: unknown,
  capChars: number = SNAPSHOT_STACK_TRACE_CAP_CHARS,
  path = '',
  depth = 0,
): { value: unknown; truncatedFields: string[] } {
  if (typeof value === 'string') {
    if (value.length <= capChars) return { value, truncatedFields: [] };
    return {
      value: value.slice(0, capChars) +
        '\n[truncated at ' + capChars + ' of ' + value.length + ' characters]',
      truncatedFields: [path || 'value'],
    };
  }
  if (depth >= 8 || !value || typeof value !== 'object') {
    return { value, truncatedFields: [] };
  }
  if (Array.isArray(value)) {
    const truncatedFields: string[] = [];
    const items = value.map((item, index) => {
      const trimmed = trimLongStrings(item, capChars, path + '[' + index + ']', depth + 1);
      truncatedFields.push(...trimmed.truncatedFields);
      return trimmed.value;
    });
    return { value: items, truncatedFields };
  }
  const truncatedFields: string[] = [];
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    const trimmed = trimLongStrings(item, capChars, path ? path + '.' + key : key, depth + 1);
    truncatedFields.push(...trimmed.truncatedFields);
    out[key] = trimmed.value;
  }
  return { value: out, truncatedFields };
}

export type TrimmedEventRecord = DebugEventRecord & {
  truncated?: true;
  truncatedFields?: string[];
};

export function trimEventRecord(
  record: DebugEventRecord,
  capChars: number = SNAPSHOT_STACK_TRACE_CAP_CHARS,
): TrimmedEventRecord {
  const trimmed = trimLongStrings(record.event.payload, capChars, 'payload');
  if (trimmed.truncatedFields.length === 0) return record;
  return {
    ...record,
    event: { ...record.event, payload: trimmed.value as Record<string, unknown> },
    truncated: true,
    truncatedFields: trimmed.truncatedFields,
  };
}

export interface DebugSnapshotParams {
  packageName?: string;
}

export interface DebugSnapshotResult {
  packageName: string | null;
  newestReceiveSequence: number | null;
  status: DebugStatus;
  counts: Record<string, number | null>;
  latestCrash: TrimmedEventRecord | null;
  latestCrashError?: string;
  latestFreeze: TrimmedEventRecord | null;
  latestFreezeError?: string;
  perfSummary: Record<string, unknown> | null;
  perfSummaryTruncatedFields?: string[];
  perfSummaryError?: string;
  networkFailures: TrimmedEventRecord[];
  networkFailuresScannedCount?: number;
  networkFailuresError?: string;
  recentEvents: TrimmedEventRecord[];
  recentEventsError?: string;
  stackTraceCapChars: number;
  note: string;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * One call diagnosis picture: status counts, latest crash, latest freeze,
 * perf summary, recent network failures and the newest few events, each
 * trimmed. Optional packageName limits every section to one app. A section
 * an older phone cannot serve, perf and freeze most of all, comes back as
 * an error note field instead of failing the whole snapshot. Status is the
 * one required section, because it carries the marker.
 */
export async function getDebugSnapshot(
  channel: AgentLoopChannel,
  params: DebugSnapshotParams = {},
): Promise<DebugSnapshotResult> {
  const packageName = params.packageName === undefined
    ? undefined
    : assertValidPackageName(params.packageName);

  const status = await channel.getStatus();
  const snapshot: DebugSnapshotResult = {
    packageName: packageName ?? null,
    newestReceiveSequence: status.newestReceiveSequence,
    status,
    counts: countsFromStatus(status),
    latestCrash: null,
    latestFreeze: null,
    perfSummary: null,
    networkFailures: [],
    recentEvents: [],
    stackTraceCapChars: SNAPSHOT_STACK_TRACE_CAP_CHARS,
    note: 'Stack traces are capped at ' + SNAPSHOT_STACK_TRACE_CAP_CHARS +
      ' characters here. Read the full trace with get_latest_crash or get_latest_freeze. ' +
      'Record newestReceiveSequence as the marker before the next test, and wait only for ' +
      'events after it, so an old crash never counts as a new failure.',
  };

  try {
    const crash = await channel.getLatestCrash(packageName);
    snapshot.latestCrash = crash.event ? trimEventRecord(crash.event) : null;
  } catch (error) {
    snapshot.latestCrashError = errorMessage(error);
  }

  try {
    const freeze = await channel.getLatestFreeze(packageName);
    snapshot.latestFreeze = freeze.event ? trimEventRecord(freeze.event) : null;
  } catch (error) {
    snapshot.latestFreezeError = errorMessage(error);
  }

  try {
    const perf = await channel.getPerfSummary(packageName ? { packageName } : {});
    const trimmed = trimLongStrings({ ...perf });
    snapshot.perfSummary = trimmed.value as Record<string, unknown>;
    if (trimmed.truncatedFields.length) {
      snapshot.perfSummaryTruncatedFields = trimmed.truncatedFields;
    }
  } catch (error) {
    snapshot.perfSummaryError = errorMessage(error);
  }

  try {
    const failures = await channel.listNetworkFailures({
      ...(packageName ? { packageName } : {}),
      limit: SNAPSHOT_NETWORK_FAILURE_LIMIT,
    });
    snapshot.networkFailures = failures.events.map(record => trimEventRecord(record));
    snapshot.networkFailuresScannedCount = failures.scannedNetworkEventCount;
  } catch (error) {
    snapshot.networkFailuresError = errorMessage(error);
  }

  try {
    const recent = await listRecentDebugEvents(
      channel,
      { limit: SNAPSHOT_RECENT_LIMIT, ...(packageName ? { packageName } : {}) },
      status,
    );
    snapshot.recentEvents = recent.events.map(record => trimEventRecord(record));
    if (snapshot.newestReceiveSequence === null) {
      snapshot.newestReceiveSequence = recent.newestReceiveSequence;
    }
  } catch (error) {
    snapshot.recentEventsError = errorMessage(error);
  }

  return snapshot;
}
