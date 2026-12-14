import {useEffect,useRef,useState} from 'react';
import {Channel,invoke} from '@tauri-apps/api/core';
import {advance,initial,activity,phase} from './activity.js';
import {Button,Command,Notice,Row} from './components/index.jsx';
import {guidance} from './chat.js';

const denied=error=>/DENIED|FORBIDDEN|UNAUTHORIZED|^denied$/u.test(String(error));
const merge=(previous,rows)=>[...new Map([...previous,...rows].map(row=>[row.id,row])).values()];

// Coalesce invalidations while a read is in flight. A heartbeat never rereads all run details.
function follow(scopeId,seed,publish){
  const channel=new Channel();
  let current=seed,closed=false,reading=false;
  const dirty=new Set(),runIds=new Set(),cardIds=new Set();
  const emit=value=>{current=value;publish(current);};
  function lost(error){
    if(closed) return;
    closed=true;
    emit(advance(current,{type:'disconnected',error:denied(error)?'denied':String(error)}));
  }
  async function read(){
    if(reading || closed || !current.live) return;
    reading=true;
    try{
      while(current.live && !closed && (dirty.size || runIds.size || cardIds.size)){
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
          if(name==='inventory' && page) for(const {run} of page.rows) if(!runs.has(run)) runIds.add(run);
        }
        const cards=new Map(next.cards?.map(c=>[c.id,c]));
        for(const approvalId of cardIds){
          if(!valid()) break;
          const card=await query('approval_card',{approvalId,revision:null});
          if(card?.pending) cards.set(card.id,card);
          else cards.delete(approvalId);
        }
        if(next.cards) next.cards=[...cards.values()];
        for(const runId of runIds){
          if(!valid()) break;
          const run=await query('run_view',{runId});
          runs.set(runId,run??{id:runId,phase:'unknown',tasks:[]});
        }
        if(!valid()) continue;
        next.readError ||= !next.cards || !next.inventory || !next.workers || [...runs.values()].some(r=>r.phase==='unknown');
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
          runIds.clear();cardIds.clear();
          for(const id of current.ids) runIds.add(id);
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
    more(){if(!reading && current.live){for(const [key,v] of Object.entries(current.cursors)) if(v) dirty.add(key);void read();}},
    dispose(){closed=true;},
    ended:()=>closed,
  };
}

export function useActivity(scopeId){
  const [state,setState]=useState(initial);
  const connection=useRef(null);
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
      });
    });
    return ()=>{live=false;connection.current?.dispose();};
  },[scopeId,retry]);
  return [scopeId===state.scopeId?state:initial,()=>{if(connection.current?.ended()) restart(n=>n+1);},()=>connection.current?.more()];
}

export function Notices({state,t,reconnect}){
  if(!state.live && (state.position||state.error)) return <div className="band offline">
    <Notice tone="b">{t('desktop.run.'+(['denied','stopping'].includes(state.error)?state.error:state.error?'offline':'reconnecting'))}</Notice>
    {state.error && <Button onClick={reconnect}>{t('desktop.service.retry')}</Button>}</div>;
  if(state.gap) return <div className="band gap"><Notice tone="b">{t('desktop.run.gap',{
    from:new Date(state.gap[0]).toLocaleString(),to:new Date(state.gap[1]).toLocaleString()})}</Notice></div>;
  return null;
}

export function RunRow({state,id,t,go}){
  const run=state.runs.find(r=>r.id===id);
  return <Row className="run work runline" symbol="runs" onClick={e=>go('run',id,e.currentTarget)}>
    {!state.live && t('desktop.run.last')} {t('desktop.plan.admitted',{run:id})} · {t('desktop.run.'+(run?phase(run):'unknown'))}
    <small> · {t('desktop.run.count',{count:activity(state,id)??t('desktop.run.unknown')})}
      {run?.change?' · '+t('desktop.run.latest',{change:t('desktop.run.'+run.change)}):null}</small>
  </Row>;
}

export function WorkDetails({kind,id,state,t,locale,rows}){
  if(kind==='card'){
    const record=state.cards?.find(c=>c.id===id);
    const local=rows.find(r=>r.approvalId===id);
    if(!record && (!local||local.outcome)) return <p>{t('desktop.plan.stale')}</p>;
    return <>{!state.live && <Notice tone="b">{t('desktop.run.last')}</Notice>}
      <strong>{record?.summary??local.summary}</strong><code>{id}</code>
      <Notice tone="a">{guidance(record?.assurance??local?.requiredAssurance,t)}</Notice><Command t={t}>/approvals</Command></>;
  }
  const run=state.runs.find(r=>r.id===id);
  if(!run || run.phase==='unknown') return <Notice tone="u">{id} · {t('desktop.run.unavailable')} {t('desktop.run.check')}</Notice>;
  const workers=state.workers?.filter(w=>w.run===id);
  const attempts=state.inventory?.filter(w=>w.run===id);
  return <>
    {!state.live && <Notice tone="b">{t('desktop.run.last')}</Notice>}
    <strong>{run.id} · {t('desktop.run.'+run.phase)}</strong>
    <small>{t('desktop.run.revision',{revision:run.revision})} · {run.reason}</small>
    {run.cancelling && <Notice tone="a">{t('desktop.run.cancelling')}</Notice>}
    {run.tasks.some(task=>task.unknown) && <Notice tone="u">{t('desktop.list.effect')}</Notice>}
    {run.progression && <p className="progression">{t('desktop.run.'+phase(run))} · {t('desktop.run.observation',{time:new Date(run.progression.observedAt).toLocaleString(locale)})} · {run.progression.reason}</p>}
    <h3>{t('desktop.plan.title')}</h3>
    {run.tasks.map(task=><p key={task.id}>{task.title??task.id} · {t('desktop.run.'+task.phase)}</p>)}
    <h3>{t('desktop.list.attempts')}</h3>
    {!attempts?.length && <p>{t('desktop.run.unknown')}</p>}
    {attempts?.map(w=><p key={w.id}>{w.task} · {w.id} · {t('desktop.run.'+(w.ended?'finished':w.launch==='pending'?'pending':'unknown'))}</p>)}
    <h3>{t('desktop.run.workers')}</h3>
    {state.partial && <p>{t('desktop.run.partial')}</p>}
    {!workers?.length && <p>{t(workers && !state.partial?'desktop.run.none':'desktop.run.unavailable')}</p>}
    {workers?.map(w=><p key={w.id}>{w.task} · {w.id} · {t('desktop.run.'+w.process)} · {t('desktop.run.age',{seconds:w.age==null?t('desktop.run.unknown'):Math.floor(w.age/1000)})}</p>)}
    <h3>{t('desktop.run.review')}</h3>
    <p>{t('desktop.run.result')}</p><p>{t('desktop.run.delivery')}</p>
    <Command t={t}>{'/run '+id}</Command>
  </>;
}
