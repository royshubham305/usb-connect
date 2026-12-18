import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import {
  createPublicKey as nodeCreatePublicKey,
  diffieHellman,
  generateKeyPairSync,
  randomBytes,
} from 'node:crypto';
import {
  DebugChannelClient,
  SLOW_NETWORK_MS,
  SequenceGuard,
  cleanPackageParams,
  cleanPerfSummaryParams,
  filterNetworkFailures,
  isNetworkFailure,
  isNetworkSlow,
  networkFailureScanWindow,
  networkFailuresListParams,
  buildTranscript,
  decryptFrame,
  decryptRaw,
  deriveSessionKeys,
  encryptFrame,
  encryptRaw,
  frameAad,
  frameNonce,
  proofFor,
  verifyProof,
} from '../dist/debugChannel.js';

const secret = Buffer.from('12345678901234567890'); // 20 bytes

test('fixed AES 256 GCM vector', () => {
  // Key 32 bytes of value 7, nonce 12 bytes of value 3, AAD session1|phone|1,
  // plaintext hello crash. This raw vector AAD is the exact string given for
  // the cross language check. Wire frames build AAD with frameAad instead.
  const key = Buffer.alloc(32, 7);
  const nonce = Buffer.alloc(12, 3);
  const { ciphertext, tag } = encryptRaw(key, nonce, 'session1|phone|1', 'hello crash');
  assert.equal(ciphertext.toString('hex'), '4d9bcf6f35083d301b332b');
  assert.equal(tag.toString('hex'), '674a5323808ddd349c487e97126737a1');
  assert.equal(decryptRaw(key, nonce, 'session1|phone|1', ciphertext, tag).toString(), 'hello crash');
});

test('HKDF known vector', () => {
  // Inputs: shared secret bytes 0..31, client nonce 32 bytes of 1,
  // phone nonce 32 bytes of 2, session id session1.
  // Info is DroidBridge debug v1|session1, salt is client nonce then phone nonce.
  const shared = Buffer.from(Array.from({ length: 32 }, (_, i) => i));
  const { clientToPhone, phoneToClient } = deriveSessionKeys(
    shared,
    Buffer.alloc(32, 1),
    Buffer.alloc(32, 2),
    'session1',
  );
  assert.equal(
    Buffer.concat([clientToPhone, phoneToClient]).toString('hex'),
    '3ad57dd27098543bbd0c606cb88f047e2680a339f980644ac504352511650138c' +
      '69b5a6a9117cd9ad1618d81d4d17d0b0dd2c640f3b79cde638cd29485bd5603',
  );
});

test('transcript and proofs, wrong secret rejected', () => {
  const transcript = buildTranscript({
    clientName: 'opencode-mcp',
    clientPublicKey: 'CLIENTKEY',
    clientNonce: 'CLIENTNONCE',
    phonePublicKey: 'PHONEKEY',
    phoneNonce: 'PHONENONCE',
    sessionId: 'session1',
  });
  assert.equal(transcript, '1|opencode-mcp|CLIENTKEY|CLIENTNONCE|PHONEKEY|PHONENONCE|session1');
  const phoneProof = proofFor(secret, 'phone', transcript);
  const clientProof = proofFor(secret, 'client', transcript);
  assert.equal(phoneProof, 's4Eb6PPCAsvXVFz5KzG+u6rx2Xa+PzSwYbKIpow6lTA=');
  assert.equal(clientProof, 'QXXKYztk0gcDRpSE5lt9HKR/qkRNKV1NZfyFUfSsvo4=');
  assert.equal(verifyProof(secret, 'phone', transcript, phoneProof), true);
  assert.equal(verifyProof(secret, 'client', transcript, phoneProof), false);
  const wrong = Buffer.from('09876543210987654321');
  assert.equal(verifyProof(wrong, 'phone', transcript, phoneProof), false);
  assert.equal(verifyProof(secret, 'phone', transcript, 'not base64!!'), false);
  assert.equal(verifyProof(secret, 'phone', transcript, undefined), false);
});

