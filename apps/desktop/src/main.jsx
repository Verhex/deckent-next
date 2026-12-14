import { StrictMode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Channel, invoke } from '@tauri-apps/api/core';
import { localeFor, textFor } from './i18n.js';
import { languageAfter, statusFrom } from './status.js';
import { append, escapeAction } from "./chat.js";
import { Reply } from "./Reply.jsx";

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
  const [projects, setProjects] = useState();
  const [rows, setRows] = useState([]);
  const [busy, setBusy] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState();
  const trigger = useRef(), drawer = useRef(), input = useRef(), log = useRef(), stick = useRef(true);
  const current = projects?.find(project => project.current);
  useEffect(() => {
    let live = true;
    setProjects(undefined);
    if (status.state === 'running') void invoke('projects').then(data => {
      if (live) setProjects(data);
    }, () => { if (live) setProjects([]); });
    return () => { live = false; };
  }, [outcome]);
  useEffect(() => {
    if (stick.current) log.current.scrollTop = log.current.scrollHeight;
  }, [rows]);
  async function submit(e) {
    e.preventDefault();
    const text = input.current.value.trim();
    if (!text || busy || !current?.scopeId) return;
    input.current.value = '';
    stick.current = true;
    setError(undefined);
    setBusy(true);
    setRows(old => [...old, { kind:'user', text }]);
    const channel = new Channel();
    channel.onmessage = ({ receipt, events }) => {
      setRows(old => events.reduce(append,old));
      void invoke('acknowledge', { receipt }).catch(setError);
    };
    try {
      const done = await invoke('chat_turn', { scopeId:current.scopeId, text, channel });
      setRows(old => append(old,done));
    } catch (reason) { setError(reason); }
    finally { setBusy(false); setStopping(false); }
  }
  async function stop() {
    if (!busy || stopping) return;
    setStopping(true);
    try { if (await invoke('cancel_turn') !== 'cancelling') setStopping(false); }
    catch (reason) { setError(reason); setStopping(false); }
  }
  useEffect(() => {
    const key = e => {
      if (e.key === 'Escape' && !e.isComposing && escapeAction(drawer.current.open, busy) === 'cancel') void stop();
    };
    window.addEventListener('keydown',key);
    return () => window.removeEventListener('keydown',key);
  },[busy,stopping]);
  const details = rows.filter(row => row.detail);
  const running = status.state === 'running';
  const service = <section className="service">
    <strong>{t('desktop.service.title')}</strong>
    <p id="service-status" data-state={status.state} data-code={status.code ?? null} role="status">{status.text}</p>
    {status.detail && <small>{status.detail}</small>}
    <button id="service-retry" onClick={refresh}>{t('desktop.service.retry')}</button>
  </section>;
  return <main lang={locale}>
    <aside>
      <div className="brand">deckent</div>
      <h2>{t('desktop.chat.projects')}</h2>
      <ul>{projects?.map(({name,current},i) => <li key={i} aria-current={current || undefined}>{name}</li>)}</ul>
      <div className="selected">{t('desktop.chat.title')}</div>
      {running && service}
    </aside>
    <section className="workspace">
      <header><h1>{current?.name ?? t('desktop.chat.title')}</h1>
        <button ref={trigger} id="details" onClick={() => drawer.current.showModal()}>{t('desktop.chat.details')}</button>
      </header>
      {!running && service}
      {projects && !current?.scopeId && <p role="alert">{t('desktop.chat.unavailable')}</p>}
      {error && <p role="alert">{error === 'DESKTOP_TURN_UNKNOWN' ? t('desktop.chat.unknown') : t('desktop.chat.failed',{code:String(error)})}</p>}
      <section className="history" ref={log} tabIndex={0} aria-label={t('desktop.chat.title')}
        onScroll={e => { const el=e.currentTarget; stick.current=el.scrollHeight-el.scrollTop-el.clientHeight<60; }}>
        <div className="column" role="log" aria-live="polite">
          {running && rows.length === 0 && <h2 className="welcome">{t('desktop.chat.ask')}</h2>}
          {rows.map((row,i) => !row.detail && <Row key={i} row={row} t={t} />)}
          {busy && <p role="status">{t(stopping ? 'desktop.chat.stopping' : 'desktop.chat.busy')}</p>}
        </div>
      </section>
      <footer className="column">
        <form onSubmit={submit}>
          <textarea ref={input} rows={2} placeholder={t('desktop.chat.placeholder')} aria-label={t('desktop.chat.placeholder')}
            onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) void submit(e); }} />
          {busy ? <button key="stop" type="button" disabled={stopping} onClick={stop}>{t('desktop.chat.stop')}</button>
            : <button key="send" type="submit" disabled={!current?.scopeId}>{t('desktop.chat.send')}</button>}
        </form>
        <small>{t('desktop.chat.memory')}</small>
      </footer>
    </section>
    <dialog onClose={() => trigger.current?.focus()} ref={drawer} aria-labelledby="drawer-title">
      <header><h2 id="drawer-title">{t('desktop.chat.details')}</h2><button onClick={() => drawer.current.close()}>{t('desktop.chat.close')}</button></header>
      {!details.length && <p>{t('desktop.chat.empty')}</p>}
      {details.map((row,i) => <details key={i}><summary>{t('desktop.chat.'+row.kind)}</summary>
        {row.kind === 'done' ? <p>{t('desktop.chat.'+(row.finish === 'stop' ? 'stopResult' : row.finish))} {row.note}</p>
          : <pre>{JSON.stringify(row,null,2)}</pre>}</details>)}
    </dialog>
  </main>;
}

function Row({row,t}) {
  if (row.kind === 'user') return <article className="user" aria-label={t('desktop.chat.you')}>{row.text}</article>;
  if (row.kind === 'text') return <article className="reply" aria-label={t('desktop.chat.assistant')}><Reply text={row.text} /></article>;
  if (row.kind === 'reasoning') return <details><summary>{t('desktop.chat.reasoning')}</summary><pre>{row.text}</pre></details>;
  if (row.kind.startsWith('approval.')) return <p className="approval" role="status">{row.summary} {t('desktop.chat.'+(row.outcome ?? 'waiting'))}</p>;
  if (row.kind.startsWith('tool.')) return <details className="tool"><summary>{row.name ?? t('desktop.chat.tool')} · {t('desktop.chat.'+(row.status ?? 'active'))}</summary>
    <pre>{[row.target,row.output ?? row.text].filter(Boolean).join('\n')}</pre></details>;
  return null;
}

createRoot(document.getElementById('root')).render(<StrictMode><App /></StrictMode>);
