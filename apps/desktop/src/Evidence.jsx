import {useState} from 'react';
import {invoke} from '@tauri-apps/api/core';
import {Button,Command,Notice} from './components/index.jsx';
import {versionMismatch} from './status.js';

function time(ms,locale,t){
  const at=new Date(ms);
  return ms==null||!Number.isFinite(at.getTime())?t('desktop.run.unknown'):at.toLocaleString(locale);
}

export function Operation({command,scope,t,locale}){
  const [detail,setDetail]=useState(null);
  async function inspect(){
    setDetail({pending:true});
    try {
      const record=await invoke('operation_detail',{scopeId:scope,commandId:command});
      setDetail({record});
    } catch(error) {
      const code=String(error);
      setDetail({error:/^[A-Z][A-Z0-9_]{0,127}$/u.test(code)?code:'DESKTOP_SERVICE_ANSWER_INVALID'});
    }
  }
  const {pending,record,error}=detail??{};
  return <section className="state operation">
    <Button className="outline" aria-expanded={!!detail} disabled={pending} onClick={()=>detail?setDetail(null):inspect()}>
      {t('desktop.operation.open',{command})}</Button>
    <div role="status">
      {pending && t('desktop.list.pending')}
      {error && <Notice tone="b">{versionMismatch(error)?t('desktop.service.version'):t('desktop.operation.refusedRead',{code:error})}</Notice>}
      {record && <div className="state">
        <strong>{record.operation.id} · {t('desktop.operation.version',{version:record.operation.version})}</strong>
        <p>{t('desktop.operation.scope',{scope:record.scopeId})}</p>
        <Notice tone={record.state==='unknown'?'u':'n'}>{t('desktop.operation.'+record.state)}</Notice>
        {record.evidence && <p>{t('desktop.operation.'+record.evidence.kind)} · {time(record.evidence.observedAt,locale,t)}</p>}
      </div>}
    </div>
  </section>;
}

export function Stop({reason,t}){
  if(!reason) return null;
  return <><p>{t('desktop.stop.'+reason)}</p>
    {reason==='seal-refused' && <Command t={t}>deckent doctor</Command>}</>;
}

function Delivery({delivery:d,t,locale}){
  if(!d) return <p>{t('desktop.delivery.unknown')}</p>;
  return <div className="state delivery">
    <strong>{t('desktop.delivery.'+d.state)}</strong>
    <small>{t('desktop.delivery.count',{count:d.attempts})}
      {d.lastOutcome && ' · '+t('desktop.delivery.last',{outcome:t('desktop.outcome.'+d.lastOutcome)})}</small>
    {d.state==='claimed' && <p>{t('desktop.delivery.until',{time:time(d.claimUntil,locale,t)})}</p>}
    {d.state==='queued' && <p>{t('desktop.delivery.next',{time:time(d.nextEligibleAt,locale,t)})}</p>}
  </div>;
}

export function Attempt({row,run,t,locale}){
  const prevented=row.prevented || row.launch==='prevented-before-launch';
  const status=prevented?'attempt.prevented':row.ended?'run.finished':row.launch==='pending'?'run.pending':'attempt.unconfirmed';
  return <section className="state evidence">
    <div className="row"><strong>{row.task}</strong><Command short t={t}>{row.id}</Command>
      {row.current!=null && <small>{t(row.current?'desktop.attempt.current':'desktop.attempt.previous')}</small>}</div>
    <p>{t('desktop.'+status)} · {t('desktop.slot.'+(row.slot??'unknown'))}</p>
    {!prevented && (row.stopReason!=='unknown' || row.ended && run.cancelling) && <Stop reason={row.stopReason} t={t}/>}
    {row.current && !row.ended && !prevented && row.warnAfterMs!=null && <>
      <small>{t('desktop.attempt.signal',{freshness:t('desktop.signal.'+row.freshness),threshold:row.warnAfterMs,
        granted:time(row.grantedAtMs,locale,t),received:time(row.receivedAt,locale,t)})}</small>
      {row.silent===true && <Notice tone="a">{t('desktop.attempt.quiet')}</Notice>}
    </>}
    {run.cancelling && <Delivery delivery={row.delivery} {...{t,locale}}/>}
  </section>;
}

export function Worker({row,t}){
  return <section className="state evidence">
    <div className="row"><strong>{row.task}</strong><Command short t={t}>{row.id}</Command></div>
    <p>{t('desktop.run.'+row.process)} · {t('desktop.run.age',{seconds:row.age==null?t('desktop.run.unknown'):Math.floor(row.age/1000)})}</p>
    {row.stopReason!=='unknown' && <Stop reason={row.stopReason} t={t}/>}
  </section>;
}
