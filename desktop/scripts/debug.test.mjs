import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DebugChannelClient,
  SequenceGuard,
  base64ToBytes,
  buildTranscript,
  cleanPackageParams,
  cleanPerfSummaryParams,
  bytesToBase64,
  decryptFrame,
  decryptRaw,
  deriveSessionKeyBytes,
  deriveSessionKeys,
  encryptFrame,
  encryptRaw,
  frameAad,
  frameNonce,
  proofWithKey,
  verifyProofWithKey
} from '../src/debugChannel.ts';
import { codeAt, importSetupKeys } from '../src/pairing.ts';

const hex = bytes => Buffer.from(bytes).toString('hex');

test('fixed AES 256 GCM vector through the raw helper', async () => {
  // Key 32 bytes of value 7, nonce 12 bytes of value 3, AAD session1|phone|1,
  // plaintext hello crash. WebCrypto returns ciphertext with the tag appended.
  const key = await crypto.subtle.importKey('raw', new Uint8Array(32).fill(7), { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
  const combined = await encryptRaw(key, new Uint8Array(12).fill(3), 'session1|phone|1', 'hello crash');
  assert.equal(hex(combined.subarray(0, combined.length - 16)), '4d9bcf6f35083d301b332b');
  assert.equal(hex(combined.subarray(combined.length - 16)), '674a5323808ddd349c487e97126737a1');
  const plain = await decryptRaw(key, new Uint8Array(12).fill(3), 'session1|phone|1', combined);
  assert.equal(new TextDecoder().decode(plain), 'hello crash');
});

test('setup keys give pairing codes and debug proofs from one secret', async () => {
  // Base32 for the 20 byte secret 12345678901234567890.
  const { codeKey, debugKey } = await importSetupKeys('gezd gnbv gy3t qojq gezd gnbv gy3t qojq');
  assert.equal(codeKey.extractable, false);
  assert.equal(debugKey.extractable, false);
  assert.equal(codeKey.algorithm.hash.name, 'SHA-1');
  assert.equal(debugKey.algorithm.hash.name, 'SHA-256');
  assert.equal(await codeAt(codeKey, 1), '287082');

  const transcript = buildTranscript({
    clientName: 'windows-test',
    clientPublicKey: 'CLIENTKEY',
    clientNonce: 'CLIENTNONCE',
    phonePublicKey: 'PHONEKEY',
    phoneNonce: 'PHONENONCE',
    sessionId: 'session1'
  });
  assert.equal(transcript, '1|windows-test|CLIENTKEY|CLIENTNONCE|PHONEKEY|PHONENONCE|session1');
  const phoneProof = await proofWithKey(debugKey, 'phone', transcript);
  assert.equal(await verifyProofWithKey(debugKey, 'phone', transcript, phoneProof), true);
  assert.equal(await verifyProofWithKey(debugKey, 'client', transcript, phoneProof), false);
  const other = await importSetupKeys('AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA');
  assert.equal(await verifyProofWithKey(other.debugKey, 'phone', transcript, phoneProof), false);
  assert.equal(await verifyProofWithKey(debugKey, 'phone', transcript, 'wrong'), false);
});

test('HKDF bytes match the shared known vector', async () => {
  // Same inputs as the MCP test: shared secret bytes 0..31, client nonce
  // 32 bytes of 1, phone nonce 32 bytes of 2, session id session1.
  const shared = Uint8Array.from({ length: 32 }, (_, i) => i);
  const material = await deriveSessionKeyBytes(shared, new Uint8Array(32).fill(1), new Uint8Array(32).fill(2), 'session1');
  assert.equal(
    hex(material),
    '3ad57dd27098543bbd0c606cb88f047e2680a339f980644ac504352511650138c' +
      '69b5a6a9117cd9ad1618d81d4d17d0b0dd2c640f3b79cde638cd29485bd5603'
  );
});

test('frame round trip with derived keys, tamper and replay rejected', async () => {
  assert.equal(frameAad('session1', 'phone', 1), '1|session1|phone|1');
  assert.equal(hex(frameNonce('client', 1)), '434c4e540000000000000001');
  assert.equal(hex(frameNonce('phone', 2)), '50484f4e0000000000000002');

  // Fixed ECDH style shared secret, so the test stays stable.
  const shared = Uint8Array.from({ length: 32 }, (_, i) => i);
  const { clientToPhone, phoneToClient } = await deriveSessionKeys(
    shared,
    new Uint8Array(32).fill(1),
    new Uint8Array(32).fill(2),
    'session1'
  );
  assert.equal(clientToPhone.extractable, false);
  const frame = await encryptFrame(phoneToClient, 'session1', 'phone', 1, '{"ok":true}');
  assert.equal(frame.version, '1');
  assert.equal(await decryptFrame(phoneToClient, 'session1', 'phone', frame), '{"ok":true}');
  // The other direction key must not open a phone frame.
  await assert.rejects(decryptFrame(clientToPhone, 'session1', 'phone', frame), /integrity/);

  const tamperedBytes = Uint8Array.from(atob(frame.ciphertext), c => c.charCodeAt(0));
  tamperedBytes[0] ^= 1;
  await assert.rejects(
    decryptFrame(phoneToClient, 'session1', 'phone', { ...frame, ciphertext: bytesToBase64(tamperedBytes) }),
    /integrity/
  );
  await assert.rejects(decryptFrame(phoneToClient, 'other', 'phone', frame), /session mismatch/);
  await assert.rejects(decryptFrame(phoneToClient, 'session1', 'phone', { ...frame, sequence: 2 }), /integrity/);

  const guard = new SequenceGuard();
  guard.accept(1);
  assert.throws(() => guard.accept(1), /Replayed/);
  guard.accept(3);
  assert.throws(() => guard.accept(2), /Replayed/);
  assert.equal(guard.lastAccepted, 3);
});

test('real ECDH P 256 keys agree on the shared secret', async () => {
  const client = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
  const phone = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
  assert.equal(client.privateKey.extractable, false);
  const clientSpki = new Uint8Array(await crypto.subtle.exportKey('spki', client.publicKey));
  const phoneSpki = new Uint8Array(await crypto.subtle.exportKey('spki', phone.publicKey));
  assert.equal(clientSpki.length, 91);
  const importedPhone = await crypto.subtle.importKey('spki', phoneSpki, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const importedClient = await crypto.subtle.importKey('spki', clientSpki, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const a = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: importedPhone }, client.privateKey, 256));
  const b = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: importedClient }, phone.privateKey, 256));
  assert.deepEqual(a, b);
});

