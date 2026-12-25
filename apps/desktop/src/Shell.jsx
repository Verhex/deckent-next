import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Button, Command, Dialog, Icon, Mark, Notice, Row, modifier } from './components/index.jsx';
import { Choice, InTerminal, Quick } from './components/Quick.jsx';
import { Palette, Projects, Settings, shortcuts } from './Palette.jsx';
import { Chat, TurnDetails, useChat } from './Chat.jsx';
import { useModels } from './Composer.jsx';
import { Live, WorkDetails, Notices, useActivity } from './Work.jsx';
import { useRunPage } from './run-pages.js';
import { Lists } from './Lists.jsx';
import {escapeAction,modelBand,modelRetryProblem} from './chat.js';
import { activity, modelMissing, records, runAnnouncement } from './activity.js';
import {indicator,disconnectKey,versionMismatch} from './status.js';

const doc=globalThis.document;
const titleKey={details:'live.title',projects:'chat.projects',service:'service.title',run:'run.detail',card:'plan.card',chat:'chat.title',terminal:'nav.terminal'};
const label=(t,key)=>t('desktop.'+(titleKey[key]??'nav.'+key));
function Brand({toggle,t}){
  return <div className="brand"><Mark/>deckent
    <Button className="icon" symbol="menu" onClick={toggle} label={t('desktop.nav.sidebar')} /></div>;
}
function Sidebar({go,t,projects,project,status,route,rows,attention,locale,pending,toggle}){
  const name=rows[0]?.text??t('desktop.chat.title');
  const count=attention.page?.total,stale=attention.page && attention.error;
  const countLabel=stale?t('desktop.list.lastCount',{count,time:new Date(attention.at).toLocaleTimeString(locale)}):
    count==null?t('desktop.list.unknown'):t('desktop.list.count',{count});
  return <nav className="side" aria-label={t('desktop.nav.list')}>
    <Brand {...{toggle,t}}/>
    <Button id="newNav" symbol="new" onClick={e=>go('new',null,e.currentTarget)}>{label(t,'new')}<kbd>{modifier}N</kbd></Button>
    <Button symbol="search" onClick={e=>go('palette',null,e.currentTarget)}>{label(t,'search')}<kbd>{modifier}K</kbd></Button>
    {['attention','runs'].map(key=><Button key={key} data-route={key} className={'navBtn '+(route===key?'active':'')}
      aria-current={route===key?'page':undefined} symbol={key==='runs'?'runs':'bell'} onClick={e=>go(key,null,e.currentTarget)}>
      {label(t,key)}
      {key==='attention' && <>
        {pending!=null && pending!==0 && <span className="count cardCount a" title={t('desktop.plan.open',{count:pending})}>
          <Icon name="bell"/><span className="sr">{t('desktop.plan.open',{count:pending})}</span><span aria-hidden="true">{pending}</span>
        </span>}
        {(count!==0 || stale) && <span className={'count runCount '+(stale?'b':count==null?'n':'a')} title={countLabel}>
          <span aria-hidden="true">{stale && <Icon name="b"/>}{count??'?'}</span>
          <span className="sr">{countLabel}</span>
        </span>}
      </>}
    </Button>)}
    <div className="recents">
      <h2>{t('desktop.chat.projects')}</h2>
      {project && <Button className="recent scope" title={project.root} symbol="folder" onClick={e=>go('projects',null,e.currentTarget)}><span>{project.name}</span></Button>}
      <Button className={'recent branch '+(route==='chat'?'chosen':'')} aria-current={route==='chat'?'page':undefined}
        title={name} onClick={e=>go('chat',null,e.currentTarget)}><span>{name}</span></Button>
      {projects?.filter(row=>!row.current).map(row=><Button key={row.root} className="recent" title={row.root} symbol="folder"
        onClick={e=>go('projects',null,e.currentTarget)}><span>{row.name}</span></Button>)}
    </div>
    <div className="sideBottom">
      <Button className="service" data-state={status.state} symbol={status.state==='running'?'s':'a'} title={status.text}
        onClick={e=>go('service',null,e.currentTarget)}>
        <span>{t('desktop.service.title')} ·&nbsp;{status.label}</span>
      </Button>
      <Button className="profile" symbol="user" onClick={e=>go('menu',null,e.currentTarget)}>{label(t,'menu')}<Icon name="down"/></Button>
    </div>
  </nav>;
}

