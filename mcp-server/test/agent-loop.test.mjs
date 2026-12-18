import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SNAPSHOT_STACK_TRACE_CAP_CHARS,
  assertValidPackageName,
  getDebugSnapshot,
  listRecentDebugEvents,
  markerFromLaunchReply,
  waitForDebugEvent,
} from '../dist/agentLoop.js';

// Fake channel only. It proves the agent loop composition, polling and
// trimming in the MCP server, not phone behaviour. listEvents mirrors the
// phone contract: oldest first, after a sequence, package filtered on the
// phone, paged with nextCursor and hasMore.
const record = (receiveSequence, type = 'HELLO', pkg = 'com.example.app', payload = {}) => ({
  receiveSequence,
  event: {
    protocol: 'droidbridge-debug',
    version: 1,
    event_id: 'evt-' + receiveSequence,
    session_id: 'session-a',
    build_id: 'build-a',
    package: pkg,
    timestamp: 1766000000000 + receiveSequence,
    sequence: receiveSequence,
    type,
    severity: 'info',
    recovered: false,
    payload,
  },
});

function fakeChannel({ events = [], crash, freeze, perf, network, errors = {} } = {}) {
  const calls = [];
  const newest = () => (events.length ? Math.max(...events.map(r => r.receiveSequence)) : null);
  const latestOfType = (type, packageName) => {
    const matches = events.filter(r =>
      r.event.type === type && (!packageName || r.event.package === packageName));
    return matches.length ? matches[matches.length - 1] : null;
  };
  return {
    calls,
    events,
    async getStatus() {
      calls.push(['getStatus']);
      if (errors.status) throw new Error(errors.status);
      return {
        requestId: 'req-status',
        ok: true,
        operation: 'get_status',
        companionVersion: 'fake',
        debugProtocolVersion: '1',
        sessionExpiresAt: Date.now() + 3600000,
        storedEventCount: events.length,
        droppedEventCount: 0,
        crashCount: events.filter(r => r.event.type === 'CRASH').length,
        freezeCount: events.filter(r => r.event.type === 'FREEZE').length,
        networkFailureCount: 0,
        approvedAppCount: 1,
        pendingAppCount: 0,
        newestReceiveSequence: newest(),
      };
    },
    async listEvents(params = {}) {
      calls.push(['listEvents', params]);
      const after = params.afterSequence ?? 0;
      const limit = params.limit ?? 100;
      const matching = events
        .filter(r => r.receiveSequence > after)
        .filter(r => !params.packageName || r.event.package === params.packageName)
        .sort((a, b) => a.receiveSequence - b.receiveSequence);
      const page = matching.slice(0, limit);
      return {
        requestId: 'req-list',
        ok: true,
        operation: 'list_events',
        events: page,
        nextCursor: page.length ? page[page.length - 1].receiveSequence : null,
        hasMore: matching.length > page.length,
      };
    },
    async getLatestCrash(packageName) {
      calls.push(['getLatestCrash', packageName]);
      if (errors.crash) throw new Error(errors.crash);
      return { ok: true, operation: 'get_latest_crash', event: crash ?? latestOfType('CRASH', packageName) };
    },
    async getLatestFreeze(packageName) {
      calls.push(['getLatestFreeze', packageName]);
      if (errors.freeze) throw new Error(errors.freeze);
      return { ok: true, operation: 'get_latest_freeze', event: freeze ?? latestOfType('FREEZE', packageName) };
    },
    async getPerfSummary(params = {}) {
      calls.push(['getPerfSummary', params]);
      if (errors.perf) throw new Error(errors.perf);
      return perf ?? { ok: true, operation: 'get_perf_summary', sampleCount: 3 };
    },
    async listNetworkFailures(params = {}) {
      calls.push(['listNetworkFailures', params]);
      if (errors.network) throw new Error(errors.network);
      const failures = network ?? [];
      return {
        ok: true,
        operation: 'list_network_failures',
        events: failures.slice(0, params.limit ?? 20),
        scannedNetworkEventCount: failures.length,
        slowThresholdMs: 3000,
        note: 'fake',
      };
    },
  };
}

test('package name validation and launch marker reading', () => {
  assert.equal(assertValidPackageName('com.example.app'), 'com.example.app');
  assert.equal(assertValidPackageName('com.example.my_app2'), 'com.example.my_app2');
  for (const bad of ['', 'com.example-app', 'com..app', '9com.example', 'com.example.', 'com example', 'com/example']) {
    assert.throws(() => assertValidPackageName(bad), /packageName/, bad);
  }
  assert.equal(markerFromLaunchReply({ newestReceiveSequence: 152, sequence: 9 }), 152);
  assert.equal(markerFromLaunchReply({ markerSequence: 40 }), 40);
  assert.equal(markerFromLaunchReply({ launched: true }), null);
  assert.equal(markerFromLaunchReply(null), null);
  assert.equal(markerFromLaunchReply({ newestReceiveSequence: '152' }), null);
});