// Simulation only. The mock phone below uses the same helpers and the same
// debug key, so it proves the desktop client flow, not phone compatibility.
test('mock phone handshake and get_status through injected transport', async () => {
  const { debugKey } = await importSetupKeys('gezd gnbv gy3t qojq gezd gnbv gy3t qojq');
  let handshakes = 0;
  let session = null;
  const transport = async (path, payload) => {
    if (path === '/api/debug/handshake/start') {
      handshakes++;
      assert.equal(payload.version, '1');
      assert.equal(payload.clientName, 'windows-test');
      const phoneKeys = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
      const phonePublicKey = bytesToBase64(new Uint8Array(await crypto.subtle.exportKey('spki', phoneKeys.publicKey)));
      const phoneNonce = crypto.getRandomValues(new Uint8Array(32));
      const sessionId = 'mock-session-' + handshakes;
      const transcript = buildTranscript({
        clientName: payload.clientName,
        clientPublicKey: payload.publicKey,
        clientNonce: payload.nonce,
        phonePublicKey,
        phoneNonce: bytesToBase64(phoneNonce),
        sessionId
      });
      const clientKey = await crypto.subtle.importKey('spki', base64ToBytes(payload.publicKey), { name: 'ECDH', namedCurve: 'P-256' }, false, []);
      const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: clientKey }, phoneKeys.privateKey, 256));
      const derived = await deriveSessionKeys(shared, base64ToBytes(payload.nonce), phoneNonce, sessionId);
      session = { sessionId, transcript, ...derived, phoneSequence: 0, clientGuard: new SequenceGuard(), active: false };
      return {
        ok: true,
        version: '1',
        sessionId,
        publicKey: phonePublicKey,
        nonce: bytesToBase64(phoneNonce),
        proof: await proofWithKey(debugKey, 'phone', transcript),
        expiresAt: Date.now() + 3600000
      };
    }
    if (path === '/api/debug/handshake/finish') {
      assert.equal(await verifyProofWithKey(debugKey, 'client', session.transcript, payload.proof), true);
      session.active = true;
      return { ok: true, sessionId: session.sessionId, expiresAt: Date.now() + 3600000 };
    }
    if (path === '/api/debug/request') {
      assert.equal(session.active, true);
      session.clientGuard.accept(payload.sequence);
      const request = JSON.parse(await decryptFrame(session.clientToPhone, session.sessionId, 'client', payload));
      assert.equal(request.operation, 'get_status');
      assert.deepEqual(request.params, {});
      session.phoneSequence += 1;
      return encryptFrame(session.phoneToClient, session.sessionId, 'phone', session.phoneSequence, JSON.stringify({
        requestId: request.requestId,
        ok: true,
        operation: 'get_status',
        companionVersion: 'mock',
        debugProtocolVersion: '1',
        sessionExpiresAt: Date.now() + 3600000,
        storedEventCount: null,
        storedEventsNote: 'Stored events arrive in a later stage.'
      }));
    }
    throw new Error('Unexpected path ' + path);
  };
  const client = new DebugChannelClient('windows-test', debugKey, transport);
  const first = await client.getStatus();
  assert.equal(first.companionVersion, 'mock');
  assert.equal(first.storedEventCount, null);
  assert.equal(first.droppedEventCount, null);
  assert.equal(first.crashCount, null);
  assert.equal(first.newestReceiveSequence, null);
  const second = await client.getStatus();
  assert.equal(second.ok, true);
  assert.equal(handshakes, 1, 'session should be reused');
});

