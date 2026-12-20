import {useEffect,useMemo,useRef,useState} from 'react';
import limits from './read-limits.json' with {type:'json'};
import {busyRead,readFailure,responseLimit} from './status.js';
import {headline,phaseLabel} from './activity.js';

export function pageFailure(error){
  if(error==='RUN_LIST_LIMIT') return 'desktop.list.pageLimit';
  if(error==='RUN_LIST_CURSOR_STALE') return 'desktop.list.stale';
  if(error==='RUN_LIST_CURSOR_INVALID') return 'desktop.list.invalid';
  if(responseLimit(error)) return 'desktop.list.responseLimit';
  if(error==='INVENTORY_UNAVAILABLE') return 'desktop.list.inventory';
  return readFailure(error)??'desktop.list.readError';
}

export function pageRows(page,details){
  const known=new Map(details.map(run=>[run.id,run]));
  return page.runs.map(row=>{
    const run=known.get(row.runId);
    const title=run?.revision===row.revision && run.tasks?.[0]?.title?.trim();
    // REVIEW-12 #2, D8-R2 1.5: the row says what the detail says. A loaded detail of this or a newer revision gives the shown label (the
    // same phase and delivery split as the heading); without one, an accepted row says only that the execution finished. The list's
    // own state stays for the filter.
    // REVIEW-13 P2: the label is the work's phase, never the worker's: a running Run reads "in progress", since it does not prove a running
    // worker. The worker's observation stays on its own line: the list's blocker; an unknown one says only that the worker is not observed.
    // REVIEW-14 P2: no finer cause is inferred. The list row carries no reason, the detail is another read at another time, its
    // observation is optional and per task, and a slot wait needs admission and dispatch evidence the Desktop does not hold.
    const loaded=run && !run.stale && run.phase!=='unknown' && run.revision>=row.revision;
    const shown=loaded?headline(run):row.state==='accepted'?'executed':row.state;
    return {...row,id:row.runId,kind:'run',name:title||row.runId,status:row.state,label:phaseLabel(shown),worker:row.blocker==='unknown'?'worker-unobserved':null};
  });
}

// Only the service may issue a continuation. Hold a bounded trail for Back,
// never a cumulative list or a reconstructed cursor.
export function nextPosition(position,page){
  const {after,trail,limit}=position;
  return {after:page.nextAfter,limit,trail:[...trail,after].slice(-limits.previousPages)};
}

const first=limit=>({after:null,trail:[],limit});

// One active read and one coalesced refresh. Only a new binding or an explicit
// page selection supersedes an answer. Only explicit capacity refusals may
// retain the same target's last observation and accept another event.
// L16: a beat (`soft`) reads the same target again only when no read is running or queued; it never supersedes or queues.
export function pageQueue(publish){
  let current=null,running=false,pending=false,refused=false,verified=null;
  return async (target,soft)=>{
    if(soft && (running || pending || !target || target!==current)) return;
    if(target!==current){verified=null;refused=false;}
    current=target;
    pending=!!target && !refused;
    if(running) return;
    running=true;
    try{
      while(pending){
        pending=false;
        const read=current;
        try{
          const page=await read.request('run_list',read.query);
          if(current!==read) continue;
          verified={target:read,page,at:Date.now()};
          publish(verified);
        }catch(error){
          if(current!==read) continue;
          const code=String(error);
          if(!busyRead(code)){
            verified=null;
            refused=true;
            pending=false;
          }
          publish({target:read,...verified,error:code});
        }
      }
    }finally{running=false;}
  };
}

// L16: rows a worker may still fall silent in (the monitor's open states); only a page holding one reads again on a beat. REVIEW-14 P2:
// an unknown row too, since an active worker not yet sampled reads unknown until a later read.
const OPEN=new Set(['progressing','waiting','blocked','parked','unknown']);
export const beatWanted=(page,visible,hidden,error)=>!!visible && !hidden && (busyRead(error) || !!page?.runs?.some(row=>OPEN.has(row.state)));

export function useRunPage(request,filter,state,enabled,visible=true){
  const {generation,live,scopeId,pageEpoch,beat}=state;
  const [action,select]=useState(null);
  const [answer,setAnswer]=useState(null);
  const [refresh]=useState(()=>pageQueue(setAnswer));
  const ready=enabled && live;
  const binding=useMemo(()=>({request,scopeId,pageEpoch,filter,ready}),[request,scopeId,pageEpoch,filter,ready]);
  const selection=action?.binding===binding?action.position:null;
  const limit=selection?.limit??limits.runsPerPage;
  const active=visible?selection:null;
  const position=active??first(limit);
  const target=useMemo(()=>binding.ready?{request:binding.request,
    query:{filter:binding.filter,limit,after:active?.after??null}}:null,[binding,limit,active]);
  useEffect(()=>{
    if(!ready){setAnswer(null);select(null);}
    else if(!visible && selection?.after) select({binding,position:first(limit)});
  },[ready,visible,binding,selection,limit]);
  useEffect(()=>()=>{void refresh(null);},[refresh,target]);
  useEffect(()=>{void refresh(target);},[refresh,target,generation]);
  const result=target && answer?.target===target?answer:null;
  const page=result?.page,error=result?.error;
  // L16 (owner 2026-12-19): on each heartbeat an open, shown page with an open row reads again, at most one read at a time.
  const wanted=beatWanted(page,visible,globalThis.document?.visibilityState==='hidden',error);
  const heard=useRef(beat);
  useEffect(()=>{if(heard.current===beat) return; heard.current=beat; if(wanted) void refresh(target,true);},[refresh,target,wanted,beat]);
  const move=position=>select({binding,position});
  const smaller=(error==='RUN_LIST_LIMIT'||responseLimit(error)) && limit>1;
  return {page,error,at:result?.at,ready,loading:ready && !result,pageKey:position.after?.openSet,smaller,
    reset:()=>move(first(smaller?Math.floor(limit/2):limit)),
    next:page?.nextAfter?()=>move(nextPosition(position,page)):null,
    previous:page && position.trail.length?()=>move({...position,after:position.trail.at(-1),trail:position.trail.slice(0,-1)}):null};
}
