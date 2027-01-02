import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { rename, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineConfiguredAgent, defineConfiguredSkill, enrolConfiguredSigner, inspectConfiguredAgentStats, prepareConfiguredCatalogAggregation } from '#composition/core/agent-catalog/index.js';
import { setProjectSecret } from '#composition/core/secrets/index.js';
import { inspectFirstPackage } from '#composition/core/hub/index.js';
import { openSqliteLedger, readAgentResourceReceipts } from '#adapters/core/sqlite-ledger/index.js';
import { openLocalIntegrityAuthority, readLocalOsIdentity, withMcpPrincipal } from '#adapters/index.js';
import { fixtureExecution } from '../support/execution-registry.js';
import { createRun, aiAuthorityFloor, encodeDeckentJson, type DeckentMetrics, type JsonValue } from '#domain/index.js';
import { loadConfiguredScopeContext, withScopeAudit } from '#composition/core/scoped-request/index.js';
import { deliveryRollbackEvent, sealApproval, skillContentDigest } from '#engine/index.js';
import { workLines } from '#surfaces/core/monitor/index.js';
import { clearConfigCache, productResourcePath, prepareProductFile, resolveProductLayout } from '#platform/index.js';
import { createMcpServer } from '#surfaces/core/mcp/index.js';
import { agentsCommand, type AgentPackagePort } from '#surfaces/core/cli-agents/index.js';
import { accepted } from '../support/accepted-run.js';
import { terminalAdminPorts } from '#surfaces/core/terminal-admin/index.js';
import { EMPTY_SESSION_USAGE } from '#surfaces/core/terminal-kit/index.js';
import { metric, type MetricSpec } from '../support/catalog-metrics.js';

