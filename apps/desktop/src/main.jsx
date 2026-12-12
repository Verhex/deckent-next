import { StrictMode, useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { invoke } from '@tauri-apps/api/core';
import { locale, t } from './i18n.js';

const FAILURES = { DESKTOP_SERVICE_UNCONFIGURED: 'desktop.service.unconfigured', LOCAL_RUNTIME_ENDPOINT_UNSAFE: 'desktop.service.unsafe',
  LOCAL_RUNTIME_TRANSPORT: 'desktop.service.unreachable' };

/** The service status, read through the Rust client only: the renderer never sees the socket. */
async function readStatus() {
  try {
    const response = JSON.parse(await invoke('describe_service'));
    if (!response.ok) return { state: 'refused', text: t('desktop.service.refused', { code: response.error?.code ?? '?' }) };
    const { instanceId, startedAt, build } = response.result;
    const started = typeof startedAt === 'number' ? new Date(startedAt).toLocaleString(locale) : '?';
    return { state: 'running', text: t('desktop.service.running', { instance: String(instanceId).slice(0, 8), started }),
      detail: build?.sourceCommit ? t('desktop.service.build', { build: build.sourceCommit.slice(0, 12) }) : null };
  } catch (error) {
    return { state: 'unavailable', text: t(FAILURES[String(error)] ?? 'desktop.service.unreachable') };
  }
}

function App() {
  const [status, setStatus] = useState({ state: 'checking', text: t('desktop.service.checking') });
  const refresh = useCallback(() => { setStatus({ state: 'checking', text: t('desktop.service.checking') }); void readStatus().then(setStatus); }, []);
  useEffect(refresh, [refresh]);
  return (
    <main>
      <h1>{t('desktop.service.title')}</h1>
      <p id="service-status" data-state={status.state} role="status">{status.text}</p>
      {status.detail ? <p id="service-build">{status.detail}</p> : null}
      {status.state === 'checking' ? null : <button id="service-retry" type="button" onClick={refresh}>{t('desktop.service.retry')}</button>}
    </main>
  );
}

createRoot(document.getElementById('root')).render(<StrictMode><App /></StrictMode>);
