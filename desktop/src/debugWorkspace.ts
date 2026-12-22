/**
 * Pure helpers for the stage 5 debug workspace and stage 6 performance view.
 * Filtering, searching, paging merge, detail formatting, performance
 * summaries and chart scaling live here so they can be unit tested without
 * a phone or a browser.
 *
 * Stage 6 payload field assumptions (tolerated aliases in brackets):
 * - PERF_SAMPLE: heapUsedBytes [javaHeapUsedBytes], heapMaxBytes
 *   [javaHeapMaxBytes, maxHeapBytes], nativeHeapBytes
 *   [nativeHeapUsedBytes], totalPssBytes [pssBytes], cpuPercent
 *   [processCpuPercent], threadCount, batteryLevel [batteryPercent],
 *   uptimeMs [uptimeMillis].
 * - FREEZE: durationMs [blockedMs, freezeDurationMs], stackTrace.
 * - FRAME: smoothCount, slowCount, frozenCount, frameCount [totalFrames],
 *   worstFrameMs [maxFrameMs, worstFrameTimeMs].
 * - LIFECYCLE: activity [activityName, screen], transition [state, event],
 *   from and to when present.
 * - NETWORK: method, host, path, statusCode [status], durationMs,
 *   failureType [errorType, error], bytes [responseBytes, totalBytes].
 * Missing fields render as not reported, never as invented numbers.
 */
import type { DebugEventRecord } from './debugChannel';

export interface DebugFilters {
  packageName: string;
  type: string;
  severity: string;
  search: string;
  crashesOnly: boolean;
  /** Perf samples arrive every few seconds, so they stay hidden until asked. */
  showPerfSamples: boolean;
}

export const EMPTY_FILTERS: DebugFilters = {
  packageName: '',
  type: '',
  severity: '',
  search: '',
  crashesOnly: false,
  showPerfSamples: false
};

/** Every type the filter offers, stage 6 types included even before one lands. */
export const KNOWN_EVENT_TYPES = [
  'HELLO', 'LOG', 'CRASH', 'HANDLED_ERROR',
  'PERF_SAMPLE', 'FREEZE', 'FRAME', 'LIFECYCLE', 'NETWORK'
];

/** Network calls at or above this duration count as slow. */
export const SLOW_NETWORK_MS = 3000;

export function recordKey(record: DebugEventRecord): string {
  return record.receiveSequence + ':' + record.event.event_id;
}

function payloadString(payload: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const value = payload[key];
    if (typeof value === 'string' && value) return value;
  }
  return '';
}

/** First finite number among the alias keys, or null when none is reported. */
export function payloadNumber(payload: Record<string, unknown>, keys: string[]): number | null {
  for (const key of keys) {
    const value = payload[key];
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) {
      return Number(value);
    }
  }
  return null;
}

function nestedException(payload: Record<string, unknown>): Record<string, unknown> | null {
  const nested = payload.exception;
  return nested && typeof nested === 'object' && !Array.isArray(nested)
    ? nested as Record<string, unknown>
    : null;
}

export function formatBytes(bytes: number | null): string {
  if (bytes === null || !Number.isFinite(bytes) || bytes < 0) return 'Not reported';
  if (bytes < 1024) return Math.round(bytes) + ' B';
  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1024;
  let unit = units[0];
  for (let i = 1; i < units.length && value >= 1024; i++) {
    value /= 1024;
    unit = units[i];
  }
  const text = value >= 100 ? value.toFixed(0) : value.toFixed(1).replace(/\.0$/, '');
  return text + ' ' + unit;
}

export function formatPercent(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return 'Not reported';
  return (Math.round(value * 10) / 10).toFixed(1) + '%';
}

export function formatDurationMs(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms) || ms < 0) return 'Not reported';
  if (ms < 1000) return Math.round(ms) + ' ms';
  return (Math.round(ms / 100) / 10).toFixed(1) + ' s';
}