// S8-2 through the real composition (policy file, integrity key, SQLite ledger): `deckent agents stats` and MCP `inspect_agent_stats` are the
// catalog's `inspect` read over sealed metrics rows; the aggregator pass (mode off|shadow|on, protected) writes its rebuildable position record (S8-3:
// and signed suggestions, only with its own enrolled key — catalog-suggestions.test.ts). Numbers carry "association, not causation" and "acceptance rate, not accuracy" on the view itself.
beforeEach(context => {
  if (process.platform === 'win32') context.skip('LOCAL_OS_PRINCIPAL_UNSUPPORTED: configured policy/integrity flows require a verified POSIX UID');
});
const roots: string[] = [];
afterEach(async () => { clearConfigCache(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
const sqlite = { busyTimeoutMs: 1000, journalMode: 'delete' as const, durability: 'full' as const };
const person = { attest: async () => true };
async function fixture(options: { vault?: boolean; noApproval?: boolean; unrestricted?: boolean; runs?: string[]; actions?: string[]; mcp?: string[]; catalogEvolution?: object } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'deckent-catalog-evolution-')); roots.push(root);
  const project = join(root, 'project'), data = join(root, 'data'), home = join(root, 'home');
  await Promise.all([mkdir(join(project, '.deckent'), { recursive: true, mode: 0o700 }), mkdir(data, { mode: 0o700 }), mkdir(home, { mode: 0o700 })]);
  await writeFile(join(project, '.deckent/config.json'), JSON.stringify({ layout: { root: data }, storage: { driver: 'sqlite', sqlite },
    ...options.catalogEvolution ? { catalogEvolution: options.catalogEvolution } : {} }), { mode: 0o600 });
  const ledger = await prepareProductFile(resolveProductLayout({ projectRoot: project, root: data }), 'ledger', ['-wal', '-shm', '-journal']);
  openSqliteLedger(ledger, sqlite).close();
  const id = readLocalOsIdentity(), principal = { issuer: id.issuer, subject: id.subject };
  const grants = [...options.vault ? [{ id: 'secrets', effect: 'allow', actions: ['set'], scopes: ['scope'], principals: [principal], resource: { kind: 'secret', ids: 'all' } }] : [],
    { id: 'catalog', effect: 'allow', actions: options.actions ?? ['inspect', 'define'], scopes: ['scope'], principals: [principal], resource: { kind: 'agent-catalog', ids: 'all' } },
    ...options.mcp ? [{ id: 'catalog-mcp', effect: 'allow', actions: options.mcp, scopes: ['scope'], principals: [{ issuer: `${id.issuer}/mcp`, subject: id.subject }], resource: { kind: 'agent-catalog', ids: 'all' } }] : [],
    ...options.noApproval ? [] : [{ id: 'approvals', effect: 'allow', actions: ['inspect'], scopes: ['scope'], principals: [principal], resource: { kind: 'approval', ids: 'all' } }],
    { id: 'jobs', effect: 'allow', actions: ['inspect'], scopes: ['scope'], principals: [principal], resource: { kind: 'run', ids: options.runs ?? 'all' } },
    { id: 'local-resources', effect: 'allow', actions: ['read-output'], scopes: ['scope'], principals: [principal], resource: { kind: 'attempt', ids: 'all' } },
    // S8-3: the person's signer cards and the catalog aggregator's exact list (as the first-run template grants them).
    { id: 'signers', effect: 'allow', actions: ['inspect', 'enrol'], scopes: ['scope'], principals: [principal], resource: { kind: 'skill-signer', ids: 'all' } },
    { id: 'aggregator', effect: 'allow', actions: ['inspect', 'suggest', 'narrow'], scopes: ['scope'], principals: [{ issuer: `${id.issuer}/catalog-aggregator`, subject: id.subject }], resource: { kind: 'agent-catalog', ids: 'all' } }];
  await writeFile(join(data, 'policy.json'), JSON.stringify({ schemaVersion: 1, revision: 'catalog-policy', restrictions: options.unrestricted ? [] : [{ id: 'private', actions: ['read-output'], scopes: ['scope'], principals: [principal], resource: { kind: 'attempt', ids: ['hidden-cpu', 'private-a1'] } }], grants }), { mode: 0o600 });
  return { project, ledger, layout: resolveProductLayout({ projectRoot: project, root: data }), options: { env: { HOME: home, USERPROFILE: home, PATH: process.env.PATH ?? '/usr/bin:/bin' } } };
}
const skill = { name: 'Fatura eşleştirme', text: 'Siparişi faturayla eşle; eşleşmeyeni onaya gönder.' }, pin = skillContentDigest(skill);
const agentCommand = (agentId: string, commandId: string, parentAgentId: string | null = null) => ({ schemaVersion: 1, commandId, scopeId: 'scope', agentId, expectedRevision: null,
  content: { name: agentId, persona: 'Faturaları siparişle eşleştirirsin.', workClasses: ['feature'], skills: [{ skillId: 'invoice-match', revision: 1, digest: pin }], parentAgentId } });
async function catalog(f: Awaited<ReturnType<typeof fixture>>) {
  await defineConfiguredSkill(f.project, { schemaVersion: 1, commandId: 'k1', scopeId: 'scope', skillId: 'invoice-match', expectedRevision: null, content: skill }, f.options, person);
  await defineConfiguredAgent(f.project, agentCommand('finance-lead', 'a1'), f.options, person);
  await defineConfiguredAgent(f.project, agentCommand('invoice-auditor', 'a2', 'finance-lead'), f.options, person);
}
let producer = 0;
/** Metric rows as the producers seal them (digest-sealed record + the producer's receipt carrying its sealed `now`). */
function seed(ledger: string, ...specs: (MetricSpec & { title?: string; unverified?: boolean; delivered?: 'current' | 'old' })[]) {
  const db = openSqliteLedger(ledger, sqlite);
  try {
    db.exec('BEGIN');
    for (const spec of specs) {
      const value: DeckentMetrics = metric(spec), id = `producer-${++producer}`, bytes = encodeDeckentJson(value as unknown as JsonValue);
      const base = accepted([{ id: spec.task, work: !!spec.title }]), identity = { ...base.bindings[0]!.identity, ...value.identity };
      const agent = spec.agent && { schemaVersion: 1, agentId: spec.agent[0], revision: spec.agent[1], workClass: value.workClass ?? 'feature', skills: [], personaDigest: pin, skillSetDigest: pin,
        standing: 'candidate', standingRevision: 1, selection: { eligible: 2, position: 0, reason: 'first-candidate' } };
      const snapshot = { ...base, identity: { ...base.identity, scopeId: identity.scopeId, runId: identity.runId },
        graph: { ...base.graph, tasks: base.graph.tasks.map(task => ({ ...task, ...(spec.title && { workInput: { ...task.workInput, title: spec.title } }), kind: spec.workClass === null ? 'reconcile-order' : task.kind })) },
        execution: { ...base.execution, tasks: [{ ...base.execution.tasks[0], ...(spec.workClass === null ? { acceptance: undefined } : {}), ...(agent ? { agent } : {}) }] },
        bindings: [{ ...base.bindings[0], identity }], progress: [{ ...base.progress[0], phase: spec.status ?? 'accepted', ...(spec.unverified ? { acceptedEvidence: 'model-unverified' } : {}) }],
        ...(spec.status === 'failed' ? { state: { kind: 'terminal', outcome: 'failed', reason: 'operator-close' } } : {}) };
      db.prepare('INSERT INTO runs(scope_id,run_id,revision,snapshot,policy) VALUES(?,?,?,?,?)').run(identity.scopeId, identity.runId, base.revision, JSON.stringify(snapshot), '{}');
      if (spec.delivered) db.prepare('INSERT INTO workspace_deliveries(scope_id,command_id,intent,delivered) VALUES(?,?,?,1)').run(identity.scopeId, id,
        JSON.stringify({ command: { identity: spec.delivered === 'current' ? identity : { ...identity, attemptId: 'past' } } }));
      db.prepare("INSERT INTO run_receipts(scope_id,command_id,command,snapshot) VALUES(?,?,?,'{}')").run(value.identity.scopeId, id, JSON.stringify({ action: 'apply-task-evaluation', now: Date.now() - 3600000 }));
      db.prepare('INSERT INTO acceptance_metrics(scope_id,producer_command_id,run_id,task_id,attempt_id,outcome_kind,record) VALUES(?,?,?,?,?,?,?)').run(value.identity.scopeId, id, value.identity.runId,
        value.identity.taskId, value.identity.attemptId, value.outcome.kind, encodeDeckentJson({ schemaVersion: 1, metric: value as unknown as JsonValue, digest: createHash('sha256').update(bytes).digest('hex') }));
    }
    db.exec('COMMIT');
  } finally { db.close(); }
}
const count = (ledger: string, table: string) => { const db = new DatabaseSync(ledger, { readOnly: true }); try { return Number(db.prepare(`SELECT count(*) AS n FROM ${table}`).get()?.['n']); } finally { db.close(); } };
function seedResources(ledger: string) {
  const db = new DatabaseSync(ledger);
  try {
    for (const [attemptId, userCpuUsec, peakMemoryBytes] of [['local-cpu-1', 1000000, 60000000], ['local-cpu-2', 2000000, 40000000], ['hidden-cpu', 9000000, 90000000]] as const) {
      const identity = { scopeId: 'scope', runId: 'resource-run', taskId: 'resource-task', attemptId, generation: 1, layoutRevision: 'layout' };
      db.prepare("INSERT INTO dispatches VALUES(?,?,'{}')").run('scope', attemptId);
      const part = { schemaVersion: 1, approximate: true, source: 'proc-tree', systemCpuUsec: 50000, peakMemoryBytes, peakKind: 'sampled' };
      db.prepare('INSERT INTO attempt_resource_receipts VALUES(?,?,?,?,?,?,?,0)').run('scope', attemptId, JSON.stringify(identity), 'invoice-auditor', 1, Date.now() - 60000,
        JSON.stringify({ schemaVersion: 1, approximate: true, source: 'proc-tree', userCpuUsec, systemCpuUsec: 100000,
          peakMemoryBytes, peakKind: 'sampled', durationMs: 2500, tailGapMs: 625, breakdown: {
            model: { ...part, userCpuUsec: userCpuUsec - 100000, durationMs: 2500 },
            tools: { ...part, userCpuUsec: 100000, durationMs: 500, commands: 1, edits: 0, pending: 0, unmeasured: 0 } } }));
    }
  } finally { db.close(); }
}
const auditor = (task: string, extra: Partial<MetricSpec> = {}): MetricSpec => ({ task, agent: ['invoice-auditor', 1], ...extra });
const work = [auditor('a1'), auditor('a2'), auditor('a3'), auditor('c1', { status: 'failed', cause: 'criteria-failed' }), auditor('i1', { status: 'failed', cause: 'infra' }),
  { task: 'l1', agent: ['finance-lead', 1] as const }, { task: 'l2', agent: ['finance-lead', 1] as const, status: 'failed' as const, cause: 'worker-report-failed' }, { task: 'n1', agent: null }];

type Fixture = Awaited<ReturnType<typeof fixture>>;
const inspect = (f: Fixture, extra = {}) => inspectConfiguredAgentStats(f.project, { schemaVersion: 1, scopeId: 'scope', ...extra }, f.options);
const actor = { id: 'a', issuer: 'host', subject: 'owner' };
async function ongoing(f: Fixture, state: 'approval' | 'damaged' | 'queued' | 'active' | 'dispatch', runId = 'orders') {
  const integrity = await openLocalIntegrityAuthority(f.layout, 'authority.key', true);
  const graph = { schemaVersion: 2 as const, revision: 1, tasks: [{ id: 'correct', kind: 'orders', dependencies: [], acceptanceCriteria: ['ok'] }],
    criterionDefinitions: [{ id: 'ok', version: 1, description: 'ok', evaluator: { id: 'process-exit', version: 1 }, parameters: {} }] };
  const base = createRun({ scopeId: 'scope', runId, layoutRevision: 'l' }, graph, 0, fixtureExecution(graph));
  const identity = { ...base.identity, taskId: 'correct', attemptId: 'correct-1', generation: 1 };
  const active = state === 'active' || state === 'dispatch';
  const snapshot = active ? { ...base, bindings: [{ identity, observedRevision: 2, observedKind: 'started' }], progress: [{ ...base.progress[0], phase: 'active' }] } : base;
  const db = openSqliteLedger(f.ledger, sqlite);
  try {
    db.prepare('INSERT INTO runs(scope_id,run_id,revision,snapshot,policy) VALUES(?,?,?,?,?)').run('scope', runId, base.revision, JSON.stringify(snapshot),
      JSON.stringify({ schemaVersion: 2, poolId: 'pool', capacity: { executionSlots: 1, inFlightSlots: 1 }, ordering: ['correct'] }));
    db.prepare("INSERT INTO run_execution_intents(scope_id,run_id,actor_id,issuer,subject,admitted_at,command_id) VALUES('scope',?,'a','host','owner',1,?)").run(runId, runId);
    if (active) db.prepare("INSERT INTO dispatches VALUES('scope','correct-1',?)").run(state === 'dispatch' ? '{}' : JSON.stringify({
      schemaVersion: 2, launch: 'granted', grant: { generation: 1, grantedAt: 1, principal: actor }, request: { protocolVersion: 1, identity, workspace: 'w', argv: ['worker'] },
      owner: 'a', profile: { schemaVersion: 1, adapterId: 'a', adapterVersion: 1, parameters: {} }, terminal: null }));
    if (state === 'approval' || state === 'damaged') {
      const request = { schemaVersion: 1 as const, approvalId: 'private-card', scopeId: 'scope', runId, taskId: 'correct', requester: actor,
        actionDigest: 'a'.repeat(64), policyRevision: 'p', summary: 'private decision', createdAt: Date.now(), expiresAt: Date.now() + 600000 };
      const record = sealApproval({ request, revision: 0, status: 'pending', decision: null }, integrity);
      db.prepare("INSERT INTO approvals(scope_id,approval_id,subject_kind,run_id,task_id,action_digest,revision,snapshot) VALUES('scope',?,'task',?,'correct',?,0,?)")
        .run(request.approvalId, runId, request.actionDigest, JSON.stringify(state === 'damaged' ? { ...record, mac: 'broken' } : record));
    }
  } finally { db.close(); }
}

function newerJobs(f: Fixture, mode: 'open' | 'closed' | 'private' = 'closed') {
  const db = openSqliteLedger(f.ledger, sqlite);
  const graph = { schemaVersion: 2 as const, revision: 1, tasks: [{ id: 'task', kind: 'orders', dependencies: [], acceptanceCriteria: ['ok'] }],
    criterionDefinitions: [{ id: 'ok', version: 1, description: 'ok', evaluator: { id: 'process-exit', version: 1 }, parameters: {} }] };
  const base = mode === 'open' ? createRun({ scopeId: 'scope', runId: 'order', layoutRevision: 'l' }, graph, 0, fixtureExecution(graph)) : accepted([{ id: 'task', work: false }]);
  const policy = JSON.stringify({ schemaVersion: 2, poolId: 'pool', capacity: { executionSlots: 1, inFlightSlots: 1 }, ordering: ['task'] });
  try {
    db.exec('BEGIN');
    const insert = db.prepare("INSERT INTO runs(scope_id,run_id,revision,snapshot,policy) VALUES('scope',?,?,?,?)");
    for (let i = 0; i < 600; i++) {
      const identity = { ...base.identity, scopeId: 'scope', runId: 'order-' + i };
      const bindings = base.bindings.map(row => ({ ...row, identity: { ...row.identity, ...identity, attemptId: mode === 'private' ? 'private-a1' : 'a-' + i } }));
      insert.run(identity.runId, base.revision, JSON.stringify({ ...base, identity, bindings }), policy);
    }
    db.exec('COMMIT');
  } finally { db.close(); }
}
async function agentText(f: Fixture, lang: string, agentId?: string, agentPackage?: AgentPackagePort) {
  let text = ''; const sink = { write: (chunk: string) => { text += chunk; return true; } };
  await agentsCommand(['agents', ...agentId ? ['stats', agentId] : [], '--scope', 'scope', '--lang', lang],
    { root: f.project, env: f.options.env, stdout: sink, stderr: sink, inspectAgentStats: inspectConfiguredAgentStats, ...(agentPackage ? { agentPackage } : {}) });
  return text;
}
describe('independent work and scorecard limits', () => {
  it.skipIf(process.platform !== 'linux')('shows ordinary work in agents and masks keys and values declared after the job, including in the shared view', async () => {
    const f = await fixture({ vault: true }), title = ['sk', 'SK'].join('-') + ' ve secret=true', value = 'synthetic-invoice-value', key = 'sk-' + 'X9'.repeat(20);
    await catalog(f);
    seed(f.ledger, { task: 'ordinary', title }, { task: 'known', title: value }, { task: 'key', title: key });
    for (const lang of ['en', 'tr']) expect.soft(await agentText(f, lang)).toContain(title);
    await setProjectSecret(f.project, 'scope', 'INVOICE', value, f.options, person);
    await writeFile(join(f.project, '.deck'), 'DECK_FORMAT=1\nINVOICE=project\n');
    const view = await inspect(f);
    expect(view.work.map(row => row.title).sort()).toEqual(['[REDACTED]', '[REDACTED]', title]);
    expect(await agentText(f, 'tr')).not.toContain(value);
  });
  it('keeps a rare agent on the scorecard after 512 other metrics', async () => {
    const f = await fixture(); await catalog(f);
    seed(f.ledger, auditor('old'), ...Array.from({ length: 512 }, (_, i) => ({ task: 'new-' + i, agent: ['finance-lead', 1] as const })));
    const view = await inspect(f, { agentId: 'invoice-auditor', limit: 20 });
    expect(view.agents[0]?.keys[0]?.stats).toMatchObject({ ran: 1, verified: 1, n: 1, successes: 1 });
    expect(view.rows).toEqual({ read: 513, truncated: false });
  });
  it('describes only the part read when the configured metric limit excludes the agent', async () => {
    const f = await fixture({ catalogEvolution: { overlay: { revision: 'small', stats: { readRowsMax: 1 } } } }); await catalog(f);
    seed(f.ledger, auditor('old'), { task: 'recent' });
    expect(await agentText(f, 'tr', 'invoice-auditor')).toContain('Okunan bölümde iş bulunamadı');
    expect(await agentText(f, 'en', 'invoice-auditor')).toContain('No work found in the records read');
  });
  it('says verification was not read for an accepted job past the metric limit, and missing only when everything was read', async () => {
    const f = await fixture({ catalogEvolution: { overlay: { revision: 'small', stats: { readRowsMax: 1 } } } });
    seed(f.ledger, { task: 'old' }, { task: 'recent' });
    const partial = await inspect(f);
    const line = (lang: 'tr' | 'en', task: string) => workLines(partial, lang).find(row => row.includes(task));
    expect(line('tr', 'old')).toContain('doğrulama okunmadı');
    expect(line('en', 'old')).toContain('verification not read');
    expect(line('tr', 'recent')).not.toContain('okunmadı');
    const whole = await fixture(); seed(whole.ledger, { task: 'unproven', unverified: true });
    expect(workLines(await inspect(whole), 'tr').join(' ')).toContain('doğrulama kanıtı eksik');
  });
  it('selects the one permitted older job before limiting the work list', async () => {
    const f = await fixture({ runs: ['run-mine'] }); seed(f.ledger, { task: 'mine' }); newerJobs(f);
    const view = await inspect(f);
    expect(view.work.map(row => row.taskId)).toEqual(['mine']);
    expect(view).toMatchObject({ hidden: true, scanLimited: false });
  });
  it('does not charge output-restricted jobs to the visible list limit', async () => {
    const f = await fixture(); seed(f.ledger, { task: 'mine' }); newerJobs(f, 'private');
    const view = await inspect(f);
    expect(view.work.map(row => row.taskId)).toEqual(['mine']);
    expect(view.hidden).toBe(true);
  });
  it('reports a partial scorecard when only inaccessible outputs fill the filter budget', async () => {
    const f = await fixture({ catalogEvolution: { overlay: { revision: 'small', stats: { readRowsMax: 1 } } } });
    seed(f.ledger, { task: 'private', run: 'a' }, { task: 'private', run: 'b' }, { task: 'private', run: 'c' });
    expect(await inspect(f)).toMatchObject({ hidden: true, rows: { read: 0, truncated: true } });
  });
  it('puts an older decision ahead of a full list of open jobs', async () => {
    const f = await fixture(); await ongoing(f, 'approval'); newerJobs(f, 'open');
    const view = await inspect(f, { limit: 1 });
    expect(view.unreadable).toBe(false);
    expect(view.work[0]).toMatchObject({ runId: 'orders', wait: { code: 'awaiting-approval' } });
    expect(JSON.stringify(view)).not.toContain('private');
  });
  it('retains an already verified wait when filtering later jobs exhausts the deadline', async () => {
    const f = await fixture(); await ongoing(f, 'approval'); newerJobs(f, 'open');
    let ticks = 0;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => ++ticks * 5);
    try {
      const view = await inspect(f, { limit: 1 });
      expect(view.scanLimited).toBe(true);
      expect(view.work[0]?.wait?.code).toBe('awaiting-approval');
    } finally { clock.mockRestore(); }
  });
  it('warns on page one with routes to older jobs and approvals', async () => {
    const f = await fixture(); newerJobs(f);
    const view = await inspect(f, { limit: 1 });
    expect(view).toMatchObject({ scanLimited: true, nextPage: 2 });
    for (const lang of ['tr', 'en'] as const) expect(workLines(view, lang).join(' ')).toMatch(/\/runs.*\/approvals/u);
  });
  it('skips a damaged metric only for display and refuses to move the signed pass past it', async () => {
    const f = await fixture(); await catalog(f); await enrolAggregator(f); seed(f.ledger, auditor('good'), auditor('bad'));
    const db = openSqliteLedger(f.ledger, sqlite);
    try { db.exec("UPDATE acceptance_metrics SET record='{}' WHERE run_id='run-bad'"); } finally { db.close(); }
    const view = await inspect(f, { agentId: 'invoice-auditor' });
    expect(view).toMatchObject({ unreadable: true, rows: { read: 1 } });
    expect(view.agents[0]?.keys[0]?.stats).toMatchObject({ n: 1, successes: 1 });
    await expect(prepareConfiguredCatalogAggregation(f.project, f.options, 'shadow')!.run('scope')).rejects.toMatchObject({ code: 'RUN_STORE_CORRUPT' });
    expect(count(f.ledger, 'catalog_evolution_positions')).toBe(0);
  });
  it('shows the setup hint for an empty keyless catalog only when installable', async () => {
    const f = await fixture(), pkg: AgentPackagePort = { inspect: async () => ({ state: 'ready', schemaVersion: 1, scopeId: 'scope', package: null, members: [], conflicts: [], previewDigest: null }), install: vi.fn(), trust: vi.fn() };
    expect(await agentText(f, 'tr', undefined, pkg)).toContain('deckent agents setup --scope');
    expect(await agentText(f, 'en', undefined, { ...pkg, rights: async () => ({ trust: true, install: false }) })).not.toContain('deckent agents setup');
  });
  it('does not claim package readiness when the first setup also lacks the key', async () => {
    const f = await fixture();
    const pkg = { inspect: inspectFirstPackage,
      rights: async () => ({ trust: true, install: true }), trust: vi.fn(), install: vi.fn() };
    const text = await agentText(f, 'tr', undefined, pkg);
    expect(text).toContain('deckent agents setup --scope');
    expect(text).toContain('--status');
    expect(text).not.toContain('ajanlarınız hazır');
  });
});

