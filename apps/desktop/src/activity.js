export const initial={ids:[],runs:[],workers:null,cards:null,inventory:null,live:false,position:null,generation:0,cursors:{}};

export function advance(state,event) {
  if(event.type==='read'){
    if(!state.live || event.generation!==state.generation) return state;
    const previous=new Map(state.runs.map(run=>[run.id,run]));
    const runs=event.runs.map(run=>({...run,change:change(previous.get(run.id),run)}));
    return {...state,...event,runs,readAt:event.at};
  }
  if(event.type==='disconnected'){
    const base=event.error==='denied'?initial:state;
    return {...base,live:false,error:event.error,generation:state.generation+1};
  }
  const next={...state,position:event.position,last:event.at};
  if(event.type==='heartbeat') return next;
  const snapshot=event.type==='snapshot';
  const ids=snapshot?[...new Set(event.items.run)]:event.kind==='run'&&!state.ids.includes(event.id)?[event.id,...state.ids]:state.ids;
  return {...(snapshot?initial:next),ids,live:true,error:null,generation:state.generation+1,at:event.at,
    position:event.position,last:event.at,
    gap:snapshot && event.reason!=='start' && state.last?[state.last,event.at]:state.gap,
    truncated:snapshot?event.truncated:state.truncated};
}

export function activity(state,id) {
  if(!state.live || !state.workers || state.partial) return null;
  const rows=state.workers.filter(w=>!id || w.run===id);
  if(rows.some(w=>w.process==='unknown')) return null;
  return new Set(rows.filter(w=>w.process==='running').map(w=>w.id)).size;
}

export function change(previous,run) {
  if(!previous) return null;
  if(previous.phase!==run.phase) return run.phase;
  const before=new Map(previous.tasks?.map(task=>[task.id,task.phase]));
  return run.tasks?.find(task=>before.get(task.id)!==task.phase)?.phase ?? previous.change;
}

export function phase(run){
  if(run.tasks?.some(task=>task.phase==='awaiting-decision')) return 'awaiting-decision';
  if(run.tasks?.some(task=>task.unknown)) return 'unknown';
  if(run.cancelling && ['running','parked'].includes(run.phase)) return 'cancelling';
  if(run.phase==='running' && run.progression && run.progression.state!=='eligible') return run.progression.state;
  return run.phase;
}

export function records(state,rows){
  const runs=state.runs.map(run=>({id:run.id,kind:'run',name:run.id,status:phase(run),effect:run.tasks?.some(task=>task.unknown)}));
  const cards=new Map(state.cards?.map(card=>[card.id,card]));
  const local=new Set();
  for(const row of rows){
    if(row.kind==='work' && row.phase==='admitted') local.add('run:'+row.runId);
    if(row.kind!=='approval.requested') continue;
    local.add('card:'+row.approvalId);
    if(!row.outcome) cards.set(row.approvalId,{id:row.approvalId,summary:row.summary,assurance:row.requiredAssurance});
    else if(row.outcome!=='unsettled') cards.delete(row.approvalId);
  }
  const attention=[...cards.values()].map(card=>({id:card.id,kind:'card',name:card.summary,status:'awaiting-decision'}));
  attention.push(...runs.filter(r=>r.effect||['awaiting-decision','unknown','blocked','parked','failed','incomplete','reconciling'].includes(r.status)));
  const chats=rows.length?[{id:'chat',kind:'chat',name:rows[0].text,status:null}]:[];
  const count=state.live && state.cards && !state.readError && !state.truncated && !Object.values(state.cursors).some(Boolean) && !state.loading?attention.length:null;
  return {runs,attention,chats,local,count};
}
