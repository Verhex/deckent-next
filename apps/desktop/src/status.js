import limits from './read-limits.json' with {type:'json'};

/** Each typed failure the Rust client (or the service) can return, and the catalog line that says what to do next. */
export const FAILURES = Object.freeze({
  DESKTOP_PROJECT_CHANGED: 'desktop.project.changed',
  DESKTOP_DECKENT_NOT_FOUND: 'desktop.service.deckent_missing', DESKTOP_NODE_NOT_FOUND: 'desktop.service.node_missing',
  DESKTOP_INSTALLATION_MISSING: 'desktop.service.installation_missing',
  DESKTOP_DECKENT_ANSWER_INVALID: 'desktop.service.deckent_invalid', DESKTOP_VERSION_MISMATCH: 'desktop.service.version',
  RUNTIME_SERVICE_VERSION_UNSUPPORTED: 'desktop.service.version', DESKTOP_APP_OUTDATED: 'desktop.service.appOutdated',
  LOCAL_RUNTIME_ENDPOINT_UNSAFE: 'desktop.service.unsafe',
  RUNTIME_SERVICE_RESPONSE_LIMIT: 'desktop.service.limit', RUNTIME_SERVICE_GLOBAL_FOLDER_MISMATCH: 'desktop.service.globalFolder',
  DESKTOP_ATTACHMENT_REFUSED: 'desktop.attach.refused',
  LOCAL_RUNTIME_TRANSPORT: 'desktop.service.unreachable', DESKTOP_SERVICE_ANSWER_INVALID: 'desktop.service.invalid',
});

/** The status a describe outcome shows: `{ error }` (a code from Rust) or `{ answer }` (its checked status JSON text). Only a well-formed
 * status is "running"; anything else is the typed invalid-answer line. `t(key, params)` renders a catalog line. */
export function statusFrom(outcome, t, locale, checking = false) {
  if(checking || !outcome) return {state:'checking',text:t('desktop.service.checking')};
  const invalid = { state: 'unavailable', text: t('desktop.service.invalid') };
  if ('error' in outcome) {
    const code = String(outcome.error);
    if (Object.hasOwn(FAILURES, code)) return { state: 'unavailable', code, text: t(FAILURES[code]) };
    return /^[A-Z][A-Z0-9_]{0,127}$/.test(code) ? { state: 'refused', code, text: t('desktop.service.refused', { code }) } : invalid;
  }
  let status;
  try { status = JSON.parse(outcome.answer); } catch { return invalid; }
  const { instanceId, startedAt, sourceCommit } = status ?? {};
  if (typeof instanceId !== 'string' || !instanceId || !Number.isSafeInteger(startedAt) || startedAt < 0 || (sourceCommit !== null && typeof sourceCommit !== 'string')) return invalid;
  return { state: 'running', text: t('desktop.service.running', { instance: instanceId.slice(0, 8), started: new Date(startedAt).toLocaleString(locale) }),
    detail: sourceCommit ? t('desktop.service.build', { build: sourceCommit.slice(0, 12) }) : null };
}

/** The language the window speaks after `outcome`: the one a successful describe carries, else the last one known (so a Retry, or a band
 * after a success, does not switch the window back to its own language). */
export const languageAfter = (known, outcome) => languageOf(outcome) ?? known;

/** The installation's configured language a successful describe carries (`en`, `tr`, …), or undefined. */
export function languageOf(outcome) {
  if (!('answer' in outcome)) return undefined;
  try { const { language } = JSON.parse(outcome.answer) ?? {}; return typeof language === 'string' && /^[a-z]{2}$/u.test(language) ? language : undefined; } catch { return undefined; }
}

export const versionMismatch=error=>FAILURES[error]==='desktop.service.version'||FAILURES[error]==='desktop.service.appOutdated';
export const responseLimit=error=>error==='RUNTIME_SERVICE_RESPONSE_LIMIT';
export const busyRead=code=>code==='RUNTIME_SERVICE_BUSY'||code==='ATTEMPT_STORE_BUSY';

