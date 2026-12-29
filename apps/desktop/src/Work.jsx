import {useCallback,useEffect,useRef,useState,useSyncExternalStore} from 'react';
import {Channel,invoke} from '@tauri-apps/api/core';
import {isRunInspectionRefusal,shellCommand} from '@deckent/desktop';
import {liveRuns,noWorker,advance,initial,activity,activityBinding,activitySource,workerCount,attemptKey,attemptsFor,queueDetailBeat,finished,deliveryPending,cancelCounts,answerSettled,cancelAnswer,cancelOffer,cancellable,cancelRefusal,deliveryKey,phaseLabel,readSettled,readStarted,shownStatus,stepStore,phase,revisionMove,reasonCommand,reasonText,runName,statusKey} from './activity.js';
import {Button,Command,Notice,Row} from './components/index.jsx';
import {readRunDetail,readRuns,takeReads} from './run-reads.js';
import {Attempt,Worker,Operation,Stop} from './Evidence.jsx';
import {busyRead,cardFailure,disconnectKey,readFailure,responseLimit,versionMismatch} from './status.js';
import {guidance} from './chat.js';

const denied=error=>/DENIED|FORBIDDEN|UNAUTHORIZED|^denied$/u.test(String(error));
const merge=(previous,rows)=>[...new Map([...previous,...rows].map(row=>[row.id,row])).values()];

