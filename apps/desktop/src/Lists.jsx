import {useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import {listCount,statusKey,attentionStates,runStates} from './activity.js';
import {Button,Command,Empty,Field,Filter,Notice,Row} from './components/index.jsx';

const keyOf=item=>item.kind+':'+item.id;
const title=(kind,t)=>t(kind==='card'?'desktop.plan.card':kind==='chat'?'desktop.chat.title':'desktop.list.run');
const stateLabel=(item,t)=>item.status?t(statusKey(item.status)):'';

// Estimate only unseen rows. Measurements are keyed by record and invalidated on reflow.
export function WindowedRows({items,t,go,observe}){
  const port=useRef(null),heights=useRef(new Map()),target=useRef(null);
  const [view,setView]=useState({top:0,height:0,width:0});
  const [active,setActive]=useState(0);
  const offsets=useMemo(()=>{
    const positions=[0];
    for(const item of items) positions.push(positions.at(-1)+(heights.current.get(keyOf(item))??50));
    return positions;
  },[items,view]);
  function indexAt(y){
    let lo=0,hi=items.length;
    while(lo+1<hi){
      const mid=(lo+hi)>>1;
      if(offsets[mid]<=y) lo=mid;else hi=mid;
    }
    return lo;
  }
  const first=Math.max(0,indexAt(view.top)-2);
  const end=Math.min(items.length,indexAt(view.top+view.height)+4);
  // Actual intersections exclude overscan, hidden routes and a scrolled-off list.
  const mounted=JSON.stringify(items.slice(first,end).map(keyOf));
  useEffect(()=>{
    if(!observe) return;
    const seen=new Set();
    let release;
    const observer=new globalThis.IntersectionObserver(entries=>{
      for(const {target,isIntersecting} of entries){
        const id=target.dataset.key.slice('run:'.length);
        if(isIntersecting) seen.add(id);else seen.delete(id);
      }
      release?.();
      release=observe(seen);
    });
    port.current.querySelectorAll('[data-key^="run:"]').forEach(el=>observer.observe(el));
    return ()=>{observer.disconnect();release?.();};
  },[mounted,observe]);
  useLayoutEffect(()=>{
    const node=port.current;
    const observer=new globalThis.ResizeObserver(entries=>{
      let changed=false;
      if(node.clientWidth!==view.width){heights.current.clear();changed=true;}
      for(const {target:el} of entries){
        const key=el.dataset.key;
        if(key && heights.current.get(key)!==el.offsetHeight){
          heights.current.set(key,el.offsetHeight);changed=true;
        }
      }
      if(changed || view.height!==node.clientHeight)
        setView({top:node.scrollTop,height:node.clientHeight,width:node.clientWidth});
    });
    observer.observe(node);
    node.querySelectorAll('button').forEach(el=>observer.observe(el));
    return ()=>observer.disconnect();
  },[first,end,view,items]);
  useLayoutEffect(()=>{
    if(target.current===null) return;
    const button=port.current.querySelector('[data-index="'+target.current+'"]');
    if(button){button.focus({preventScroll:true});button.scrollIntoView({block:'nearest'});target.current=null;}
  });
  function keydown(e){
    if(e.altKey||e.isComposing||e.ctrlKey||e.metaKey) return;
    const i=Number(e.target.dataset.index);
    const next={ArrowDown:i+1,ArrowUp:i-1,Home:0,End:items.length-1,PageUp:indexAt(offsets[i]-view.height),PageDown:indexAt(offsets[i]+view.height)}[e.key];
    if(!Number.isFinite(next)) return;
    e.preventDefault();
    const index=Math.max(0,Math.min(items.length-1,next));
    const el=port.current;
    target.current=index;
    setActive(index);
    if(offsets[index]<el.scrollTop || offsets[index+1]>el.scrollTop+el.clientHeight) el.scrollTop=offsets[index];
    setView({...view,top:el.scrollTop});
  }
  return <div className="port" role="list" ref={port} onKeyDown={keydown}
    onScroll={e=>setView({...view,top:e.currentTarget.scrollTop})}>
    <div aria-hidden="true" style={{height:offsets[first]}}/>
    {items.slice(first,end).map((item,i)=>{
      const index=first+i;
      return <div role="listitem" aria-setsize={items.length} aria-posinset={index+1} key={keyOf(item)}>
        <Row className="entry" data-key={keyOf(item)} data-index={index} symbol={item.kind==='card'?'bell':item.kind==='chat'?'chat':'runs'}
          tabIndex={index===(active>=first && active<end?active:first)?0:-1}
          onFocus={()=>setActive(index)} onClick={e=>go(item.kind,item.id,e.currentTarget)}>
          <span><small>{t('desktop.list.type')}</small>{title(item.kind,t)}</span>
          <span><small>{t('desktop.list.name')}</small><bdi className="entryTitle">{item.title??item.name}</bdi>
            {item.suffix && <small>{item.suffix}</small>}</span>
          {item.kind!=='chat' && <span><small>{t('desktop.list.state')}</small>{stateLabel(item,t)||t('desktop.list.unchecked')}</span>}
        </Row>
      </div>;
    })}
    <div aria-hidden="true" style={{height:offsets.at(-1)-offsets[end]}}/>
  </div>;
}

export function Lists({kind,state,lists,locale,t,go,scope,more,announce,observe,active}){
  const [query,change]=useState('');
  const [filter,setFilter]=useState('');
  const [type,setType]=useState('');
  const [local,setLocal]=useState('');
  const chats=kind==='chats';
  // Approved operations are history, outside the Attention and pending totals.
  const approved=kind==='attention' && filter==='approved';
  const all=approved?lists.approved:lists[kind];
  const filtered=!!(query.trim()||filter||type||local);
  // A snapshot gives ids only. Keep unclassified candidates out of the
  // attention count and inspect them only as their rows enter the viewport.
  const [offset,setOffset]=useState(0);
  const checking=kind==='attention' && !approved && type!=='card';
  const matches=item=>(!local||lists.local.has(keyOf(item)))&&(!type||type===item.kind)&&
    [item.name,item.id,title(item.kind,t),stateLabel(item,t)].some(text=>text.toLocaleLowerCase(locale).includes(query.trim().toLocaleLowerCase(locale)));
  const candidates=checking?lists.runs.filter(matches):[];
  const size=Math.max(1,Math.ceil(globalThis.innerHeight/50));
  const unchecked=candidates.slice(offset,offset+size).filter(item=>!item.status);
  const next=candidates.findIndex((item,i)=>!item.status && (i<offset || i>=offset+size));
  useEffect(()=>setOffset(0),[query,local,type]);
  const items=all.filter(item=>matches(item)&&(!filter||filter===item.status));
  const displayed=items.concat(unchecked);
  const count=listCount(items.length,all.length,checking?lists.unread.length:0,t);
  // Announce user filtering once, never a page arriving in the background.
  const latestCount=useRef(count);
  useLayoutEffect(()=>{latestCount.current=count;},[count]);
  const lastFilters=useRef([query,filter,type,local]);
  useEffect(()=>{
    const values=[query,filter,type,local];
    if(values.every((value,i)=>value===lastFilters.current[i])) return;
    lastFilters.current=values;
    const timer=globalThis.setTimeout(()=>announce({status:latestCount.current}),350);
    return ()=>globalThis.clearTimeout(timer);
  },[announce,query,filter,type,local]);
  const any=['',t('desktop.list.all')];
  const partial=Object.values(state.cursors).some(Boolean);
  const waiting=!chats && !state.readAt && !state.error;
  return <>
    <div className="filters">
      <Field label={t('desktop.nav.search')} value={query} change={change}/>
      {!chats && <>
        <Filter label={t('desktop.list.scope')} options={[any,['chat',t('desktop.chat.title')]]} value={local} change={setLocal}/>
        {kind==='attention' && <Filter label={t('desktop.list.type')} value={type} change={setType}
          options={[any,['card',title('card',t)],['run',title('run',t)]]}/>}
        <Filter label={t('desktop.list.state')} value={filter} change={setFilter}
          options={[any,...(kind==='attention'?[...attentionStates,'approved']:runStates).map(v=>[v,t(statusKey(v))])]}/>
      </>}
      <Button onClick={()=>{change('');setFilter('');setType('');setLocal('');}}>{t('desktop.list.reset')}</Button>
    </div>
    {chats?<small>{t('desktop.chat.readOnly')}</small>:<>
      <small>{t('desktop.list.limit')} {t('desktop.list.mine')}</small>
      {state.readAt && <small>{t('desktop.list.observed',{time:new Date(state.readAt).toLocaleString(locale)})}</small>}
      {state.truncated||partial||lists.unread.length?<Notice tone="n">{t('desktop.run.partial')}</Notice>:null}
      {(state.refused || state.error==='denied')?<Notice tone="e">{t('desktop.list.denied')}</Notice>:
        state.readError && <Notice tone="u">{t(state.limited || state.runs.some(run=>run.limited)?'desktop.service.limit':'desktop.list.readError')}</Notice>}
      {!state.live && state.readAt && <strong>{t('desktop.run.last')}</strong>}
    </>}
    {waiting||state.loading && !chats?<p>{t('desktop.list.pending')}</p>:
      <strong>{!chats && (state.readError||!state.readAt)?t('desktop.list.unknown'):count}</strong>}
    {!!displayed.length && <WindowedRows key={JSON.stringify([locale,filter,query,type,local])} items={displayed} {...{t,go}} observe={active?observe:null}/>}
    {!displayed.length && (chats||state.readAt && !state.readError && !state.loading) && <Empty>{t(filtered?'desktop.list.empty':kind==='attention'?'desktop.list.noAttention':'desktop.list.noRecords')}</Empty>}
    {next>=0 && !unchecked.length && <Button disabled={!state.live||state.loading}
      onClick={()=>setOffset(next)}>{t('desktop.list.moreRuns')}</Button>}
    {!chats && partial && <Button disabled={!state.live||state.loading} onClick={more}>{t('desktop.list.more')}</Button>}
    {!chats && scope && <Command t={t}>{kind==='attention'?'/approvals':"deckent run list --scope '"+scope.replaceAll("'","'\\''")+"'"}</Command>}
  </>;
}
