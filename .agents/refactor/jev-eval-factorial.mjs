// Host experiment only. Four fresh calls per decision, rotating the first arm to balance order.
import { readFile, realpath, lstat } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { ensure, prepare, validateReviewConfig } from './jev-context.mjs';
import { planComparison, side, sideSummary } from './jev-eval-compare.mjs';
import { privateDirectory, writeEvent, safeData } from './jev-journal.mjs';
import { consultPrepared } from './jev-review.mjs';
import { readCredential } from './jev.mjs';

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const arms = ['baselineCompound', 'candidateCompound', 'baselineSingle', 'candidateSingle'];
const json = async name => JSON.parse(await readFile(new URL(name, import.meta.url), 'utf8'));
const limitUsd = 2;
const maxTokens = 65536; // Default context, no long-context header. Reserve full price even on failure.
export function reserve(configs, policy, cases) {
  ensure(policy.pricing?.currency === 'USD' && cases === 100, 'JEV_EVAL_BUDGET');
  const rates = configs.map(c => {
    const price = policy.pricing.models[c.model];
    ensure(price?.outputPerMillionTokens === 0 && price.inputPerMillionTokens > 0, 'JEV_EVAL_PRICE');
    return price.inputPerMillionTokens;
  });
  const ceilingUsd = cases * 2 * maxTokens * (rates[0] + rates[1]) / 1e6;
  ensure(ceilingUsd <= limitUsd, 'JEV_EVAL_BUDGET');
  return ceilingUsd;
}

export function designs(policy) {
  const { sufficiencyShadow, sufficiencyShadowRubric, ...templates } = policy.templates;
  const single = validateReviewConfig({ ...policy, schemaVersion: 3, templateVersion: policy.templateVersion + '-eval-single',
    templates: { ...templates, sufficiency: sufficiencyShadow, sufficiencyRubric: sufficiencyShadowRubric } });
  ensure(sufficiencyShadow !== templates.sufficiency, 'JEV_EVAL_DESIGN');
  return [policy, single];
}

async function planExperiment(sourceRoot) {
  const baseline = await json('./jev.eval.baseline.config.json');
  const candidate = await json('./jev.eval.config.json');
  const policy = validateReviewConfig(await json('./jev.review.config.json'));
  const configs = [baseline, candidate];
  ensure(baseline.model !== candidate.model && configs.every(c => /^jev-\d+\.\d+\.\d+$/.test(c.model)
    && c.endpoint === 'https://api.typesafe.ai/v1/systemone'), 'JEV_EVAL_MODEL');
  const policies = designs(policy);
  const pool = await planComparison({ sourceRoot, baseline, candidate, policy, cases: 200, inputMode: 'reprepare' });
  const seen = new Set(), selected = [];
  for (const e of pool.selected) {
    if (selected.length === 100) break;
    if (e.request.lineage?.purpose !== 'development' || e.response.model !== baseline.model) continue;
    const decision = JSON.stringify([e.request.case.scope, e.request.case.objective]).toLowerCase().replace(/\s+/g, ' ');
    if (seen.has(decision)) continue;
    const original = e.request.input;
    if (e.request.endpoint !== baseline.endpoint || digest(original.state.case) !== digest(e.request.case)
      || digest({ model: e.request.requestedModel, state: original.state, questions: original.questions }) !== e.request.requestSha256
      || e.response.requestSha256 !== e.request.requestSha256) continue;
    const prepared = policies.map(p => prepare(e.request.case, p, pool.plannedAt, { shadow: false, shadowOmittedReason: 'factorial-control' }));
    if (prepared.some(p => configs.some(c => Buffer.byteLength(JSON.stringify({ model: c.model, state: p.input.state, questions: p.input.questions })) > c.maxRequestBytes))) continue;
    if (/-----BEGIN |\bBearer\s+\S+|\b(?:sk-|ghp_|github_pat_)[\w-]{12,}|(?:api[_-]?key|password|token)\s*[:=]\s*\S{8,}/i.test(JSON.stringify(e.request.case))) continue;
    seen.add(decision);
    selected.push({ id: e.id, sha: e.request.requestSha256, prepared });
  }
  ensure(!pool.selection.scanTruncated && selected.length === 100, 'JEV_EVAL_SAMPLE');
  const plan = { schemaVersion: 1, plannedAt: pool.plannedAt, scanned: pool.selection.scanned, pool: pool.selected.length,
    models: configs.map(c => c.model), configHashes: configs.map(digest), policyHashes: policies.map(digest),
    reviewPolicy: policy.reviewPolicy, arms, calls: 400, retries: 0, concurrency: 1, limitUsd, ceilingUsd: reserve(configs, policy, selected.length),
    cases: selected.map(({ id, sha, prepared }) => ({ id, sha, inputs: prepared.map(p => digest(p.input)) })) };
  return { plan, selected, configs, policies };
}

