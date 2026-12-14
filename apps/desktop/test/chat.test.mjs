import { test } from 'node:test';
import assert from 'node:assert/strict';
import { append, escapeAction, blocks, guidance } from '../src/chat.js';

test('deltas join, tools follow their call, decisions replace a single waiting row and details stay separate', () => {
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
  const signed=[{kind:'user'},{kind:'text',text:'a'},{kind:'usage'},{kind:'text',text:'b'},
    {kind:'done'},{kind:'user'},{kind:'text',text:'c'}].reduce(append,[]);
  assert.deepEqual(signed.filter(r=>r.kind==='text').map(r=>r.signature),[true,false,true]);
});
test('markup stays text, incomplete fences are safe and headings and lists keep their roles', () => {
  const parsed=blocks('# Hi\n- One\n- Two\n\n```html\n<script>alert(1)</script>');
  assert.deepEqual(parsed.map(b=>b.type),['heading','list','code']);
  assert.equal(parsed[2].text,'<script>alert(1)</script>');
});
test('planning replaces quota waits by call and preserves the approval and the admitted run', () => {
  const rows = [{kind:'work',phase:'planning',callId:'p'}, {kind:'work',phase:'quota-wait',callId:'p'},
    {kind:'approval.requested',approvalId:'a',callId:'p'}, {kind:'approval.settled',callId:'p',approvalId:'a',outcome:'allow'},
    {kind:'work',phase:'admitted',callId:'p',runId:'r'}].reduce(append,[]);
  assert.equal(rows.length,3);
  assert.equal(rows[0].phase,'quota-wait');
  assert.equal(rows[0].closed,true);
  assert.equal(rows[2].runId,'r');
  assert.equal(rows[1].plan,true);
  assert.equal(rows[1].outcome,'allow');
  const key=k=>k;
  assert.equal(guidance('turn-bound',key),'desktop.chat.turnBound');
  assert.equal(guidance('peer-session',key),'desktop.chat.waiting');
  assert.equal(guidance('organization',key),'desktop.chat.assuranceOther');
  assert.equal(guidance(null,key),'desktop.chat.inspect');
});
test('a gap rebuilds by id, disconnect freezes late reads and a missing worker sample stays unknown', async () => {
  const { advance, initial, activity, records } = await import('../src/activity.js');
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
  const approval={kind:'approval.requested',approvalId:'a',summary:'check'};
  assert.equal(records(sample,[approval]).count,2);
  assert.equal(records(sample,[{...approval,outcome:'deny'}]).count,1);
  assert.equal(records({...sample,cursors:{cards:'a'}},[]).count,'2+');
  assert.equal(records({...sample,truncated:true},[]).count,'2+');
  assert.equal(records({...sample,loading:true,cards:[],runs:[]},[approval]).pending,'1+');
  assert.equal(records(sample,[approval]).pending,1);
  assert.equal(records({...sample,live:false},[approval]).pending,null);
  assert.equal(records({...sample,cards:null},[approval]).pending,null);
  const {runName,phase,reasonKey}=await import('../src/activity.js');
  const run={id:'b'.repeat(64),phase:'running',tasks:[{title:'Update'},{}],progression:{state:'blocked',reason:'POLICY_DENIED'}};
  assert.equal(runName(run,(_,p)=>'+'+p.count+' tasks'),'Update +1 tasks · bbbbbbbb');
  assert.equal(phase(run),'blocked');
  assert.equal(phase({...run,tasks:[{unknown:true,phase:'awaiting-decision'}]}),'effect');
  assert.equal(reasonKey(run.progression.reason),'desktop.reason.policy');
  assert.equal(reasonKey('WORKER_MODEL_NOT_ACTIVE'),'desktop.reason.worker');
  assert.equal(reasonKey('something WORKER_MODEL_NOT_ACTIVE'),null);
  assert.equal(reasonKey('constructor'),null);
  const lazy=records({...initial,live:true,ids:[run.id,'other'],runs:[run],cards:[]},[]);
  assert.equal(lazy.runs.length,2);
  assert.equal(lazy.count,'1+');
  assert.equal(lazy.attention.length,1);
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
  const refresh=changed=>readRuns(cached,visible,changed,read,()=>true);
  await refresh(new Set());
  assert.deepEqual(calls,ids.slice(1,20));
  assert.equal(peak,Math.min(limit,visible.size-1));
  calls.length=0;
  await refresh(new Set());
  assert.deepEqual(calls,[]);
  await refresh(new Set(['1','4000']));
  assert.deepEqual(calls,['1','4000']);
  const late=new Map();
  await readRuns(late,new Set(ids),new Set(),read,()=>false);
  assert.equal(late.size,0);
  assert.equal(records({...sample,readError:true},[]).count,null);
  assert.equal(activity(sample),1);
  assert.equal(activity({...sample,partial:true}),null);
  const denied=advance(sample,{type:'disconnected',error:'denied'});
  assert.deepEqual(denied.runs,[]);
  assert.equal(denied.cards,null);
  assert.equal(activity(denied),null);
});
