import {useCallback,useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import {shellCommand} from '@deckent/desktop';
import {listCount,statusKey,runStates} from './activity.js';
import {Button,Command,Empty,Field,Filter,Icon,Notice,Row} from './components/index.jsx';

import {cardFailure} from './status.js';
import {pageFailure,pageRows} from './run-pages.js';

const keyOf=item=>item.kind+':'+item.id;
const title=(kind,t)=>t(kind==='card'?'desktop.plan.card':kind==='chat'?'desktop.chat.title':'desktop.list.run');
const stateLabel=(item,t)=>item.label??item.status?t(statusKey(item.label??item.status)):'';

// Estimate only unseen rows. Measurements are keyed by record and invalidated on reflow.
export function WindowedRows({items,t,go}){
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
          onFocus={()=>setActive(index)} onClick={e=>go(item.kind,item.id,e.currentTarget,item.revision)}>
          <span><bdi className="entryTitle">{item.name}</bdi>
            <small>{item.kind!=='chat' && item.name!==item.id && <><bdi>{item.id}</bdi> · </>}{title(item.kind,t)}</small></span>
          {item.kind!=='chat' && <span>
            <span className={'runStatus '+((item.label??item.status)==='unknown'?'u':(item.label??item.status)==='failed'?'e':item.attention?'a':'')}>{(item.attention||item.kind==='card'&&item.status!=='approved') && <Icon name="a"/>}{stateLabel(item,t)}</span>
            {item.unresolvedEffects && <strong className="u">{t('desktop.list.effectState')}</strong>}
            {item.worker?<small>{t('desktop.observed.'+item.worker)}</small>
              :item.blocker && item.blocker!=='none' && item.blocker!==item.state && (item.blocker!=='unresolved-effect'||!item.unresolvedEffects) &&
              <small>{t('desktop.blocker.'+item.blocker)}</small>}
          </span>}
        </Row>
      </div>;
    })}
    <div aria-hidden="true" style={{height:offsets.at(-1)-offsets[end]}}/>
  </div>;
}

function Coverage({page,t}){
  const {workers,unreadable}=page;
  return <>
    {workers!=='complete' && <Notice tone="u">{t('desktop.list.workers.'+workers)}</Notice>}
    {Object.values(unreadable).some(Boolean) && <Notice tone="u">{t('desktop.list.unreadable',unreadable)}</Notice>}
  </>;
}

