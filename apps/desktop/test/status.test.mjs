// The window's status rules without a window: each typed failure shows its own catalog line, only a well-formed answer is "running".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FAILURES, languageAfter, languageOf, statusFrom } from '../src/status.js';

const catalog = locale => JSON.parse(readFileSync(new URL(`../../../src/platform/core/i18n/locales/${locale}/desktop.json`, import.meta.url), 'utf8'));
const t = (key, params = {}) => `${key}${Object.keys(params).length ? ` ${JSON.stringify(params)}` : ''}`;
const answer = value => ({ answer: JSON.stringify(value) });
const real = { instanceId: '653f62ff-96b1-43d9-ab84-f6df6c10bb52', startedAt: 1_797_066_743_031, sourceCommit: '407faf6c71e7cb74a2201219d4edb74a14c428d8' };

test('every typed failure names a line that exists in both catalogs, and each band says its own next step', async () => {
  for (const locale of ['en', 'tr']) for (const key of Object.values(FAILURES)) assert.ok(catalog(locale)[key], `${locale}:${key}`);
  for (const [code, key] of Object.entries(FAILURES)) assert.deepEqual(statusFrom({ error: code }, t, 'en'), { state: 'unavailable', code, text: key });
  for(const error of ['DESKTOP_INSTALLATION_MISSING','LOCAL_RUNTIME_TRANSPORT']){
    assert.deepEqual(statusFrom({error},t,'en',true),{state:'checking',text:'desktop.service.checking'});
    assert.equal(statusFrom(answer(real),t,'en',false).state,'running');
  }
  // Not on PATH, node not on PATH, no installation, another version and a stopped service are five different lines.
  const bands = ['DESKTOP_DECKENT_NOT_FOUND', 'DESKTOP_NODE_NOT_FOUND', 'DESKTOP_INSTALLATION_MISSING', 'DESKTOP_VERSION_MISMATCH', 'LOCAL_RUNTIME_TRANSPORT'].map(code => FAILURES[code]);
  assert.equal(new Set(bands).size, 5);
  assert.equal(FAILURES.RUNTIME_SERVICE_VERSION_UNSUPPORTED, FAILURES.DESKTOP_VERSION_MISMATCH);
  // D8 F4: an older service and an older app name different steps.
  assert.notEqual(FAILURES.DESKTOP_APP_OUTDATED, FAILURES.DESKTOP_VERSION_MISMATCH);
  const {readProjects}=await import('../src/status.js');
  for(const [code,current,retry] of [['RUNTIME_SERVICE_BUSY',true,true],['ATTEMPT_STORE_BUSY',true,true],
    ['RUNTIME_SERVICE_BUSY',false,false],['POLICY_DENIED',true,false],['DESKTOP_PROJECT_CHANGED',true,false]]){
    let calls=0;
    const result=readProjects(async()=>{if(!calls++) throw code;return 'scope';},()=>current);
    if(retry) assert.equal(await result,'scope');
    else await assert.rejects(result,error=>error===code);
    assert.equal(calls,retry?2:1);
  }
  let attempts=0;
  await assert.rejects(readProjects(async()=>{attempts++;throw 'RUNTIME_SERVICE_BUSY';},()=>true),error=>error==='RUNTIME_SERVICE_BUSY');
  assert.equal(attempts,3);
});