describe('agent work read boundaries', () => {
  it('skips an unreadable historical run without closing the view', async () => {
    const f = await fixture(); seed(f.ledger, { task: 'valid' });
    const db = openSqliteLedger(f.ledger, sqlite);
    try { db.exec("INSERT INTO runs(scope_id,run_id,revision,snapshot,policy) VALUES('scope','ancient',1,'{}','{}')"); } finally { db.close(); }
    const view = await inspect(f, { limit: 1 });
    expect(view).toMatchObject({ unreadable: true, work: [{ taskId: 'valid' }] });
    expect(workLines(view, 'tr').join(' ')).toMatch(/okunamayan kayıt/iu);
  });
  it('isolates a damaged launch record', async () => {
    const f = await fixture(); seed(f.ledger, { task: 'valid' }); await ongoing(f, 'dispatch');
    expect(await inspect(f, { limit: 1 })).toMatchObject({ unreadable: true, work: [{ taskId: 'valid' }] });
  });
  it('isolates corrupt custody from other deliveries and their totals', async () => {
    const f = await fixture(); seed(f.ledger, { task: 'valid', delivered: 'current' }, { task: 'broken', delivered: 'current' });
    const db = openSqliteLedger(f.ledger, sqlite);
    try { db.exec("INSERT INTO run_workspace_custody VALUES('scope','run-broken','{}')"); } finally { db.close(); }
    const view = await inspect(f);
    expect(view).toMatchObject({ unreadable: true, work: [{ taskId: 'valid', delivered: true }] });
    expect(view.workClasses.find(row => row.workClass === 'feature')?.stats.delivered).toBe(1);
  });
  it('mentions only visible, live, sealed run-create cards before a job exists, without copying the card', async () => {
    for (const noApproval of [false, true]) {
      const f = await fixture({ noApproval, runs: ['orders', 'expired', 'damaged'] });
      const integrity = await openLocalIntegrityAuthority(f.layout, 'authority.key', true), db = openSqliteLedger(f.ledger, sqlite);
      try {
        for (const [index, runId] of ['orders', 'expired', 'damaged', 'private'].entries()) {
          const request = { schemaVersion: 3 as const, approvalId: 'card-' + runId, scopeId: 'scope', requester: actor,
            subject: { kind: 'run-create' as const, commandId: runId, runId, inputDigest: pin, admissionDigest: pin, decisionRecordId: 'authority' },
            policyRevision: 'p', actionDigest: String(index).repeat(64), summary: 'private decision', createdAt: 1, expiresAt: runId === 'expired' ? 2 : Date.now() + 600000,
            facts: { risk: { source: 'effect-class', effectClass: 'write', authority: true }, reversibility: null, onExpiry: 'nothing-runs', requiredAssurance: 'peer-session' } as const };
          const record = sealApproval({ request, revision: 0, status: 'pending', decision: null }, integrity);
          db.prepare("INSERT INTO approvals(scope_id,approval_id,subject_kind,action_digest,revision,snapshot) VALUES('scope',?,'run-create',?,0,?)")
            .run(request.approvalId, request.actionDigest, JSON.stringify(runId === 'damaged' ? { ...record, mac: 'broken' } : record));
        }
      } finally { db.close(); }
      const view = await inspect(f);
      expect(view.work).toEqual([]);
      expect(JSON.stringify(view)).not.toMatch(/card-|private decision|expired|damaged|private/u);
      expect(view.unreadable).toBe(!noApproval);
      expect(view.pendingPlans).toEqual(noApproval ? undefined : ['orders']);
      for (const lang of ['en', 'tr']) {
        const text = await agentText(f, lang);
        if (noApproval) expect(text).not.toContain('orders');
        else expect(text).toMatch(lang === 'tr' ? /orders.*onay bekliyor.*\/approvals/u : /orders.*awaiting approval.*\/approvals/u);
      }
      if (!noApproval) {
        await ongoing(f, 'queued', 'expired');
        let ticks = 0;
        const clock = vi.spyOn(performance, 'now').mockImplementation(() => ++ticks * 65);
        try { expect(await inspect(f)).toMatchObject({ pendingPlans: ['orders'], scanLimited: true }); } finally { clock.mockRestore(); }
      }
    }
  });
  it('shows a verified pending decision and the next action without the approval payload', async () => {
    const f = await fixture(); await ongoing(f, 'approval');
    const view = await inspect(f);
    expect(view.work[0]?.wait?.code).toBe('awaiting-approval');
    expect(JSON.stringify(view)).not.toContain('private');
    expect(workLines(view, 'en').join(' ')).toMatch(/approval.*\/approvals/iu);
    expect(workLines(view, 'tr').join(' ')).not.toMatch(/sırada/iu);
    const db = openSqliteLedger(f.ledger, sqlite);
    try { db.exec("INSERT INTO approvals VALUES('scope','other','task','orders','other','different',0,'{}',1)"); } finally { db.close(); }
    expect(await inspect(f)).toMatchObject({ unreadable: true, work: [{ wait: { code: 'awaiting-approval' } }] });
  });
  it('never infers queued from a broken approval seal', async () => {
    const f = await fixture(); await ongoing(f, 'damaged');
    const view = await inspect(f);
    expect(view).toMatchObject({ unreadable: true, work: [{ wait: { code: 'unknown' } }] });
    expect(workLines(view, 'tr').join(' ')).not.toMatch(/sırada/iu);
  });
  it('does not reveal the existence of a card without approval inspection', async () => {
    const f = await fixture({ noApproval: true }); await ongoing(f, 'approval');
    expect((await inspect(f)).work[0]?.wait?.code).toBe('unknown');
  });
  it('does not append an unknown blocker to an active task without a live observation', async () => {
    const f = await fixture(); await ongoing(f, 'active');
    expect((await inspect(f)).work).toMatchObject([{ phase: 'active', wait: null }]);
  });
  it('renders a queued task once', async () => {
    const f = await fixture(); await ongoing(f, 'queued');
    expect(workLines(await inspect(f), 'tr').join(' ').match(/sırada/giu)).toHaveLength(1);
  });
  it('keeps agentless classes when the catalog key goes missing, without re-creating it', async () => {
    const f = await fixture(); await catalog(f); seed(f.ledger, { task: 'invoice', workClass: 'orders' });
    const file = join(productResourcePath(f.layout, 'approvals'), 'authority.key');
    await rename(file, file + '.away');
    const view = await inspect(f, { listing: true });
    expect(view).toMatchObject({ catalogIssue: 'key-unavailable', agents: [], listing: { items: [] } });
    expect(view.workClasses.find(row => row.workClass === 'orders')?.stats.verified).toBe(1);
  });
  it('keeps agentless classes with an invalid key and refuses sealed agents', async () => {
    const f = await fixture(); await catalog(f); seed(f.ledger, { task: 'invoice', workClass: 'orders' });
    await writeFile(join(productResourcePath(f.layout, 'approvals'), 'authority.key'), 'invalid');
    const view = await inspect(f);
    expect(view).toMatchObject({ catalogIssue: 'key-unavailable', agents: [] });
    expect(view.workClasses.find(row => row.workClass === 'orders')?.stats.verified).toBe(1);
  });
  it('refuses a catalog sealed with another key while retaining agentless work', async () => {
    const f = await fixture(); await catalog(f); seed(f.ledger, { task: 'invoice', workClass: 'orders' });
    await writeFile(join(productResourcePath(f.layout, 'approvals'), 'authority.key'), Buffer.alloc(32, 1));
    const view = await inspect(f);
    expect(view).toMatchObject({ catalogIssue: 'integrity', agents: [], work: [{ taskId: 'invoice' }] });
  });
  it('never counts a run whose delivery identity is damaged', async () => {
    const f = await fixture(); seed(f.ledger, { task: 'valid' }, { task: 'broken' });
    const db = openSqliteLedger(f.ledger, sqlite);
    try { db.prepare("INSERT INTO workspace_deliveries VALUES('scope','bad',?,1)").run(JSON.stringify({ command: { identity: { runId: 'run-broken' } } })); } finally { db.close(); }
    expect(await inspect(f)).toMatchObject({ unreadable: true, work: [{ taskId: 'valid' }] });
  });
  it('marks a slow scan partial before its row limit', async () => {
    const f = await fixture(); seed(f.ledger, { task: 'invoice' });
    let elapsed = 0;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => elapsed += 10000);
    try {
      const view = await inspect(f);
      expect(view.scanLimited).toBe(true);
      expect(view.workClasses.find(row => row.workClass === 'feature')?.stats).toMatchObject({ ran: 1, verified: 1 });
    } finally { clock.mockRestore(); }
  });
  it('marks an exhausted work scan as partial even with no matching agent', async () => {
    const f = await fixture(); await catalog(f); newerJobs(f);
    expect(await inspect(f, { agentId: 'invoice-auditor' })).toMatchObject({ scanLimited: true, work: [] });
  });
});

