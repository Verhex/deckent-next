import { StrictMode, useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { invoke } from '@tauri-apps/api/core';
import { locale, t } from './i18n.js';

const FAILURES = { DESKTOP_SERVICE_UNCONFIGURED: 'desktop.service.unconfigured', LOCAL_RUNTIME_ENDPOINT_UNSAFE: 'desktop.service.unsafe',
  LOCAL_RUNTIME_TRANSPORT: 'desktop.service.unreachable', DESKTOP_SERVICE_ANSWER_INVALID: 'desktop.service.invalid' };
const invalid = () => ({ state: 'unavailable', text: t('desktop.service.invalid') });

/** The service status, read through the Rust client only (it checks the answer): the renderer never sees the socket. */
async function readStatus() {
  let status;
  try { status = JSON.parse(await invoke('describe_service')); } catch (error) {
    const code = String(error);
    if (FAILURES[code]) return { state: 'unavailable', text: t(FAILURES[code]) };
    return /^[A-Z][A-Z0-9_]{0,127}$/.test(code) ? { state: 'refused', text: t('desktop.service.refused', { code }) } : invalid();
  }
  const { instanceId, startedAt, sourceCommit } = status ?? {};
  // Status evidence only from a checked answer: anything else is the typed invalid-answer line, never "running".
  if (typeof instanceId !== 'string' || !instanceId || !Number.isSafeInteger(startedAt) || startedAt < 0 || (sourceCommit !== null && typeof sourceCommit !== 'string')) return invalid();
  return { state: 'running', text: t('desktop.service.running', { instance: instanceId.slice(0, 8), started: new Date(startedAt).toLocaleString(locale) }),
    detail: sourceCommit ? t('desktop.service.build', { build: sourceCommit.slice(0, 12) }) : null };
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
