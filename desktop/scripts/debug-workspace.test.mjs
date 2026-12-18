import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  EMPTY_FILTERS,
  countNewEvents,
  detailFields,
  eventSummary,
  filterEvents,
  mergeEvents,
  packagesOf,
  stackTraceText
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
