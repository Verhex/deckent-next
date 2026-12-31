import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { liveRuns, noWorker } from '../src/activity.js';
import { blocked, chosenModel, compose, emptyBox, attachProblem, settleSteers, turnError, append, escapeAction, blocks, guidance, modelBand, modelRetryProblem } from '../src/chat.js';

test('deltas join, tools follow their call, decisions replace a single waiting row and details stay separate', () => {
  const t=key=>key;
  for(const reason of ['offline','provider-error','provider-quota','login-required']){
    assert.equal(turnError({reason,note:'401'},t),'desktop.turn.'+reason+' 401');
    assert.equal(turnError({reason,note:null},t),'desktop.turn.'+reason);
  }
  for(const reason of [undefined,'unknown']){
    assert.equal(turnError({reason,note:'401'},t),'401');
    for(const note of ['  ',null]) assert.equal(turnError({reason,note},t),'desktop.turn.unknown');
  }
  const chat = [{kind:'text', text:'a'}, {kind:'text',text:'b'}, {kind:'tool.started',callId:'c',name:'read'},
    {kind:'approval.requested',approvalId:'a'}, {kind:'tool.output',callId:'c',text:'output'}, {kind:'approval.settled',approvalId:'a',outcome:'deny'},
    {kind:'tool.finished',callId:'c',status:'denied'}, {kind:'usage',promptTokens:0}].reduce(append, []);
  assert.equal(chat[0].text,'ab');
  assert.equal(chat[1].output,'output');
  assert.equal(chat[1].status,'denied');
  assert.equal(chat[2].plan,false);
  assert.equal(chat[2].outcome,'deny');
  assert.equal(chat[3].detail,true);
  assert.equal(chat.length,4);
  const finished = append(chat,{kind:'done',finish:'stop'});
  const next = [{kind:'user',text:'again'}, {kind:'tool.output',callId:'c',text:'late'},
    {kind:'approval.settled',approvalId:'a',outcome:'allow'}].reduce(append,finished);
  assert.equal(next[1],chat[1]);
  assert.equal(next[2],chat[2]);
  assert.equal(append([{kind:'tool.started',callId:'x'}],{kind:'done',finish:'error'})[0].status,'toolUnknown');
  assert.equal(escapeAction(true,true),'close');
  assert.equal(escapeAction(false,true),'cancel');
  assert.equal(escapeAction(false,false),null);
  assert.equal(escapeAction(false,true,true),'back');
  assert.equal(escapeAction(true,true,true,true),null);
});
test('a message joined to an open turn keeps the turn open, and an unconfirmed one is neither sent nor lost', () => {
  const rows=[{kind:'user',text:'q'},{kind:'tool.started',callId:'c'},{kind:'message',steerId:'s',id:9,message:{role:'user',content:'also'}},
    {kind:'message',id:10,message:{role:'assistant',content:'hidden'}},{kind:'tool.finished',callId:'c',status:'ok'}].reduce(append,[]);
  assert.deepEqual(rows.map(row=>row.kind+':'+(row.status??row.text)),['user:q','tool.started:ok','user:also']);
  assert.equal([{kind:'user'},{kind:'tool.started',callId:'c'},{kind:'user',joined:true},{kind:'done',finish:'error'}].reduce(append,[])[1].status,'toolUnknown');
  const queued=['a','b','c'].map(id=>({id,text:id,state:'queued'}));
  assert.deepEqual(settleSteers(queued,{steer:{joined:['a'],returned:['b']}}).map(row=>row.id+row.state),['breturned','cunknown']);
  assert.deepEqual(settleSteers(queued,{}).map(row=>row.state),['unknown','unknown','unknown']);
});
test('a file is attached only within the service limits, with the reason otherwise', () => {
  const file=(bytes,path='x')=>({path,bytes,total:bytes});
  assert.equal(attachProblem([],file(5)),null);
  assert.equal(attachProblem(Array(8).fill(file(1)),file(1)),'limit');
  assert.equal(attachProblem(Array(4).fill(file(32768)),file(1)),'limit');
  assert.equal(attachProblem([],{refused:'path-denied'}),'denied');
  assert.equal(attachProblem([],{refused:'something-new'}),'failed');
});
const play=(...actions)=>actions.reduce(compose,emptyBox);
const file=(path,bytes=1)=>({path,bytes,total:bytes});
test('a refused message and a newer draft both survive, each with its own files', () => {
  const refused={type:'refused',message:{id:'a',text:'A',files:[file('a.txt')],problem:'p'}};
  const both=play({type:'draft',draft:'A'},{type:'sent'},{type:'draft',draft:'B'},refused);
  assert.deepEqual([both.draft,both.files,both.held.map(row=>row.text+row.files[0].path)],['B',[],['Aa.txt']]);
  const swapped=compose(both,{type:'restore',id:'a',as:'b'});
  assert.deepEqual([swapped.draft,swapped.files[0].path,swapped.problem,swapped.held.map(row=>row.text+row.files.length)],['A','a.txt','p',['B0']]);
  const alone=play({type:'sent'},refused);
  assert.deepEqual([alone.draft,alone.files.length,alone.held],['A',1,[]]);
});
test('files checked at the same time are all kept, and a late check never reaches another draft', () => {
  const pick=(path,id=path)=>({type:'pick',path,id}),checked=(path,id=path)=>({type:'file',path,id,file:file(path)});
  const paths=box=>box.files.map(row=>row.path);
  assert.deepEqual(paths(play(pick('a'),pick('b'),checked('b'),checked('a'))),['b','a']);
  // Nothing leaves while a check runs, so its answer still belongs to this draft.
  assert.deepEqual(paths(play(pick('a'),{type:'sent'},checked('a'))),['a']);
  assert.deepEqual(paths(play(checked('a'))),[]);
  assert.deepEqual(paths(play(pick('a'),pick('a','again'),checked('a'),{type:'unfile',path:'a'},checked('a','again'))),[]);
  const large=path=>({type:'file',path,id:path,file:file(path,70000)});
  const limited=play(pick('a'),pick('b'),large('a'),large('b'));
  assert.deepEqual([paths(limited),limited.refusals],[['a'],[{path:'b',why:'limit'}]]);
});
const pick=path=>({type:'pick',path,id:path}),checked=path=>({type:'file',path,id:path,file:file(path)});
const denied=path=>({type:'file',path,id:path,file:{refused:'binary'}});
test('a draft with files, or files still being checked, never joins the open turn', () => {
  for(const box of [play({type:'draft',draft:'A'},pick('a')),play({type:'draft',draft:'A'},pick('a'),checked('a'))]){
    assert.ok(blocked(box,true));
    assert.equal(compose(box,{type:'steered'}),box);
  }
  const plain=play({type:'draft',draft:'A'});
  assert.equal(blocked(plain,true),null);
  assert.equal(compose(plain,{type:'steered'}).draft,'');
});
test('a refused file stops sending until the person closes its notice, whatever happens in between', () => {
  const box=play({type:'draft',draft:'A'},pick('a'),denied('a'));
  for(const busy of [false,true]) assert.equal(blocked(box,busy),'refusal');
  const later=[pick('b'),checked('b'),{type:'draft',draft:'A2'},{type:'unfile',path:'b'}].reduce(compose,box);
  assert.deepEqual([later.refusals,blocked(later,false)],[[{path:'a',why:'binary'}],'refusal']);
  assert.equal(blocked(compose(later,{type:'dismiss',path:'a'}),false),null);
  assert.deepEqual([pick('a'),checked('a')].reduce(compose,box).refusals,[],'the same file chosen again and read');
});
test('no event loses a text, a file, a check or a refusal of any draft', () => {
  const message={id:'m',text:'M',files:[file('m')],problem:null},held=[{id:'h',text:'H',files:[file('h')],problem:null}];
  const drafts={empty:[],text:[{type:'draft',draft:'D'}],file:[pick('f'),checked('f')],checking:[pick('p')],refusal:[pick('r'),denied('r')]};
  const events=[pick('n'),{type:'file',path:'x',id:'late',file:file('x')},{type:'unfile',path:'x'},{type:'sent'},{type:'steered'},{type:'refused',message},{type:'restore',id:'h',as:'c'},{type:'returned',message:{...message,files:[]}}];
  const all=box=>[...box.draft.split('\n\n'),...box.files.map(row=>row.path),...Object.keys(box.pending),...(box.refusals??[]).map(row=>row.path),
    ...box.held.flatMap(row=>[row.text,...row.files.map(one=>one.path)])].filter(Boolean);
  for(const [name,steps] of Object.entries(drafts)) for(const event of events){
    const box=steps.reduce(compose,{...emptyBox,held});
    const next=compose(box,event);
    // Only a message that really leaves may empty the composer.
    const left=event.type==='sent' && !blocked(box,false)?[box.draft,...box.files.map(row=>row.path)]:event.type==='steered' && !blocked(box,true)?[box.draft]:[];
    for(const part of [...all(box).filter(part=>!left.includes(part)),...{refused:['M','m'],returned:['M']}[event.type]??[]]) assert.ok(all(next).includes(part),`${name} × ${event.type}: ${part}`);
    for(const row of [next,...next.held]) {
      const text=row.draft??row.text;
      assert.equal(row.files.some(one=>one.path==='m'),event.type==='refused' && text==='M',`${name} × ${event.type}: files stay with their text`);
      if(text.includes('M') && event.type==='returned') assert.deepEqual([row.files,blocked({...emptyBox,...row},false)],[[],null],`${name} × returned: no foreign files`);
    }
  }
});
test('an explicitly chosen model is always named, also when it is the project’s own', () => {
  const reference={providerId:'p',providerVersion:1,modelId:'m',modelVersion:1};
  assert.deepEqual(chosenModel({reference}),reference);
  assert.equal(chosenModel(null),null);
});
test('the live panel lists runs with an unfinished worker and this chat’s open runs once', () => {
  const state={workers:[{run:'a',process:'running'},{run:'b',process:'finished'}],runs:[{id:'c',phase:'completed'},{id:'d',phase:'running'}]};
  const row=runId=>({kind:'work',phase:'admitted',runId});
  assert.deepEqual(liveRuns(state,[row('a'),row('c'),row('d')]),['a','d']);
  assert.deepEqual(liveRuns({runs:[],workers:null},[]),[]);
  assert.deepEqual([{},{partial:true},{workersStale:true},{live:false},{workers:null}].map(row=>noWorker({live:true,workers:[],...row})),[true,false,false,false,false]);
});
test('markup stays text, incomplete fences are safe and headings and lists keep their roles', () => {
  const parsed=blocks('# Hi\n- One\n- Two\n\n```html\n<script>alert(1)</script>');
  assert.deepEqual(parsed.map(b=>b.type),['heading','list','code']);
  assert.equal(parsed[2].text,'<script>alert(1)</script>');
});
test('planning replaces quota waits by call and preserves the approval and the admitted run', async () => {
  const rows = [{kind:'work',phase:'planning',callId:'p'}, {kind:'work',phase:'quota-wait',callId:'p'},
    {kind:'approval.requested',approvalId:'a',callId:'p'}, {kind:'approval.settled',callId:'p',approvalId:'a',outcome:'allow'},
    {kind:'work',phase:'admitted',callId:'p',runId:'r'}].reduce(append,[]);
  // D8-R2 1.3/1.4: the card supersedes the preparing line; a turn ended while preparing keeps it as last known.
  assert.equal(rows.length,2);
  assert.equal(rows[1].runId,'r');
  assert.equal(rows[0].plan,true);
  assert.equal(rows[0].outcome,'allow');
  assert.equal([{kind:'work',phase:'planning',callId:'p'},{kind:'done',finish:'stop'}].reduce(append,[])[0].closed,true);
  const failed=[{kind:'tool.started',callId:'q',name:'propose_work'},{kind:'work',phase:'planning',callId:'q',attempt:1},
    {kind:'tool.finished',callId:'q',status:'error'}].reduce(append,[]);
  assert.deepEqual(failed.map(r=>r.kind+':'+(r.status??'')),['tool.started:error']);
  assert.equal([{kind:'tool.started',callId:'s'},{kind:'work',phase:'planning',callId:'s'},{kind:'tool.finished',callId:'s',status:'ok'}].reduce(append,[]).length,2);
  // D8 F2 (S12): a turn refused for a missing chat model raises the band, with /model, until the next turn starts.
  const {modelMissing,reasonCommand,revisionMove,cancelCounts,cancellable,cancelRefusal,cancelAnswer,readSettled,readStarted,answerSettled,cancelOffer,stepStore,finished,statusKey}=await import('../src/activity.js');
  // D8 F6 (C7): a cancel's result counts finished, prevented, exited and unknown tasks; only an open Run offers the cancel step.
  assert.deepEqual(cancelCounts({tasks:[{phase:'accepted'},{phase:'cancelled',cancelled:'prevented-before-launch'},{phase:'cancelled',cancelled:'exited-under-cancellation'},
    {phase:'reconciling'},{phase:'cancelled',cancelled:null},{phase:'failed',unknown:true},{phase:'failed'},{phase:'skipped'}]}),
  {done:1,prevented:1,exited:1,failed:1,skipped:1,unknown:3});
  // REVIEW-11 #1: buckets are disjoint and add up to the tasks; a conflict reads again, a policy refusal shows permissions.
  const counts=cancelCounts({tasks:['accepted','failed','skipped','cancelled','reconciling'].map(phase=>({phase,cancelled:phase==='cancelled'?'exited-under-cancellation':null}))});
  assert.equal(Object.values(counts).reduce((a,b)=>a+b),5);
  assert.deepEqual(['RUN_STORE_CONFLICT','POLICY_DENIED','RUN_NOT_FOUND','RUNTIME_SERVICE_BUSY'].map(cancelRefusal),['conflict','policy','terminal','busy']);
  // REVIEW-12 #1, D8-R2 1.8: unknown and conflict read again before anything is offered; busy keeps the same command id; the store
  // keeps the step for the next view of the same scope and Run.
  const sent={revision:3,commandId:'c'};
  assert.deepEqual([cancelAnswer(sent,{answer:{unknown:'TRANSPORT'}},'w'),cancelAnswer(sent,{error:'RUNTIME_SERVICE_BUSY'},'w'),cancelAnswer(sent,{error:'RUN_STORE_CONFLICT'},'w'),
    cancelAnswer(sent,{error:'RUN_NOT_FOUND'},'w'),cancelAnswer(sent,{answer:{revision:4}},'w')],[{...sent,unknown:'TRANSPORT',reading:true,wait:'w'},{...sent,busy:'RUNTIME_SERVICE_BUSY'},
    {error:'RUN_STORE_CONFLICT',revision:3,reading:true,wait:'w'},{error:'RUN_NOT_FOUND',revision:3},{view:{revision:4}}]);
  // REVIEW-13 P1: two submissions of the same command id. A's read lifts the first lock; B (asked before the second submission) does not
  // lift the second; a failed read keeps it and says so; only the second submission's own successful read lifts it.
  const first=cancelAnswer(sent,{answer:{unknown:'TRANSPORT'}},'w1'),second=cancelAnswer(sent,{error:'RUN_STORE_CONFLICT'},'w2');
  assert.deepEqual([readSettled(first,'w1',true).reading,readSettled(second,'w1',true),readSettled(second,'w2',false),readSettled(readSettled(second,'w2',false),'w2',true).reading],
    [false,second,{...second,readFailed:true},false]);
  // REVIEW-14 P1: failure, read only, second failure, success, under one wait token; no cancel is offered until then, and a late answer
  // or read for an earlier submission changes nothing.
  const lost=readSettled(second,'w2',false),retry=readStarted(lost,'w2'),late=answerSettled(readSettled(retry,'w1',true),'w1',{view:{}});
  assert.deepEqual([cancelOffer(second),cancelOffer(lost),cancelOffer(retry),late,cancelOffer(readSettled(late,'w2',false)),cancelOffer(readSettled(readStarted(readSettled(late,'w2',false),'w2'),'w2',true)),
    answerSettled({pending:true,wait:'w3'},'w3',{view:{}})],['reading','read','reading',retry,'read','send',{view:{}}]);
  const steps=stepStore();let heard=0;const stop=steps.subscribe(()=>heard++);
  steps.set('k',{...sent,pending:true});steps.set('k',step=>({...step,pending:false}));stop();steps.set('k',null);
  assert.deepEqual([steps.get('k'),heard],[null,2]);
  assert.equal(cancelCounts({tasks:[{phase:'cancelled',cancelled:'prevented-before-launch'},{phase:'active'}]}),null);
  // D8 F7: delivery keys per outlook; an accepted task without one is unknown (D12), an unfinished one shows nothing.
  const {deliveryKey}=await import('../src/activity.js');
  assert.deepEqual([{delivery:'awaiting-delivery'},{delivery:'set-aside'},{phase:'accepted',delivery:null},{phase:'active',delivery:null}].map(deliveryKey),
    ['desktop.delivery.decideInTerminal','desktop.delivery.setAside','desktop.delivery.patchUnknown',null]);
  // REVIEW-11 #2: the task's own waiting outlook, then the Run's receipt; D12 only without both; "completed" only when delivery is settled.
  assert.deepEqual([{phase:'accepted',receipt:'delivered'},{phase:'accepted',receipt:'rolled-back'},{phase:'accepted',receipt:'integrating'},{phase:'accepted',receipt:'delivered',delivery:'awaiting-delivery'}].map(deliveryKey),
    ['desktop.delivery.receiptDone','desktop.delivery.receiptRolledBack','desktop.delivery.receiptActive','desktop.delivery.decideInTerminal']);
  assert.deepEqual([[{delivery:'awaiting-delivery'}],[{delivery:'none'},{receipt:'adopted'}],[{delivery:null}],[{receipt:'delivered',delivery:'awaiting-delivery'}],[{receipt:'rolled-back'}]]
    .map(tasks=>finished({tasks:tasks.map(task=>({phase:'accepted',...task}))})),['deliveryPending','completed','executed','deliveryPending','executed']);
  const legacy={tasks:[{phase:'accepted',receipt:'delivered'}]};
  assert.deepEqual(['not-visible','partial','patch-not-prepared','unknown'].map(deliveryStatus=>finished({...legacy,deliveryStatus})),
    ['notVisible','deliveryPartial','patchMissing','deliveryUnknown']);
  assert.deepEqual(['deliveryPending','executed'].map(statusKey),['desktop.run.deliveryPending','desktop.run.executed']);
  assert.deepEqual(['running','parked','completed','cancelled'].map(phase=>cancellable({phase})),[true,true,false,false]);
  // D8 F10: a detail opened at a row's revision shows a newer read with one note and waits out an older one.
  assert.deepEqual([null,1,2,3].map(pin=>revisionMove({revision:2},pin)),[null,'newer',null,'older']);
  for(const failure of ['TERMINAL_CHAT_NOT_CONFIGURED','TERMINAL_CHAT_MODEL_NOT_DECLARED']){
    const refused=[{kind:'user',text:'hi'},{kind:'done',id:7,finish:'unknown',failure}];
    const row=modelBand(refused,modelMissing), ready={checkedTurn:7,modelReady:true};
    assert.equal(row.failure,failure);
    assert.equal(modelRetryProblem(row.id,ready),null);
    assert.equal(modelRetryProblem(row.id,{...ready,modelReady:false}),'model.notConnected');
    assert.equal(modelRetryProblem(row.id,{...ready,modelReady:null}),'model.checkFailed');
    assert.equal(modelRetryProblem(modelBand([...refused,{...row,id:8}],modelMissing).id,ready),'model.notConnected');
    assert.equal(modelBand([...refused,{kind:'user',text:'again'}],modelMissing),null);
    assert.equal(reasonCommand(failure),'/model');
  }
  assert.equal(modelBand([{kind:'done',finish:'unknown',failure:'POLICY_DENIED'}],modelMissing),null);
  const key=k=>k;
  assert.equal(guidance('turn-bound',key),'desktop.chat.turnBound');
  assert.equal(guidance('peer-session',key),'desktop.chat.waiting');
  assert.equal(guidance('organization',key),'desktop.chat.assuranceOther');
  assert.equal(guidance(null,key),'desktop.chat.inspect');
});
test('activity ties run guidance, announcements and counts to current, authorized observations', async () => {
  const { advance, initial, activity, records,attemptsFor,awaitingDelivery,workerCount,deliveryApplies } = await import('../src/activity.js');
  const observed={run:'a',task:'work',id:'id',generation:2,layout:'l',current:true,ended:false,delivery:{state:'queued'}};
  const binding={id:'a',cancelling:true,observation:{rows:[observed]}};
  assert.equal(awaitingDelivery(binding),true);
  assert.equal(awaitingDelivery({...binding,observation:null}),false);
  for(const [fields,expected] of [[{delivery:null},false],[{ended:true},false],[{prevented:true},false],
    [{delivery:{state:'claimed'}},true],[{delivery:{state:'delivered'}},false]]){
    assert.equal(awaitingDelivery({...binding,observation:{rows:[{...observed,...fields}]}}),expected);
  }
  for(const fields of [{current:false},{ended:true},{prevented:true},{launch:'prevented-before-launch'}])
    assert.equal(deliveryApplies(binding,{...observed,...fields}),false);
  assert.equal(deliveryApplies(binding,observed),true);
  const label=(k,v)=>v?.count??k;
  assert.equal(workerCount(null,label),'desktop.run.unknown');
  assert.equal(workerCount(0,label),null);
  assert.equal(workerCount(2,label),2);
  assert.equal(awaitingDelivery({...binding,observation:{rows:[{...observed,current:false}]}}),false);
  assert.equal(attemptsFor(binding,[{...observed,ended:true}])[0].ended,false);
  for(const [field,value] of Object.entries({task:'stale',id:'previous',generation:1,layout:'other'})){
    const entries=attemptsFor(binding,[{...observed,[field]:value,launch:'pending'}]);
    assert.equal(entries.length,2);
    assert.equal(entries[0].launch,undefined);
  }
  assert.deepEqual(attemptsFor(binding,[{...observed,run:'other'}]).map(row=>row.run),['a']);
  let state=advance(initial,{type:'snapshot',items:{run:['a']},reason:'start',position:'old',at:1});
  state=advance(state,{type:'read',generation:state.generation,runs:[{id:'a'}],workers:[]});
  assert.equal(activity(state,'a'),0);
  const generation=state.generation;
  state=advance(state,{type:'disconnected'});
  assert.equal(advance(state,{type:'read',generation,runs:[{id:'a',phase:'cancelled'}]}),state);
  assert.equal(state.live,false);
  state=advance(state,{type:'snapshot',items:{run:['b']},reason:'gap',position:'new',at:2});
  assert.deepEqual(state.ids,['b']);
  assert.deepEqual(state.gap,[1,2]);
  assert.equal(activity(state,'b'),null);
  assert.equal(state.runs.length,0);
  const sample={...state,ids:['a'],cards:[{id:'a',summary:'check'}],workers:[{id:'w',process:'running'},{id:'w',process:'running'}],
    runs:[{id:'a',tasks:[{unknown:true}],phase:'running'}]};
  await checkDetailRefresh(sample);
  const approval={kind:'approval.requested',approvalId:'a',summary:'check'};
  assert.equal(records(sample,[approval]).cards.length,1);
  assert.equal(records(sample,[{...approval,summary:'raw input'}]).cards[0].name,'check');
  const mixed=records({...sample,cards:[...sample.cards,{id:'b',pending:false,command:'op',summary:'approved'}]},[]);
  assert.equal(mixed.cards.length,1);
  assert.equal(mixed.pending,1);
  assert.deepEqual(mixed.approved.map(r=>r.id),['b']);
  assert.equal(records(sample,[{...approval,outcome:'deny'}]).cards.length,1);
  assert.equal(records({...sample,cursors:{cards:'a'}},[]).pending,'1+');
  assert.equal(records({...sample,truncated:true},[]).pending,1);
  assert.equal(records({...sample,loading:true,cards:[],runs:[]},[approval]).pending,null);
  assert.equal(records(sample,[approval]).pending,1);
  assert.equal(records({...sample,live:false},[approval]).pending,null);
  assert.equal(records({...sample,cards:null},[approval]).pending,null);
  const {runName,phase,reasonKey,reasonCommand,reasonText,runAnnouncement,listCount,shownStatus}=await import('../src/activity.js');
  const run={id:'b'.repeat(64),phase:'running',tasks:[{title:'Update'},{}],progression:{state:'blocked',reason:'POLICY_DENIED'}};
  assert.equal(runName(run,(_,p)=>'+'+p.count+' tasks'),'Update +1 tasks ·\u00a0bbbbbbbb');
  assert.equal(phase(run),'blocked');
  assert.equal(phase({...run,tasks:[{unknown:true,phase:'awaiting-decision'}]}),'effect');
  const reasons={
    POLICY_DENIED:'policy',POLICY_APPROVAL_UNSUPPORTED:'approval','dependency-failed':'dependency-failed',
    WORKER_MODEL_NOT_ACTIVE:'workerInactive',WORKER_MODEL_UNPINNED:'workerUnpinned',WORKER_MODEL_UNASSIGNED:'workerUnassigned',
    WORKER_MODEL_ALIAS_REFUSED:'workerAlias',WORKER_MODEL_BINDING_MISMATCH:'workerMismatch',WORKER_MODEL_UNKNOWN:'workerUnknown',
    WORKER_MODEL_RETIRED:'workerRetired',WORKER_MODEL_NOT_CURRENT:'workerNotCurrent',WORKER_MODEL_ROLE_REFUSED:'workerRole',
    WORKER_MODEL_CLI_TOO_OLD:'workerCli',RUN_PROGRESSION_AUTHORITY_REQUIRED:'authority',
    RUN_PROGRESSION_COVERAGE_UNVERIFIED:'coverage',RUN_PROGRESSION_EVALUATION_UNVERIFIED:'evaluation',
    RUN_PROGRESSION_SESSION_UNVERIFIED:'session',RUN_PROGRESSION_REPROPOSE_REQUIRED:'repropose',
    RUN_PROGRESSION_MAINTENANCE_ONLY:'maintenance',RUN_PROGRESSION_PARKED:'parked',
    RUN_PROGRESSION_PARK_UNAVAILABLE:'parkUnavailable',RUN_STORE_CONFLICT:'conflict',
  };
  for(const locale of ['en','tr']){
    const catalog=JSON.parse(readFileSync(new URL('../../../src/platform/core/i18n/locales/'+locale+'/desktop.json',import.meta.url)));
    for(const [family,values] of Object.entries({
      turn:'offline provider-error provider-quota login-required unknown',model:'notConnected',cancel:'open title scope consequence view already keep confirm pending recorded result delivery conflict unknown again step.policy step.terminal busy moved reading readFailed',observed:'worker-unobserved',run:'deliveryPending executed patchMissing delivered deliveryPartial deliveryUnknown setAside rolledBack notVisible referenceOnly',
      stop:'read-call-unanswered item-error inactivity deadline cancelled seal-refused unknown',
      delivery:'claimed queued terminal prevented exhausted unknown count last until next none patchMissing decideInTerminal setAside patchUnknown claim preview receiptActive receiptDone receiptRolledBack',
      outcome:'terminal prevented unresolved unavailable denied',
      signal:'fresh stale future unknown',slot:'held released unknown',
      operation:'claimed settled unknown refused declared idempotency-record fence refusedRead pending allowed access missing corrupt',
    })) for(const value of values.split(' ')) assert.ok(catalog['desktop.'+family+'.'+value],locale+' '+family+' '+value);
    for(const [code,suffix] of Object.entries(reasons)){
      const key='desktop.reason.'+suffix;
      assert.equal(reasonKey(code),key,code);
      assert.ok(catalog[key],locale+':'+key);
    }
    const say=key=>catalog[key]??key,start={id:'r',phase:'unknown',tasks:[{title:'Fix'}]},going={...start,phase:'running'}; assert.deepEqual([runAnnouncement([start],[going],new Set(['r']),say).status.endsWith(catalog['desktop.run.progressing']),say(shownStatus(going)),say(shownStatus(undefined))],[true,catalog['desktop.run.progressing'],catalog['desktop.run.unknown']]); assert.match(catalog['desktop.reason.policy'],/\/setup/u); assert.match(catalog['desktop.service.unreachable'],/`deckent doctor`/u); assert.ok(catalog['desktop.chat.steer'],locale+' steer'); // REVIEW-15: "in progress", never "running"
    assert.doesNotMatch(catalog['desktop.reason.approval'],/pending|bekliyor/iu);
    assert.match(catalog['desktop.list.moreTasks'],/\}\u00a0/u);
  }
  assert.equal(reasonCommand('WORKER_MODEL_NOT_ACTIVE'),'/provider');
  assert.equal(reasonCommand('WORKER_MODEL_UNPINNED'),'deckent coding prepare');
  assert.equal(reasonCommand('WORKER_MODEL_UNASSIGNED'),undefined);
  assert.equal(reasonCommand('POLICY_APPROVAL_UNSUPPORTED'),undefined);
  assert.equal(reasonCommand('POLICY_DENIED'),'deckent policy status');
  const show=(key,params)=>[key,params];
  assert.deepEqual(reasonText('dependency-failed',{tasks:[{phase:'failed',title:'Check A'},{phase:'skipped',title:'Other'},
    {phase:'failed',title:'Check B'},{phase:'failed',id:'c'}]},show),['desktop.reason.dependency-failed',{tasks:'Check A, Check B, c'}]);
  assert.equal(reasonText('dependency-failed',{tasks:[]},show)[0],'desktop.reason.failedTaskUnknown');
  assert.equal(reasonText('X',{phase:'parked'},show)[0],'desktop.run.otherCode');
  assert.equal(reasonText('X',{phase:'running',progression:{state:'blocked'}},show)[0],'desktop.run.blockCode');
  const urgent=[run,{id:'b',phase:'running',tasks:[{unknown:true}]}];
  const t=key=>key;
  assert.equal(runAnnouncement([],urgent,new Set(),t),null);
  assert.equal(runAnnouncement([],urgent,new Set(['b']),t).alert.includes('desktop.list.effectState'),true);
  assert.match(runAnnouncement([],urgent,new Set([run.id]),t).alert,/desktop.run.blocked/u);
  const parked={id:'p',phase:'parked',reason:'dependency-failed',tasks:[{phase:'failed',title:'Check'}]};
  assert.equal(runAnnouncement([],[parked],new Set(),t),null);
  assert.match(runAnnouncement([],[parked],new Set(['p']),t).alert,/desktop.run.parked/u);
  assert.equal(runAnnouncement(urgent,urgent,new Set([run.id]),t),null); assert.equal(runAnnouncement([],[{id:'c',phase:'running'}],new Set(['c']),t),null);
  assert.match(runAnnouncement([run],[{...run,phase:'completed'}],new Set([run.id]),t).status,/desktop.run.executed/u);
  const waiting={id:'d',phase:'completed',tasks:[{phase:'accepted',delivery:'awaiting-delivery'}]},landed={...waiting,tasks:[{phase:'accepted',delivery:'none',receipt:'delivered'}]}; assert.match(runAnnouncement([{...waiting,phase:'running'}],[waiting],new Set(['d']),t).status,/desktop\.run\.deliveryPending$/u); assert.match(runAnnouncement([waiting],[landed],new Set(['d']),t).status,/desktop\.run\.completed$/u); // REVIEW-12 #2
  assert.deepEqual(listCount(0,0,280,show),['desktop.list.uncheckedRuns',{count:280}]);
  assert.deepEqual(listCount(0,0,0,show),['desktop.list.loaded',{matches:0,count:0}]);
  assert.equal(reasonKey('something WORKER_MODEL_NOT_ACTIVE'),null);
  assert.equal(reasonKey('constructor'),null);
  const lazy=records({...initial,live:true,ids:[run.id,'other'],runs:[run],cards:[]},[]);
  assert.equal(lazy.runs.length,2);
  assert.equal(lazy.pending,0);
  assert.equal(lazy.cards.length,0);
  await checkRunPages();
  const {readRuns,limit}=await import('../src/run-reads.js');
  const ids=Array.from({length:4600},(_,i)=>String(i));
  const cached=new Map([[ids[0],{}]]),visible=new Set(ids.slice(0,20));
  let peak=0,active=0;
  const calls=[];
  const read=async id=>{
    calls.push(id); peak=Math.max(peak,++active);
    await new Promise(resolve=>setImmediate(resolve));
    active--; return {id};
  };
  const refresh=changed=>readRuns(cached,visible,changed,read,()=>true,()=>sample.pageEpoch);
  await refresh(new Set());
  assert.deepEqual(calls,ids.slice(1,20));
  assert.equal(peak,Math.min(limit,visible.size-1));
  calls.length=0;
  await refresh(new Set());
  assert.deepEqual(calls,[]);
  await refresh(new Set(['1','4000']));
  assert.deepEqual(calls,['1','4000']);
  const late=new Map();
  await readRuns(late,new Set(ids),new Set(),read,()=>false,()=>sample.pageEpoch);
  assert.equal(late.size,0);
  assert.equal(records({...sample,cardError:'POLICY_DENIED'},[]).pending,null);
  assert.equal(activity(sample),1);
  assert.equal(activity({...sample,partial:true}),null);
  const denied=advance(sample,{type:'disconnected',error:'denied'});
  assert.deepEqual(denied.runs,[]);
  assert.equal(denied.cards,null);
  assert.equal(activity(denied),null);
});

