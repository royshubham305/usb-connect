import { test } from 'node:test';
import assert from 'node:assert/strict';
import { codeAt, importSetupKey, matchesPhone } from '../src/pairing.ts';

const key = await importSetupKey('gezd gnbv gy3t qojq gezd gnbv gy3t qojq');

test('RFC 6238 SHA-1, six digits including leading zeroes', async () => {
  assert.equal(key.extractable, false);
  for (const [seconds, expected] of [[59, '287082'], [1111111109, '081804'], [1234567890, '005924']]) {
    assert.equal(await codeAt(key, Math.floor(seconds / 30)), expected);
  }
  await assert.rejects(importSetupKey('123456'));
});

test('only accept the expected phone within one step', async () => {
  const proof = 'ME8mr1R1qVvpjAQ/ahNwvL7hiKw=';
  for (const step of [0, 1, 2]) assert.equal(await matchesPhone(key, proof, step), true);
  assert.equal(await matchesPhone(key, proof, 3), false);
  assert.equal(await matchesPhone(key, undefined, 1), false);
  assert.equal(await matchesPhone(key, 'wrong', 1), false);
});
