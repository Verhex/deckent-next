import { useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react';
import { proposalCommandId, proposalCommandSeed, turnWorkEvidence } from '@deckent/desktop';
import { Channel, invoke } from '@tauri-apps/api/core';
import { Button, Command, Icon, Notice } from './components/index.jsx';
import {modelMissing,reasonKey,reasonCommand,workerCount} from './activity.js';
import { append, blocked, compose, emptyBox, guidance, settleSteers, turnError } from './chat.js';
import { Attached, ComposerTools } from './Composer.jsx';
import {FAILURES,cardFailure,responseLimit,versionMismatch} from './status.js';
import { Reply } from './Reply.jsx';
import { RunRow } from './Work.jsx';

export function useChat(scope,announce,t,request,models){
  const [rows,setRows]=useState([]);
  const [box,change]=useReducer(compose,emptyBox);
  const {draft,files}=box;
  const setDraft=next=>change({type:'draft',draft:next});
  const [steers,setSteers]=useState([]);
  const [busy,setBusy]=useState(false);
  const [stopping,setStopping]=useState(false);
  const [stopError,setStopError]=useState(false);
  const active=useRef(null),seq=useRef(0);
  async function send(){
    const text=draft.trim();
    if(!text || !scope || active.current || blocked(box,false)) return;
    const channel=new Channel();
    // The key ties a message added later to this turn and no other.
    const turn={channel,request,key:globalThis.crypto.randomUUID()};
    const work=turnWorkEvidence();
    let turnId;
    const lost=async done=>{
      if(!work.possible) return done;
      const ids=await Promise.all(work.calls.map(async call=>{
        const bytes=new TextEncoder().encode(proposalCommandSeed(scope,turnId,call));
        const digest=await crypto.subtle.digest('SHA-256',bytes);
        return proposalCommandId(Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join(''));
      })).catch(()=>[]);
      if(!ids.length) return {...done,note:t('desktop.chat.unknown')};
      const command=ids.join(', ');
      const check=t('desktop.chat.checkWork',{command});
      return {...done,note:check};
    };
    active.current=turn;
    setBusy(true);
    change({type:'sent'});
    setStopError(false);
    announce({});
    function push(events){
      const batch=events.map(event=>({...event,id:++seq.current}));
      setRows(previous=>batch.reduce(append,previous));
    }
    push([{kind:'user',text,files}]);
    channel.onmessage=({receipt,events})=>{
      if(active.current===turn){
        for(const e of events){
          if(e.turnId) turnId=e.turnId;
          work.observe(e);
          if(e.kind==='message' && e.steerId) setSteers(old=>old.filter(row=>row.id!==e.steerId));
          if(e.kind==='approval.requested') announce({alert:t('desktop.chat.approval-required')+(e.summary?' · '+e.summary:'')});
          if(e.kind==='approval.settled') announce({status:t('desktop.chat.'+e.outcome)});
        }
        push(events);
      }
      void invoke('acknowledge',{receipt}).catch(()=>{if(active.current===turn) announce({alert:t('desktop.chat.unknown')});});
    };
    try {
      const done=await request('chat_turn',{message:{text,files:files.map(file=>file.path),...models.sent},turn:turn.key,channel});
      push([done]);
      setSteers(old=>settleSteers(old,done));
      announce({status:t('desktop.chat.ended',{result:finishText(done,t)})});
    } catch(reason){
      setSteers(old=>settleSteers(old,{}));
      if(['DESKTOP_PROJECT_CHANGED','DESKTOP_ATTACHMENT_REFUSED'].includes(reason)){
        // Nothing was sent: the message comes back with its own files, beside a newer draft if there is one.
        setRows(rows);
        // A changed project is already said by the band.
        const problem=reason==='DESKTOP_ATTACHMENT_REFUSED'?'desktop.attach.refused':null;
        change({type:'refused',message:{id:turn.key,text:draft,files,problem}});
        if(problem) announce({alert:t(problem)});
        return;
      }
      const code=String(reason);
      const failure=/^[A-Z][A-Z0-9_]{0,127}$/u.test(code)&&code!=='DESKTOP_TURN_UNKNOWN'?code:null;
      const done=await lost({kind:'done',finish:'unknown',failure});
      push([done]);
      announce({alert:finishText(done,t)});
    } finally {
      active.current=null;
      setBusy(false);
      setStopping(false);
      setStopError(false);
    }
  }
  async function steer(){
    const text=draft.trim(),turn=active.current;
    if(!text || !turn || turn.stopping || blocked(box,true)) return;
    const id=globalThis.crypto.randomUUID();
    change({type:'steered'});
    setSteers(old=>[...old,{id,text,state:'queued'}]);
    let state;
    // An unconfirmed answer stays queued here: the turn's own result names the line.
    try{state=await turn.request('steer_turn',{turn:turn.key,id,text});}catch{return;}
    if(state!=='queued') setSteers(old=>old.map(row=>row.id===id?{...row,state:'returned',full:state==='full'}:row));
  }
  function takeBack(row){
    setSteers(old=>old.filter(other=>other!==row));
    change({type:'returned',message:{id:row.id,text:row.text,files:[],problem:null}});
  }
  async function stop(){
    const turn=active.current;
    if(!turn || turn.stopping) return;
    turn.stopping=true;
    setStopping(true);
    try { if(await turn.request('cancel_turn')==='cancelling') return; } catch { /* No confirmed cancellation. */ }
    if(active.current===turn){
      setStopError(true);setStopping(false);turn.stopping=false;
      announce({alert:t('desktop.chat.stopFailed')});
    }
  }
  async function attach(path){
    const id=globalThis.crypto.randomUUID();
    change({type:'pick',path,id});
    let file;
    try{file=await request('check_file',{path});}catch{file={refused:'read-error'};}
    change({type:'file',path,id,file});
  }
  const restore=row=>change({type:'restore',id:row.id,as:globalThis.crypto.randomUUID()});
  const detach=file=>change({type:'unfile',path:file.path});
  const dismiss=row=>change({type:'dismiss',path:row.path});
  return {...box,rows,setDraft,attach,detach,dismiss,restore,blocked:blocked(box,busy),settling:!!blocked(box,false),steers,steer,takeBack,busy,send,stopping,stop,stopError};
}

function finishText(row,t){
  if(row.finish==='error') return turnError(row,t);
  if(responseLimit(row.failure)) return t('desktop.chat.unknown')+' '+t('desktop.service.limit');
  if(versionMismatch(row.failure)) return t(FAILURES[row.failure]);
  if(row.failure==='RUNTIME_SERVICE_GLOBAL_FOLDER_MISMATCH') return t('desktop.service.globalFolder');
  if(modelMissing(row.failure)) return t('desktop.model.notConnected');
  const key=reasonKey(row.failure);
  if(key && row.failure.startsWith('WORKER_MODEL_')) return t(key);
  return row.failure?t('desktop.chat.failed',{code:row.failure}):t('desktop.chat.'+(row.finish==='stop'?'stopResult':row.finish));
}

function workerCommand(row,t){
  const command=(row.failure?.startsWith('WORKER_MODEL_')||modelMissing(row.failure)) && reasonCommand(row.failure);
  return command && <Command t={t}>{command}</Command>;
}

function Approval({row,t,locale,pending}){
  const {approvalId,revision,outcome,view,cardError}=row;
  const plan=row.plan||view?.tasks;
  return <section className="approval sheet">
    <div className="planTop"><Icon name={plan?'plan':'tool'}/><strong>{t(plan?'desktop.plan.title':'desktop.chat.tool')}</strong></div>
    {row.summary && <p className="planSummary">{row.summary}</p>}
    {view?.tasks && <ol className="steps">{view.tasks.map((task,i)=><li key={task.id}>
      <span aria-hidden="true" className="number">{i+1}</span>
      <div><strong>{task.title}</strong>
        <p>{t('desktop.plan.criteria',{criteria:task.acceptance||task.criteria.join(', ')||t('desktop.run.unknown')})}</p>
        {/* D8 F9: only an S8 agent seal names the worker here; a core assignment is in the card's own summary, never "Unknown". */}
        {task.worker && <small>{t('desktop.plan.worker',{worker:task.worker})}</small>}</div>
    </li>)}</ol>}
    <details><summary>{t('desktop.plan.details')}</summary>
      {view?.preview && <pre>{view.preview}</pre>}
      <Command short="approval" t={t}>{approvalId}</Command>
      <p>{t('desktop.run.revision',{revision})}</p>
      <p>{t('desktop.plan.deadline',{time:new Date(row.expiresAt).toLocaleString(locale)})}</p>
    </details>
    <div className="planFoot">
      <Notice tone={cardError&&!outcome?'u':!outcome?'a':outcome==='allow'?'s':outcome==='unsettled'?'u':'e'}>
        {outcome?t('desktop.chat.'+outcome):cardError?t(cardFailure(cardError)):guidance(row.requiredAssurance??view?.assurance,t)}
      </Notice>
    </div>
    {outcome==='expired' && <small>{t('desktop.plan.expired')}</small>}
    {!outcome && !cardError && <><small className="pending-count">{pending!=null
      ?t('desktop.plan.open',{count:pending}):t('desktop.plan.unavailable')}</small><Command t={t}>/approvals</Command></>}
  </section>;
}

function TurnRow({row,t,state,locale,go,pending,observe}){
  if(row.kind==='user') return <article className="userLine" aria-label={t('desktop.chat.you')}>{row.text}<Attached files={row.files} {...{t,locale}}/></article>;
  if(row.kind==='text') return <article className="reply" aria-label={t('desktop.chat.assistant')}><Reply text={row.text}/></article>;
  if(row.kind==='reasoning') return <details><summary>{t('desktop.chat.reasoning')}</summary><pre>{row.text}</pre></details>;
  if(row.kind==='tool.started') return <details className="tool">
    <summary><Icon name={!row.status?'r':row.status==='ok'?'s':row.status==='toolUnknown'?'u':'e'}/> {row.name} · {t('desktop.chat.'+(row.status??'active'))}</summary>
    <code>{row.callId}</code><pre>{[row.target,row.output].filter(Boolean).join('\n')}</pre>
    {row.ms!=null && <small>{t('desktop.chat.duration',row)} · {t('desktop.chat.bytes',{count:row.bytes})}</small>}
    {row.cleanup && <p>{t('desktop.chat.'+row.cleanup)}</p>}
  </details>;
  if(row.kind==='approval.requested') return <Approval {...{row,t,locale,pending}}/>;
  if(row.kind==='work'){
    if(row.phase==='admitted') return <RunRow {...{state,t,go,observe}} id={row.runId}/>;
    return <Notice tone={row.closed?'b':'r'}>{row.closed && t('desktop.run.last')+' · '}{t('desktop.plan.'+row.phase,{attempt:row.attempt,max:row.maxAttempts,
      until:row.untilMs && new Date(row.untilMs).toLocaleTimeString(locale)})}</Notice>;
  }
  if(row.kind==='done') return <Notice tone={row.finish==='unknown'?'u':row.finish==='error'?'e':'n'}>
    {finishText(row,t)}{workerCommand(row,t)}{row.finish!=='error' && row.note && <p>{row.note}</p>}</Notice>;
  return null;
}

export function TurnDetails({rows,t,expanded}){
  const details=rows.filter(r=>r.detail);
  return details.length?details.map(row=><details key={row.id} open={expanded}><summary>{t('desktop.chat.'+row.kind)}</summary>
    {row.kind==='done' && <><p>{finishText(row,t)}</p>{workerCommand(row,t)}</>}
    {row.kind==='compacted' && <p>{t('desktop.chat.replaced',{count:row.replacedMessages})}</p>}
    {row.promptTokens!=null && <p>{t('desktop.chat.input',{count:row.promptTokens})}</p>}
    {row.kind==='usage' && <p>{t('desktop.chat.output',{count:row.completionTokens})}</p>}
    {row.kind==='context' && <p>{t('desktop.chat.'+row.quality)} · {t('desktop.chat.window',{count:row.windowTokens??t('desktop.run.unknown')})}</p>}
  </details>):<p>{t('desktop.chat.empty')}</p>;
}

function Steers({chat,t}){
  return chat.steers.map(row=><div key={row.id} className="steer" role="status">
    <article className="userLine" aria-label={t('desktop.chat.you')}>{row.text}</article>
    {row.state==='queued'?<small>{t('desktop.chat.queued')}</small>:<>
      {row.state==='unknown'?<small>{t('desktop.chat.steerUnknown')}</small>:row.full && <small>{t('desktop.chat.steerFull')}</small>}
      <Button className="link" onClick={()=>chat.takeBack(row)}>{t(row.state==='unknown'?'desktop.chat.toDraft':'desktop.chat.returned')}</Button></>}</div>);
}

// Messages that were not sent while a newer draft was open, each with its own files.
function Held({chat,t,locale}){
  return chat.held.map(row=><div key={row.id} className="steer held" role="status">
    <article className="userLine" aria-label={t('desktop.chat.you')}>{row.text}<Attached files={row.files} {...{t,locale}}/></article>
    <small>{row.problem?t(row.problem):t('desktop.chat.waitingDraft')}</small>
    <Button className="link" disabled={chat.settling} onClick={()=>chat.restore(row)}>{t('desktop.chat.restore')}</Button></div>);
}

export function Chat({chat,models,request,place,t,rows,go,hidden,state,enabled,input,locale,workers,pending,observe}){
  const flow=useRef(null),stick=useRef(true);
  const [latest,setLatest]=useState(false);
  const {busy,stopping,draft,setDraft}=chat;
  useEffect(()=>{
    if(hidden) return;
    const key=e=>{
      const id={M:'model',D:'thinking',P:'mode'}[e.key.toUpperCase()];
      const doc=globalThis.document;
      if(!id || !e.shiftKey || !(e.ctrlKey||e.metaKey) || e.altKey || e.defaultPrevented || doc.querySelector('dialog[open]')) return;
      e.preventDefault();
      doc.getElementById(id)?.click();
    };
    globalThis.addEventListener('keydown',key);
    return ()=>globalThis.removeEventListener('keydown',key);
  },[hidden]);
  function bottom(){
    flow.current.scrollTop=flow.current.scrollHeight;
    stick.current=true;setLatest(false);
  }
  useLayoutEffect(()=>{
    if(!hidden && stick.current) bottom();
    else if(!stick.current) setLatest(true);
  },[rows,chat.steers,chat.held,hidden]);
  useLayoutEffect(()=>{
    if(hidden) return;
    const observer=new globalThis.ResizeObserver(()=>{if(stick.current) bottom();});
    observer.observe(flow.current);
    observer.observe(flow.current.firstElementChild);
    return ()=>observer.disconnect();
  },[hidden]);
  function submit(e){
    e.preventDefault();
    if(!enabled || !draft.trim() || chat.blocked) return;
    stick.current=true;
    if(busy) void chat.steer(); else void chat.send();
  }
  return <section className="chat" hidden={hidden}>
    <section className="flow" ref={flow} tabIndex={0} aria-label={t('desktop.chat.title')} onScroll={e=>{
      const el=e.currentTarget;
      stick.current=el.scrollHeight-el.scrollTop-el.clientHeight<2;
      if(stick.current) setLatest(false);
    }}>
      <div className="column">
        {!rows.length && enabled && <div className="welcome"><h2>{t('desktop.chat.ask')}</h2><p><bdi>{place}</bdi></p></div>}
        {rows.map(row=>(!row.detail||row.kind==='done') && <div data-row={row.id} tabIndex={-1} key={row.id}
          className={row.kind==='user'?'userWrap':''}><TurnRow {...{row,t,locale,state,go,pending,observe}}/></div>)}
        <Held {...{chat,t,locale}}/>
        <Steers {...{chat,t}}/>
        {busy && <Notice tone="r">{t(stopping?'desktop.chat.stopping':'desktop.chat.busy')}</Notice>}
        {chat.stopError && <Notice tone="u">{t('desktop.chat.stopFailed')}</Notice>}
      </div>
    </section>
    {latest && <Button className="latest" symbol="down" onClick={bottom}>{t('desktop.chat.latest')}</Button>}
    <footer className="composer">
      <form className="write" onSubmit={submit}>
        <Attached files={chat.files} remove={chat.detach} {...{t,locale}}/>
        {chat.problem && <Notice tone="e">{t(chat.problem)}</Notice>}
        {chat.refusals.map(row=><div className="refusal" key={row.path}><Notice tone="e"><bdi>{row.path}</bdi> · {t('desktop.attach.'+row.why)}</Notice>
          <Button className="icon" symbol="close" label={t('desktop.attach.dismiss',{file:row.path})} onClick={()=>{chat.dismiss(row);input.current?.focus();}}/></div>)}
        <div role="status" className="blocked">{chat.blocked && <small>{t('desktop.attach.block.'+chat.blocked)}</small>}</div>
        <textarea rows={2} ref={input} value={draft} disabled={!enabled&&!busy} onChange={e=>setDraft(e.target.value)}
          placeholder={t('desktop.chat.placeholder')} aria-label={t('desktop.chat.placeholder')}
          onKeyDown={e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing&&e.keyCode!==229) submit(e);}}/>
        <div className="composeBottom">
          <ComposerTools {...{chat,models,request,enabled,t}}/>
          <span className="sendGroup">
            {/* Not a submit button: during a turn Enter adds to it, and only an idle composer offers to send. */}
            {busy?<>{draft.trim() && <Button id="steer" className="primary" disabled={!enabled||stopping||!!chat.blocked} onClick={submit}>{t('desktop.chat.steer')}</Button>}
              <Button className="outline" symbol="stop" disabled={stopping} onClick={chat.stop}>{t('desktop.chat.stop')}</Button></>:
              <Button type="submit" id="send" className="icon" disabled={!enabled||!draft.trim()||!!chat.blocked} label={t('desktop.chat.send')} symbol="up"/>}
          </span>
        </div>
      </form>
      <div className="meta">
        {(workers!==0 || pending!==0 || state.ids.length>0) && <>
          {workers!==0 && <><Button onClick={e=>go('runs',null,e.currentTarget)}>{workerCount(workers,t,state.workersStale)}</Button>
          <span aria-hidden="true">·</span></>}
          <Button onClick={e=>go('attention',null,e.currentTarget)}>{pending==null?t('desktop.list.mine'):t('desktop.plan.open',{count:pending})}</Button>
        </>}
        <span className="memoryNote">{t('desktop.chat.memory')}</span>
      </div>
    </footer>
  </section>;
}