async function checkRenderedDesktop(sample,advance){
  const {createServer}=await import('vite');
  const {createElement}=await import('react');
  const {renderToStaticMarkup}=await import('react-dom/server');
  const vite=await createServer({
    root:import.meta.dirname+'/..',configLoader:'native',optimizeDeps:{noDiscovery:true},
    server:{middlewareMode:true,hmr:false,watch:null},
  });
  try{
    const {WorkDetails}=await vite.ssrLoadModule('/src/Work.jsx');
    const {desktopText,shellCommand}=await vite.ssrLoadModule('@deckent/desktop');
    // D8 F12: the actual browser entry must keep every pasted id a single argument.
    const {execFileSync}=await import('node:child_process');
    for(const id of ['a b','x;touch y','$(id)',"it's",'`id`','']){
      const command=shellCommand(['--id',id]);
      assert.equal(execFileSync('sh',['-c',`set -- ${command}; printf '%s' "$#:$1:$2"`]).toString(),'2:--id:'+id);
    }
    assert.equal(shellCommand(['deckent','run','cancel','--scope','d8','--id','038304fd']),'deckent run cancel --scope d8 --id 038304fd');
    const {Shell}=await vite.ssrLoadModule('/src/Shell.jsx');
    const {statusFrom}=await import('../src/status.js');
    const service={changed:true,current:{name:'project',scopeId:'s'}};
    for(const locale of ['en','tr']){
      const t=(key,params)=>desktopText(key,locale,params);
      for(const [deliveryStatus,delivery] of [['partial','awaiting-delivery'],['patch-not-prepared','awaiting-delivery'],['partial','set-aside'],['patch-not-prepared','set-aside']]){
        const tasks=[{id:'a',phase:'accepted',delivery},{id:'b',phase:'accepted',...(deliveryStatus==='partial'?{receipt:'delivered'}:{delivery:'patch-not-prepared'})}];
        const state={...sample,runs:[{id:'a',phase:'completed',revision:1,deliveryStatus,tasks}]};
        const html=renderToStaticMarkup(createElement(WorkDetails,{kind:'run',id:'a',state,t,locale}));
        assert.ok(html.includes(t(deliveryStatus==='partial'?'desktop.run.deliveryPartial':'desktop.run.patchMissing')));
        assert.equal(html.includes('>/deliver<'),delivery==='awaiting-delivery');
      }
      for(const cancelling of [true,false]){
        const cancelStatus={revision:8,cancelling};
        const state={...sample,live:true,runs:[{id:'a',phase:'unknown',limited:true,cancelStatus}]};
        const html=renderToStaticMarkup(createElement(WorkDetails,{kind:'run',id:'a',state,t,locale}));
        assert.ok(html.includes(t(cancelling?'desktop.cancel.present':'desktop.cancel.absent',{revision:8})));
        assert.ok(html.includes(t('desktop.cancel.check')) && !html.includes('/run') && !html.includes(t('desktop.cancel.again')));
      }
      for(const error of ['DESKTOP_APP_OUTDATED','DESKTOP_VERSION_MISMATCH']){
        const status=statusFrom({error},t,locale);
        const html=renderToStaticMarkup(createElement(Shell,{service,status,t,locale}));
        assert.ok(html.includes(`data-code="${error}"`) && html.includes(t('desktop.service.versionLabel')));
        assert.ok(html.includes(t('desktop.service.retry')) && !html.includes(t('desktop.project.changed')));
      }
    }
    for(const workers of [[],[{run:'other',id:'w'}]]){
      let state=sample;
      const actual=[],expected=[];
      // run_view succeeds throughout. Only the BUSY worker read retains the previous page.
      for(const workersStale of [false,true,false]){
        state=advance(state,{type:'read',generation:state.generation,runs:[{id:'a',phase:'cancelled',tasks:[]}],workersStale,
          ...(!workersStale && {workers,partial:false})});
        for(const locale of ['en','tr']){
          const t=(key,params)=>desktopText(key,locale,params);
          const html=renderToStaticMarkup(createElement(WorkDetails,{kind:'run',id:'a',state,t,locale}));
          const section=html.split(t('desktop.run.workers')).at(-1);
          actual.push(section.replace(/<[^>]+>/gu,' ').trim().replace(/\s+/gu,' '));
          const none=t('desktop.run.none');
          expected.push(workersStale?t('desktop.run.last')+' '+none:none);
        }
      }
      assert.deepEqual(actual,expected);
    }
  } finally {await vite.close();}
}

