// Disposable installation only. Seed terminal history while the service is
// stopped. All reads and refusals go through the real service and WebView.
import assert from 'node:assert/strict';
import {existsSync,readFileSync,realpathSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {openSqliteAttemptStore} from '../../../dist/adapters/index.js';
import {createConfiguredRuntimeClient} from '../../../dist/index.js';
import {validateTaskGraph} from '../../../dist/domain/index.js';
import {resolveExecutionRegistry} from '../../../dist/engine/index.js';
import {start,stop} from './project.mjs';

async function history(site){
  site.guard();
  assert.ok(!existsSync(site.endpoint));
  const inside=file=>{
    const path=realpathSync(file);
    assert.ok(path.startsWith(realpathSync(site.root)+'/'));
    return path;
  };
  const file=inside(join(site.project,'.deckent/config.json'));
  const config=JSON.parse(readFileSync(file,'utf8'));
  config.inspection={...config.inspection,maxPageSize:16};
  writeFileSync(file,JSON.stringify(config));
  site.guard();
  const graph=validateTaskGraph({schemaVersion:2,revision:1,tasks:[{id:'a',kind:'fixture',dependencies:[],acceptanceCriteria:['verified']}],
    criterionDefinitions:[{id:'verified',version:1,description:'fixture',evaluator:{id:'test',version:1},parameters:{}}]});
  const execution=resolveExecutionRegistry(graph,{schemaVersion:1,revision:'registry',
    profiles:[{id:'profile',version:1,adapter:{id:'test-supervisor',version:1},parameters:{fixture:true}}],
    kinds:[{kind:'fixture',profile:{id:'profile',version:1}}],
    evaluators:[{id:'test',version:1,implementation:{id:'test-evaluator',version:1}}]},{profile(){},criterion(){}});
  const capacity={executionSlots:2,inFlightSlots:3};
  const actor={id:'operator',issuer:'test',subject:'fixture'};
  const store=await openSqliteAttemptStore(inside(site.paths().resources.ledger),
    {busyTimeoutMs:1000,journalMode:'wal',durability:'full'},{now:Date.now,timeoutMs:86400000});
  try{
    await store.createExecutionPool({schemaVersion:1,poolId:'list-pool',capacity});
    for(let index=1;index<=18;index++){
      const runId='review-'+String(index).padStart(2,'0'),scopeId='c',now=Date.now();
      await store.createRun({commandId:'create-'+runId,actor,identity:{scopeId,runId,layoutRevision:'layout'},
        graph,execution,now,policy:{schemaVersion:2,poolId:'list-pool',capacity,ordering:['a']}});
      if(index===18){
        await store.cancelRun({commandId:'cancel-'+runId,actor,scopeId,runId,expectedRevision:0});
      } else {
        const input={schemaVersion:1,scopeId,runId,actor:{...actor,assurance:'os-user'},timeoutMs:86400000};
        await store.commitRunLifecycle({...input,action:'hold',commandId:'hold-'+runId,expectedRevision:0,
          now:now+1,holdReason:'Fixture review'},()=>{});
        await store.commitRunLifecycle({...input,action:'close',commandId:'close-'+runId,expectedRevision:1,now:now+2},()=>{});
      }
    }
  }finally{store.close();}
}

export async function listWalk(site){
  await history(site);
  try{
    await start(site);
    const client=createConfiguredRuntimeClient(site.project,{env:site.opts.env});
    const detail=await client.inspectRun({schemaVersion:1,scopeId:'c',runId:'review-18'});
    assert.equal(detail.run.state.outcome,'cancelled');
    await site.windowWalk(site.project,async(session,shot)=>{
      const until=probe=>session.waitUntil(()=>session.execute(probe),{timeout:20000,interval:100});
      const click=async selector=>{await (await session.$(selector)).click();};
      const onPage=selector=>click('.page:not([hidden]) '+selector);
      // The embedded driver sends untrusted Enter events without activating
      // native buttons. Exercise removal of the focused control via its click.
      const clickFocused=async selector=>{
        assert.equal(await session.execute(css=>{
          const doc=globalThis.document,button=doc.querySelector('.page:not([hidden]) '+css);
          button.focus();
          return doc.activeElement===button;
        },selector),true);
        await onPage(selector);
      };
      const headingFocused=async action=>{
        const focused=await session.execute(()=>{
          const doc=globalThis.document,heading=doc.querySelector('.page:not([hidden]) .listHeading h2');
          return heading===doc.activeElement && heading.getClientRects().length>0;
        });
        assert.equal(focused,true,action+' must focus the visible list heading');
        console.log('Verified heading focus:',action);
      };
      await click('[data-route="attention"]');
      await until(()=>globalThis.document.querySelector('.restart')?.textContent.includes('smaller'));
      assert.equal(await (await session.$('.runCount [aria-hidden]')).getText(),'?');
      assert.match(await (await session.$('.page')).getText(),/exceeds the service limit/u);
      await shot('attention-limit');
      await onPage('.restart');
      await until(()=>globalThis.document.querySelector('.listPaging')?.textContent.includes('Runs on this page: 16 of 17'));
      await headingFocused('Attention: Smaller');
      assert.equal(await (await session.$('.runCount [aria-hidden]')).getText(),'17');
      assert.equal(await session.execute(()=>globalThis.document.querySelector('.entry')?.dataset.key),'run:review-17');
      await shot('attention-first');
      await clickFocused('.nextRuns');
      await until(()=>globalThis.document.querySelector('.listPaging')?.textContent.includes('Runs on this page: 1 of 17'));
      await headingFocused('Attention: Next');
      assert.equal(await session.execute(()=>globalThis.document.querySelector('.entry')?.dataset.key),'run:review-01');
      assert.equal(await (await session.$('.nextRuns')).isEnabled(),false);
      await shot('attention-second');
      await clickFocused('.prevRuns');
      await until(()=>globalThis.document.querySelector('.listPaging')?.textContent.includes('Runs on this page: 16 of 17'));
      await headingFocused('Attention: Back');
      await shot('attention-back');
      await click('[data-route="runs"]');
      await until(()=>!!globalThis.document.querySelector('.page:not([hidden]) .restart'));
      await onPage('.restart');
      await until(()=>globalThis.document.querySelector('.page:not([hidden]) .listPaging')?.textContent.includes('Runs on this page: 16 of 18'));
      await headingFocused('Runs: Smaller');
      assert.equal(await session.execute(()=>globalThis.document.querySelector('.page:not([hidden]) .entry')?.dataset.key),'run:review-18');
      assert.equal(await (await session.$('.runCount [aria-hidden]')).getText(),'17');
      await shot('runs-first');
      await onPage('.nextRuns');
      await until(()=>globalThis.document.querySelector('.page:not([hidden]) .listPaging')?.textContent.includes('Runs on this page: 2 of 18'));
      await headingFocused('Runs: Next');
      await shot('runs-second');
      await clickFocused('.listPaging button:first-of-type');
      await until(()=>globalThis.document.querySelector('.page:not([hidden]) .listPaging')?.textContent.includes('Runs on this page: 16 of 18'));
      await headingFocused('Runs: Restart');
      await shot('runs-restart');
      await onPage('[data-key="run:review-18"]');
      await until(()=>globalThis.document.querySelector('.detail')?.textContent.includes('Cancelled'));
      assert.match(await (await session.$('.detail')).getText(),/review-18/u);
      await shot('runs-detail');
      console.log('Verified RUN_LIST_LIMIT, attention 17, continuation to review-01, Back, all 18, cancelled detail');
      await click('.detail button[aria-label="Close"]');
      // The old page still includes this Run. Only its inspection sees the new rule.
      site.guard();
      const policyPath=realpathSync(site.paths().resources.policy);
      assert.ok(policyPath.startsWith(realpathSync(site.root)+'/'));
      const policy=JSON.parse(readFileSync(policyPath,'utf8'));
      policy.revision='inspection-gated';
      policy.grants.push({id:'gate-review',effect:'require-approval',actions:['inspect'],scopes:['c'],
        principals:'all',resource:{kind:'run',ids:['review-17']}});
      writeFileSync(policyPath,JSON.stringify(policy));
      await onPage('[data-key="run:review-17"]');
      await until(()=>globalThis.document.querySelector('.detail')?.textContent.includes('Policy requires approval'));
      assert.equal(await session.execute(()=>globalThis.document.body.textContent.includes('review-17')),false);
      // Both lists restart at the default size, above this fixture's limit.
      assert.equal(await (await session.$('.runCount [aria-hidden]')).getText(),'?');
      await shot('inspection-refused');
      await click('.detail button[aria-label="Close"]');
      await until(()=>!!globalThis.document.querySelector('.page:not([hidden]) .restart'));
      await onPage('.restart');
      await until(()=>globalThis.document.querySelector('.page:not([hidden]) .listPaging')?.textContent.includes('Runs on this page: 16 of 17'));
      assert.equal(await session.execute(()=>!!globalThis.document.querySelector('[data-key="run:review-17"]')),false);
      await shot('inspection-filtered');
      console.log('Verified inspection requiring approval, unknown count and 17 remaining readable Runs');
    });
  }finally{await stop(site);}
}
