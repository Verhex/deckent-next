import {useCallback,useEffect,useRef,useState} from 'react';
import {Channel,invoke} from '@tauri-apps/api/core';
import {advance,initial,activity,phase,reasonCommand,reasonText,runName,statusKey} from './activity.js';
import {Button,Command,Notice,Row} from './components/index.jsx';
import {readRuns} from './run-reads.js';
import {disconnectKey} from './status.js';
import {guidance} from './chat.js';

const denied=error=>/DENIED|FORBIDDEN|UNAUTHORIZED|^denied$/u.test(String(error));
const merge=(previous,rows)=>[...new Map([...previous,...rows].map(row=>[row.id,row])).values()];

// Coalesce invalidations while a read is in flight. A heartbeat never rereads all run details.
function follow(scopeId,seed,publish,visible){
  const channel=new Channel();
  let current=seed,closed=false,reading=false;
  const dirty=new Set(),runIds=new Set(),cardIds=new Set();
  const emit=value=>{current=value;publish(current);};
  function lost(error){
    if(closed) return;
    closed=true;
    emit(advance(current,{type:'disconnected',error:denied(error)?'denied':String(error)}));
  }
  const needsView=()=>[...visible].some(id=>!loaded.has(id));
  let loaded=new Set(seed.runs.map(r=>r.id));
  async function read(){
    if(reading || closed || !current.live) return;
    reading=true;
    try{
      while(current.live && !closed && (dirty.size || runIds.size || cardIds.size || needsView())){
        const {generation}=current;
        const valid=()=>current.live && generation===current.generation && !closed;
        const next={...current,cursors:{...current.cursors},loading:false,refused:false,readError:false};
        const runs=new Map(current.runs.map(run=>[run.id,run]));
        emit({...current,loading:true});
        async function query(name,args){
          try{return await invoke(name,{scopeId,...args});}
          catch(error){
            if(!valid()) return null;
            if(denied(error)){
              next.refused=true;
              if(name==='approval_card') next.cards=null;
            }
            next.readError=true;
            return null;
          }
        }
        for(const name of ['cards','inventory','workers']){
          if(!dirty.has(name) || !valid()) continue;
          const after=next.cursors[name]??null;
          const page=await query(name==='cards'?'approvals':name,{after,limit:Math.max(1,Math.ceil(globalThis.innerHeight/50))});
          next[name]=page?merge(after?next[name]??[]:[],page.rows):null;
          next.cursors[name]=page?.after;
          if(name==='workers') next.partial=page?.partial;
          if(name==='inventory' && page) next.ids=[...new Set([...next.ids,...page.rows.map(row=>row.run)])];
        }
        const cards=new Map(next.cards?.map(c=>[c.id,c]));
        for(const approvalId of cardIds){
          if(!valid()) break;
          const card=await query('approval_card',{approvalId,revision:null});
          if(card?.pending) cards.set(card.id,card);
          else cards.delete(approvalId);
        }
        if(next.cards) next.cards=[...cards.values()];
        await readRuns(runs,visible,runIds,runId=>query('run_view',{runId}),valid);
        if(!valid()) continue;
        next.readError ||= !next.cards || !next.inventory || !next.workers || [...runs.values()].some(r=>r.phase==='unknown');
        loaded=new Set(runs.keys());
        next.changedRuns=new Set(runIds);
        dirty.clear();runIds.clear();cardIds.clear();
        emit(advance(current,{...next,position:current.position,last:current.last,type:'read',runs:[...runs.values()],generation,at:Date.now()}));
      }
    } finally {reading=false;}
  }
  channel.onmessage=({receipt,events})=>{
    if(!closed){
      for(const event of events){
        current=advance(current,{...event,at:Date.now()});
        if(event.type==='snapshot' || event.type==='resumed'){
          if(event.type==='resumed') current={...current,runs:[],cards:null,workers:null,inventory:null};
          else {
            // The prior list is still mounted until React commits this snapshot.
            const present=new Set(current.ids);
            for(const id of visible) if(!present.has(id)) visible.delete(id);
          }
          runIds.clear();cardIds.clear();
          loaded.clear();
          for(const k of ['workers','inventory','cards']) dirty.add(k);
          current={...current,cursors:{},loading:true};
        } else if(event.type==='change'){
          if(event.kind==='run') runIds.add(event.id);
          if(event.kind==='approval') cardIds.add(event.id);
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
  void invoke('follow',{scopeId,position:seed.position,channel}).then(lost,lost);
  return {
    read,
    more(){if(!reading && current.live){for(const [key,v] of Object.entries(current.cursors)) if(v) dirty.add(key);void read();}},
    dispose(){closed=true;},
    ended:()=>closed,
  };
}

export function useActivity(scopeId){
  const [state,setState]=useState(initial);
  const connection=useRef(null);
  const sources=useRef(new Map()),visible=useRef(new Set());
  const observe=useCallback(ids=>{
    const key=Symbol();
    function update(){
      visible.current.clear();
      for(const group of sources.current.values()) for(const id of group) visible.current.add(id);
      void connection.current?.read();
    }
    sources.current.set(key,ids);
    update();
    return ()=>{sources.current.delete(key);update();};
  },[]);
  const [retry,restart]=useState(0);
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
    if(!scopeId || last.current.scopeId && last.current.scopeId!==scopeId) return;
    let live=true;
    // Defer opening until after StrictMode's disposable mount.
    queueMicrotask(()=>{
      if(!live) return;
      connection.current=follow(scopeId,last.current,value=>{
        if(!live) return;
        last.current={...value,scopeId};
        setState(last.current);
      },visible.current);
    });
    return ()=>{live=false;connection.current?.dispose();};
  },[scopeId,retry]);
  return [scopeId===state.scopeId?state:initial,()=>{if(connection.current?.ended()) restart(n=>n+1);},()=>connection.current?.more(),observe];
}

export function Notices({state,t,reconnect}){
  if(!state.live && (state.position||state.error)) return <div className="band offline">
    <Notice tone="b">{t(disconnectKey(state))}</Notice>
    {state.error && <Button onClick={reconnect}>{t('desktop.service.retry')}</Button>}</div>;
  if(state.gap) return <div className="band gap"><Notice tone="b">{t('desktop.run.gap',{
    from:new Date(state.gap[0]).toLocaleString(),to:new Date(state.gap[1]).toLocaleString()})}</Notice></div>;
  return null;
}

export function RunRow({state,id,t,go,observe}){
  const marker=useRef(null);
  useEffect(()=>{
    let release;
    const observer=new globalThis.IntersectionObserver(([entry])=>{
      release?.();
      release=entry.isIntersecting?observe([id]):null;
    });
    observer.observe(marker.current);
    return ()=>{observer.disconnect();release?.();};
  },[id,observe]);
  const run=state.runs.find(r=>r.id===id);
  return <Row className="run work runline" symbol="runs" onClick={e=>go('run',id,e.currentTarget)}>
    <span ref={marker}>{!state.live && t('desktop.run.last')+' ·\u00a0'}{t('desktop.plan.admitted',{run:runName(run??{id},t)})} ·&nbsp;{t(statusKey(run?phase(run):'unknown'))}</span>
    <small> ·&nbsp;{t('desktop.run.count',{count:activity(state,id)??t('desktop.run.unknown')})}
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

export function WorkDetails({kind,id,state,t,locale,rows,observe}){
  useEffect(()=>kind==='run'?observe?.([id]):undefined,[kind,id,observe]);
  if(kind==='card'){
    const record=state.cards?.find(c=>c.id===id);
    const local=rows.find(r=>r.approvalId===id);
    if(!record && (!local||local.outcome)) return <p>{t('desktop.plan.stale')}</p>;
    return <>{!state.live && <Notice tone="b">{t('desktop.run.last')}</Notice>}
      <strong>{record?.summary??local.summary}</strong><code>{id}</code>
      <Notice tone="a">{guidance(record?.assurance??local?.requiredAssurance,t)}</Notice><Command t={t}>/approvals</Command></>;
  }
  const run=state.runs.find(r=>r.id===id);
  if(!run || run.phase==='unknown') return <>
    <Notice tone="u">{t(!run && state.live?'desktop.list.pending':'desktop.run.unavailable')} {t('desktop.run.check')}</Notice>
    <Command t={t}>{'/run '+id}</Command></>;
  const workers=state.workers?.filter(w=>w.run===id);
  const attempts=state.inventory?.filter(w=>w.run===id);
  return <>
    {!state.live && <Notice tone="b">{t('desktop.run.last')}</Notice>}
    <strong>{runName(run,t)} ·&nbsp;{t(statusKey(phase(run)))}</strong>
    <small>{t('desktop.run.revision',{revision:run.revision})}</small>
    {run.cancelling && phase(run)!=='cancelling' && <Notice tone="a">{t('desktop.run.cancelling')}</Notice>}
    {run.tasks.some(task=>task.unknown) && <Notice tone="u">{t('desktop.list.effect')}</Notice>}
    <Reason code={run.failureCode??run.reason} t={t} run={run}/>
    {run.progression && <div className="progression">
      {run.progression.reason!==(run.failureCode??run.reason) && <Reason code={run.progression.reason} t={t} run={run}/>}
      <small>{t('desktop.run.observation',{time:new Date(run.progression.observedAt).toLocaleString(locale)})}</small></div>}
    <Command t={t}>{'/run '+id}</Command>
    <h3>{t('desktop.plan.title')}</h3>
    {run.tasks.map(task=><p key={task.id}>{task.title??task.id} ·&nbsp;{t('desktop.run.'+task.phase)}</p>)}
    <h3>{t('desktop.list.attempts')}</h3>
    {state.cursors.inventory && <p>{t('desktop.run.partial')}</p>}
    {!attempts?.length && <p>{t(!attempts?'desktop.run.attemptsUnavailable':'desktop.run.noAttempts')}</p>}
    {attempts?.map(w=><p key={w.id}>{w.task} ·&nbsp;{w.id} ·&nbsp;{t('desktop.run.'+(w.ended?'finished':w.launch==='pending'?'pending':'unknown'))}</p>)}
    <h3>{t('desktop.run.workers')}</h3>
    {state.partial && <p>{t('desktop.run.partial')}</p>}
    {!workers?.length && <p>{t(workers && !state.partial?'desktop.run.none':'desktop.run.unavailable')}</p>}
    {workers?.map(w=><p key={w.id}>{w.task} ·&nbsp;{w.id} ·&nbsp;{t('desktop.run.'+w.process)} ·&nbsp;{t('desktop.run.age',{seconds:w.age==null?t('desktop.run.unknown'):Math.floor(w.age/1000)})}</p>)}
    <h3>{t('desktop.run.review')}</h3>
    <p>{t('desktop.run.result')}</p><p>{t('desktop.run.delivery')}</p>
  </>;
}