async function checkDetailRefresh(sample){
  const {advance,queueDetailBeat,workerCount}=await import('../src/activity.js');
  await checkRenderedDesktop(sample,advance);
  assert.equal(workerCount(2,(k,v)=>v?.count??k,true),'desktop.run.last · 2');
  for(const busy of [true,false]){
    const missed=advance(sample,{type:'read',generation:sample.generation,runs:[{id:'a',phase:'unknown',tasks:[],busy}]});
    assert.equal(missed.runs[0].phase,busy?'running':'unknown');
    assert.equal(!!missed.runs[0].stale,busy);
    assert.equal(advance(missed,{type:'read',generation:sample.generation,runs:sample.runs}).runs[0].stale,undefined);
    assert.ok(advance(missed,{type:'runDenied',id:'a'}).runs[0].denied);
  }
  for(const [fields,wanted] of [[{phase:'running'},true],[{phase:'completed'},false],[{phase:'completed',stale:true},true],
    [{phase:'unknown'},true],[{phase:'unknown',denied:true},false],[{phase:'unknown',limited:true},false]]){
    const ids=new Set(),dirty=new Set();
    for(let i=0;i<2;i++) queueDetailBeat({id:'a',...fields},ids,dirty);
    assert.deepEqual([[...ids],[...dirty]],wanted?[['a'],['workers']]:[[],[]]);
  }
  const retryWorkers=new Set(),settledIds=new Set();
  queueDetailBeat({id:'a',phase:'completed'},settledIds,retryWorkers,true);
  assert.deepEqual([[...settledIds],[...retryWorkers]],[[],['workers']]);
}

