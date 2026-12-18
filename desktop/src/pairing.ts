export const stepNow = () => Math.floor(Date.now() / 30000);

function setupSecretBytes(input: string) {
  const key = input.replace(/[\s-]/g, '').toUpperCase();
  if (!/^[A-Z2-7]{32}$/.test(key)) throw new Error('Invalid setup response from the phone.');
  const bytes = new Uint8Array(20);
  let bits = 0;
  for (let i = 0; i < key.length; i++) {
    bits = (bits << 5) | 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(key[i]);
    const count = (i + 1) * 5;
    if (count % 8 < 5) bytes[Math.floor(count / 8) - 1] = bits >>> (count % 8);
  }
  return bytes;
}

export async function importSetupKey(input: string) {
  const bytes = setupSecretBytes(input);
  return crypto.subtle.importKey('raw', bytes, { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
}

/**
 * Both keys come from the same 20 byte setup secret. The SHA-1 key makes the
 * pairing codes. The SHA-256 key signs debug channel proofs. Both are non
 * exportable, so the raw secret is never stored.
 */
export async function importSetupKeys(input: string) {
  const bytes = setupSecretBytes(input);
  const [codeKey, debugKey] = await Promise.all([
    crypto.subtle.importKey('raw', bytes, { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']),
    crypto.subtle.importKey('raw', bytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  ]);
  bytes.fill(0);
  return { codeKey, debugKey };
}

export async function codeAt(key: CryptoKey, step: number) {
  const counter = new DataView(new ArrayBuffer(8));
  counter.setBigUint64(0, BigInt(step));
  const digest = new DataView(await crypto.subtle.sign('HMAC', key, counter));
  const offset = digest.getUint8(19) & 15;
  return String((digest.getUint32(offset) & 0x7fffffff) % 1000000).padStart(6, '0');
}

export async function matchesPhone(key: CryptoKey, proof: string | undefined, step: number) {
  if (!proof) return false;
  for (const n of [step, step - 1, step + 1]) {
    const message = new TextEncoder().encode('DroidBridge phone v1:' + n);
    const signature = await crypto.subtle.sign('HMAC', key, message);
    if (btoa(String.fromCharCode(...new Uint8Array(signature))) === proof) return true;
  }
  return false;
}

// IndexedDB persists the non-exportable CryptoKey for this browser profile.
export function storedKey(value?: CryptoKey | null, name: string = 'phone'): Promise<CryptoKey | null> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('droidbridge', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('keys');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('keys', value === undefined ? 'readonly' : 'readwrite');
      const store = tx.objectStore('keys');
      const read = value === undefined ? store.get(name) : null;
      if (value === null) store.delete(name);
      else if (value) store.put(value, name);
      tx.oncomplete = () => resolve(read?.result ?? value ?? null);
      tx.onabort = () => reject(tx.error);
      db.close();
    };
  });
}

export function storedDebugKey(value?: CryptoKey | null): Promise<CryptoKey | null> {
  return storedKey(value, 'phoneDebug');
}

export async function requestSetup(host: string, port: number, showCode: (digits: string) => void, signal: AbortSignal) {
  const keys = await crypto.subtle.generateKey({
    name: 'RSA-OAEP', modulusLength: 3072, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256'
  }, false, ['encrypt', 'decrypt']);
  const publicKey = await crypto.subtle.exportKey('spki', keys.publicKey);
  async function post(action: 'start' | 'result', value: string) {
    const response = await fetch('/api/pair/setup/' + action, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ host, port, value }), signal
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || typeof data?.encrypted !== 'string') {
      throw new Error(data?.error || 'Update both DroidBridge apps and start setup again.');
    }
    return data as { id?: string; encrypted: string };
  }
  async function decrypt(value: string) {
    const bytes = Uint8Array.from(atob(value), c => c.charCodeAt(0));
    return new TextDecoder().decode(await crypto.subtle.decrypt('RSA-OAEP', keys.privateKey, bytes));
  }
  const { id, encrypted } = await post('start', btoa(String.fromCharCode(...new Uint8Array(publicKey))));
  const match = /^match:([0-9]{6})$/.exec(await decrypt(encrypted));
  if (!id || !match) throw new Error('Invalid setup challenge.');
  showCode(match[1]);
  const deadline = Date.now() + 90000;
  while (Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 800));
    const result = await post('result', id);
    if (!result.encrypted) continue;
    const secret = /^setup:([A-Z2-7]{32})$/.exec(await decrypt(result.encrypted));
    if (!secret) throw new Error('Invalid setup response.');
    return importSetupKeys(secret[1]);
  }
  throw new Error('Setup expired. Try again.');
}