export interface PerfSample {
  heapUsedBytes: number | null;
  heapMaxBytes: number | null;
  nativeHeapBytes: number | null;
  totalPssBytes: number | null;
  cpuPercent: number | null;
  threadCount: number | null;
  batteryLevel: number | null;
  uptimeMs: number | null;
}

/** Read one PERF_SAMPLE payload, tolerating the alias field names. */
export function perfSampleOf(record: DebugEventRecord): PerfSample {
  const payload = record.event.payload;
  return {
    heapUsedBytes: payloadNumber(payload, ['heapUsedBytes', 'javaHeapUsedBytes']),
    heapMaxBytes: payloadNumber(payload, ['heapMaxBytes', 'javaHeapMaxBytes', 'maxHeapBytes']),
    nativeHeapBytes: payloadNumber(payload, ['nativeHeapBytes', 'nativeHeapUsedBytes']),
    totalPssBytes: payloadNumber(payload, ['totalPssBytes', 'pssBytes']),
    cpuPercent: payloadNumber(payload, ['cpuPercent', 'processCpuPercent']),
    threadCount: payloadNumber(payload, ['threadCount', 'threads']),
    batteryLevel: payloadNumber(payload, ['batteryLevel', 'batteryPercent']),
    uptimeMs: payloadNumber(payload, ['uptimeMs', 'uptimeMillis'])
  };
}

export function freezeDurationMs(record: DebugEventRecord): number | null {
  return payloadNumber(record.event.payload, ['durationMs', 'blockedMs', 'freezeDurationMs']);
}

export interface FrameSummary {
  smoothCount: number | null;
  slowCount: number | null;
  frozenCount: number | null;
  frameCount: number | null;
  worstFrameMs: number | null;
}

export function frameSummaryOf(record: DebugEventRecord): FrameSummary {
  const payload = record.event.payload;
  return {
    smoothCount: payloadNumber(payload, ['smoothCount', 'smoothFrames']),
    slowCount: payloadNumber(payload, ['slowCount', 'slowFrames']),
    frozenCount: payloadNumber(payload, ['frozenCount', 'frozenFrames']),
    frameCount: payloadNumber(payload, ['frameCount', 'totalFrames', 'frames']),
    worstFrameMs: payloadNumber(payload, ['worstFrameMs', 'maxFrameMs', 'worstFrameTimeMs'])
  };
}

export interface LifecycleInfo {
  activity: string;
  transition: string;
  from: string;
  to: string;
}

export function lifecycleOf(record: DebugEventRecord): LifecycleInfo {
  const payload = record.event.payload;
  return {
    activity: payloadString(payload, ['activity', 'activityName', 'screen', 'component']),
    transition: payloadString(payload, ['transition', 'state', 'event', 'phase']),
    from: payloadString(payload, ['from', 'previousState']),
    to: payloadString(payload, ['to', 'newState'])
  };
}

export interface NetworkInfo {
  method: string;
  host: string;
  path: string;
  statusCode: number | null;
  durationMs: number | null;
  failureType: string;
  bytes: number | null;
}

export function networkOf(record: DebugEventRecord): NetworkInfo {
  const payload = record.event.payload;
  return {
    method: payloadString(payload, ['method']),
    host: payloadString(payload, ['host']),
    path: payloadString(payload, ['path']),
    statusCode: payloadNumber(payload, ['statusCode', 'status']),
    durationMs: payloadNumber(payload, ['durationMs', 'durationMillis']),
    failureType: payloadString(payload, ['failureType', 'errorType', 'error']),
    bytes: payloadNumber(payload, ['bytes', 'responseBytes', 'totalBytes'])
  };
}

/** A network failure: a failure type, no status (0), or an error status. */
export function isNetworkFailure(record: DebugEventRecord): boolean {
  if (record.event.type !== 'NETWORK') return false;
  const net = networkOf(record);
  if (net.failureType) return true;
  return net.statusCode !== null && (net.statusCode === 0 || net.statusCode >= 400);
}

