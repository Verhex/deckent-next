import {useEffect,useRef,useState} from 'react';
import limits from './read-limits.json' with {type:'json'};
import {versionMismatch,responseLimit} from './status.js';

export function pageFailure(error){
  if(versionMismatch(error) || error==='ATTEMPT_STORE_VERSION') return 'desktop.service.version';
  if(responseLimit(error)) return 'desktop.service.limit';
  if(/DENIED|FORBIDDEN|UNAUTHORIZED|CHANNEL_REFUSED/u.test(error)) return 'desktop.list.denied';
  if(error==='RUN_LIST_LIMIT') return 'desktop.list.pageLimit';
  if(error==='RUN_LIST_CURSOR_STALE') return 'desktop.list.stale';
  if(error==='RUN_LIST_CURSOR_INVALID'||error==='INVENTORY_QUERY_INVALID') return 'desktop.list.invalid';
  if(error==='DESKTOP_PROJECT_CHANGED') return 'desktop.project.changed';
  return 'desktop.list.readError';
}

export function pageRows(page,details){
  const known=new Map(details.map(run=>[run.id,run]));
  return page.runs.map(row=>{
    const run=known.get(row.runId);
    const title=run?.revision===row.revision && run.tasks?.[0]?.title?.trim();
    return {...row,id:row.runId,kind:'run',name:title||row.runId,status:row.state};
  });
}

// Only the service may issue a continuation. Hold a bounded trail for Back,
// never a cumulative list or a reconstructed cursor.
export function nextPosition(position,page){
  const {after,offset,trail,limit}=position;
  return {after:page.nextAfter,offset:offset+page.runs.length,limit,
    trail:[...trail,{after,offset}].slice(-limits.previousPages)};
}

const first=limit=>({after:null,offset:0,trail:[],limit});
export function useRunPage(request,filter,state,enabled,visible=true){
  const {generation,live}=state;
  const [action,select]=useState(null);
  const [answer,setAnswer]=useState(null);
  const queue=useRef({running:false,next:null});
  const current=x=>x?.request===request && x.generation===generation && x.enabled===enabled;
  const selection=visible && current(action)?action:null;
  const limit=action?.request===request?action.position.limit:limits.runsPerPage;
  const position=selection?.position??first(limit);
  const ready=enabled && live;
  useEffect(()=>{
    // Drop the continuation on leaving Attention, keeping the smaller page
    // the person chose for this binding. The badge still needs that limit.
    if(!visible) select(old=>old?.position.after?{...old,position:first(old.position.limit)}:old);
  },[visible]);
  useEffect(()=>{
    if(!ready){setAnswer(null);select(null);return;}
    let disposed=false;
    // At most one in flight and one pending, even under sustained changes.
    const lane=queue.current;
    lane.next=async()=>{
      if(disposed) return;
      const publish=value=>{
        if(!disposed) setAnswer({request,generation,enabled,selection,...value});
      };
      try{
        const page=await request('run_list',{filter,limit,after:selection?.position.after??null});
        publish({page,at:Date.now()});
      } catch(error){publish({error:String(error)});}
    };
    async function drain(){
      if(lane.running) return;
      lane.running=true;
      try{
        while(lane.next){
          const read=lane.next;
          lane.next=null;
          await read();
        }
      }finally{lane.running=false;}
    }
    void drain();
    return ()=>{disposed=true;};
  },[request,generation,enabled,ready,selection,limit,filter]);
  const result=ready && current(answer) && answer.selection===selection?answer:null;
  const page=result?.page,error=result?.error;
  const move=position=>select({request,generation,enabled,position});
  const smaller=(error==='RUN_LIST_LIMIT'||responseLimit(error)) && limit>1;
  return {page,error,at:result?.at,ready,loading:ready && !result,offset:position.offset,smaller,
    reset:()=>move(first(smaller?Math.floor(limit/2):limit)),
    next:page?.nextAfter?()=>move(nextPosition(position,page)):null,
    previous:page && position.trail.length?()=>move({...position,...position.trail.at(-1),trail:position.trail.slice(0,-1)}):null};
}