// Simulation only, same mock phone approach as above. It proves request
// shapes and response handling in the desktop client, not phone behaviour.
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
      stackTrace: 'java.lang.RuntimeException: Boom\n\tat com.example.app.Main.crash(Main.kt:10)'
    }
  }
});

async function makeMockPhone(respond) {
  const { debugKey } = await importSetupKeys('gezd gnbv gy3t qojq gezd gnbv gy3t qojq');
  const requests = [];
  let handshakes = 0;
  let session = null;
  const transport = async (path, payload) => {
    if (path === '/api/debug/handshake/start') {
      handshakes++;
      const phoneKeys = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
      const phonePublicKey = bytesToBase64(new Uint8Array(await crypto.subtle.exportKey('spki', phoneKeys.publicKey)));
      const phoneNonce = crypto.getRandomValues(new Uint8Array(32));
      const sessionId = 'mock-session-' + handshakes;
      const transcript = buildTranscript({
        clientName: payload.clientName,
        clientPublicKey: payload.publicKey,
        clientNonce: payload.nonce,
        phonePublicKey,
        phoneNonce: bytesToBase64(phoneNonce),
        sessionId
      });
      const clientKey = await crypto.subtle.importKey('spki', base64ToBytes(payload.publicKey), { name: 'ECDH', namedCurve: 'P-256' }, false, []);
      const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: clientKey }, phoneKeys.privateKey, 256));
      const derived = await deriveSessionKeys(shared, base64ToBytes(payload.nonce), phoneNonce, sessionId);
      session = { sessionId, transcript, ...derived, phoneSequence: 0, clientGuard: new SequenceGuard(), active: false };
      return {
        ok: true,
        version: '1',
        sessionId,
        publicKey: phonePublicKey,
        nonce: bytesToBase64(phoneNonce),
        proof: await proofWithKey(debugKey, 'phone', transcript),
        expiresAt: Date.now() + 3600000
      };
    }
    if (path === '/api/debug/handshake/finish') {
      assert.equal(await verifyProofWithKey(debugKey, 'client', session.transcript, payload.proof), true);
      session.active = true;
      return { ok: true, sessionId: session.sessionId, expiresAt: Date.now() + 3600000 };
    }
    if (path === '/api/debug/request') {
      assert.equal(session.active, true);
      session.clientGuard.accept(payload.sequence);
      const request = JSON.parse(await decryptFrame(session.clientToPhone, session.sessionId, 'client', payload));
      requests.push(request);
      session.phoneSequence += 1;
      return encryptFrame(session.phoneToClient, session.sessionId, 'phone', session.phoneSequence, JSON.stringify({
        requestId: request.requestId,
        ok: true,
        operation: request.operation,
        ...respond(request)
      }));
    }
    throw new Error('Unexpected path ' + path);
  };
  return {
    client: new DebugChannelClient('windows-test', debugKey, transport),
    requests,
    handshakes: () => handshakes
  };
}

