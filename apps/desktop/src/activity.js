export const initial={ids:[],runs:[],workers:null,cards:null,inventory:null,live:false,position:null,generation:0,pageEpoch:0,cursors:{}};

// Rust verifies the selected project before rotating the request handle on
// reconnect. Only that same project and scope may resume the previous stream.
export function activityBinding({current,binding}) {
  return current?.root?JSON.stringify([current.root,current.projectId,current.scopeId]):binding;
}

// Ordinary updates belong to one subscription. A pending inspection can
// revoke access on any later subscription to the same project and scope.
export function activitySource(publish){
  let active;
  return (scopeId,binding)=>{
    const matches=()=>active?.scopeId===scopeId && active.binding===binding;
    const stream={
      scopeId,binding,current:matches()?active.current:initial,
      emit(value){
        if(active!==stream) return;
        stream.current={...value,scopeId,binding};
        publish(stream.current);
      },
      refuse(id,denialKey){
        if(!matches()) return;
        active.emit(advance(active.current,{type:'runDenied',id,denialKey}));
        const marker=active.current.runs.find(run=>run.id===id);
        active.loaded.set(id,marker);
        return marker;
      },
    };
    stream.loaded=new Map(stream.current.runs.map(run=>[run.id,run]));
    active=stream;
    return stream;
  };
}

