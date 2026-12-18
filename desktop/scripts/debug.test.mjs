import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DebugChannelClient,
  SequenceGuard,
  base64ToBytes,
  buildTranscript,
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
  const second = await client.getStatus();
  assert.equal(second.ok, true);
  assert.equal(handshakes, 1, 'session should be reused');
});