test('frame round trip, tamper and replay rejected', () => {
  const key = Buffer.alloc(32, 9);
  assert.equal(frameAad('session1', 'phone', 1), '1|session1|phone|1');
  assert.equal(frameNonce('client', 1).toString('hex'), '434c4e540000000000000001');
  assert.equal(frameNonce('phone', 2).toString('hex'), '50484f4e0000000000000002');
  const frame = encryptFrame(key, 'session1', 'phone', 1, '{"ok":true}');
  assert.equal(frame.version, '1');
  assert.equal(decryptFrame(key, 'session1', 'phone', frame), '{"ok":true}');

  const tampered = { ...frame, ciphertext: Buffer.from(frame.ciphertext, 'base64').map((b, i) => (i === 0 ? b ^ 1 : b)).toString('base64') };
  assert.throws(() => decryptFrame(key, 'session1', 'phone', tampered), /integrity/);
  assert.throws(() => decryptFrame(key, 'other', 'phone', frame), /session mismatch/);
  assert.throws(() => decryptFrame(key, 'session1', 'client', frame), /integrity/);
  assert.throws(() => decryptFrame(key, 'session1', 'phone', { ...frame, sequence: 2 }), /integrity/);

  const guard = new SequenceGuard();
  guard.accept(1);
  assert.throws(() => guard.accept(1), /Replayed/);
  assert.throws(() => guard.check(1), /Replayed/);
  guard.accept(3);
  assert.throws(() => guard.accept(2), /Replayed/);
  assert.equal(guard.lastAccepted, 3);
});

// Simulation only. This mock phone implements the phone side with the same
// exported helpers, so it proves the client flow, not phone compatibility.
test('mock phone handshake and get_status, session reused', async t => {
  let handshakes = 0;
  let requests = 0;
  const sessions = new Map();
  const phone = createServer(async (req, res) => {
    const send = (data, status = 200) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(data));
    };
    let raw = '';
    for await (const chunk of req) raw += chunk;
    if (req.headers.authorization !== 'Bearer test-token') return send({ ok: false, error: 'Unauthorized' }, 401);
    const body = JSON.parse(raw || '{}');
    if (req.url === '/debug/handshake/start') {
      handshakes++;
      assert.equal(body.version, '1');
      assert.equal(body.clientName, 'opencode-mcp');
      const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
      const phonePublicKey = keys.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
      const phoneNonce = randomBytes(32);
      const sessionId = 'mock-session-' + handshakes;
      const transcript = buildTranscript({
        clientName: body.clientName,
        clientPublicKey: body.publicKey,
        clientNonce: body.nonce,
        phonePublicKey,
        phoneNonce: phoneNonce.toString('base64'),
        sessionId,
      });
      const shared = diffieHellman({
        privateKey: keys.privateKey,
        publicKey: nodeCreatePublicKey({ key: Buffer.from(body.publicKey, 'base64'), format: 'der', type: 'spki' }),
      });
      const derived = deriveSessionKeys(shared, Buffer.from(body.nonce, 'base64'), phoneNonce, sessionId);
      sessions.set(sessionId, { transcript, ...derived, phoneSequence: 0, clientGuard: new SequenceGuard(), active: false });
      return send({
        ok: true,
        version: '1',
        sessionId,
        publicKey: phonePublicKey,
        nonce: phoneNonce.toString('base64'),
        proof: proofFor(secret, 'phone', transcript),
        expiresAt: Date.now() + 3600000,
      });
    }
    if (req.url === '/debug/handshake/finish') {
      const session = sessions.get(body.sessionId);
      if (!session || !verifyProof(secret, 'client', session.transcript, body.proof)) {
        return send({ ok: false, error: 'Bad proof' }, 401);
      }
      session.active = true;
      return send({ ok: true, sessionId: body.sessionId, expiresAt: Date.now() + 3600000 });
    }
    if (req.url === '/debug/request') {
      requests++;
      const session = sessions.get(body.sessionId);
      if (!session?.active) return send({ ok: false, error: 'No session' }, 401);
      session.clientGuard.accept(body.sequence);
      const request = JSON.parse(decryptFrame(session.clientToPhone, body.sessionId, 'client', body));
      assert.equal(request.operation, 'get_status');
      assert.deepEqual(request.params, {});
      session.phoneSequence += 1;
      return send(encryptFrame(session.phoneToClient, body.sessionId, 'phone', session.phoneSequence, JSON.stringify({
        requestId: request.requestId,
        ok: true,
        operation: 'get_status',
        companionVersion: 'mock',
        debugProtocolVersion: '1',
        sessionExpiresAt: Date.now() + 3600000,
        storedEventCount: null,
        storedEventsNote: 'Stored events arrive in a later stage.',
      })));
    }
    return send({ ok: false, error: 'Not found' }, 404);
  });
  await new Promise(r => phone.listen(0, '127.0.0.1', r));
  t.after(() => phone.close());
  const target = { host: '127.0.0.1', port: phone.address().port, token: 'test-token', setupKey: secret };
  const client = new DebugChannelClient('opencode-mcp');
  const first = await client.getStatus(target);
  assert.equal(first.companionVersion, 'mock');
  assert.equal(first.storedEventCount, null);
  assert.equal(first.droppedEventCount, null);
  assert.equal(first.crashCount, null);
  assert.equal(first.newestReceiveSequence, null);
  const second = await client.getStatus(target);
  assert.equal(second.ok, true);
  assert.equal(handshakes, 1, 'session should be reused');
  assert.equal(requests, 2);

  // Wrong secret must fail the phone proof check, with no plain fallback.
  const wrongClient = new DebugChannelClient('opencode-mcp');
  await assert.rejects(
    wrongClient.getStatus({ ...target, setupKey: Buffer.from('09876543210987654321') }),
    /Phone proof mismatch/,
  );
});