export function isNetworkSlow(record: DebugEventRecord): boolean {
  if (record.event.type !== 'NETWORK') return false;
  const duration = networkOf(record).durationMs;
  return duration !== null && duration >= SLOW_NETWORK_MS;
}

function perfSummaryLine(record: DebugEventRecord): string {
  const sample = perfSampleOf(record);
  const parts: string[] = [];
  if (sample.heapUsedBytes !== null) {
    parts.push('Heap ' + formatBytes(sample.heapUsedBytes) +
      (sample.heapMaxBytes !== null ? ' of ' + formatBytes(sample.heapMaxBytes) : ''));
  }
  if (sample.cpuPercent !== null) parts.push('CPU ' + formatPercent(sample.cpuPercent));
  if (sample.threadCount !== null) parts.push(Math.round(sample.threadCount) + ' threads');
  return parts.join(', ');
}

function freezeSummaryLine(record: DebugEventRecord): string {
  const duration = freezeDurationMs(record);
  const message = payloadString(record.event.payload, ['message']);
  const head = duration !== null
    ? 'Main thread blocked ' + formatDurationMs(duration)
    : 'Main thread freeze';
  return message && message !== head ? head + ', ' + message : head;
}

function frameSummaryLine(record: DebugEventRecord): string {
  const frame = frameSummaryOf(record);
  const parts: string[] = [];
  if (frame.slowCount !== null) parts.push(Math.round(frame.slowCount) + ' slow');
  if (frame.frozenCount !== null) parts.push(Math.round(frame.frozenCount) + ' frozen');
  if (frame.frameCount !== null) parts.push('of ' + Math.round(frame.frameCount) + ' frames');
  if (frame.worstFrameMs !== null) parts.push('worst ' + formatDurationMs(frame.worstFrameMs));
  return parts.length ? parts.join(', ') : 'Frame timing summary';
}

function lifecycleSummaryLine(record: DebugEventRecord): string {
  const life = lifecycleOf(record);
  const move = life.from && life.to ? life.from + ' to ' + life.to : life.transition;
  return [life.activity, move].filter(Boolean).join(' ') || 'Lifecycle change';
}

function networkSummaryLine(record: DebugEventRecord): string {
  const net = networkOf(record);
  const target = [net.method, (net.host + net.path) || net.path].filter(Boolean).join(' ');
  const parts: string[] = [];
  if (target) parts.push(target);
  if (net.failureType) parts.push('failed, ' + net.failureType);
  else if (net.statusCode !== null) parts.push('status ' + Math.round(net.statusCode));
  if (net.durationMs !== null) parts.push(formatDurationMs(net.durationMs));
  return parts.join(', ') || 'Network call';
}

export function eventSummary(record: DebugEventRecord): string {
  switch (record.event.type) {
    case 'PERF_SAMPLE': return perfSummaryLine(record);
    case 'FREEZE': return freezeSummaryLine(record);
    case 'FRAME': return frameSummaryLine(record);
    case 'LIFECYCLE': return lifecycleSummaryLine(record);
    case 'NETWORK': return networkSummaryLine(record);
    default: break;
  }
  const payload = record.event.payload;
  const direct = payloadString(payload, ['message', 'title', 'name', 'exception', 'error', 'tag']);
  if (direct) return direct;
  const nested = nestedException(payload);
  if (nested) return payloadString(nested, ['message', 'name', 'type']);
  return '';
}

export function stackTraceText(record: DebugEventRecord): string {
  const payload = record.event.payload;
  const direct = payloadString(payload, ['stackTrace', 'stack_trace', 'stack', 'trace']);
  if (direct) return direct;
  const nested = nestedException(payload);
  if (nested) {
    const fromNested = payloadString(nested, ['stackTrace', 'stack_trace', 'stack', 'trace']);
    if (fromNested) return fromNested;
  }
  return '';
}

