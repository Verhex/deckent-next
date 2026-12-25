import {useState} from 'react';
import {Button,Command,Notice} from './components/index.jsx';
import {deliveryApplies} from './activity.js';
import {operationFailure} from './status.js';

function time(ms,locale,t){
  const at=new Date(ms);
  return ms==null||!Number.isFinite(at.getTime())?t('desktop.run.unknown'):at.toLocaleString(locale);
}

export function Operation({command,request,t,locale}){
  const [detail,setDetail]=useState(null);
  async function inspect(){
    setDetail({pending:true});
    try {
      const record=await request('operation_detail',{commandId:command});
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
      {error && <Notice tone="b">{t(operationFailure(error),{code:error})}</Notice>}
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
    {deliveryApplies(run,row) && <Delivery delivery={row.delivery} {...{t,locale}}/>}
  </section>;
}

// The worker's own words about itself: named as a report, with its time, never as the host's finding.
function Report({row,t,locale}){
  const {activity,model,usage}=row;
  return <>
    <div>{activity?t('desktop.live.reports',{activity:[t('desktop.activity.'+activity.phase),activity.phase==='starting'?null:activity.target,
      activity.at && new Date(activity.at).toLocaleTimeString(locale)].filter(Boolean).join(' · ')}):t('desktop.live.noReport')}</div>
    <small>{model && t('desktop.live.model',{model:model.name})}{model && ' · '}
      {usage?t(usage.final?'desktop.live.usageFinal':'desktop.live.usageSoFar',{input:usage.input.toLocaleString(locale),output:usage.output.toLocaleString(locale)})
        :t('desktop.live.noUsage')}</small>
    {model?.mismatch && <Notice tone="a">{t('desktop.live.mismatch')}</Notice>}
  </>;
}

export function Worker({row,t,locale,title}){
  const seconds=row.age==null?t('desktop.run.unknown'):row.age<1000?'<1':Math.floor(row.age/1000);
  return <section className="state evidence">
    <div className="row"><strong>{title??row.task}</strong><Command short t={t}>{row.id}</Command></div>
    <Report {...{row,t,locale}}/>
    <p>{t('desktop.run.'+row.process)} · {t('desktop.run.age',{seconds})}</p>
    {row.stopReason!=='unknown' && <Stop reason={row.stopReason} t={t}/>}
  </section>;
}