describe('agent work and visible scorecards', () => {
  it('a fresh catalog still shows registered classes without making a signing key', async () => {
    const f = await fixture();
    const view = await inspectConfiguredAgentStats(f.project, { schemaVersion: 1, scopeId: 'scope' }, f.options);
    expect(view.agents).toEqual([]);
    expect(view.workClasses).toContainEqual(expect.objectContaining({ workClass: 'feature', stats: expect.objectContaining({ ran: 0, verified: 0, delivered: 0 }) }));
  });
  it('counts execution, confirmed acceptance and only the exact delivery separately, including agentless work', async () => {
    const f = await fixture(); await catalog(f);
    seed(f.ledger, { ...auditor('one'), unverified: true }, { ...auditor('two'), delivered: 'old' }, { ...auditor('three'), delivered: 'current' },
      { task: 'invoice', workClass: 'orders', agent: null, kinds: ['operation-record'] });
    const view = await inspectConfiguredAgentStats(f.project, { schemaVersion: 1, scopeId: 'scope', agentId: 'invoice-auditor' }, f.options);
    expect(view.agents[0]?.keys[0]?.stats.successes).toBe(2);
    expect(view.agents[0]?.keys[0]?.stats).toMatchObject({ ran: 3, verified: 2, delivered: 1, successes: 2, n: 2, perModel: [{ successes: 2 }] });
    const all = await inspectConfiguredAgentStats(f.project, { schemaVersion: 1, scopeId: 'scope' }, f.options);
    expect(all.workClasses.find(row => row.workClass === 'orders')?.stats).toMatchObject({ ran: 1, verified: 1, delivered: 0 });
  });
  it('counts only the delivery still in effect after a sealed working-tree rollback', async () => {
    const f = await fixture(); await catalog(f);
    seed(f.ledger, { ...auditor('keep'), delivered: 'current' }, { ...auditor('undo'), delivered: 'current' });
    const c = await loadConfiguredScopeContext(f.project, 'scope', f.options, 'write');
    const undo = (taskId: string, deliveryCommandId: string) => withScopeAudit(c, audit => audit.record(deliveryRollbackEvent({
      scopeId: 'scope', principal: c.principal, policyRevision: c.document.revision, atMs: Date.now(), paths: 1,
      identity: { runId: 'run-' + taskId, taskId, attemptId: taskId + '-a1' }, commandId: 'rollback-' + taskId, deliveryCommandId })));
    await undo('keep', 'another-command');
    await undo('undo', 'producer-' + producer);
    const view = await inspect(f, { agentId: 'invoice-auditor' });
    expect.soft(view.agents[0]?.keys[0]?.stats.delivered).toBe(1);
    expect.soft(view.work.find(row => row.taskId === 'undo')?.delivered).toBe(false);
    expect.soft(await agentText(f, 'tr')).toContain('Geri alındı');
    expect(await agentText(f, 'en')).toContain('Rolled back');
  });
  it('counts a later delivery after a rollback until that one is rolled back too, and survives an unreadable rollback record', async () => {
    const f = await fixture(); seed(f.ledger, { task: 'undo', delivered: 'current' }); const first = 'producer-' + producer;
    const c = await loadConfiguredScopeContext(f.project, 'scope', f.options, 'write');
    const undo = (deliveryCommandId: string) => withScopeAudit(c, audit => audit.record(deliveryRollbackEvent({
      scopeId: 'scope', principal: c.principal, policyRevision: c.document.revision, atMs: Date.now(), paths: 1,
      identity: { runId: 'run-undo', taskId: 'undo', attemptId: 'undo-a1' }, commandId: 'rollback-' + deliveryCommandId, deliveryCommandId })));
    const edit = (sql: string, ...values: string[]) => { const db = openSqliteLedger(f.ledger, sqlite); try { db.prepare(sql).run(...values); } finally { db.close(); } };
    const seen = async () => { const view = await inspect(f); return [view.work[0]?.delivered, view.work[0]?.rolledBack ?? false, view.workClasses.find(row => row.workClass === 'feature')?.stats.delivered]; };
    await undo(first);
    expect(await seen()).toEqual([false, true, 0]);
    edit("INSERT INTO workspace_deliveries(scope_id,command_id,intent,delivered) SELECT scope_id,'second',intent,1 FROM workspace_deliveries WHERE command_id=?", first);
    expect(await seen()).toEqual([true, false, 1]);
    await undo('second');
    expect(await seen()).toEqual([false, true, 0]);
    edit("INSERT INTO audit_events VALUES('scope',99,'broken','delivery-rolled-back',1,'k','m',?)", '{broken');
    expect(await inspect(f)).toMatchObject({ unreadable: true, work: [{ taskId: 'undo', rolledBack: true }] });
  });
  it('isolates a rollback whose seal belongs to a different installation', async () => {
    const f = await fixture(), other = await fixture(); await catalog(f);
    seed(f.ledger, { ...auditor('keep'), delivered: 'current' }, { ...auditor('wrong'), delivered: 'current' });
    const c = await loadConfiguredScopeContext(f.project, 'scope', f.options, 'write');
    await withScopeAudit({ ...c, layout: other.layout }, audit => audit.record(deliveryRollbackEvent({
      scopeId: 'scope', principal: c.principal, policyRevision: c.document.revision, atMs: Date.now(), paths: 1,
      identity: { runId: 'run-wrong', taskId: 'wrong', attemptId: 'wrong-a1' }, commandId: 'undo', deliveryCommandId: 'producer-' + producer })));
    expect(await inspect(f)).toMatchObject({ unreadable: true, work: [{ taskId: 'keep', delivered: true }] });
  });
  it('never borrows an older success when the latest execution in the scorecard window has unknown evidence', async () => {
    const f = await fixture({ catalogEvolution: { mode: 'off', overlay: { revision: 'small', stats: { windowTasks: 1 } } } });
    seed(f.ledger, { task: 'older', delivered: 'current' }, { task: 'latest', kinds: ['unknown'] });
    const view = await inspectConfiguredAgentStats(f.project, { schemaVersion: 1, scopeId: 'scope' }, f.options);
    expect(view.workClasses.find(row => row.workClass === 'feature')?.stats).toMatchObject({ ran: 1, verified: 0, delivered: 0, successes: 0 });
  });
  it('keeps the task kind on the scorecard when neither a profile nor an agent names a class', async () => {
    const f = await fixture();
    seed(f.ledger, { task: 'orders', agent: null, workClass: null });
    const view = await inspectConfiguredAgentStats(f.project, { schemaVersion: 1, scopeId: 'scope' }, f.options);
    expect(view.work[0]?.workClass).toBe('reconcile-order');
    expect(view.workClasses.find(row => row.workClass === 'reconcile-order')?.stats?.verified).toBe(1);
  });
  it('uses the frozen agent class when a metric lacks a profile, and never counts an empty evidence set', async () => {
    const f = await fixture(); await catalog(f);
    seed(f.ledger, auditor('profileless', { workClass: null }), auditor('empty', { kinds: [] }));
    const view = await inspectConfiguredAgentStats(f.project, { schemaVersion: 1, scopeId: 'scope', agentId: 'invoice-auditor' }, f.options);
    expect(view.agents[0]?.keys[0]?.stats.ran).toBe(2);
    expect(view.agents[0]?.keys[0]?.stats.successes).toBe(1);
    expect(view.work?.find(row => row.taskId === 'empty')?.verified).toBe(false);
  });
  it('keeps the dependency order and waiting reason for work with neither agent nor metric', async () => {
    const f = await fixture(), db = openSqliteLedger(f.ledger, sqlite);
    const graph = { schemaVersion: 2 as const, revision: 1, tasks: ['read', 'correct'].map((id, i) => ({ id, kind: 'coding', dependencies: i ? ['read'] : [], acceptanceCriteria: ['ok'] })),
      criterionDefinitions: [{ id: 'ok', version: 1, description: 'ok', evaluator: { id: 'process-exit', version: 1 }, parameters: {} }] };
    const snapshot = createRun({ scopeId: 'scope', runId: 'orders', layoutRevision: 'l' }, graph, 0, fixtureExecution(graph));
    try {
      db.prepare('INSERT INTO runs(scope_id,run_id,revision,snapshot,policy) VALUES(?,?,?,?,?)').run('scope', 'orders', snapshot.revision, JSON.stringify(snapshot),
        JSON.stringify({ schemaVersion: 2, poolId: 'pool', capacity: { executionSlots: 1, inFlightSlots: 1 }, ordering: ['read', 'correct'] }));
    } finally { db.close(); }
    const view = await inspectConfiguredAgentStats(f.project, { schemaVersion: 1, scopeId: 'scope', page: 2, limit: 1 }, f.options);
    expect(view.work).toMatchObject([{ taskId: 'correct', order: 2, agent: null, wait: { code: 'waiting-dependency', dependency: 'read' }, ran: false }]);
  });
  it('hides refused Runs and outputs before page, totals, baseline, positions and pass metadata', async () => {
    const f = await fixture({ runs: ['run-one', 'run-private'] }); await catalog(f);
    seed(f.ledger, auditor('secret', { workClass: 'secret-kind' }), auditor('one'), auditor('private'), auditor('secret2'));
    await enrolAggregator(f); await prepareConfiguredCatalogAggregation(f.project, f.options, 'shadow')!.run('scope');
    const view = await inspectConfiguredAgentStats(f.project, { schemaVersion: 1, scopeId: 'scope', agentId: 'invoice-auditor', limit: 1 }, f.options);
    expect(view.rows.read).toBe(1);
    expect(view).toMatchObject({ hidden: true, lastPass: null, work: [{ taskId: 'one' }], nextPage: null });
    expect(view.agents[0]?.keys[0]?.stats).toMatchObject({ n: 1, window: { lastPosition: 1 } });
    expect(JSON.stringify(view)).not.toMatch(/secret|private/u);
  });
  it('keeps the global metric position private even with full access to one scope', async () => {
    const f = await fixture({ unrestricted: true }); await catalog(f);
    seed(f.ledger, { task: 'another', scope: 'elsewhere' }, auditor('own'));
    await enrolAggregator(f); await prepareConfiguredCatalogAggregation(f.project, f.options, 'shadow')!.run('scope');
    const view = await inspectConfiguredAgentStats(f.project, { schemaVersion: 1, scopeId: 'scope' }, f.options);
    expect(view.rows.read).toBe(1);
    expect(view.schemaVersion).toBe(2);
    expect(view.lastPass).toMatchObject({ keyCount: 2 });
    expect(view.lastPass).not.toHaveProperty('position');
    expect(view.lastPass).not.toHaveProperty('keys');
  });
  it('pages visible work by task and shows the frozen choice in the terminal and list JSON', async () => {
    const f = await fixture(); await catalog(f); seed(f.ledger, auditor('first'), auditor('second'));
    const query = { schemaVersion: 1, scopeId: 'scope', limit: 1 };
    const first = await inspectConfiguredAgentStats(f.project, query, f.options);
    expect(first.nextPage).toBe(2);
    expect(first.work).toMatchObject([{ taskId: 'second', order: 1, agent: { agentId: 'invoice-auditor', reason: 'first-candidate' } }]);
    expect(await inspectConfiguredAgentStats(f.project, { ...query, page: 2 }, f.options)).toMatchObject({ work: [{ taskId: 'first' }] });
    const context = { inspectAgentStats: inspectConfiguredAgentStats };
    const ports = terminalAdminPorts({ root: f.project, options: f.options, locale: 'tr', scopeId: 'scope', installationId: 'i', projectId: 'p', context, status: async () => '', doctor: async () => {} });
    const lines = await ports.inspect.agents!('', { usage: EMPTY_SESSION_USAGE });
    expect(lines.join('\n')).toMatch(/invoice-auditor.*ilk aday/u);
    expect(lines.join('\n')).toContain('Koştu 2 · Doğrulandı 2 · Teslim edildi 0');
    let json = '';
    await agentsCommand(['agents', '--scope', 'scope', '--page', '1', '--json'], { ...context, root: f.project, env: f.options.env, stdout: { write: chunk => { json += chunk; return true; } } });
    expect(JSON.parse(json)).toMatchObject({ schemaVersion: 2, items: expect.any(Array), work: [{ taskId: 'second' }, { taskId: 'first' }] });
  });
});