export function exceptionText(record: DebugEventRecord): string {
  const payload = record.event.payload;
  const direct = payloadString(payload, ['exception', 'error', 'exceptionType', 'type']);
  if (direct) return direct;
  const nested = nestedException(payload);
  if (nested) return payloadString(nested, ['type', 'name', 'class', 'message']);
  return '';
}

export function logTagText(record: DebugEventRecord): string {
  return payloadString(record.event.payload, ['tag']);
}

export function logLevelText(record: DebugEventRecord): string {
  return payloadString(record.event.payload, ['level']) || record.event.severity || '';
}

export function buildLabelText(record: DebugEventRecord): string {
  const payload = record.event.payload;
  return payloadString(payload, ['buildLabel', 'build_label', 'build']) || record.event.build_id || '';
}

export function formatEventTime(timestamp: number | string): string {
  const ms = typeof timestamp === 'number'
    ? (timestamp < 1e12 ? timestamp * 1000 : timestamp)
    : Date.parse(timestamp);
  return Number.isFinite(ms) && ms > 0 ? new Date(ms).toLocaleString() : String(timestamp);
}

/** Merge pages without duplicates. Result stays oldest first by receive number. */
export function mergeEvents(
  existing: DebugEventRecord[],
  incoming: DebugEventRecord[]
): DebugEventRecord[] {
  const byKey = new Map<string, DebugEventRecord>();
  for (const record of existing) byKey.set(recordKey(record), record);
  for (const record of incoming) byKey.set(recordKey(record), record);
  return [...byKey.values()].sort((a, b) => a.receiveSequence - b.receiveSequence);
}

export interface EventPage {
  events: DebugEventRecord[];
  nextCursor: number | null;
  hasMore: boolean;
}

/**
 * Newest matches of a channel side filter. The phone only pages forward, so
 * this reads windows that end at the newest event and grow backwards until
 * enough matches are found.
 */
export async function loadNewestMatches(
  listPage: (afterSequence: number) => Promise<EventPage>,
  newest: number,
  wanted: number,
  maxRequests = 40
): Promise<DebugEventRecord[]> {
  const maxPagesPerWindow = 5;
  let collected: DebugEventRecord[] = [];
  let end = newest;
  let span = wanted;
  let requests = 0;
  while (end > 0 && collected.length < wanted && requests < maxRequests) {
    const start = Math.max(0, end - span);
    let found: DebugEventRecord[] = [];
    let cursor = start;
    let complete = false;
    for (let page = 0; page < maxPagesPerWindow && requests < maxRequests; page++) {
      const result = await listPage(cursor);
      requests++;
      found = mergeEvents(found, result.events);
      if (!result.hasMore || result.nextCursor === null ||
          result.nextCursor <= cursor || result.nextCursor >= end) {
        complete = true;
        break;
      }
      cursor = result.nextCursor;
    }
    if (!complete && span > wanted) {
      // Too many matches in this window. Read a smaller one, so the result
      // never has a gap at its newest end.
      span = Math.max(wanted, Math.floor(span / 8));
      continue;
    }
    collected = mergeEvents(collected, found);
    end = start;
    span *= 4;
  }
  return collected;
}

/** How many incoming records are not already loaded. */
export function countNewEvents(
  existing: DebugEventRecord[],
  incoming: DebugEventRecord[]
): number {
  const known = new Set(existing.map(recordKey));
  return incoming.filter(record => !known.has(recordKey(record))).length;
}

export function packagesOf(events: DebugEventRecord[]): string[] {
  return [...new Set(events.map(record => record.event.package).filter(Boolean))].sort();
}

export function severitiesOf(events: DebugEventRecord[]): string[] {
  return [...new Set(events.map(record => record.event.severity).filter(Boolean))].sort();
}

/** Known types always offered, unknown types present in the data appended. */
export function typesOf(events: DebugEventRecord[]): string[] {
  const present = new Set(events.map(record => record.event.type).filter(Boolean));
  const extra = [...present].filter(type => !KNOWN_EVENT_TYPES.includes(type)).sort();
  return [...KNOWN_EVENT_TYPES, ...extra];
}