// Coalesce invalidations while a read is in flight. A heartbeat never rereads all run details.
function follow(request,stream,visible,selected){
  const channel=new Channel();
  let closed=false,reading=false;
  const dirty=new Set(),runIds=new Set(),waiters=new Map();
  let refreshDetail=null;
  const {emit}=stream;
  function lost(error){
    if(closed) return;
    closed=true;
    emit(advance(stream.current,{type:'disconnected',error:denied(error)?'denied':String(error)}));
  }
  const needsView=()=>[...visible].some(id=>!stream.loaded.has(id));
  async function read(){
    if(reading || closed || !stream.current.live) return;
    reading=true;
    try{
      while(stream.current.live && !closed && (dirty.size || runIds.size || refreshDetail || needsView())){
        const {current}=stream;
        const {generation}=current;
        const valid=()=>stream.current.live && generation===stream.current.generation && !closed;
        const next={...current,cursors:{...current.cursors},loading:false,refused:false,readError:false,limited:false};
        const runs=new Map(current.runs.map(run=>[run.id,run]));
        emit({...current,loading:true});
        async function query(name,args){
          try{return await request(name,args);}
          catch(error){
            if(name==='run_view' && isRunInspectionRefusal(error)){
              next.refused=true;
              return stream.refuse(args.runId,readFailure(error));
            }
            if(!valid()) return null;
            if(versionMismatch(error)){lost(error);return null;}
            if(responseLimit(error)){
              next.limited=true;
              if(name==='run_view') return {id:args.runId,phase:'unknown',tasks:[],limited:true};
            }
            if(denied(error)) next.refused=true;
            if(name==='approvals') next.cardError=String(error);
            next.readError=true;
            if(busyRead(error)){
              if(name==='run_view') return {id:args.runId,phase:'unknown',tasks:[],busy:true};
              if(name==='workers') return {busy:true};
            }
            return null;
          }
        }
        for(const name of ['cards','inventory','workers']){
          if(!dirty.has(name) || !valid()) continue;
          const after=next.cursors[name]??null;
          if(name==='cards') next.cardError=null;
          const page=await query(name==='cards'?'approvals':name,{after,limit:Math.max(1,Math.ceil(globalThis.innerHeight/50))});
          if(name==='workers'){
            next.workersStale=!!page?.busy;
            if(next.workersStale) continue;
            next.partial=page?.partial;
          }
          next[name]=page?merge(after?next[name]??[]:[],page.rows):null;
          next.cursors[name]=page?.after;
          if(name==='inventory' && page) next.ids=[...new Set([...next.ids,...page.rows.map(row=>row.run)])];
        }
        if(refreshDetail && visible.has(refreshDetail)) runs.delete(refreshDetail);
        refreshDetail=null;
        const pass=takeReads(runIds,waiters),taken=pass.taken,shown=new Set();
        await readRuns(runs,visible,taken,async runId=>{
          const step=cancelSteps.get(cancelKey(stream.binding,stream.scopeId,runId));
          const run=await readRunDetail(query,runId,step);
          if(run?.cancelStatus || (run && run.phase!=='unknown' && !run.denied && !run.limited)) shown.add(runId);
          return run;},valid,()=>stream.current.pageEpoch);
        if(!valid()){pass.restore();continue;}
        next.readError ||= !next.cards || !next.inventory || !next.workers || [...runs.values()].some(r=>r.phase==='unknown');
        next.changedRuns=taken;
        dirty.clear();
        const latest=stream.current;
        emit(advance(latest,{...next,position:latest.position,last:latest.last,type:'read',runs:[...runs.values()],generation,at:Date.now()}));
        stream.loaded=new Map(stream.current.runs.map(run=>[run.id,run]));
        pass.done(id=>shown.has(id));
      }
    } finally {reading=false;}
  }
  channel.onmessage=({receipt,events})=>{
    if(!closed){
      let {current}=stream;
      for(const event of events){
        current=advance(current,{...event,at:Date.now()});
        if(event.type==='snapshot' || event.type==='resumed'){
          if(event.type==='snapshot'){
            // The prior list is still mounted until React commits this snapshot.
            const present=new Set(current.ids);
            for(const id of visible) if(!present.has(id)) visible.delete(id);
          }
          runIds.clear();
          if(selected.current) runIds.add(selected.current);
          stream.loaded.clear();
          for(const k of ['workers','inventory','cards']) dirty.add(k);
          current={...current,cursors:{},loading:true};
        } else if(event.type==='heartbeat' && !reading && selected.current && globalThis.document?.visibilityState!=='hidden'){
          queueDetailBeat(stream.loaded.get(selected.current),runIds,dirty,current.workersStale);
          if(dirty.has('workers')) current={...current,cursors:{...current.cursors,workers:null}};
        } else if(event.type==='change'){
          if(event.kind==='run') runIds.add(event.id);
          // REVIEW-11 #3: a slot, launch grant or end advances no run revision; the open detail of an unfinished Run reads again.
          if(event.kind==='worker' && selected.current && ['running','parked',undefined].includes(stream.loaded.get(selected.current)?.phase)) runIds.add(selected.current);
          if(event.kind==='approval'){
            dirty.add('cards');
            current={...current,cards:null,cursors:{...current.cursors,cards:null}};
          }
          if(['worker','run'].includes(event.kind)){
            dirty.add('workers');dirty.add('inventory');
            current={...current,cursors:{...current.cursors,workers:null,inventory:null}};
          }
        }
      }
      emit(current);
      void read();
    }
    void invoke('acknowledge',{receipt}).catch(lost);
  };
  void request('follow',{position:stream.current.position,channel}).then(lost,lost);
  return {
    read,
    inspect(id,revision){
      if(stream.loaded.get(id)?.revision!==revision) refreshDetail=id;
    },
    // REVIEW-11 #1, REVIEW-12 #1: a cancel whose answer is a conflict or unknown reads the Run again before anything else is offered;
    // the promise settles once a read that started after this request has shown the Run.
    // REVIEW-13 P1: it settles with whether that read showed the Run.
    // Worker activity and usage are files the service reads, never a ledger change: the open live panel asks for them again.
    workers(){if(reading || closed || !stream.current.live) return;dirty.add('workers');stream.emit({...stream.current,cursors:{...stream.current.cursors,workers:null}});void read();},
    reread(id){const shown=new Promise(done=>waiters.set(id,[...waiters.get(id)??[],done]));runIds.add(id);void read();return shown;},
    more(){if(!reading && stream.current.live){for(const [key,v] of Object.entries(stream.current.cursors)) if(v) dirty.add(key);void read();}},
    dispose(){closed=true;},
  };
}

