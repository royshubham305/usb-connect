const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { randomUUID } = require('node:crypto');
const { Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { execFileSync, spawn } = require('node:child_process');

function downloads() {
  if (process.platform === 'win32') {
    try {
      const query = "[Console]::OutputEncoding=[Text.Encoding]::UTF8; [Microsoft.Win32.Registry]::GetValue('HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders','{374DE290-123F-4565-9164-39C4925E467B}',$null)";
      const dir = execFileSync('powershell.exe', ['-NoProfile','-NonInteractive','-Command',query],
        { encoding:'utf8', windowsHide:true, timeout:5000 }).trim();
      if (path.isAbsolute(dir)) return dir;
    } catch {}
  }
  return path.join(os.homedir(), 'Downloads');
}

function safeName(input) {
  const name = path.win32.basename(String(input)).replace(/[<>:"/\\|?*\x00-\x1f\u202a-\u202e]/g, '_')
    .trim().replace(/[. ]+$/, '');
  if (!name || name.length > 230) throw new Error('Invalid or overly long file name');
  return /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\s*\.|$)/i.test(name) ? '_' + name : name;
}

async function saveStream(stream, folder, file, meter) {
  const name = safeName(file.name);
  const ext = path.extname(name);
  const stem = path.basename(name, ext);
  await fs.promises.mkdir(folder, {recursive:true});
  const tmp = path.join(folder, '.' + randomUUID() + '.part');
  try {
    const counter = new Transform({ transform(chunk, encoding, cb) {
      if (meter) meter.bytes += chunk.length;
      cb(null, chunk);
    }});
    await pipeline(stream, counter, fs.createWriteStream(tmp, { flags:'wx' }));
    const { size } = await fs.promises.stat(tmp);
    if (file.size != null && file.size !== size) throw new Error('Incomplete transfer. Try again.');
    for (let i = 0; i < 10000; i++) {
      const target = path.join(folder, i ? stem + ' (' + i + ')' + ext : name);
      try {
        try { await fs.promises.link(tmp, target); }
        catch (e) {
          if (!['ENOSYS','EPERM','ENOTSUP','EOPNOTSUPP'].includes(e.code)) throw e;
          await fs.promises.copyFile(tmp, target, fs.constants.COPYFILE_EXCL);
        }
        return {name:path.basename(target),size,folder};
      } catch (e) { if (e.code !== 'EEXIST') throw e; }
    }
    throw new Error('Too many copies of this file');
  } finally {
    await fs.promises.unlink(tmp).catch(()=>{});
  }
}

const downloadsInProgress = new Map();
let folder;
async function transfer(req, url, uiPort) {
  const origin = req.headers.origin;
  const allowed = ['127.0.0.1:' + uiPort, 'localhost:' + uiPort, '127.0.0.1:5173', 'localhost:5173'];
  if (!allowed.includes(req.headers.host) || (origin && !allowed.some(h => origin === 'http://' + h)) ||
      req.headers['x-droidbridge'] !== 'files') throw new Error('Open DroidBridge locally to transfer files.');
  folder ??= path.join(downloads(), 'DroidBridge');
  const action = url.pathname.slice('/api/files/'.length);
  if (action === 'open') {
    await fs.promises.mkdir(folder,{recursive:true});
    const child = spawn('explorer.exe',[folder],{windowsHide:false,stdio:'ignore'});
    await new Promise((resolve,reject)=>{child.once('spawn',resolve);child.once('error',reject);});
    child.unref();
    return { folder };
  }
  const host = url.searchParams.get('host');
  const port = Number(url.searchParams.get('port'));
  const authorization = req.headers.authorization;
  if (!host || !/^[a-zA-Z0-9.-]+$/.test(host) || !port || !authorization?.startsWith('Bearer ')) throw new Error('Pair with the phone first.');
  const headers = {authorization};
  const base = 'http://' + host + ':' + port + '/files';
  async function json(res) {
    const data = await res.json().catch(()=>null);
    if (!res.ok || data == null) throw new Error(data?.error || (res.status === 404 ? 'Update the Android app for file transfers.' : 'Transfer failed (HTTP ' + res.status + ')'));
    return data;
  }
  const job = url.searchParams.get('job');
  const jobKey = authorization + ':' + job;
  if (action === 'progress') {
    if (downloadsInProgress.has(jobKey)) return downloadsInProgress.get(jobKey);
    return json(await fetch(base + '/progress?id=' + encodeURIComponent(job),
      {headers, redirect:'error', signal:AbortSignal.timeout(2000)}));
  }
  if (action === 'send') {
    const name = encodeURIComponent(safeName(url.searchParams.get('name')));
    const size = Number(req.headers['content-length']);
    if (!Number.isSafeInteger(size) || size < 0) throw new Error('File length missing');
    return new Promise((resolve,reject) => {
      const upstream = http.request({hostname:host,port,path:'/files/upload?name='+name+'&id='+encodeURIComponent(job),method:'POST',
        headers:{...headers,'Content-Length':size,'Content-Type':'application/octet-stream'},timeout:120000}, res=>{
        let raw = '';
        res.setEncoding('utf8');
        res.on('error',reject);
        res.on('data',chunk=>{raw+=chunk;});
        res.on('end',()=>{
          try {
            const data = JSON.parse(raw);
            if (res.statusCode !== 200 || data.size !== size) throw new Error(data.error || 'Transfer failed');
            resolve(data);
          } catch(e) { reject(e); }
        });
      });
      upstream.on('timeout',()=>upstream.destroy(new Error('Transfer timed out')));
      upstream.on('error',reject);
      req.on('aborted',()=>upstream.destroy(new Error('Transfer interrupted')));
      req.pipe(upstream);
    });
  }
  const opts = { headers, redirect:'error', signal:AbortSignal.timeout(8000) };
  const files = await json(await fetch(base,opts));
  if (!Array.isArray(files)) throw new Error('Update the Android app for file transfers.');
  if (action === 'list') return { files, folder };
  if (action !== 'receive') throw new Error('Unknown transfer action');
  const file = files.find(f=>f.id===url.searchParams.get('id'));
  if (!file) throw new Error('File no longer shared');
  const query = '?id=' + encodeURIComponent(file.id);
  const response = await fetch(base + '/download' + query,{headers,redirect:'error',signal:AbortSignal.timeout(3600000)});
  if (!response.ok || !response.body) throw new Error('Phone could not open the file');
  const meter = { bytes: 0 };
  downloadsInProgress.set(jobKey, meter);
  let saved;
  try { saved = await saveStream(response.body,folder,file,meter); }
  finally { downloadsInProgress.delete(jobKey); }
  const ack = await fetch(base+'/received'+query,{...opts,method:'POST',signal:AbortSignal.timeout(8000)})
    .then(json).catch(()=>null);
  return {...saved, acknowledged:!!ack?.ok};
}
module.exports = {transfer, saveStream, safeName};