async function checkBusyRefresh(pageQueue,page){
  const answers=[],waiting=[];
  const refresh=pageQueue(answer=>answers.push(answer));
  const target={request:()=>new Promise((resolve,reject)=>waiting.push({resolve,reject}))};
  const start=refresh(target);
  waiting.shift().resolve(page);
  await start;
  const verified=answers.at(-1);
  assert.ok(Number.isFinite(verified.at));
  for(const error of ['RUNTIME_SERVICE_BUSY','ATTEMPT_STORE_BUSY']){
    const busy=refresh(target);
    waiting.shift().reject(error);
    await busy;
    assert.deepEqual(answers.at(-1),{...verified,error});
    assert.equal(waiting.length,0);
  }
  const recovery=refresh(target);
  assert.equal(waiting.length,1);
  await refresh(target,true); await refresh({...target},true); assert.equal(waiting.length,1); // L16: a beat neither queues nor supersedes
  for(let i=0;i<5;i++) await refresh(target);
  waiting.shift().reject('RUNTIME_SERVICE_BUSY');
  await Promise.resolve();
  assert.equal(waiting.length,1);
  waiting.shift().resolve({...page,total:28});
  await recovery;
  assert.equal(answers.at(-1).page.total,28);
  assert.equal(answers.at(-1).error,undefined);
  const beat=refresh(target,true); assert.equal(waiting.length,1); waiting.shift().resolve(page); await beat; // L16: an idle beat reads again
  const other={...target};
  const changed=refresh(other);
  waiting.shift().reject('RUNTIME_SERVICE_BUSY');
  await changed;
  assert.deepEqual(answers.at(-1),{target:other,error:'RUNTIME_SERVICE_BUSY'});
  const retry=refresh(other);
  waiting.shift().resolve(page);
  await retry;
  const denied=refresh(other);
  await refresh(other);
  waiting.shift().reject('POLICY_DENIED');
  await denied;
  await refresh(other);
  assert.deepEqual(answers.at(-1),{target:other,error:'POLICY_DENIED'});
  assert.equal(waiting.length,0);
}

