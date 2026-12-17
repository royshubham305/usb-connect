import { useCallback, useEffect, useRef, useState } from 'react';
import { FolderOpen, UploadCloud, ArrowDownLeft, ArrowUpRight, Inbox, CheckCircle2, File, X, History, Download } from 'lucide-react';

function format(n: number | null) {
  if (n == null) return 'Unknown size';
  const unit = Math.min(4, Math.floor(Math.log10(Math.max(1,n)) / 3));
  return (n / 1000**unit).toFixed(unit ? 1 : 0) + ' ' + ['B','KB','MB','GB','TB'][unit];
}
type Item = {name:string; size:number|null; sent:boolean; bytes:number; time:string; done:boolean};


type Offer = { id: string; name: string; size: number | null };
type Props = { host: string; port: number; token: string | null };

export function FileTransfer({host, port, token}: Props) {
  const [files, setFiles] = useState<Offer[]>([]);
  const [selected, setSelected] = useState<File[]>([]);
  const [folder, setFolder] = useState('');
  const [current, setCurrent] = useState<Item|null>(null);
  const [recent, setRecent] = useState<Item[]>([]);
  const [drag, setDrag] = useState(false);
  const [error, setError] = useState('');
  const [pollError, setPollError] = useState('');
  const [busy, setBusy] = useState(false);
  const picker = useRef<HTMLInputElement>(null);

  const call = useCallback(async (action: string, file?: File, id?: string, job?: string) => {
    const params = new URLSearchParams({ host, port: String(port) });
    if (job) params.set('job', job);
    if (file) params.set('name', file.name);
    if (id) params.set('id', id);
    const response = await fetch('/api/files/' + action + '?' + params, {
      method: 'POST', body: file, headers: {
        'X-DroidBridge': 'files', ...(token ? {Authorization: 'Bearer ' + token} : {})
      }
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Transfer failed');
    return data;
  }, [host, port, token]);

  useEffect(() => {
    if (!token) return;
    let active = true;
    let timer: number;
    async function refresh() {
      try {
        const data = await call('list');
        if (!active) return;
        setFolder(data.folder);
        setFiles(data.files);
        setPollError('');
      } catch (e) {
        if (active) setPollError(String(e));
      } finally {
        if (active) timer = window.setTimeout(refresh, 4000);
      }
    }
    refresh();
    return () => { active = false; window.clearTimeout(timer); };
  }, [call, token]);


  async function run(action: 'send' | 'receive' | 'open', offers: Offer[] = []) {
    setBusy(true);
    setError('');
    try {
      if (action === 'open') { await call('open'); return; }
      const batch = action === 'send' ? selected : offers;
      for (const [index, file] of batch.entries()) {
        const job = crypto.randomUUID();
        const item: Item = {name:file.name, size:file.size, sent:action === 'send', bytes:0,
          time:(index + 1) + ' of ' + batch.length, done:false};
        setCurrent(item);
        let live = true;
        let timer: number;
        async function poll() {
          try {
            const {bytes} = await call('progress', undefined, undefined, job);
            if (live && Number.isFinite(bytes)) setCurrent(old => old && {...old, bytes:Math.max(bytes,old.bytes)});
          } catch { /* A missed sample must not interrupt a transfer. */ }
          if (live) timer = window.setTimeout(poll, 240);
        }
        timer = window.setTimeout(poll, 150);
        try {
          const saved = 'id' in file ? await call('receive',undefined,file.id,job) : await call('send',file,undefined,job);
          const result = {...item, done:true, bytes:saved.size, size:saved.size, name:saved.name};
          setCurrent(result);
          setRecent(prev => [{...result, time:new Date().toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'})}, ...prev].slice(0,30));
          if ('id' in file) {
            setFiles(prev => prev.filter(f => f.id !== file.id));
            if (!saved.acknowledged) throw new Error('Saved on PC. Cancel the waiting file on Android.');
          } else setSelected(prev => prev.filter(f => f !== file));
        } finally {
          live = false;
          window.clearTimeout(timer);
        }
      }
    } catch (e) {
      setCurrent(old=>old?.done ? old : null);
      setError(String(e));
    } finally { setBusy(false); }
  }

  const percent = !current ? 0 : current.done ? 100 : current.size == null ? null :
    Math.min(99, Math.floor(current.bytes * 100 / Math.max(1,current.size)));
  const select = (list: FileList | null) => {
    if (token && !busy && list?.length) {
      setSelected(Array.from(list));
      setCurrent(null);
      setError('');
    }
  };
  return <div className="transfers">
    {current && <section className="panel meter">
      <div className="row between">
        <div className="row"><span className="glyph">{current.done ? <CheckCircle2/> : current.sent ? <ArrowUpRight/> : <ArrowDownLeft/>}</span>
          <div className="filename"><b>{current.name}</b>
            <p>{current.done ? current.sent ? 'Saved on phone' : 'Saved on PC' : current.sent ? 'Sending to phone' : 'Receiving from phone'} · {current.time}</p>
          </div>
        </div>
        <strong>{percent == null ? format(current.bytes) : percent + '%'}</strong>
      </div>
      <div className="track" role="progressbar" aria-label={current.name} aria-valuenow={percent ?? undefined}>
        <i className={percent == null ? 'unknown' : ''} style={{width:(percent ?? 35) + '%'}}/>
      </div>
      <small>{format(current.bytes)}{current.size !== null && ' of ' + format(current.size)}</small>
    </section>}
    {error && <div role="alert" className="notice err">{error}</div>}
    <div className="grid filegrid">
      <section className="panel stack">
        <h2><ArrowUpRight/>Send to phone</h2>
        <p>Files go to Download/DroidBridge on Android.</p>
        <input type="file" hidden multiple id="transferFiles" ref={picker}
          onChange={e=>{ select(e.target.files); e.target.value=''; }} />
        <button disabled={!token || busy} className={'drop ' + (drag ? 'drag' : '')}
          onDragOver={e=>{e.preventDefault();setDrag(true)}} onDragLeave={()=>setDrag(false)}
          onDrop={e=>{e.preventDefault();setDrag(false);select(e.dataTransfer.files)}} onClick={()=>picker.current?.click()}>
          <UploadCloud size={35} strokeWidth={1.65}/>
          <b>{selected.length ? 'Change selection' : 'Drop files here'}</b>
          <span>or <u>choose files</u> from this PC</span>
        </button>
        {selected.map((f,i)=><div className="offer" key={i}><File size={17}/><span>{f.name}<small>{format(f.size)}</small></span>
          <button disabled={busy} className="plain" aria-label={'Remove ' + f.name} onClick={()=>setSelected(prev=>prev.filter(x=>x!==f))}><X size={17}/></button></div>)}
        {selected.length>0 && <button disabled={busy || !token} onClick={()=>run('send')}>Send to phone ({selected.length})</button>}
      </section>
      <section className="panel stack">
        <h2><ArrowDownLeft/>Receive from phone</h2>
        <p>Choose files in the Android app to see them here.</p>
        {token && pollError ? <p className="err">{pollError}</p> : !files.length || !token ?
          <div className="empty"><Inbox size={36} strokeWidth={1.5}/><b>No files waiting</b></div> :
          <div className="offered">{files.map(f=><div className="offer" key={f.id}>
            <File size={18}/><span>{f.name}<small>{format(f.size)}</small></span>
            <button disabled={busy} onClick={()=>run('receive',[f])}><Download size={15}/>Save</button>
          </div>)}
          {files.length>1 && <button disabled={busy} onClick={()=>run('receive',files)}>Save all</button>}</div>}
        <button className="secondary" title={folder} disabled={busy} onClick={()=>run('open')}><FolderOpen size={17}/>Open PC folder</button>
      </section>
    </div>
    <section className="panel recent">
      <h2><History/>Recent transfers</h2>
      {!recent.length ? <p>Completed files will appear here during this session.</p> : recent.map((file,i)=>
        <div key={i} className="offer">{file.sent ? <ArrowUpRight/> : <ArrowDownLeft/>}<span>{file.name}<small>{file.sent ? 'Sent' : 'Received'} · {format(file.size)}</small></span><small>{file.time}</small><CheckCircle2 size={17}/></div>)}
    </section>
  </div>;
}