export function advance(state,event) {
  if(event.type==='runDenied'){
    // Both lists can count a Run even when it isn't on the visible page.
    const runs=state.runs.filter(run=>run.id!==event.id);
    const pageEpoch=state.pageEpoch+1;
    runs.push({id:event.id,denied:true,deniedAt:pageEpoch,denialKey:event.denialKey??'desktop.list.denied',phase:'unknown',tasks:[]});
    return {...state,runs,pageEpoch};
  }
  if(event.type==='read'){
    if(!state.live || event.generation!==state.generation) return state;
    const previous=new Map(state.runs.map(run=>[run.id,run]));
    const runs=event.runs.map(run=>{
      const prior=previous.get(run.id);
      previous.delete(run.id);
      // Only an inspection started after this Run's refusal can restore it.
      if(prior?.denied && (run.phase==='unknown' || !(run.inspectionEpoch>=prior.deniedAt))) return prior;
      // Keep the original inspection epoch. A capacity refusal is never a successful reread.
      if(run.busy && prior && prior.phase!=='unknown') return {...prior,stale:true};
      return run.denied?run:{...run,change:change(prior,run)};
    });
    // Partial batches and scope summaries cannot grant per-Run access.
    for(const prior of previous.values()) if(prior.denied) runs.push(prior);
    return {...state,...event,runs,pageEpoch:state.pageEpoch,readAt:event.at};
  }
  if(event.type==='disconnected'){
    const base=event.error==='denied'?{...initial,runs:state.runs.filter(run=>run.denied)}:state;
    return {...base,live:false,error:event.error,pageEpoch:state.pageEpoch+1,generation:state.generation+1};
  }
  const next={...state,position:event.position,last:event.at};
  // L16 (owner 2026-12-19): a heartbeat is the service's quiet interval (inspection.workers.heartbeatMs); it counts as a beat, so an
  // open page can read again (worker silence is a matter of time, not of a ledger change). It does not advance the generation.
  if(event.type==='heartbeat') return {...next,beat:(state.beat??0)+1};
  const snapshot=event.type==='snapshot';
  const reset=snapshot || event.type==='resumed';
  const ids=snapshot?[...new Set(event.items.run)]:event.kind==='run'&&!state.ids.includes(event.id)?[event.id,...state.ids]:state.ids;
  return {...(snapshot?initial:next),ids,live:true,error:null,generation:state.generation+1,at:event.at,
    ...(reset && {runs:state.runs.filter(run=>run.denied),cards:null,workers:null,workersStale:false,inventory:null}),
    pageEpoch:reset?state.pageEpoch+1:state.pageEpoch,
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

export function workerCount(count,t,stale=false){
  if(count===0) return null;
  const label=t('desktop.run.count',{count:count??t('desktop.run.unknown')});
  return stale && count!=null?t('desktop.run.last')+' · '+label:label;
}

export function change(previous,run) {
  if(!previous) return null;
  if(headline(previous)!==headline(run)) return headline(run);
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
  ['TERMINAL_CHAT_NOT_CONFIGURED','/model'],
  ['TERMINAL_CHAT_MODEL_NOT_DECLARED','/model'],
]);
export const reasonCommand=code=>commands.get(code);
// S12 (D8 F2): no chat model is a system state; the terminal's own way out is /model, else /provider.
export const modelMissing=code=>code==='TERMINAL_CHAT_NOT_CONFIGURED'||code==='TERMINAL_CHAT_MODEL_NOT_DECLARED';

export function reasonText(code,run,t){
  const key=reasonKey(code);
  if(!key) return t(run.phase==='running' && run.progression?.state==='blocked'?'desktop.run.blockCode':'desktop.run.otherCode',{code});
  if(code!=='dependency-failed') return t(key);
  const tasks=run.tasks.filter(task=>task.phase==='failed').map(task=>task.title?.trim()||task.id);
  return tasks.length?t(key,{tasks:tasks.join(', ')}):t('desktop.reason.failedTaskUnknown');
}

export const statusKey=status=>status==='effect'?'desktop.list.effectState':'desktop.run.'+status;
export const runStates=['progressing','waiting','blocked','accepted','failed','cancelled','parked','incomplete','unknown','effect'];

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
  const old=new Map(previous.map(run=>[run.id,run]));
  const urgent=[],updates=[];
  let accessLost;
  for(const run of runs){
    const prior=old.get(run.id);
    if(run.denied){
      if(!prior?.denied) accessLost=run.denialKey;
      continue;
    }
    // REVIEW-12 #2: announced from the same evidence as the heading (a pending delivery is not "completed"; its arrival is news).
    const status=headline(run);
    if(prior && headline(prior)===status) continue;
    if(!prior && !changed?.has(run.id)) continue;
    if(['effect','awaiting-decision','blocked'].includes(status) || (status==='parked' && urgentParks.has(run.reason))) urgent.push(run);
    else if(prior) updates.push(run);
  }
  const describe=run=>runName(run,t)+' · '+t(shownStatus(run));
  if(urgent.length) return {alert:urgent.map(describe).join(', ')};
  if(accessLost) return {alert:t(accessLost)};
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

// Snapshot ids remain search candidates only. Neither chat proposals nor
// inspected runs can create a pending card or a scoped run total.
export function records(state,rows,t=key=>key){
  const known=new Map(state.runs.map(run=>[run.id,run]));
  const ids=new Set([...state.ids,...known.keys()]);
  const local=new Set();
  for(const row of rows){
    if(row.kind==='work' && row.phase==='admitted'){
      local.add('run:'+row.runId);
      ids.add(row.runId);
    }
    if(row.kind==='approval.requested') local.add('card:'+row.approvalId);
  }
  for(const run of known.values()) if(run.denied) ids.delete(run.id);
  const runs=Array.from(ids,id=>{
    const run=known.get(id);
    return {id,kind:'run',...runLabel(run??{id},t),status:run?headline(run):null};
  });
  const cards=[],approved=[];
  for(const card of state.cards??[]){
    const item={id:card.id,kind:'card',name:card.summary};
    if(card.pending!==false) cards.push({...item,status:'awaiting-decision'});
    else if(card.command) approved.push({...item,status:'approved'});
  }
  const chats=rows.length?[{id:'chat',kind:'chat',name:rows[0].text,status:null}]:[];
  const readable=state.live && state.cards && !state.cardError;
  const pending=readable?tally(cards.length,state.cursors.cards || state.loading):null;
  return {runs,cards,approved,chats,local,pending};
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

// D8 F7 (A2 D1-D6, D12): a task's delivery. The task's own waiting or set-aside outlook comes first (the Run's receipt may be another
// task's), then the Run's receipt (receipt wording: it does not prove this patch landed), then the other outlooks; "not known yet" only
// when an accepted task has none. Delivery is decided in the terminal.
const DELIVERY={none:'none','patch-not-prepared':'patchMissing','awaiting-delivery':'decideInTerminal','set-aside':'setAside'};
const RECEIPT_DONE=new Set(['delivered','adopted']);
const receiptKey=receipt=>RECEIPT_DONE.has(receipt)?'receiptDone':receipt==='rolled-back'?'receiptRolledBack':'receiptActive';
const waiting=task=>task.receipt!=='delivering' && (task.delivery==='awaiting-delivery' || task.delivery==='set-aside');
export const deliveryKey=task=>task.receipt && !waiting(task)?'desktop.delivery.'+receiptKey(task.receipt)
  :DELIVERY[task.delivery]?'desktop.delivery.'+DELIVERY[task.delivery]:task.phase==='accepted'?'desktop.delivery.patchUnknown':null;
export const headline=run=>{const shown=phase(run);return shown==='completed'?finished(run):shown;};
// REVIEW-11 #2: a completed Run reads "completed" only when every accepted task needs no delivery or has a done receipt; a waiting
// delivery reads as pending, and missing evidence says only that the execution finished.
const RESULT={none:'completed','awaiting-delivery':'deliveryPending','patch-not-prepared':'patchMissing',delivered:'delivered',
  partial:'deliveryPartial',unknown:'deliveryUnknown','set-aside':'setAside','rolled-back':'rolledBack','not-visible':'notVisible','reference-only':'referenceOnly'};
export const deliveryPending=run=>run.deliveryStatus==='awaiting-delivery' || (run.deliveryStatus!=='not-visible'
  && (run.tasks??[]).some(task=>task.phase==='accepted' && task.delivery==='awaiting-delivery' && waiting(task)));
export function finished(run){
  if(run.deliveryStatus) return Object.hasOwn(RESULT,run.deliveryStatus)?RESULT[run.deliveryStatus]:'executed';
  // Older services have no summary. Preserve their waiting indication and require evidence before claiming success.
  const accepted=(run.tasks??[]).filter(task=>task.phase==='accepted');
  if(deliveryPending(run)) return 'deliveryPending';
  return accepted.length>0 && accepted.every(task=>RECEIPT_DONE.has(task.receipt) || (!task.receipt && task.delivery==='none'))?'completed':'executed';
}

// D8 F6 (C7): what ran and what did not after a cancel, from the Run's own task phases.
// Shown once no task is still pending, active, evaluating or awaiting a decision: before that the counts are not the result.
// REVIEW-11 #1 (C7): every task falls in exactly one bucket, so the buckets add up to the Run's tasks.
const TASK_OPEN=new Set(['pending','active','evaluating','awaiting-decision']);
const bucket=task=>task.unknown||task.phase==='reconciling'||(task.phase==='cancelled'&&!task.cancelled)?'unknown'
  :task.phase==='accepted'?'done':task.phase==='failed'?'failed':task.phase==='skipped'?'skipped'
  :task.cancelled==='prevented-before-launch'?'prevented':'exited';
export function cancelCounts(run){
  if(run.tasks.some(task=>TASK_OPEN.has(task.phase))) return null;
  const counts={done:0,prevented:0,exited:0,failed:0,skipped:0,unknown:0};
  for(const task of run.tasks) counts[bucket(task)]++;
  return counts;
}
// C6 reads again; a policy refusal shows the person's own permissions; any other refusal points to the terminal's confirmed cancel.
export const cancelRefusal=code=>code==='RUN_STORE_CONFLICT'?'conflict':code==='RUNTIME_SERVICE_BUSY'?'busy':/DENIED|FORBIDDEN|UNAUTHORIZED|POLICY/u.test(code)?'policy':'terminal';
// REVIEW-12 #1, D8-R2 1.8: the step after a cancel answer. An unknown outcome or a conflict reads the Run again (`reading`) before
// anything is offered again; a busy service refused before recording anything, so the same command id is kept for the same request.
// REVIEW-13 P1: each answer that needs a read carries its own wait token (`wait`); the command id is reused by a retry, so it cannot tell
// two submissions apart.
export function cancelAnswer(sent,{answer,error},wait){
  if(answer) return answer.unknown?{...sent,unknown:answer.unknown,reading:true,wait}:{view:answer};
  const code=String(error);
  const refusal=cancelRefusal(code);
  return refusal==='busy'?{...sent,busy:code}:{error:code,revision:sent.revision,...refusal==='conflict'?{reading:true,wait}:{}};
}
// REVIEW-13 P1: only a successful read of the Run, asked for by this step's own submission, lifts its lock. A read for an earlier
// submission changes nothing; a failed read keeps the lock and says so (`readFailed`), offering the read again, never the cancel.
export function readSettled(step,wait,ok){
  if(!step?.reading || step.wait!==wait) return step;
  return ok?{...step,reading:false,readFailed:false}:{...step,readFailed:true};
}
// REVIEW-14 P1: reading again keeps the same wait token; an answer to a cancel applies only to the submission still pending under its
// token, so a late answer to an earlier submission is dropped.
export const readStarted=(step,wait)=>step?.reading && step.wait===wait && step.readFailed?{...step,readFailed:false}:step;
export const answerSettled=(step,wait,next)=>step?.pending && step.wait===wait?next:step;
// What the step offers: nothing while a request is out, only a read of the Run while it is locked ('reading' or, after a failed read,
// 'read'), else the cancel itself ('send').
export const cancelOffer=step=>!step?'open':step.pending?null:step.reading?(step.readFailed?'read':'reading'):'send';
// REVIEW-14: a running Run reads "in progress" in the list and in its heading alike; the worker's evidence is shown on its own.
export const phaseLabel=key=>key==='running'?'progressing':key;
// REVIEW-15: the one status key every Run presentation shows (heading evidence, then the list's phase wording): the live region's
// announcement and the chat's Run line say "in progress" for a running Run, like the list and the heading.
export const shownStatus=run=>statusKey(phaseLabel(run?headline(run):'unknown'));
// One subscribed store per window, so a step and its command id outlive the view that shows them (a closed drawer, a lost connection)
// and a remounted view sees the answer of a request its predecessor sent.
export function stepStore(){
  const steps=new Map(),listeners=new Set();
  return {get:key=>steps.get(key)??null,
    set(key,next){const value=typeof next==='function'?next(steps.get(key)??null):next;
      if(value) steps.set(key,value); else steps.delete(key); for(const listen of listeners) listen();},
    subscribe(listen){listeners.add(listen);return ()=>listeners.delete(listen);}};
}
const RUN_OPEN=new Set(['running','parked']);
// "No worker is running" is said only of a complete, current page.
export const noWorker=state=>!!state.workers && !state.partial && !state.workersStale && !!state.live;
// The Runs the live panel shows: those with a worker that has not finished, then this chat's own open ones.
export function liveRuns(state,rows){
  const open=id=>!['completed','incomplete','failed','cancelled'].includes(state.runs.find(run=>run.id===id)?.phase);
  return [...new Set([...(state.workers??[]).filter(row=>!['finished','lost'].includes(row.process)).map(row=>row.run),
    ...rows.filter(row=>row.kind==='work' && row.phase==='admitted').map(row=>row.runId).filter(open)])];
}

export const cancellable=run=>RUN_OPEN.has(run.phase);

// D8 F10: a detail opened at a list row's revision waits for an older read to refresh, and shows a newer one with one note.
export const revisionMove=(run,revision)=>revision==null||run.revision===revision?null:run.revision<revision?'older':'newer';

export function awaitingDelivery(run){
  return run?.observation?.rows.some(row=>deliveryApplies(run,row) && ['queued','claimed'].includes(row.delivery?.state))??false;
}

// inspectRun carries silence evidence. Only inspectWorkers measures heartbeat age.
export function queueDetailBeat(run,runIds,dirty,workersStale){
  if(!run || run.denied || run.limited) return;
  if(workersStale) dirty.add('workers');
  if(run.stale || run.phase==='running' || run.phase==='unknown' || awaitingDelivery(run)){
    runIds.add(run.id);
    dirty.add('workers');
  }
}
