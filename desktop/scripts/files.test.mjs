import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, unlink, rmdir } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import transfers from '../server/files.js';

test('reject unsafe paths and reserved names', async () => {
  assert.equal(transfers.safeName('../../test.txt'), 'test.txt');
  assert.equal(transfers.safeName('C:\\path\\CON.txt'), '_CON.txt');
  assert.equal(transfers.safeName('name:stream'), 'name_stream');
  assert.throws(() => transfers.safeName('..'));
  await assert.rejects(transfers.transfer({headers:{host:'127.0.0.1:8787',origin:'https://example.com','x-droidbridge':'files'}},new URL('http://127.0.0.1:8787/api/files/open'),8787));
});

test('preserve duplicates, accept empty files and discard incomplete transfers', async t => {
  const dir = await mkdtemp(join(tmpdir(),'droidbridge-transfer-'));
  t.after(async () => {
    for (const file of await readdir(dir)) await unlink(join(dir,file));
    await rmdir(dir);
  });
  const save = (data,size) => transfers.saveStream(Readable.from([Buffer.from(data)]),dir,{name:'photo.jpg',size});
  assert.equal((await save('abc',3)).name,'photo.jpg');
  assert.equal((await save('',0)).name,'photo (1).jpg');
  assert.equal(await readFile(join(dir,'photo.jpg'),'utf8'),'abc');
  await assert.rejects(save('abc',4),/Incomplete/);
  assert.equal((await readdir(dir)).length,2);
});
