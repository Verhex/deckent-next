import { useId, useLayoutEffect, useRef, useState } from 'react';
const icon={
menu:'M3 4h18v16H3z M9 4v16',panel:'M3 4h18v16H3z M15 4v16',
plus:'M12 5v14 M5 12h14',new:'M12 4H4v16h16v-8 M10 14l1-4 8-8 3 3-8 8z',
search:'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6',
bell:'M5 10a7 7 0 0 1 14 0v4l2 3H3l2-3z M10 20q2 3 4 0',
runs:'M3 6h3m4 0h11M3 12h3m4 0h11M3 18h3m4 0h11',
chat:'M4 4h16v13H9l-5 4z',folder:'M3 6V4h7l2 3h9v13H3z',
down:'M6 9l6 6 6-6',right:'M9 6l6 6-6 6',back:'M20 12H4m7-7-7 7 7 7',
close:'M5 5l14 14M5 19 19 5',up:'M12 20V4M5 11l7-7 7 7',
tune:'M3 7h4m4 0h10M3 17h10m4 0h4M11 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0M17 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
file:'M5 3h9l5 5v13H5z M14 3v6h5M9 13h6M9 17h4',
copy:'M8 8h12v13H8z M4 16V3h11',stop:'M6 6h12v12H6z',
n:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 11v5m0-9v.4',
a:'M12 3 2 20h20z M12 9v4m0 3v.3',s:'M4 12l5 5L20 6',
r:'M3 12h4l3-8 4 16 3-8h4',b:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l4 2',
e:'M8 3h8l5 5v8l-5 5H8l-5-5V8z M9 9l6 6m0-6-6 6',
u:'M12 2 2 12l10 10 10-10z M10 10a2 2 0 1 1 3 2l-1 1m0 3v.1',
lock:'M5 10h14v11H5z M8 10V7a4 4 0 0 1 8 0v3',
tool:'M4 5h16v14H4z M7 9l3 3-3 3 M13 15h4',
plan:'M4 4h16v16H4z M8 9h1m3 0h4m-8 6h1m3 0h4',
expand:'M14 4h6v6m0-6-8 8M10 4H4v16h16v-6',
cmd:'M9 9V6a3 3 0 1 0-3 3h12a3 3 0 1 0-3-3v12a3 3 0 1 0 3-3H6a3 3 0 1 0 3 3z',
user:'M16 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0M4 20q0-6 8-6t8 6',
};

export function Icon({name}) {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path d={icon[name]} /></svg>;
}

/** The one place the product's mark is drawn: beside the name at the top left. */
export const Mark=()=><span className="mark" aria-hidden="true"/>;

export function Button({symbol, label, children, type='button', ...props}) {
  return <button type={type} title={label} aria-label={label} {...props}>
    {symbol && <Icon name={symbol} />}{children}
  </button>;
}

export function Row({children, ...props}) {
  return <Button {...props}><span>{children}</span><Icon name="right" /></Button>;
}

export function Field({label, value, change, ...props}) {
  return <label className="field"><span>{label}</span>
    <input type="search" value={value} onChange={e=>change(e.target.value)}
      onKeyDown={e=>{
        if(e.key==='Escape' && value && !e.nativeEvent.isComposing) {
          e.stopPropagation();
          e.preventDefault();
          if(!e.repeat) change('');
        }
      }} {...props} />
  </label>;
}

export function Filter({label, options, value, change, ...props}) {
  return <label className="field"><span>{label}</span>
    <select {...props} value={value} onChange={e=>change(e.target.value)}>
      {options.map(([id,name,lang])=><option key={id} value={id} lang={lang}>{name}</option>)}
    </select>
  </label>;
}

export function Notice({tone='n', children, className=''}) {
  return <div className={'signal '+tone+' '+className}><Icon name={tone} /><div>{children}</div></div>;
}

export function Empty({children, symbol='search'}) {
  return <div className="empty"><Icon name={symbol} /><p>{children}</p></div>;
}

// The native modal makes the rest of the window inert. A docked inspector stays in the F6 cycle.
export function Dialog({title, close, t, children, docked=false, className='', expand, origin}) {
  const box=useRef(null), heading=useId();
  const Tag=docked?'section':'dialog';
  useLayoutEffect(()=>{
    const node=box.current;
    if(!docked) node.showModal();
    (node.querySelector('[data-first]') ?? node.querySelector('h2')).focus();
    return ()=>{
      if(!docked) node.close();
      if(origin?.isConnected && origin.getClientRects().length) origin.focus();
      else globalThis.document.querySelector('main h1')?.focus();
    };
  },[docked,origin]);
  return <Tag ref={box} aria-labelledby={heading} className={className}
    onCancel={e=>{e.preventDefault();close();}}>
    <header className="bar">
      <h2 id={heading} tabIndex={-1}>{title}</h2>
      {expand && <Button className="icon" symbol="expand" label={t('desktop.nav.expand')} onClick={expand}/>}
      <Button className="icon" symbol="close" label={t('desktop.chat.close')} onClick={close}/>
    </header>
    <div className="scroll stack">{children}</div>
  </Tag>;
}

export const modifier=/Mac/u.test(globalThis.navigator?.platform)?'⌘':'Ctrl+';

export function Command({children,t,short=false}) {
  const code=useRef(null);
  const [feedback,setFeedback]=useState('');
  const [manual,reveal]=useState(false);
  async function copy(){
    try {
      await globalThis.navigator.clipboard.writeText(children);
      setFeedback(t('desktop.nav.copied'));
    } catch {
      if(!code.current) return;
      if(short) reveal(true);
      globalThis.requestAnimationFrame(()=>{if(code.current) globalThis.getSelection().selectAllChildren(code.current);});
      setFeedback(t('desktop.nav.manual',{key:modifier+'C'}));
    }
  }
  return <div>
    <div className="command"><code ref={code}>{short&&!manual?[...children].slice(0,8).join(''):children}</code>
      <Button className="icon" label={short?t(short==='approval'?'desktop.plan.copy':'desktop.attempt.copy',{id:[...children].slice(0,8).join('')}):t('desktop.nav.copy')} symbol="copy" onClick={copy} /></div>
    {feedback && <small role="status">{feedback}</small>}
  </div>;
}
