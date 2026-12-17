import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';

const root = path.resolve(import.meta.dirname, '..');
const distDir = path.join(root, 'dist');
const serverDir = path.join(root, 'server');
const outDir = path.join(root, 'release');

if (!fs.existsSync(path.join(distDir, 'index.html'))) {
  console.error('dist/ not found. Run: npm run build');
  process.exit(1);
}

function walk(dir, base = '') {
  const out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    const rel = base + '/' + ent.name;
    if (ent.isDirectory()) out.push(...walk(full, rel));
    else out.push({ rel, full });
  }
  return out;
}

const assets = {};
for (const f of walk(distDir)) {
  const data = fs.readFileSync(f.full).toString('base64');
  const ext = path.extname(f.rel).toLowerCase();
  const type = ext === '.html' ? 'text/html; charset=utf-8'
    : ext === '.js' ? 'text/javascript; charset=utf-8'
    : ext === '.css' ? 'text/css; charset=utf-8'
    : ext === '.json' ? 'application/json; charset=utf-8'
    : ext === '.svg' ? 'image/svg+xml'
    : ext === '.png' ? 'image/png'
    : ext === '.ico' ? 'image/x-icon'
    : 'application/octet-stream';
  assets[f.rel] = { type, data };
  console.log('embedded', f.rel, Math.round(fs.statSync(f.full).size/1024)+'KB');
}

const embeddedPath = path.join(serverDir, 'embedded-assets.cjs');
fs.writeFileSync(embeddedPath, 'module.exports = ' + JSON.stringify(assets) + ';\n');
console.log('wrote', embeddedPath);

fs.mkdirSync(outDir, { recursive: true });
const outfile = path.join(outDir, process.argv.includes('--versioned') ? 'DroidBridge-0.2.1.exe' : 'DroidBridge.exe');
console.log('building exe...');
execSync(`bun build --compile "${path.join(serverDir, 'index.js')}" --outfile "${outfile}" --windows-hide-console --windows-icon installer/bridge.ico --windows-title DroidBridge --windows-version 0.2.1.0`, { stdio: 'inherit', cwd: root });
console.log('done:', outfile);
