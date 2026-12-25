import {useState} from 'react';
import {Button, Command, Empty, Field, Filter, Notice, Row, modifier} from './components/index.jsx';

export const shortcuts={k:'palette',n:'new',b:'sidebar',i:'details',f:'find',',':'settings',1:'attention',2:'runs',3:'chats'};
const slash=['/approvals','/scope','/model','/provider','/mode','/mcp','/policy','/monitor','deckent doctor'];
const matches=(value,query,locale)=>value.toLocaleLowerCase(locale).includes(query.trim().toLocaleLowerCase(locale));

export function Palette({t,locale,kind,go,rows,scope,runs}) {
  const [query,setQuery]=useState('');
  const find=kind==='find';
  const entries=Object.entries(shortcuts).map(([key,action])=>[modifier+key.toUpperCase(),t('desktop.nav.'+action),action]);
  entries.push(['F1',t('desktop.nav.help'),'help']);
  if(kind==='shortcuts') entries.push(['Enter / Shift+Enter',t('desktop.keys.lines')],['Esc',t('desktop.keys.escape')],
    ['F6 / Shift+F6',t('desktop.keys.cycle')],
    ...[['M','model'],['D','think'],['P','mode']].map(([key,name])=>['Ctrl+Shift+'+key,t('desktop.'+name+'.title')]),['↑ ↓',t('desktop.keys.rows')],['/',t('desktop.nav.palette')]);
  else if(!find){
    entries.push(['',t('desktop.nav.shortcuts'),'shortcuts'],['',t('desktop.chat.projects'),'projects'],['',t('desktop.prefs.packages'),'settings']);
    for(const command of slash) entries.push(['',command,'terminal',command]);
  }
  const items=(find?[]:entries).filter(([key,name,action])=>(kind==='shortcuts'||action!=='palette') && matches(key+' '+name,query,locale));
  if(find || (kind==='palette' && query.trim())){
    for(const row of rows) if(['user','text'].includes(row.kind) && matches(row.text,query,locale))
      items.push(['',row.text,'message',row.id]);
    if(!find) for(const run of runs) if(matches('run '+run.id+' '+run.name,query,locale)) items.push(['',run.name,'run',run.id]);
  }
  function navigate(e){
    if(e.nativeEvent.isComposing || e.altKey || !['ArrowDown','ArrowUp','Enter'].includes(e.key)) return;
    const buttons=[...e.currentTarget.querySelectorAll('button')];
    if(!buttons.length) return;
    const i=buttons.indexOf(e.target);
    if(e.key==='Enter'){
      if(i<0){e.preventDefault();buttons[0].click();}
      return;
    }
    e.preventDefault();
    buttons[i<0?0:(i+(e.key==='ArrowDown'?1:-1)+buttons.length)%buttons.length].focus();
  }
  return <div className="stack" onKeyDown={navigate}>
    <Field data-first="" label={t(find?'desktop.nav.find':'desktop.nav.search')} value={query} change={setQuery}/>
    <small>{t('desktop.project.scope')} · {scope ?? t('desktop.run.unknown')}</small>
    <div className="results">{!items.length && <Empty>{t('desktop.list.empty')}</Empty>}
      {items.map(([key,name,action,id])=>kind==='shortcuts'?<div className="tail" key={key}><span>{name}</span><kbd>{key}</kbd></div>:
        <Button className="listBtn" key={action+':'+(id??name)} onClick={()=>go(action,id)}>
          <span>{name}<small>{t(action==='terminal'?'desktop.nav.terminal':'desktop.nav.goto')}</small></span><kbd>{key}</kbd>
        </Button>)}</div>
  </div>;
}

export function Projects({service,locale,t,close}) {
  const [query,setQuery]=useState('');
  const [picked,setPicked]=useState(null);
  const projects=service.projects??[];
  const filtered=projects.filter(p=>matches(p.name+' '+p.root,query,locale));
  return <>
    {projects.length>1 && <Field data-first="" label={t('desktop.project.search')} value={query} change={setQuery}/>}
    {!filtered.length && <Empty>{t(projects.length?'desktop.list.empty':'desktop.chat.unavailable')}</Empty>}
    {filtered.map(p=><Row className="listBtn" key={p.root} symbol="folder" aria-current={p.current||undefined}
      onClick={()=>p.current?close():setPicked(p.root)}>{p.name}<small>{p.root}</small>
      {p.current && <small>{t('desktop.project.current')}</small>}
      {picked===p.root && <small>{t('desktop.project.switch')}</small>}</Row>)}
    {service.hidden>0 && <p>{t('desktop.project.hidden',{count:service.hidden})}</p>}
    <p>{t('desktop.project.add')}</p><Command t={t}>deckent terminal attach</Command>
  </>;
}

export function Settings({t,locale,theme,update,widths,setWidths,unsaved}){
  return <>
    <div className="prefs">
      <Filter id="language" label={t('desktop.prefs.language')} options={['tr','en'].map(lang=>[lang,t('desktop.prefs.'+lang),lang])}
        value={locale} change={language=>update({language})}/>
      <Filter id="theme" label={t('desktop.prefs.theme')} options={['light','dark'].map(id=>[id,t('desktop.prefs.'+id)])}
        value={theme} change={theme=>update({theme})}/>
    </div>
    {unsaved && <Notice tone="a">{t('desktop.prefs.unsaved')}</Notice>}
    <small>{t('desktop.prefs.note')}</small>
    {Object.entries(widths).map(([key,value])=>{
      const [min,max]=key==='side'?[212,320]:[340,490];
      return <label className="field" key={key}>
        <span>{t('desktop.prefs.'+key)} · {value} px</span>
        <input type="range" min={min} max={max} step={1} value={value}
          onChange={e=>setWidths({...widths,[key]:Number(e.target.value)})}
          onKeyDown={e=>{
            if(['ArrowLeft','ArrowRight','ArrowDown','ArrowUp'].includes(e.key)){
              e.preventDefault();
              setWidths({...widths,[key]:Math.max(min,Math.min(max,value+(['ArrowLeft','ArrowDown'].includes(e.key)?-10:10)))});
            }
          }} />
      </label>;
    })}
    <p>{t('desktop.prefs.security')}</p><Command t={t}>deckent policy status --verbose</Command>
    <h3>{t('desktop.prefs.packages')}</h3><p>{t('desktop.prefs.packagesUnknown')}</p>
  </>;
}