export function Lists({kind,state,lists,locale,t,go,scope,more,announce,source,project}){
  const [query,change]=useState('');
  const [filter,setFilter]=useState('');
  const [type,setType]=useState('');
  const [local,setLocal]=useState('');
  const chats=kind==='chats',attention=kind==='attention';
  const approved=attention && filter==='approved';
  const showCards=attention && type!=='run';
  const showRuns=!chats && type!=='card' && !approved;
  const {page,error,loading,ready,at,pageKey,previous,next,reset,smaller}=source;
  const cards=showCards && ready?(approved?lists.approved:lists.cards):[];
  const runs=showRuns && page?pageRows(page,state.runs):[];
  const all=chats?lists.chats:[...cards,...runs];
  const filtered=!!(query.trim()||filter||type||local);
  const needle=query.trim().toLocaleLowerCase(locale);
  const items=all.filter(item=>(!local||lists.local.has(keyOf(item)))&&
    (!filter||filter===item.status||filter==='effect'&&item.unresolvedEffects)&&
    [item.name,item.id,title(item.kind,t),stateLabel(item,t)].some(text=>text.toLocaleLowerCase(locale).includes(needle)));
  const known=chats || ready && (!showRuns || page) && (!showCards || state.cards);
  const count=known?listCount(items.length,all.length,0,t):t('desktop.list.unknown');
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
  const options=type==='card'?[]:runStates;
  const states=showCards?[...options,'awaiting-decision','approved']:options;
  const pending=showRuns && loading || showCards && ready && !state.cards && !state.cardError;
  const partial=page && (page.workers!=='complete'||Object.values(page.unreadable).some(Boolean));
  const heading=useRef(null),pendingFocus=useRef(null);
  // Capture focus before React detaches a paging group on an automatic refusal.
  const lostFocus=useRef(false);
  const trackPaging=useCallback(node=>()=>{
    if(node.contains(node.ownerDocument.activeElement)) lostFocus.current=true;
  },[]);
  const navigate=move=>event=>{
    pendingFocus.current={origin:event.currentTarget.ownerDocument.activeElement,epoch:state.pageEpoch};
    move();
  };
  useLayoutEffect(()=>{
    const intent=pendingFocus.current,node=heading.current;
    const removed=lostFocus.current;
    lostFocus.current=false;
    if(removed && !intent && node && !node.closest('[hidden]') && node.ownerDocument.activeElement===node.ownerDocument.body)
      node.focus();
    if(!intent) return;
    if(!ready || !showRuns || intent.epoch!==state.pageEpoch || !node || node.closest('[hidden]')){
      pendingFocus.current=null;
      return;
    }
    if(loading) return;
    pendingFocus.current=null;
    const {activeElement,body}=node.ownerDocument;
    if(activeElement===body || activeElement===intent.origin) node.focus();
  },[loading,ready,showRuns,state.pageEpoch,page]);
  const range=page?t('desktop.list.range',{count:runs.length,total:page.total}):null;
  let command=null;
  if(!chats && state.error==='denied') command='/scope';
  else if(!chats && ready && !(showRuns && error)){
    if(!attention && scope) command=shellCommand(['deckent','run','list','--scope',scope]);
    else if(showCards && !state.cardError && cards.length) command='/approvals';
  }
  return <>
    {!chats && <div className="listHeading">
      <div><h2 tabIndex={-1} ref={heading}>{t('desktop.nav.'+kind)}</h2>
        <small>{project}{showRuns && at && <> · {t('desktop.list.observed',{time:new Date(at).toLocaleTimeString(locale),seconds:Math.max(0,Math.floor(((state.last??at)-at)/1000))})}</>}</small>
      </div>
      {showRuns && <strong className="runTotal" role="status">{page?t('desktop.list.total',{count:page.total}):t('desktop.list.unknown')}</strong>}
    </div>}
    <div className="filters">
      <Field label={t(chats?'desktop.nav.search':'desktop.list.searchPage')} value={query} change={change}/>
      {!chats && <>
        <Filter label={t('desktop.list.chatRelation')} options={[any,['chat',t('desktop.chat.title')]]} value={local} change={setLocal}/>
        {attention && <Filter label={t('desktop.list.type')} value={type} change={v=>{setType(v);setFilter('');}}
          options={[any,['card',title('card',t)],['run',title('run',t)]]}/>}
        <Filter label={t('desktop.list.state')} value={filter} change={setFilter}
          options={[any,...states.map(v=>[v,t(statusKey(v))])]}/>
      </>}
      <Button onClick={()=>{change('');setFilter('');setType('');setLocal('');}}>{t('desktop.list.reset')}</Button>
    </div>
    {chats && <small>{t('desktop.chat.readOnly')}</small>}
    {showRuns && page && <Coverage {...{page,t}}/>}
    {showRuns && error && page && <div role="status">
      <Notice tone="b">{t(error==='ATTEMPT_STORE_BUSY'?'desktop.list.refreshLedgerBusy':'desktop.list.refreshBusy')}</Notice>
    </div>}
    {showRuns && error && !page && <div className="state" role="alert" ref={trackPaging}>
      <Notice tone="e">{t(pageFailure(error))}</Notice>
      <Button className="restart" onClick={navigate(reset)}>{t(smaller?'desktop.list.smaller':'desktop.list.restart')}</Button>
    </div>}
    {showCards && ready && state.cardError && <Notice tone="e">{t(cardFailure(state.cardError))}</Notice>}
    {pending && <p role="status">{t('desktop.list.pending')}</p>}
    {(filtered || chats) && known && <small>{count}</small>}
    {!!items.length && <WindowedRows key={JSON.stringify([locale,filter,query,type,local,pageKey])} {...{items,t,go}}/>}
    {!items.length && known && !pending && <Empty>{t(filtered?'desktop.list.empty':attention && !partial && !state.cursors.cards?
      'desktop.list.noAttention':'desktop.list.noRecords')}</Empty>}
    {showRuns && page && <div className="listPaging" ref={trackPaging}>
      <small role="status">{range}</small>
      <Button onClick={navigate(reset)}>{t('desktop.list.restart')}</Button>
      <Button className="prevRuns" symbol="back" disabled={!previous} onClick={navigate(previous)} label={t('desktop.list.previous')}/>
      <Button className="nextRuns" symbol="right" disabled={!next} onClick={navigate(next)} label={t('desktop.list.next')}/>
    </div>}
    {showCards && ready && state.cursors.cards && <Button disabled={state.loading} onClick={more}>{t('desktop.list.moreCards')}</Button>}
    {command && <Command t={t}>{command}</Command>}
  </>;
}
