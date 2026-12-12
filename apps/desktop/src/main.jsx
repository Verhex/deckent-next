import { StrictMode, useCallback, useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { invoke } from '@tauri-apps/api/core';
import { localeFor, textFor } from './i18n.js';
import { languageOf, statusFrom } from './status.js';

/** The describe outcome, read through the Rust client only (it checks the answer): the renderer never sees the socket. */
const readOutcome = () => invoke('describe_service').then(answer => ({ answer }), error => ({ error }));

function App() {
  // The texts follow the installation's language once the service answered with it; until then the window's language.
  const [outcome, setOutcome] = useState(null);
  const locale = useMemo(() => localeFor(outcome ? languageOf(outcome) : undefined), [outcome]);
  const t = useMemo(() => textFor(locale), [locale]);
  const status = outcome ? statusFrom(outcome, t, locale) : { state: 'checking', text: t('desktop.service.checking') };
  const refresh = useCallback(() => { setOutcome(null); void readOutcome().then(setOutcome); }, []);
  useEffect(refresh, [refresh]);
  return (
    <main lang={locale}>
      <h1>{t('desktop.service.title')}</h1>
      <p id="service-status" data-state={status.state} data-code={status.code ?? null} role="status">{status.text}</p>
      {status.detail ? <p id="service-build">{status.detail}</p> : null}
      {status.state === 'checking' ? null : <button id="service-retry" type="button" onClick={refresh}>{t('desktop.service.retry')}</button>}
    </main>
  );
}

createRoot(document.getElementById('root')).render(<StrictMode><App /></StrictMode>);