test('an unknown typed code is a refusal that names it; anything else is the invalid-answer line, never running', async () => {
  const {indicator,operationFailure,disconnectKey}=await import('../src/status.js');
  for(const [error,key] of Object.entries({
    POLICY_DENIED:'desktop.operation.access',EFFECT_INVALID:'desktop.operation.missing',
    EFFECT_CORRUPT:'desktop.operation.corrupt',LOCAL_RUNTIME_TRANSPORT:'desktop.service.unreachable',
    DESKTOP_SERVICE_ANSWER_INVALID:'desktop.service.invalid',RUNTIME_SERVICE_VERSION_UNSUPPORTED:'desktop.service.version',
    RUNTIME_SERVICE_RESPONSE_LIMIT:'desktop.service.limit',INVENTORY_UNAVAILABLE:'desktop.operation.refusedRead',
    OTHER_DENIED:'desktop.operation.refusedRead'})){
    assert.equal(operationFailure(error),key);
    for(const locale of ['en','tr']) assert.ok(catalog(locale)[key]);
  }
  assert.equal(disconnectKey({error:'DESKTOP_PROJECT_CHANGED'}),'desktop.project.changed');
  assert.equal(disconnectKey({error:'RUNTIME_SERVICE_RESPONSE_LIMIT'}),'desktop.service.limit');
  for(const state of ['refused','unavailable']) assert.equal(indicator({state},{},t).label,'desktop.service.unreachableLabel');
  for(const error of ['RUNTIME_SERVICE_VERSION_UNSUPPORTED','DESKTOP_VERSION_MISMATCH'])
    assert.equal(indicator({state:'running'},{live:false,error},t).text,'desktop.service.version');
  assert.equal(indicator({state:'running'},{live:false,error:'DESKTOP_APP_OUTDATED'},t).text,'desktop.service.appOutdated');
  assert.equal(indicator(statusFrom({error:'DESKTOP_APP_OUTDATED'},t,'en'),{},t).label,'desktop.service.versionLabel');
  assert.equal(indicator(statusFrom({error:'DESKTOP_VERSION_MISMATCH'},t,'en'),{},t).label,'desktop.service.versionLabel');
  const online={state:'running',text:'online',detail:'build'};
  assert.deepEqual(indicator(online,{live:false,error:'stopping'},t),
    {state:'disconnected',label:'desktop.service.disconnected',text:'desktop.run.stopping'});
  assert.equal(indicator(online,{live:false,position:'p'},t).label,'desktop.service.disconnected');
  assert.equal(indicator(online,{live:true},t).label,'desktop.run.running');
  assert.deepEqual(statusFrom({ error: 'RUNTIME_SERVICE_BUSY' }, t, 'en'), { state: 'refused', code: 'RUNTIME_SERVICE_BUSY', text: 'desktop.service.refused {"code":"RUNTIME_SERVICE_BUSY"}' });
  const invalid = { state: 'unavailable', text: 'desktop.service.invalid' };
  for (const outcome of [{ error: 'not a code' }, { error: '' }, { answer: 'not json' }, answer(null), answer({ ...real, instanceId: '' }), answer({ ...real, startedAt: -1 }),
    answer({ ...real, startedAt: 1.5 }), answer({ ...real, sourceCommit: 7 }), answer({ startedAt: 1 })]) {
    assert.deepEqual(statusFrom(outcome, t, 'en'), invalid, JSON.stringify(outcome));
  }
  const running = statusFrom(answer(real), t, 'en');
  assert.equal(running.state, 'running');
  assert.match(running.text, /^desktop\.service\.running .*"instance":"653f62ff"/u);
  assert.equal(running.detail, 'desktop.service.build {"build":"407faf6c71e7"}');
  assert.equal(statusFrom(answer({ ...real, sourceCommit: null }), t, 'en').detail, null);
});

test('the installation language comes only from a successful answer that carries a two-letter code', () => {
  assert.equal(languageOf(answer({ ...real, language: 'tr' })), 'tr');
  for (const outcome of [answer(real), answer({ ...real, language: null }), answer({ ...real, language: 'TR' }), answer({ ...real, language: 'tr-TR' }),
    { answer: 'not json' }, { error: 'LOCAL_RUNTIME_TRANSPORT' }]) assert.equal(languageOf(outcome), undefined, JSON.stringify(outcome));
  // A later read without a language (a band, a Retry) keeps the language last known; a new answer replaces it.
  assert.equal(languageAfter('tr', { error: 'LOCAL_RUNTIME_TRANSPORT' }), 'tr');
  assert.equal(languageAfter('tr', answer({ ...real, language: 'en' })), 'en');
  assert.equal(languageAfter(undefined, answer(real)), undefined);
});

test('a service version change takes priority over reconnecting a previously bound project', async () => {
  const {indicator}=await import('../src/status.js');
  for(const error of ['DESKTOP_APP_OUTDATED','DESKTOP_VERSION_MISMATCH']){
    const shown=indicator(statusFrom({error},t,'en'),{live:false},t,true);
    assert.equal(shown.code,error);
    assert.equal(shown.text,FAILURES[error]);
    assert.equal(shown.label,'desktop.service.versionLabel');
  }
  assert.equal(indicator(statusFrom({error:'LOCAL_RUNTIME_TRANSPORT'},t,'en'),{},t,true).code,'DESKTOP_PROJECT_CHANGED');
});