async function checkQueuedInspections(stream,key){
  const {advance,records}=await import('../src/activity.js');
  const {readRuns,limit,takeReads}=await import('../src/run-reads.js');
  // REVIEW-12 #1: a waiter added during a pass settles only after the next pass; an abandoned pass puts its ids and waiters back.
  const ids2=new Set(['a']),waiters=new Map([['a',[ok=>settled.push(['early',ok])]]]),settled=[];
  const pass=takeReads(ids2,waiters);ids2.add('a');waiters.set('a',[ok=>settled.push(['late',ok])]);pass.done(()=>true);
  assert.deepEqual([settled,[...ids2]],[[['early',true]],['a']]);
  const again=takeReads(ids2,waiters);again.restore();takeReads(ids2,waiters).done(id=>id!=='a'); // REVIEW-13 P1: a failed read says so
  assert.deepEqual(settled,[['early',true],['late',false]]);
  const start=stream.current,cache=new Map(),gate=Promise.withResolvers();
  const queue=new Set(['x',...Array.from({length:limit-1},(_,i)=>String(i)),'y']);
  const sent=[];
  const reading=readRuns(cache,new Set(),queue,async id=>{
    sent.push(id);
    await gate.promise;
    return {id,phase:'running',tasks:[]};
  },()=>true,()=>stream.current.pageEpoch);
  assert.ok(sent.includes('x') && !sent.includes('y'));
  stream.refuse('x',key);
  stream.refuse('y',key);
  gate.resolve();
  await reading;
  const merged=advance(stream.current,{...start,type:'read',runs:[...cache.values()]});
  assert.equal(merged.runs.find(run=>run.id==='x').denialKey,key);
  assert.equal(merged.runs.find(run=>run.id==='y').phase,'running');
  assert.deepEqual(records(merged,[]).runs.filter(r=>r.id==='x'||r.id==='y').map(r=>r.id),['y']);
}

