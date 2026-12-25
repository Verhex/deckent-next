// What a person does from the composer and the header, against a real disposable service: attach, choose a model, add to an open turn,
// and see where they work. Screenshots in both languages and themes.
import assert from 'node:assert/strict';
import {readFileSync,unlinkSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {start,stop} from './project.mjs';

function tools(session){
  const run=(fn,...args)=>session.execute(fn,...args);
  const until=(fn,timeout=20000)=>session.waitUntil(()=>run(fn),{timeout,interval:100});
  const click=async css=>(await session.$(css)).click();
  const text=css=>run(css=>globalThis.document.querySelector(css)?.textContent??null,css);
  const chord=key=>run(key=>globalThis.dispatchEvent(new globalThis.KeyboardEvent('keydown',{key,ctrlKey:true,shiftKey:true,cancelable:true})),key);
  const list=()=>run(()=>!!globalThis.document.querySelector('.quickList'));
  const closed=()=>until(()=>!globalThis.document.querySelector('.quickList'));
  const pickFile=name=>run(name=>[...globalThis.document.querySelectorAll('.quickList [role=menuitem]')].find(row=>row.textContent===name)?.click(),name);
  return {run,until,click,text,chord,list,closed,pickFile};
}

export async function composeWalk(site){
  writeFileSync(join(site.project,'.env'),'SECRET=1\n');
  writeFileSync(join(site.project,'big.txt'),'x'.repeat(40000));
  writeFileSync(join(site.project,'gone.txt'),'soon\n');
  writeFileSync(join(site.project,'second.txt'),'second\n');
  writeFileSync(join(site.project,'image.bin'),Buffer.from([0,1,2,255,0]));
  await start(site);
  try{
    await site.windowWalk(site.project,async(session,shot)=>{
      const {run,until,click,text,chord,list,closed}=tools(session);
      // The header names the place from the service's own answer.
      assert.match(await text('#environment'),/This computer \(Connected\)/u);
      assert.equal(await text('h1'),'Compose');
      assert.equal(await text('#scope'),'c');
      await click('#environment');
      assert.ok((await text('.quickList')).includes(site.instance.slice(0,8)));
      await shot('environment');
      await session.keys('Escape');
      await closed();
      assert.equal(await run(()=>globalThis.document.activeElement.id),'environment');

      // The permission mode is not readable on this channel: the command, never a value.
      await chord('P');
      await until(()=>!!globalThis.document.querySelector('.quickList code'));
      assert.equal(await text('.quickList code'),'/mode');
      await shot('mode');
      await session.keys('Escape');
      await closed();

      await session.waitUntil(async()=>/Sonnet/iu.test(await text('#model')??''),{timeout:30000});
      const before=await text('#model');
      await chord('M');
      await until(()=>!!globalThis.document.querySelector('.quickList [aria-checked=true]'),60000);
      const models=await run(()=>[...globalThis.document.querySelectorAll('.quickList [role=menuitemradio]')].map(row=>row.textContent));
      console.log('Models',JSON.stringify(models),'current',before);
      await until(()=>globalThis.document.activeElement?.getAttribute('aria-checked')==='true');
      await shot('model');
      await session.keys('ArrowDown');
      const other=await run(()=>{const row=globalThis.document.activeElement;const name=row.textContent;row.click();return name;});
      await closed();
      const after=await text('#model');
      assert.ok(models.length>1 && after!==before && other.startsWith(after),'another active model was chosen');

      await click('#attach');
      await until(()=>[...globalThis.document.querySelectorAll('.quickList [role=menuitem]')].some(row=>row.textContent==='notes.txt'));
      // Both in one tick: neither check may drop the other's file.
      await run(()=>{for(const name of ['notes.txt','big.txt'])
        [...globalThis.document.querySelectorAll('.quickList [role=menuitem]')].find(row=>row.textContent===name).click();});
      await until(()=>globalThis.document.querySelectorAll('.write .files li').length===2);
      assert.match(await text('.write .files'),/First 32 of 39.1 KB/u);
      await (await session.$('.quickList input')).setValue('.env');
      await wait(1500);
      const offered=await run(()=>[...globalThis.document.querySelectorAll('.quickList [role=menuitem]')].map(row=>row.textContent));
      assert.ok(!offered.includes('.env'),'a protected file is never offered');
      await shot('attach');
      await session.keys('Escape');
      await closed();
      await (await session.$('textarea')).setValue('What do the files say?');
      await click('#send');
      await until(()=>!!globalThis.document.querySelector('#send') && !!globalThis.document.querySelector('.reply'),60000);
      assert.equal(await run(()=>globalThis.document.querySelectorAll('.userLine .files li').length),2);
      await shot('attached');

      await (await session.$('textarea')).setValue('SLOW question');
      await click('#send');
      await until(()=>!globalThis.document.querySelector('#send'));
      await wait(1500);
      await (await session.$('textarea')).setValue('Also name the file');
      await shot('steer-ready');
      await click('#steer');
      await until(()=>!!globalThis.document.querySelector('.steer'));
      await shot('steer-queued');
      await until(()=>!!globalThis.document.querySelector('#send'),90000);
      const lines=await run(()=>[...globalThis.document.querySelectorAll('.userLine')].map(row=>row.textContent));
      const back=await text('.steer');
      console.log('After the turn',JSON.stringify({lines,back}));
      assert.ok(lines.includes('Also name the file'),'the added message is still on screen');
      await shot('steer-after');
      if(back){
        await click('.steer .link');
        await until(()=>globalThis.document.querySelector('textarea').value==='Also name the file');
      }
      assert.equal(await list(),false);

      await draftWalk(site,session,shot);
      await appearanceWalk(session,shot);
      console.log('Composer, header and lists verified');
    });
    const seen=readFileSync(join(site.project,'notes.txt'),'utf8');
    assert.equal(seen,'first line\n');
  }finally{await stop(site);}
}

// The live panel: what the worker reports, its model and usage, and the cancel in place.
export async function liveWalk(session,shot){
  await (await session.$('#details')).click();
  await session.waitUntil(()=>session.execute(()=>!!globalThis.document.querySelector('.liveRun .evidence')),{timeout:20000});
  await shot('live');
  const live=await (await session.$('.liveRun')).getText();
  console.log('Live panel',JSON.stringify(live));
  assert.match(live,/Reports: |Has not reported an activity/u);
  assert.match(live,/Tokens|Usage not reported/u);
  const press=label=>session.execute(label=>[...globalThis.document.querySelectorAll('.liveRun .cancel button')].find(row=>row.textContent===label)?.click(),label);
  await press('Cancel this run…');
  await session.waitUntil(()=>session.execute(()=>!!globalThis.document.querySelector('.liveRun [role=alertdialog]')),{timeout:5000});
  await shot('live-cancel');
  await press('Cancel the run');
  await session.waitUntil(()=>session.execute(()=>/Cancellation recorded|Cancelled|shows a cancellation request|No worker is running/u.test(globalThis.document.querySelector('#overlay,dialog[open],.detail')?.textContent)),{timeout:20000});
  await shot('live-cancelled');
  console.log('Run cancelled from the live panel');
  await session.keys('Escape');
}

// No text, file or refusal is lost or sent with another message.
async function draftWalk(site,session,shot){
  const {run,until,click,text,closed,pickFile}=tools(session);
  // A refused file says so in the composer, also with the list closed, and nothing leaves until the person closes the notice.
  const enter=()=>run(()=>globalThis.document.querySelector('textarea').dispatchEvent(new globalThis.KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true})));
  const lineCount=()=>run(()=>globalThis.document.querySelectorAll('.userLine').length);
  await (await session.$('textarea')).setValue('Read the image');
  await click('#attach');
  await until(()=>[...globalThis.document.querySelectorAll('.quickList [role=menuitem]')].some(row=>row.textContent==='image.bin'));
  await pickFile('image.bin');
  await session.keys('Escape');
  await closed();
  await until(()=>!!globalThis.document.querySelector('.write .refusal'));
  const before2=await lineCount();
  await enter();
  await wait(300);
  assert.equal(await lineCount(),before2,'Enter sends nothing while the refusal is open');
  assert.equal(await run(()=>globalThis.document.querySelector('#send').disabled),true);
  await shot('refused-file');
  await click('.refusal button');
  await until(()=>!globalThis.document.querySelector('.write .refusal') && !globalThis.document.querySelector('#send').disabled);

  // A chosen file that goes away stops the message before anything is sent.
  await click('#attach');
  await until(()=>[...globalThis.document.querySelectorAll('.quickList [role=menuitem]')].some(row=>row.textContent==='gone.txt'));
  await pickFile('gone.txt');
  await until(()=>globalThis.document.querySelectorAll('.write .files li').length===1);
  await session.keys('Escape');
  unlinkSync(join(site.project,'gone.txt'));
  const turns=await run(()=>globalThis.document.querySelectorAll('.userLine').length);
  await (await session.$('textarea')).setValue('Read it');
  // The person types on while the file is read again: both texts stay, the file only with its own message.
  await run(()=>{
    const field=globalThis.document.querySelector('textarea');
    globalThis.document.querySelector('#send').click();
    Object.getOwnPropertyDescriptor(globalThis.HTMLTextAreaElement.prototype,'value').set.call(field,'Newer draft');
    field.dispatchEvent(new globalThis.Event('input',{bubbles:true}));
  });
  await until(()=>/nothing was sent/u.test(globalThis.document.querySelector('.held')?.textContent));
  assert.equal(await run(()=>globalThis.document.querySelector('textarea').value),'Newer draft');
  assert.equal(await run(()=>globalThis.document.querySelectorAll('.write .files li').length),0);
  await shot('held');
  await click('.held .link');
  await until(()=>/nothing was sent/u.test(globalThis.document.querySelector('.write .signal')?.textContent));
  assert.match(await text('.held'),/Newer draft/u);
  assert.equal(await run(()=>globalThis.document.querySelector('textarea').value),'Read it');
  assert.equal(await run(()=>globalThis.document.querySelectorAll('.userLine:not(.held *)').length),turns);
  await shot('attach-gone');
  await click('.write .files button');
  await until(()=>!globalThis.document.querySelector('.write .signal,.write .files'));

  // A draft with a file, taken back during a turn, does not join it by button or Enter: text and file stay together.
  await click('#attach');
  await until(()=>[...globalThis.document.querySelectorAll('.quickList [role=menuitem]')].some(row=>row.textContent==='second.txt'));
  await pickFile('second.txt');
  await until(()=>globalThis.document.querySelectorAll('.write .files li').length===1);
  await session.keys('Escape');
  await closed();
  await click('.held .link');
  await until(()=>globalThis.document.querySelector('textarea').value==='Newer draft');
  await (await session.$('textarea')).setValue('SLOW again');
  await click('#send');
  await until(()=>!globalThis.document.querySelector('#send'));
  await click('.held .link');
  await until(()=>globalThis.document.querySelector('textarea').value==='Read it' && globalThis.document.querySelectorAll('.write .files li').length===1);
  const open=await lineCount();
  await enter();
  await wait(300);
  assert.equal(await lineCount(),open,'Enter adds nothing to the open turn');
  assert.equal(await run(()=>globalThis.document.querySelector('#steer').disabled),true);
  assert.match(await text('.write .blocked'),/cannot join the current turn/u);
  assert.equal(await run(()=>globalThis.document.querySelector('textarea').value),'Read it');
  await shot('files-wait');
  await until(()=>globalThis.document.querySelector('#send')?.disabled===false,90000);
  assert.equal(await run(()=>globalThis.document.querySelectorAll('.write .files li').length),1);
  await click('.write .files button');

  // The live panel opened as a page stays the only one.
  await click('#details');
  await click('.detail button[aria-label="Open as page"]');
  await until(()=>!!globalThis.document.querySelector('#back') && !globalThis.document.querySelector('.detail'));
  await click('#details');
  await wait(300);
  assert.equal(await run(()=>!!globalThis.document.querySelector('.detail')),false);
  await click('#back');
}

