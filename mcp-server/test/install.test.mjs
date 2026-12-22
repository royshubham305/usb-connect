import test from 'node:test';
import assert from 'node:assert/strict';
import { waitForInstall } from '../dist/install.js';

function reader(...statuses) {
  return async () => ({ status: statuses.length > 1 ? statuses.shift() : statuses[0], message: 'detail' });
}

test('waits through confirmation until the install succeeds', async () => {
  const result = await waitForInstall(reader('started', 'pending_user_action', 'success'), { timeoutMs: 1000, pollMs: 1 });
  assert.equal(result.status, 'success');
});

test('stops on a refused install and on timeout', async () => {
  await assert.rejects(waitForInstall(reader('pending_user_action', 'aborted'), { timeoutMs: 1000, pollMs: 1 }), /aborted: detail/);
  await assert.rejects(waitForInstall(reader('pending_user_action'), { timeoutMs: 20, pollMs: 5 }), /not launched/);
});