async function checkReconnectedRefusals(project){
  const {activityBinding,activitySource,advance,records}=await import('../src/activity.js');
  const {readRuns}=await import('../src/run-reads.js');
  const {pageQueue,pageRows}=await import('../src/run-pages.js');
  const {readFailure}=await import('../src/status.js');
  const visible={id:'x',phase:'running',revision:1,tasks:[{title:'private'}]};
  const other={id:'y',phase:'running',tasks:[]};
  for(const [code,key] of [['POLICY_DENIED','desktop.list.denied'],['POLICY_APPROVAL_UNSUPPORTED','desktop.list.approvalUnsupported']]){
    let shown;
    const connect=activitySource(value=>{shown=value;});
    const bind=(binding,current=project)=>connect(current.scopeId,activityBinding({current,binding}));
    const first=bind('first');
    first.emit(advance(first.current,{type:'snapshot',items:{run:['x']},position:'p'}));
    first.emit(advance(shown,{type:'read',generation:shown.generation,runs:[visible]}));
    const pending=Promise.withResolvers();
    const delayed=pending.promise.catch(error=>first.refuse('x',readFailure(error)));
    first.emit(advance(shown,{type:'disconnected',error:'LOCAL_RUNTIME_TRANSPORT'}));
    const next=bind('next');
    assert.equal(next.current.position,'p');
    next.emit(advance(next.current,{type:'snapshot',reason:'gap',items:{run:['x','y']},position:'q'}));
    next.emit(advance(shown,{type:'read',generation:shown.generation,runs:[{id:'x',phase:'unknown',tasks:[]},other]}));
    const counted=shown;
    assert.deepEqual(records(counted,[]).runs.map(run=>run.id),['x','y']);
    // Both groups start now. Only the second waits for the summary before sending.
    async function group(summary,detail){
      const start=next.current;
      const runs=new Map(start.runs.map(run=>[run.id,run]));
      if(summary) await summary;
      await readRuns(runs,new Set(),new Set(['x']),detail,()=>true,()=>next.current.pageEpoch);
      next.emit(advance(next.current,{...start,type:'read',runs:[...runs.values()]}));
    }
    const early=Promise.withResolvers(),summary=Promise.withResolvers();
    const sent=[];
    const beforeRefusal=group(null,()=>{sent.push('early');return early.promise;});
    const afterRefusal=group(summary.promise,()=>{sent.push('late');return visible;});
    assert.deepEqual(sent,['early']);
    pending.reject(code);
    await delayed;
    assert.equal(shown,next.current);
    assert.equal(shown.live,true);
    assert.equal(shown.position,'q');
    assert.equal(shown.pageEpoch,counted.pageEpoch+1);
    assert.equal(shown.runs.find(run=>run.id==='x').denialKey,key);
    assert.deepEqual(records(shown,[]).runs.map(run=>run.id),['y']);
    const refused=shown;
    const pages=['attention','all'].map(filter=>{
      const replies=[],pendingPage=Promise.withResolvers();
      const refresh=pageQueue(reply=>replies.push(reply));
      const reading=refresh({query:{filter},request:()=>pendingPage.promise});
      return {replies,pendingPage,reading};
    });
    first.emit({...first.current,runs:[visible]});
    assert.equal(shown,refused);
    early.resolve(visible);
    await beforeRefusal;
    assert.equal(shown.runs.find(run=>run.id==='x').denialKey,key);
    assert.deepEqual(records(shown,[]).runs.map(run=>run.id),['y']);
    assert.deepEqual(sent,['early']);
    summary.resolve();
    await afterRefusal;
    assert.deepEqual(sent,['early','late']);
    assert.equal(shown.runs.find(run=>run.id==='x').phase,'running',code);
    assert.deepEqual(records(shown,[]).runs.map(run=>run.id),['x','y']);
    assert.equal(shown.pageEpoch,refused.pageEpoch);
    for(const {replies,pendingPage,reading} of pages){
      assert.equal(replies.length,0);
      pendingPage.resolve({total:1,runs:[{runId:'x',revision:1,state:'running'}]});
      await reading;
      assert.equal(replies[0].page.total,1);
      assert.equal(pageRows(replies[0].page,shown.runs)[0].name,'private');
    }
    await checkQueuedInspections(next,key);
    for(const change of [{root:'/other'},{projectId:'other'},{scopeId:'other'}]){
      const foreign=bind('other',{...project,...change});
      foreign.emit(advance(foreign.current,{type:'snapshot',items:{run:['x']}}));
      const before=shown;
      first.refuse('x',readFailure(code));
      assert.equal(shown,before);
    }
  }
}