describe('agents stats read', () => {
  it('a person reads one agent: only attributable failures count, the baseline excludes it, the labels travel on the view; the read writes nothing', async () => {
    const f = await fixture(); await catalog(f); seed(f.ledger, ...work);
    seedResources(f.ledger);
    const before = await readFile(f.ledger);
    const view = await inspectConfiguredAgentStats(f.project, { schemaVersion: 1, scopeId: 'scope', agentId: 'invoice-auditor' }, f.options);
    expect(view).toMatchObject({ status: 'ok', mode: 'off', labels: { relation: 'association-not-causation', rate: 'acceptance-rate-not-accuracy' },
      registry: { status: 'provisional' }, rows: { read: 8, truncated: false }, lastPass: null });
    const key = view.agents[0]!.keys[0]!;
    expect(key).toMatchObject({ revision: 1, workClass: 'feature', standing: 'candidate', active: null,
      stats: { decided: 5, n: 4, successes: 3, wilson: { lowerMicro: 300636, upperMicro: 954414 }, unattributable: { infra: 1 }, perModel: [{ maker: 'unknown', tier: 'unknown', n: 4 }] },
      baseline: { n: 3, successes: 2 }, skills: [{ skillId: 'invoice-match', stats: { n: 6, successes: 4 } }] });
    expect(view.workClasses.filter(row => row.workClass === 'feature')).toMatchObject([{ workClass: 'feature', stats: { n: 7, successes: 5 } }]);
    expect(view.agents[0]?.resourceUse).toMatchObject({ approximate: true, partial: true, revision: 1, incomplete: false, attemptsWithReceipt: 2, cpuUsec: 3200000, durationMs: 5000, peakMemoryBytes: 60000000 });
    expect(await readFile(f.ledger)).toEqual(before);
    const configPath = join(f.project, '.deckent', 'config.json');
    const config = JSON.parse(await readFile(configPath, 'utf8')) as object;
    await writeFile(configPath, JSON.stringify({ ...config, resourceObservation: { enabled: false } })); clearConfigCache();
    const disabled = await inspectConfiguredAgentStats(f.project, { schemaVersion: 1, scopeId: 'scope', agentId: 'invoice-auditor' }, f.options);
    expect(disabled.agents[0]?.resourceUse).toMatchObject({ approximate: true, attemptsWithReceipt: 2, cpuUsec: 3200000 });
    expect(await readFile(f.ledger)).toEqual(before);
    expect(disabled.agents[0]?.resourceUse?.breakdown).toMatchObject({ model: { cpuUsec: 2900000 }, tools: { cpuUsec: 300000, commands: 2 } });
    const db = new DatabaseSync(f.ledger);
    try { db.exec("UPDATE attempt_resource_receipts SET conflicted=1 WHERE attempt_id='local-cpu-1'"); } finally { db.close(); }
    const updated = await inspectConfiguredAgentStats(f.project, { schemaVersion: 1, scopeId: 'scope', agentId: 'invoice-auditor' }, f.options);
    expect(updated.agents[0]?.resourceUse).toMatchObject({ conflicted: 1, cpuUsec: 2100000, breakdown: { tools: { commands: 1 } } });
    const next = agentCommand('invoice-auditor', 'a3', 'finance-lead');
    await defineConfiguredAgent(f.project, { ...next, expectedRevision: 1, content: { ...next.content, name: 'Invoice review' } }, f.options, person);
    const revised = await inspectConfiguredAgentStats(f.project, { schemaVersion: 1, scopeId: 'scope', agentId: 'invoice-auditor' }, f.options);
    expect(revised.agents[0]?.revision).toBe(2);
    expect.soft(revised.agents[0]?.resourceUse).toBeUndefined();
    const page = new DatabaseSync(f.ledger);
    try {
      page.exec("UPDATE attempt_resource_receipts SET ended_at_ms=1");
      const read = (budget: number) => readAgentResourceReceipts(page, 'scope', 'invoice-auditor', 1, 0, 2, 2, budget,
        async id => id.attemptId !== 'hidden-cpu');
      const full = await read(4);
      expect(full).toMatchObject({ incomplete: false, receipts: [{ userCpuUsec: 1000000 }, { userCpuUsec: 2000000 }] });
      expect(await read(2)).toMatchObject({ incomplete: true, receipts: [{ userCpuUsec: 1000000 }] });
      page.exec("DELETE FROM attempt_resource_receipts WHERE attempt_id='hidden-cpu'");
      expect(await read(4)).toEqual(full);
    } finally { page.close(); }
  });
  it('a manager shows the team total of its reports (read-time sum, Wilson on the sum)', async () => {
    const f = await fixture(); await catalog(f); seed(f.ledger, ...work);
    const lead = await inspectConfiguredAgentStats(f.project, { schemaVersion: 1, scopeId: 'scope', agentId: 'finance-lead' }, f.options);
    expect(lead.agents[0]!.rollup).toMatchObject([{ workClass: 'feature', members: 2, n: 6, successes: 4 }]);
    const list = await inspectConfiguredAgentStats(f.project, { schemaVersion: 1, scopeId: 'scope', limit: 5 }, f.options);
    expect(list.agents.map(row => row.agentId).sort()).toEqual(['finance-lead', 'invoice-auditor']);
    expect(list.agents.every(row => row.keys.every(key => key.skills === null && key.stats.perModel === null))).toBe(true);
    expect(await inspectConfiguredAgentStats(f.project, { schemaVersion: 1, scopeId: 'scope', agentId: 'nobody' }, f.options)).toMatchObject({ status: 'not-found', agents: [] });
  });
  it('the MCP tool answers inside the granted scope only; without an inspect grant the read is refused', async () => {
    const f = await fixture({ mcp: ['inspect'] }); await catalog(f); seed(f.ledger, ...work);
    seedResources(f.ledger);
    const db = openSqliteLedger(f.ledger, sqlite);
    try { db.exec("INSERT INTO runs(scope_id,run_id,revision,snapshot,policy) VALUES('scope','ancient',1,'{}','{}')"); } finally { db.close(); }
    const mcp = createMcpServer({ inspectRun: async () => ({}), inspectInventory: async () => ({}),
      inspectAgentStats: query => withMcpPrincipal(() => inspectConfiguredAgentStats(f.project, query, f.options)) }, { maxConcurrentCalls: 2, responseMaxBytes: 262144 }, 'en');
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair(); await mcp.connect(serverTransport);
    const client = new Client({ name: 'catalog-evolution-test', version: '1' }); await client.connect(clientTransport);
    try {
      const tool = (await client.listTools()).tools.find(row => row.name === 'inspect_agent_stats');
      expect(tool?.annotations?.readOnlyHint).toBe(true);
      const shown = await client.callTool({ name: 'inspect_agent_stats', arguments: { schemaVersion: 1, scopeId: 'scope', agentId: 'invoice-auditor' } });
      expect(shown.structuredContent).toMatchObject({ schemaVersion: 2, unreadable: false, labels: { relation: 'association-not-causation' }, hidden: true, work: [], rows: { read: 0 }, agents: [{ keys: [{ stats: { n: 0 } }] }] });
      expect(JSON.stringify(shown.structuredContent)).not.toContain('resourceUse');
      expect((await client.callTool({ name: 'inspect_agent_stats', arguments: { schemaVersion: 1, scopeId: 'elsewhere' } })).isError).toBe(true);
    } finally { await client.close(); await mcp.close(); }
    const denied = await fixture({ actions: ['define'] });
    await expect(inspectConfiguredAgentStats(denied.project, { schemaVersion: 1, scopeId: 'scope' }, denied.options)).rejects.toMatchObject({ code: 'POLICY_DENIED' });
  });
  it('the CLI says what the numbers are in the person\'s language (EN/TR), never raw codes', async () => {
    const f = await fixture(); await catalog(f); seed(f.ledger, ...work);
    seedResources(f.ledger);
    for (const [lang, expected] of [['en', ['association, not causation', 'acceptance rate, not accuracy', '1/2 accepted, 2 decided', 'worker report 1', 'team total feature (2 agent(s)): 4/6 accepted, 7 decided']],
      ['tr', ['ilişki, nedensellik değil', 'kabul oranı, doğruluk değil', '3/4 kabul, 5 karara bağlandı', 'altyapı 1', 'güven aralığı %30,1–%95,4']]] as const) {
      let text = ''; const sink = { write: (chunk: string) => { text += chunk; return true; } };
      await agentsCommand(['agents', 'stats', lang === 'en' ? 'finance-lead' : 'invoice-auditor', '--scope', 'scope', '--lang', lang],
        { root: f.project, env: f.options.env, stdout: sink, stderr: sink, inspectAgentStats: (root, query, options) => inspectConfiguredAgentStats(root, query, options) });
      for (const phrase of expected) expect(text).toContain(phrase);
      if (lang === 'tr') expect(text).toContain('Örneklenmeyen son süre 1,25 sn');
      if (lang === 'tr') expect(text).toContain('yerel kaynaklar (yaklaşık, kısmi) · 2 makbuzlu deneme');
      expect(text).not.toMatch(/criteria-failed|association-not-causation|CATALOG_EVOLUTION/u);
    }
  });
});
/** S8-3: the aggregator writes only signed by its own key, which a person enrols on a terminal card. */
const enrolAggregator = async (f: Awaited<ReturnType<typeof fixture>>) => { const id = readLocalOsIdentity();
  await enrolConfiguredSigner(f.project, { schemaVersion: 1, scopeId: 'scope', commandId: 'e-aggregator', principal: { issuer: `${id.issuer}/catalog-aggregator`, subject: id.subject }, label: 'aggregator' }, f.options, person); };
