// Synthetic person on a disposable installation only. Run from apps/desktop under xvfb-run.
import { checkWindow } from './accessibility.mjs';
import { remote } from 'webdriverio';
import { headlessEnvironment } from '../scripts/headless.mjs';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { registerHooks } from 'node:module';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';
const tests = pathToFileURL(resolve('../../tests') + '/').href;
const hook = registerHooks({resolve(spec, ctx, next) {
  if (ctx.parentURL?.startsWith(tests) && spec.startsWith('.') && spec.endsWith('.js')) return next(spec.slice(0,-3)+'.ts',ctx);
  return next(spec,ctx);
}});
const {openPtySession} = await import(tests+'contracts/support/pty-session.ts');
const {writeFakeAgentCli,nativeAgentRealmAvailable} = await import(tests+'fixtures/native-headless/agent.ts');
const {personEnv} = await import(tests+'contracts/support/person-env.ts');
hook.deregister();
const plan = process.argv[2] === 'plan';
const request = 'Append another line to notes.txt';
const planFrom = `const d = JSON.parse(prompt), kind = d.context.context.kinds[0].kind;
  return JSON.stringify({ graph: { schemaVersion: 4, revision: 1, tasks: [{ id: 'edit', kind, workClass: 'small', dependencies: [], acceptanceCriteria: ['exit'],
    workInput: { schemaVersion: 2, title: 'Append a line to notes.txt', task: d.intent + ' WORKER-NOTES', scope: { paths: ['notes.txt'] }, acceptance: 'notes.txt ends with the requested line.', workClass: 'small' } }],
    criterionDefinitions: [{ id: 'exit', version: 1, description: 'The worker finished', evaluator: { id: 'process-exit', version: 1 }, parameters: { acceptedExitCodes: [0] } }] },
    budgetCeiling: { currency: 'USD', limitMinorUnits: 0 }, requiredPermissions: [] });`;
const tool = process.argv[2] === 'tool';
const compose = process.argv[2] === 'compose';
if (process.argv[2]==='lists') {
  const {listWalk}=await import('./lists.mjs');
  await fixture('Lists',listWalk);
} else if (process.argv[2]==='project') {
  const {projectWalk}=await import('./project.mjs');
  await fixture('A',a=>fixture('B',b=>projectWalk(a,b)));
} else if (process.argv[2]==='compose') {
  const {composeWalk}=await import('./compose.mjs');
  await fixture('Compose',composeWalk);
} else await fixture('C');

