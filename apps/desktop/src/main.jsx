import { StrictMode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { invoke } from '@tauri-apps/api/core';
import { localeFor, textFor } from './i18n.js';
import { languageAfter, statusFrom } from './status.js';

/** The describe outcome, read through the Rust client only (it checks the answer): the renderer never sees the socket. */
const readOutcome = () => invoke('describe_service').then(answer => ({ answer }), error => ({ error }));

function App() {
  // The texts follow the installation's language once the service answered with it (kept across later reads); until then the window's.
  const [outcome, setOutcome] = useState(null);
  const [language, setLanguage] = useState(undefined);
  const locale = useMemo(() => localeFor(language), [language]);
  const t = useMemo(() => textFor(locale), [locale]);
  const status = outcome ? statusFrom(outcome, t, locale) : { state: 'checking', text: t('desktop.service.checking') };
  // Retry stays available while a read is pending (a stalled read never locks the window); only the latest read's outcome is shown.
  const latest = useRef(0);
  const refresh = useCallback(() => {
    const read = ++latest.current;
    setOutcome(null);
    void readOutcome().then(next => { if (read !== latest.current) return; setLanguage(known => languageAfter(known, next)); setOutcome(next); });
  }, []);
  useEffect(refresh, [refresh]);
  return (
    <main lang={locale}>
      <h1>{t('desktop.service.title')}</h1>
      <p id="service-status" data-state={status.state} data-code={status.code ?? null} role="status">{status.text}</p>
      {status.detail ? <p id="service-build">{status.detail}</p> : null}
      <button id="service-retry" type="button" onClick={refresh}>{t('desktop.service.retry')}</button>
    </main>
  );
}

createRoot(document.getElementById('root')).render(<StrictMode><App /></StrictMode>);