// Simulation only, same mock phone approach as above. It proves request
// shapes and response handling in the MCP client, not phone behaviour.
const sampleRecord = (id, receiveSequence, type = 'crash') => ({
  receiveSequence,
  event: {
    protocol: 'droidbridge-debug',
    version: 1,
    event_id: id,
    session_id: 'session-a',
    build_id: 'build-a',
    package: 'com.example.app',
    timestamp: 1766000000000,
    sequence: receiveSequence,
    type,
    severity: 'error',
    recovered: true,
    payload: {
      message: 'Boom',
      stackTrace: 'java.lang.RuntimeException: Boom\n\tat com.example.app.Main.crash(Main.kt:10)',
    },
  },
});

async function makeMockPhone(t, respond) {
  const requests = [];
  let handshakes = 0;
  const sessions = new Map();
  const phone = createServer(async (req, res) => {
    const send = (data, status = 200) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(data));
    };
    let raw = '';
    for await (const chunk of req) raw += chunk;
    if (req.headers.authorization !== 'Bearer test-token') return send({ ok: false, error: 'Unauthorized' }, 401);
    const body = JSON.parse(raw || '{}');
    if (req.url === '/debug/handshake/start') {
      handshakes++;
      const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
      const phonePublicKey = keys.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
      const phoneNonce = randomBytes(32);
      const sessionId = 'mock-session-' + handshakes;
      const transcript = buildTranscript({
        clientName: body.clientName,
        clientPublicKey: body.publicKey,
        clientNonce: body.nonce,
        phonePublicKey,
        phoneNonce: phoneNonce.toString('base64'),
        sessionId,
      });
      const shared = diffieHellman({
        privateKey: keys.privateKey,
        publicKey: nodeCreatePublicKey({ key: Buffer.from(body.publicKey, 'base64'), format: 'der', type: 'spki' }),
      });
      const derived = deriveSessionKeys(shared, Buffer.from(body.nonce, 'base64'), phoneNonce, sessionId);
      sessions.set(sessionId, { transcript, ...derived, phoneSequence: 0, clientGuard: new SequenceGuard(), active: false });
      return send({
        ok: true,
        version: '1',
        sessionId,
        publicKey: phonePublicKey,
        nonce: phoneNonce.toString('base64'),
        proof: proofFor(secret, 'phone', transcript),
        expiresAt: Date.now() + 3600000,
      });
    }
    if (req.url === '/debug/handshake/finish') {
      const session = sessions.get(body.sessionId);
      if (!session || !verifyProof(secret, 'client', session.transcript, body.proof)) {
        return send({ ok: false, error: 'Bad proof' }, 401);
      }
      session.active = true;
      return send({ ok: true, sessionId: body.sessionId, expiresAt: Date.now() + 3600000 });
    }
    if (req.url === '/debug/request') {
      const session = sessions.get(body.sessionId);
      if (!session?.active) return send({ ok: false, error: 'No session' }, 401);
      session.clientGuard.accept(body.sequence);
      const request = JSON.parse(decryptFrame(session.clientToPhone, body.sessionId, 'client', body));
      requests.push(request);
      session.phoneSequence += 1;
      return send(encryptFrame(session.phoneToClient, body.sessionId, 'phone', session.phoneSequence, JSON.stringify({
        requestId: request.requestId,
        ok: true,
        operation: request.operation,
        ...respond(request),
      })));
    }
    return send({ ok: false, error: 'Not found' }, 404);
  });
  await new Promise(r => phone.listen(0, '127.0.0.1', r));
  t.after(() => phone.close());
  return {
    client: new DebugChannelClient('opencode-mcp'),
    target: { host: '127.0.0.1', port: phone.address().port, token: 'test-token', setupKey: secret },
    requests,
    handshakes: () => handshakes,
  };
}

