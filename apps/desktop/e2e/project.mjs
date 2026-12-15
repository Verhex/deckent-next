// Two real services with the same authorized scope. Start in A before it is
// listening so the window discovers B from its private last-project preference.
import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {once} from 'node:events';
import {existsSync,mkdirSync,realpathSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {setTimeout as wait} from 'node:timers/promises';

function counts(site){
  const ledger=realpathSync(site.paths().resources.ledger);
  assert.ok(ledger.startsWith(realpathSync(site.root)+'/'));
  const db=new DatabaseSync(ledger,{readOnly:true});
  try {
    const count=table=>db.prepare('SELECT COUNT(*) AS n FROM '+table).get().n;
    return {turns:count('agent_turns'),invocations:count('model_invocations'),calls:count('agent_turn_tool_calls'),effects:count('effect_intents')};
  } finally {db.close();}
}

export async function start(site){
  site.guard();
  assert.ok(!existsSync(site.endpoint));
  const child=spawn(process.execPath,[site.cli,'runtime','serve'],{cwd:site.project,env:site.opts.env,stdio:'ignore'});
  site.child=child;
  for(let i=0;i<300 && child.exitCode===null && !existsSync(site.endpoint);i++) await wait(100);
  assert.ok(existsSync(site.endpoint));
  const result=JSON.parse(execFileSync(process.execPath,[site.cli,'runtime','describe','--json'],site.opts));
  assert.equal(result.processId,child.pid);
  site.instance=result.instanceId;
  console.log('Service',site.project.split('/').at(-1),site.instance,'scope c');
}

export async function stop(site){
  const child=site.child;
  if(child && child.exitCode===null && child.signalCode===null){
    const ended=once(child,'exit');
    child.kill('SIGCONT');
    child.kill('SIGTERM');
    await ended;
  }
}

export async function projectWalk(a,b){
  assert.notEqual(a.endpoint,b.endpoint);
  const prefs=join(b.home,'.config','dev.deckent.desktop');
  mkdirSync(prefs,{recursive:true,mode:0o700});
  writeFileSync(join(prefs,'last-project'),b.project+'\n',{mode:0o600,flag:'wx'});
  const snapshot=()=>({A:counts(a),B:counts(b)});
  try {
    await start(b);
    await b.windowWalk(a.project,async(session,shot)=>{
      const until=(probe,timeout=30000)=>session.waitUntil(()=>session.execute(probe),{timeout,interval:100});
      await until(()=>!globalThis.document.querySelector('.side .count'));
      const heading=()=>session.execute(()=>globalThis.document.querySelector('h1').textContent);
      assert.equal(await heading(),'B');
      assert.ok((await (await session.$('.side .service')).getAttribute('title')).includes(b.instance.slice(0,8)));
      const editor=await session.$('textarea');
      await editor.setValue('What is in notes.txt?');
      await shot('before');
      await start(a);
      const before=snapshot();
      console.log('Shown B, before',JSON.stringify(before));
      assert.equal(before.A.turns+before.B.turns,0);
      async function refuse(name,prior){
        // Pause only our disposable B server. A missed heartbeat causes a real
        // transport timeout and rediscovery, without changing either installation.
        assert.ok(b.child.kill('SIGSTOP'));
        try {
          await until(()=>!!globalThis.document.querySelector('.offline,.band [data-code="DESKTOP_PROJECT_CHANGED"]'),110000);
          const submit=await session.$('button[type=submit]');
          console.log('Submit during rediscovery, enabled',await submit.isEnabled());
          await submit.click();
          await until(()=>!!globalThis.document.querySelector('.band [data-code="DESKTOP_PROJECT_CHANGED"],.reply,.offline button'));
        } finally { b.child.kill('SIGCONT'); }
        await until(()=>!!globalThis.document.querySelector('button[type=submit]'));
        await shot(name);
        const after=snapshot();
        console.log('Shown',await heading(),'after',JSON.stringify(after));
        assert.deepEqual(after,prior);
        assert.equal(await heading(),'B');
        assert.match(await (await session.$('.band')).getText(),/no longer connected/i);
        assert.ok(!(await (await session.$('button[type=submit]')).isEnabled()));
        assert.equal(await session.execute(()=>globalThis.document.querySelectorAll('.userLine').length),prior.B.turns);
        assert.equal(await editor.getValue(),'What is in notes.txt?');
        assert.equal(await session.execute(()=>globalThis.document.querySelector('#service-status').dataset.code),'DESKTOP_PROJECT_CHANGED');
      }
      await refuse('after',before);
      // A still answers first. The explicit B action must target B alone.
      await (await session.$('.band button')).click();
      await until(()=>globalThis.document.querySelector('button[type=submit]')?.disabled===false);
      assert.equal(await heading(),'B');
      assert.deepEqual(snapshot(),before);
      await (await session.$('button[type=submit]')).click();
      await until(()=>!!globalThis.document.querySelector('.reply') && !!globalThis.document.querySelector('button[type=submit]'),60000);
      const restored=snapshot();
      console.log('Reconnected B',JSON.stringify(restored));
      assert.deepEqual(restored.A,before.A);
      assert.equal(restored.B.turns,before.B.turns+1);
      await shot('restored');
      await until(()=>!globalThis.document.querySelector('.side .count'));
      await editor.setValue('What is in notes.txt?');
      await refuse('existing',restored);
    });
    // Independent positive control: the same OS person can actually send to A.
    await a.windowWalk(a.project,async(session,shot)=>{
      assert.equal(await (await session.$('h1')).getText(),'A');
      assert.ok((await (await session.$('.side .service')).getAttribute('title')).includes(a.instance.slice(0,8)));
      const prior=snapshot();
      await (await session.$('textarea')).setValue('What is in notes.txt?');
      await (await session.$('button[type=submit]')).click();
      await session.waitUntil(()=>session.execute(()=>!!globalThis.document.querySelector('.reply') &&
        !!globalThis.document.querySelector('button[type=submit]')),{timeout:60000});
      const after=snapshot();
      console.log('Explicit A control',JSON.stringify(after));
      assert.equal(after.A.turns,prior.A.turns+1);
      assert.deepEqual(after.B,prior.B);
      await shot('explicit-a');
    });
  } finally { await stop(a); await stop(b); }
}
