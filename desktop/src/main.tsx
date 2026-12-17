import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './styles.css';

// Keep a separate lease for each window, including when a second shortcut opens it.
if (import.meta.env.PROD) {
  const endpoint = '/api/window?id=' + crypto.randomUUID();
  const pulse = () => { void fetch(endpoint, { method: 'POST' }).catch(() => {}); };
  pulse();
  window.setInterval(pulse, 15000);
  window.addEventListener('pageshow', pulse);
  window.addEventListener('pagehide', () => navigator.sendBeacon(endpoint + '&close=1'));
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
