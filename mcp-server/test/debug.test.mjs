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
  SequenceGuard,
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
