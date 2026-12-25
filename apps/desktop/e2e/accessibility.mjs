import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {setTimeout as wait} from 'node:timers/promises';

// Executed in WebKitGTK against the installed renderer, without a test route or product state injection.
function measure(){
  const w=globalThis,d=w.document;
  const visible=el=>el.getClientRects().length && !el.closest('[hidden]');
  const all=selector=>[...d.querySelectorAll(selector)].filter(visible);
  const controls=all('button,input,select,textarea,summary');
  const unnamed=controls.filter(el=>!(el.getAttribute('aria-label')||el.labels?.[0]?.innerText.trim()||el.innerText.trim()));
  const clipped=all('main,nav,.detail,.overlay,.scroll,.flow,.write,.sheet,.composer,.bar,.entry,.stack,.reply,.userLine,.band,.command,.column,.page,.sideBottom,.port,.top,.context,.composeBottom')
    .filter(el=>el.clientWidth && el.scrollWidth>el.clientWidth+2).map(el=>el.className);
  const rects=controls.map(el=>el.getBoundingClientRect());
  let overlap=0;
  for(const [i,r] of rects.entries()) for(const s of rects.slice(i+1)){
    if(Math.min(r.right,s.right)>Math.max(r.left,s.left)+.5 && Math.min(r.bottom,s.bottom)>Math.max(r.top,s.top)+.5) overlap++;
  }
  const root=w.getComputedStyle(d.documentElement);
  function lum(role){
    const hex=root.getPropertyValue('--'+role).trim();
    const [r,g,b]=hex.slice(1).match(/../g).map(s=>parseInt(s,16)/255).map(c=>c<=.04045?c/12.92:((c+.055)/1.055)**2.4);
    return .2126*r+.7152*g+.0722*b+.05;
  }
  const ratio=(a,b)=>Math.max(lum(a),lum(b))/Math.min(lum(a),lum(b));
  const backgrounds=['canvas','raised','sheet'];
  const contrast=Math.min(ratio('on','accent'),...['ink','muted','secondary','accent','error','success','unknown','stale','attention','running']
    .flatMap(role=>backgrounds.map(bg=>ratio(role,bg))));
  const boundary=Math.min(...backgrounds.map(bg=>ratio('control',bg)));
  const focus=w.getComputedStyle(d.querySelector('.write'));
  return {width:w.innerWidth,language:d.documentElement.lang,theme:d.documentElement.dataset.theme,
    unnamed:unnamed.length,overlap,clipped,contrast,boundary,focused:d.activeElement===d.querySelector('textarea')&&
      focus.outlineStyle!=='none'&&parseFloat(focus.outlineWidth)>=2 && parseFloat(focus.outlineOffset)>=2,
    fonts:[...d.fonts].filter(font=>font.status==='loaded').map(font=>font.family)};
}

// The virtual display has no window manager: a window has the keyboard only while the pointer is over it. The pointer starts at the
// screen's centre, outside a 320-wide window, so it goes to a point every measured size covers.
export function pointerInside(){
  execFileSync('python3',['-c',`import ctypes
x=ctypes.CDLL('libX11.so.6');x.XOpenDisplay.restype=ctypes.c_void_p;d=ctypes.c_void_p(x.XOpenDisplay(None))
x.XDefaultRootWindow.restype=ctypes.c_ulong;x.XWarpPointer(d,ctypes.c_ulong(0),ctypes.c_ulong(x.XDefaultRootWindow(d)),0,0,0,0,150,20);x.XCloseDisplay(d)`]);
}

export async function checkWindow(session,shot){
  pointerInside();
  const shortcut=key=>session.execute(k=>globalThis.dispatchEvent(new globalThis.KeyboardEvent('keydown',{key:k,ctrlKey:true,cancelable:true})),key);
  const select=async(id,value)=>{
    await session.execute((id,value)=>{
      const el=globalThis.document.getElementById(id);
      el.value=value;el.dispatchEvent(new globalThis.Event('change',{bubbles:true}));
    },id,value);
  };
  const until=fn=>session.waitUntil(()=>session.execute(fn),{timeout:5000});
  const click=async selector=>(await session.$(selector)).click();
  assert.equal(await session.execute(()=>globalThis.document.querySelectorAll('.mark').length),1);
  assert.ok(await session.execute(()=>!globalThis.document.querySelector('.side .count,.meta button')));
  await shortcut('k');
  await until(()=>globalThis.document.activeElement?.matches('dialog[open] input'));
  await session.keys('Escape');
  await until(()=>!globalThis.document.querySelector('dialog[open]'));
  for(const language of ['en','tr']) for(const theme of ['light','dark']){
    await shortcut(',');
    await until(()=>!!globalThis.document.getElementById('theme'));
    await select('language',language);
    await select('theme',theme);
    await click('#back');
    await until(()=>globalThis.document.querySelector('textarea')?.getClientRects().length>0);
    for(const width of [1280,720,320]){
      await session.setWindowSize(width,width===320?568:800);
      await session.execute(()=>globalThis.document.querySelector('textarea').focus());
      await wait(250);
      const result=await session.execute(measure);
      console.log('UI',JSON.stringify(result));
      await shot([language,theme,width].join('-'));
      assert.equal(result.language,language);
      assert.equal(result.theme,theme);
      assert.equal(result.width,width);
      assert.equal(result.unnamed,0);
      assert.equal(result.overlap,0);
      assert.deepEqual(result.clipped,[]);
      assert.ok(result.contrast>=4.5 && result.boundary>=3);
      assert.ok(result.focused);
      assert.ok(result.fonts.some(name=>name.includes('Atkinson')));
    }
  }
  await session.setWindowSize(1280,800);
  await shortcut('2');
  await until(()=>!!globalThis.document.querySelector('.page:not([hidden]) .filters'));
  await shot('runs');
  await shortcut('1');
  await until(()=>globalThis.document.querySelectorAll('.page:not([hidden]) .filters select').length===3);
  await shot('attention');
  const search=await session.$('.page:not([hidden]) input[type=search]');
  await search.setValue('filter');
  const repeat=()=>session.execute(()=>globalThis.document.activeElement.dispatchEvent(
    new globalThis.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true,repeat:true})));
  await repeat();
  assert.equal(await search.getValue(),'filter');
  await session.keys('Escape');
  assert.equal(await search.getValue(),'');
  await repeat();
  assert.equal(await session.execute(()=>globalThis.document.querySelectorAll('.page:not([hidden]) .filters select').length),3);
  await session.keys('Escape');
  await until(()=>globalThis.document.querySelectorAll('.page:not([hidden]) .filters select').length===2);
  await click('#back');
  await until(()=>!globalThis.document.querySelector('.chat').hidden);
  await click('#details');
  await until(()=>!!globalThis.document.querySelector('section.detail h2'));
  assert.ok(await session.execute(()=>globalThis.document.querySelector('section.detail h2').textContent===
    globalThis.document.getElementById('details').getAttribute('aria-label')));
  await click('.detail button[aria-label="Tam sayfada aç"]');
  await until(()=>!!globalThis.document.querySelector('.page:not([hidden]) details'));
  assert.ok(await session.execute(()=>[...globalThis.document.querySelectorAll('.page:not([hidden]) details')].every(el=>el.open)));
  await shot('detail-page');
  await click('#back');
  await until(()=>globalThis.document.activeElement?.id==='details');
}