function searchHaystack(record: DebugEventRecord): string {
  const event = record.event;
  return [
    event.type,
    event.package,
    event.severity,
    String(record.receiveSequence),
    eventSummary(record),
    exceptionText(record),
    logTagText(record),
    stackTraceText(record),
    JSON.stringify(event.payload)
  ].join('\n').toLowerCase();
}

/** Apply every filter locally. Input oldest first, output newest first. */
export function filterEvents(
  events: DebugEventRecord[],
  filters: DebugFilters
): DebugEventRecord[] {
  const needle = filters.search.trim().toLowerCase();
  return events
    .filter(record => {
      const event = record.event;
      if (filters.crashesOnly && event.type !== 'CRASH') return false;
      // Perf samples are hidden by default. Picking the type explicitly or
      // turning the toggle on shows them.
      if (event.type === 'PERF_SAMPLE' && !filters.showPerfSamples && filters.type !== 'PERF_SAMPLE') {
        return false;
      }
      if (filters.packageName && event.package !== filters.packageName) return false;
      if (filters.type && event.type !== filters.type) return false;
      if (filters.severity && event.severity !== filters.severity) return false;
      if (needle && !searchHaystack(record).includes(needle)) return false;
      return true;
    })
    .slice()
    .reverse();
}

export interface DetailField {
  label: string;
  value: string;
}

function pushIf(fields: DetailField[], label: string, value: string) {
  if (value) fields.push({ label, value });
}

function countText(value: number | null): string {
  return value === null ? '' : String(Math.round(value));
}

/** Plain detail rows for one event, stage 6 shapes included. */
export function detailFields(record: DebugEventRecord): DetailField[] {
  const event = record.event;
  const fields: DetailField[] = [
    { label: 'Type', value: event.type },
    { label: 'Package', value: event.package },
    { label: 'Time', value: formatEventTime(event.timestamp) },
    { label: 'Receive number', value: String(record.receiveSequence) },
    { label: 'Severity', value: event.severity || 'Not reported' },
    { label: 'Recovered after restart', value: event.recovered ? 'Yes' : 'No' }
  ];
  const build = buildLabelText(record);
  if (build) fields.push({ label: 'Build', value: build });
  if (event.type === 'CRASH' || event.type === 'HANDLED_ERROR') {
    const exception = exceptionText(record);
    if (exception) fields.push({ label: 'Exception', value: exception });
    const message = eventSummary(record);
    if (message && message !== exception) fields.push({ label: 'Message', value: message });
  }
  if (event.type === 'LOG') {
    const level = logLevelText(record);
    if (level) fields.push({ label: 'Level', value: level });
    const tag = logTagText(record);
    if (tag) fields.push({ label: 'Tag', value: tag });
    const message = eventSummary(record);
    if (message) fields.push({ label: 'Message', value: message });
  }
  if (event.type === 'PERF_SAMPLE') {
    const sample = perfSampleOf(record);
    fields.push({ label: 'Heap used', value: formatBytes(sample.heapUsedBytes) });
    fields.push({ label: 'Heap max', value: formatBytes(sample.heapMaxBytes) });
    if (sample.heapUsedBytes !== null && sample.heapMaxBytes) {
      fields.push({
        label: 'Heap used share',
        value: formatPercent((sample.heapUsedBytes / sample.heapMaxBytes) * 100)
      });
    }
    pushIf(fields, 'Native heap', sample.nativeHeapBytes === null ? '' : formatBytes(sample.nativeHeapBytes));
    pushIf(fields, 'Total PSS', sample.totalPssBytes === null ? '' : formatBytes(sample.totalPssBytes));
    fields.push({ label: 'CPU', value: formatPercent(sample.cpuPercent) });
    fields.push({
      label: 'Threads',
      value: sample.threadCount === null ? 'Not reported' : String(Math.round(sample.threadCount))
    });
    pushIf(fields, 'Battery', sample.batteryLevel === null ? '' : formatPercent(sample.batteryLevel));
    pushIf(fields, 'Uptime', sample.uptimeMs === null ? '' : formatDurationMs(sample.uptimeMs));
  }
  if (event.type === 'FREEZE') {
    fields.push({ label: 'Blocked for', value: formatDurationMs(freezeDurationMs(record)) });
    const message = payloadString(event.payload, ['message']);
    pushIf(fields, 'Message', message);
    pushIf(fields, 'Thread', payloadString(event.payload, ['threadName', 'thread']));
  }
  if (event.type === 'FRAME') {
    const frame = frameSummaryOf(record);
    pushIf(fields, 'Frames', countText(frame.frameCount));
    pushIf(fields, 'Smooth frames', countText(frame.smoothCount));
    pushIf(fields, 'Slow frames', countText(frame.slowCount));
    pushIf(fields, 'Frozen frames', countText(frame.frozenCount));
    pushIf(fields, 'Worst frame', frame.worstFrameMs === null ? '' : formatDurationMs(frame.worstFrameMs));
  }
  if (event.type === 'LIFECYCLE') {
    const life = lifecycleOf(record);
    pushIf(fields, 'Activity', life.activity);
    pushIf(fields, 'Transition', life.transition);
    pushIf(fields, 'From', life.from);
    pushIf(fields, 'To', life.to);
  }
  if (event.type === 'NETWORK') {
    const net = networkOf(record);
    pushIf(fields, 'Method', net.method);
    pushIf(fields, 'Host', net.host);
    pushIf(fields, 'Path', net.path);
    fields.push({
      label: 'Status',
      value: net.statusCode === null ? 'Not reported' : String(Math.round(net.statusCode))
    });
    fields.push({ label: 'Duration', value: formatDurationMs(net.durationMs) });
    pushIf(fields, 'Failure', net.failureType);
    pushIf(fields, 'Bytes', net.bytes === null ? '' : formatBytes(net.bytes));
    if (isNetworkSlow(record) && !isNetworkFailure(record)) {
      fields.push({ label: 'Slow call', value: 'Yes, at or above ' + formatDurationMs(SLOW_NETWORK_MS) });
    }
  }
  fields.push({ label: 'Event id', value: event.event_id });
  fields.push({ label: 'Session id', value: event.session_id });
  return fields;
}

