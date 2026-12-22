import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  EMPTY_FILTERS,
  KNOWN_EVENT_TYPES,
  channelPerfSummary,
  chartPoints,
  chartPolyline,
  countNewEvents,
  detailFields,
  eventSummary,
  filterEvents,
  formatBytes,
  isNetworkFailure,
  isNetworkSlow,
  loadNewestMatches,
  mergeEvents,
  packagesOf,
  perfSampleOf,
  perfSummaryFromEvents,
  stackTraceText,
  typesOf
} from '../src/debugWorkspace.ts';

function record(seq, type, payload = {}, extra = {}) {
  return {
    receiveSequence: seq,
    event: {
      protocol: 'DBDP', version: '1.0', event_id: 'e' + seq, session_id: 's1',
      build_id: 'debug', package: extra.package || 'com.example.app',
      timestamp: 1766000000000 + seq * 1000, sequence: seq, type,
      severity: extra.severity || (type === 'CRASH' ? 'ERROR' : 'INFO'),
      recovered: !!extra.recovered, payload
    }
  };
}

const events = [
  record(1, 'HELLO', { message: 'App started' }),
  record(2, 'LOG', { level: 'INFO', tag: 'Main', message: 'Generate log tapped' }),
  record(3, 'CRASH', { message: 'Test crash on purpose', stackTrace: 'java.lang.IllegalStateException: boom\n at triggerTestCrash' }, { recovered: true }),
  record(4, 'LOG', { level: 'WARN', tag: 'Net', message: 'Slow reply' }, { package: 'com.example.other', severity: 'WARN' })
];

/** Pages forward like the phone does. */
function fakePhone(matches, limit = 50) {
  const phone = { calls: 0, list: async after => {
    phone.calls++;
    const rest = matches.filter(r => r.receiveSequence > after);
    const page = rest.slice(0, limit);
    return { events: page, nextCursor: page.length ? page[page.length - 1].receiveSequence : after, hasMore: rest.length > page.length };
  } };
  return phone;
}

test('filtered load returns the newest matches', async () => {
  const dense = fakePhone(Array.from({ length: 5000 }, (_, i) => record(i + 1, 'LOG')));
  const newest = await loadNewestMatches(dense.list, 5000, 50);
  assert.deepEqual([newest[0].receiveSequence, newest.at(-1).receiveSequence, newest.length], [4951, 5000, 50]);

  const rare = fakePhone([record(3, 'CRASH'), record(900, 'CRASH')]);
  assert.deepEqual((await loadNewestMatches(rare.list, 9000, 50)).map(r => r.receiveSequence), [3, 900]);
  assert.ok(rare.calls < 12);

  // Quiet at the newest end, then a dense block far back: no gap allowed.
  const block = fakePhone(Array.from({ length: 6000 }, (_, i) => record(i + 1, 'LOG')));
  const tail = await loadNewestMatches(block.list, 9000, 50);
  assert.equal(tail.at(-1).receiveSequence, 6000);
  for (let i = 1; i < tail.length; i++) assert.equal(tail[i].receiveSequence, tail[i - 1].receiveSequence + 1);
  assert.deepEqual(await loadNewestMatches(block.list, 0, 50), []);
});

test('filter newest first with crashes only', () => {
  const shown = filterEvents(events, { ...EMPTY_FILTERS, crashesOnly: true });
  assert.deepEqual(shown.map(r => r.receiveSequence), [3]);
  assert.deepEqual(filterEvents(events, EMPTY_FILTERS).map(r => r.receiveSequence), [4, 3, 2, 1]);
});

test('filter by package type severity and search text', () => {
  assert.deepEqual(
    filterEvents(events, { ...EMPTY_FILTERS, packageName: 'com.example.other' }).map(r => r.receiveSequence), [4]);
  assert.deepEqual(
    filterEvents(events, { ...EMPTY_FILTERS, type: 'LOG', severity: 'WARN' }).map(r => r.receiveSequence), [4]);
  assert.deepEqual(
    filterEvents(events, { ...EMPTY_FILTERS, search: 'triggertestcrash' }).map(r => r.receiveSequence), [3]);
  assert.deepEqual(
    filterEvents(events, { ...EMPTY_FILTERS, search: 'net' }).map(r => r.receiveSequence), [4]);
});

test('merge pages without duplicates and count new', () => {
  const page = [events[2], record(5, 'HELLO', { message: 'App started' })];
  assert.equal(countNewEvents(events, page), 1);
  const merged = mergeEvents(events, page);
  assert.deepEqual(merged.map(r => r.receiveSequence), [1, 2, 3, 4, 5]);
  assert.deepEqual(mergeEvents(merged, page).map(r => r.receiveSequence), [1, 2, 3, 4, 5]);
});

test('packages list is sorted and unique', () => {
  assert.deepEqual(packagesOf(events), ['com.example.app', 'com.example.other']);
});

