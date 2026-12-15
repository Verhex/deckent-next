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

export function workerCount(count,t){
  return count===0?null:t('desktop.run.count',{count:count??t('desktop.run.unknown')});
}

export function change(previous,run) {
  if(!previous) return null;
  if(phase(previous)!==phase(run)) return phase(run);
  const before=new Map(previous.tasks?.map(task=>[task.id,task.phase]));
  return run.tasks?.find(task=>before.get(task.id)!==task.phase)?.phase ?? previous.change;
}

function runLabel(run,t){
  const extra=(run.tasks?.length??0)-1;
  const title=run.tasks?.[0]?.title?.trim() || t('desktop.list.run');
  const shortId=[...run.id].slice(0,8).join('');
  const more=extra>0?t(extra===1?'desktop.list.oneMoreTask':'desktop.list.moreTasks',{count:extra}):'';
  const suffix=more?more+' ·\u00a0'+shortId:shortId;
  return {title,suffix,name:title+(more?' ':' ·\u00a0')+suffix};
}

export function runName(run,t){
  return runLabel(run,t).name;
}

const reasons=new Map(Object.entries({
  POLICY_DENIED:'policy',POLICY_APPROVAL_UNSUPPORTED:'approval',
  WORKER_MODEL_NOT_ACTIVE:'workerInactive',WORKER_MODEL_UNPINNED:'workerUnpinned',WORKER_MODEL_UNASSIGNED:'workerUnassigned',
  WORKER_MODEL_ALIAS_REFUSED:'workerAlias',WORKER_MODEL_BINDING_MISMATCH:'workerMismatch',WORKER_MODEL_UNKNOWN:'workerUnknown',
  WORKER_MODEL_RETIRED:'workerRetired',WORKER_MODEL_NOT_CURRENT:'workerNotCurrent',WORKER_MODEL_ROLE_REFUSED:'workerRole',
  WORKER_MODEL_CLI_TOO_OLD:'workerCli',RUN_PROGRESSION_AUTHORITY_REQUIRED:'authority',
  RUN_PROGRESSION_MAINTENANCE_ONLY:'maintenance',RUN_PROGRESSION_SESSION_UNVERIFIED:'session',
  RUN_PROGRESSION_COVERAGE_UNVERIFIED:'coverage',RUN_PROGRESSION_EVALUATION_UNVERIFIED:'evaluation',
  RUN_PROGRESSION_REPROPOSE_REQUIRED:'repropose',RUN_PROGRESSION_PARKED:'parked',
  RUN_PROGRESSION_PARK_UNAVAILABLE:'parkUnavailable',RUN_STORE_CONFLICT:'conflict',
}));
for(const key of ['dependency-failed','dependency-cancelled','awaiting-decision','evaluation-not-ready','needs-input','operator-hold',
  'progression-failed','quota-exhausted','quota-ask','environment-not-ready','worker-approval-expired','operator-close','park-timeout'])
  reasons.set(key,key);
export const reasonKey=code=>reasons.has(code)?'desktop.reason.'+reasons.get(code):null;
const commands=new Map([
  ['POLICY_DENIED','deckent policy status'],
  ['WORKER_MODEL_NOT_ACTIVE','/provider'],
  ['WORKER_MODEL_UNPINNED','deckent coding prepare'],
  ['WORKER_MODEL_BINDING_MISMATCH','deckent coding prepare'],
]);
export const reasonCommand=code=>commands.get(code);

export function reasonText(code,run,t){
  const key=reasonKey(code);
  if(!key) return t(run.phase==='running' && run.progression?.state==='blocked'?'desktop.run.blockCode':'desktop.run.otherCode',{code});
  if(code!=='dependency-failed') return t(key);
  const tasks=run.tasks.filter(task=>task.phase==='failed').map(task=>task.title?.trim()||task.id);
  return tasks.length?t(key,{tasks:tasks.join(', ')}):t('desktop.reason.failedTaskUnknown');
}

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

