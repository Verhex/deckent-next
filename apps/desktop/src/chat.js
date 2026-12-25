export const escapeAction = (drawer,busy,page,repeat) => repeat?null:drawer?'close':page?'back':busy?'cancel':null;
export function modelBand(rows,missing){
  const last=rows.findLast(r=>r.kind==='done'||r.kind==='user');
  return last?.kind==='done' && missing(last.failure)?last:null;
}

// A fresh plan supersedes only the refusal it checked. Keep the transcript and any later refusal.
export function modelRetryProblem(turn,{checkedTurn,modelReady}){
  if(turn==null || checkedTurn!==turn || modelReady===false) return 'model.notConnected';
  return modelReady===true?null:'model.checkFailed';
}

export const sameModel=(a,b)=>!!a && !!b && ['providerId','providerVersion','modelId','modelVersion'].every(key=>a[key]===b[key]);

// The service's own limits for one message (`mentions.ts`). A file is offered as attached only within them.
const ATTACH={files:8,bytes:131072};
const refusals={'path-denied':'denied','path-invalid':'denied','path-outside-workspace':'denied','hardlink-refused':'denied',
  'not-found':'missing','path-changed':'missing',binary:'binary'};
export function attachProblem(files,file){
  if(file.refused) return refusals[file.refused]??'failed';
  return files.length>=ATTACH.files || files.reduce((sum,row)=>sum+row.bytes,file.bytes)>ATTACH.bytes?'limit':null;
}

// The composer as one state: a message and its own files always move together. `held` keeps messages that were not sent while a newer
// draft is open; `pending` names the file checks this draft still waits for, so an older check can never add to it.
// `refusals` are chosen files that could not be attached; each stays until the person closes it.
export const emptyBox={draft:'',files:[],held:[],pending:{},problem:null,refusals:[]};
// Why this draft may not leave now: Enter, the buttons and the composer's own line all read this. An open turn takes text only.
export const blocked=(box,busy)=>Object.keys(box.pending).length?'checking':box.refusals.length?'refusal':busy && box.files.length?'nextTurn':null;
export function compose(box,action){
  switch(action.type){
    case 'draft': return {...box,draft:action.draft};
    case 'pick': return box.pending[action.path] || box.files.some(file=>file.path===action.path)?box
      :{...box,refusals:box.refusals.filter(row=>row.path!==action.path),pending:{...box.pending,[action.path]:action.id}};
    case 'file': {
      if(box.pending[action.path]!==action.id) return box;
      const pending={...box.pending};
      delete pending[action.path];
      const why=attachProblem(box.files,action.file);
      return why?{...box,pending,refusals:[...box.refusals,{path:action.path,why}]}:{...box,pending,files:[...box.files,action.file]};
    }
    case 'unfile': return {...box,problem:null,files:box.files.filter(file=>file.path!==action.path)};
    case 'sent': return blocked(box,false)?box:{...emptyBox,held:box.held};
    // A line that did not join the turn goes before a plain draft; a draft with files keeps them for its own text only.
    case 'returned': return box.files.length || blocked(box,false)?{...box,held:[...box.held,action.message]}
      :{...box,draft:[action.message.text,box.draft].filter(Boolean).join('\n\n')};
    case 'refused': {
      const {message}=action;
      return box.draft || box.files.length || blocked(box,false)?{...box,held:[...box.held,message]}
        :{...box,draft:message.text,files:message.files,problem:message.problem};
    }
    // The current draft takes the restored message's place, so neither text is lost. A file check or a refusal belongs to that draft and is settled first.
    case 'restore': {
      const message=box.held.find(row=>row.id===action.id);
      if(!message || blocked(box,false)) return box;
      const held=box.held.flatMap(row=>row!==message?[row]
        :box.draft.trim() || box.files.length?[{id:action.as,text:box.draft,files:box.files,problem:box.problem}]:[]);
      return {...emptyBox,held,draft:message.text,files:message.files,problem:message.problem};
    }
    case 'steered': return blocked(box,true)?box:{...box,draft:''};
    case 'dismiss': return {...box,refusals:box.refusals.filter(row=>row.path!==action.path)};
    default: return box;
  }
}

// A person's choice is always sent by its full name; without one the project's model answers.
export const chosenModel=picked=>picked?.reference??null;

// A message sent into the open turn. The turn alone says that it joined; an unconfirmed one is never shown as sent or as lost.
export function settleSteers(steers,done){
  const {joined=[],returned=[]}=done.steer??{};
  return steers.flatMap(row=>joined.includes(row.id)?[]
    :row.state!=='queued'?[row]:[{...row,state:returned.includes(row.id)?'returned':'unknown'}]);
}

