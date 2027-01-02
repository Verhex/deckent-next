// Run with Node 26 after npm run build. Only model I/O, dispatch custody, the workspace and target are local fixtures.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as A from '#adapters/index.js';
import * as E from '#engine/index.js';
import * as D from '#domain/index.js';
import { openSqliteLedger } from '#adapters/core/sqlite-ledger/index.js';
import { configureNativeTemplate } from '#engine/core/installation/index.js';
import { createHmacIntegrity } from '#platform/index.js';
import { createInstalledTerminalEvaluator, validateInstalledCriterion } from '#capabilities/index.js';
import { nativeCliCommand } from '#adapters/core/native-cli-registry/index.js';
import { openNativeConnection, finalReportCollector, nativeCodingExitLine, readFinalReportText } from '#adapters/core/native-connection/index.js';
import { deliveryCardText } from '#surfaces/core/effect-confirmation/index.js';
import { custodyProfiles, dispatchAdmission, grantTestLaunch } from '../contracts/support/custody.ts';

const root = await mkdtemp(join(tmpdir(), 'scripted-review-'));
const options = { busyTimeoutMs: 1000, journalMode: 'wal', durability: 'full' };
const integrity = createHmacIntegrity('fixture', randomBytes(32));
const actor = { id: 'evaluator', issuer: 'test', subject: 'subject' };
const verifier = { async verify() { return { ...actor, assurance: 'os-user', scopeIds: ['s'] }; } };
const authorization = { async authorizeIdentity() {} };
const path = join(root, 'ledger.db');
openSqliteLedger(path, options).close();
let sequence = 0;
const openStore = async access => A.openSqliteAgentCatalogStore(path, options, integrity, access);
const catalog = new E.AgentCatalogApplication({ verifier, authorize: async () => ({ revision: 'p', ruleId: 'r' }),
  openStore, now: () => 1000, eventId: () => 'e' + ++sequence, promptCompositionMaxBytes: A.NATIVE_PROMPT_LIMITS.compositionMaxBytes });
const skill = (await catalog.defineSkill({ schemaVersion: 1, scopeId: 's', commandId: 'skill', skillId: 'check', expectedRevision: null,
  content: { name: 'check', text: 'Check the exact last line.' } })).item;
for (const [agentId, workClass] of [['writer', 'small'], ['reviewer', 'review']]) {
  await catalog.defineAgent({ schemaVersion: 1, scopeId: 's', commandId: agentId, agentId, expectedRevision: null,
    content: { name: agentId, persona: 'Act as ' + agentId, workClasses: [workClass], parentAgentId: null,
      skills: workClass === 'review' ? [{ skillId: 'check', revision: 1, digest: skill.contentDigest }] : [] } });
}
const imageId = process.env.DECKENT_TEST_DOCKER_IMAGE;
const workspaceRoot = join(root, 'work');
await mkdir(workspaceRoot, { mode: 0o700 });
const docker = { imageId: imageId ?? 'sha256:' + 'a'.repeat(64), memoryBytes: 268435456, pids: 64, cpus: 1, logMaxSizeKiB: 64, logMaxFiles: 2,
  tmpBytes: 16777216, deadlineMs: 20000, controlTimeoutMs: 10000, outputBytes: 65536 };
const doc = D.parseProviderCatalogDocument(JSON.parse(await readFile('assets/model-catalog/codex-cli-subscription.json', 'utf8')));
const provider = doc.providers[0], channelId = provider.id, cli = provider.channel.cli;
const template = A.createNativeCodingTemplate(docker, { provider: cli, cliVersion: 'codex-cli 0.159.2', discovery: { schemaVersion: 1, mode: 'disabled' }, permissionMode: 'unattended' });
const capacity = { executionSlots: 1, inFlightSlots: 1 };
const admission = { poolId: 'p', ...capacity, ordering: 'input-order', registry: { schemaVersion: 1, revision: 'fixture', profiles: [template],
  kinds: [{ kind: 'coding', profile: { id: template.id, version: template.version } }],
  evaluators: [{ id: 'process-exit', version: 1, implementation: { id: 'process-exit', version: 1 } }] } };