async function fixture(label,exercise) {
const root = mkdtempSync(join(tmpdir(),'walk-'));
const bin = join(root,'bin');
mkdirSync(bin);
const env = {PATH:bin+':/usr/bin:/bin', HOME:root, TERM:'xterm-256color'};
const pty = openPtySession(['/usr/bin/tty'],root,env);
assert.equal(await pty.closed,0);
assert.match(pty.text(),/\/dev\/pts\/\d+/);
console.log('PTY verified');
for (const [family,name] of [['claude-code-stream-json','claude'],['codex-jsonl','codex']]) {
  renameSync(await writeFakeAgentCli(root,family,plan ? {turns:[
    {when:'WORKER-NOTES',delayMs:10000,answer:JSON.stringify({schemaVersion:1,summary:'Read notes',changedFiles:[],checks:[],openIssues:['No edit made']}),
      calls:[{name:'read_file',arguments:{path:'notes.txt'}}]},
    {when:request,calls:[{name:'propose_work',arguments:{request}}],planFrom}]} : compose ? {answer:'The files say **first line**.',turns:[{when:'SLOW',delayMs:9000,answer:'Slow answer.'}]} : tool ? {calls:[{name:'run_shell',arguments:{command:"python3 -c 'print(2+2)'"}}],answer:'Calculation ended.'} : {calls:[{name:'read_file',arguments:{path:'notes.txt'}}],answer:'The file contains **first line**.'}),join(bin,name));
}
assert.deepEqual(personEnv(env),env);
console.log('Fixture tools and person environment ready');
assert.equal(await nativeAgentRealmAvailable('chat.mjs','D4'),true,'STOP: isolation unavailable');
console.log('Isolation verified');
const project=join(root,label), global=join(root,'global'), home=join(root,'home');
for(const dir of [home,global,project]) mkdirSync(dir,{mode:0o700});
const cli=resolve('../../dist/composition/core/cli/internal/entry.js');
symlinkSync(cli,join(bin,'deckent'));
symlinkSync(process.execPath,join(bin,'node'));
Object.assign(env,{HOME:home,DECKENT_GLOBAL_HOME:global,NO_COLOR:'1',DECKENT_LANGUAGE:'en',LANG:'C.UTF-8'});
const opts={cwd:project,env:personEnv(env),encoding:'utf8',timeout:30000,stdio:['ignore','pipe','pipe']};
const git=(...args)=>execFileSync('/usr/bin/git',args,opts);
git('init','-q');
writeFileSync(join(project,'notes.txt'),'first line\n');
git('add','notes.txt');
git('-c','user.email=person@example.invalid','-c','user.name=Person','commit','-qm','init');
const open=(...args)=>openPtySession([process.execPath,cli,...args],project,opts.env);
const init=open('init','--here','--yes','--scope','c');
assert.equal(await init.closed,0,'init');
const paths=()=>JSON.parse(execFileSync(process.execPath,[cli,'paths','--json'],opts));
const resource=paths().resources.runtimeSocket;
assert.ok(realpathSync(join(resource,'..')).startsWith(realpathSync(root)+'/'),'STOP: installation path');
const endpoint=join('/tmp','dk-'+process.getuid()+'-'+createHash('sha256').update(resource).digest('hex'),'s');
const guard=()=>assert.ok(paths().runtimeEndpoint===endpoint && paths().resources.runtimeSocket===resource,'STOP: endpoint mismatch');
guard();
assert.ok(!existsSync(endpoint));
console.log('Installation and endpoint verified');
const esc='\x1b',enter='\r',card=(title,key=enter)=>[[title,''],[1200,key]];
const subscription='Use my claude subscription';
const acceptSubscription=[
  ...card(subscription),
  // One PageDown on the 160x50 PTY. Confirm only once the last line is visible.
  ...card(/Approve this verification input for future deliveries\?.*PageUp\/PageDown scroll text/u,esc+'[6~'),
  ...card(/\d+-(\d+)\/\1\b/u),
  ['Verification input saved for future deliveries.',''],
];
async function walk(steps){
 guard();
 const t=open();
 try {
 let mark=0;
 for(const [needle,key] of steps){
 if(typeof needle==='number') await wait(needle);
 else {
 console.log('Waiting for',needle);
 try {await t.waitFor(needle,mark,45000);}catch{throw Error('STOP: missing step, exit '+t.exited());}
 }
 // The save receipt and the next card can arrive in the same redraw.
 if(key){mark=t.mark();await t.type(key);}
 }
 await Promise.race([t.closed,wait(15000,null,{ref:false})]);
 assert.equal(t.exited(),0);
 }finally{await t.close();}
}
try{
await walk([['Choose a profile to preview','\x0f'],[800,enter],...card('Confirm to complete'),...card('Give me these rights'),
 ...card('No chat model is selected yet'),...card('Sign in with Claude · no extra charge ›'),...card('Sign in with its CLI (new sign-in), then connect'),...card("deckent's own login directory"),
 ...card('who besides you may use this login'),...card('Model connected'),...card('for chat (your default)',esc),...((tool || plan) ? card(subscription,esc) : acceptSubscription),...card('Project instructions',esc),[3000,'/exit\r']]);
if(plan){
  // synthetic-person: init --yes leaves AI execution undecided. Only the person's
  // /setup card can grant it here. Both local CLI fixtures stay on the isolated PATH.
  await walk([['Ready','/setup'],[1500,enter],...card('Grant permission and continue'),
    ...card('Model connection',esc),...acceptSubscription,...card(/First Git commit|Project instructions/u,'\x03'),[3000,'/exit\r']]);
}
await walk([['Ready','/model'],[1500,enter],['Claude Sonnet 5.5 (Claude subscription',''],[800,'sonnet'],[1000,enter],['Use as Brain model (this project)',''],[800,enter],['make it my default',''],[800,enter],[3000,'/exit\r']]);
console.log('Model selected');
if(plan){
  guard();
  const doctor=spawnSync(process.execPath,[cli,'doctor','--json'],opts);
  const checks=JSON.parse(doctor.stdout).summary.checks;
  for(const id of ['work.firstWorker','work.workerModels','work.aiExecution']){
    const state=checks.find(check=>check.id===id)?.state;
    console.log('synthetic-person',id,state);
    assert.equal(state,'ok',id);
  }
}
const site={root,project,home,env,opts,cli,endpoint,guard,paths,resource,open,enter};
const windowWalk=(cwd=project,check)=>openWindow(site,cwd,check);
if(exercise){
  guard();
  if(existsSync(endpoint)) execFileSync(process.execPath,[cli,'runtime','shutdown','--force','--reason','Project walk'],opts);
  await exercise({...site,windowWalk});
} else await windowWalk();
}finally{
 guard();
 if(existsSync(endpoint))execFileSync(process.execPath,[cli,'runtime','shutdown','--force','--reason','D4 test end'],opts);
}
}

