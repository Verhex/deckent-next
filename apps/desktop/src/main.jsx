import { StrictMode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { invoke } from '@tauri-apps/api/core';
import { localeFor, textFor } from './i18n.js';
import { languageAfter, statusFrom, responseLimit, versionMismatch } from './status.js';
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
  const binding=useRef(null);
  const refresh=useCallback(()=>{
    const id=++sequence.current;
    setService(previous=>({...previous,checking:true}));
    void invoke('describe_service').then(answer=>({answer}),error=>({error})).then(async outcome=>{
      if(id!==sequence.current) return;
      setLanguage(last=>languageAfter(last,outcome));
      const next={outcome};
      if(statusFrom(outcome,textFor('en'),'en').state==='running'){
        try {
          const result=await invoke('projects');
          if(id!==sequence.current) return;
          const current=result.projects.find(p=>p.current);
          const key=JSON.stringify([current.projectId,current.root,current.scopeId]);
          if(binding.current && binding.current!==key) next.changed=true;
          else {
            if(current.scopeId) binding.current=key;
            Object.assign(next,{...result,current});
          }
        } catch(error) {
          if(versionMismatch(error)||responseLimit(error)) next.outcome={error};
          else next.failed=true;
        }
      }
      if(id===sequence.current) setService(next);
    });
  },[]);
  useEffect(()=>{refresh();return ()=>{sequence.current++;};},[refresh]);
  const status=service.outcome?statusFrom(service.outcome,t,locale):{state:'checking',text:t('desktop.service.checking')};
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
  return <Shell {...{service,status,refresh,t,locale,update,unsaved,theme:prefs.theme}} />;
}

createRoot(globalThis.document.getElementById('root')).render(<StrictMode><App /></StrictMode>);