const project = { admission, approvals: {}, execution: { docker: { executable: '/usr/bin/docker', ...docker } } };
const { registry } = await configureNativeTemplate({ provider: cli, kind: 'independent-review', workClass: 'review', apply: false },
  { template: A.createNativeCodingTemplate, snapshot: async () => ({ document: project, project, global: {}, effective: project, digest: 'a'.repeat(64) }) });
const graph = E.proposalRunGraph({ schemaVersion: 4, revision: 1, tasks: [{ id: 'write', kind: 'coding', dependencies: [], workClass: 'small', acceptanceCriteria: ['exit'],
  workInput: { schemaVersion: 2, title: 'Son satırı düzelt', task: 'End note.txt with done', scope: { paths: ['note.txt'] }, acceptance: 'Last line is done' } }],
  criterionDefinitions: [{ id: 'exit', version: 1, description: 'Zero exit', evaluator: { id: 'process-exit', version: 1 }, parameters: { acceptedExitCodes: [0] } }] },
registry.workClasses.bindings.some(row => row.kind === 'independent-review' && row.classId === 'review'));
const common = { schemaVersion: 1, channelId, revision: 3, providerVersion: provider.version, catalogRevision: doc.revision };
const channel = { ...common, channel: provider.channel };
const reader = { async channels() { return [channel]; }, async channel(id) { return id === channelId ? channel : null; },
  async models(id) { return id === channelId ? provider.models.map(model => ({ ...common, modelId: model.nativeId, model })) : []; },
  async activation(scopeId, channelId, modelId) { return { schemaVersion: 1, scopeId, channelId, modelId, revision: 5, state: 'active' }; } };
const agents = await E.selectTaskAgentsFrom(() => openStore('read'), graph, registry, 's');
const execution = await E.resolveWorkerEffortExecution(graph, registry, reader,
  { profile() {}, criterion: validateInstalledCriterion, isTemplate: A.isNativeCodingTemplate },
  { capability: A.nativeWorkerEffortCapability, bind: A.bindNativeWorkerEffort,
    compile: (value, work, effort, evidence, task) => A.compileNativeCodingWorkInput(value, work, effort, evidence, [], task?.agent) },
  { scopeId: 's', nowMs: Date.now(), roles: E.composeModelRolePolicy(undefined), agents });
const ordering = graph.tasks.map(row => row.id);
assert.deepEqual(execution.tasks.map(row => row.agent.agentId), ['writer', 'reviewer']);
assert.equal(execution.tasks[1].workspaceDelivery, 'none');
console.log(E.renderRunCreateApprovalSummary({ schemaVersion: 1, commandId: 'c', scopeId: 's', runId: 'r', graph },
  { graph, execution }, { decision: 'require-approval', revision: 'p', reason: 'APPROVAL_REQUIRED' }, 'tr', undefined, registry.workClasses));
const lifecycle = { now: () => 100, timeoutMs: 1000 };
const store = await A.openSqliteAttemptStore(path, options, lifecycle, 'allow', custodyProfiles);
await mkdir(join(root, 'artifacts'), { mode: 0o700 });
const artifacts = new A.FileArtifactStore({ root: join(root, 'artifacts'), maxBytes: 65536 });
const evaluate = new E.TaskEvaluationApplication(store, verifier, { async authorize() {}, async readOutput() {} }, createInstalledTerminalEvaluator(store), artifacts,
  { maxEvidenceItems: 1, maxTotalBytes: 65536 }, lifecycle, undefined, undefined, undefined, { effects: A.classifyDockerTaskEffects, backoffMs: 0 });