export function summarize(rows) {
  const complete = rows.filter(row => arms.every(k => row[k]?.status === 'advice'));
  const cells = {};
  for (const k of arms) {
    const values = rows.map(row => row[k]).filter(Boolean);
    const advice = values.filter(s => s.status === 'advice');
    cells[k] = { ...sideSummary(values), met: advice.filter(s => s.disposition === 'thresholds-met').length,
      abstentions: Object.fromEntries(['none_of_the_above', 'insufficient_information'].map(id => [id, advice.filter(s => s.choice === id).length])) };
  }
  const mean = fn => complete.length ? complete.reduce((sum, row) => sum + fn(...arms.map(k => row[k])), 0) / complete.length : null;
  const effects = {};
  for (const field of ['sufficiency', 'selectedProbability', 'met']) {
    const val = x => field === 'met' ? Number(x.disposition === 'thresholds-met') : x[field];
    const delta = (a, b) => val(b) - val(a);
    effects[field] = { modelCompound: mean((a,b) => delta(a,b)), modelSingle: mean((a,b,c,d) => delta(c,d)),
      questionBaseline: mean((a,b,c) => delta(a,c)), questionCandidate: mean((a,b,c,d) => delta(b,d)),
      interaction: mean((a,b,c,d) => delta(c,d) - delta(a,b)) };
  }
  const changed = (i,j) => complete.filter(row => row[arms[i]].choice !== row[arms[j]].choice).length;
  return { cells, complete: complete.length, effects, choiceChanges: { modelCompound: changed(0,1), modelSingle: changed(2,3),
    questionBaseline: changed(0,2), questionCandidate: changed(1,3) }, accuracy: 'unknown' };
}

async function main([source, out, execute, ...extra]) {
  ensure(source && !extra.length && ((!out && !execute) || (out && execute === '--execute')), 'JEV_EVAL_USAGE');
  const root = resolve(source);
  const { plan, selected, configs, policies } = await planExperiment(root);
  if (!execute) return { ...plan, cases: selected.length, sampleHash: digest(plan.cases), network: false };
  const dir = resolve(out);
  ensure(dir !== root && !dir.startsWith(root + sep) && !root.startsWith(dir + sep), 'JEV_EVAL_OUT');
  ensure(await lstat(dir).then(() => false, e => e.code === 'ENOENT'), 'JEV_EVAL_OUT_EXISTS');
  const key = await readCredential(configs[1]);
  for (const e of selected) safeData(e.prepared, key);
  await privateDirectory(dir);
  await writeEvent(dir, 'plan.json', plan, key);
  const rows = [];
  let stopped = null;
  for (const [index, e] of selected.entries()) {
    const row = { sourceId: e.id };
    rows.push(row);
    for (let i = 0; i < arms.length; i++) {
      const arm = (index + i) % arms.length;
      const design = Math.floor(arm / 2), prepared = e.prepared[design], policy = policies[design], config = configs[arm % 2];
      const requestAt = new Date().toISOString();
      const result = await consultPrepared(config, policy, { prepared, requestAt, authoredCase: prepared.input.state.case },
        join(dir, 'journal'), key, undefined, { relation: 'evaluation-replay', purpose: 'evaluation',
          replayOf: { callId: e.id, requestSha256: e.sha, inputMode: 'reprepare' } });
      if (result.status === 'advice' && (result.model !== config.model || !Number.isSafeInteger(result.usage.input_tokens)
        || result.usage.input_tokens > maxTokens)) {
        stopped = 'JEV_EVAL_MODEL_OR_USAGE';
        row[arms[arm]] = { status: 'unavailable', callId: result.callId, error: stopped, usage: {}, estimatedUsd: null };
      } else {
        row[arms[arm]] = side(result, policy, requestAt);
        if (result.status !== 'advice' && result.stage !== 'validate') stopped = result.error;
      }
      if (stopped) break;
    }
    if (stopped) break;
  }
  const summary = summarize(rows);
  await writeEvent(dir, 'report.json', { schemaVersion: 1, stopped, rows, summary }, key);
  if (stopped || summary.complete !== selected.length) process.exitCode = 1;
  return { stopped, summary };
}
if (process.argv[1] && await realpath(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(result => console.log(JSON.stringify(result, null, 2))).catch(e => {
    console.error(/^JEV_[A-Z0-9_]+$/.test(e.message) ? e.message : 'JEV_EVAL_FAILED');
    process.exitCode = 1;
  });
}