test('wait finds the earliest match after the marker, ignoring older and wrong type', async () => {
  const channel = fakeChannel({
    events: [
      record(5, 'CRASH'), // before the marker, must never count
      record(11, 'LOG'), // after the marker, wrong type
      record(12, 'CRASH', 'com.other.app'), // after the marker, wrong package
    ],
  });
  let sleeps = 0;
  const result = await waitForDebugEvent(
    channel,
    { types: ['CRASH', 'FREEZE'], packageName: 'com.example.app', afterSequence: 10, timeoutSeconds: 30 },
    {
      pollIntervalMs: 1,
      sleep: async () => {
        sleeps += 1;
        if (sleeps === 1) {
          channel.events.push(record(13, 'FREEZE'), record(14, 'CRASH'));
        }
      },
    },
  );
  assert.equal(result.found, true);
  assert.equal(result.event.receiveSequence, 13, 'earliest matching event after the marker');
  assert.equal(result.event.event.type, 'FREEZE');
  assert.equal(result.afterSequence, 10);
  assert.equal(result.markerFromStatus, false);
  assert.equal(result.newestReceiveSequence, 14);
  assert.equal(result.counts.crashCount, 3);
  assert.ok(sleeps >= 1, 'it polled instead of answering from old events');
});

test('wait without a marker uses the current newest sequence as the marker', async () => {
  const channel = fakeChannel({ events: [record(7, 'CRASH')] });
  let appended = false;
  const result = await waitForDebugEvent(
    channel,
    { types: ['hello'], timeoutSeconds: 30 },
    {
      pollIntervalMs: 1,
      sleep: async () => {
        if (!appended) {
          appended = true;
          channel.events.push(record(8, 'HELLO'));
        }
      },
    },
  );
  assert.equal(result.found, true);
  assert.equal(result.event.receiveSequence, 8);
  assert.equal(result.afterSequence, 7, 'marker came from status');
  assert.equal(result.markerFromStatus, true);
  assert.deepEqual(result.types, ['HELLO'], 'types are normalised');
});

test('wait timeout returns found false with newest sequence and counts', async () => {
  const channel = fakeChannel({
    events: [record(18, 'HELLO'), record(19, 'LOG'), record(20, 'CRASH')],
  });
  const result = await waitForDebugEvent(
    channel,
    { types: ['CRASH'], afterSequence: 20, timeoutSeconds: 0.05 },
    { pollIntervalMs: 5 },
  );
  assert.equal(result.found, false);
  assert.equal(result.event, null);
  assert.equal(result.newestReceiveSequence, 20);
  assert.equal(result.counts.storedEventCount, 3);
  assert.equal(result.counts.crashCount, 1);
  assert.match(result.note, /no event in this window/);
});

test('wait rejects an empty type list and a timeout over the cap', async () => {
  const channel = fakeChannel();
  await assert.rejects(waitForDebugEvent(channel, { types: [] }), /types/);
  await assert.rejects(waitForDebugEvent(channel, { types: ['CRASH'], timeoutSeconds: 121 }), /120/);
  await assert.rejects(waitForDebugEvent(channel, { types: ['CRASH'], afterSequence: -1 }), /afterSequence/);
  assert.equal(channel.calls.length, 0, 'invalid input must not reach the channel');
});