const run = () => store.loadRun('s', 'r');
const file = text => ({ mode: '100644', text, digest: E.patchDigest(text) });
const retain = value => artifacts.put('s', Buffer.from(JSON.stringify(value)));
const script = `
const fs = require('node:fs'), assert = require('node:assert/strict');
const { context, prompt, data, candidate, agent, edit } = input;
const report = { schemaVersion: 1, summary: 'done', checks: [], changedFiles: [], openIssues: [] };
if (candidate) {
  assert.match(context, /review.verdict/);
  assert.match(context, /_agent.json/);
  assert.match(prompt, /Check the exact last line/);
  assert.equal(agent.persona.id, 'reviewer');
  assert.equal(data.outputDigest, candidate);
  const ok = fs.readFileSync('note.txt', 'utf8').trim() === 'done';
  report.changedFiles.push('note.txt');
  report.checks.push({ command: 'check last line', role: 'acceptance', outcome: ok ? 'passed' : 'failed' });
  report.review = { verdict: ok ? 'accept' : 'revise', outputDigest: data.outputDigest, patchDigest: data.patchDigest, reason: ok ? null : 'Use done as the last line' };
  if (edit) fs.writeFileSync('note.txt', 'extra');
} else {
  assert.match(prompt, /Act as writer/);
  fs.writeFileSync('note.txt', data?.reason === 'Use done as the last line' ? 'done' : 'draft');
  report.changedFiles.push('note.txt');
}
`;
const edit = process.argv[2] === 'edit';
async function bootstrap(selected, request, start) {
  const { nativeSubscription } = A.resolveDockerTaskProfile(selected.profile);
  const { preflight, promptDelivery } = nativeSubscription;
  const reviewing = !!start.reviewing;
  assert.equal(reviewing, !!D.reviewStep(graph, request.identity.taskId));
  const args = request.argv;
  const program = `#!/usr/bin/env node
const args = process.argv.slice(2);
if (args.includes('--version')) { console.log(${JSON.stringify(preflight.cliVersion)}); process.exit(0); }
if (args.includes('--help')) { console.log(${JSON.stringify([...preflight.requiredFlags, '--output-schema'].join(' '))}); process.exit(0); }
for (const probe of ${JSON.stringify(nativeCliCommand(cli).capabilities.discovery.hiddenProbes)}) {
  if (JSON.stringify(args) === JSON.stringify(probe.args)) { console.error(probe.refusal); process.exit(1); }
}
const read = require('node:fs').readFileSync;
const json = path => JSON.parse(read(path, 'utf8'));
const schema = json(args[args.indexOf('--output-schema') + 1]);
const handoff = name => require('node:fs').existsSync('/deckent/inputs/_handoff/' + name) ? json('/deckent/inputs/_handoff/' + name) : undefined;
const reviewInput = handoff('_review.json');
const input = { prompt: args.at(-1), context: args.at(-1), agent: handoff('_agent.json'), data: reviewInput, edit: ${edit},
  candidate: reviewInput?.kind === 'independent-review' ? require('node:crypto').createHash('sha256').update(read('/deckent/inputs/candidate')).digest('hex') : undefined };
${script}
assert.equal(Object.hasOwn(schema.properties, 'review'), !!candidate);
console.log(JSON.stringify({type:'item.completed', item:{type:'agent_message', text: JSON.stringify(report)}}));`;
  await writeFile(join(request.workspace, 'native.cjs'), program, { mode: 0o755 });
  const binding = { ...nativeSubscription, promptDelivery: { ...promptDelivery, argvSha256: createHash('sha256').update(JSON.stringify(args)).digest('hex') } };
  const dummy = 'eyJhbGciOiJub25lIn0.' + Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url') + '.fixture-signature';
  const connection = await openNativeConnection({ principal: A.readLocalOsOwner(), binding, directory: workspaceRoot, reviewing,
    credential: { tokens: { access_token: dummy, id_token: 'fixture-only' } }, deadlineMs: docker.deadlineMs, dependencyContext: start.dependencyContext });
  const sandbox = request;
  try {
    const supervisor = new A.DockerSupervisor({ ...docker, executable: '/usr/bin/docker', workspaceRoot, uid: process.getuid(), gid: process.getgid(),
      inputs: start.inputs, handoffInputs: start.handoffInputs, connection: connection.descriptor });
    try {
      const result = await supervisor.execute(sandbox);
      assert.deepEqual(result.result, { kind: 'exited', exitCode: 0 });
      assert.equal(result.outputCompleteness, 'complete');
      assert.deepEqual(result.stdout.trim().split('\n').map(line => JSON.parse(line).kind), ['native-prompt-delivery', 'native-worker-report', 'native-coding-exit']);
      const final = D.readWorkerFinalReport(result.stdout);
      assert.equal(final.status, 'reported');
      if (reviewing) assert.equal(D.readReviewVerdict(result.stdout)?.verdict, final.report.review.verdict);
      return { stdout: result.stdout, final };
    } finally { await supervisor.cancel(sandbox); await supervisor.release(sandbox); }
  } finally { await connection.close(); }
}
async function attempt(index, generation) {
  const taskId = ordering[index], attemptId = taskId + '-' + generation, workspace = join(workspaceRoot, attemptId);
  const identity = { scopeId: 's', runId: 'r', layoutRevision: 'l', taskId, generation, attemptId };
  await store.reserveRunTasks({ commandId: 'reserve-' + attemptId, actor, scopeId: 's', runId: 'r', expectedRevision: (await run()).revision, now: 100, identities: [identity] });
  const context = await new E.TaskStartApplication(store, verifier, authorization).open(identity);
  const selected = execution.tasks[index];
  const db = await openStore('read');
  const seal = E.handoffAgent(context.run, taskId);
  const agentData = seal ? Buffer.from(JSON.stringify(await E.pinnedTaskAgent(db, 's', seal))) : undefined;
  db.close();
  const start = await E.prepareOpenedTaskStart(context, store, artifacts, authorization, { artifacts: { maxInputs: 4, maxBytes: 65536 } }, agentData);
  await mkdir(workspace);
  const note = join(workspace, 'note.txt');
  for (const { source, receipt, patch } of start.patches) {
    await writeFile(note, patch.changes[0].after.text);
    await E.recordAttemptHandoffStart(store, identity, [{ kind: 'workspace-started-from-patch', source, digest: receipt.digest }]);
  }
  const input = async name => {
    const row = start.handoffInputs.find(x => x.target.endsWith(name));
    return row && JSON.parse(await readFile(row.path, 'utf8'));
  };
  const argv = imageId ? ['/workspace/native.cjs', ...A.resolveDockerTaskProfile(selected.profile).argv.slice(1)] : ['fixture'];
  const claim = { owner: 'worker', request: { protocolVersion: 1, identity, workspace, argv } };
  await store.claimDispatch(dispatchAdmission(claim)); await grantTestLaunch(store, claim);
  async function localReport() {
    const text = execFileSync(process.execPath, ['-e', "const input = JSON.parse(require('node:fs').readFileSync(0, 'utf8'));" + script + 'process.stdout.write(JSON.stringify(report));'], { cwd: workspace, encoding: 'utf8',
      input: JSON.stringify({ edit, prompt: selected.profile.parameters.nativeSubscription.promptDelivery.task, context: start.dependencyContext?.text,
        data: await input('_review.json'), agent: await input('_agent.json'), candidate: start.inputs[0]?.receipt.digest }) });
    const collector = finalReportCollector(cli, [], D.workerReportLimits);
    collector.observe(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text } }));
    const final = collector.finish();
    assert.equal(final.status, 'reported');
    assert.deepEqual(final, readFinalReportText(text, []));
    const stdout = JSON.stringify({ schemaVersion: 1, kind: 'native-worker-report', ...final }) + '\n'
      + nativeCodingExitLine({ code: 0, signal: null }, Buffer.byteLength(text), null);
    return { stdout, final };
  }
  const { stdout, final } = imageId ? await bootstrap(selected, claim.request, start) : await localReport();
  await store.retainDispatchOutput(claim, await retain({ schemaVersion: 1, identity, completeness: 'complete', stdout, stderr: '' }));
  await store.finishDispatch(claim, { handle: attemptId, exitCode: 0, interrupted: false });
  const patch = { schemaVersion: 1, kind: 'workspace-patch', identity, source: { schemaVersion: 1, adapter: { id: 'git', version: 1 }, sourceFingerprint: 'c'.repeat(64) },
    baseCommit: 'a'.repeat(40), snapshotDigest: 'b'.repeat(64), exclusions: E.patchExclusions, changes: [{ path: 'note.txt', before: null, after: file(await readFile(note, 'utf8')) }] };
  const receipt = await retain(patch);
  await store.retainDispatchPatch(claim, receipt);
  const done = await evaluate.execute({ schemaVersion: 1, commandId: 'evaluate-' + attemptId, identity, expectedRevision: (await run()).revision });
  const phases = done.snapshot.progress.map(row => row.phase);
  if (start.reviewing && phases[index] === 'pending') {
    assert.deepEqual(E.deriveAcceptanceMetrics(done.command, done.snapshot), []);
    assert.equal(JSON.parse(done.command).evaluation.report.acceptanceChecks, undefined);
  }
  console.log(attemptId, final.report.review?.verdict ?? patch.changes[0].after.text, phases.join('/'));
  return { patch, receipt, phases, identity };
}
try {
  await store.createExecutionPool({ schemaVersion: 1, poolId: 'p', capacity });
  await store.createRun({ commandId: 'create', actor, identity: { runId: 'r', scopeId: 's', layoutRevision: 'l' }, now: 0, graph, execution,
    policy: { schemaVersion: 2, poolId: 'p', capacity, ordering } });
  assert.deepEqual((await attempt(0, 1)).phases, ['accepted', 'pending']);
  assert.equal(D.reviewAllowsDelivery(await run(), ordering[0]), false);
  const first = await attempt(1, 1);
  if (process.argv[2] === 'edit') {
    assert.deepEqual(first.phases, ['accepted', 'awaiting-decision']);
  } else {
    assert.deepEqual(first.phases, ['pending', 'pending']);
    const { patch, receipt, identity } = await attempt(0, 2);
    assert.deepEqual((await attempt(1, 2)).phases, ['accepted', 'accepted']);
    const clock = { sample: () => ({ wallMs: 1000, monotonicMs: 1 }) }, sessions = await A.LocalOsSessionAuthority.create(['s'], 10000, clock);
    const plan = { schemaVersion: 1, baseCommit: patch.baseCommit, commit: 'c'.repeat(40), ref: 'refs/deckent/deliveries/' + 'd'.repeat(64), snapshotDigest: patch.snapshotDigest };
    const stop = new Error('STOP_AT_CARD');
    const delivery = new E.WorkspaceDeliveryApplication({ async preview() { return { patch, receipt, scope: { status: 'unscoped' } }; }, assertScope() {} },
      { async inspect() { return { manifest: { patch: receipt, observation: 'fixture' }, receipt }; } },
      { async observe() { return { head: patch.baseCommit, digest: 'fixture' }; }, async verify() {} },
      { async plan() { return plan; } }, store, sessions, authorization, clock, { async assertAvailable() {}, async confirm(view) {
        const card = deliveryCardText(view, 'tr', view.files, 0);
        assert.match(card, /note.txt/); console.log(card);
        throw stop;
      } });
    await assert.rejects(delivery.deliver({ schemaVersion: 1, commandId: 'deliver', integrationCommandId: 'integrate', identity }), error => error === stop);
  }
} finally { store.close(); }