// A line that joined an open turn does not end it.
const begins=row=>row.kind==='user' && !row.joined;
// Only an open slot in this turn can receive a delta. A reused call id cannot reopen history.
export function append(rows,event){
  const {kind}=event;
  const last=rows.at(-1);
  const open=match=>{
    for(let i=rows.length-1;i>=0;i--){
      if(begins(rows[i]) || rows[i].kind==='done') break;
      if(match(rows[i])) return i;
    }
    return -1;
  };
  if(['text','reasoning'].includes(kind) && last?.kind===kind)
    return rows.with(-1,{...last,text:last.text+event.text});
  if(kind==='approval.settled' || kind==='tool.output' || kind==='tool.finished'){
    const at=open(row=>kind==='approval.settled'
      ? row.kind==='approval.requested' && !row.outcome && row.approvalId===event.approvalId && row.callId===event.callId
      : row.kind==='tool.started' && !row.status && row.callId===event.callId);
    if(at<0) return rows;
    const row=rows[at];
    const next=rows.with(at,kind==='tool.output'?{...row,output:(row.output??'')+event.text}
      :{...row,...event,kind:row.kind,id:row.id});
    // D8 F1: a plan call that failed is no longer preparing; its error and the service's refusal text stand instead.
    return kind==='tool.finished' && event.status!=='ok'
      ? next.filter(r=>!(r.kind==='work' && r.phase!=='admitted' && !r.closed && r.callId===event.callId)) : next;
  }
  if(kind==='work' && event.phase!=='admitted'){
    const at=open(row=>row.kind==='work' && row.phase!=='admitted' && row.callId===event.callId && !row.closed);
    if(at>=0) return rows.with(at,{...event,id:rows[at].id});
  }
  const planned=kind==='approval.requested' && open(row=>row.kind==='work' && row.callId===event.callId)>=0;
  if(kind==='approval.requested' || kind==='done' || (kind==='work' && event.phase==='admitted')){
    for(let i=rows.length-1;i>=0;i--){
      const row=rows[i];
      if(row.kind==='done' || begins(row)) break;
      // D8-R2 1.3/1.4: the plan's own card or admitted Run supersedes its preparing line (no "last known" line beside a current card);
      // a turn that ends while still preparing keeps the line as last known.
      if(row.kind==='work' && !row.closed && row.phase!=='admitted' && kind!=='done' && row.callId===event.callId){rows=rows.toSpliced(i,1);continue;}
      if(row.kind==='work' && !row.closed && row.phase!=='admitted' && kind==='done')
        rows=rows.with(i,{...row,closed:true});
      if(kind!=='done') continue;
      if(row.kind==='tool.started' && !row.status) rows=rows.with(i,{...row,status:'toolUnknown'});
      if(row.kind==='approval.requested' && !row.outcome) rows=rows.with(i,{...row,outcome:'unsettled'});
    }
  }
  // Native continuations, tool arguments and compacted message bodies are never a detail view.
  if(kind==='message') return event.steerId && event.message?.role==='user'
    ?[...rows,{id:event.id,kind:'user',text:event.message.content,joined:true}]:rows;
  if(kind==='approval.requested') return [...rows,{...event,plan:planned}];
  const data=kind==='compacted'?{kind,replacedMessages:event.replacedMessages}:event;
  return [...rows,{...data,detail:['usage','context','compacted','done'].includes(kind)}];
}

// A small block grammar. Text is always a React text child, including HTML and link targets.
export function blocks(text) {
  const output = [];
  let code;
  for (const line of text.split(/\r?\n/u)) {
    if (line.startsWith('```')) {
      if (code) { output.push({ type:'code', text:code.join('\n') }); code = undefined; }
      else code = [];
    } else if (code) code.push(line);
    else if (/^#{1,6} /u.test(line)) output.push({ type:'heading', text:line.replace(/^#+ /u,'') });
    else if (/^[-*] /u.test(line)) {
      if (output.at(-1)?.type !== 'list') output.push({ type:'list', items:[] });
      output.at(-1).items.push(line.slice(2));
    } else if (line.trim()) output.push({ type:'paragraph', text:line });
  }
  if (code) output.push({ type:'code', text:code.join('\n') });
  return output;
}

export function guidance(assurance,t){
  if(!assurance) return t('desktop.chat.inspect');
  if(assurance==='turn-bound') return t('desktop.chat.turnBound');
  if(assurance==='peer-session') return t('desktop.chat.waiting');
  return t('desktop.chat.assuranceOther',{level:assurance});
}

// A typed diagnosis stands on its own. Free text can add context but never supplies a classification.
export function turnError({reason,note},t){
  const text=note?.trim();
  if(!reason || reason==='unknown') return text || t('desktop.turn.unknown');
  return [t('desktop.turn.'+reason),text].filter(Boolean).join(' ');
}