export function eventJsonText(record: DebugEventRecord): string {
  return JSON.stringify(record, null, 2);
}

export function eventsJsonText(events: DebugEventRecord[]): string {
  return JSON.stringify(events, null, 2);
}

/* ------------------------------------------------------------------ */
/* Performance summary derived from loaded events                      */
/* ------------------------------------------------------------------ */

export interface SeriesStats {
  latest: number | null;
  min: number | null;
  max: number | null;
  average: number | null;
  count: number;
}

export function seriesStats(values: (number | null)[]): SeriesStats {
  const present = values.filter((v): v is number => v !== null && Number.isFinite(v));
  if (!present.length) return { latest: null, min: null, max: null, average: null, count: 0 };
  const sum = present.reduce((total, v) => total + v, 0);
  return {
    latest: present[present.length - 1],
    min: Math.min(...present),
    max: Math.max(...present),
    average: sum / present.length,
    count: present.length
  };
}

export interface PerfSummary {
  packageName: string;
  sampleCount: number;
  latestSample: DebugEventRecord | null;
  latest: PerfSample | null;
  heapUsed: SeriesStats;
  cpu: SeriesStats;
  /** Oldest first series for the charts, gaps dropped. */
  heapSeries: number[];
  cpuSeries: number[];
  freezeCount: number;
  latestFreeze: DebugEventRecord | null;
  networkFailureCount: number;
  latestNetworkFailure: DebugEventRecord | null;
  networkSlowCount: number;
}

/**
 * Derive the performance section from loaded events. When no package is
 * picked, the package of the newest perf sample is used so one app's
 * numbers never mix with another app's. Freeze and network counts cover
 * loaded events for that same package.
 */