async function appearanceWalk(session,shot){
  const {run,until,click,chord,closed}=tools(session);
  for(const language of ['tr','en']) for(const theme of ['light','dark']) for(const [width,height] of [[1280,640],[720,640]]){
    await session.setWindowSize(1280,640);
    await wait(300);
    await run(()=>globalThis.dispatchEvent(new globalThis.KeyboardEvent('keydown',{key:',',ctrlKey:true,cancelable:true})));
    await until(()=>!!globalThis.document.getElementById('theme'));
    for(const [id,value] of [['language',language],['theme',theme]]) await run((id,value)=>{
      const field=globalThis.document.getElementById(id);
      Object.getOwnPropertyDescriptor(globalThis.HTMLSelectElement.prototype,'value').set.call(field,value);
      field.dispatchEvent(new globalThis.Event('change',{bubbles:true}));
    },id,value);
    await click('#back');
    await until(()=>globalThis.document.querySelector('textarea')?.getClientRects().length>0);
    await session.setWindowSize(width,height);
    await wait(300);
    assert.equal(await run(()=>globalThis.document.querySelector('.side .service')?.dataset.state??'running'),'running');
    const name=[language,theme,width].join('-');
    await shot(name);
    await chord('M');
    await until(()=>!!globalThis.document.querySelector('.quickList [aria-checked=true]'),60000);
    const box=await run(()=>{
      const {left,right,top,bottom}=globalThis.document.querySelector('.quickList').getBoundingClientRect();
      return left>=0 && top>=0 && right<=globalThis.innerWidth && bottom<=globalThis.innerHeight;});
    assert.ok(box,'the list stays inside the window '+name);
    await shot(name+'-model');
    await session.keys('Escape');
    await closed();
    await click('#details');
    await until(()=>!!globalThis.document.querySelector('.detail h2'));
    await shot(name+'-live');
    await click('.detail header .icon:last-child');
  }
}
