import {useCallback,useEffect,useRef,useState} from 'react';
import {Channel,invoke} from '@tauri-apps/api/core';
import {isRunInspectionRefusal} from '@deckent/desktop';
import {advance,initial,activity,activityBinding,workerCount,attemptKey,attemptsFor,awaitingDelivery,phase,reasonCommand,reasonText,runName,statusKey} from './activity.js';
import {Button,Command,Notice,Row} from './components/index.jsx';
import {readRuns} from './run-reads.js';
import {Attempt,Worker,Operation,Stop} from './Evidence.jsx';
import {cardFailure,disconnectKey,readFailure,responseLimit,versionMismatch} from './status.js';
import {guidance} from './chat.js';

const denied=error=>/DENIED|FORBIDDEN|UNAUTHORIZED|^denied$/u.test(String(error));
const merge=(previous,rows)=>[...new Map([...previous,...rows].map(row=>[row.id,row])).values()];

// Coalesce invalidations while a read is in flight. A heartbeat never rereads all run details.
function follow(request,seed,publish,visible,selected){
  const channel=new Channel();
  let current=seed,closed=false,reading=false;
  const dirty=new Set(),runIds=new Set();
  let refreshDetail=null;
  const emit=value=>{current=value;publish(current);};
  function lost(error){
    if(closed) return;
    closed=true;
    emit(advance(current,{type:'disconnected',error:denied(error)?'denied':String(error)}));
  }
  const needsView=()=>[...visible].some(id=>!loaded.has(id));
  let loaded=new Map(seed.runs.map(r=>[r.id,r]));
  async function read(){
    if(reading || closed || !current.live) return;
    reading=true;
    try{
      while(current.live && !closed && (dirty.size || runIds.size || refreshDetail || needsView())){
        const {generation}=current;
        const valid=()=>current.live && generation===current.generation && !closed;
        const next={...current,cursors:{...current.cursors},loading:false,refused:false,readError:false,limited:false};
        const runs=new Map(current.runs.map(run=>[run.id,run]));
        emit({...current,loading:true});
        async function query(name,args){
          try{return await request(name,args);}
          catch(error){
            // A closed stream can still have a pending inspection. Its binding
            // owns the refusal until the effect disposes the publisher.
            if(name==='run_view' && isRunInspectionRefusal(error)){
              next.refused=true;
              emit(advance(current,{type:'runDenied',id:args.runId,denialKey:readFailure(error)}));
              const marker=current.runs.find(run=>run.id===args.runId);
              loaded.set(args.runId,marker);
              return marker;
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
            return null;
          }
        }
        for(const name of ['cards','inventory','workers']){
          if(!dirty.has(name) || !valid()) continue;
          const after=next.cursors[name]??null;
          if(name==='cards') next.cardError=null;
          const page=await query(name==='cards'?'approvals':name,{after,limit:Math.max(1,Math.ceil(globalThis.innerHeight/50))});
          next[name]=page?merge(after?next[name]??[]:[],page.rows):null;
          next.cursors[name]=page?.after;
          if(name==='workers') next.partial=page?.partial;
          if(name==='inventory' && page) next.ids=[...new Set([...next.ids,...page.rows.map(row=>row.run)])];
        }
        if(refreshDetail && visible.has(refreshDetail)) runs.delete(refreshDetail);
        refreshDetail=null;
        await readRuns(runs,visible,runIds,runId=>query('run_view',{runId}),valid);
        if(!valid()) continue;
        next.readError ||= !next.cards || !next.inventory || !next.workers || [...runs.values()].some(r=>r.phase==='unknown');
        loaded=runs;
        next.changedRuns=new Set(runIds);
        dirty.clear();runIds.clear();
        emit(advance(current,{...next,position:current.position,last:current.last,type:'read',runs:[...runs.values()],generation,at:Date.now()}));
      }
    } finally {reading=false;}
  }
  channel.onmessage=({receipt,events})=>{
    if(!closed){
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
          loaded.clear();
          for(const k of ['workers','inventory','cards']) dirty.add(k);
          current={...current,cursors:{},loading:true};
        } else if(event.type==='heartbeat' && !reading && selected.current){
          // A journal update need not advance the run revision. Refresh only the open pending detail.
          const run=loaded.get(selected.current);
          if(awaitingDelivery(run)) runIds.add(run.id);
        } else if(event.type==='change'){
          if(event.kind==='run') runIds.add(event.id);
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
      publish(current);
      void read();
    }
    void invoke('acknowledge',{receipt}).catch(lost);
  };
  void request('follow',{position:seed.position,channel}).then(lost,lost);
  return {
    read,
    inspect(id,revision){
      if(loaded.get(id)?.revision!==revision) refreshDetail=id;
    },
    more(){if(!reading && current.live){for(const [key,v] of Object.entries(current.cursors)) if(v) dirty.add(key);void read();}},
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
  const last=useRef(initial);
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
    let live=true;
    // Defer opening until after StrictMode's disposable mount.
    globalThis.queueMicrotask(()=>{
      if(!live) return;
      const seed=last.current.scopeId===scopeId && last.current.binding===binding?last.current:initial;
      connection.current=follow(request,seed,value=>{
        if(!live) return;
        last.current={...value,scopeId,binding};
        setState(last.current);
      },visible.current,selected);
    });
    return ()=>{live=false;connection.current?.dispose();};
  },[scopeId,request,binding]);
  return [scopeId===state.scopeId && state.binding===binding?state:initial,()=>connection.current?.more(),observe];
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
  const count=workerCount(activity(state,id),t);
  return <Row className="run work runline" symbol="runs" onClick={e=>go('run',id,e.currentTarget)}>
    <span ref={marker}>{!state.live && t('desktop.run.last')+' ·\u00a0'}{t('desktop.plan.admitted',{run:runName(run??{id},t)})} ·&nbsp;{t(statusKey(run?phase(run):'unknown'))}</span>
    <small>{count && ' · '+count}
      {run?.change?' ·\u00a0'+t('desktop.run.latest',{change:t(statusKey(run.change))}):null}</small>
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

export function WorkDetails({kind,id,revision,state,t,locale,rows,observe,request}){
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
  if(!run || run.phase==='unknown') return <>
    <Notice tone="u">{run?.limited?t('desktop.service.limit'):<>{t(!run && state.live?'desktop.list.pending':'desktop.run.unavailable')} {t('desktop.run.check')}</>}</Notice>
    <Command t={t}>{'/run '+id}</Command></>;
  if(revision!=null && run.revision!==revision) return <>
    <Notice tone="b">{t('desktop.list.changed')}</Notice>
    <Command t={t}>{'/run '+id}</Command></>;
  const workers=state.workers?.filter(w=>w.run===id);
  const attempts=attemptsFor(run,state.inventory);
  return <>
    {!state.live && <Notice tone="b">{t('desktop.run.last')}</Notice>}
    <strong><bdi>{revision!=null && !run.tasks[0]?.title?.trim()?run.id:runName(run,t)}</bdi> ·&nbsp;{t(statusKey(run.phase))}</strong>
    {phase(run)!==run.phase && !['effect','cancelling'].includes(phase(run)) && <p>{t(statusKey(phase(run)))}</p>}
    <small>{t('desktop.run.revision',{revision:run.revision})}</small>
    {run.cancelling && <Notice tone="a">{t('desktop.run.cancelling')}</Notice>}
    {run.cancelling && !run.observation && <p>{t('desktop.delivery.unknown')}</p>}
    {run.tasks.some(task=>task.unknown) && <Notice tone="u">{t('desktop.list.effect')}</Notice>}
    {run.observation?.stopReason && run.observation.stopReason!=='unknown'
      ?<Stop reason={run.observation.stopReason} t={t}/>:<Reason code={run.failureCode??run.reason} t={t} run={run}/>}
    {run.progression && <div className="progression">
      {run.progression.reason!==(run.failureCode??run.reason) && <Reason code={run.progression.reason} t={t} run={run}/>}
      <small>{t('desktop.run.observation',{time:new Date(run.progression.observedAt).toLocaleString(locale)})}</small></div>}
    <Command t={t}>{'/run '+id}</Command>
    {state.live && run.commands?.map(command=><Operation key={JSON.stringify([state.scopeId,id,run.revision,command])} {...{request,command,t,locale}}/>)}
    <h3>{t('desktop.plan.title')}</h3>
    {run.tasks.map(task=><p key={task.id}>{task.title??task.id} ·&nbsp;{t('desktop.run.'+task.phase)}</p>)}
    <h3>{t('desktop.list.attempts')}</h3>
    {state.cursors.inventory && <p>{t('desktop.run.partial')}</p>}
    {run.observation && <small>{t('desktop.attempt.at',{time:new Date(run.observation.at).toLocaleString(locale)})}</small>}
    {!attempts.length && <p>{t(!state.inventory || state.cursors.inventory?'desktop.run.attemptsUnavailable':'desktop.run.noAttempts')}</p>}
    {attempts.map(row=><Attempt key={attemptKey(row)} {...{row,run,t,locale}}/>)}
    <h3>{t('desktop.run.workers')}</h3>
    {state.partial && <p>{t('desktop.run.partial')}</p>}
    {!workers?.length && <p>{t(workers && !state.partial?'desktop.run.none':'desktop.run.unavailable')}</p>}
    {workers?.map(row=><Worker key={attemptKey(row)} {...{row,t}}/>)}
  </>;
}