test('mock phone status counts, list, get and latest crash', async t => {
  const phone = await makeMockPhone(t, request => {
    if (request.operation === 'get_status') {
      return {
        companionVersion: 'mock',
        debugProtocolVersion: '1',
        sessionExpiresAt: Date.now() + 3600000,
        storedEventCount: 3,
        droppedEventCount: 1,
        crashCount: 2,
        approvedAppCount: 1,
        pendingAppCount: 0,
        newestReceiveSequence: 9,
      };
    }
    if (request.operation === 'list_events') {
      return {
        events: [sampleRecord('evt-1', 7), sampleRecord('evt-2', 9, 'log')],
        nextCursor: 9,
        hasMore: true,
      };
    }
    if (request.operation === 'get_event') return { event: sampleRecord(request.params.eventId, 7) };
    if (request.operation === 'get_latest_crash') {
      return { event: request.params.packageName === 'com.example.none' ? null : sampleRecord('evt-1', 7) };
    }
    throw new Error('Unexpected operation ' + request.operation);
  });

  const status = await phone.client.getStatus(phone.target);
  assert.equal(status.storedEventCount, 3);
  assert.equal(status.droppedEventCount, 1);
  assert.equal(status.crashCount, 2);
  assert.equal(status.approvedAppCount, 1);
  assert.equal(status.pendingAppCount, 0);
  assert.equal(status.newestReceiveSequence, 9);

  const page = await phone.client.listEvents(phone.target, {
    afterSequence: 5,
    limit: 2,
    packageName: 'com.example.app',
    type: 'crash',
  });
  assert.equal(page.events.length, 2);
  assert.equal(page.events[0].event.event_id, 'evt-1');
  assert.equal(page.nextCursor, 9);
  assert.equal(page.hasMore, true);

  const all = await phone.client.listEvents(phone.target);
  assert.equal(all.events.length, 2);

  const one = await phone.client.getEvent(phone.target, 'evt-1');
  assert.equal(one.event.receiveSequence, 7);
  assert.match(one.event.event.payload.stackTrace, /Main\.crash/);

  const crash = await phone.client.getLatestCrash(phone.target);
  assert.equal(crash.event.event.event_id, 'evt-1');
  const none = await phone.client.getLatestCrash(phone.target, 'com.example.none');
  assert.equal(none.event, null);

  assert.deepEqual(
    phone.requests.map(r => [r.operation, r.params]),
    [
      ['get_status', {}],
      ['list_events', { afterSequence: 5, limit: 2, packageName: 'com.example.app', type: 'crash' }],
      ['list_events', {}],
      ['get_event', { eventId: 'evt-1' }],
      ['get_latest_crash', {}],
      ['get_latest_crash', { packageName: 'com.example.none' }],
    ],
  );
  assert.equal(phone.handshakes(), 1, 'session should be reused across operations');
});

test('mock phone error reply passes through, malformed replies rejected', async t => {
  let mode = 'missing';
  const phone = await makeMockPhone(t, () => {
    if (mode === 'missing') return { ok: false, error: 'Event not found.' };
    if (mode === 'badList') return { events: 'nope', nextCursor: null, hasMore: false };
    if (mode === 'badRecord') return { event: { receiveSequence: 'seven', event: {} } };
    if (mode === 'badCrash') return {};
    throw new Error('Unexpected mode ' + mode);
  });

  await assert.rejects(phone.client.getEvent(phone.target, 'missing-id'), /Event not found\./);
  assert.equal(
    phone.requests.filter(r => r.operation === 'get_event').length,
    2,
    'read operations retry once with a fresh session',
  );

  mode = 'badList';
  await assert.rejects(phone.client.listEvents(phone.target, { limit: 5 }), /event list/);
  mode = 'badRecord';
  await assert.rejects(phone.client.getEvent(phone.target, 'evt-1'), /debug event/);
  mode = 'badCrash';
  await assert.rejects(phone.client.getLatestCrash(phone.target), /debug crash/);

  const before = phone.requests.length;
  await assert.rejects(phone.client.listEvents(phone.target, { limit: 0 }), /limit/);
  await assert.rejects(phone.client.listEvents(phone.target, { afterSequence: -1 }), /afterSequence/);
  await assert.rejects(phone.client.getEvent(phone.target, ''), /eventId/);
  assert.equal(phone.requests.length, before, 'invalid params must not reach the phone');
});

