import { DatabaseSync } from 'node:sqlite';
import { writeFile, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { expect, vi } from 'vitest';
import { proposeRun } from '../../../src/index.js';
import { configuredTargetQueueTerminal, startConfiguredRuntimeService } from '#composition/core/runtime-service/index.js';
import { createNativeCodingTemplate, DockerSupervisor, readLocalOsIdentity } from '#adapters/index.js';
import { DeliverySummaryApplication, queueCommandIds, type DeliverySummary } from '#engine/index.js';
import type { RunProposal } from '#domain/index.js';
import { clearConfigCache, productResourcePath } from '#platform/index.js';
import { openConfiguredAttemptStore } from './configured-open.js';
import { criterion, git, principals, queueProject, SCOPE, TARGET } from './delivery-queue-fixture.js';
import { terminalApplication } from './approval-terminal.js';
import { livePty } from './live-pty.js';
import { worker } from './container-coding-worker.js';
import { service as named } from './service-build.js';

// One approved job with a work permit on the real service, queue, policy, approval, Git and Docker worker (owner 373).
const roots: string[] = [], cleanup: (() => Promise<unknown>)[] = [];
/** After each test: a service or terminal that outlives its test slows every later one. */
export async function closeJobs() {
  named.build = undefined; worker.removes = ''; for (const close of cleanup.splice(0).reverse()) await close();
  clearConfigCache(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
}
export const CTRL_O = '\u000f', BEAT = 400, CARD = 'Delivery · ', /** The open list's title; the words alone also stand in the command palette while `/deliver` is typed. */ LIST = '/deliver · tasks awaiting delivery';
export async function until<T>(read: () => Promise<T>, done: (value: T) => boolean, label: string, notes: unknown = null): Promise<T> {
  for (const end = Date.now() + 100_000; ; await sleep(150)) { const value = await read(); if (done(value)) return value; if (Date.now() > end) throw new Error(`timed out: ${label} ${JSON.stringify({ value, notes })}`); }
}

/** One approved job with a permit for its parts (t, u, v), each writing its own path, one after the other so that they queue in that order. The service is not running yet. */
const PARTS = ['t', 'u', 'v'], titled = (paths: readonly string[], n: number) => paths.length === 1 ? 'Ship the part' : `Part ${PARTS[n]}`;
export async function job(paths: readonly string[], leaseMs = 2000, /** These parts start from the accepted patch of the one before them. */ chained: readonly string[] = [], /** How often the service runs a conflicting part again. */ reattempts = 1) {
  const f = await queueProject({ roots, prefix: 'dn-permit-tty-', workers: { verify: "require('node:fs').accessSync('note.txt')" }, revision: 'permit-tty', targetQueue: { batchWindowMs: 200, leaseMs, reattempts },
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
    graph: { schemaVersion: 4, revision: 1, criterionDefinitions: [criterion], tasks: paths.map((path, n) => ({ id: PARTS[n]!, kind: 'coding', workClass: 'small', dependencies: PARTS.slice(Math.max(0, n - 1), n).map(taskId => chained.includes(PARTS[n]!) ? { taskId, startFrom: 'accepted-patch' } : taskId), acceptanceCriteria: ['exit'],
      workInput: { schemaVersion: 1, title: titled(paths, n), task: `Write ${path}`, scope: { paths: worker.removes && worker.removes !== path ? [path, worker.removes] : [path] }, acceptance: 'written', model: { channelId: 'fixture', modelId: 'fixture-1', auxiliaryModelIds: [] } } })) } } as unknown as RunProposal;
  const pending = await proposeRun(f.project, proposal, f.options);
  expect(pending.proposal.binding.permit).toMatchObject({ target: { id: TARGET }, tasks: PARTS.slice(0, paths.length) });
  await terminalApplication({ project: f.project, env }, 'decide', SCOPE, { schemaVersion: 1, scopeId: SCOPE, approvalId: pending.proposal.approval!.approvalId, commandId: 'allow', expectedRevision: 0, decision: 'allow', reason: 'within these limits' });
  expect((await proposeRun(f.project, proposal, f.options)).proposal.status).toBe('accepted');
  const notes: unknown[] = [], client = configuredTargetQueueTerminal(f.project, f.options).deliveryQueue;
  const start = async () => {
    const service = await startConfiguredRuntimeService(f.project, { onPage() {}, onError() {}, onRunProgressionError(query, error) { notes.push([query?.runId, error.code]); }, onQueryFailure(event) { notes.push(`${event.code}: ${event.detail}`); } }, { env });
    const stop = async () => { await service.stop(); await service.done; }; cleanup.push(stop); return stop;
  };
  /** Every part accepted, then a new service: its first scan makes the tickets of all parts at once, whatever the lease is. */
  const startAfterWork = async () => { const stop = await start(); await until(async () => { const { store } = await openConfiguredAttemptStore(f.project, f.options); try { return (await store.loadRun(SCOPE, 'r1'))?.state.kind; } finally { store.close(); } }, kind => kind === 'terminal', 'the work ends', notes); await stop(); return start(); };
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
  const terminal = async (beat: number, ...setting: ['off'?] | ['on', /** Time to answer a card, in ms. */ `${number}`]) => { const pty = livePty([process.execPath, resolve('tests/fixtures/permit-terminal-application.mjs'), String(beat), ...setting as string[]], f.project, env, notes); cleanup.push(pty.close); await pty.shows('READY'); return pty; };
  /** The built command on the person's own terminal. */
  const command = (...argv: string[]) => { const pty = livePty([process.execPath, resolve('dist/composition/core/cli/internal/entry.js'), ...argv, '--lang', 'en'], f.project, { ...env, TERM: 'xterm-256color' }, notes); cleanup.push(pty.close); return pty; };
  const files = async () => String(await git(f.target, 'ls-tree', '--name-only', TARGET)).split('\n'), ready = (taskId: string) => until(tickets, rows => rows.some(row => row.identity.taskId === taskId && row.state === 'awaiting-confirmation'), `${taskId} waits`, notes);
  /** The part's ticket that waits on the branch as it is now; one prepared before the branch moved, or a taken-back one, is not it. */
  const standing = async (taskId: string) => { const found = await until(async () => { const tip = String(await git(f.target, 'rev-parse', TARGET)); return (await tickets()).find(row => row.identity.taskId === taskId && row.state === 'awaiting-confirmation' && row.basis?.effective === tip) ?? null; }, row => row !== null, `${taskId} waits on the branch as it is`, notes); return found!; };
  const run = async () => { const { store } = await openConfiguredAttemptStore(f.project, f.options); try { return (await store.loadRun(SCOPE, 'r1'))!; } finally { store.close(); } };
  /** Every named file is on the branch; a timeout names each ticket and Run as it stands. */
  const arrive = async (...names: string[]) => { try { await until(files, rows => names.every(name => rows.includes(name)), names.join(', '), notes); } catch (error) {
    const rows = await tickets(), { store } = await openConfiguredAttemptStore(f.project, f.options);
    try { throw new Error(`${(error as Error).message} ${JSON.stringify([rows.map(row => [row.identity.taskId, row.state, row.outcome, row.reason]), (await store.loadRun(SCOPE, 'r1'))?.progress,
      ...await Promise.all(rows.map(async row => { const run = await store.loadRun(SCOPE, queueCommandIds({ request: { identity: { scopeId: SCOPE }, commandId: row.commandId } } as never).verificationRun); return [run?.state, run?.progress]; }))])}`, { cause: error }); } finally { store.close(); } } };
  return { ...f, run, standing, arrive, command, files, ready, start, startAfterWork, tickets, notes, terminal, audit, head: () => git(f.target, 'rev-parse', TARGET), waiting: () => until(tickets, rows => rows.some(row => row.state === 'awaiting-confirmation'), 'a ticket waits for its confirmation', notes) };
}
/** The model evidence a container command cannot give is stated. */
export function stateModelEvidence() { const real = DeliverySummaryApplication.prototype.describe; vi.spyOn(DeliverySummaryApplication.prototype, 'describe').mockImplementation(async function (this: DeliverySummaryApplication, ...args) {
  const summary = await real.apply(this, args); return summary && { ...summary, model: { state: 'available', requested: { channelId: 'fixture', modelId: 'fixture-1' }, verdict: 'verified' } } as DeliverySummary; });
}
export { SCOPE };