test('crash detail formatting names message recovered and stack', () => {
  const fields = Object.fromEntries(detailFields(events[2]).map(f => [f.label, f.value]));
  assert.equal(fields.Type, 'CRASH');
  assert.equal(fields.Message, 'Test crash on purpose');
  assert.equal(fields['Recovered after restart'], 'Yes');
  assert.match(stackTraceText(events[2]), /triggerTestCrash/);
});

test('log detail formatting names level tag and message', () => {
  const fields = Object.fromEntries(detailFields(events[1]).map(f => [f.label, f.value]));
  assert.equal(fields.Level, 'INFO');
  assert.equal(fields.Tag, 'Main');
  assert.equal(fields.Message, 'Generate log tapped');
  assert.equal(eventSummary(events[0]), 'App started');
});

const perfEvents = [
  record(10, 'PERF_SAMPLE', { heapUsedBytes: 10 * 1024 * 1024, heapMaxBytes: 256 * 1024 * 1024, cpuPercent: 5, threadCount: 20 }),
  record(11, 'PERF_SAMPLE', { javaHeapUsedBytes: 30 * 1024 * 1024, javaHeapMaxBytes: 256 * 1024 * 1024, processCpuPercent: 15, threadCount: 24 }),
  record(12, 'PERF_SAMPLE', { heapUsedBytes: 20 * 1024 * 1024, heapMaxBytes: 256 * 1024 * 1024, cpuPercent: 10, threadCount: 22 }, { package: 'com.example.other' }),
  record(13, 'FREEZE', { durationMs: 3000, stackTrace: 'at com.example.app.Main.freeze(Main.kt:42)' }),
  record(14, 'NETWORK', { method: 'GET', host: 'api.example.com', path: '/items', statusCode: 500, durationMs: 240 }),
  record(15, 'NETWORK', { method: 'POST', host: 'api.example.com', path: '/save', statusCode: 200, durationMs: 4500 }),
  record(16, 'NETWORK', { method: 'GET', host: 'bad.example.com', path: '/', statusCode: 0, durationMs: 900, failureType: 'UnknownHost' })
];

test('perf samples hidden by default, shown by toggle or explicit type', () => {
  const all = [...events, ...perfEvents];
  const shown = filterEvents(all, EMPTY_FILTERS);
  assert.equal(shown.some(r => r.event.type === 'PERF_SAMPLE'), false);
  assert.equal(shown.some(r => r.event.type === 'FREEZE'), true);
  const toggled = filterEvents(all, { ...EMPTY_FILTERS, showPerfSamples: true });
  assert.equal(toggled.filter(r => r.event.type === 'PERF_SAMPLE').length, 3);
  const explicit = filterEvents(all, { ...EMPTY_FILTERS, type: 'PERF_SAMPLE' });
  assert.deepEqual(explicit.map(r => r.receiveSequence), [12, 11, 10]);
});

test('type filter offers stage 6 types before any arrive', () => {
  assert.deepEqual(typesOf(events), KNOWN_EVENT_TYPES);
  for (const type of ['PERF_SAMPLE', 'FREEZE', 'FRAME', 'LIFECYCLE', 'NETWORK']) {
    assert.equal(typesOf([]).includes(type), true, type);
  }
  assert.equal(typesOf([record(20, 'CUSTOM')]).includes('CUSTOM'), true);
});

test('perf payload aliases and summary line', () => {
  const sample = perfSampleOf(perfEvents[1]);
  assert.equal(sample.heapUsedBytes, 30 * 1024 * 1024);
  assert.equal(sample.heapMaxBytes, 256 * 1024 * 1024);
  assert.equal(sample.cpuPercent, 15);
  assert.match(eventSummary(perfEvents[1]), /Heap 30 MB of 256 MB, CPU 15\.0%, 24 threads/);
  assert.equal(formatBytes(1536), '1.5 KB');
  assert.equal(formatBytes(null), 'Not reported');
});

test('perf summary from loaded events picks newest sample package', () => {
  const summary = perfSummaryFromEvents(perfEvents);
  // Newest sample is com.example.other, so only its one sample counts.
  assert.equal(summary.packageName, 'com.example.other');
  assert.equal(summary.sampleCount, 1);
  const app = perfSummaryFromEvents(perfEvents, 'com.example.app');
  assert.equal(app.sampleCount, 2);
  assert.equal(app.latest.threadCount, 24);
  assert.equal(app.heapUsed.min, 10 * 1024 * 1024);
  assert.equal(app.heapUsed.max, 30 * 1024 * 1024);
  assert.equal(app.heapUsed.average, 20 * 1024 * 1024);
  assert.equal(app.cpu.average, 10);
  assert.deepEqual(app.cpuSeries, [5, 15]);
  assert.equal(app.freezeCount, 1);
  assert.equal(app.latestFreeze.receiveSequence, 13);
  assert.equal(app.networkFailureCount, 2);
  assert.equal(app.latestNetworkFailure.receiveSequence, 16);
  assert.equal(app.networkSlowCount, 1);
  const empty = perfSummaryFromEvents(events, 'com.example.app');
  assert.equal(empty.sampleCount, 0);
  assert.equal(empty.latest, null);
});