// Before a scope is bound there is no subscription to trigger another read.
export async function readProjects(read,current){
  for(let i=0;;i++){
    try{return await read();}
    catch(error){
      const delay=limits.projectRetryMs[i];
      if(!busyRead(error) || delay==null || !current()) throw error;
      await new Promise(resolve=>globalThis.setTimeout(resolve,delay));
      if(!current()) throw error;
    }
  }
}

const readErrors=new Map(Object.entries({
  ATTEMPT_STORE_VERSION:'ledgerVersion',ATTEMPT_STORE_READ_UNAVAILABLE:'storage',
  MANAGED_FILE_UNSAFE:'unsafeStorage',MANAGED_FILE_OUTSIDE_ROOT:'outsideStorage',MANAGED_FILE_MISSING:'missingStorage',
  POLICY_APPROVAL_UNSUPPORTED:'approvalUnsupported',POLICY_UNAVAILABLE:'policyUnavailable',
  RUNTIME_SERVICE_BUSY:'busy',ATTEMPT_STORE_BUSY:'ledgerBusy',INTEGRITY_KEY_UNAVAILABLE:'keyUnavailable',
  APPROVAL_INTEGRITY:'integrity',INVENTORY_QUERY_INVALID:'query',
}));

export function readFailure(code){
  if(readErrors.has(code)) return 'desktop.list.'+readErrors.get(code);
  if(/DENIED|FORBIDDEN|UNAUTHORIZED|CHANNEL_REFUSED/u.test(code)) return 'desktop.list.denied';
  return Object.hasOwn(FAILURES,code)?FAILURES[code]:null;
}

export function cardFailure(code){
  if(responseLimit(code)) return 'desktop.plan.limit';
  if(code==='DESKTOP_APPROVAL_CHANGED'||code==='APPROVAL_STALE') return 'desktop.plan.changed';
  if(code==='DESKTOP_APPROVAL_TERMINAL') return 'desktop.plan.terminal';
  if(code==='APPROVAL_MISSING') return 'desktop.plan.missing';
  if(code==='RUNTIME_SERVICE_BUSY') return 'desktop.plan.busy';
  return readFailure(code)??'desktop.plan.unreadable';
}

export function operationFailure(code){
  if(Object.hasOwn(FAILURES,code)) return FAILURES[code];
  if(code==='POLICY_DENIED') return 'desktop.operation.access';
  if(code==='EFFECT_INVALID') return 'desktop.operation.missing';
  if(code==='EFFECT_CORRUPT') return 'desktop.operation.corrupt';
  return 'desktop.operation.refusedRead';
}

export function disconnectKey({error}) {
  if(responseLimit(error) || error==='DESKTOP_PROJECT_CHANGED') return FAILURES[error];
  if(versionMismatch(error)) return FAILURES[error];
  return 'desktop.run.'+(['denied','stopping'].includes(error)?error:error?'offline':'reconnecting');
}

// Describe is a startup observation. A dropped subscription supersedes it
// until the stream reconnects, without discarding the last known project.
export function indicator(status,stream,t,changed=false) {
  const code=versionMismatch(status.code)?status.code:status.state==='running' && !stream.live?stream.error:null;
  if(versionMismatch(code))
    return {state:'unavailable',code,label:t('desktop.service.versionLabel'),text:t(FAILURES[code])};
  if(changed && status.state!=='checking')
    return {state:'disconnected',code:'DESKTOP_PROJECT_CHANGED',label:t('desktop.service.disconnected'),text:t('desktop.project.changed')};
  if(responseLimit(status.code)) return {...status,label:t('desktop.service.limitLabel')};
  if(status.state==='running' && !stream.live && (stream.position || stream.error))
    return {state:'disconnected',label:t('desktop.service.disconnected'),text:t(disconnectKey(stream))};
  const key=status.state==='running'?'desktop.run.running':status.state==='checking'?'desktop.service.checking':'desktop.service.unreachableLabel';
  return {...status,label:t(key)};
}
