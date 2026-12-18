import { useEffect, useRef, useState } from 'react';
import * as api from './api';
import { DebugChannelClient, parseExpiresAt, type DebugStatus } from './debugChannel';
import { storedDebugKey } from './pairing';

export function DebugPanel(props: { host: string; port: number; token: string; clientName: string }) {
  const { host, port, token, clientName } = props;
  const [debugKey, setDebugKey] = useState<CryptoKey | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<DebugStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const clientRef = useRef<{ identity: string; key: CryptoKey; client: DebugChannelClient } | null>(null);

  useEffect(() => {
    let active = true;
    storedDebugKey()
      .then(key => { if (active) setDebugKey(key); })
      .catch(() => { if (active) setDebugKey(null); });
    return () => { active = false; };
  }, [host, port, token]);

  async function checkStatus() {
    setBusy(true);
    setError(null);
    try {
      // Read the stored key again so setup finished on this page is picked up.
      const key = await storedDebugKey().catch(() => null);
      setDebugKey(key);
      if (!key) {
        setResult(null);
        return;
      }
      const identity = host + ':' + port + ':' + token + ':' + clientName;
      if (!clientRef.current || clientRef.current.identity !== identity || clientRef.current.key !== key) {
        clientRef.current = {
          identity,
          key,
          client: new DebugChannelClient(clientName, key, (path, payload) =>
            api.debugPost(path, host, port, token, payload))
        };
      }
      setResult(await clientRef.current.client.getStatus());
    } catch (e: any) {
      setResult(null);
      setError(String(e?.message || e));
    } finally {
      setBusy(false);
    }
  }

  const expiryMs = result ? parseExpiresAt(result.sessionExpiresAt) : null;

  return (
    <section className="panel" style={{ marginTop: 20 }}>
      <h2>Debug channel</h2>
      <p style={{ marginBottom: 14 }}>
        This checks encrypted debug status only. Stored events arrive in a later stage.
      </p>
      {debugKey === null && (
        <div className="notice" style={{ marginBottom: 14 }}>
          Run automatic pairing setup again to enable debug.
        </div>
      )}
      <div className="row">
        <button onClick={checkStatus} disabled={busy || debugKey === undefined}>
          {busy ? 'Checking...' : 'Check debug status'}
        </button>
      </div>
      {error && (
        <div role="alert" className="notice err" style={{ marginTop: 14, marginBottom: 0 }}>
          {error}
        </div>
      )}
      {result && (
        <div className="kv" style={{ marginTop: 16 }}>
          <div className="k">Companion version</div>
          <div className="v">{result.companionVersion}</div>
          <div className="k">Protocol version</div>
          <div className="v">{result.debugProtocolVersion}</div>
          <div className="k">Session expiry</div>
          <div className="v">{expiryMs ? new Date(expiryMs).toLocaleString() : String(result.sessionExpiresAt)}</div>
          <div className="k">Stored events</div>
          <div className="v">{result.storedEventsNote || 'Stored events arrive in a later stage.'}</div>
        </div>
      )}
    </section>
  );
}