export function perfSummaryFromEvents(
  events: DebugEventRecord[],
  packageName = ''
): PerfSummary {
  const sorted = events.slice().sort((a, b) => a.receiveSequence - b.receiveSequence);
  const allSamples = sorted.filter(record => record.event.type === 'PERF_SAMPLE');
  const effectivePackage = packageName ||
    (allSamples.length ? allSamples[allSamples.length - 1].event.package : '');
  const inPackage = (record: DebugEventRecord) =>
    !effectivePackage || record.event.package === effectivePackage;
  const samples = allSamples.filter(inPackage);
  const parsed = samples.map(perfSampleOf);
  const freezes = sorted.filter(record => record.event.type === 'FREEZE' && inPackage(record));
  const failures = sorted.filter(record => isNetworkFailure(record) && inPackage(record));
  const slow = sorted.filter(record => isNetworkSlow(record) && inPackage(record));
  return {
    packageName: effectivePackage,
    sampleCount: samples.length,
    latestSample: samples.length ? samples[samples.length - 1] : null,
    latest: parsed.length ? parsed[parsed.length - 1] : null,
    heapUsed: seriesStats(parsed.map(s => s.heapUsedBytes)),
    cpu: seriesStats(parsed.map(s => s.cpuPercent)),
    heapSeries: parsed.map(s => s.heapUsedBytes).filter((v): v is number => v !== null),
    cpuSeries: parsed.map(s => s.cpuPercent).filter((v): v is number => v !== null),
    freezeCount: freezes.length,
    latestFreeze: freezes.length ? freezes[freezes.length - 1] : null,
    networkFailureCount: failures.length,
    latestNetworkFailure: failures.length ? failures[failures.length - 1] : null,
    networkSlowCount: slow.length
  };
}

/**
 * Tolerant read of a get_perf_summary reply from the phone. The phone
 * computes min, max and average over recent samples; field names are
 * accepted in flat and nested shapes. Returns null when nothing usable
 * is present, so the caller falls back to loaded events.
 */
export interface ChannelPerfSummary {
  packageName: string;
  sampleCount: number | null;
  heapUsed: SeriesStats;
  cpu: SeriesStats;
  latestSample: DebugEventRecord | null;
  latest: PerfSample | null;
}

function statsFrom(source: Record<string, unknown>, prefix: string, nestedKeys: string[]): SeriesStats {
  let nested: Record<string, unknown> = {};
  for (const key of nestedKeys) {
    const value = source[key];
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      nested = value as Record<string, unknown>;
      break;
    }
  }
  const read = (names: string[]) =>
    payloadNumber(nested, names) ?? payloadNumber(source, names.map(name => prefix + name));
  const latest = read(['Latest', 'latest', 'latestBytes', 'latestPercent', 'Current', 'current', 'Value', 'value']);
  const min = read(['Min', 'min', 'minBytes', 'minPercent', 'usedMinBytes', 'Minimum', 'minimum']);
  const max = read(['Max', 'max', 'maxBytes', 'maxPercent', 'usedMaxBytes', 'Maximum', 'maximum']);
  const average = read(['Average', 'average', 'averageBytes', 'averagePercent', 'usedAverageBytes', 'Avg', 'avg', 'avgBytes', 'avgPercent', 'Mean', 'mean']);
  const count = payloadNumber(nested, ['count', 'sampleCount']) ?? 0;
  return { latest, min, max, average, count };
}

