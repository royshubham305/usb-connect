#!/usr/bin/env node
/**
 * DroidBridge Phase 1 smoke test (no dependencies, Node 18+).
 *
 * Usage:
 *   node scripts/smoke-test.mjs                       # auto-discover gateway
 *   node scripts/smoke-test.mjs 192.168.43.1          # explicit host
 *   node scripts/smoke-test.mjs 192.168.43.1 8765 123456  # host port code (also tests pairing)
 *
 * Run this on the Windows laptop while it is connected to the phone's hotspot
 * and the DroidBridge Companion app is running on the phone.
 */

import { execSync } from 'node:child_process';

const hostArg = process.argv[2];
const port = Number(process.argv[3] || 8765);
const code = process.argv[4];

function getGateways() {
  try {
    if (process.platform === 'win32') {
      const out = execSync(
        "powershell -NoProfile -Command \"Get-NetRoute -DestinationPrefix '0.0.0.0/0' | Sort-Object RouteMetric | Select-Object -ExpandProperty NextHop\"",
        { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }
      );
      return out.split(/\r?\n/).map(s => s.trim()).filter(s => /^\d{1,3}(\.\d{1,3}){3}$/.test(s) && s !== '0.0.0.0');
    }
    const out = execSync("ip route | awk '/default/ {print $3; exit}'", { encoding: 'utf8', timeout: 5000 });
    return out.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  } catch {
    return [];
  }
}

async function probe(host) {
  const url = `http://${host}:${port}/status`;
  const res = await fetch(url, { signal: AbortSignal.timeout(2000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function main() {
  const candidates = hostArg ? [hostArg] : [...new Set([...getGateways(), '192.168.43.1', '192.168.49.1', '172.20.10.1'])];
  console.log('Candidates:', candidates.join(', ') || '(none)');

  let found = null;
  for (const host of candidates) {
    process.stdout.write(`Probing http://${host}:${port}/status ... `);
    try {
      const status = await probe(host);
      console.log('OK');
      found = { host, status };
      break;
    } catch (e) {
      console.log(`no (${e.message})`);
    }
  }

  if (!found) {
    console.error('\nFAILED: No DroidBridge companion found.');
    console.error('Check: laptop connected to phone hotspot, companion app running, server started.');
    process.exit(1);
  }

  console.log('\n=== STATUS ===');
  console.log(JSON.stringify(found.status, null, 2));

  if (!code) {
    console.log('\nPhase 1 PASS (status reachable). To test pairing too, re-run with:');
    console.log(`  node scripts/smoke-test.mjs ${found.host} ${port} <6-digit-code>`);
    return;
  }

  console.log(`\nPairing with code ${code}...`);
  const pairRes = await fetch(`http://${found.host}:${port}/pair/confirm`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code, clientName: 'smoke-test' }),
    signal: AbortSignal.timeout(4000)
  });
  const pair = await pairRes.json();
  console.log(JSON.stringify(pair, null, 2));
  if (!pair.ok || !pair.token) {
    console.error('PAIRING FAILED');
    process.exit(2);
  }

  console.log('\nFetching /device/info ...');
  const infoRes = await fetch(`http://${found.host}:${port}/device/info`, {
    headers: { Authorization: `Bearer ${pair.token}` },
    signal: AbortSignal.timeout(4000)
  });
  const info = await infoRes.json();
  console.log(JSON.stringify(info, null, 2));

  if (infoRes.ok && info.model) {
    console.log('\nPHASE 1 PASS: status + pairing + authenticated device info all working over hotspot.');
  } else {
    console.error('\nFAILED at device/info');
    process.exit(3);
  }
}

main().catch((e) => {
  console.error('Error:', e.message);
  process.exit(1);
});