// Where the person works, from what the service answered: this computer and its connection, the project, the scope. No organisation part:
// the service does not name one to this window.
function Context({status,service,project,serviceInfo,go,t,titled}){
  const state=status.state==='running'?t('desktop.context.connected'):status.label,name=project?.name;
  const part=name && <Quick id="project" menu className="project" chevron={false} title={t('desktop.context.project')} caption={name} label={t('desktop.context.project')+' · '+name}>
    {service.projects?.map(row=><Choice key={row.root} checked={!!row.current} disabled={!row.current} label={row.name} note={row.current?row.root:t('desktop.project.switch')}/>)}
    <Choice label={t('desktop.chat.projects')} onClick={()=>go('projects')}/></Quick>;
  return <div className="context" role="group" aria-label={t('desktop.context.title')}>
    <Quick id="environment" chevron={false} title={t('desktop.context.environment')} caption={t('desktop.context.here')+' ('+state+')'}
      short={t('desktop.context.short')+(status.state==='running'?' ✓':' ×')} label={t('desktop.context.environment')+' · '+t('desktop.context.here')+' · '+state}>
      <div className="quickText">{serviceInfo}</div></Quick>
    {part && <><span aria-hidden="true">·</span>{titled?<h1 tabIndex={-1}>{part}</h1>:part}</>}
    {project?.scopeId && <><span aria-hidden="true">·</span><Quick id="scope" chevron={false} title={t('desktop.context.scope')} caption={project.scopeId}
      label={t('desktop.context.scope')+' · '+project.scopeId}><InTerminal t={t} command="/scope">{t('desktop.context.scopeTerminal')}</InTerminal></Quick></>}
  </div>;
}

function regions(e){
  const targets=[...doc.querySelectorAll('nav .scope,main h1,main textarea,.detail h2')].filter(el=>el.getClientRects().length&&!el.disabled);
  const index=targets.findIndex(el=>el===e.target || (el.closest('nav,.detail')?.contains(e.target)));
  targets[(index+(e.shiftKey?-1:1)+targets.length)%targets.length]?.focus();
}

function useWork(service,scope,request,route,t,announce){
  const [state,more,observe,reread,readWorkers]=useActivity(scope,request,service);
  const previous=useRef(state);
  useEffect(()=>{
    const last=previous.current;
    previous.current=state;
    if(last.error && state.live) announce({status:t('desktop.run.restored')});
    if(state.runs===last.runs) return;
    // A late refusal must also retire the previous live-region text.
    if(!state.live){announce({});return;}
    const message=runAnnouncement(last.runs,state.runs,state.changedRuns,t);
    if(message) announce(message);
  },[state,t,announce]);
  const denied=state.error==='denied';
  const enabled=scope && !service.checking && !denied && !versionMismatch(state.error) && !service.changed;
  const models=useModels(request,enabled?scope:null,service.binding);
  const chat=useChat(enabled?scope:null,announce,t,request,models);
  const rows=denied||!scope?[]:chat.rows;
  const lists=records(state,rows,t);
  const attention=useRunPage(request,'attention',state,!!enabled,route==='attention');
  const runs=useRunPage(request,'all',state,!!enabled && route==='runs');
  return {state,more,observe,reread,readWorkers,enabled,denied,chat,models,rows,lists,attention,runs};
}

