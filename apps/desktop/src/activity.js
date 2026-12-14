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
  if(phase(previous)!==phase(run)) return phase(run);
  const before=new Map(previous.tasks?.map(task=>[task.id,task.phase]));
  return run.tasks?.find(task=>before.get(task.id)!==task.phase)?.phase ?? previous.change;
}

export function runName(run,t){
  const extra=(run.tasks?.length??0)-1;
  const name=run.tasks?.[0]?.title?.trim() || t('desktop.list.run');
  return name+(extra>0?' '+t('desktop.list.moreTasks',{count:extra}):'')+' · '+[...run.id].slice(0,8).join('');
}

const reasons=new Map(Object.entries({
  POLICY_DENIED:'policy',POLICY_APPROVAL_UNSUPPORTED:'approval',
  WORKER_MODEL_NOT_ACTIVE:'worker',WORKER_MODEL_UNPINNED:'worker',WORKER_MODEL_UNASSIGNED:'worker',
  RUN_PROGRESSION_MAINTENANCE_ONLY:'maintenance',RUN_PROGRESSION_SESSION_UNVERIFIED:'session',
  RUN_PROGRESSION_COVERAGE_UNVERIFIED:'coverage',RUN_PROGRESSION_EVALUATION_UNVERIFIED:'evaluation',
  RUN_PROGRESSION_REPROPOSE_REQUIRED:'repropose',RUN_PROGRESSION_PARKED:'parked',
  RUN_PROGRESSION_PARK_UNAVAILABLE:'parkUnavailable',RUN_STORE_CONFLICT:'conflict',
}));
for(const key of ['dependency-failed','dependency-cancelled','awaiting-decision','evaluation-not-ready','needs-input','operator-hold',
  'progression-failed','quota-exhausted','quota-ask','environment-not-ready','worker-approval-expired','operator-close','park-timeout'])
  reasons.set(key,key);
export const reasonKey=code=>reasons.has(code)?'desktop.reason.'+reasons.get(code):null;
export const statusKey=status=>status==='effect'?'desktop.list.effectState':'desktop.run.'+status;
export const attentionStates=['awaiting-decision','effect','blocked','parked','failed','incomplete','unknown'];
export const runStates=[...attentionStates,'running','maintenance-only','cancelling','completed','cancelled'];

export function phase(run){
  if(run.tasks?.some(task=>task.unknown)) return 'effect';
  if(run.tasks?.some(task=>task.phase==='awaiting-decision')) return 'awaiting-decision';
  if(run.cancelling && ['running','parked'].includes(run.phase)) return 'cancelling';
  if(run.phase==='running' && run.progression && run.progression.state!=='eligible') return run.progression.state;
  return run.phase;
}

// Only a positive, evidenced lower bound may be marked with a plus.
function tally(size,partial){
  return partial?(size?size+'+':null):size;
}

export function records(state,rows,t=key=>key){
  const known=new Map(state.runs.map(run=>[run.id,run]));
  const ids=new Set([...state.ids,...known.keys()]);
  const cards=new Map(state.cards?.map(card=>[card.id,card]));
  const local=new Set();
  let joining=false;
  for(const row of rows){
    if(row.kind==='work' && row.phase==='admitted'){
      local.add('run:'+row.runId);
      ids.add(row.runId);
    }
    if(row.kind!=='approval.requested') continue;
    local.add('card:'+row.approvalId);
    if(!row.outcome){
      joining ||= !cards.has(row.approvalId);
      cards.set(row.approvalId,{id:row.approvalId,summary:row.summary,assurance:row.requiredAssurance});
    } else if(row.outcome!=='unsettled') cards.delete(row.approvalId);
  }
  const unread=[];
  const runs=Array.from(ids,id=>{
    const run=known.get(id);
    if(!run) unread.push(id);
    return {id,kind:'run',name:runName(run??{id},t),status:run?phase(run):null};
  });
  const attention=[...cards.values()].map(card=>({id:card.id,kind:'card',name:card.summary,status:'awaiting-decision'}));
  attention.push(...runs.filter(r=>attentionStates.includes(r.status)));
  const chats=rows.length?[{id:'chat',kind:'chat',name:rows[0].text,status:null}]:[];
  const readable=state.live && state.cards && !state.refused;
  const partial=!!(state.cursors.cards || joining || state.loading);
  const pending=readable?tally(cards.size,partial):null;
  const count=readable && !state.readError?tally(attention.length,partial || unread.length || state.truncated || Object.values(state.cursors).some(Boolean)):null;
  return {runs,attention,chats,local,count,pending,unread};
}