export function useActivity(scopeId,request,service){
  const binding=activityBinding(service);
  const [state,setState]=useState(initial);
  const connection=useRef(null);
  const sources=useRef(new Map()),visible=useRef(new Set());
  const selected=useRef(null);
  const observe=useCallback((ids,detail=false,revision)=>{
    if(detail){
      selected.current=ids[0];
      if(revision!=null) connection.current?.inspect(ids[0],revision);
    }
    const key=Symbol();
    function update(){
      visible.current.clear();
      for(const group of sources.current.values()) for(const id of group) visible.current.add(id);
      void connection.current?.read();
    }
    sources.current.set(key,ids);
    update();
    return ()=>{if(detail && selected.current===ids[0]) selected.current=null;sources.current.delete(key);update();};
  },[]);
  const [connect]=useState(()=>activitySource(setState));
  useEffect(()=>{
    if(!state.readAt) return;
    const frame=globalThis.requestAnimationFrame(()=>{
      globalThis.performance.clearMarks('desktop-work-render');
      globalThis.performance.mark('desktop-work-render',{detail:{read:state.readAt,rendered:Date.now()}});
    });
    return ()=>globalThis.cancelAnimationFrame(frame);
  },[state.readAt]);
  useEffect(()=>{
    if(!scopeId) return;
    const stream=connect(scopeId,binding);
    let live=true;
    // Defer opening until after StrictMode's disposable mount.
    globalThis.queueMicrotask(()=>{
      if(live) connection.current=follow(request,stream,visible.current,selected);
    });
    return ()=>{live=false;connection.current?.dispose();connection.current=null;};
  },[scopeId,request,binding,connect]);
  const reread=useCallback(id=>connection.current?.reread(id),[]);
  const readWorkers=useCallback(()=>connection.current?.workers(),[]);
  return [scopeId===state.scopeId && state.binding===binding?state:initial,()=>connection.current?.more(),observe,reread,readWorkers];
}

export function Notices({state,t,reconnect,disabled}){
  if(!state.live && (state.position||state.error)) return <div className="band offline">
    <Notice tone="b">{t(disconnectKey(state))}</Notice>
    {state.error && <Button disabled={disabled} onClick={reconnect}>{t('desktop.service.retry')}</Button>}</div>;
  if(state.gap) return <div className="band gap"><Notice tone="b">{t('desktop.run.gap',{
    from:new Date(state.gap[0]).toLocaleString(),to:new Date(state.gap[1]).toLocaleString()})}</Notice></div>;
  return null;
}

export function RunRow({state,id,t,go,observe}){
  const marker=useRef(null);
  const run=state.runs.find(r=>r.id===id);
  useEffect(()=>{
    if(run?.denied) return;
    let release;
    const observer=new globalThis.IntersectionObserver(([entry])=>{
      release?.();
      release=entry.isIntersecting?observe([id]):null;
    });
    observer.observe(marker.current);
    return ()=>{observer.disconnect();release?.();};
  },[id,observe,run?.denied]);
  if(run?.denied) return <Notice tone="e">{t(run.denialKey)}</Notice>;
  const count=workerCount(activity(state,id),t,state.workersStale);
  return <Row className="run work runline" symbol="runs" onClick={e=>go('run',id,e.currentTarget)}>
    <span ref={marker}>{(!state.live || run?.stale) && t('desktop.run.last')+' ·\u00a0'}{t('desktop.plan.admitted',{run:runName(run??{id},t)})} ·&nbsp;{t(shownStatus(run))}</span>
    <small>{count && ' · '+count}
      {run?.change?' ·\u00a0'+t('desktop.run.latest',{change:t(statusKey(phaseLabel(run.change)))}):null}</small>
  </Row>;
}

function Reason({code,run,t}){
  if(!code || ['completed','cancelled','RUN_PROGRESSION_ELIGIBLE'].includes(code)) return null;
  const command=reasonCommand(code);
  return <><p>{reasonText(code,run,t)}</p>
    {command && <Command t={t}>{command}</Command>}
    {code==='dependency-failed' && !run.cancelling && !run.tasks.some(task=>task.unknown) &&
      <p>{t('desktop.reason.closeNext')}</p>}</>;
}

