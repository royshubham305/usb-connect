import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import * as api from './api';
import {
  DebugChannelClient,
  parseExpiresAt,
  type DebugEventRecord,
  type DebugStatus
} from './debugChannel';
import {
  EMPTY_FILTERS,
  channelPerfSummary,
  chartPoints,
  countNewEvents,
  detailFields,
  eventJsonText,
  eventSummary,
  eventsJsonText,
  filterEvents,
  formatBytes,
  formatDurationMs,
  formatEventTime,
  formatPercent,
  isNetworkFailure,
  mergeEvents,
  packagesOf,
  perfSummaryFromEvents,
  recordKey,
  severitiesOf,
  stackTraceText,
  typesOf,
  type ChannelPerfSummary,
  type DebugFilters
} from './debugWorkspace';
import { storedDebugKey } from './pairing';

const PAGE_LIMIT = 50;
const MAX_FILTER_PAGES = 10;
const REFRESH_MS = 4000;

function countText(value: number | null): string {
  return value === null ? 'Not reported' : String(value);
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    area.remove();
    return ok;
  }
}

function downloadText(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const CHART_WIDTH = 320;
const CHART_HEIGHT = 96;

function PerfChart(props: {
  title: string;
  values: number[];
  format: (value: number | null) => string;
}) {
  const { title, values, format } = props;
  const points = chartPoints(values, CHART_WIDTH, CHART_HEIGHT, 6);
  const last = points.length ? points[points.length - 1] : null;
  return (
    <div className="perf-chart">
      <div className="perf-chart-head">
        <span>{title}</span>
        <b>{values.length ? format(values[values.length - 1]) : 'No samples'}</b>
      </div>
      {points.length > 0 ? (
        <svg
          viewBox={'0 0 ' + CHART_WIDTH + ' ' + CHART_HEIGHT}
          role="img"
          aria-label={title + ' over ' + values.length + ' loaded samples'}
          preserveAspectRatio="none"
        >
          {points.length > 1 && (
            <polyline
              points={points.map(point => point.x + ',' + point.y).join(' ')}
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              vectorEffect="non-scaling-stroke"
            />
          )}
          {last && <circle cx={last.x} cy={last.y} r="3.5" fill="currentColor" />}
        </svg>
      ) : (
        <p className="muted small">No loaded samples to chart yet.</p>
      )}
      {values.length > 0 && (
        <div className="perf-chart-scale muted small">
          <span>Low {format(Math.min(...values))}</span>
          <span>{values.length} loaded sample{values.length === 1 ? '' : 's'}</span>
          <span>High {format(Math.max(...values))}</span>
        </div>
      )}
    </div>
  );
}

export function DebugPage(props: {
  host: string;
  port: number;
  token: string | null;
  paired: boolean;
  connected: boolean;
  clientName: string;
  onOpenConnection: () => void;
}) {
  const { host, port, token, paired, connected, clientName, onOpenConnection } = props;
  const [debugKey, setDebugKey] = useState<CryptoKey | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<DebugStatus | null>(null);
  const [events, setEvents] = useState<DebugEventRecord[]>([]);
  const [filters, setFilters] = useState<DebugFilters>(EMPTY_FILTERS);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [selectedFull, setSelectedFull] = useState<DebugEventRecord | null>(null);
  const [showRaw, setShowRaw] = useState(false);
  const [paused, setPaused] = useState(false);
  const [live, setLive] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastOkAt, setLastOkAt] = useState<number | null>(null);
  const [newKeys, setNewKeys] = useState<Set<string>>(new Set());
  const [pendingNew, setPendingNew] = useState(0);
  const [olderExhausted, setOlderExhausted] = useState(false);
  const [copyNote, setCopyNote] = useState('');
  const [channelPerf, setChannelPerf] = useState<ChannelPerfSummary | null>(null);
  const [channelFreeze, setChannelFreeze] = useState<DebugEventRecord | null>(null);
  // Stage 6 operations an older phone refused. Remembered so polling does
  // not churn sessions against an alpha 3 phone. Manual refresh retries.
  const unsupportedRef = useRef<Set<string>>(new Set());
  const clientRef = useRef<{ identity: string; key: CryptoKey; client: DebugChannelClient } | null>(null);
  const busyRef = useRef(false);
  const eventsRef = useRef<DebugEventRecord[]>([]);
  const filtersRef = useRef(filters);
  const listRef = useRef<HTMLDivElement | null>(null);
  const olderAfterRef = useRef<number | null>(null);
  filtersRef.current = filters;

  useEffect(() => { eventsRef.current = events; }, [events]);

  useEffect(() => {
    let active = true;
    storedDebugKey()
      .then(key => { if (active) setDebugKey(key); })
      .catch(() => { if (active) setDebugKey(null); });
    return () => { active = false; };
  }, [host, port, token]);

  function getClient(key: CryptoKey): DebugChannelClient {
    const identity = host + ':' + port + ':' + token + ':' + clientName;
    if (!clientRef.current || clientRef.current.identity !== identity || clientRef.current.key !== key) {
      clientRef.current = {
        identity,
        key,
        client: new DebugChannelClient(clientName, key, (path, payload) =>
          api.debugPost(path, host, port, token || '', payload))
      };
    }
    return clientRef.current.client;
  }

  async function loadNewest(client: DebugChannelClient, nextStatus: DebugStatus) {
    const active = filtersRef.current;
    if (nextStatus.storedEventCount === null) return [] as DebugEventRecord[];
    if (active.packageName || active.type) {
      // Channel side filter, paged from the start with a sane cap.
      let collected: DebugEventRecord[] = [];
      let afterSequence = 0;
      for (let page = 0; page < MAX_FILTER_PAGES; page++) {
        const result = await client.listEvents({
          afterSequence,
          limit: PAGE_LIMIT,
          packageName: active.packageName || undefined,
          type: active.type || undefined
        });
        collected = mergeEvents(collected, result.events);
        if (!result.hasMore || result.nextCursor === null || result.nextCursor <= afterSequence) break;
        afterSequence = result.nextCursor;
      }
      return collected;
    }
    const newest = nextStatus.newestReceiveSequence ?? 0;
    const afterSequence = Math.max(0, newest - PAGE_LIMIT);
    const result = await client.listEvents({ afterSequence, limit: PAGE_LIMIT });
    return mergeEvents([], result.events);
  }

  async function refresh(manual: boolean, retryStage6: boolean = manual) {
    if (busyRef.current || !token) return;
    busyRef.current = true;
    if (manual) { setBusy(true); setError(null); }
    try {
      const key = await storedDebugKey().catch(() => null);
      setDebugKey(key);
      if (!key) {
        setStatus(null);
        setLive(false);
        return;
      }
      const client = getClient(key);
      const nextStatus = await client.getStatus();
      const firstLoad = eventsRef.current.length === 0 && status === null;
      if (manual || firstLoad) {
        const loaded = await loadNewest(client, nextStatus);
        olderAfterRef.current = null;
        setOlderExhausted(false);
        setEvents(loaded);
        setNewKeys(new Set());
        setPendingNew(0);
      } else if (nextStatus.storedEventCount !== null) {
        // Poll only for events newer than the newest one already shown.
        const shown = eventsRef.current;
        const newestShown = shown.length ? shown[shown.length - 1].receiveSequence : 0;
        let incoming: DebugEventRecord[] = [];
        let afterSequence = newestShown;
        for (let page = 0; page < MAX_FILTER_PAGES; page++) {
          const result = await client.listEvents({ afterSequence, limit: PAGE_LIMIT });
          incoming = mergeEvents(incoming, result.events);
          if (!result.hasMore || result.nextCursor === null || result.nextCursor <= afterSequence) break;
          afterSequence = result.nextCursor;
        }
        const fresh = countNewEvents(shown, incoming);
        if (fresh > 0) {
          const known = new Set(shown.map(recordKey));
          const freshKeys = incoming.filter(r => !known.has(recordKey(r))).map(recordKey);
          const list = listRef.current;
          const scrolled = !!list && list.scrollTop > 40;
          const oldHeight = list ? list.scrollHeight : 0;
          setEvents(mergeEvents(shown, incoming));
          setNewKeys(prev => new Set([...prev, ...freshKeys]));
          if (scrolled || selectedKey) {
            setPendingNew(prev => prev + fresh);
            // Keep the reading position steady while new rows land on top.
            requestAnimationFrame(() => {
              if (listRef.current) {
                listRef.current.scrollTop += listRef.current.scrollHeight - oldHeight;
              }
            });
          }
        }
      }
      // Stage 6 channel reads, best effort. An older phone refuses these
      // operations, then the section derives everything from loaded events.
      if (retryStage6) unsupportedRef.current.clear();
      const stage6Package = filtersRef.current.packageName || undefined;
      if (!unsupportedRef.current.has('get_perf_summary')) {
        try {
          const summary = await client.getPerfSummary({ packageName: stage6Package, count: 60 });
          setChannelPerf(channelPerfSummary(summary));
        } catch {
          unsupportedRef.current.add('get_perf_summary');
          setChannelPerf(null);
        }
      }
      if (!unsupportedRef.current.has('get_latest_freeze')) {
        try {
          const freeze = await client.getLatestFreeze(stage6Package);
          setChannelFreeze(freeze.event);
        } catch {
          unsupportedRef.current.add('get_latest_freeze');
          setChannelFreeze(null);
        }
      }
      setStatus(nextStatus);
      setError(null);
      setLastOkAt(Date.now());
      setLive(true);
    } catch (e: any) {
      setLive(false);
      setError(String(e?.message || e));
    } finally {
      busyRef.current = false;
      if (manual) setBusy(false);
    }
  }

  async function loadOlder() {
    if (busyRef.current || !token) return;
    const shown = eventsRef.current;
    if (!shown.length) return;
    busyRef.current = true;
    setBusy(true);
    try {
      const key = await storedDebugKey().catch(() => null);
      if (!key) return;
      const client = getClient(key);
      const oldest = shown[0].receiveSequence;
      const afterSequence = olderAfterRef.current ?? Math.max(0, oldest - PAGE_LIMIT);
      const result = await client.listEvents({ afterSequence, limit: PAGE_LIMIT });
      const merged = mergeEvents(shown, result.events);
      setEvents(merged);
      if (afterSequence === 0 || merged.length === shown.length && afterSequence <= PAGE_LIMIT) {
        if (afterSequence === 0) setOlderExhausted(true);
      }
      olderAfterRef.current = Math.max(0, afterSequence - PAGE_LIMIT);
      if (afterSequence === 0) setOlderExhausted(true);
      setError(null);
      setLastOkAt(Date.now());
    } catch (e: any) {
      setError(String(e?.message || e));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  // First read when the page becomes usable, then poll while live and not paused.
  useEffect(() => {
    if (paired && token && status === null) void refresh(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paired, token, host, port]);

  useEffect(() => {
    if (!live || paused || !token) return;
    const id = setInterval(() => { void refresh(false); }, REFRESH_MS);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live, paused, host, port, token, clientName]);

  // Package or type filter changes refetch through the channel filter.
  const channelFilter = filters.packageName + '|' + filters.type;
  const firstFilterRef = useRef(true);
  useEffect(() => {
    if (firstFilterRef.current) { firstFilterRef.current = false; return; }
    if (status) void refresh(true, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [channelFilter]);

  async function selectEvent(record: DebugEventRecord) {
    setSelectedKey(recordKey(record));
    setSelectedFull(record);
    setShowRaw(false);
    setCopyNote('');
    try {
      const key = await storedDebugKey().catch(() => null);
      if (!key || !token) return;
      const full = await getClient(key).getEvent(record.event.event_id);
      setSelectedFull(full.event);
    } catch {
      // The list copy stays on screen if the full read fails.
    }
  }

  const shown = useMemo(() => filterEvents(events, filters), [events, filters]);
  const selected = selectedFull && selectedKey === recordKey(selectedFull)
    ? selectedFull
    : events.find(record => recordKey(record) === selectedKey) || null;
  const expiryMs = status ? parseExpiresAt(status.sessionExpiresAt) : null;
  const channelFiltered = !!(filters.packageName || filters.type);
  const perf = useMemo(
    () => perfSummaryFromEvents(events, filters.packageName),
    [events, filters.packageName]
  );
  const usableChannelPerf = channelPerf &&
    (!filters.packageName || !channelPerf.packageName || channelPerf.packageName === filters.packageName)
    ? channelPerf
    : null;
  const usableChannelFreeze = channelFreeze &&
    (!filters.packageName || channelFreeze.event.package === filters.packageName)
    ? channelFreeze
    : null;
  const channelSampleNewer = !!(usableChannelPerf?.latestSample &&
    (!perf.latestSample ||
      usableChannelPerf.latestSample.receiveSequence > perf.latestSample.receiveSequence));
  const latestPerf = channelSampleNewer ? usableChannelPerf?.latest : (perf.latest ?? usableChannelPerf?.latest ?? null);
  const latestPerfTime = channelSampleNewer
    ? usableChannelPerf?.latestSample?.event.timestamp
    : (perf.latestSample?.event.timestamp ?? usableChannelPerf?.latestSample?.event.timestamp);
  const heapStats = usableChannelPerf && usableChannelPerf.heapUsed.average !== null
    ? usableChannelPerf.heapUsed
    : perf.heapUsed;
  const cpuStats = usableChannelPerf && usableChannelPerf.cpu.average !== null
    ? usableChannelPerf.cpu
    : perf.cpu;
  const latestFreeze = usableChannelFreeze &&
    (!perf.latestFreeze || usableChannelFreeze.receiveSequence > perf.latestFreeze.receiveSequence)
    ? usableChannelFreeze
    : perf.latestFreeze;
  const freezeCount = status?.freezeCount ?? perf.freezeCount;
  const networkFailureCount = status?.networkFailureCount ?? perf.networkFailureCount;
  const hasPerformance = perf.sampleCount > 0 || !!usableChannelPerf?.latest ||
    !!latestFreeze || networkFailureCount > 0;
  const hiddenPerfCount = !filters.showPerfSamples && filters.type !== 'PERF_SAMPLE'
    ? events.filter(record => record.event.type === 'PERF_SAMPLE' &&
        (!filters.packageName || record.event.package === filters.packageName)).length
    : 0;

  if (!paired || !token) {
    return (
      <section className="panel">
        <h2>Debug workspace</h2>
        <p>
          Debug needs automatic pairing. Manual pairing with the rotating code
          is not enough, because the debug channel keys come from the automatic
          pairing setup.
        </p>
        <p>
          {connected
            ? 'Next step: open the Connection page, run automatic pairing setup, compare the six digits and approve on the phone.'
            : 'Next step: join the phone hotspot, open DroidBridge on the phone, then run automatic pairing setup on the Connection page.'}
        </p>
        <button onClick={onOpenConnection}>Open Connection page</button>
      </section>
    );
  }

  return (
    <section className="panel">
      <h2>Debug workspace</h2>
      <p style={{ marginBottom: 12 }}>
        Debug events from approved apps on the phone, read over the encrypted
        channel. Clearing stored events stays on the phone.
      </p>

      {debugKey === null && (
        <div className="notice" style={{ marginBottom: 12 }}>
          Run automatic pairing setup again on the Connection page to enable debug,
          then come back here and refresh.
        </div>
      )}

      <div className="row" style={{ marginBottom: 12 }}>
        <button onClick={() => void refresh(true)} disabled={busy || debugKey === undefined}>
          {busy ? 'Reading...' : status ? 'Refresh now' : 'Check debug status'}
        </button>
        <button
          className="secondary"
          onClick={() => setPaused(prev => !prev)}
          disabled={!status}
        >
          {paused ? 'Resume live updates' : 'Pause live updates'}
        </button>
        <span className="muted">
          {status
            ? paused
              ? 'Paused. The list will not move while you read.'
              : live
                ? 'Live. New events appear every few seconds.'
                : 'Not live. Use Refresh now to try again.'
            : 'Nothing read yet.'}
        </span>
      </div>

      {error && (
        <div role="alert" className="notice err" style={{ marginBottom: 12 }}>
          {error}
          {lastOkAt ? ' Last good reading at ' + new Date(lastOkAt).toLocaleTimeString() + '.' : ''}
          {' '}The last good data stays below. Use Refresh now to retry.
        </div>
      )}

      {status && (
        <div className="debug-strip">
          <div><span>Companion</span><b>{status.companionVersion}</b></div>
          <div><span>Stored</span><b>{countText(status.storedEventCount)}</b></div>
          <div><span>Crashes</span><b>{countText(status.crashCount)}</b></div>
          {status.freezeCount !== null && (
            <div><span>Freezes</span><b>{countText(status.freezeCount)}</b></div>
          )}
          {status.networkFailureCount !== null && (
            <div><span>Network failures</span><b>{countText(status.networkFailureCount)}</b></div>
          )}
          <div><span>Approved apps</span><b>{countText(status.approvedAppCount)}</b></div>
          <div><span>Pending apps</span><b>{countText(status.pendingAppCount)}</b></div>
          <div><span>Dropped</span><b>{countText(status.droppedEventCount)}</b></div>
          <div>
            <span>Session expiry</span>
            <b>{expiryMs ? new Date(expiryMs).toLocaleString() : String(status.sessionExpiresAt)}</b>
          </div>
          <div><span>State</span><b>{paused ? 'Paused' : live ? 'Live' : 'Stopped'}</b></div>
        </div>
      )}

      {status && status.storedEventCount === null && (
        <p>{status.storedEventsNote || 'This phone version does not report stored debug events yet.'}</p>
      )}

      {status && status.storedEventCount !== null && status.approvedAppCount === 0 && (
        <div className="notice" style={{ marginBottom: 12 }}>
          {status.pendingAppCount && status.pendingAppCount > 0
            ? 'An app is waiting for approval. Next step: open DroidBridge on the phone, find Debug apps, and tap Approve for the waiting app. Approval stays on the phone only.'
            : 'No approved debug app yet. Next steps: install a debug build that includes the DroidBridge SDK, open it once, then approve it in the companion Debug apps section on the phone.'}
        </div>
      )}

      {status && status.storedEventCount !== null && (
        <>
          <div className="debug-filters">
            <label>
              Package
              <select
                value={filters.packageName}
                onChange={e => setFilters({ ...filters, packageName: e.target.value })}
              >
                <option value="">All packages</option>
                {packagesOf(events).map(name => <option key={name} value={name}>{name}</option>)}
              </select>
            </label>
            <label>
              Type
              <select
                value={filters.type}
                onChange={e => setFilters({ ...filters, type: e.target.value })}
              >
                <option value="">All types</option>
                {typesOf(events).map(type => <option key={type} value={type}>{type}</option>)}
              </select>
            </label>
            <label>
              Severity
              <select
                value={filters.severity}
                onChange={e => setFilters({ ...filters, severity: e.target.value })}
              >
                <option value="">All severities</option>
                {severitiesOf(events).map(sev => <option key={sev} value={sev}>{sev}</option>)}
              </select>
            </label>
            <label>
              Search loaded events
              <input
                value={filters.search}
                onChange={e => setFilters({ ...filters, search: e.target.value })}
                placeholder="Text in message, tag or stack trace"
              />
            </label>
            <label className="debug-check">
              <input
                type="checkbox"
                checked={filters.crashesOnly}
                onChange={e => setFilters({ ...filters, crashesOnly: e.target.checked })}
              />
              Crashes only
            </label>
            <label className="debug-check">
              <input
                type="checkbox"
                checked={filters.showPerfSamples}
                onChange={e => setFilters({ ...filters, showPerfSamples: e.target.checked })}
              />
              Show perf samples
            </label>
            <button
              className="secondary"
              onClick={() => downloadText('droidbridge-debug-events.json', eventsJsonText(shown.slice().reverse()))}
              disabled={shown.length === 0}
            >
              Download loaded events
            </button>
          </div>
          <p className="muted small">
            Showing {shown.length} of {events.length} loaded events. Search covers loaded
            events only. Load older events to widen it.
            {hiddenPerfCount > 0 &&
              ' ' + hiddenPerfCount + ' perf sample' + (hiddenPerfCount === 1 ? ' is' : 's are') +
              ' hidden. Turn on Show perf samples to list them.'}
          </p>

          {hasPerformance ? (
            <div className="perf-section">
              <div className="perf-head">
                <h3>Performance</h3>
                <span className="muted small">
                  {perf.packageName || usableChannelPerf?.packageName || filters.packageName || 'All packages'}
                  {usableChannelPerf
                    ? ', phone summary' + (usableChannelPerf.sampleCount
                        ? ' over the last ' + Math.round(usableChannelPerf.sampleCount) + ' samples'
                        : '')
                    : ', from loaded events'}
                </span>
              </div>
              <div className="perf-stats">
                <div>
                  <span>Heap used</span>
                  <b>{formatBytes(latestPerf?.heapUsedBytes ?? null)}</b>
                  <small>of {formatBytes(latestPerf?.heapMaxBytes ?? null)} max</small>
                </div>
                <div>
                  <span>CPU</span>
                  <b>{formatPercent(latestPerf?.cpuPercent ?? null)}</b>
                  <small>average {formatPercent(cpuStats.average)}</small>
                </div>
                <div>
                  <span>Threads</span>
                  <b>{latestPerf?.threadCount != null ? Math.round(latestPerf.threadCount) : 'Not reported'}</b>
                  <small>heap average {formatBytes(heapStats.average)}</small>
                </div>
                <div>
                  <span>Last sample</span>
                  <b>{latestPerfTime !== undefined ? formatEventTime(latestPerfTime) : 'Not reported'}</b>
                  <small>{perf.sampleCount} loaded sample{perf.sampleCount === 1 ? '' : 's'}</small>
                </div>
                <div>
                  <span>Freezes</span>
                  <b>{freezeCount}</b>
                  <small>{status.freezeCount === null ? 'in loaded events' : 'stored on phone'}</small>
                </div>
                <div>
                  <span>Network failures</span>
                  <b>{networkFailureCount}</b>
                  <small>{status.networkFailureCount === null ? 'in loaded events' : 'stored on phone'}</small>
                </div>
              </div>
              <div className="perf-charts">
                <PerfChart title="Heap used" values={perf.heapSeries} format={formatBytes} />
                <PerfChart title="CPU" values={perf.cpuSeries} format={formatPercent} />
              </div>
              <div className="perf-latest">
                <div>
                  <span className="muted small">Latest freeze</span>
                  {latestFreeze ? (
                    <>
                      <p>{eventSummary(latestFreeze)}, {formatEventTime(latestFreeze.event.timestamp)}</p>
                      <button className="secondary" onClick={() => void selectEvent(latestFreeze)}>
                        View freeze and stack trace
                      </button>
                    </>
                  ) : (
                    <p className="muted">No freeze in loaded events.</p>
                  )}
                </div>
                <div>
                  <span className="muted small">Latest network failure</span>
                  {perf.latestNetworkFailure ? (
                    <>
                      <p>
                        {eventSummary(perf.latestNetworkFailure)},{' '}
                        {formatEventTime(perf.latestNetworkFailure.event.timestamp)}
                      </p>
                      <button
                        className="secondary"
                        onClick={() => void selectEvent(perf.latestNetworkFailure as DebugEventRecord)}
                      >
                        View network failure
                      </button>
                    </>
                  ) : (
                    <p className="muted">No network failure in loaded events.</p>
                  )}
                </div>
              </div>
              {(heapStats.min !== null || cpuStats.min !== null) && (
                <p className="muted small">
                  Heap low {formatBytes(heapStats.min)}, high {formatBytes(heapStats.max)}.
                  CPU low {formatPercent(cpuStats.min)}, high {formatPercent(cpuStats.max)}.
                  {perf.networkSlowCount > 0 &&
                    ' ' + perf.networkSlowCount + ' slow network call' +
                    (perf.networkSlowCount === 1 ? '' : 's') + ' at or above ' +
                    formatDurationMs(3000) + ' in loaded events.'}
                </p>
              )}
            </div>
          ) : (
            <p className="muted perf-empty">
              Performance: no perf samples loaded
              {filters.packageName ? ' for ' + filters.packageName : ''} yet. Open an approved
              debug app in the foreground and refresh. Samples, freezes and network
              failures will appear here.
            </p>
          )}

          {pendingNew > 0 && (
            <div className="notice" style={{ marginBottom: 10 }}>
              {pendingNew} new event{pendingNew === 1 ? '' : 's'} arrived.{' '}
              <button
                className="secondary"
                onClick={() => {
                  setPendingNew(0);
                  if (listRef.current) listRef.current.scrollTop = 0;
                }}
              >
                Jump to newest
              </button>
            </div>
          )}

          <div className="debug-workspace">
            <div
              className="debug-list"
              ref={listRef}
              onScroll={e => {
                if ((e.target as HTMLDivElement).scrollTop <= 40) setPendingNew(0);
              }}
            >
              {shown.length === 0 && (
                <p>
                  {events.length === 0
                    ? 'No events are stored on the phone yet. Open an approved debug app and generate a log or a crash, then refresh.'
                    : 'No loaded event matches these filters. Clear a filter or load older events.'}
                </p>
              )}
              <ul className="debug-events">
                {shown.map(record => {
                  const key = recordKey(record);
                  const summary = eventSummary(record);
                  return (
                    <li
                      key={key}
                      className={
                        'debug-row' +
                        (record.event.type === 'CRASH' ? ' crash' : '') +
                        (record.event.type === 'FREEZE' ? ' freeze' : '') +
                        (isNetworkFailure(record) ? ' netfail' : '') +
                        (key === selectedKey ? ' selected' : '')
                      }
                    >
                      <button className="debug-row-button" onClick={() => void selectEvent(record)}>
                        <span className="debug-event-head">
                          <strong>{record.event.type}</strong>
                          {newKeys.has(key) && <span className="debug-new">new</span>}
                          <span>{record.event.package}</span>
                          <span className="muted">{formatEventTime(record.event.timestamp)}</span>
                        </span>
                        <small>
                          Receive number {record.receiveSequence}
                          {record.event.severity ? ', severity ' + record.event.severity : ''}
                          {record.event.recovered ? ', recovered after restart' : ''}
                        </small>
                        {summary && <span className="debug-event-summary">{summary}</span>}
                      </button>
                    </li>
                  );
                })}
              </ul>
              {!channelFiltered && !olderExhausted && events.length > 0 && (
                <button className="secondary" onClick={() => void loadOlder()} disabled={busy}>
                  Load older events
                </button>
              )}
              {channelFiltered && (
                <p className="muted small">
                  Package and type filters read through the phone filter, capped at the
                  newest {MAX_FILTER_PAGES * PAGE_LIMIT} matching events.
                </p>
              )}
            </div>

            <div className="debug-detail">
              {!selected && <p>Select an event to see the full record here.</p>}
              {selected && (
                <>
                  <h3 style={{ marginTop: 0 }}>{selected.event.type} detail</h3>
                  <div className="kv">
                    {detailFields(selected).map(field => (
                      <Fragment key={field.label}>
                        <div className="k">{field.label}</div>
                        <div className="v">{field.value}</div>
                      </Fragment>
                    ))}
                  </div>
                  {stackTraceText(selected) && (
                    <>
                      <h3>Stack trace</h3>
                      <pre className="debug-stack">{stackTraceText(selected)}</pre>
                    </>
                  )}
                  <div className="row" style={{ marginTop: 12 }}>
                    {stackTraceText(selected) && (
                      <button
                        className="secondary"
                        onClick={async () =>
                          setCopyNote(await copyText(stackTraceText(selected))
                            ? 'Stack trace copied.'
                            : 'Copy failed in this browser. Select the text and copy it manually.')}
                      >
                        Copy stack trace
                      </button>
                    )}
                    <button
                      className="secondary"
                      onClick={async () =>
                        setCopyNote(await copyText(eventJsonText(selected))
                          ? 'Event JSON copied.'
                          : 'Copy failed in this browser. Use download instead.')}
                    >
                      Copy event JSON
                    </button>
                    <button
                      className="secondary"
                      onClick={() => downloadText(
                        'droidbridge-event-' + selected.receiveSequence + '.json',
                        eventJsonText(selected)
                      )}
                    >
                      Download event
                    </button>
                    <button className="secondary" onClick={() => setShowRaw(prev => !prev)}>
                      {showRaw ? 'Hide raw JSON' : 'Show raw JSON'}
                    </button>
                  </div>
                  {copyNote && <p className="muted small">{copyNote}</p>}
                  {showRaw && <pre className="debug-stack">{eventJsonText(selected)}</pre>}
                </>
              )}
            </div>
          </div>
        </>
      )}
    </section>
  );
}