test('mock phone status counts, list, get and latest crash', async () => {
  const phone = await makeMockPhone(request => {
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
        newestReceiveSequence: 9
      };
    }
    if (request.operation === 'list_events') {
      return {
        events: [sampleRecord('evt-1', 7), sampleRecord('evt-2', 9, 'log')],
        nextCursor: 9,
        hasMore: true
      };
    }
    if (request.operation === 'get_event') return { event: sampleRecord(request.params.eventId, 7) };
    if (request.operation === 'get_latest_crash') {
      return { event: request.params.packageName === 'com.example.none' ? null : sampleRecord('evt-1', 7) };
    }
    throw new Error('Unexpected operation ' + request.operation);
  });

  const status = await phone.client.getStatus();
  assert.equal(status.storedEventCount, 3);
  assert.equal(status.droppedEventCount, 1);
  assert.equal(status.crashCount, 2);
  assert.equal(status.approvedAppCount, 1);
  assert.equal(status.pendingAppCount, 0);
  assert.equal(status.newestReceiveSequence, 9);

  const page = await phone.client.listEvents({
    afterSequence: 5,
    limit: 2,
    packageName: 'com.example.app',
    type: 'crash'
  });
  assert.equal(page.events.length, 2);
  assert.equal(page.events[0].event.event_id, 'evt-1');
  assert.equal(page.nextCursor, 9);
  assert.equal(page.hasMore, true);

  const all = await phone.client.listEvents();
  assert.equal(all.events.length, 2);

  const one = await phone.client.getEvent('evt-1');
  assert.equal(one.event.receiveSequence, 7);
  assert.match(one.event.event.payload.stackTrace, /Main\.crash/);

  const crash = await phone.client.getLatestCrash();
  assert.equal(crash.event.event.event_id, 'evt-1');
  const none = await phone.client.getLatestCrash('com.example.none');
  assert.equal(none.event, null);

  assert.deepEqual(
    phone.requests.map(r => [r.operation, r.params]),
    [
      ['get_status', {}],
      ['list_events', { afterSequence: 5, limit: 2, packageName: 'com.example.app', type: 'crash' }],
      ['list_events', {}],
      ['get_event', { eventId: 'evt-1' }],
      ['get_latest_crash', {}],
      ['get_latest_crash', { packageName: 'com.example.none' }]
    ]
  );
  assert.equal(phone.handshakes(), 1, 'session should be reused across operations');
});

test('mock phone error reply passes through, malformed replies rejected', async () => {
  let mode = 'missing';
  const phone = await makeMockPhone(request => {
    if (mode === 'missing') return { ok: false, error: 'Event not found.' };
    if (mode === 'badList') return { events: 'nope', nextCursor: null, hasMore: false };
    if (mode === 'badRecord') return { event: { receiveSequence: 'seven', event: {} } };
    if (mode === 'badCrash') return {};
    throw new Error('Unexpected mode ' + mode);
  });

  await assert.rejects(phone.client.getEvent('missing-id'), /Event not found\./);
  assert.equal(
    phone.requests.filter(r => r.operation === 'get_event').length,
    2,
    'read operations retry once with a fresh session'
  );

  mode = 'badList';
  await assert.rejects(phone.client.listEvents({ limit: 5 }), /event list/);
  mode = 'badRecord';
  await assert.rejects(phone.client.getEvent('evt-1'), /debug event/);
  mode = 'badCrash';
  await assert.rejects(phone.client.getLatestCrash(), /debug crash/);

  const before = phone.requests.length;
  await assert.rejects(phone.client.listEvents({ limit: 0 }), /limit/);
  await assert.rejects(phone.client.listEvents({ afterSequence: -1 }), /afterSequence/);
  await assert.rejects(phone.client.getEvent(''), /eventId/);
  assert.equal(phone.requests.length, before, 'invalid params must not reach the phone');
});