export function Shell(props){
  const {service,status,t,locale,request}=props;
  const [width,setWidth]=useState(globalThis.innerWidth);
  const [widths,setWidths]=useState({side:252,drawer:340});
  const narrow=width<900;
  const [collapsed,collapse]=useState(false);
  const [modal,setModal]=useState(null);
  const [detail,inspect]=useState(null);
  const [pages,setPages]=useState([]);
  const [announcement,announce]=useState({});
  const input=useRef(null),returnTo=useRef(null);
  const page=pages.at(-1),route=page?.kind??'chat';
  const project=service.current, scope=project?.scopeId;
  const {state,more,observe,reread,readWorkers,enabled,denied,chat,models,rows,lists,attention,runs}=useWork(service,scope,request,route,t,announce);
  const pendingFocus=useRef(null);
  const focus=selector=>{pendingFocus.current=selector;};
  function close(){setModal(null);}
  function back(){
    pendingFocus.current=null;
    returnTo.current=page.origin;
    setPages(old=>old.slice(0,-1));
  }
  function go(kind,id,trigger,revision){
    const origin=modal?.origin??trigger??doc.activeElement;
    close();
    if(kind==='sidebar'){
      if(narrow) setModal({kind,origin}); else collapse(!collapsed);
      return;
    }
    if(kind==='new' && (rows.length || chat.draft)) return setModal({kind,origin});
    if(['new','chat','message'].includes(kind)){
      setPages([]);inspect(null);
      focus(kind==='message'?'[data-row="'+id+'"]':'textarea');
    } else if(['runs','attention','chats','settings','shortcuts','help'].includes(kind)){
      inspect(null);
      if(kind!==route) setPages(old=>{
        const previous=old.findIndex(p=>p.kind===kind);
        return previous<0?[...old,{kind,origin}]:old.slice(0,previous+1);
      });
      if(kind===route && !modal && !detail) doc.querySelector('main h1')?.focus();
      else focus('main h1');
    } else if(kind==='details' && route==='details'){
      // Already open as the page: a second live panel would only read the same work twice.
      doc.querySelector('main h1')?.focus();
    } else if(['details','run','card','service'].includes(kind)){
      inspect({kind,id,origin,revision});
    } else setModal({kind,id,origin});
  }
  useEffect(()=>{
    const resize=()=>{setWidth(globalThis.innerWidth);if(globalThis.innerWidth>=900) setModal(m=>m?.kind==='sidebar'?null:m);};
    globalThis.addEventListener('resize',resize);
    return ()=>globalThis.removeEventListener('resize',resize);
  },[]);
  useLayoutEffect(()=>{
    if(pendingFocus.current){
      doc.querySelector(pendingFocus.current)?.focus();
      pendingFocus.current=null;
      return;
    }
    if(returnTo.current){
      const origin=returnTo.current;
      returnTo.current=null;
      if(origin!==doc.body && origin.getClientRects().length && !origin.disabled) origin.focus();
      else doc.querySelector('main h1')?.focus();
      return;
    }
    if(enabled && !page && !detail && !modal && doc.activeElement===doc.body) input.current?.focus();
  },[enabled,pages,detail,modal]);
  useEffect(()=>{
    function key(e){
      if(e.defaultPrevented || e.isComposing || e.keyCode===229 || e.altKey || e.getModifierState('AltGraph')) return;
      const mod=e.ctrlKey||e.metaKey;
      if(e.key==='Escape'){
        e.preventDefault();
        const action=escapeAction(modal||detail,chat.busy,page,e.repeat);
        if(action==='close'){if(modal) close();else inspect(null);}
        if(action==='back') back();
        if(action==='cancel') void chat.stop();
        return;
      }
      if(modal || (detail && width<1200)) return;
      if(e.key==='F6'){e.preventDefault();regions(e);return;}
      const action=mod?shortcuts[e.key.toLowerCase()]:e.key==='F1'?'help':
        e.key==='/' && e.target===input.current && !e.target.value?'palette':null;
      if(action){e.preventDefault();go(action);}
    }
    globalThis.addEventListener('keydown',key);
    return ()=>globalThis.removeEventListener('keydown',key);
  });
  const checking=status.state==='checking';
  const refused=modelBand(rows,modelMissing);
  function refresh(){
    if(refused) announce({});
    props.refresh(refused?.id, !state.error && !service.changed?service.binding:null);
  }
  const serviceStatus=indicator(status,state,t,service.changed);
  const sidebar=<Sidebar status={serviceStatus} pending={enabled?lists.pending:null} projects={service.projects} {...{go,t,project,route,rows,attention,locale}}
    toggle={()=>narrow?close():go('sidebar')}/>;
  // The id belongs to one element: the details drawer's, or the band's while the service is not running.
  const serviceInfo=id=><><p id={id} data-state={serviceStatus.state}>{serviceStatus.text}</p><small>{serviceStatus.detail}</small>
    {status.state!=='running' && status.state!=='checking' && <Button disabled={chat.busy||service.checking} onClick={refresh}>{t('desktop.service.retry')}</Button>}</>;
  function content({kind,id,revision},active=true,expanded=false){
    switch(kind){
      case 'sidebar':return sidebar;
      case 'menu':return ['settings','help','shortcuts'].map(k=><Row key={k} onClick={e=>go(k,null,e.currentTarget)}>{label(t,k)}</Row>);
      case 'new':return <Notice>{t('desktop.chat.newWindow')}</Notice>;
      case 'projects':return <Projects {...{service,t,locale,close}}/>;
      case 'service':return serviceInfo(status.state==='running'?'service-status':undefined);
      case 'terminal':return <Command t={t}>{id}</Command>;
      case 'settings':return <Settings {...props} {...{widths,setWidths}}/>;
      case 'help':return <><p>{t('desktop.chat.readOnly')}</p><p>{t('desktop.chat.inspect')}</p>
        <Command t={t}>deckent doctor</Command><Row onClick={e=>go('shortcuts',null,e.currentTarget)}>{label(t,'shortcuts')}</Row></>;
      case 'details':return <><Live {...{state,rows,t,locale,request,reread,readWorkers,go}} observe={active?observe:undefined}/>
        <h3>{t('desktop.live.turn')}</h3><TurnDetails {...{rows,t,expanded}}/></>;
      case 'run':case 'card':return <WorkDetails {...{kind,id,revision,state,rows,t,locale,request,reread}} observe={active?observe:undefined}/>;
      case 'palette':case 'find':case 'shortcuts':return <Palette {...{t,locale,kind,scope,rows,go}} runs={lists.runs}/>;
      default:return <Lists key={service.binding} source={kind==='attention'?attention:runs} project={project?.name}
        {...{kind,state,lists,locale,t,go,scope,more,announce}}/>;
    }
  }
  const running=status.state==='running';
  const modelProblem=refused && running?modelRetryProblem(refused.id,service):null;
  const problem=checking||service.changed?null:service.failed?'chat.unavailable':project&&!scope?'project.noScope':modelProblem;
  const band=service.changed?serviceStatus.text:problem?t('desktop.'+problem):!running?status.text:null;
  const alert=checking?null:band??(state.error?t(disconnectKey(state)):announcement.alert);
  return <div className="shell" style={{'--nav':widths.side+'px','--inspector':widths.drawer+'px'}}>
    <div className="sr" role="status" aria-atomic="true">{checking?status.text:announcement.status}</div>
    <div className="sr" role="alert" aria-atomic="true">{alert}</div>
    {!narrow && !collapsed && sidebar}
    <main className="main" lang={locale}>
      <header className="bar top">
        {(narrow||collapsed) && <><Mark/><Button className="icon" symbol="menu" label={label(t,'sidebar')} onClick={e=>go('sidebar',null,e.currentTarget)}/></>}
        {page && <Button id="back" symbol="back" onClick={back}>{label(t,'back')}</Button>}
        {(page||!project) && <h1 tabIndex={-1}>{label(t,route)}</h1>}
        <Context status={serviceStatus} serviceInfo={serviceInfo()} titled={!page} {...{service,project,go,t}}/>
        {(narrow||collapsed) && enabled && lists.pending>0 && <Button className="icon a" symbol="bell" label={t('desktop.plan.open',{count:lists.pending})}
          onClick={e=>go('attention',null,e.currentTarget)}/>}
        <Button className="topTool" symbol="cmd" label={label(t,'palette')} onClick={e=>go('palette',null,e.currentTarget)}><span>{label(t,'palette')}</span></Button>
        <Button id="details" className="topTool" symbol="panel" aria-expanded={!!detail} label={label(t,'details')} onClick={e=>detail?inspect(null):go('details',null,e.currentTarget)}>
          <span>{t('desktop.live.short')}</span></Button>
      </header>
      {band && <div className="band">
        <Notice tone={checking?'n':'a'}><span id="service-status" data-code={problem==='model.notConnected'?refused.failure:serviceStatus.code} data-state={serviceStatus.state}>
          {band}</span></Notice>
        {!checking && <Button onClick={refresh} disabled={chat.busy}>{serviceStatus.code==='DESKTOP_PROJECT_CHANGED'&&project?t('desktop.project.reconnect',{name:project.name}):t('desktop.service.retry')}</Button>}</div>}
      {!checking && !service.changed && <Notices {...{state,t}} reconnect={refresh} disabled={service.checking||chat.busy}/>}
      <Chat place={project?.root} {...{chat,models,request,t,go,rows,state,input,locale}} enabled={!!enabled} hidden={!!page||denied||!scope}
        workers={activity(state)} pending={lists.pending} observe={observe} />
      {pages.map((p,i)=><section className="page" hidden={p!==page} key={i+'-'+p.kind}>
        <div className="pageColumn stack">{content(p,p===page,true)}</div></section>)}
    </main>
    {detail && <Dialog className="detail" docked={width>=1200} key={detail.kind+detail.id} origin={detail.origin}
      title={label(t,detail.kind)} t={t} close={()=>inspect(null)}
      expand={()=>{setPages(old=>[...old,detail]);inspect(null);focus('main h1');}}>{content(detail)}</Dialog>}
    {modal && <Dialog className="overlay" key={modal.kind} origin={modal.origin} title={label(t,modal.kind)} {...{close,t}}>
      {content(modal)}</Dialog>}
  </div>;
}
