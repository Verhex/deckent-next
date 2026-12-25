import {useEffect,useRef,useState} from 'react';
import {Button,Notice} from './components/index.jsx';
import {Choice,InTerminal,Quick} from './components/Quick.jsx';
import {attachProblem,sameModel} from './chat.js';

/**
 * The chat model of this window's next messages. A choice never changes the project's saved model. At start only the current model is
 * read; the full list is read when it opens.
 */
export function useModels(request,scope,binding){
  const [read,setRead]=useState({});
  const [picked,pick]=useState(null);
  const [off,setOff]=useState(false);
  const last=useRef(0);
  async function load(list){
    const id=++last.current;
    setRead(old=>({...old,loading:true}));
    let next;
    try{next=await request('chat_models',{list});}
    catch(error){next={error:String(error)};}
    if(id===last.current) setRead(old=>({...old,...next,error:next.error,all:list && !next.error || old.all,loading:false}));
  }
  const loader=useRef(load);
  useEffect(()=>{loader.current=load;});
  useEffect(()=>{if(scope && binding) void loader.current(false);},[scope,binding]);
  const current=read.models?.find(model=>sameModel(model.reference,read.current));
  const model=picked??current;
  return {...read,model,current,load,pick,off:!!model?.thinking && off,setOff,
    sent:{model:picked && !sameModel(picked.reference,read.current)?picked.reference:null,thinkingOff:!!model?.thinking && off}};
}

function Files({chat,request,t}){
  const [query,setQuery]=useState('');
  const [found,setFound]=useState(null);
  const [problem,setProblem]=useState(null);
  useEffect(()=>{
    let live=true;
    const timer=globalThis.setTimeout(()=>{
      request('find_files',{query}).then(answer=>{if(live) setFound(answer);},()=>{if(live) setFound({error:true,paths:[]});});
    },120);
    return ()=>{live=false;globalThis.clearTimeout(timer);};
  },[query,request]);
  async function add(path){
    let file;
    try{file=await request('check_file',{path});}catch{file={refused:'read-error'};}
    const why=attachProblem(chat.files,file);
    if(why) setProblem({path,why});
    else {setProblem(null);chat.setFiles([...chat.files,file]);}
  }
  const chosen=new Set(chat.files.map(file=>file.path));
  const paths=found?.paths.filter(path=>!chosen.has(path));
  return <>
    <input type="search" aria-label={t('desktop.attach.search')} placeholder={t('desktop.attach.search')} value={query} onChange={e=>setQuery(e.target.value)}/>
    <div role="status" className="quickText">
      {!found?t('desktop.list.pending'):found.error?t('desktop.attach.unreadable'):!paths.length?t('desktop.attach.none'):found.partial?t('desktop.attach.partial'):null}
      {problem && <Notice tone="e"><bdi>{problem.path}</bdi> · {t('desktop.attach.'+problem.why)}</Notice>}</div>
    <div role="group" aria-label={t('desktop.attach.title')} onClick={e=>e.stopPropagation()}>
      {paths?.map(path=><Choice key={path} label={<bdi>{path}</bdi>} onClick={()=>add(path)}/>)}</div>
  </>;
}

const kib=(bytes,locale)=>(bytes/1024).toLocaleString(locale,{maximumFractionDigits:1});
export function Attached({files,remove,t,locale}){
  if(!files?.length) return null;
  return <ul className="files" aria-label={t('desktop.attach.list')}>{files.map(file=><li key={file.path}>
    <span><bdi>{file.path}</bdi>{file.bytes<file.total && <small>{t('desktop.attach.cut',{sent:kib(file.bytes,locale),total:kib(file.total,locale)})}</small>}</span>
    {remove && <Button className="icon" symbol="close" label={t('desktop.attach.remove',{file:file.path})} onClick={()=>remove(file)}/>}</li>)}</ul>;
}

export function ComposerTools({chat,models,request,enabled,t}){
  const {model}=models;
  const name=model?.name??t(models.loading||models.error?'desktop.model.title':'desktop.model.none');
  const thinking=t(models.off?'desktop.think.off':'desktop.think.on');
  return <>
    <Quick id="attach" className="icon" symbol="plus" title={t('desktop.attach.title')} label={t('desktop.attach.title')} disabled={!enabled||chat.busy}>
      <Files {...{chat,request,t}}/></Quick>
    <Quick id="model" menu keys="M" title={t('desktop.model.title')} caption={name} label={t('desktop.model.title')+' · '+name} disabled={!enabled}
      onOpen={()=>models.load(true)} foot={<>
        <div role="status" className="quickText">{models.loading?t('desktop.list.pending'):models.error?t('desktop.model.unreadable')
          :models.all && !models.models.length?t('desktop.model.notConnected'):models.partial?t('desktop.model.partial'):null}</div>
        <InTerminal t={t} command="/provider">{t('desktop.model.connect')}</InTerminal></>}>
      {models.all && models.models.map(row=><Choice key={JSON.stringify(row.reference)} checked={sameModel(row.reference,model?.reference)}
        label={row.name} note={row.provider+(sameModel(row.reference,models.current?.reference)?' · '+t('desktop.model.project'):'')}
        onClick={()=>models.pick(row)}/>)}
    </Quick>
    {model?.thinking && <Quick id="thinking" menu keys="D" title={t('desktop.think.title')} caption={thinking} label={t('desktop.think.title')+' · '+thinking} disabled={!enabled}>
      <Choice checked={!models.off} label={t('desktop.think.on')} note={t('desktop.think.onNote')} onClick={()=>models.setOff(false)}/>
      <Choice checked={models.off} label={t('desktop.think.off')} note={t('desktop.think.offNote')} onClick={()=>models.setOff(true)}/></Quick>}
    <Quick id="mode" keys="P" symbol="lock" title={t('desktop.mode.title')} caption={t('desktop.mode.caption')} label={t('desktop.mode.title')+' · '+t('desktop.mode.unread')}>
      <InTerminal t={t} command="/mode">{t('desktop.mode.terminal')}</InTerminal></Quick>
  </>;
}