// D8 F6 (C3-C10): cancelling a Run is its own step. It shows the scope, tasks, unresolved effects and revision first; Keep running has
// the first focus. Desktop records the intent only; delivery to workers and the slot release stay the service's and the terminal's.
// REVIEW-11 #1: one command id per reviewed step. A retry repeats it, so the store replays a recorded cancel instead of adding one.
// REVIEW-12 #1, D8-R2 1.8: the step and its id outlive the view (a lost connection or a closed drawer unmounts it), per scope and Run.
// An unknown outcome or a conflict reads the Run again, and nothing is offered again until that read has shown it. A busy service
// refused before anything was recorded, so the same request is offered again. A step opened at an older revision says why it closed.
const cancelSteps=stepStore();
const cancelKey=(binding,scope,id)=>JSON.stringify([binding,scope,id]);
function useCancelStep(key,runId,reread){
  const snapshot=()=>cancelSteps.get(key);
  const step=useSyncExternalStore(cancelSteps.subscribe,snapshot,snapshot);
  const setStep=useCallback(next=>cancelSteps.set(key,next),[key]);
  const readAgain=useCallback(wait=>{
    setStep(current=>readStarted(current,wait));
    const read=reread?.(runId);
    if(read) void read.then(ok=>setStep(current=>readSettled(current,wait,ok)));
  },[reread,runId,setStep]);
  // A step remounted while its read was lost (the connection dropped) reads again.
  useEffect(()=>{const held=cancelSteps.get(key);if(held?.reading && !held.readFailed) readAgain(held.wait);},[key,readAgain]);
  return {step,setStep,readAgain};
}
function CancelLock({step,readAgain,t}){
  const offer=cancelOffer(step);
  return offer==='read'?<><Notice tone="u"><span role="status">{t('desktop.cancel.readFailed')}</span></Notice>
      <Button className="outline" onClick={()=>readAgain(step.wait)}>{t('desktop.service.retry')}</Button></>
    :offer==='reading'?<p role="status">{t('desktop.cancel.reading')}</p>:null;
}
// REVIEW-14 P1: while the Run's last read failed (live, not denied), a locked cancel step keeps its one action: read the Run again under
// the same wait token. It never sends a cancel; another scope's or a denied Run's step is not shown.
function CancelRead({runId,stepKey,reread,t}){
  const {step,readAgain}=useCancelStep(stepKey,runId,reread);
  return step?.reading || step?.unknown?<section className="state cancel">
    {step.unknown && <Notice tone="u"><span role="status">{t('desktop.cancel.unknown',{code:step.unknown})}</span></Notice>}
    <CancelLock {...{step,readAgain,t}}/>
    {!step.reading && <Button className="outline" onClick={()=>reread(runId)}>{t('desktop.service.retry')}</Button>}
  </section>:null;
}
function CancelRun({run,request,t,scopeId,stepKey,reread}){
  const {step,setStep,readAgain}=useCancelStep(stepKey,run.id,reread);
  const lock=<CancelLock {...{step,readAgain,t}}/>;
  async function confirm(){
    const sent={revision:step.revision,commandId:step.commandId},wait=globalThis.crypto.randomUUID();
    setStep({...sent,pending:true,wait});
    let next;
    try {next=cancelAnswer(sent,{answer:await request('cancel_run',{runId:run.id,expectedRevision:sent.revision,commandId:sent.commandId})},wait);}
    catch(error){next=cancelAnswer(sent,{error},wait);}
    setStep(current=>answerSettled(current,wait,next));
    if(next.reading && cancelSteps.get(stepKey)?.wait===wait) readAgain(wait);
  }
  if(run.cancelStatus && !step?.reading && !step?.pending && !step?.view) return <section className="state cancel">
    <Notice tone="a"><span role="status">{t(run.cancelStatus.cancelling?'desktop.cancel.present':'desktop.cancel.absent',{revision:run.cancelStatus.revision})}</span></Notice>
    <Button className="outline" onClick={()=>reread(run.id)}>{t('desktop.cancel.check')}</Button></section>;
  if(step?.view || (step?.unknown && run.cancelling)) return <Notice tone="a"><span role="status">
    {t(step.view?'desktop.cancel.recorded':'desktop.cancel.present',{revision:step.view?.revision??run.revision})}</span></Notice>;
  if(step?.unknown || step?.busy) return <section className="state cancel">
    <Notice tone="u"><span role="status">{step.unknown?t('desktop.cancel.unknown',{code:step.unknown}):t('desktop.cancel.busy')}</span></Notice>
    {lock}
    {cancellable(run) && <Button className="outline" disabled={cancelOffer(step)!=='send'} onClick={confirm}>{t('desktop.cancel.again')}</Button>}</section>;
  if(!cancellable(run) && !step?.reading) return null;
  const refusal=step?.error && cancelRefusal(step.error);
  const moved=step && !step.error && !step.pending && step.revision!==run.revision;
  if(!step || step.error || moved) return <section className="state cancel">
    {moved && <Notice tone="b"><span role="status">{t('desktop.cancel.moved',{from:step.revision,to:run.revision})}</span></Notice>}
    {refusal==='conflict' && <Notice tone="b">{t('desktop.cancel.conflict')}</Notice>}
    {lock}
    {refusal && refusal!=='conflict' && <><Notice tone="e">{t('desktop.service.refused',{code:step.error})}</Notice>
      <p>{t('desktop.cancel.step.'+refusal)}</p>
      <Command t={t}>{refusal==='policy'?'deckent policy status --verbose':shellCommand(['deckent','run','cancel','--scope',scopeId,'--id',run.id])}</Command></>}
    {cancellable(run) && <Button className="outline" disabled={!['open','send'].includes(cancelOffer(step)) || (refusal==='conflict' && run.revision===step.revision)}
      onClick={()=>setStep({revision:run.revision,commandId:'desktop-cancel-'+globalThis.crypto.randomUUID()})}>{t('desktop.cancel.open')}</Button>}</section>;
  return <section className="state cancel" role="alertdialog" aria-labelledby={'cancel-'+run.id}>
    <strong id={'cancel-'+run.id}>{t('desktop.cancel.title',{run:runName(run,t)})}</strong>
    <p>{t('desktop.cancel.scope',{scope:scopeId,revision:step.revision})}</p>
    <ul>{run.tasks.map(task=><li key={task.id}>{task.title??task.id} ·&nbsp;{t('desktop.run.'+task.phase)}</li>)}</ul>
    {run.tasks.some(task=>task.unknown) && <Notice tone="u">{t('desktop.list.effect')}</Notice>}
    {run.cancelling && <p>{t('desktop.cancel.already')}</p>}
    <p>{t('desktop.cancel.consequence')}</p>
    <p>{t('desktop.cancel.view')}</p>
    <div className="actions">
      <Button autoFocus disabled={step.pending} onClick={()=>setStep(null)}>{t('desktop.cancel.keep')}</Button>
      <Button className="danger" disabled={step.pending} onClick={confirm}>{step.pending?t('desktop.cancel.pending'):t('desktop.cancel.confirm')}</Button>
    </div></section>;
}