async function checkRunPages(){
  const {cardFailure}=await import('../src/status.js');
  const {advance,initial,records,runAnnouncement,activityBinding}=await import('../src/activity.js');
  const project={root:'/studio',projectId:'p',scopeId:'s'};
  await checkReconnectedRefusals(project);
  const bound=activityBinding({current:project,binding:'a'});
  assert.equal(activityBinding({current:{...project},binding:'b'}),bound);
  for(const change of [{root:'/other'},{projectId:'other'},{scopeId:'other'}]){
    assert.notEqual(activityBinding({current:{...project,...change},binding:'b'}),bound);
  }
  const {pageQueue,pageFailure,pageRows,nextPosition,beatWanted}=await import('../src/run-pages.js');
  for(const [error,wanted] of [['RUNTIME_SERVICE_BUSY',true],['ATTEMPT_STORE_BUSY',true],['POLICY_DENIED',false]]){
    assert.equal(beatWanted(undefined,true,false,error),wanted);
    assert.equal(beatWanted(undefined,true,true,error),false);
  }
  // L16: only a shown page with an open row reads again on a beat; a hidden window or a settled page does not.
  assert.deepEqual([beatWanted({runs:[{state:'progressing'}]},true,false),beatWanted({runs:[{state:'progressing'}]},true,true),
    beatWanted({runs:[{state:'blocked'}]},false,false),beatWanted({runs:[{state:'accepted'}]},true,false),beatWanted(undefined,true,false),beatWanted({runs:[{state:'accepted'},{state:'unknown'}]},true,false)],[true,false,false,false,false,true]); // REVIEW-14 P2: an unknown row too
  const cursor={scopeId:'s',filter:'attention',section:'open',runId:'x',openSet:'a'.repeat(64),tag:'b'.repeat(64)};
  const row={runId:'x',state:'unknown',attention:true,revision:3,unresolvedEffects:true};
  const page={runs:[row],nextAfter:cursor,total:27};
  await checkBusyRefresh(pageQueue,page);
  const position=nextPosition({after:null,limit:1,trail:[]},page);
  assert.equal(position.after,cursor);
  assert.deepEqual(position.trail,[null]);
  assert.equal('offset' in position,false);
  const answers=[],waiting=[];
  const refresh=pageQueue(result=>answers.push(result));
  const target={query:{filter:'attention'},request:()=>new Promise((resolve,reject)=>waiting.push({resolve,reject}))};
  const first=refresh(target);
  for(let i=0;i<8;i++) await refresh(target);
  assert.equal(waiting.length,1);
  waiting.shift().resolve(page);
  await Promise.resolve();
  assert.equal(answers[0].page,page);
  assert.equal(waiting.length,1);
  await refresh(target);
  waiting.shift().resolve({...page,total:1});
  await Promise.resolve();
  assert.equal(answers[1].page.total,1);
  await refresh(target);
  waiting.shift().reject('POLICY_DENIED');
  await first;
  assert.deepEqual(answers.at(-1),{target,error:'POLICY_DENIED'});
  assert.equal(waiting.length,0);
  const pending=refresh({...target});
  await refresh(null);
  waiting.shift().resolve(page);
  await pending;
  assert.equal(answers.length,3);
  const snap=advance(initial,{type:'snapshot',items:{run:[]},reason:'start'});
  const changed=advance(snap,{type:'change',kind:'worker'});
  assert.equal(changed.pageEpoch,snap.pageEpoch);
  assert.notEqual(changed.generation,snap.generation);
  const other={id:'y',phase:'running',tasks:[]};
  const before={...changed,ids:['x','y'],runs:[{id:'x',phase:'blocked',tasks:[{title:'private'}]},other]};
  const denied=advance(before,{type:'runDenied',id:'x'});
  assert.notEqual(denied.pageEpoch,before.pageEpoch);
  assert.equal(denied.generation,before.generation);
  assert.equal(denied.live,true);
  assert.deepEqual(denied.runs.find(run=>run.id==='x'),
    {id:'x',denied:true,deniedAt:denied.pageEpoch,denialKey:'desktop.list.denied',phase:'unknown',tasks:[]});
  assert.deepEqual(records(denied,[{kind:'work',phase:'admitted',runId:'x'}]).runs.map(run=>run.id),['y']);
  assert.deepEqual(runAnnouncement(before.runs,denied.runs,new Set(['x']),key=>key),{alert:'desktop.list.denied'});
  assert.equal(runAnnouncement(denied.runs,denied.runs,new Set(['x']),key=>key),null);
  const heartbeat=advance(denied,{type:'heartbeat'});
  assert.equal(heartbeat.pageEpoch,denied.pageEpoch);
  assert.equal(heartbeat.generation,denied.generation);
  assert.equal(advance(heartbeat,{type:'heartbeat'}).beat,(heartbeat.beat??0)+1); // L16: a beat, never a new generation
  const second=advance(heartbeat,{type:'runDenied',id:'y'});
  assert.notEqual(second.pageEpoch,denied.pageEpoch);
  assert.notEqual(advance(second,{type:'resumed'}).pageEpoch,second.pageEpoch);
  const local=[{kind:'work',phase:'admitted',runId:'x'}];
  for(const error of ['LOCAL_RUNTIME_TRANSPORT','denied']){
    const closed=advance(before,{type:'disconnected',error});
    const refused=advance(closed,{type:'runDenied',id:'x'});
    assert.equal(refused.live,false);
    assert.equal(refused.error,error);
    assert.equal(refused.runs.find(run=>run.id==='x').denied,true);
    const gap=advance(refused,{type:'snapshot',reason:'gap',items:{run:['x','y']}});
    assert.deepEqual(records(gap,local).runs.map(run=>run.id),['y']);
    assert.equal(gap.runs.find(run=>run.id==='x').denied,true);
    assert.equal(gap.runs.some(run=>run.id==='y'),false);
    const partial=advance(gap,{type:'read',generation:gap.generation,runs:[other]});
    const resumed=advance(partial,{type:'resumed'});
    const busy=advance(resumed,{type:'read',generation:resumed.generation,runs:[{id:'x',phase:'unknown',tasks:[]}]});
    assert.deepEqual(records(busy,local).runs.map(run=>run.id),['y']);
    assert.equal(advance(busy,{type:'read',generation:gap.generation,runs:before.runs}),busy);
    const fresh=advance(busy,{type:'read',generation:busy.generation,runs:[{id:'x',inspectionEpoch:busy.pageEpoch,revision:5,phase:'running',tasks:[]}]});
    assert.deepEqual(records(fresh,local).runs.map(run=>run.id),['x','y']);
  }
  // A cached row has no new inspection, even when published by a later group.
  const cached=advance(denied,{...denied,type:'read',runs:before.runs});
  assert.deepEqual(records(cached,local).runs.map(run=>run.id),['y']);
  const omitted=advance(second,{type:'snapshot',reason:'gap',items:{run:[]}});
  assert.deepEqual(records(advance(omitted,{type:'change',kind:'run',id:'y'}),local).runs,[]);
  const late=advance(denied,{...before,type:'read',runs:denied.runs});
  assert.equal(late.pageEpoch,denied.pageEpoch);
  const stale=advance(denied,{...before,type:'read'});
  assert.deepEqual(records(stale,local).runs.map(run=>run.id),['y']);
  const gated=advance(before,{type:'runDenied',id:'x',denialKey:'desktop.list.approvalUnsupported'});
  assert.deepEqual(runAnnouncement(before.runs,gated.runs,null,key=>key),{alert:'desktop.list.approvalUnsupported'});
  const unavailable=advance(denied,{type:'read',generation:denied.generation,runs:[{id:'x',phase:'unknown',tasks:[]},other]});
  assert.deepEqual(records(unavailable,[]).runs.map(run=>run.id),['y']);
  const restored=advance(unavailable,{type:'read',generation:denied.generation,runs:[{id:'x',inspectionEpoch:unavailable.pageEpoch,revision:4,phase:'running',tasks:[]},other]});
  assert.deepEqual(records(restored,[]).runs.map(run=>run.id),['x','y']);
  for(const event of [{type:'disconnected',error:'denied'},{type:'resumed'},{type:'snapshot',items:{run:[]}}])
    assert.notEqual(advance(changed,event).pageEpoch,changed.pageEpoch);
  const staleDetail={id:'x',revision:2,tasks:[{title:'old'}]};
  assert.deepEqual(pageRows(page,[staleDetail]),[{...row,id:'x',kind:'run',status:'unknown',name:'x',label:'unknown',worker:null}]);
  assert.equal(pageRows(page,[{...staleDetail,revision:3}])[0].name,'old');
  // REVIEW-12 #2, D8-R2 1.5: the row shows the loaded detail's label (this or a newer revision); the list state stays for the filter.
  assert.deepEqual(pageRows(page,[{id:'x',revision:3,phase:'completed',tasks:[{phase:'accepted',delivery:'awaiting-delivery'}]}])[0],
    {...row,id:'x',kind:'run',status:'unknown',name:'x',label:'deliveryPending',worker:null});
  assert.deepEqual([pageRows(page,[{id:'x',revision:4,phase:'running',tasks:[]}])[0].label,pageRows({runs:[{...row,state:'accepted'}]},[])[0].label],['progressing','executed']);
  // REVIEW-13/14 P2: the phase never claims a worker; an unknown blocker says only "not observed", whatever the detail holds (no
  // observation, several tasks, an attempt without a grant), since no finer cause can be verified from the list.
  const blind={runs:[{...row,blocker:'unknown'}]},at=(rows,tasks=[])=>({id:'x',revision:3,phase:'running',tasks,...rows&&{observation:{rows}}});
  assert.deepEqual([pageRows(blind,[]),pageRows(blind,[at(undefined)]),pageRows(blind,[at([],[{id:'a'},{id:'b'}])]),pageRows(blind,[at([{current:true,grantedAtMs:null,identity:{taskId:'a'}}],[{id:'a'},{id:'b'}])]),
    pageRows({runs:[{...row,blocker:'worker-silent'}]},[at([])])].map(([r])=>[r.label,r.worker]),
    [['unknown','worker-unobserved'],['progressing','worker-unobserved'],['progressing','worker-unobserved'],['progressing','worker-unobserved'],['progressing',null]]);
  assert.equal(pageRows({runs:[{...row,state:'cancelled'}]},[])[0].unresolvedEffects,true);
  for(const [code,key] of Object.entries({RUN_LIST_LIMIT:'pageLimit',RUN_LIST_CURSOR_INVALID:'invalid',
    RUN_LIST_CURSOR_STALE:'stale',POLICY_DENIED:'denied',UNKNOWN:'readError',ATTEMPT_STORE_VERSION:'ledgerVersion',
    ATTEMPT_STORE_READ_UNAVAILABLE:'storage',MANAGED_FILE_UNSAFE:'unsafeStorage',POLICY_APPROVAL_UNSUPPORTED:'approvalUnsupported',
    INVENTORY_UNAVAILABLE:'inventory',RUNTIME_SERVICE_RESPONSE_LIMIT:'responseLimit',RUNTIME_SERVICE_BUSY:'busy'}))
    assert.equal(pageFailure(code),'desktop.list.'+key);
  for(const locale of ['en','tr']){
    const catalog=JSON.parse(readFileSync(new URL('../../../src/platform/core/i18n/locales/'+locale+'/desktop.json',import.meta.url)));
    assert.match(catalog[pageFailure('POLICY_DENIED')],/\/scope/u);
    assert.match(catalog['desktop.project.changed'],/same project folder|aynı proje klasöründe/u);
    assert.match(catalog['desktop.list.range'],/\{count\}.*\{total\}/u);
    for(const [code,key] of Object.entries({POLICY_DENIED:'list.denied',APPROVAL_DENIED:'list.denied',RUNTIME_SERVICE_BUSY:'plan.busy',
      DESKTOP_APPROVAL_CHANGED:'plan.changed',DESKTOP_APPROVAL_TERMINAL:'plan.terminal',RUNTIME_SERVICE_RESPONSE_LIMIT:'plan.limit',APPROVAL_INTEGRITY:'list.integrity'})){
      assert.equal(cardFailure(code),'desktop.'+key);
      const line=catalog[cardFailure(code)];
      assert.doesNotMatch(line,/\/run/u);
      if(key.startsWith('plan.')) assert.match(line,/\/approvals/u);
      else assert.doesNotMatch(line,/\/approvals/u);
    }
  }
}