export function channelPerfSummary(data: unknown): ChannelPerfSummary | null {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const root = data as Record<string, unknown>;
  const summaryRaw = root.summary;
  const source = summaryRaw && typeof summaryRaw === 'object' && !Array.isArray(summaryRaw)
    ? { ...root, ...(summaryRaw as Record<string, unknown>) }
    : root;
  const heapUsed = statsFrom(source, 'heap', ['heapUsed', 'heap', 'javaHeap']);
  const cpu = statsFrom(source, 'cpu', ['cpu', 'cpuPercent', 'processCpu']);
  // Flat byte named variants, for example heapUsedMinBytes.
  if (heapUsed.min === null) heapUsed.min = payloadNumber(source, ['heapUsedMinBytes', 'heapMinBytes', 'minHeapUsedBytes']);
  if (heapUsed.max === null) heapUsed.max = payloadNumber(source, ['heapUsedMaxBytes', 'heapMaxBytesUsed', 'maxHeapUsedBytes']);
  if (heapUsed.average === null) heapUsed.average = payloadNumber(source, ['heapUsedAverageBytes', 'heapAverageBytes', 'averageHeapUsedBytes', 'avgHeapUsedBytes']);
  if (cpu.min === null) cpu.min = payloadNumber(source, ['cpuMinPercent', 'minCpuPercent']);
  if (cpu.max === null) cpu.max = payloadNumber(source, ['cpuMaxPercent', 'maxCpuPercent']);
  if (cpu.average === null) cpu.average = payloadNumber(source, ['cpuAveragePercent', 'averageCpuPercent', 'avgCpuPercent']);

  let latestSample: DebugEventRecord | null = null;
  for (const key of ['latestSample', 'latest', 'event', 'sample', 'newestSample']) {
    const value = source[key];
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const record = value as Record<string, unknown>;
      if (typeof record.receiveSequence === 'number' &&
          record.event && typeof record.event === 'object') {
        latestSample = value as unknown as DebugEventRecord;
        break;
      }
    }
  }
  let latest: PerfSample | null = latestSample ? perfSampleOf(latestSample) : null;
  if (!latest) {
    // A bare payload shape, for example latestSample fields at the top level.
    const bare = perfSampleOf({
      receiveSequence: 0,
      event: { payload: source }
    } as unknown as DebugEventRecord);
    if (bare.heapUsedBytes !== null || bare.cpuPercent !== null) latest = bare;
  }
  if (heapUsed.latest === null && latest) heapUsed.latest = latest.heapUsedBytes;
  if (cpu.latest === null && latest) cpu.latest = latest.cpuPercent;

  const hasStats = [heapUsed.min, heapUsed.max, heapUsed.average, cpu.min, cpu.max, cpu.average]
    .some(value => value !== null);
  if (!latest && !hasStats) return null;
  return {
    packageName: payloadString(source, ['packageName', 'package']) ||
      (latestSample ? latestSample.event.package : ''),
    sampleCount: payloadNumber(source, ['sampleCount', 'count', 'samples']),
    heapUsed,
    cpu,
    latestSample,
    latest
  };
}

/* ------------------------------------------------------------------ */
/* Chart scaling, plain SVG, no library                                */
/* ------------------------------------------------------------------ */

export interface ChartPoint {
  x: number;
  y: number;
}

/**
 * Scale values into chart points. X spreads evenly across the width, Y is
 * flipped so bigger values sit higher. A flat series sits in the middle,
 * one value sits in the centre, and padding keeps points off the edges.
 */
export function chartPoints(
  values: number[],
  width: number,
  height: number,
  padding = 4
): ChartPoint[] {
  const present = values.filter(value => Number.isFinite(value));
  if (!present.length || width <= 0 || height <= 0) return [];
  const min = Math.min(...present);
  const max = Math.max(...present);
  const innerWidth = Math.max(0, width - padding * 2);
  const innerHeight = Math.max(0, height - padding * 2);
  return present.map((value, index) => {
    const x = present.length === 1
      ? width / 2
      : padding + (index / (present.length - 1)) * innerWidth;
    const y = max === min
      ? height / 2
      : padding + (1 - (value - min) / (max - min)) * innerHeight;
    return { x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10 };
  });
}

/** SVG polyline points attribute text for chartPoints output. */
export function chartPolyline(values: number[], width: number, height: number, padding = 4): string {
  return chartPoints(values, width, height, padding)
    .map(point => point.x + ',' + point.y)
    .join(' ');
}
