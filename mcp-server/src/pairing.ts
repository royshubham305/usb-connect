import { createHmac, generateKeyPairSync, privateDecrypt } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

export function protect(value: string, decrypt = false): string {
  if (process.platform !== 'win32') return value;
  const command = `
    $ErrorActionPreference = 'Stop'
    Add-Type -AssemblyName System.Security
    $bytes = [Convert]::FromBase64String([Console]::In.ReadToEnd())
    $out = [System.Security.Cryptography.ProtectedData]::${decrypt ? 'Unprotect' : 'Protect'}($bytes,$null,'CurrentUser')
    [Console]::Write([Convert]::ToBase64String($out))`;
  try {
    return execFileSync('powershell.exe', ['-NoProfile','-NonInteractive','-Command', command],
      { input: value, encoding: 'utf8', windowsHide: true, timeout: 10000, stdio: ['pipe','pipe','ignore'] });
  } catch { throw new Error('Cannot access the automatic pairing key under this Windows account.'); }
}

export function phoneCode(key: Buffer, proof: unknown, step = Math.floor(Date.now()/30000)) {
  if (key.length !== 20 || ![step, step-1, step+1].some(n =>
    createHmac('sha1',key).update('DroidBridge phone v1:' + n).digest('base64') === proof)) {
    throw new Error('Phone proof mismatch. Check the phone, system clocks and pairing settings.');
  }
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const digest = createHmac('sha1',key).update(counter).digest();
  return String((digest.readUInt32BE(digest[19] & 15) & 0x7fffffff) % 1000000).padStart(6,'0');
}

export async function beginSetup(base: string) {
  const keys = generateKeyPairSync('rsa', { modulusLength: 3072 });
  const post = async (action: string, body: string) => {
    const res = await fetch(base + '/pair/setup/' + action, {
      method: 'POST', body, signal: AbortSignal.timeout(5000), redirect: 'error'
    });
    const result: any = await res.json().catch(() => ({}));
    if (!res.ok || typeof result.encrypted !== 'string') {
      throw new Error(action === 'start' ? 'Tap Set up automatic pairing in the updated phone app, then try again.' : 'Phone setup cancelled or expired.');
    }
    return result;
  };
  const decrypt = (encrypted: string) => privateDecrypt({
    key: keys.privateKey, oaepHash: 'sha256'
  }, Buffer.from(encrypted,'base64')).toString();
  const response = await post('start', keys.publicKey.export({type:'spki',format:'der'}).toString('base64'));
  const match = /^match:([0-9]{6})$/.exec(decrypt(response.encrypted));
  if (!match || typeof response.id !== 'string') throw new Error('Invalid setup challenge.');
  async function waitForApproval() {
    const deadline = Date.now() + 90000;
    while (Date.now() < deadline) {
      await delay(800);
      const result = await post('result',response.id);
      if (!result.encrypted) continue;
      const secret = /^setup:([A-Z2-7]{32})$/.exec(decrypt(result.encrypted));
      if (!secret) throw new Error('Invalid setup response.');
      const key = Buffer.alloc(20);
      let bits = 0;
      for (let i=0; i<32; i++) {
        bits = (bits << 5) | 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(secret[1][i]);
        const count = (i+1)*5;
        if (count%8 < 5) key[Math.floor(count/8)-1] = bits >>> (count%8);
      }
      return key;
    }
    throw new Error('Setup expired.');
  }
  return { digits: match[1], waitForApproval };
}
