import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, publicEncrypt } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { phoneCode } from '../dist/pairing.js';

const key = Buffer.from('12345678901234567890');
const mac = value => createHmac('sha1',key).update(value).digest('base64');
const proof = step => mac('DroidBridge phone v1:' + step);

test('standard codes and phone verification', () => {
  assert.equal(phoneCode(key,proof(1),1),'287082');
  assert.equal(phoneCode(key,proof(41152263),41152263),'005924');
  assert.throws(() => phoneCode(key,proof(1),3));
});

test('stdio pairing, restart, expiry and wrong phone', async t => {
  const home = await mkdtemp(join(tmpdir(),'bridge-test-'));
  let approved = false, mismatch = false, count = 0, token, encrypt, reads = 0;
  const phone = createServer(async (req,res) => {
    const step = Math.floor(Date.now()/30000);
    const send = (data,status=200) => { res.writeHead(status,{'Content-Type':'application/json'}); res.end(JSON.stringify(data)); };
    let raw = '';
    for await (const chunk of req) raw += chunk;
    if (req.url === '/status') return send({ok:true,device:'test',phoneProof:mismatch?'wrong':proof(step)});
    if (req.url === '/pair/setup/start') {
      encrypt = value => publicEncrypt({key:Buffer.from(raw,'base64'),type:'spki',format:'der',oaepHash:'sha256'},Buffer.from(value)).toString('base64');
      return send({id:'test',encrypted:encrypt('match:004123')});
    }
    if (req.url === '/pair/setup/result' && raw === 'test') {
      return send({encrypted: approved ? encrypt('setup:GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ') : ''});
    }
    if (req.url === '/pair/confirm') {
      const {code}=JSON.parse(raw);
      if (![step,step-1].some(n=>phoneCode(key,proof(n),n)===code)) return send({error:'bad code'},401);
      token = 'session-' + (++count);
      return send({ok:true,token});
    }
    reads++;
    if (!token || req.headers.authorization !== 'Bearer '+token) return send({error:'Unauthorized'},401);
    return send({model:'test'});
  });
  await new Promise(r=>phone.listen(0,'127.0.0.1',r));
  let client;
  t.after(async () => { await client?.close(); phone.close(); await rm(join(home,'.droidbridge-mcp.json'),{force:true}); });
  async function connect() {
    client = new Client({name:'test',version:'1'});
    await client.connect(new StdioClientTransport({command:process.execPath,args:['dist/index.js'],
      env:{HOME:home,USERPROFILE:home,DROIDBRIDGE_HOST:'127.0.0.1',DROIDBRIDGE_PORT:String(phone.address().port),DROIDBRIDGE_TOKEN:''}}));
  }
  async function call(name='connection_status') {
    const r=await client.callTool({name,arguments:{}});
    assert.ok(!r.isError,r.content[0].text);
    return JSON.parse(r.content[0].text);
  }
  await connect();
  assert.equal((await call()).paired,false);
  assert.equal((await call('start_auto_pair')).matchCode,'004123');
  assert.equal((await call()).pending,true);
  assert.equal(count,0);
  approved = true;
  for (let i=0;i<30 && (await call()).pending;i++) await pause(350);
  assert.equal((await call()).paired,true);
  assert.equal(count,1);
  if (process.platform === 'win32') assert.ok(!(await readFile(join(home,'.droidbridge-mcp.json'),'utf8')).includes(key.toString('base64')));
  await client.close();
  await connect();
  assert.equal((await call()).paired,true);
  token = 'expired';
  assert.equal((await call('get_device_info')).model,'test');
  assert.equal(count,2);
  mismatch=true;
  const prior=reads;
  assert.equal((await call()).paired,false);
  assert.equal(reads,prior);
});
