/**
 * Dev launcher: starts the API server and Vite dev server (no extra deps).
 */
const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');

const cwd = path.join(__dirname, '..');

const api = spawn(process.execPath, [path.join(__dirname, 'index.js')], {
  cwd,
  stdio: 'inherit',
  env: { ...process.env, PORT: process.env.PORT || '8787' }
});

// Run Vite's JS entry directly via Node to avoid Windows .cmd spawn issues (Node 24+).
const viteBin = path.join(cwd, 'node_modules', 'vite', 'bin', 'vite.js');
if (!fs.existsSync(viteBin)) {
  console.error('Vite not found. Run: npm install');
  process.exit(1);
}
const vite = spawn(process.execPath, [viteBin, '--host', '127.0.0.1'], {
  cwd,
  stdio: 'inherit',
  env: { ...process.env }
});

function shutdown(code) {
  try { api.kill(); } catch {}
  try { vite.kill(); } catch {}
  process.exit(code ?? 0);
}

api.on('exit', (code) => { if (code) { console.error('API server exited', code); shutdown(code); } });
vite.on('exit', (code) => { shutdown(code ?? 0); });
process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));
