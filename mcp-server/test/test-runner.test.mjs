import test from 'node:test';
import assert from 'node:assert/strict';
import { runDebugTestPlan } from '../dist/testRunner.js';

function fakeChannel() {
  let newest = 10;
  const events = [];
  return {
    events,
    push(type, message) {
      newest += 1;
      events.push({ receiveSequence: newest, event: { type, packageName: 'com.example.app', payload: { message } } });
    },
    async getStatus() { return { newestReceiveSequence: newest, storedEventCount: events.length, crashCount: 0, freezeCount: 0, networkFailureCount: 0, approvedAppCount: 1, pendingAppCount: 0, droppedEventCount: 0 }; },
    async listEvents({ afterSequence }) { return { events: events.filter(e => e.receiveSequence > afterSequence), nextCursor: newest, hasMore: false }; },
    async getLatestCrash() { return { event: null }; },
    async getLatestFreeze() { return { event: null }; },
    async getPerfSummary() { return { sample: null }; },
    async listNetworkFailures() { return { events: [] }; },
  };
}

test('runner launches, waits after marker and asserts message', async () => {
  const channel = fakeChannel();
  const report = await runDebugTestPlan({
    name: 'smoke', packageName: 'com.example.app',
    steps: [
      { kind: 'launch', packageName: 'com.example.app' },
      { kind: 'waitForEvent', types: ['HELLO'], timeoutSeconds: 1, messageContains: 'started' },
      { kind: 'assertNoEvent', types: ['CRASH'], timeoutSeconds: 1 },
    ],
  }, {
    channel,
    launch: async () => { channel.push('HELLO', 'App started'); return { newestReceiveSequence: 10 }; },
  });
  assert.equal(report.passed, true);
  assert.equal(report.steps.length, 3);
});

test('runner stops at failed assertion and reports it', async () => {
  const channel = fakeChannel();
  const report = await runDebugTestPlan({
    name: 'fail', steps: [
      { kind: 'assertCount', field: 'crashCount', equals: 2 },
      { kind: 'snapshot' },
    ],
  }, { channel, launch: async () => ({}) });
  assert.equal(report.passed, false);
  assert.equal(report.steps.length, 1);
});
