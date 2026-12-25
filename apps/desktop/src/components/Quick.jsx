import {useEffect,useId,useLayoutEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {Icon,Command} from './index.jsx';

/** A choice of a small list: `menuitemradio` when it has a state, `menuitem` otherwise. A closed row says why beside its name. */
export function Choice({checked,label,note,lang,...props}){
  return <button type="button" tabIndex={-1} role={checked==null?'menuitem':'menuitemradio'} aria-checked={checked??undefined} {...props}>
    <span className="tick">{checked && <Icon name="s"/>}</span><span lang={lang}>{label}{note && <small>{note}</small>}</span></button>;
}

/** The way that stays in the terminal: one line and the exact command. */
export const InTerminal=({children,command,t})=><div className="quickText"><p>{children}</p><Command t={t}>{command}</Command></div>;

/**
 * One small list opened from its own button and placed beside it; the chat stays usable. `menu` lists choose and close at once; the
 * others (`dialog`) hold text, a command or a search field. Escape and an outside press close without a change; Tab goes on from the button.
 */
export function Quick({id,title,caption,short,label,symbol,keys,menu=false,chevron=true,onOpen,disabled,className='',foot,children}){
  const [open,setOpen]=useState(false);
  const [place,setPlace]=useState({});
  const button=useRef(null),box=useRef(null),list=useId();
  const close=back=>{setOpen(false);if(back) button.current?.focus();};
  function toggle(){if(!open) onOpen?.();setOpen(!open);}
  useLayoutEffect(()=>{
    if(!open) return;
    function put(){
      const from=button.current.getBoundingClientRect(),{innerWidth,innerHeight}=globalThis;
      const above=from.top>innerHeight-from.bottom;
      const width=box.current.offsetWidth;
      setPlace({left:Math.max(8,Math.min(from.left,innerWidth-width-8)),maxHeight:(above?from.top:innerHeight-from.bottom)-14,
        ...(above?{bottom:innerHeight-from.top+6}:{top:from.bottom+6})});
    }
    put();
    globalThis.addEventListener('resize',put);
    return ()=>globalThis.removeEventListener('resize',put);
  },[open]);
  useEffect(()=>{
    if(!open) return;
    const node=box.current;
    node.focus();
    const outside=e=>{if(!node.contains(e.target) && !button.current.contains(e.target)) setOpen(false);};
    globalThis.document.addEventListener('pointerdown',outside);
    return ()=>globalThis.document.removeEventListener('pointerdown',outside);
  },[open]);
  // The first focus goes to the chosen row, also when the rows arrive after the list opened; a focus the person moved stays.
  useEffect(()=>{
    const node=box.current;
    if(open && node===globalThis.document.activeElement)
      (node.querySelector('[aria-checked=true]:not(:disabled)')??node.querySelector('input,[role^=menuitem]:not(:disabled)'))?.focus();
  });
  function key(e){
    if(e.nativeEvent.isComposing || e.keyCode===229) return;
    if(e.key==='Escape'){e.preventDefault();e.stopPropagation();close(true);return;}
    if(e.key==='Tab'){
      // Past either end the focus goes back to the button first, so Tab continues in the page's own order.
      const stops=[...box.current.querySelectorAll('button:not(:disabled),input')].filter(el=>el.tabIndex>=0);
      const now=globalThis.document.activeElement;
      if(e.shiftKey?!stops.length||stops.indexOf(now)<1:!stops.length||now===stops.at(-1)) close(true);
      return;
    }
    const rows=[...box.current.querySelectorAll('[role^=menuitem]:not(:disabled)')];
    const at=rows.indexOf(globalThis.document.activeElement);
    const to={ArrowDown:at+1,ArrowUp:at<0?-1:at-1,Home:0,End:-1}[e.key];
    if(to==null || !rows.length || (['Home','End'].includes(e.key) && e.target.matches('input'))) return;
    e.preventDefault();
    rows.at(to%rows.length).focus();
  }
  return <>
    <button type="button" ref={button} id={id} className={'quick '+className} disabled={disabled} aria-haspopup={menu?'menu':'dialog'} aria-expanded={open}
      aria-controls={open?list:undefined} aria-label={label} title={label+(keys?' · Ctrl+Shift+'+keys:'')}
      aria-keyshortcuts={keys?'Control+Shift+'+keys:undefined} onClick={toggle}
      onKeyDown={e=>{if(e.key==='ArrowDown' && !open){e.preventDefault();toggle();}}}>
      {symbol && <Icon name={symbol}/>}
      {caption && <span className="caption">{caption}</span>}{short && <span className="short" aria-hidden="true">{short}</span>}
      {caption && chevron && <Icon name="down"/>}
    </button>
    {open && createPortal(<div className="quickList" ref={box} tabIndex={-1} style={place}
      onKeyDown={key} onClick={e=>{if(e.target.closest('[role^=menuitem]')) close(true);}}>
      <div className="quickTitle"><span>{title}</span>{keys && <kbd>Ctrl+Shift+{keys}</kbd>}</div>
      <div id={list} role={menu?'menu':'dialog'} aria-label={title}>{children}</div>{foot}</div>,globalThis.document.body)}
  </>;
}