describe('aggregator pass', () => {
  it('S8-3: without the aggregator\'s key the pass is read-only — nothing is written and the same rows wait for the key', async () => {
    const f = await fixture({ catalogEvolution: { mode: 'shadow' } }); await catalog(f); seed(f.ledger, ...work);
    expect(await prepareConfiguredCatalogAggregation(f.project, f.options, 'shadow')!.run('scope')).toBeNull();
    expect(count(f.ledger, 'catalog_evolution_positions')).toBe(0);
    await enrolAggregator(f);
    expect(await prepareConfiguredCatalogAggregation(f.project, f.options, 'shadow')!.run('scope')).toMatchObject({ position: 8 });
  });
  it('off loads nothing; shadow records one position with the touched keys, then nothing until a new row; no standing or catalog row changes', async () => {
    const f = await fixture({ unrestricted: true, catalogEvolution: { mode: 'shadow' } }); await catalog(f); seed(f.ledger, ...work); await enrolAggregator(f);
    expect(prepareConfiguredCatalogAggregation(f.project, f.options, 'off')).toBeNull();
    const pass = prepareConfiguredCatalogAggregation(f.project, f.options, 'shadow')!, standings = count(f.ledger, 'agent_standing_revisions');
    const first = await pass.run('scope');
    expect(first).toMatchObject({ mode: 'shadow', previousPosition: 0, position: 8, rowsRead: 8, skippedKeys: 0 });
    expect(first!.keys).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'work-class', workClass: 'feature', n: 7, successes: 5 }),
      expect.objectContaining({ kind: 'agent', agentId: 'invoice-auditor', revision: 1, n: 4, successes: 3, wilson: { lowerMicro: 300636, upperMicro: 954414 } })]));
    expect(await pass.run('scope')).toBeNull();
    seed(f.ledger, auditor('a4'));
    expect(await pass.run('scope')).toMatchObject({ previousPosition: 8, position: 9, keys: [{ kind: 'work-class' }, { kind: 'agent', n: 5, successes: 4 }] });
    expect(count(f.ledger, 'catalog_evolution_positions')).toBe(1); expect(count(f.ledger, 'agent_standing_revisions')).toBe(standings);
    expect(await inspectConfiguredAgentStats(f.project, { schemaVersion: 1, scopeId: 'scope', agentId: 'invoice-auditor' }, f.options)).toMatchObject({ mode: 'shadow', lastPass: { mode: 'shadow', keyCount: 2 } });
  });
  it('a page bound stops the position before the row that would pass maxKeysPerPass; the next pass continues', async () => {
    const f = await fixture({ catalogEvolution: { mode: 'on', overlay: { revision: 'site', pass: { maxKeysPerPass: 2 } } } }); await catalog(f); seed(f.ledger, ...work); await enrolAggregator(f);
    const pass = prepareConfiguredCatalogAggregation(f.project, f.options, 'on')!;
    expect(await pass.run('scope')).toMatchObject({ mode: 'on', position: 5, keys: [{ kind: 'work-class' }, { kind: 'agent', agentId: 'invoice-auditor' }] });
    expect(await pass.run('scope')).toMatchObject({ previousPosition: 5, position: 8 });
  });
  it('N34: an invalid registry overlay → typed refusal; the pass writes nothing and the read computes nothing', async () => {
    const f = await fixture({ catalogEvolution: { mode: 'shadow', overlay: { revision: 'site', stats: { readRowsMax: 999999 } } } }); await catalog(f); seed(f.ledger, ...work); await enrolAggregator(f);
    await expect(prepareConfiguredCatalogAggregation(f.project, f.options, 'shadow')!.run('scope')).rejects.toMatchObject({ code: 'CATALOG_EVOLUTION_REGISTRY_UNAVAILABLE' });
    await expect(inspectConfiguredAgentStats(f.project, { schemaVersion: 1, scopeId: 'scope' }, f.options)).rejects.toMatchObject({ code: 'CATALOG_EVOLUTION_REGISTRY_UNAVAILABLE' });
    expect(count(f.ledger, 'catalog_evolution_positions')).toBe(0);
  });
  it('the switch and the registry overlay are protected configuration: no AI writes them', () => {
    const ai = { issuer: 'host/mcp', assurance: 'workload-verified' };
    for (const key of ['catalogEvolution', 'catalogEvolution.mode', 'catalogEvolution.overlay', 'catalogEvolution.overlay.rules'])
      for (const layer of ['project', 'global']) expect(aiAuthorityFloor(ai, { kind: 'config', id: `${layer}:${key}` }, 'write'), key).toBe(true);
  });
});
