import { DatabaseSync } from 'node:sqlite';
import { writeFile, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { proposeRun } from '../../../src/index.js';
import { configuredTargetQueueTerminal, startConfiguredRuntimeService } from '#composition/core/runtime-service/index.js';
import { createNativeCodingTemplate, DockerSupervisor, readLocalOsIdentity } from '#adapters/index.js';
import { DeliverySummaryApplication, queueCommandIds, type DeliverySummary } from '#engine/index.js';
import type { ExecutionProfileDefinition, RunProposal } from '#domain/index.js';
import { clearConfigCache, productResourcePath } from '#platform/index.js';
import { openConfiguredAttemptStore } from '../support/configured-open.js';
import { criterion, git, principals, queueProject, SCOPE, TARGET } from '../support/delivery-queue-fixture.js';
import { terminalApplication } from '../support/approval-terminal.js';
import { livePty } from '../support/live-pty.js';

// Owner 373 end to end (walk finding: a card that opened by itself did not end the permit): the real service, queue, policy, approval, Git and Docker
// worker, and the built terminal on its own PTY with its production permit wiring. Two stand-ins only: the coding template compiles to a container command
// instead of a provider's CLI, and the model evidence such a command cannot give is stated.
const worker = vi.hoisted(() => ({ parameters: {} as Record<string, unknown> }));
const REPORT = (path: string) => ({ schemaVersion: 1, kind: 'native-worker-report', status: 'reported', report: { schemaVersion: 1, summary: 'written', changedFiles: [path], checks: [], openIssues: [] } });
vi.mock('#adapters/index.js', async original => ({ ...await original<object>(), compileNativeCodingWorkInput: (template: ExecutionProfileDefinition, input: { scope: { paths: string[] } }) => ({ ...template, adapter: { id: 'docker', version: 2 },
  parameters: { ...worker.parameters, billingAxis: 'local', argv: ['node', '-e', `require('node:fs').writeFileSync(${JSON.stringify(input.scope.paths[0])},'{}\\n');console.log(${JSON.stringify(JSON.stringify(REPORT(input.scope.paths[0]!)))})`] } }) }));
const roots: string[] = [], cleanup: (() => Promise<unknown>)[] = [];
afterAll(async () => { // the parts run at the same time, so their fixtures end together
  for (const close of cleanup.splice(0).reverse()) await close();
  vi.restoreAllMocks(); clearConfigCache(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});
const CTRL_O = '\u000f', BEAT = 400, CARD = 'Delivery · ';
async function until<T>(read: () => Promise<T>, done: (value: T) => boolean, label: string, notes: unknown = null): Promise<T> {
  for (const end = Date.now() + 45_000; ; await sleep(150)) { const value = await read(); if (done(value)) return value; if (Date.now() > end) throw new Error(`timed out: ${label} ${JSON.stringify({ value, notes })}`); }
}

/** One approved job with a permit for its single part, which writes `path`. The service is not running yet. */
async function job(path: string) {
  const f = await queueProject({ roots, prefix: 'dn-permit-tty-', workers: { verify: "require('node:fs').accessSync('note.txt')" }, revision: 'permit-tty', targetQueue: { batchWindowMs: 500, leaseMs: 2000 },
    config: { runRuntime: { pollIntervalMs: 100, failureBackoffMs: 500 }, toolchains: { update: { atStartup: false, intervalMs: 0 } } } });
  const file = join(f.project, '.deckent/config.json'), config = JSON.parse(await readFile(file, 'utf8')), registry = config.admission.registry;
  const { argv: _argv, ...docker } = registry.profiles[0].parameters; void _argv; worker.parameters = docker;
  const template = createNativeCodingTemplate(docker, { provider: 'codex', cliVersion: 'codex-cli 0.167.0', discovery: { schemaVersion: 1, mode: 'disabled' }, permissionMode: 'unattended' });
  registry.profiles.push(template); registry.kinds.push({ kind: 'coding', profile: { id: template.id, version: template.version } });
  config.execution.adoption.workPermit = { schemaVersion: 1, enabled: true, validityMs: 600_000, coveredClasses: 'small-and-feature' };
  await writeFile(file, JSON.stringify(config)); clearConfigCache();
  const policyPath = productResourcePath(f.layout, 'policy'), policy = JSON.parse(await readFile(policyPath, 'utf8'));
  policy.grants.push({ id: 'approval', effect: 'allow', actions: ['inspect', 'decide'], scopes: [SCOPE], principals, resource: { kind: 'approval', ids: 'all' } });
  await writeFile(policyPath, JSON.stringify(policy), { mode: 0o600 });
  const { id, issuer, subject } = readLocalOsIdentity(), env = f.options.env;
  const proposal = { schemaVersion: 1, commandId: 'propose', proposalId: 'plan', scopeId: SCOPE, runId: 'r1', proposer: { id, issuer, subject }, source: { kind: 'human' }, budgetCeiling: { currency: 'USD', limitMinorUnits: 200 }, requiredPermissions: [],
    graph: { schemaVersion: 4, revision: 1, criterionDefinitions: [criterion], tasks: [{ id: 't', kind: 'coding', workClass: 'small', dependencies: [], acceptanceCriteria: ['exit'],
      workInput: { schemaVersion: 1, title: 'Ship the part', task: `Write ${path}`, scope: { paths: [path] }, acceptance: 'written', model: { channelId: 'fixture', modelId: 'fixture-1', auxiliaryModelIds: [] } } }] } } as unknown as RunProposal;
  const pending = await proposeRun(f.project, proposal, f.options);
  expect(pending.proposal.binding.permit).toMatchObject({ target: { id: TARGET }, tasks: ['t'] });
  await terminalApplication({ project: f.project, env }, 'decide', SCOPE, { schemaVersion: 1, scopeId: SCOPE, approvalId: pending.proposal.approval!.approvalId, commandId: 'allow', expectedRevision: 0, decision: 'allow', reason: 'within these limits' });
  expect((await proposeRun(f.project, proposal, f.options)).proposal.status).toBe('accepted');
  const notes: unknown[] = [], client = configuredTargetQueueTerminal(f.project, f.options).deliveryQueue;
  const start = async () => {
    const service = await startConfiguredRuntimeService(f.project, { onPage() {}, onError() {}, onRunProgressionError(query, error) { notes.push([query?.runId, error.code]); }, onQueryFailure(event) { notes.push(event.code); } }, { env });
    const stop = async () => { await service.stop(); await service.done; }; cleanup.push(stop); return stop;
  };
  const tickets = async () => (await client.listTargetQueue({ schemaVersion: 1, scopeId: SCOPE, after: null, limit: 16 })).records;
  cleanup.push(async () => {
    const opened = await openConfiguredAttemptStore(f.project, f.options), db = new DatabaseSync(opened.path, { readOnly: true });
    try {
      const commands = db.prepare('SELECT command_id id FROM target_queue').all().map(row => String(row.id));
      for (const runId of ['r1', ...commands.map(commandId => queueCommandIds({ request: { identity: { scopeId: SCOPE }, commandId } } as never).verificationRun)]) for (const binding of (await opened.store.loadRun(SCOPE, runId))?.bindings ?? []) {
        const record = await opened.store.loadBoundDispatch(binding.identity); if (!record) continue;
        const supervisor = await DockerSupervisor.restoreProfile(record.profile); await supervisor.cancel(record.request); await supervisor.release(record.request);
      }
    } finally { db.close(); opened.store.close(); }
  });
  const audit = async (kind: string) => { const { path: ledger, store } = await openConfiguredAttemptStore(f.project, f.options); store.close(); const db = new DatabaseSync(ledger, { readOnly: true });
    try { return db.prepare('SELECT record FROM audit_events WHERE kind=? ORDER BY sequence').all(kind).map(row => (JSON.parse(String(row.record)).event as { subject: object }).subject); } finally { db.close(); } };
  const terminal = async (beat: number) => { const pty = livePty([process.execPath, resolve('tests/fixtures/permit-terminal-application.mjs'), String(beat)], f.project, env); cleanup.push(pty.close); await pty.shows('READY'); return pty; };
  return { ...f, start, tickets, notes, terminal, audit, head: () => git(f.target, 'rev-parse', TARGET), waiting: () => until(tickets, rows => rows.some(row => row.state === 'awaiting-confirmation'), 'a ticket waits for its confirmation', notes) };
}
beforeAll(() => { const real = DeliverySummaryApplication.prototype.describe; vi.spyOn(DeliverySummaryApplication.prototype, 'describe').mockImplementation(async function (this: DeliverySummaryApplication, ...args) {
  const summary = await real.apply(this, args); return summary && { ...summary, model: { state: 'available', requested: { channelId: 'fixture', modelId: 'fixture-1' }, verdict: 'verified' } } as DeliverySummary; }); });

describe.skipIf(process.platform !== 'linux' || !process.env['DECKENT_TEST_DOCKER_IMAGE'])('a job permit at the open terminal', { timeout: 170_000, concurrent: true }, () => {
  it('a part inside the permit arrives without a card and is no longer listed as waiting', async () => {
    const f = await job('note.txt'); await f.start(); const tty = await f.terminal(BEAT);
    await tty.type('/do ship it\r'); await until(f.head, head => head !== f.base, 'the permit delivers', f.notes); await tty.shows('Delivered: Ship the part', 10_000).catch(() => tty.shows('Delivered under your permit: part t'));
    await tty.type('/deliver\r'); await tty.shows('No task awaits delivery');
    expect(tty.output()).not.toContain(CARD); expect(await f.audit('work-permit-refused')).toEqual([]); expect(await f.audit('work-permit-decision')).toHaveLength(1);
  });
  it('a sensitive part opens its card after the question is recorded; no ends the permit for it across beats and a service restart, a later yes delivers', async () => {
    const f = await job('package.json'), stop = await f.start(), tty = await f.terminal(BEAT);
    await tty.type('/do ship it\r'); await tty.shows('it touches a place that always asks'); expect(await f.audit('work-permit-refused')).toMatchObject([{ runId: 'r1', taskId: 't', cause: 'asked' }]);
    await tty.type(CTRL_O); await tty.shows('WINDOW-FOCUS'); await tty.type('n'); await sleep(BEAT * 5);
    await stop(); await f.start(); await f.waiting(); await sleep(BEAT * 5); expect(await f.head()).toBe(f.base);
    await tty.type('/deliver\r'); await tty.shows('it touches a place that always asks'); await tty.shows('Awaiting human confirmation');
    await tty.type('y'); await tty.shows('y write this'); await tty.type('y'); await tty.shows('Adopt the verified'); await tty.type('y');
    await until(f.head, head => head !== f.base, 'the person delivers', f.notes); expect(await f.audit('work-permit-decision')).toEqual([]);
  });
  it('a part inside the permit that the person opened first and declined is never delivered by the permit', async () => {
    const f = await job('note.txt'); await f.start(); await f.waiting(); const first = await f.terminal(3_600_000);
    await first.type('/deliver\r'); await first.shows(CARD); await until(() => f.audit('work-permit-refused'), rows => rows.length === 1, 'the question is recorded'); await first.type('n'); await sleep(500); await first.close();
    const later = await f.terminal(BEAT); await later.type('/do ship it\r'); await sleep(BEAT * 8); expect(await f.head()).toBe(f.base); expect(await f.audit('work-permit-decision')).toEqual([]);
  });
});
