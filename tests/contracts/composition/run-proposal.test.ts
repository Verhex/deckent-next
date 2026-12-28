import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { proposeRun, inspectRunProposal, inspectRun, configuredApproval } from '../../../src/index.js';
import { openConfiguredAttemptStore } from '../support/configured-open.js';
import { readLocalOsIdentity } from '#adapters/index.js';
import { createProviderSpendAccount, createProviderSpendCheckpoint } from '#engine/index.js';
import { approvalRecordSchema, CORE_WORK_CLASSES } from '#domain/index.js';
import { clearConfigCache, ErrorRegistry, resolveGlobalConfigPaths } from '#platform/index.js';
import { fixtureDockerRegistry } from '../support/execution-registry.js';
import { brainProposalLines, readApprovedWork, startApprovedWork } from '#surfaces/core/run-planning/index.js';
import { proposalFixture } from '../support/run-proposal.js';
import { unsetRunnerMarkers } from '../support/person-env.js';

// Only the terminal is a stand-in, and only while `person.present`; decision, ledger and admission stay real.
const person = vi.hoisted(() => ({ present: false }));
vi.mock('#adapters/core/local-principal/internal/interactive.js', async importOriginal => {
  const original = await importOriginal<typeof import('#adapters/core/local-principal/internal/interactive.js')>();
  return { ...original, attestLocalInteractiveTerminal: async (...args: Parameters<typeof original.attestLocalInteractiveTerminal>) => person.present || original.attestLocalInteractiveTerminal(...args) };
});
const roots: string[] = [];
afterEach(async () => { clearConfigCache(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
async function fixture(standing: boolean, withBudget = true) {
  const root = await mkdtemp(join(tmpdir(), 'deckent-proposal-sdk-')); roots.push(root);
  const project = join(root, 'project'), data = join(root, 'data'); await mkdir(join(project, '.deckent'), { recursive: true, mode: 0o700 });
  const workClasses = { schemaVersion: 2, revision: 'business-v1', classes: [{ id: 'business', parentClassId: 'small', defaultEffort: 'high',
    proposalAdmission: { risk: 'low', standingAdmission: standing }, acceptanceProfile: { schemaVersion: 1, version: 1, criterionTypes: ['completion'],
      evidenceTypes: ['verification-result'], rubric: [{ criterionType: 'completion', evidenceTypes: ['verification-result'], weight: 1 }],
      ceilingRules: [], decisionThresholds: { rejectBelow: 0.2, acceptAt: 1 } } }], bindings: [{ kind: 'purchase', classId: 'business' }] };
  await writeFile(join(project, '.deckent/config.json'), JSON.stringify({ layout: { root: data }, admission: { poolId: 'p', executionSlots: 1, inFlightSlots: 2,
    ordering: 'input-order', registry: { ...fixtureDockerRegistry(['purchase']), workClasses } } }));
  const options = { env: { HOME: join(root, 'home'), USERPROFILE: join(root, 'home') } };
  const { store, path } = await openConfiguredAttemptStore(project, options);
  await store.createExecutionPool({ schemaVersion: 1, poolId: 'p', capacity: { executionSlots: 2, inFlightSlots: 2 } }); store.close();
  const { id, issuer, subject } = readLocalOsIdentity(), proposer = { id, issuer, subject }, principals = [{ issuer, subject }];
  await writeFile(join(data, 'policy.json'), JSON.stringify({ schemaVersion: 1, revision: 'p1', restrictions: [], grants: [
    { id: 'run', effect: 'allow', actions: ['create', 'inspect'], scopes: ['s'], principals, resource: { kind: 'run', ids: ['r', 'another'] } },
    { id: 'pool', effect: 'allow', actions: ['use'], scopes: ['s'], principals, resource: { kind: 'pool', ids: ['p'] } },
    { id: 'budget', effect: 'allow', actions: ['inspect'], scopes: ['s'], principals, resource: { kind: 'provider-spend-account', ids: ['scope-budget'] } },
    { id: 'approval', effect: 'allow', actions: ['inspect', 'decide'], scopes: ['s'], principals, resource: { kind: 'approval', ids: 'all' } },
  ] }), { mode: 0o600 });
  if (withBudget) {
    const account = createProviderSpendAccount({ schemaVersion: 1, scopeId: 's', budgetId: 'scope-budget', revision: 1, currency: 'USD', limitMinorUnits: 1000 });
    const checkpoint = createProviderSpendCheckpoint(account, 1, 0), db = new DatabaseSync(path);
    try { db.prepare('INSERT INTO provider_spend_accounts(scope_id,revision,reservation_count,digest,record) VALUES(?,?,?,?,?)').run('s', 1, 0, checkpoint.digest, JSON.stringify(account)); }
    finally { db.close(); }
  }
  return { project, data, path, options, proposal: proposalFixture('business', proposer) };
}
it.skipIf(process.platform === 'win32')('public SDK produces durable proposal → sealed decision → one existing Run admission and inspect surfaces', async () => {
  const f = await fixture(true), first = await proposeRun(f.project, f.proposal, f.options);
  expect(first.proposal.status).toBe('accepted'); expect(first.runtimeTotalSpendEnforced).toBe(false);
  expect((await inspectRunProposal(f.project, { schemaVersion: 1, scopeId: 's', runId: 'r', commandId: 'propose' }, f.options))!.proposal).toEqual(first.proposal);
  expect((await inspectRun(f.project, { schemaVersion: 1, scopeId: 's', runId: 'r' }, f.options)).run!.proposal).toEqual(first.proposal.binding);
  expect(await proposeRun(f.project, f.proposal, f.options)).toEqual(first);
  const db = new DatabaseSync(f.path, { readOnly: true });
  try {
    for (const table of ['runs', 'run_receipts', 'run_execution_intents']) expect(db.prepare(`SELECT count(*) AS n FROM ${table}`).get()!.n).toBe(1);
    expect(db.prepare("SELECT count(*) AS n FROM audit_events WHERE kind='authority-decision'").get()!.n).toBe(1);
    expect(db.prepare('SELECT count(*) AS n FROM run_proposal_receipts').get()!.n).toBe(2);
  } finally { db.close(); }
});
it.skipIf(process.platform !== 'linux')('unmarked configured SDK proposal remains pending; headless decisions keep the TTY gate intact', async () => {
  const f = await fixture(false), pending = await proposeRun(f.project, f.proposal, f.options);
  expect(pending.proposal.status).toBe('pending');
  for (const decision of ['allow', 'deny']) await expect(configuredApproval(f.project, 'decide', { schemaVersion: 1, commandId: 'headless-' + decision,
    scopeId: 's', approvalId: pending.proposal.approval!.approvalId, expectedRevision: 0, decision, reason: 'Headless SDK attempt' }, f.options))
    .rejects.toMatchObject({ code: 'APPROVAL_INTERACTIVE_REQUIRED' });
  expect((await proposeRun(f.project, f.proposal, f.options)).proposal).toEqual(pending.proposal);
  expect((await inspectRun(f.project, { schemaVersion: 1, scopeId: 's', runId: 'r' }, f.options)).run).toBeNull();
});
it.skipIf(process.platform === 'win32')('with the delivery permit on, the stored card says why the job has none; the proposal record gains nothing', async () => {
  const f = await fixture(false), file = join(f.project, '.deckent/config.json'), config = JSON.parse(await readFile(file, 'utf8'));
  config.execution = { git: { gitExecutable: 'git', timeoutMs: 5000 }, adoption: { workPermit: { schemaVersion: 1, enabled: true, validityMs: 3_600_000 } } };
  await writeFile(file, JSON.stringify(config)); clearConfigCache();
  const pending = await proposeRun(f.project, f.proposal, f.options); expect(pending.proposal.status).toBe('pending');
  expect(pending.proposal.binding).not.toHaveProperty('permit'); expect(pending.proposal.binding).not.toHaveProperty('permitOmitted');
  const db = new DatabaseSync(f.path, { readOnly: true });
  try { expect(JSON.stringify(db.prepare('SELECT * FROM approvals').all())).toContain('no branch a permit may deliver to'); } finally { db.close(); }
  config.execution.adoption.workPermit.enabled = false; await writeFile(file, JSON.stringify(config)); clearConfigCache();
  expect((await proposeRun(f.project, f.proposal, f.options)).proposal).toEqual(pending.proposal); // The words follow the setting; the request does not.
});
it.skipIf(process.platform === 'win32')('no configured budget is a durable typed refusal with no Run', async () => {
  const f = await fixture(true, false), rejected = await proposeRun(f.project, f.proposal, f.options);
  expect(rejected.proposal).toMatchObject({ status: 'rejected', reason: 'RUN_PROPOSAL_BUDGET_MISSING' });
  expect((await inspectRun(f.project, { schemaVersion: 1, scopeId: 's', runId: 'r' }, f.options)).run).toBeNull();
});

it.skipIf(process.platform === 'win32')('B17b: SDK proposal refusals carry the effective work classes and localized next step without starting work', async () => {
  const f = await fixture(true), allowed = [...CORE_WORK_CLASSES.classes.map(row => row.id), 'business'].join(', ');
  for (const workClass of ['not-registered', undefined]) {
    const task = { ...f.proposal.graph.tasks[0]! }; delete task.workClass;
    const input = { ...f.proposal, commandId: workClass ?? 'missing', proposalId: workClass ?? 'missing',
      graph: { ...f.proposal.graph, tasks: [{ ...task, ...(workClass ? { workClass } : {}) }] } };
    const result = await proposeRun(f.project, input, f.options);
    expect(result.proposal.status).toBe('rejected');
    expect(result.proposal.reason).toBe(workClass ? 'WORK_CLASS_NOT_REGISTERED' : 'RUN_PROPOSAL_WORK_CLASS_REQUIRED');
    expect(result.reasonParams).toEqual({ allowed });
    for (const locale of ['en', 'tr'] as const) expect(ErrorRegistry.createError(result.proposal.reason!, { params: result.reasonParams, locale }).message).toContain(allowed);
    expect((await proposeRun(f.project, input, f.options)).reasonParams).toEqual({ allowed });
  }
  const db = new DatabaseSync(f.path);
  try { expect(db.prepare('SELECT count(*) AS n FROM runs').get()!.n).toBe(0); }
  finally { db.close(); }
});

it.skipIf(process.platform === 'win32')('an active job alone does not block standing admission without a recorded request summary', async () => {
  const f = await fixture(true);
  const first = await proposeRun(f.project, f.proposal, f.options);
  const second = { ...f.proposal, commandId: 'second', proposalId: 'second', runId: 'another' };
  const next = await proposeRun(f.project, second, f.options);
  expect(next.proposal.status).toBe('accepted');
  expect(next.proposal.approval).toBeNull();
  expect(next.run?.runId).toBe(second.runId);
  expect((await proposeRun(f.project, second, f.options)).proposal).toEqual(next.proposal);
  expect(await proposeRun(f.project, f.proposal, f.options)).toEqual(first);
});

it.skipIf(process.platform === 'win32')('uses the exact previous command as a single shell argument on the approval card', async () => {
  const f = await fixture(true);
  const previous = { ...f.proposal, commandId: "purchase  O'Brien" };
  await proposeRun(f.project, previous, f.options);
  const policy = join(f.data, 'policy.json');
  const current = JSON.parse(await readFile(policy, 'utf8'));
  current.grants[0].actions = ['inspect'];
  current.grants.push({ ...current.grants[0], id: 'create', actions: ['create'], effect: 'require-approval' });
  await writeFile(policy, JSON.stringify(current));
  const next = await proposeRun(f.project, { ...f.proposal, commandId: 'second', proposalId: 'second', runId: 'another' }, f.options);
  const card = await configuredApproval(f.project, 'inspect', { schemaVersion: 1, scopeId: 's', approvalId: next.proposal.approval!.approvalId }, f.options);
  expect(card).toMatchObject({ request: { summary: expect.stringContaining("--command-id 'purchase  O'\\''Brien'") } });
});

it.skipIf(process.platform !== 'linux')('after the requester\'s own yes in a terminal the stored proposal starts one Run; another requester only reads what is left', async () => {
  const f = await fixture(false), pending = await proposeRun(f.project, f.proposal, f.options);
  person.present = true; unsetRunnerMarkers();
  const record = approvalRecordSchema.parse(await configuredApproval(f.project, 'decide', { schemaVersion: 1, commandId: 'yes',
    scopeId: 's', approvalId: pending.proposal.approval!.approvalId, expectedRevision: 0, decision: 'allow', reason: 'Start it' }, f.options).finally(() => { person.present = false; vi.unstubAllEnvs(); }));
  const read = async () => (await inspectRun(f.project, { schemaVersion: 1, scopeId: 's', runId: 'r' }, f.options)).run;
  expect(await read()).toBeNull();
  const ports = { proposeRun, inspectRunProposal }, start = async (value: typeof record, locale: 'en' | 'tr' = 'en') => (await startApprovedWork(value, ports, f.project, f.options, locale))?.text ?? null;
  const other = { ...record, request: { ...record.request, requester: { ...record.request.requester, subject: 'someone-else' } } } as typeof record;
  expect(await start(other)).toBe('The approval is recorded, but the job has not started yet. It starts when whoever asked for it sends the same request with the same command id, if the permissions of that moment allow it. Command id: propose');
  expect(await start(other, 'tr')).toBe('Onay kaydedildi ama iş henüz başlamadı. İsteyen taraf aynı isteği aynı komut kimliğiyle verince, o andaki izinler elveriyorsa iş başlar. Komut kimliği: propose');
  expect(await start({ ...record, decision: { ...record.decision!, decision: 'deny' } } as typeof record)).toBeNull();
  expect(await read()).toBeNull();
  // `approval decide --input` only reads; an unreadable outcome claims neither a start nor its absence.
  expect((await readApprovedWork(record, ports, f.project, f.options, 'en'))?.text).toContain('the job has not started yet'); expect(await read()).toBeNull();
  expect((await startApprovedWork(other, { ...ports, inspectRunProposal: async () => { throw ErrorRegistry.createError('RUNTIME_SERVICE_TRANSPORT'); } }, f.project, f.options, 'en'))?.text)
    .toBe('The approval is recorded, but whether the job started could not be read. Check first: deckent run inspect --scope s --id r');
  // The refusal of a service of another build was made with no language: the person reads their own, and that the approval is recorded only once.
  for (const [locale, words, foreign, recorded] of [['tr', 'aynı derlemede değil', 'not the same build', /Onay kaydedildi/gu], ['en', 'not the same build', 'aynı derlemede değil', /approval is recorded/gu]] as const) {
    const refused = ErrorRegistry.createError('RUNTIME_SERVICE_BUILD_MISMATCH', { locale: locale === 'tr' ? 'en' : 'tr' });
    const text = (await startApprovedWork(record, { ...ports, proposeRun: async () => { throw refused; } }, f.project, f.options, locale))!.text;
    expect.soft(text).toContain(words); expect.soft(text).not.toContain(foreign); expect.soft(text.match(recorded), text).toHaveLength(1); expect(text).toContain(locale === 'tr' ? 'aynı komut kimliğiyle' : 'same command id');
  }
  for (const text of ['first', 'repeat']) expect(await start(record), text).toBe('The job has started. Follow it with: deckent run inspect --scope s --id r');
  expect(await read()).toMatchObject({ runId: 'r' });
  expect((await startApprovedWork(record, ports, f.project, f.options, 'en'))?.run).toMatchObject({ scopeId: 's', runId: 'r', state: { kind: 'running' } }); // what the terminal follows
  expect(await start(other)).toBe('The job has started. Follow it with: deckent run inspect --scope s --id r'); // another requester's job reads as started too, with no send
  // A command id that holds a configured secret (as `do` masks it) is neither shown nor offered as an id to copy.
  const { platformPath } = resolveGlobalConfigPaths(f.options.env); await mkdir(dirname(platformPath), { recursive: true });
  await writeFile(platformPath, JSON.stringify({ service: { identity: { scopeId: 's', serviceId: '$DECK:START_FIXTURE' } } }));
  for (const [locale, advice] of [['en', 'Use the original command id'], ['tr', 'o özgün kimliği kullanın']] as const) {
    const text = (await startApprovedWork(other, { proposeRun }, f.project, { ...f.options, secretResolver: async () => 'propose' }, locale))!.text;
    expect(text).toContain(advice); expect(text).not.toContain('propose'); expect(text).not.toContain('secret:');
  }
});

it.skipIf(process.platform === 'win32')('BeUser permit RED 3: a proposal above the installation ceiling carries the values to the person; read again from the record it says they are unknown', async () => {
  const f = await fixture(true), path = join(f.project, '.deckent/config.json'), config = JSON.parse(await readFile(path, 'utf8'));
  const parameters = config.admission.registry.profiles[0].parameters, { argv: _argv, ...ceiling } = parameters; void _argv;
  config.execution = { docker: { ...ceiling, pids: parameters.pids / 2, executable: '/usr/bin/docker' }, git: { gitExecutable: '/usr/bin/git', timeoutMs: 10000 } };
  await writeFile(path, JSON.stringify(config)); clearConfigCache();
  const refused = await proposeRun(f.project, f.proposal, f.options);
  expect(refused).toMatchObject({ proposal: { status: 'rejected', reason: 'EXECUTION_RESOURCE_CEILING' }, reasonParams: { resource: 'pids', requested: parameters.pids, ceiling: parameters.pids / 2 } });
  expect(brainProposalLines(refused, 'tr').join('\n')).toContain(`pids için ${parameters.pids} istiyor; kurulum tavanı ${parameters.pids / 2} aşılıyor`);
  const again = brainProposalLines(await proposeRun(f.project, f.proposal, f.options), 'tr').join('\n');
  expect(again).toContain('Yürütme profili (bilinmiyor) için'); expect(again).not.toMatch(/\{\w+\}/u);
});