const LIVE_MS=3000;
// What runs now: each worker's own report, its model and usage, and the Run's cancel in place. Everything else stays in the Run's details.
export function Live({state,t,locale,request,reread,readWorkers,observe,rows,go}){
  const ids=liveRuns(state,rows).join('\n');
  useEffect(()=>ids && observe?observe(ids.split('\n')):undefined,[ids,observe]);
  const running=state.live && !!state.workers?.some(row=>!['finished','lost'].includes(row.process));
  useEffect(()=>{
    if(!running || !observe) return;
    const timer=globalThis.setInterval(()=>{if(globalThis.document.visibilityState!=='hidden') readWorkers();},LIVE_MS);
    return ()=>globalThis.clearInterval(timer);
  },[running,observe,readWorkers]);
  return <>
    {(!state.live || state.workersStale) && state.workers && <Notice tone="b">{t('desktop.run.last')}</Notice>}
    {(!state.workers || state.partial) && <p>{t(state.workers?'desktop.run.partial':'desktop.list.workers.unavailable')}</p>}
    {!ids && noWorker(state) && <p>{t('desktop.live.none')}</p>}
    {ids && ids.split('\n').map(id=>{
      const run=state.runs.find(row=>row.id===id);
      if(run?.denied) return <Notice key={id} tone="e">{t(run.denialKey)}</Notice>;
      const stepKey=cancelKey(state.binding,state.scopeId,id);
      return <section className="liveRun stack" key={id} aria-label={runName(run??{id},t)}>
        <Row className="runline" onClick={e=>go('run',id,e.currentTarget)}>{runName(run??{id},t)} ·&nbsp;{t(shownStatus(run))}</Row>
        {state.workers?.filter(row=>row.run===id && row.process!=='finished').map(row=><Worker key={attemptKey(row)} {...{row,t,locale}}
          title={run?.tasks?.find(task=>task.id===row.task)?.title}/>)}
        {state.live && run && !run.stale && !run.limited && run.phase!=='unknown' && <CancelRun key={stepKey} {...{run,request,t,stepKey,reread}} scopeId={state.scopeId}/>}
      </section>;})}
  </>;
}

