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
}, 60_000);
const CTRL_O = '\u000f', BEAT = 400, CARD = 'Delivery · ';
async function until<T>(read: () => Promise<T>, done: (value: T) => boolean, label: string, notes: unknown = null): Promise<T> {
  for (const end = Date.now() + 100_000; ; await sleep(150)) { const value = await read(); if (done(value)) return value; if (Date.now() > end) throw new Error(`timed out: ${label} ${JSON.stringify({ value, notes })}`); }
}

/** One approved job with a permit for its parts (t, u, v), each writing its own path, one after the other so that they queue in that order. The service is not running yet. */
const PARTS = ['t', 'u', 'v'], titled = (paths: readonly string[], n: number) => paths.length === 1 ? 'Ship the part' : `Part ${PARTS[n]}`;
async function job(paths: readonly string[], leaseMs = 2000, /** Each part starts from the accepted patch of the one before it. */ chained = false) {
  const f = await queueProject({ roots, prefix: 'dn-permit-tty-', workers: { verify: "require('node:fs').accessSync('note.txt')" }, revision: 'permit-tty', targetQueue: { batchWindowMs: 500, leaseMs },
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
    graph: { schemaVersion: 4, revision: 1, criterionDefinitions: [criterion], tasks: paths.map((path, n) => ({ id: PARTS[n]!, kind: 'coding', workClass: 'small', dependencies: PARTS.slice(Math.max(0, n - 1), n).map(taskId => chained ? { taskId, startFrom: 'accepted-patch' } : taskId), acceptanceCriteria: ['exit'],
      workInput: { schemaVersion: 1, title: titled(paths, n), task: `Write ${path}`, scope: { paths: [path] }, acceptance: 'written', model: { channelId: 'fixture', modelId: 'fixture-1', auxiliaryModelIds: [] } } })) } } as unknown as RunProposal;
  const pending = await proposeRun(f.project, proposal, f.options);
  expect(pending.proposal.binding.permit).toMatchObject({ target: { id: TARGET }, tasks: PARTS.slice(0, paths.length) });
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
  /** The built command on the person's own terminal. */
  const command = (...argv: string[]) => { const pty = livePty([process.execPath, resolve('dist/composition/core/cli/internal/entry.js'), ...argv, '--lang', 'en'], f.project, { ...env, TERM: 'xterm-256color' }); cleanup.push(pty.close); return pty; };
  const files = async () => String(await git(f.target, 'ls-tree', '--name-only', TARGET)).split('\n'), ready = (taskId: string) => until(tickets, rows => rows.some(row => row.identity.taskId === taskId && row.state === 'awaiting-confirmation'), `${taskId} waits`, notes);
  return { ...f, command, files, ready, start, tickets, notes, terminal, audit, head: () => git(f.target, 'rev-parse', TARGET), waiting: () => until(tickets, rows => rows.some(row => row.state === 'awaiting-confirmation'), 'a ticket waits for its confirmation', notes) };
}
beforeAll(() => { const real = DeliverySummaryApplication.prototype.describe; vi.spyOn(DeliverySummaryApplication.prototype, 'describe').mockImplementation(async function (this: DeliverySummaryApplication, ...args) {
  const summary = await real.apply(this, args); return summary && { ...summary, model: { state: 'available', requested: { channelId: 'fixture', modelId: 'fixture-1' }, verdict: 'verified' } } as DeliverySummary; }); });

const linuxDocker = describe.skipIf(process.platform !== 'linux' || !process.env['DECKENT_TEST_DOCKER_IMAGE']);
linuxDocker('a job permit at the open terminal', { timeout: 240_000, concurrent: true }, () => {
  it('a part inside the permit arrives without a card and is no longer listed as waiting', async () => {
    const f = await job(['note.txt']); await f.start(); const tty = await f.terminal(BEAT);
    await tty.type('/do ship it\r'); await until(f.head, head => head !== f.base, 'the permit delivers', f.notes); await tty.shows('Delivered: Ship the part', 10_000).catch(() => tty.shows('Delivered under your permit: part t'));
    await tty.type('/deliver\r'); await tty.shows('No task awaits delivery');
    expect(tty.output()).not.toContain(CARD); expect(await f.audit('work-permit-refused')).toEqual([]); expect(await f.audit('work-permit-decision')).toHaveLength(1);
  });
  it('a sensitive part opens its card after the question is recorded; no ends the permit for it across beats and a service restart, a later yes delivers', async () => {
    const f = await job(['package.json']), stop = await f.start(), tty = await f.terminal(BEAT);
    await tty.type('/do ship it\r'); await tty.shows('it touches a place that always asks'); expect(await f.audit('work-permit-refused')).toMatchObject([{ runId: 'r1', taskId: 't', cause: 'asked' }]);
    await tty.type(CTRL_O); await tty.shows('WINDOW-FOCUS'); await tty.type('n'); await tty.shows('It left the delivery queue'); await sleep(BEAT * 5);
    await stop(); await f.start(); await sleep(BEAT * 5); expect(await f.head()).toBe(f.base); expect((await f.tickets()).map(row => row.state)).toEqual(['cancelled']); // the service makes no new one
    await tty.type('/deliver\r'); await tty.shows('y prepare a queue ticket'); await tty.type('y'); await f.waiting(); await tty.type('r'); await tty.shows('Awaiting human confirmation');
    await tty.type('y'); await tty.shows('y write this'); await tty.type('y'); await tty.shows('Adopt the verified'); await tty.type('y');
    await until(f.head, head => head !== f.base, 'the person delivers', f.notes); expect(await f.audit('work-permit-decision')).toEqual([]);
  });
  it('a part inside the permit that the person opened first and declined is never delivered by the permit', async () => {
    const f = await job(['note.txt']); await f.start(); await f.waiting(); const first = await f.terminal(3_600_000);
    await first.type('/deliver\r'); await first.shows(CARD); await until(() => f.audit('work-permit-refused'), rows => rows.length === 1, 'the question is recorded'); await first.type('n'); await sleep(500); await first.close();
    const later = await f.terminal(BEAT); await later.type('/do ship it\r'); await sleep(BEAT * 8); expect(await f.head()).toBe(f.base); expect(await f.audit('work-permit-decision')).toEqual([]);
  });
  // Attack review r1 (2026-12-26): a no, a set-aside or no answer for one part of the job, with other parts behind it.
  it('a no to the middle part takes only that part out: the first and the last arrive under the permit', async () => {
    const f = await job(['first.txt', 'package.json', 'last.txt']); await f.start(); const tty = await f.terminal(BEAT);
    await tty.type('/do ship it\r'); await tty.shows('it touches a place that always asks', 90_000); await f.ready('u'); await tty.type(CTRL_O); await tty.shows('WINDOW-FOCUS'); await tty.type('r'); await sleep(1500); await tty.type('y'); await tty.shows('y write this'); await tty.type('n'); await tty.shows('Not delivered: Part u');
    await until(f.files, rows => rows.includes('first.txt') && rows.includes('last.txt'), 'the other parts arrive', f.notes); await sleep(BEAT * 5);
    expect(await f.files()).not.toContain('package.json'); expect(await f.audit('work-permit-decision')).toMatchObject([{ taskId: 't' }, { taskId: 'v' }]);
  });
  it('a part set aside does not go with the yes on another part\'s card', async () => {
    const f = await job(['package.json', 'package-lock.json'], 60_000); await f.start(); await f.ready('t'); await f.ready('u'); const aside = f.command('task', 'integration-dismiss', '--scope', SCOPE, '--run', 'r1', '--task', 'u'); await aside.shows('Set aside:');
    const tty = await f.terminal(BEAT); await tty.type('/deliver\r'); await tty.shows('tasks awaiting delivery'); await tty.type('\r'); await tty.shows('Awaiting human confirmation'); await tty.type('y'); await tty.shows('y write this'); await tty.type('y'); await tty.shows('Adopt the verified'); await tty.type('y');
    await until(f.files, rows => rows.includes('package.json'), 'the asked part arrives', f.notes); await sleep(BEAT * 10);
    expect(await f.files()).not.toContain('package-lock.json'); expect((await f.tickets()).filter(row => row.identity.taskId === 'u').map(row => row.state)).toEqual(['cancelled']);
  });
  it('behind an unanswered card the terminal names the part that needs the answer; after it the permit goes on', async () => {
    const f = await job(['package.json', 'later.txt']); await f.start(); await f.ready('t'); const tty = await f.terminal(BEAT); await tty.type('/do ship it\r'); await tty.shows('Part u: First your answer is needed for part t', 90_000); await tty.shows('deliver --scope s --run r1 --task t');
    expect(tty.output()).not.toContain('Being delivered under your permit: Part u'); expect(await f.head()).toBe(f.base); await f.ready('t');
    const cli = f.command('task', 'deliver', '--scope', 's', '--run', 'r1', '--task', 't'); // the printed line
    await cli.shows('Write refs/heads/dogfood/adopted?'); await cli.type('y'); await cli.shows('Move refs/heads/dogfood/adopted'); await cli.type('y');
    await until(f.files, rows => rows.includes('package.json') && rows.includes('later.txt'), 'both parts arrive', f.notes); expect(await f.audit('work-permit-decision')).toMatchObject([{ taskId: 'u' }]);
  });
  // Owner decision 12 (2026-12-26): a part built on a declined part's patch carries that patch, so its card says so before the yes, on every card path.
  it('the card of a part that starts from a declined or set-aside part says before the yes that it carries that change', async () => {
    const f = await job(['package.json', 'next.txt'], 2000, true); await f.start(); await f.ready('t');
    const no = f.command('task', 'deliver', '--scope', SCOPE, '--run', 'r1', '--task', 't'); await no.shows('Write refs/heads/dogfood/adopted?'); await no.type('n'); await no.shows('It left the delivery queue');
    const declined = 'This part also contains the change of t, which you said No to', ticket = (await f.ready('u')).find(row => row.identity.taskId === 'u')!.commandId;
    const card = f.command('task', 'deliver', '--scope', SCOPE, '--run', 'r1', '--task', 'u'); await card.shows('Write refs/heads/dogfood/adopted?'); expect(card.output()).toContain(declined); await card.close();
    const batch = f.command('task', 'integration-queue-confirm', '--scope', SCOPE, '--command-id', ticket); await batch.shows('Exact batch'); expect(batch.output()).toContain(declined); await batch.close();
    const aside = f.command('task', 'integration-dismiss', '--scope', SCOPE, '--run', 'r1', '--task', 't'); await aside.shows('Set aside:'); await f.ready('u');
    const later = f.command('task', 'deliver', '--scope', SCOPE, '--run', 'r1', '--task', 'u'); await later.shows('Write refs/heads/dogfood/adopted?'); expect(later.output()).toContain('This part also contains the change of t, which you set aside');
    await later.close(); await f.ready('u'); const tty = await f.terminal(BEAT); await tty.type('/deliver\r'); await tty.shows('tasks awaiting delivery'); await tty.type('\r'); await tty.shows('This part also contains');
    expect(await f.head()).toBe(f.base);
  });
});
// Alone: three parts verified one by one do not fit the wait beside the others.
linuxDocker('two answers in a row at the open terminal', { timeout: 240_000 }, () => {
  // Attack review r2 (2026-12-26), F1: the first no parks the ticket behind it, so the second no finds none to cancel.
  it('two noes one after the other: neither part comes back by itself and the last part arrives under the permit', async () => {
    const f = await job(['package.json', 'package-lock.json', 'last.txt'], 60_000); await f.start(); await f.ready('u'); const tty = await f.terminal(BEAT);
    await tty.type('/do ship it\r'); await tty.shows('it touches a place that always asks'); await sleep(2500); await tty.type(CTRL_O); await tty.shows('WINDOW-FOCUS'); await tty.type('n'); await tty.shows('Not delivered: Part t'); await sleep(1500); await tty.type(CTRL_O); await sleep(1200); await tty.type('n'); await tty.shows('Not delivered: Part u');
    await until(f.files, rows => rows.includes('last.txt'), 'the last part arrives', f.notes); await sleep(BEAT * 10);
    expect((await f.tickets()).filter(row => row.identity.taskId !== 'v').map(row => row.state).filter(state => state !== 'cancelled' && state !== 'parked')).toEqual([]); expect(await f.files()).not.toContain('package-lock.json');
  });
});
