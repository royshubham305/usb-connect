/**
 * Pure helpers for the stage 5 debug workspace.
 * Filtering, searching, paging merge and detail formatting live here so
 * they can be unit tested without a phone or a browser.
 */
import type { DebugEventRecord } from './debugChannel';

export interface DebugFilters {
  packageName: string;
  type: string;
  severity: string;
  search: string;
  crashesOnly: boolean;
}

export const EMPTY_FILTERS: DebugFilters = {
  packageName: '',
  type: '',
  severity: '',
  search: '',
  crashesOnly: false
};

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

function nestedException(payload: Record<string, unknown>): Record<string, unknown> | null {
  const nested = payload.exception;
  return nested && typeof nested === 'object' && !Array.isArray(nested)
    ? nested as Record<string, unknown>
    : null;
}

export function eventSummary(record: DebugEventRecord): string {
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

export function typesOf(events: DebugEventRecord[]): string[] {
  const known = ['HELLO', 'LOG', 'CRASH', 'HANDLED_ERROR'];
  const present = new Set(events.map(record => record.event.type).filter(Boolean));
  const ordered = known.filter(type => present.has(type));
  const extra = [...present].filter(type => !known.includes(type)).sort();
  return [...ordered, ...extra];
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

/** Plain detail rows for one event, crash and log shapes included. */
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