export function WorkDetails({kind,id,revision,state,t,locale,rows,observe,request,reread}){
  useEffect(()=>kind==='run'?observe?.([id],true,revision):undefined,[kind,id,observe,revision]);
  if(kind==='card'){
    const record=state.cards?.find(c=>c.id===id);
    const local=rows.find(r=>r.approvalId===id);
    const failure=state.cardError??(!record&&!local?.outcome?local?.cardError:null);
    if(failure) return <Notice tone="u">{t(cardFailure(failure))}</Notice>;
    if(!record && (!local||local.outcome)) return <p>{t('desktop.plan.stale')}</p>;
    return <>{!state.live && <Notice tone="b">{t('desktop.run.last')}</Notice>}
      <strong>{record?.summary??local?.summary??t('desktop.chat.approval-required')}</strong>
      <Command short="approval" t={t}>{id}</Command>
      {record?.command && !record.pending?<section className="state">
        <p>{t('desktop.operation.allowed')}</p>
        {state.live && <Operation key={JSON.stringify([state.scopeId,record.command,record.revision])}
          command={record.command} {...{request,t,locale}}/>}
      </section>:<>
        {record?.operationPending && <p>{t('desktop.operation.pending')}</p>}
        <Notice tone="a">{guidance(record?.assurance??local?.requiredAssurance,t)}</Notice><Command t={t}>/approvals</Command>
      </>}</>;
  }
  const run=state.runs.find(r=>r.id===id);
  if(run?.denied) return <Notice tone="e">{t(run.denialKey)}</Notice>;
  const stepKey=cancelKey(state.binding,state.scopeId,id);
  if(run?.limited) return <>
    <Notice tone="u">{t('desktop.cancel.limited')}</Notice>
    {state.live && (run.cancelStatus?<CancelRun key={stepKey} {...{run,request,t,stepKey,reread}} scopeId={state.scopeId}/>
      :<CancelRead key={stepKey} runId={id} {...{stepKey,reread,t}}/>)}</>;
  if(!run || run.phase==='unknown') return <>
    <Notice tone="u">{t(!run && state.live?'desktop.list.pending':'desktop.run.unavailable')} {t('desktop.run.check')}</Notice>
    <Command t={t}>{'/run '+id}</Command>
    {state.live && <CancelRead key={stepKey} runId={id} stepKey={stepKey} {...{reread,t}}/>}</>;
  const moved=revisionMove(run,revision);
  if(moved==='older') return <p role="status">{t('desktop.list.pending')}</p>;
  const workers=state.workers?.filter(w=>w.run===id);
  const attempts=attemptsFor(run,state.inventory);
  return <>
    {moved==='newer' && <Notice tone="b">{t('desktop.list.changed',{from:revision,to:run.revision})}</Notice>}
    {(!state.live || run.stale) && <Notice tone="b">{t('desktop.run.last')}</Notice>}
    <strong><bdi>{revision!=null && !run.tasks[0]?.title?.trim()?run.id:runName(run,t)}</bdi> ·&nbsp;{t(statusKey(phaseLabel(run.phase==='completed'?finished(run):run.phase)))}</strong>
    {phase(run)!==run.phase && !['effect','cancelling','completed'].includes(phase(run)) && <p>{t(statusKey(phase(run)))}</p>}
    <small>{t('desktop.run.revision',{revision:run.revision})}</small>
    {run.cancelling && <Notice tone="a">{t('desktop.run.cancelling')}</Notice>}
    {run.cancelling && !run.observation && <p>{t('desktop.delivery.unknown')}</p>}
    {run.tasks.some(task=>task.unknown) && <Notice tone="u">{t('desktop.list.effect')}</Notice>}
    {run.phase==='completed' && deliveryPending(run) && <><Notice tone="a">{t('desktop.delivery.decideInTerminal')}</Notice><Command t={t}>/deliver</Command></>}
    {run.observation?.stopReason && run.observation.stopReason!=='unknown'
      ?<Stop reason={run.observation.stopReason} t={t}/>:<Reason code={run.failureCode??run.reason} t={t} run={run}/>}
    {run.progression && <div className="progression">
      {run.progression.reason!==(run.failureCode??run.reason) && <Reason code={run.progression.reason} t={t} run={run}/>}
      <small>{t('desktop.run.observation',{time:new Date(run.progression.observedAt).toLocaleString(locale)})}</small></div>}
    <Command t={t}>{'/run '+id}</Command>
    {run.cancelling && <>{cancelCounts(run) && <p>{t('desktop.cancel.result',cancelCounts(run))}</p>}<p>{t('desktop.cancel.delivery')}</p>
      <Command t={t}>{shellCommand(['deckent','run','inspect','--scope',state.scopeId,'--id',id])}</Command></>}
    {state.live && run.stale && <CancelRead key={stepKey} runId={id} stepKey={stepKey} {...{reread,t}}/>}
    {state.live && !run.stale && <CancelRun key={stepKey} {...{run,request,t,stepKey,reread}} scopeId={state.scopeId}/>}
    {state.live && !run.stale && run.commands?.map(command=><Operation key={JSON.stringify([state.scopeId,id,run.revision,command])} {...{request,command,t,locale}}/>)}
    <h3>{t('desktop.plan.title')}</h3>
    {run.tasks.map(task=><div key={task.id}><p>{task.title??task.id} ·&nbsp;{t('desktop.run.'+task.phase)}
      {deliveryKey(task) && <> ·&nbsp;{t(deliveryKey(task))}</>}</p>
      {task.claimedFiles?.length>0 && <><small>{t('desktop.delivery.claim')}</small><ul>{task.claimedFiles.map(file=><li key={file}><bdi>{file}</bdi></li>)}</ul></>}
      {['awaiting-delivery','set-aside'].includes(task.delivery) && <><small>{t('desktop.delivery.preview')}</small>
        <Command t={t}>{shellCommand(['deckent','task','patch-preview','--scope',state.scopeId,'--run',id,'--task',task.id])}</Command></>}</div>)}
    <h3>{t('desktop.list.attempts')}</h3>
    {state.cursors.inventory && <p>{t('desktop.run.partial')}</p>}
    {run.observation && <small>{t('desktop.attempt.at',{time:new Date(run.observation.at).toLocaleString(locale)})}</small>}
    {!attempts.length && <p>{t(!state.inventory || state.cursors.inventory?'desktop.run.attemptsUnavailable':'desktop.run.noAttempts')}</p>}
    {attempts.map(row=><Attempt key={attemptKey(row)} {...{row,run,t,locale}}/>)}
    <h3>{t('desktop.run.workers')}</h3>
    {state.workersStale && workers && <Notice tone="b">{t('desktop.run.last')}</Notice>}
    {state.partial && <p>{t('desktop.run.partial')}</p>}
    {!workers?.length && <p>{t(workers && !state.partial?'desktop.run.none':'desktop.run.unavailable')}</p>}
    {workers?.map(row=><Worker key={attemptKey(row)} {...{row,t,locale}}/>)}
  </>;
}
