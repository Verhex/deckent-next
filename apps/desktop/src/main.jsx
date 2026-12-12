import { StrictMode, useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { invoke } from '@tauri-apps/api/core';
import { locale, t } from './i18n.js';
import { statusFrom } from './status.js';

/** The service status, read through the Rust client only (it checks the answer): the renderer never sees the socket. */
const readStatus = () => invoke('describe_service').then(answer => ({ answer }), error => ({ error })).then(outcome => statusFrom(outcome, t, locale));

function App() {
  const [status, setStatus] = useState({ state: 'checking', text: t('desktop.service.checking') });
  const refresh = useCallback(() => { setStatus({ state: 'checking', text: t('desktop.service.checking') }); void readStatus().then(setStatus); }, []);
  useEffect(refresh, [refresh]);
  return (
    <main>
      <h1>{t('desktop.service.title')}</h1>
      <p id="service-status" data-state={status.state} data-code={status.code ?? null} role="status">{status.text}</p>
      {status.detail ? <p id="service-build">{status.detail}</p> : null}
      {status.state === 'checking' ? null : <button id="service-retry" type="button" onClick={refresh}>{t('desktop.service.retry')}</button>}
    </main>
  );
}

createRoot(document.getElementById('root')).render(<StrictMode><App /></StrictMode>);