const networkRecord = (id, receiveSequence, payload) => ({
  receiveSequence,
  event: {
    protocol: 'droidbridge-debug',
    version: 1,
    event_id: id,
    session_id: 'session-a',
    build_id: 'build-a',
    package: 'com.example.app',
    timestamp: 1766000000000,
    sequence: receiveSequence,
    type: 'NETWORK',
    severity: 'info',
    recovered: false,
    payload,
  },
});

test('stage 6 param shaping is exact', () => {
  assert.deepEqual(cleanPackageParams(), {});
  assert.deepEqual(cleanPackageParams('com.example.app'), { packageName: 'com.example.app' });
  assert.throws(() => cleanPackageParams(''), /packageName/);
  assert.deepEqual(cleanPerfSummaryParams(), {});
  assert.deepEqual(
    cleanPerfSummaryParams({ packageName: 'com.example.app', count: 30 }),
    { packageName: 'com.example.app', count: 30 },
  );
  assert.throws(() => cleanPerfSummaryParams({ count: 0 }), /count/);
  assert.equal(networkFailureScanWindow(1), 200);
  assert.equal(networkFailureScanWindow(20), 500);
  assert.equal(networkFailureScanWindow(100), 1000);
  assert.deepEqual(
    networkFailuresListParams({ packageName: 'com.example.app', limit: 20 }, 900),
    { afterSequence: 400, limit: 100, packageName: 'com.example.app', type: 'NETWORK' },
  );
  assert.deepEqual(
    networkFailuresListParams({}, null),
    { afterSequence: 0, limit: 100, type: 'NETWORK' },
  );
  assert.deepEqual(
    networkFailuresListParams({ limit: 5 }, 120),
    { afterSequence: 0, limit: 100, type: 'NETWORK' },
  );
});

test('network failure and slow filter rules', () => {
  const ok = networkRecord('n1', 1, { method: 'GET', host: 'a.example.com', path: '/', statusCode: 200, durationMs: 120 });
  const serverError = networkRecord('n2', 2, { method: 'GET', host: 'a.example.com', path: '/x', statusCode: 503, durationMs: 300 });
  const noResponse = networkRecord('n3', 3, { method: 'GET', host: 'bad.example.com', path: '/', status: 0, durationMs: 900 });
  const failed = networkRecord('n4', 4, { method: 'POST', host: 'a.example.com', path: '/save', durationMs: 50, failureType: 'Timeout' });
  const slow = networkRecord('n5', 5, { method: 'GET', host: 'a.example.com', path: '/slow', statusCode: 200, durationMs: SLOW_NETWORK_MS });
  const almostSlow = networkRecord('n6', 6, { method: 'GET', host: 'a.example.com', path: '/ok', statusCode: 200, durationMs: SLOW_NETWORK_MS - 1 });
  assert.equal(isNetworkFailure(ok), false);
  assert.equal(isNetworkFailure(serverError), true);
  assert.equal(isNetworkFailure(noResponse), true, 'status alias 0');
  assert.equal(isNetworkFailure(failed), true, 'failure type without status');
  assert.equal(isNetworkFailure(slow), false);
  assert.equal(isNetworkSlow(slow), true, 'exactly at threshold counts');
  assert.equal(isNetworkSlow(almostSlow), false);
  const filtered = filterNetworkFailures([ok, serverError, noResponse, failed, slow, almostSlow], 3);
  assert.deepEqual(filtered.map(r => r.event.event_id), ['n5', 'n4', 'n3'], 'newest first, capped');
  assert.throws(() => filterNetworkFailures([], 0), /limit/);
});