const urgentParks=new Set(['needs-input','awaiting-decision','evaluation-not-ready','quota-ask','quota-exhausted',
  'worker-approval-expired','dependency-failed','dependency-cancelled','progression-failed','environment-not-ready']);

// A first observation is news only for an urgent run named by a change event.
export function runAnnouncement(previous,runs,changed,t){
  const old=new Map(previous.map(run=>[run.id,phase(run)]));
  const urgent=[],updates=[];
  for(const run of runs){
    const status=phase(run);
    if(old.get(run.id)===status) continue;
    if(!old.has(run.id) && !changed?.has(run.id)) continue;
    if(['effect','awaiting-decision','blocked'].includes(status) || (status==='parked' && urgentParks.has(run.reason))) urgent.push(run);
    else if(old.has(run.id)) updates.push(run);
  }
  const describe=run=>runName(run,t)+' · '+t(statusKey(phase(run)));
  if(urgent.length) return {alert:urgent.map(describe).join(', ')};
  return updates.length?{status:updates.map(describe).join(', ')}:null;
}

export function listCount(matches,count,unchecked,t){
  if(!unchecked) return t('desktop.list.loaded',{matches,count});
  if(!count) return t('desktop.list.uncheckedRuns',{count:unchecked});
  return t('desktop.list.loadedWithUnchecked',{matches,count,unchecked});
}

// Only a positive, evidenced lower bound may be marked with a plus.
function tally(size,partial){
  return partial?(size?size+'+':null):size;
}

// Replace the snapshot-based list source here when the scoped, paged attention read lands.
export function records(state,rows,t=key=>key){
  const known=new Map(state.runs.map(run=>[run.id,run]));
  const ids=new Set([...state.ids,...known.keys()]);
  const cards=new Map(),approved=[];
  for(const card of state.cards??[]){
    if(card.pending!==false) cards.set(card.id,card);
    else if(card.command) approved.push({id:card.id,kind:'card',name:card.summary,status:'approved'});
  }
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
      if(!cards.has(row.approvalId)) cards.set(row.approvalId,{id:row.approvalId,
        summary:row.summary??t('desktop.chat.approval-required'),assurance:row.requiredAssurance});
    } else if(row.outcome!=='unsettled') cards.delete(row.approvalId);
  }
  const unread=[];
  const runs=Array.from(ids,id=>{
    const run=known.get(id);
    if(!run) unread.push(id);
    return {id,kind:'run',...runLabel(run??{id},t),status:run?phase(run):null};
  });
  const attention=[...cards.values()].map(card=>({id:card.id,kind:'card',name:card.summary,status:'awaiting-decision'}));
  attention.push(...runs.filter(r=>attentionStates.includes(r.status)));
  const chats=rows.length?[{id:'chat',kind:'chat',name:rows[0].text,status:null}]:[];
  const readable=state.live && state.cards && !state.refused;
  const partial=!!(state.cursors.cards || joining || state.loading);
  const pending=readable?tally(cards.size,partial):null;
  const count=readable && !state.readError?tally(attention.length,partial || unread.length || state.truncated || Object.values(state.cursors).some(Boolean)):null;
  return {runs,attention,approved,chats,local,count,pending,unread};
}

// The subscription already binds the scope. Match every remaining identity field before joining the two reads.
export const attemptKey=row=>JSON.stringify([row.run,row.task,row.id,row.layout,row.generation]);
export function attemptsFor(run,inventory){
  const rows=new Map();
  for(const row of inventory??[]) if(row.run===run.id) rows.set(attemptKey(row),row);
  const observed=run.observation?.rows??[];
  const attempts=observed.map(row=>{
    const key=attemptKey(row),entry=rows.get(key);
    rows.delete(key);
    return {...row,launch:entry?.launch};
  });
  return [...attempts,...rows.values()];
}

export function deliveryApplies(run,row){
  return run.cancelling && row.current && !row.ended && !row.prevented && row.launch!=='prevented-before-launch';
}

export function awaitingDelivery(run){
  return run?.observation?.rows.some(row=>deliveryApplies(run,row) && ['queued','claimed'].includes(row.delivery?.state))??false;
}