test('network failure and slow rules', () => {
  assert.equal(isNetworkFailure(perfEvents[4]), true, 'status 500');
  assert.equal(isNetworkFailure(perfEvents[5]), false, 'slow success is not a failure');
  assert.equal(isNetworkSlow(perfEvents[5]), true, '4500 ms is slow');
  assert.equal(isNetworkFailure(perfEvents[6]), true, 'failure type and status 0');
  assert.equal(isNetworkFailure(events[1]), false, 'log is not network');
  assert.match(eventSummary(perfEvents[4]), /GET api\.example\.com\/items, status 500, 240 ms/);
  assert.match(eventSummary(perfEvents[6]), /failed, UnknownHost/);
});

test('stage 6 summaries and detail fields', () => {
  assert.match(eventSummary(perfEvents[3]), /Main thread blocked 3\.0 s/);
  assert.match(stackTraceText(perfEvents[3]), /Main\.freeze/);
  const freeze = Object.fromEntries(detailFields(perfEvents[3]).map(f => [f.label, f.value]));
  assert.equal(freeze['Blocked for'], '3.0 s');

  const frame = record(21, 'FRAME', { frameCount: 300, smoothCount: 280, slowCount: 18, frozenCount: 2, worstFrameMs: 180 });
  assert.match(eventSummary(frame), /18 slow, 2 frozen, of 300 frames, worst 180 ms/);
  const frameFields = Object.fromEntries(detailFields(frame).map(f => [f.label, f.value]));
  assert.equal(frameFields['Slow frames'], '18');
  assert.equal(frameFields['Worst frame'], '180 ms');

  const life = record(22, 'LIFECYCLE', { activity: 'MainActivity', transition: 'resumed' });
  assert.equal(eventSummary(life), 'MainActivity resumed');
  const lifeFields = Object.fromEntries(detailFields(life).map(f => [f.label, f.value]));
  assert.equal(lifeFields.Activity, 'MainActivity');
  assert.equal(lifeFields.Transition, 'resumed');

  const net = Object.fromEntries(detailFields(perfEvents[4]).map(f => [f.label, f.value]));
  assert.equal(net.Method, 'GET');
  assert.equal(net.Host, 'api.example.com');
  assert.equal(net.Path, '/items');
  assert.equal(net.Status, '500');
  assert.equal(net.Duration, '240 ms');

  const perf = Object.fromEntries(detailFields(perfEvents[0]).map(f => [f.label, f.value]));
  assert.equal(perf['Heap used'], '10 MB');
  assert.equal(perf['Heap max'], '256 MB');
  assert.equal(perf.CPU, '5.0%');
  assert.equal(perf.Threads, '20');
});

test('chart points scale, flip y, and handle flat and single series', () => {
  assert.deepEqual(chartPoints([], 100, 50), []);
  assert.deepEqual(chartPoints([7], 100, 50), [{ x: 50, y: 25 }]);
  const flat = chartPoints([3, 3, 3], 100, 50, 0);
  assert.deepEqual(flat.map(p => p.y), [25, 25, 25]);
  const rising = chartPoints([0, 50, 100], 100, 50, 0);
  assert.deepEqual(rising, [{ x: 0, y: 50 }, { x: 50, y: 25 }, { x: 100, y: 0 }]);
  const padded = chartPoints([0, 100], 100, 50, 10);
  assert.deepEqual(padded, [{ x: 10, y: 40 }, { x: 90, y: 10 }]);
  assert.equal(chartPolyline([0, 100], 100, 50, 0), '0,50 100,0');
});

test('channel perf summary tolerates nested and flat shapes', () => {
  const nested = channelPerfSummary({
    packageName: 'com.example.app',
    sampleCount: 12,
    latestSample: perfEvents[1],
    heapUsed: { minBytes: 100, maxBytes: 300, averageBytes: 200 },
    cpu: { min: 1, max: 9, average: 5 }
  });
  assert.equal(nested.packageName, 'com.example.app');
  assert.equal(nested.sampleCount, 12);
  assert.equal(nested.heapUsed.average, 200);
  assert.equal(nested.cpu.max, 9);
  assert.equal(nested.latest.cpuPercent, 15);
  assert.equal(nested.latestSample.receiveSequence, 11);

  const flat = channelPerfSummary({
    summary: {
      heapUsedMinBytes: 100, heapUsedMaxBytes: 300, heapUsedAverageBytes: 200,
      cpuMinPercent: 1, cpuMaxPercent: 9, cpuAveragePercent: 5,
      heapUsedBytes: 250, heapMaxBytes: 1000, cpuPercent: 7, threadCount: 9
    }
  });
  assert.equal(flat.heapUsed.min, 100);
  assert.equal(flat.cpu.average, 5);
  assert.equal(flat.latest.heapUsedBytes, 250);
  assert.equal(channelPerfSummary({ ok: true }), null);
  assert.equal(channelPerfSummary(null), null);
});