test('stage 6 param shaping is exact', () => {
  assert.deepEqual(cleanPackageParams(), {});
  assert.deepEqual(cleanPackageParams('com.example.app'), { packageName: 'com.example.app' });
  assert.throws(() => cleanPackageParams(''), /packageName/);
  assert.deepEqual(cleanPerfSummaryParams(), {});
  assert.deepEqual(
    cleanPerfSummaryParams({ packageName: 'com.example.app', count: 60 }),
    { packageName: 'com.example.app', count: 60 }
  );
  assert.throws(() => cleanPerfSummaryParams({ count: 0 }), /count/);
  assert.throws(() => cleanPerfSummaryParams({ count: 1.5 }), /count/);
});

// Simulation only, same mock phone approach as above.
test('mock phone stage 6 freeze, perf summary and status counts', async () => {
  const phone = await makeMockPhone(request => {
    if (request.operation === 'get_status') {
      return {
        companionVersion: 'mock',
        debugProtocolVersion: '1',
        sessionExpiresAt: Date.now() + 3600000,
        storedEventCount: 5,
        crashCount: 1,
        freezeCount: 2,
        networkFailureCount: 3,
        newestReceiveSequence: 20
      };
    }
    if (request.operation === 'get_latest_freeze') {
      return {
        event: request.params.packageName === 'com.example.none'
          ? null
          : sampleRecord('freeze-1', 18, 'FREEZE')
      };
    }
    if (request.operation === 'get_perf_summary') {
      return {
        packageName: request.params.packageName || 'com.example.app',
        sampleCount: request.params.count || 10,
        latestSample: sampleRecord('perf-1', 20, 'PERF_SAMPLE'),
        heapUsed: { minBytes: 100, maxBytes: 300, averageBytes: 200 },
        cpu: { min: 1, max: 9, average: 5 }
      };
    }
    throw new Error('Unexpected operation ' + request.operation);
  });

  const status = await phone.client.getStatus();
  assert.equal(status.freezeCount, 2);
  assert.equal(status.networkFailureCount, 3);

  const freeze = await phone.client.getLatestFreeze('com.example.app');
  assert.equal(freeze.event.event.event_id, 'freeze-1');
  assert.equal(freeze.event.event.type, 'FREEZE');
  const none = await phone.client.getLatestFreeze('com.example.none');
  assert.equal(none.event, null);

  const summary = await phone.client.getPerfSummary({ packageName: 'com.example.app', count: 60 });
  assert.equal(summary.sampleCount, 60);
  assert.equal(summary.latestSample.event.event_id, 'perf-1');
  assert.equal(summary.heapUsed.averageBytes, 200);

  assert.deepEqual(
    phone.requests.map(r => [r.operation, r.params]),
    [
      ['get_status', {}],
      ['get_latest_freeze', { packageName: 'com.example.app' }],
      ['get_latest_freeze', { packageName: 'com.example.none' }],
      ['get_perf_summary', { packageName: 'com.example.app', count: 60 }]
    ]
  );
  assert.equal(phone.handshakes(), 1, 'session should be reused across operations');
});

test('mock phone without stage 6 counts reports null, not zero', async () => {
  const phone = await makeMockPhone(request => {
    if (request.operation === 'get_status') {
      return {
        companionVersion: 'mock',
        debugProtocolVersion: '1',
        sessionExpiresAt: Date.now() + 3600000,
        storedEventCount: 1,
        crashCount: 0,
        newestReceiveSequence: 4
      };
    }
    throw new Error('Unexpected operation ' + request.operation);
  });
  const status = await phone.client.getStatus();
  assert.equal(status.freezeCount, null);
  assert.equal(status.networkFailureCount, null);
});