async function checkService(session,state,label) {
  const service=await session.$('.side .service');
  assert.equal(await service.getAttribute('data-state'),state);
  assert.match(await service.getText(),label);
}
async function openWindow(site,cwd,check) {
  const {guard,env,home,endpoint,resource,root}=site;
  guard();
  const port=Number(process.env.TAURI_WEBDRIVER_PORT ?? 4445);
  const display = headlessEnvironment({ ...env, TAURI_WEBDRIVER_PORT:String(port), DISPLAY:process.env.DISPLAY, XAUTHORITY:process.env.XAUTHORITY,
    XDG_CONFIG_HOME:join(home,'.config'), XDG_CACHE_HOME:join(home,'.cache'), XDG_DATA_HOME:join(home,'.local/share') });
  const binary = join(process.env.CARGO_TARGET_DIR ?? resolve('src-tauri/target'),'debug/deckent-desktop');
  const child = spawn(binary,[],{env:display,cwd,stdio:'inherit'});
  let session;
  try {
    const deadline=Date.now()+60000;
    while (!session && Date.now()<deadline && child.exitCode===null) {
      await wait(250);
      session=await remote({hostname:'127.0.0.1',port,logLevel:'silent',capabilities:{},connectionRetryCount:0,connectionRetryTimeout:60000}).catch(()=>null);
    }
    assert.ok(session);
    const environ=readFileSync('/proc/'+child.pid+'/environ','utf8').split('\0');
    assert.ok(environ.includes('GDK_BACKEND=x11') && !environ.some(key=>key.startsWith('WAYLAND_DISPLAY=')));
    const shot=async name=>{
      const page=await session.execute(()=>globalThis.document.documentElement.outerHTML);
      assert.ok(!page.includes(endpoint) && !page.includes('decisionCapability') && !page.includes(resource));
      await session.saveScreenshot(join(process.env.DECKENT_SHOTS ?? root,name+'.png'));
    };
    try {
      await session.waitUntil(()=>session.execute(()=>globalThis.document.querySelector('textarea')?.disabled===false),{timeout:60000});
      if(check) return await check(session,shot);
      await checkConversation(site,session,shot);
    } catch (e) { await shot('failure'); throw e; }
  } finally {
    await session?.deleteSession().catch(()=>{});
    child.kill('SIGTERM');
    if (child.exitCode===null && child.signalCode===null) await new Promise(resolve=>child.once('exit',resolve));
  }
}

