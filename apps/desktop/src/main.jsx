import { StrictMode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { invoke } from '@tauri-apps/api/core';
import { localeFor, textFor } from './i18n.js';
import { languageAfter, readProjects, statusFrom, responseLimit, versionMismatch } from './status.js';
import { Shell } from './Shell.jsx';

const storageKey='desktop.appearance.v1';
function appearance() {
  try {
    const raw=globalThis.localStorage.getItem(storageKey);
    if(raw===null) return {theme:'light'};
    const {theme,language}=JSON.parse(raw);
    if(['light','dark'].includes(theme) && ['tr','en'].includes(language)) return {theme,language};
  } catch { /* Storage is optional. */ }
  return {theme:'light',language:'tr'};
}

function App(){
  const [prefs,setPrefs]=useState(appearance);
  const [unsaved,setUnsaved]=useState(false);
  const [language,setLanguage]=useState();
  const locale=localeFor(prefs.language ?? language);
  const t=useMemo(()=>textFor(locale),[locale]);
  const [service,setService]=useState({});
  const sequence=useRef(0);
  // Bind requests to the render that offered the action. The handle identifies
  // the checked location in Rust and cannot route a request to a supplied path.
  const {binding,current}=service;
  const scopeId=current?.scopeId;
  const request=useCallback(async (command,args)=>{
    try { return await invoke(command,{...args,binding,scopeId}); }
    catch(error){
      if(error==='DESKTOP_PROJECT_CHANGED')
        setService(old=>old.binding===binding?{...old,changed:true}:old);
      throw error;
    }
  },[binding,scopeId]);
  const refresh=useCallback((modelTurn,activeBinding)=>{
    const id=++sequence.current;
    setService(previous=>({...previous,checking:true}));
    void invoke('describe_service').then(answer=>({answer}),error=>({error})).then(async outcome=>{
      if(id!==sequence.current) return;
      const next={outcome};
      if(statusFrom(outcome,textFor('en'),'en').state==='running'){
        try {
          const {discovery}=JSON.parse(outcome.answer);
          const result=await readProjects(()=>invoke('projects',{discovery,checkModel:modelTurn!=null,activeBinding}),()=>id===sequence.current);
          Object.assign(next,{...result,checkedTurn:modelTurn,current:result.projects.find(p=>p.current)});
        } catch(error) {
          if(error==='DESKTOP_PROJECT_CHANGED'){
            if(id===sequence.current) setService(old=>({...old,checking:false,changed:true}));
            return;
          }
          if(versionMismatch(error)||responseLimit(error)) next.outcome={error};
          else next.failed=true;
        }
      }
      if(id===sequence.current){
        setLanguage(last=>languageAfter(last,outcome));
        setService(old=>old.current && !next.current?{...old,...next,checking:false,changed:true}:next);
      }
    });
  },[]);
  useEffect(()=>{refresh();return ()=>{sequence.current++;};},[refresh]);
  const status=statusFrom(service.outcome,t,locale,service.checking);
  useLayoutEffect(()=>{
    globalThis.document.documentElement.lang=locale;
    globalThis.document.documentElement.dataset.theme=prefs.theme;
  },[locale,prefs.theme]);
  const update=change=>{
    const next={theme:prefs.theme,language:locale,...change};
    setPrefs(next);
    try { globalThis.localStorage.setItem(storageKey,JSON.stringify(next));setUnsaved(false); }
    catch { setUnsaved(true); }
  };
  return <Shell {...{service,status,refresh,request,t,locale,update,unsaved,theme:prefs.theme}} />;
}

createRoot(globalThis.document.getElementById('root')).render(<StrictMode><App /></StrictMode>);