// Simulation only, same mock phone approach as above.
test('mock phone stage 6 freeze, perf summary, network failures, status counts', async t => {
  const networkEvents = [
    networkRecord('n1', 810, { method: 'GET', host: 'a.example.com', path: '/', statusCode: 200, durationMs: 100 }),
    networkRecord('n2', 850, { method: 'GET', host: 'a.example.com', path: '/x', statusCode: 500, durationMs: 200 }),
    networkRecord('n3', 880, { method: 'GET', host: 'a.example.com', path: '/slow', statusCode: 200, durationMs: 4200 }),
    networkRecord('n4', 899, { method: 'GET', host: 'bad.example.com', path: '/', statusCode: 0, durationMs: 700, failureType: 'UnknownHost' }),
  ];
  const phone = await makeMockPhone(t, request => {
    if (request.operation === 'get_status') {
      return {
        companionVersion: 'mock',
        debugProtocolVersion: '1',
        sessionExpiresAt: Date.now() + 3600000,
        storedEventCount: 900,
        crashCount: 1,
        freezeCount: 2,
        networkFailureCount: 4,
        newestReceiveSequence: 900,
      };
    }
    if (request.operation === 'get_latest_freeze') {
      return {
        event: request.params.packageName === 'com.example.none'
          ? null
          : sampleRecord('freeze-1', 870, 'FREEZE'),
      };
    }
    if (request.operation === 'get_perf_summary') {
      return {
        packageName: request.params.packageName || 'com.example.app',
        sampleCount: request.params.count || 10,
        latestSample: sampleRecord('perf-1', 900, 'PERF_SAMPLE'),
        heapUsed: { minBytes: 100, maxBytes: 300, averageBytes: 200 },
        cpu: { min: 1, max: 9, average: 5 },
      };
    }
    if (request.operation === 'list_events') {
      assert.equal(request.params.type, 'NETWORK');
      const after = request.params.afterSequence || 0;
      const page = networkEvents.filter(r => r.receiveSequence > after).slice(0, 2);
      const nextCursor = page.length ? page[page.length - 1].receiveSequence : null;
      return {
        events: page,
        nextCursor,
        hasMore: networkEvents.some(r => r.receiveSequence > (nextCursor || 0)),
      };
    }
    throw new Error('Unexpected operation ' + request.operation);
  });

  const status = await phone.client.getStatus(phone.target);
  assert.equal(status.freezeCount, 2);
  assert.equal(status.networkFailureCount, 4);

  const freeze = await phone.client.getLatestFreeze(phone.target, 'com.example.app');
  assert.equal(freeze.event.event.event_id, 'freeze-1');
  const none = await phone.client.getLatestFreeze(phone.target, 'com.example.none');
  assert.equal(none.event, null);

  const summary = await phone.client.getPerfSummary(phone.target, { packageName: 'com.example.app', count: 30 });
  assert.equal(summary.sampleCount, 30);
  assert.equal(summary.latestSample.event.event_id, 'perf-1');

  const failures = await phone.client.listNetworkFailures(phone.target, { packageName: 'com.example.app', limit: 2 });
  assert.equal(failures.operation, 'list_network_failures');
  assert.equal(failures.slowThresholdMs, 3000);
  assert.equal(failures.scannedNetworkEventCount, 4);
  assert.deepEqual(failures.events.map(r => r.event.event_id), ['n4', 'n3'], 'failure plus slow, newest first');

  assert.deepEqual(
    phone.requests.map(r => [r.operation, r.params]),
    [
      ['get_status', {}],
      ['get_latest_freeze', { packageName: 'com.example.app' }],
      ['get_latest_freeze', { packageName: 'com.example.none' }],
      ['get_perf_summary', { packageName: 'com.example.app', count: 30 }],
      ['get_status', {}],
      // Window for limit 2 is 200 events back from newest 900.
      ['list_events', { afterSequence: 700, limit: 100, packageName: 'com.example.app', type: 'NETWORK' }],
      ['list_events', { afterSequence: 850, limit: 100, packageName: 'com.example.app', type: 'NETWORK' }],
    ],
  );
  assert.equal(phone.handshakes(), 1, 'session should be reused across operations');

  const before = phone.requests.length;
  await assert.rejects(phone.client.listNetworkFailures(phone.target, { limit: 0 }), /limit/);
  await assert.rejects(phone.client.getPerfSummary(phone.target, { count: 0 }), /count/);
  await assert.rejects(phone.client.getLatestFreeze(phone.target, ''), /packageName/);
  assert.equal(phone.requests.length, before, 'invalid params must not reach the phone');
});