async function checkConversation(site,session,shot) {
      const {open,enter,guard,cli,opts,endpoint}=site;
      if (tool || plan) {
      const terminal=open();
      try {
        const expectStep=async (needle,mark=0)=>{
          try { await terminal.waitFor(needle,mark,30000); }
          catch { console.log(JSON.stringify({none:terminal.flat(mark).includes('No pending approvals'),ready:terminal.flat(mark).includes('Ready'),turnBound:terminal.flat(mark).includes('Only the terminal that started')})); throw Error('Terminal step missing: '+needle); }
        };
        await expectStep('Ready');
        const mark=terminal.mark();
        await terminal.type('/mode');await wait(1500);await terminal.type(enter);
        await expectStep('careful',mark);
        await wait(1500);await terminal.type('careful');await wait(1000);await terminal.type(enter);await wait(3000);
        const editor=await session.$('textarea');
        await editor.setValue(plan ? request : 'Calculate 2 plus 2 using Python');
        await (await session.$('button[type=submit]')).click();
        await session.waitUntil(()=>session.execute(()=>!!globalThis.document.querySelector('.approval,button[type=submit],[role=alert]:not(:empty)')),{timeout:60000});
        if (plan) {
          await session.waitUntil(()=>session.execute(()=>globalThis.document.querySelector('.approval .pending-count')?.textContent.endsWith('· 1') && !!globalThis.document.querySelector('.approval .steps')),{timeout:30000});
          await shot('plan-request');
          const cardText=await (await session.$('.approval')).getText();
          assert.match(cardText,/Append a line to notes.txt/);
          assert.match(cardText,/notes.txt ends with the requested line/);
          assert.doesNotMatch(cardText,/Worker · Unknown/);
          assert.match(cardText,/Pending cards loaded at lookup · 1/);
        } else {
          // The chat event may precede the independently authorized listApprovals page.
          await session.waitUntil(()=>session.execute(()=>{
            const d=globalThis.document;
            return /^1[+]?$/u.test(d.querySelector('.side .cardCount span[aria-hidden]')?.textContent) &&
              /· 1[+]?$/.test(d.querySelector('.approval .pending-count')?.textContent);
          }),{timeout:30000});
          await session.waitUntil(()=>session.execute(()=>globalThis.document.querySelector('.approval .pending-count')?.textContent.endsWith('· 1')),
            {timeout:30000});
          await shot('tool-bound');
          const text=await (await session.$('.approval')).getText();
          assert.match(text,/Tool call/);
          assert.match(text,/This turn started in this window/);
          assert.match(text,/In a separate terminal you can only decline/);
          await session.execute(()=>globalThis.dispatchEvent(new globalThis.KeyboardEvent('keydown',{key:'2',ctrlKey:true,cancelable:true})));
          await session.waitUntil(()=>session.execute(()=>!!globalThis.document.querySelector('#back')),{timeout:5000});
          await session.keys('Escape');
          await session.waitUntil(()=>session.execute(()=>!globalThis.document.querySelector('#back') &&
            !!globalThis.document.querySelector('.approval .pending-count')),{timeout:5000});
        }
        assert.ok(await session.execute(()=>globalThis.document.querySelector('.approval')?.textContent.includes('/approvals') &&
          !globalThis.document.querySelector('.approval button:not(.icon)')));
        const details=await session.$('.approval details summary');
        await details.click();
        assert.ok(await session.execute(()=>{
          const d=globalThis.document, id=d.querySelector('.approval details code')?.textContent;
          return id?.length===8 && d.querySelector('.approval details button')?.getAttribute('aria-label')==='Copy full approval ID · '+id;
        }));
        await shot('approval-id');
        await details.click();
        console.log('Desktop approval requested, short copyable ID verified');
        const at=terminal.mark();
        await terminal.type('/approvals');await wait(1500);await terminal.type(enter);
        await expectStep(plan ? /Plan · tasks|Append a line to notes/ : 'requested by',at);
        console.log('Separate PTY lists pending card');
        await wait(1800);
        const selected=terminal.mark();
        await terminal.type(enter);
        await expectStep(plan ? /Yes, once|Yes unavailable|Only the terminal that started/ : /Only the terminal that started|Interactive terminal|stronger proof/,selected);
        await wait(1800);
        const text=terminal.flat(selected);
        const blocked=text.includes('Only the terminal that started') && text.includes('only deny');
        console.log(JSON.stringify({blocked,turnBound:text.includes('Only the terminal that started'),canOnlyDeny:text.includes('only deny'),tool:text.includes('run_shell'),target:text.includes('python3')}));
        if(plan && !blocked) {
          assert.ok(text.includes('Yes, once') && !text.includes('Yes unavailable'));
          if(text.includes('Yes available at the end')) {
            // A plan longer than the screen: the person reads to the end before yes is accepted.
            const end=terminal.mark();
            await terminal.type('\u001b[F');
            await expectStep(/[-–](\d+)(?:\/| of | \/ )\1(?!\d)/u,end);
            await wait(500);
          }
          await terminal.type('y');
          await session.waitUntil(()=>session.execute(()=>globalThis.document.querySelector('.approval')?.textContent.includes('Approval recorded') && globalThis.document.querySelector('.run.work')?.textContent.includes('Work admitted')),{timeout:60000});
          await shot('plan-approved');
          console.log('Plan approved and work admitted');
          const hasRun=()=>session.execute(()=>!!globalThis.document.querySelector('.run'));
          await session.waitUntil(hasRun,{timeout:60000});
          await (await session.$('.run')).click();
          await session.waitUntil(()=>session.execute(()=>globalThis.document.querySelector('dialog[open]')?.textContent.includes('Workers')),{timeout:5000});
          await shot('pending-work');
          await session.waitUntil(()=>session.execute(()=>[...globalThis.document.querySelectorAll('dialog[open] .evidence')]
            .some(row=>row.querySelector('strong')?.textContent==='edit' && row.querySelector('code')?.textContent.length===8
              && !!row.querySelector('button[aria-label^="Copy full attempt ID"]')
              && /Heartbeat age at observation \(s\) · (?:<1|[1-9][0-9]*)$/u.test(row.querySelector('p')?.textContent))),{timeout:90000});
          await shot('workers');
          console.log('Worker observation received');
          await session.keys('Escape');
          await session.waitUntil(()=>session.execute(()=>globalThis.document.activeElement?.classList.contains('run')),{timeout:5000});
          await (await import('./compose.mjs')).liveWalk(session,shot);
          await terminal.close();
          guard();
          execFileSync(process.execPath,[cli,'runtime','shutdown','--force','--reason','D4 restart'],opts);
          await session.waitUntil(()=>session.execute(()=>!!globalThis.document.querySelector('.offline button')),{timeout:30000});
          await checkService(session,'disconnected',/Disconnected/u);
          await shot('offline');
          // Shutdown admits the stop. The old service keeps its socket while admitted work drains.
          await session.waitUntil(()=>!existsSync(endpoint),{timeout:30000,timeoutMsg:'Previous service did not release its socket'});
          const {start,stop}=await import('./project.mjs');
          try {
            await start(site);
            guard();
            await (await session.$('.offline button')).click();
            await session.waitUntil(()=>session.execute(()=>!!globalThis.document.querySelector('.gap') && !!globalThis.document.querySelector('.run')),{timeout:60000});
            await checkService(session,'running',/Running/u);
            await shot('gap');
            console.log('Verified disconnect, manual reconnect and gap');
          } finally { await stop(site); }
          return;
        }
        if(blocked && tool) {
          assert.ok(text.includes('run_shell') && text.includes('python3'));
          await terminal.type('n');
          await session.waitUntil(()=>session.execute(()=>globalThis.document.querySelector('.approval')?.textContent.includes('Declined')),{timeout:30000});
          await shot('tool-denied');
          console.log('Verified denial-only terminal and observed the denial');
          return;
        }
        throw Error('Unknown assurance');
      } finally { await terminal.close(); }
      }
      await shot('ready');
      const editor=await session.$('textarea');
      await editor.setValue('What is in notes.txt?');
      await (await session.$('button[type=submit]')).click();
      await session.waitUntil(()=>session.execute(()=>!!globalThis.document.querySelector('button[type=submit], [role=alert]:not(:empty)')),{timeout:60000});
      await shot('chat');
      assert.ok(await session.execute(()=>[...globalThis.document.querySelectorAll('.reply')].some(row=>row.textContent.includes('The file contains first line.')) && !!globalThis.document.querySelector('.tool')));
      await (await session.$('#details')).click();
      await session.waitUntil(()=>session.execute(()=>!!globalThis.document.querySelector('dialog[open] details')),{timeout:10000});
      await shot('details');
      await session.keys('Escape');
      await session.waitUntil(()=>session.execute(()=>globalThis.document.activeElement?.id==='details'),{timeout:5000});
      await checkWindow(session,shot);
      console.log('Chat and focus verified');
}