test('snapshot trims stack traces, caps sections and tolerates older phone errors', async () => {
  const longTrace = 'java.lang.RuntimeException: Boom\n' + 'x'.repeat(9000);
  const events = [];
  for (let seq = 1; seq <= 15; seq++) events.push(record(seq, 'LOG'));
  events.push(record(16, 'CRASH', 'com.example.app', { message: 'Boom', stackTrace: longTrace }));
  const channel = fakeChannel({
    events,
    perf: { ok: true, operation: 'get_perf_summary', sampleCount: 5, note: 'y'.repeat(6000) },
    network: [
      record(14, 'NETWORK', 'com.example.app', { host: 'bad.example.com', statusCode: 0 }),
      record(15, 'NETWORK', 'com.example.app', { host: 'slow.example.com', statusCode: 200, durationMs: 4200 }),
    ],
    errors: { freeze: 'Unknown operation get_latest_freeze' },
  });

  const snapshot = await getDebugSnapshot(channel, { packageName: 'com.example.app' });
  assert.equal(snapshot.newestReceiveSequence, 16);
  assert.equal(snapshot.counts.crashCount, 1);
  assert.equal(snapshot.status.companionVersion, 'fake');

  assert.equal(snapshot.latestCrash.receiveSequence, 16);
  assert.equal(snapshot.latestCrash.truncated, true);
  assert.deepEqual(snapshot.latestCrash.truncatedFields, ['payload.stackTrace']);
  assert.ok(
    snapshot.latestCrash.event.payload.stackTrace.length <
      SNAPSHOT_STACK_TRACE_CAP_CHARS + 100,
    'stack trace capped near the limit, got ' + snapshot.latestCrash.event.payload.stackTrace.length,
  );
  assert.match(snapshot.latestCrash.event.payload.stackTrace, /truncated at 4000/);
  assert.equal(snapshot.latestCrash.event.payload.message, 'Boom', 'short fields stay whole');

  assert.equal(snapshot.latestFreeze, null);
  assert.match(snapshot.latestFreezeError, /Unknown operation/);

  assert.equal(snapshot.perfSummary.sampleCount, 5);
  assert.deepEqual(snapshot.perfSummaryTruncatedFields, ['note']);
  assert.equal(snapshot.perfSummaryError, undefined);

  assert.equal(snapshot.networkFailures.length, 2);
  assert.equal(snapshot.networkFailuresScannedCount, 2);

  assert.equal(snapshot.recentEvents.length, 10, 'recent section capped at 10');
  assert.equal(snapshot.recentEvents[0].receiveSequence, 16, 'newest first');
  assert.equal(snapshot.recentEvents[9].receiveSequence, 7);
  assert.equal(snapshot.stackTraceCapChars, SNAPSHOT_STACK_TRACE_CAP_CHARS);
  assert.match(snapshot.note, /get_latest_crash/);

  // Every section was limited to the one package.
  assert.deepEqual(
    channel.calls.filter(c => c[0] === 'listNetworkFailures'),
    [['listNetworkFailures', { packageName: 'com.example.app', limit: 5 }]],
  );
});

test('snapshot still returns when perf is missing on an older phone', async () => {
  const channel = fakeChannel({
    events: [record(3, 'HELLO')],
    errors: { perf: 'Unknown operation get_perf_summary', freeze: 'Unknown operation get_latest_freeze' },
  });
  const snapshot = await getDebugSnapshot(channel);
  assert.equal(snapshot.perfSummary, null);
  assert.match(snapshot.perfSummaryError, /get_perf_summary/);
  assert.match(snapshot.latestFreezeError, /get_latest_freeze/);
  assert.equal(snapshot.latestCrash, null);
  assert.equal(snapshot.recentEvents.length, 1);
  assert.equal(snapshot.newestReceiveSequence, 3);
});

test('recent returns newest first with limit cap and type filter', async () => {
  const events = [];
  for (let seq = 1; seq <= 60; seq++) events.push(record(seq, seq % 10 === 0 ? 'CRASH' : 'LOG'));
  const channel = fakeChannel({ events });

  const capped = await listRecentDebugEvents(channel, { limit: 100 });
  assert.equal(capped.limit, 50, 'limit capped at 50');
  assert.equal(capped.events.length, 50);
  assert.equal(capped.events[0].receiveSequence, 60);
  assert.equal(capped.events[49].receiveSequence, 11);
  assert.equal(capped.newestReceiveSequence, 60);
  assert.equal(capped.scanTruncated, false);

  const crashes = await listRecentDebugEvents(channel, { limit: 2, type: 'crash' });
  assert.deepEqual(crashes.events.map(r => r.receiveSequence), [60, 50]);
  assert.equal(crashes.type, 'CRASH');

  const fallback = await listRecentDebugEvents(channel);
  assert.equal(fallback.events.length, 20, 'default limit 20');
  assert.equal(fallback.events[0].receiveSequence, 60);
});

test('recent widens the scan window for sparse package matches', async () => {
  const events = [
    record(10, 'HELLO', 'com.example.app'),
    record(4000, 'LOG', 'com.other.app'),
    record(4999, 'LOG', 'com.other.app'),
    record(5000, 'CRASH', 'com.example.app'),
  ];
  const channel = fakeChannel({ events });
  const result = await listRecentDebugEvents(channel, { limit: 2, packageName: 'com.example.app' });
  assert.deepEqual(result.events.map(r => r.receiveSequence), [5000, 10]);
  assert.equal(result.scannedFromSequence, 0, 'window widened back to the start');
  assert.equal(result.newestReceiveSequence, 5000);
  assert.equal(result.scanTruncated, false);
});