test('an unconfirmed cancel keeps the same command and revision locked until its own successful read', async () => {
  const {cancelAnswer,cancelOffer,readSettled}=await import('../src/activity.js');
  const sent={commandId:'desktop-cancel-1',revision:7};
  const unknown='RUNTIME_SERVICE_RESPONSE_LIMIT';
  const step=cancelAnswer(sent,{answer:{unknown}},'read-1');
  assert.deepEqual(step,{...sent,unknown,reading:true,wait:'read-1'});
  assert.equal(cancelOffer(step),'reading');
  const failed=readSettled(step,'read-1',false);
  assert.equal(cancelOffer(failed),'read');
  const ready=readSettled(failed,'read-1',true);
  assert.equal(cancelOffer(ready),'send');
  assert.deepEqual([ready.commandId,ready.revision],[sent.commandId,sent.revision]);
});

test('an oversized cancel read checks only the same Run, preserving uncertainty on stale or unavailable evidence', async () => {
  const {readRunDetail}=await import('../src/run-reads.js');
  const limited={id:'r',phase:'unknown',limited:true,tasks:[]};
  const step={commandId:'desktop-cancel-1',revision:7,unknown:'ATTEMPT_STORE_OUTCOME_UNKNOWN'};
  const calls=[];
  const read=status=>readRunDetail(async (name,args)=>{
    calls.push([name,args]);
    return args.cancellationOnly?status:limited;
  },'r',step);
  const found={id:'r',revision:8,cancelling:true};
  assert.deepEqual(await read(found),{...limited,cancelStatus:found});
  assert.deepEqual(calls,[['run_view',{runId:'r'}],['run_view',{runId:'r',cancellationOnly:true}]]);
  assert.equal((await read({...found,cancelling:false})).cancelStatus.cancelling,false);
  for(const value of [null,limited,{...found,id:'x'},{...found,revision:6}]) assert.equal(await read(value),limited);
  assert.deepEqual(await read({denied:true}),{denied:true});
});

test('a delivery in progress still leaves a different waiting patch visible', async () => {
  const {finished,deliveryKey}=await import('../src/activity.js');
  const task={phase:'accepted',delivery:'awaiting-delivery',receipt:'delivering'};
  assert.equal(deliveryKey(task),'desktop.delivery.receiptActive');
  assert.equal(finished({tasks:[task]}),'executed');
  assert.equal(finished({tasks:[task,{...task,receipt:null}]}),'deliveryPending');
});

test('a refused message never takes a file still being checked for the next draft',()=>{
  const message={id:'m',text:'A',files:[],problem:null};
  let box=compose(emptyBox,{type:'pick',path:'b.txt',id:'1'});
  box=compose(box,{type:'refused',message});
  box=compose(box,{type:'file',path:'b.txt',id:'1',file:{path:'b.txt',bytes:1,total:1}});
  assert.deepEqual([box.draft,box.files.map(file=>file.path),box.held],['',['b.txt'],[message]]);
});
