import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  DroidBridgeWeb,
  errorToPayload,
  installErrorHandlers,
  normalizeLogOptions,
  rejectionToPayload,
  windowErrorToPayload,
} from '../dist/esm/web.js';

test('normalizeLogOptions accepts a plain message', () => {
  assert.deepEqual(normalizeLogOptions(['hello']), {
    level: 'INFO',
    tag: 'Capacitor',
    message: 'hello',
  });
});

test('normalizeLogOptions accepts level, tag and message', () => {
  assert.deepEqual(normalizeLogOptions(['warn', 'Net', 'slow']), {
    level: 'WARN',
    tag: 'Net',
    message: 'slow',
  });
});

test('normalizeLogOptions accepts an options object and fixes bad levels', () => {
  assert.deepEqual(
    normalizeLogOptions([{ level: 'loud', tag: 'App', message: 'x' }]),
    { level: 'INFO', tag: 'App', message: 'x' },
  );
});

test('normalizeLogOptions caps tag and message length', () => {
  const entry = normalizeLogOptions([
    { tag: 't'.repeat(200), message: 'm'.repeat(9000) },
  ]);
  assert.equal(entry.tag.length, 64);
  assert.equal(entry.message.length, 4000);
});

test('errorToPayload keeps message and stack from an Error', () => {
  const error = new Error('boom');
  const payload = errorToPayload(error, { source: 'test' });
  assert.equal(payload.message, 'boom');
  assert.equal(payload.source, 'test');
  assert.match(payload.stackTrace, /boom/);
});

test('errorToPayload prefixes context and appends the cause chain', () => {
  const inner = new Error('inner failed');
  const outer = new Error('outer failed', { cause: inner });
  const payload = errorToPayload(outer, { message: 'checkout' });
  assert.equal(payload.message, 'checkout: outer failed');
  assert.match(payload.stackTrace, /Caused by: inner failed/);
});

test('errorToPayload handles strings, objects and empty values', () => {
  assert.equal(errorToPayload('plain string').message, 'plain string');
  assert.equal(
    errorToPayload({ message: 'obj', stack: 'at x' }).stackTrace,
    'at x',
  );
  assert.equal(errorToPayload({ code: 7 }).message, '{"code":7}');
  assert.equal(errorToPayload(undefined).message, 'Unknown error');
  assert.equal(errorToPayload(null).message, 'Unknown error');
  assert.equal(errorToPayload(42).message, '42');
});

test('errorToPayload caps message and stack length', () => {
  const error = new Error('m'.repeat(3000));
  error.stack = 's'.repeat(40000);
  const payload = errorToPayload(error);
  assert.equal(payload.message.length, 1000);
  assert.equal(payload.stackTrace.length, 24000);
});

test('windowErrorToPayload prefers the error object', () => {
  const payload = windowErrorToPayload({ error: new Error('win boom') });
  assert.equal(payload.message, 'win boom');
  assert.equal(payload.source, 'window.onerror');
});

test('windowErrorToPayload falls back to message and place', () => {
  const payload = windowErrorToPayload({
    message: 'Script error.',
    filename: 'app.js',
    lineno: 12,
    colno: 3,
  });
  assert.equal(payload.message, 'Script error. at app.js:12:3');
});

test('rejectionToPayload uses the rejection reason', () => {
  const payload = rejectionToPayload({ reason: new Error('nope') });
  assert.equal(payload.message, 'nope');
  assert.equal(payload.source, 'unhandledrejection');
  assert.equal(
    rejectionToPayload({}).message,
    'Unhandled promise rejection',
  );
});

function fakeTarget() {
  const listeners = new Map();
  return {
    addEventListener(type, listener) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(listener);
    },
    removeEventListener(type, listener) {
      listeners.get(type)?.delete(listener);
    },
    fire(type, event) {
      for (const listener of listeners.get(type) ?? []) listener(event);
    },
    count(type) {
      return listeners.get(type)?.size ?? 0;
    },
  };
}

test('installErrorHandlers forwards error and rejection events', () => {
  const target = fakeTarget();
  const seen = [];
  const uninstall = installErrorHandlers((payload) => seen.push(payload), {
    target,
  });
  target.fire('error', { error: new Error('first') });
  target.fire('unhandledrejection', { reason: 'second' });
  assert.deepEqual(
    seen.map((payload) => payload.message),
    ['first', 'second'],
  );
  assert.deepEqual(
    seen.map((payload) => payload.source),
    ['window.onerror', 'unhandledrejection'],
  );
  uninstall();
  assert.equal(target.count('error'), 0);
  assert.equal(target.count('unhandledrejection'), 0);
  target.fire('error', { error: new Error('gone') });
  assert.equal(seen.length, 2);
});

test('installErrorHandlers installs once per target and can reinstall', () => {
  const target = fakeTarget();
  const seen = [];
  const first = installErrorHandlers((payload) => seen.push(payload), {
    target,
  });
  installErrorHandlers((payload) => seen.push(payload), { target });
  target.fire('error', { error: new Error('once') });
  assert.equal(seen.length, 1);
  first();
  const second = installErrorHandlers((payload) => seen.push(payload), {
    target,
  });
  target.fire('error', { error: new Error('again') });
  assert.equal(seen.length, 2);
  second();
});

test('installErrorHandlers survives a throwing capture function', () => {
  const target = fakeTarget();
  const uninstall = installErrorHandlers(
    () => {
      throw new Error('capture broke');
    },
    { target },
  );
  target.fire('error', { error: new Error('host still fine') });
  uninstall();
});

test('web fallback relayState reports unavailable', async () => {
  const web = new DroidBridgeWeb();
  assert.deepEqual(await web.relayState(), {
    state: 'unavailable',
    deliveredCount: 0,
    waitingCount: 0,
    available: false,
  });
});

test('web fallback quiet methods resolve and crash rejects', async () => {
  const web = new DroidBridgeWeb();
  await web.setBuildLabel({ label: 'example' });
  await web.sendNow();
  await web.setPerformanceEnabled({ enabled: false });
  await web.recordNetwork({
    method: 'GET',
    url: 'https://example.com/health',
    statusCode: 200,
    durationMs: 12,
  });
  await assert.rejects(
    () => web.triggerNativeCrash({ message: 'test' }),
    /only available in an Android debug build/,
  );
});
