import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, symlink, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, type TestContext } from 'vitest';
import { NATIVE_CLI_HEADLESS_ADAPTER_ID, EffectError, resolvePolicyBindings, type AgentToolSpec } from '#domain/index.js';
import { toolErrorClass } from '#capabilities/index.js';
import { runAgentTurn, SessionStanding, type EffectApprovalGate } from '#engine/index.js';
import { loadConfig, configDisplayView, getConfigKnownSecrets, registerConfigSection, redactForDecision, resolveGlobalConfigPaths, resolveProductLayout, SystemTrustedClock } from '#platform/index.js';
import { z } from 'zod';
import { openSqliteLedger } from '#adapters/core/sqlite-ledger/index.js';
import { createAgentCallDecisions, createAgentFileEdits, createAgentShell } from '#composition/core/agent-turn/index.js';
import { agentTurnWriteFloor, applySandboxWriteSet, fileContentVersion, classifySandboxWritePath, createWorkspaceReadTools, createWorkspaceScope, isSelfSourceWriteFloored, projectEditArea, shellWritePosture, type ShellCallAuthority } from '#adapters/index.js';
import { agentMcpToolScope, mcpTurnTools, type McpOfferedTool } from '#adapters/index.js';


// T-L4 slice 4a (MODES-3: a bindings v2 `auto-edit` entry reads as standart, `ask` as standart that asks for every edit too): the turn's
// permission decision is taken again at the effect on the policy as it is then. A relaxation writes its audit
// event before the effect runs; the effect gate re-decides on every admission, so a deny or a lost relaxation since stops the effect.
const privateAudit = (context: TestContext) => { if (process.platform === 'win32') context.skip('APPROVAL_KEY_PLATFORM_UNSUPPORTED: private no-follow POSIX audit keyring positive cannot execute on Windows'); };
const roots: string[] = [];
afterEach(async () => Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))));
const me = { issuer: 'host', subject: '1000' };
registerConfigSection('b7_fixture', z.object({ secondary: z.string() }).strict(), { optional: true,
  metadata: { descriptionKey: 'config.section', tier: 'advanced', since: '1.0.0-alpha.4', apply: 'live', binding: { state: 'bound', consumers: ['src/platform/core/config'] } } });
const principal = { id: 'os:1000', ...me, assurance: 'os-user' as const, scopeIds: ['scope'] };
const sqlite = { busyTimeoutMs: 1_000, journalMode: 'delete' as const, durability: 'full' as const };
const edit: AgentToolSpec = { name: 'edit_file', version: 1, toolClass: 'edit', description: 'edit', inputSchema: { type: 'object' } } as AgentToolSpec;
const args = { path: 'src/a.ts', old_string: 'a', new_string: 'b' };
// Trusted producer fixture: no wire caller supplies this card/deadline validity port.
const liveRemember = { valid: () => true };
type Effect = 'allow' | 'deny' | 'require-approval';
const snapshot = (tool: Effect, mode: string | null, revision = `p-${tool}-${mode}`, toolGrant = 'edit-tool', modeEntry = 'me-mode') => resolvePolicyBindings({ schemaVersion: 2, revision, roles: [], separationOfDuties: [], restrictions: [],
  grants: [{ id: toolGrant, effect: tool, actions: ['invoke'], scopes: ['scope'], principals: [me], resource: { kind: 'agent-tool', ids: ['edit_file'] },
    ...(tool === 'require-approval' ? { modeEligible: true } : {}) },
  { id: 'file-write', effect: 'allow', actions: ['execute'], scopes: ['scope'], principals: [me], resource: { kind: 'operation', ids: ['workspace.file.write'] } },
  // PRE-9 (b): a stored full-auto counts only while the company grant allows it (re-checked on every call).
  ...(mode === 'full-auto' ? [{ id: 'full-auto-set', effect: 'allow', actions: ['set'], scopes: ['scope'], principals: [me], resource: { kind: 'permission-mode', ids: ['full-auto'] } }] : [])] },
mode === null ? { schemaVersion: 1, revision: 'b', bindings: [] } : { schemaVersion: 2, revision: 'b', bindings: [], modes: [{ id: modeEntry, principal: me, scopes: ['scope'], mode }] });

/** `loads[i]` is what the i-th policy load returns (the last one repeats): authorize loads once, execute once, each admission once. */
async function fixture(loads: unknown[], options: { standing?: { memory: SessionStanding; session: string }; floored?: boolean; selfSource?: boolean; fullAccess?: boolean; shell?: boolean; realAreas?: boolean; worker?: boolean; clockMs?: number; knownSecret?: string; secondaryKnownSecret?: string; shellTier?: 'read-low';
  onPolicy?: (read: number) => void | Promise<void>; auditWait?: Promise<void>; auditStarted?: () => void } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'dn-call-decisions-')); roots.push(root);
  const data = join(root, 'data'); await mkdir(data, { mode: 0o700 });
  const ledger = join(root, 'ledger.db'); openSqliteLedger(ledger, sqlite).close();
  let loaded = 0;
  let config: object = { company: { id: 'fixture-company' }, storage: { sqlite }, approvals: { keyFile: 'authority.key' } };
  if (options.knownSecret) {
    await mkdir(join(root, '.deckent'), { recursive: true });
    // SEC-3: only the installation (global) layer may hold a $DECK reference.
    const env = { HOME: root, USERPROFILE: root, APPDATA: root, LOCALAPPDATA: root, XDG_CONFIG_HOME: root }, installationPath = resolveGlobalConfigPaths(env).platformPath;
    await mkdir(dirname(installationPath), { recursive: true }); await writeFile(join(root, '.deckent/config.json'), '{}');
    await writeFile(installationPath, JSON.stringify({ projectName: '$DECK:B7_TEST', ...(options.secondaryKnownSecret ? { b7_fixture: { secondary: '$DECK:B7_SECOND' } } : {}) }));
    config = await loadConfig(root, { env,
      secretResolver: async name => name === 'B7_TEST' ? options.knownSecret : name === 'B7_SECOND' ? options.secondaryKnownSecret : undefined });
    expect(configDisplayView(config as never).projectName).toBe('[REDACTED]');
    if (options.secondaryKnownSecret) expect(configDisplayView(config as never)['b7_fixture']).toEqual({ secondary: '[REDACTED]' });
    expect(config).not.toHaveProperty('knownSecrets');
    expect(JSON.stringify(getConfigKnownSecrets(config))).toBe('{}');
  }
  const context = { principal, installationId: 'fixture-installation', document: loads[0], policy: { async load() { await options.onPolicy?.(loaded + 1); return loads[Math.min(loaded++, loads.length - 1)]; } },
    path: async () => { options.auditStarted?.(); await options.auditWait; return ledger; },
    layout: resolveProductLayout({ projectRoot: root, root: data, platform: process.platform === 'win32' ? 'win32' : 'posix' }), config };
  let plans = 0;
  const edits = { async plan() { plans++; return { ok: true }; }, floored: () => options.floored ?? false, authority: () => false, selfSource: () => options.selfSource ?? false, folders: () => [], target: (_tool: string, given: Record<string, unknown>) => String(given['path']) };
  const scope = await createWorkspaceScope(root);
  if (options.realAreas) {
    for (const dir of ['src', 'dist', 'scripts', 'assets', '.agents/refactor', '.github', '.deckent']) await mkdir(join(root, dir), { recursive: true });
    for (const path of ['src/a.ts', 'dist/x.js', 'scripts/b.mjs', 'assets/c.json', 'package.json', '.agents/refactor/x.mjs', '.github/w.yml', 'AGENTS.md', 'src/package.json', '.deckent/config.json']) await writeFile(join(root, path), 'a');
  }
  const realEdits = options.realAreas ? createAgentFileEdits({ area: projectEditArea(scope), peer: {} as never, context: context as never, scopeId: 'scope', turnId: 'turn',
    authority: rel => rel === '.deckent/config.json', selfSource: isSelfSourceWriteFloored }) : null;
  const realShell = options.realAreas ? createAgentShell({ scope, peer: {} as never, config: { realm: 'require-sandbox' } as never, context: context as never,
    scopeId: 'scope', turnId: 'turn', channel: {} as never, scratch: null, productState: [], selfSource: true, writeFloor: agentTurnWriteFloor(() => false, false, true),
    sandboxes: [{ kind: 'bubblewrap', usable: () => ({ ok: true, realm: { kind: 'bubblewrap' } as never, marker: 'sandbox: test', notice: null, posture: () => '', containment: 'sandbox', writeSets: true }) }] }) : null;
  const inner: EffectApprovalGate = { async admit(_descriptor, decision) { if (decision !== 'allow') throw new EffectError('EFFECT_APPROVAL_REQUIRED'); } };
  const approvals = { gate: () => ({ gate: inner, async close() {} }) };
  const decisions = createAgentCallDecisions({ context: context as never, clock: options.clockMs === undefined ? new SystemTrustedClock() : { sample: () => ({ wallMs: options.clockMs!, monotonicMs: 1 }) }, scopeId: 'scope', turnId: 'turn', edits: (() => realEdits ?? edits) as never,
    ...(options.worker ? { origin: { kind: 'run' as const, ceiling: null } } : {}),
    shell: realShell ?? (options.shell ? { async plan() { return { ok: true }; }, tier: () => options.shellTier ?? 'other-modify', containment: () => ({ realm: 'sandbox', contained: true }) } as never : null), approvals: approvals as never, fetch: null, ...(options.standing ? { standing: options.standing } : {}), ...(options.fullAccess ? { fullAccess: true } : {}) });
  const events = () => { const db = new DatabaseSync(ledger, { readOnly: true }); try { return db.prepare('SELECT event_id FROM audit_events').all().length; } finally { db.close(); } };
  const auditRecords = () => { const db = new DatabaseSync(ledger, { readOnly: true }); try {
    return db.prepare('SELECT record FROM audit_events').all().map(row => JSON.parse(String(row['record'])) as { event: { policyRevision: string; subject: { mode: string; kind: string; phase?: string; source?: string; approvalId?: string | null } & Record<string, unknown> } });
  } finally { db.close(); } };
  let lastAuthority: string | undefined;
  /** Runs the call as the effect application does: two admissions (submit, then before the first claim), recording what each saw. */
  const execute = async () => {
    const seen: { eventsAtRun: number; admissions: string[] } = { eventsAtRun: -1, admissions: [] };
    const outcome = await decisions.execute(edit, args, { round: 1, index: 0 }, 'call_1', async (gate, authority) => {
      lastAuthority = authority;
      seen.eventsAtRun = events();
      for (let pass = 0; pass < 2; pass++) {
        try { await gate.admit({ approval: 'policy' } as never, 'require-approval', { commandId: 'effect-1' } as never, principal as never, { record: null } as never); seen.admissions.push('admitted'); }
        catch (error) { seen.admissions.push((error as { code: string }).code); return { status: 'error', text: (error as { code: string }).code }; }
      }
      return { status: 'ok', text: 'ran' };
    });
    return { outcome, ...seen };
  };
  return { decisions, root, scope, realShell, realEdits, execute, events, auditRecords, knownSecrets: getConfigKnownSecrets(config), plans: () => plans, authority: () => lastAuthority, failAudit: () => { context.config.approvals.keyFile = '/'; } };
}

it.skipIf(process.platform !== 'linux')('returns the same ordinary edit miss to chat and Run workers without exposing or changing the file', async () => {
  const original = ('x'.repeat(99) + '\n').repeat(3500) + 'Customer account total\n\nCustomer account balance\nprivate value\nend\n';
  for (const worker of [false, true]) {
    const { decisions, root } = await fixture([snapshot('allow', null)], { realAreas: true, worker });
    const file = join(root, args.path), given = { ...args, old_string: '\nCustomer account balance\nguessed value' };
    await writeFile(file, original);
    await decisions.authorize(edit, given);
    const result = decisions.prepare(edit, given);
    expect.soft(result).toEqual({ ok: false, text: '[deckent] edit_file: error=old_string not found; the closest text starts at line 3503 and differs at line 3504. Read lines 3502-3505 with read_file, copy them exactly and try again.' });
    expect(toolErrorClass(result)).toBe('ordinary');
    const read = await (await createWorkspaceReadTools(root)).execute('read_file', { path: args.path, startLine: 3502, endLine: 3505 });
    const copied = read.text.split('\n').slice(1, 4).map(row => row.slice(row.indexOf('\t') + 1)).join('\n');
    expect(copied).toBe('\nCustomer account balance\nprivate value');
    const retry = { ...given, old_string: copied };
    await decisions.authorize(edit, retry);
    expect(decisions.prepare(edit, retry)).toMatchObject({ ok: true });
    expect(await readFile(file, 'utf8')).toBe(original);
  }
});

it.skipIf(process.platform !== 'linux')('keeps the CRLF retry and the real text difference within the worker error line', async () => {
  const { decisions, root } = await fixture([snapshot('allow', null)], { realAreas: true, worker: true });
  const original = '\r\n'.repeat(100_000) + '  Customer balance\r\n' + 'same\r\n'.repeat(10) + 'amount = 23\r\n';
  await writeFile(join(root, args.path), original);
  const given = { ...args, old_string: 'Customer balance\n' + 'same\n'.repeat(10) + 'amount = 24' };
  await decisions.authorize(edit, given);
  const result = decisions.prepare(edit, given);
  if (result.ok) throw new Error('Expected an edit miss');
  expect(result.text).toContain('differs at 100012. read_file lines 100004-100012.');
  expect(result.text).toContain('send \\r\\n between lines, or edit one line at a time.');
  expect(result.text.length).toBeLessThanOrEqual(200);
});

/** MODES-3: a policy snapshot with the company grant `permission-mode`/`set` `full-access` (null: none) and a v3 mode entry. */
const withAccess = (tool: Effect, grant: Effect | null, revision = `p-fa-${tool}-${grant}`, mode = 'full-auto') => {
  const base = snapshot(tool, 'full-auto', revision) as { grants: unknown[] } & Record<string, unknown>;
  return resolvePolicyBindings({ schemaVersion: 2, revision, roles: [], separationOfDuties: [], restrictions: [], grants: [...base.grants,
    ...(grant ? [{ id: 'fa', effect: grant, actions: ['set'], scopes: ['scope'], principals: [me], resource: { kind: 'permission-mode', ids: ['full-access'] } }] : [])] },
  { schemaVersion: 3, revision: 'b', bindings: [], modes: [{ id: 'me-mode', principal: me, scopes: ['scope'], mode: mode === 'full-auto' ? 'full-auto' : 'full-access' }] });
};

describe('permission decision at the effect (T-L4 slice 4a)', () => {
  it('requires POSIX private audit keyring — writes the audit event before the effect runs and admits the relaxed call on each admission', async context => { privateAudit(context);
    const f = await fixture([snapshot('require-approval', 'auto-edit')]);
    expect(await f.decisions.authorize(edit, args)).toBe('allow');
    expect(f.decisions.prepare(edit, args)).toEqual({ ok: true, requireApproval: false });
    expect(await f.execute()).toEqual({ outcome: { status: 'ok', text: 'ran' }, eventsAtRun: 1, admissions: ['admitted', 'admitted'] });
    expect(f.events()).toBe(1);
  });

  it('requires POSIX private audit keyring — stops the effect when the policy denies between the audit and an admission; runs nothing when it changed before the effect', async context => { privateAudit(context);
    const denied = await fixture([snapshot('require-approval', 'auto-edit'), snapshot('require-approval', 'auto-edit'), snapshot('require-approval', 'auto-edit'), snapshot('deny', 'auto-edit')]);
    expect(await denied.decisions.authorize(edit, args)).toBe('allow');
    expect(await denied.execute()).toMatchObject({ outcome: { status: 'error', text: 'POLICY_DENIED' }, admissions: ['admitted', 'POLICY_DENIED'] });
    const original = denied.auditRecords()[0];
    expect(await denied.decisions.flushRefusals()).toBeNull();
    expect(denied.auditRecords()).toEqual([original, expect.objectContaining({ event: expect.objectContaining({ policyRevision: 'p-deny-auto-edit+b',
      subject: expect.objectContaining({ kind: 'access-refusal-summary', decisionSource: 'deckent-decision', evidenceBasis: 'agent-tool-policy',
        reasonCode: 'AGENT_TOOL_POLICY_DENIED', operationClass: 'invoke', commandId: 'effect-1', count: 1,
        target: { role: 'tool', identity: null }, call: { turnId: 'turn', callId: 'call_1', round: 1, index: 0 } }) }) })]);
    const lost = await fixture([snapshot('require-approval', 'auto-edit'), snapshot('require-approval', 'auto-edit'), snapshot('require-approval', 'ask')]);
    expect(await lost.decisions.authorize(edit, args)).toBe('allow');
    expect(await lost.execute()).toMatchObject({ outcome: { status: 'error', text: 'EFFECT_APPROVAL_REQUIRED' }, admissions: ['EFFECT_APPROVAL_REQUIRED'] });
    expect(await lost.decisions.flushRefusals()).toBeNull();
    expect(lost.auditRecords().map(row => row.event.subject.kind)).toEqual(['permission-mode', 'access-refusal-summary']);
    expect(lost.auditRecords()[1]?.event).toMatchObject({ policyRevision: 'p-require-approval-ask+b',
      subject: { evidenceBasis: 'agent-tool-policy', reasonCode: 'AGENT_TOOL_APPROVAL_REQUIRED', commandId: 'effect-1' } });
    for (const [changed, text] of [[snapshot('deny', 'auto-edit'), 'denied-by-policy'], [snapshot('require-approval', 'ask'), 'approval-required']] as const) {
      const before = await fixture([snapshot('require-approval', 'auto-edit'), changed]);
      expect(await before.decisions.authorize(edit, args)).toBe('allow');
      const result = await before.execute();
      expect(result).toMatchObject({ eventsAtRun: -1, admissions: [] });
      expect(result.outcome.text).toContain(text);
      expect(before.events()).toBe(0);
    }
  });

  it('requires POSIX private audit keyring — admits only the decision the audit event recorded: another mode, revision or a plain allow since stops the effect (Astra 2133)', async context => { privateAudit(context);
    // authorize, execute (the audited decision), then the admissions. Astra's case: audited in auto-edit, admitted after a switch to full-auto.
    const audited = snapshot('require-approval', 'auto-edit');
    const sameRevision = 'p-require-approval-auto-edit';
    for (const [label, later] of [['mode', snapshot('require-approval', 'full-auto')], ['revision', snapshot('require-approval', 'auto-edit', 'p-edited')],
      ['plain allow', snapshot('allow', 'auto-edit')], ['mode, revision not bumped', snapshot('require-approval', 'full-auto', sameRevision)],
      ['company grant, revision not bumped', snapshot('require-approval', 'auto-edit', sameRevision, 'edit-tool-2')],
      ['person entry, revision not bumped', snapshot('require-approval', 'auto-edit', sameRevision, 'edit-tool', 'me-mode-2')]] as const) {
      const f = await fixture([audited, audited, later]);
      expect(await f.decisions.authorize(edit, args)).toBe('allow');
      expect({ label, ...(await f.execute()) }).toEqual({ label, outcome: { status: 'error', text: 'EFFECT_APPROVAL_REQUIRED' }, eventsAtRun: 1,
        admissions: ['EFFECT_APPROVAL_REQUIRED'] });
      // No second event: the one audited decision is not replaced by the new one.
      expect(f.events()).toBe(1);
    }
    // A change between the two admissions stops the second one.
    const second = await fixture([audited, audited, audited, snapshot('require-approval', 'full-auto')]);
    expect(await second.decisions.authorize(edit, args)).toBe('allow');
    expect(await second.execute()).toMatchObject({ outcome: { status: 'error', text: 'EFFECT_APPROVAL_REQUIRED' }, admissions: ['admitted', 'EFFECT_APPROVAL_REQUIRED'] });
    // An equal snapshot read again (same revision, same relaxation) is still admitted.
    const same = await fixture([audited, audited, snapshot('require-approval', 'auto-edit')]);
    expect(await same.decisions.authorize(edit, args)).toBe('allow');
    expect(await same.execute()).toMatchObject({ outcome: { status: 'ok', text: 'ran' }, admissions: ['admitted', 'admitted'] });
  });

  it('requires POSIX private audit keyring — Astra 2134 R2 repro: changing the relaxed mode after audit must not use the stale audit event', async context => { privateAudit(context);
    const f = await fixture([snapshot('require-approval', 'auto-edit'), snapshot('require-approval', 'auto-edit'), snapshot('require-approval', 'full-auto')]);
    expect(await f.decisions.authorize(edit, args)).toBe('allow');
    const result = await f.execute();
    expect(result.outcome.status).toBe('error');
    // The one event still describes the audited decision, and nothing was admitted under the new one.
    expect(result).toMatchObject({ eventsAtRun: 1, admissions: ['EFFECT_APPROVAL_REQUIRED'] });
    expect(f.auditRecords().map(record => [record.event.policyRevision, record.event.subject.mode]))
      .toEqual([['p-require-approval-auto-edit+b', 'standart']]);
  });

  it('requires POSIX private audit keyring — answers deny before planning and fails closed on an unreadable policy', async context => { privateAudit(context);
    const f = await fixture([snapshot('deny', 'full-auto')]);
    expect(await f.decisions.authorize(edit, args)).toBe('deny');
    expect(f.plans()).toBe(0);
    const broken = await fixture([{ schemaVersion: 9 }]);
    expect(await broken.decisions.authorize(edit, args)).toBe('deny');
    expect(broken.decisions.prepare(edit, args)).toEqual({ ok: true, requireApproval: true });
  });

  // PERSISTENT-APPROVALS G6: a standing approval lowers the owner approval of an ordinary edit exactly like a mode relaxation does — audited
  // before the effect, re-decided on every admission, admitted only as audited — and "this session" is remembered only after its audit.
  const KEY = 'v1:edit_file:directory:src/*';
  const asks = snapshot('require-approval', 'ask');
  const withGrant = (id = 'standing-1', revision = 'p-grant') => {
    const base = snapshot('require-approval', 'ask', revision) as { grants: unknown[] } & Record<string, unknown>;
    return resolvePolicyBindings({ schemaVersion: 2, revision, roles: [], separationOfDuties: [], restrictions: [], grants: [...base.grants, { id, effect: 'allow', actions: ['invoke'], scopes: ['scope'],
      principals: [me], resource: { kind: 'agent-tool-call', ids: [KEY] } }] }, { schemaVersion: 2, revision: 'b', bindings: [], modes: [{ id: 'me-mode', principal: me, scopes: ['scope'], mode: 'ask' }] });
  };

  it('requires POSIX private audit keyring — this session: asks until the card answer is remembered (audited first), then lowers the call, audits its use before the effect, and is gone after a restart', async context => { privateAudit(context);
    const memory = new SessionStanding(), session = 'conversation-1';
    const f = await fixture([asks], { standing: { memory, session } });
    expect(await f.decisions.authorize(edit, args)).toBe('require-approval');
    expect(await f.decisions.remember(edit, args, { round: 1, index: 0 }, 'call_1', 'approval-1', liveRemember)).toBe(true);
    expect(f.auditRecords().map(record => [record.event.subject.kind, record.event.subject.phase, record.event.subject.source, record.event.subject.approvalId]))
      .toEqual([['standing-approval', 'remembered', 'session', 'approval-1']]);
    expect(memory.has(session, KEY)).toBe(true);
    expect(await f.decisions.authorize(edit, args)).toBe('allow');
    expect(await f.execute()).toEqual({ outcome: { status: 'ok', text: 'ran' }, eventsAtRun: 2, admissions: ['admitted', 'admitted'] });
    expect(f.auditRecords().map(record => record.event.subject.phase)).toEqual(['remembered', 'used']);
    // A restarted service holds nothing: the same call asks again.
    const restarted = await fixture([asks], { standing: { memory: new SessionStanding(), session } });
    expect(await restarted.decisions.authorize(edit, args)).toBe('require-approval');
  });

  it('requires POSIX private audit keyring — a call the standing approval does not name, another conversation, or the write floor still asks; nothing is remembered without an audit', async context => { privateAudit(context);
    const memory = new SessionStanding();
    memory.remember('conversation-1', KEY);
    const other = await fixture([asks], { standing: { memory, session: 'conversation-2' } });
    expect(await other.decisions.authorize(edit, args)).toBe('require-approval');
    const elsewhere = await fixture([asks], { standing: { memory, session: 'conversation-1' } });
    expect(await elsewhere.decisions.authorize(edit, { ...args, path: 'docs/a.md' })).toBe('require-approval');
    const floored = await fixture([asks], { standing: { memory, session: 'conversation-1' }, floored: true });
    expect(await floored.decisions.authorize(edit, args)).toBe('require-approval');
    expect(await floored.decisions.remember(edit, args, { round: 1, index: 0 }, 'call_1', 'approval-1', liveRemember)).toBe(false);
    expect(floored.events()).toBe(0);
  });

  it('requires POSIX private audit keyring — the persisted grant lowers the call and is audited as a grant; losing the session memory or the grant before an admission stops the effect', async context => { privateAudit(context);
    const granted = await fixture([withGrant()]);
    expect(await granted.decisions.authorize(edit, args)).toBe('allow');
    expect(await granted.execute()).toMatchObject({ outcome: { status: 'ok' }, eventsAtRun: 1, admissions: ['admitted', 'admitted'] });
    expect(granted.auditRecords()[0]!.event.subject).toMatchObject({ kind: 'standing-approval', phase: 'used', source: 'grant', grantId: 'standing-1' });
    // Revoked, replaced by another grant id, or the policy revision changed (same grant) between the audit and an admission: the audited decision is gone.
    for (const later of [asks, withGrant('standing-2'), withGrant('standing-1', 'p-edited')]) {
      const f = await fixture([withGrant(), withGrant(), later]);
      expect(await f.decisions.authorize(edit, args)).toBe('allow');
      expect(await f.execute()).toMatchObject({ outcome: { status: 'error', text: 'EFFECT_APPROVAL_REQUIRED' }, admissions: ['EFFECT_APPROVAL_REQUIRED'] });
    }
    const memory = new SessionStanding();
    memory.remember('c', KEY);
    const dropped = await fixture([asks], { standing: { memory, session: 'c' } });
    expect(await dropped.decisions.authorize(edit, args)).toBe('allow');
    const seen: string[] = [];
    await dropped.decisions.execute(edit, args, { round: 1, index: 0 }, 'call_1', async gate => {
      memory.forget('c');
      try { await gate.admit({ approval: 'policy' } as never, 'require-approval', {} as never, principal as never, { record: null } as never); seen.push('admitted'); }
      catch (error) { seen.push((error as { code: string }).code); }
      return { status: 'ok', text: 'x' };
    });
    expect(seen).toEqual(['EFFECT_APPROVAL_REQUIRED']);
  });

  // MODES-3: a launched full-access turn. Every effect call it allows is one sealed `full-access-call` event before the effect — a plain allow
  // too — and the effect gate admits only that decision again: a revoked grant (or a turn without the flag) is not what was audited.
  it('requires POSIX private audit keyring — full access: a plain allow and a floor path both run, each audited once as a full-access call before the effect', async context => { privateAudit(context);
    const plain = await fixture([withAccess('allow', 'allow')], { fullAccess: true });
    expect(await plain.decisions.authorize(edit, args)).toBe('allow');
    expect(await plain.execute()).toEqual({ outcome: { status: 'ok', text: 'ran' }, eventsAtRun: 1, admissions: ['admitted', 'admitted'] });
    expect(plain.auditRecords().map(record => record.event.subject)).toEqual([expect.objectContaining({ kind: 'full-access-call', cell: 'edit', policy: 'allow', raised: false,
      company: null, grant: 'fa', summary: { kind: 'edit', path: 'src/a.ts' } })]);
    const floor = await fixture([withAccess('require-approval', 'allow')], { fullAccess: true, floored: true });
    expect(await floor.decisions.authorize(edit, args)).toBe('allow');
    expect(await floor.execute()).toMatchObject({ outcome: { status: 'ok' }, eventsAtRun: 1 });
    expect(floor.auditRecords()[0]!.event.subject).toMatchObject({ kind: 'full-access-call', cell: 'edit-floor', policy: 'require-approval', raised: false, company: 'edit-tool' });
  });

  it('requires POSIX private audit keyring — full access: a grant revoked or denied after the audit stops the effect; without the grant or without the launch flag it is the stored mode', async context => { privateAudit(context);
    for (const later of [withAccess('allow', null), withAccess('allow', 'deny'), withAccess('allow', 'allow', 'p-edited')]) {
      const f = await fixture([withAccess('allow', 'allow'), withAccess('allow', 'allow'), later], { fullAccess: true });
      expect(await f.decisions.authorize(edit, args)).toBe('allow');
      expect(await f.execute()).toMatchObject({ outcome: { status: 'error', text: 'EFFECT_APPROVAL_REQUIRED' }, eventsAtRun: 1, admissions: ['EFFECT_APPROVAL_REQUIRED'] });
      expect(f.events()).toBe(1);
    }
    // No grant: the floor asks (standart reading). A stored full-access start mode without the launch flag is standart too.
    const noGrant = await fixture([withAccess('allow', null)], { fullAccess: true, floored: true });
    expect(await noGrant.decisions.authorize(edit, args)).toBe('require-approval');
    const stored = await fixture([withAccess('allow', 'allow', 'p-stored', 'full-access')], { floored: true });
    expect(await stored.decisions.authorize(edit, args)).toBe('require-approval');
    expect(noGrant.events() + stored.events()).toBe(0);
  });
});

describe('call authority at the effect (merge Astra 2170 x MODES-3)', () => {
  // Merge Astra 2170 x MODES-3 (owner 2026-09-29): the decision tells the effect who stands behind the call — the sandboxed shell derives its
  // write posture from it (`shellWritePosture`): an audited full-access call is `full-access`, never the unattended read-only posture.
  it('requires POSIX private audit keyring — hands the effect the call authority: owner-approved for a card, full-access for an audited full-access call, unattended otherwise', async context => { privateAudit(context);
    const cases: readonly [string, unknown, boolean, string][] = [['card (ask edits)', snapshot('require-approval', 'ask'), false, 'owner-approved'],
      ['full access', withAccess('allow', 'allow'), true, 'full-access'], ['full access over a floor raise', withAccess('require-approval', 'allow'), true, 'full-access'],
      ['mode relaxation', snapshot('require-approval', 'auto-edit'), false, 'unattended'], ['silent allow', snapshot('allow', null), false, 'unattended'],
      ['full-auto relaxation with the grant but no launch flag', withAccess('require-approval', 'allow'), false, 'unattended']];
    for (const [label, loaded, fullAccess, authority] of cases) {
      const f = await fixture([loaded], { fullAccess });
      await f.decisions.authorize(edit, args);
      await f.execute();
      expect({ label, authority: f.authority() }).toEqual({ label, authority });
    }
  });

  // The one posture derivation, pinned per owner rule (2026-09-29): full access is comprehensive (never project read-only; only the configuration
  // file, its turn's floor, stays read-only); standart/full-auto keep the Astra 2170 postures; a revoked full-access turn's unattended call is
  // read-only whatever its tier.
  // SHELL-OVERLAY: a full-auto relaxation past the narrow set, in a realm that keeps writes aside, gets the write set (the project is not
  // read-only: its writes are decided like edits afterwards); without such a realm, or for any other authority, the postures above hold.
  it('derives every write posture from the call authority, the tier, the turn and whether the realm keeps writes aside', () => {
    const tiers = ['read-none', 'read-low', 'narrow-mutating', 'destructive', 'always-ask', 'other-modify'] as const;
    for (const authority of ['owner-approved', 'full-access', 'full-auto', 'unattended'] as const satisfies readonly ShellCallAuthority[]) {
      for (const tier of tiers) {
        for (const fullAccessTurn of [false, true]) {
          for (const writeSets of [false, true]) {
            const writeSet = authority === 'full-auto' && writeSets && tier !== 'narrow-mutating' && !fullAccessTurn;
            // W3-SANDBOX: a card in a normal turn retains the realm's write set; full-access keeps authority files floored.
            const expected = authority === 'owner-approved' ? { writeFloorReadOnly: fullAccessTurn, projectReadOnly: false, writeSet: writeSets && !fullAccessTurn }
              : authority === 'full-access' ? { writeFloorReadOnly: true, projectReadOnly: false, writeSet: false }
                : writeSet ? { writeFloorReadOnly: true, projectReadOnly: false, writeSet: true }
                  : { writeFloorReadOnly: true, projectReadOnly: fullAccessTurn || tier !== 'narrow-mutating', writeSet: false };
            // OPEN-SANDBOX: the launched full-access mode, and the owner's card inside a full-access turn, run in the open view.
            const open = authority === 'full-access' || authority === 'owner-approved' && fullAccessTurn;
            expect({ authority, tier, fullAccessTurn, writeSets, ...shellWritePosture(authority, tier, fullAccessTurn, writeSets) })
              .toEqual({ authority, tier, fullAccessTurn, writeSets, ...expected, open });
          }
        }
      }
    }
  });
});

describe('SELF-SOURCE-FLOOR R1 classification and normalized session targets', () => {
  it('classifies actual edit plans with authority then static floor then self-source, and refuses hard-floor session answers', async () => {
    const memory = new SessionStanding(), session = 'r1';
    const f = await fixture([snapshot('allow', 'full-auto')], { realAreas: true, standing: { memory, session } });
    if (process.platform !== 'linux' || !existsSync('/proc/self/fd')) {
      expect(await f.scope.open('src', 'dir')).toEqual({ ok: false, error: 'platform-unsupported' });
      expect(await f.decisions.authorize(edit, args)).toBe('require-approval');
      expect(f.decisions.prepare(edit, args)).toEqual({ ok: false, text: '[deckent] edit_file: error=parent-platform-unsupported' });
      expect(await f.decisions.remember(edit, args, { round: 1, index: 0 }, 'call', 'approval', liveRemember)).toBe(false);
      expect(f.events()).toBe(0);
      expect(await readFile(join(f.root, args.path), 'utf8')).toBe('a');
      console.log('verify-not-run: ' + JSON.stringify({ file: 'tests/contracts/composition/agent-call-decisions.test.ts', test: expect.getState().currentTestName, state: 'skipped', variant: 'descriptor-backed-edit-plans', reason: 'WORKSPACE_PLATFORM_UNSUPPORTED: real scope refuses planning; no session answer or effect; Linux classification positive remains required' }));
      return;
    }
    for (const path of ['package.json', '.agents/refactor/x.mjs', '.github/w.yml', 'AGENTS.md', 'src/package.json']) {
      const given = { ...args, path };
      expect(await f.decisions.authorize(edit, given), path).toBe('require-approval');
      expect(f.decisions.cell(edit, given), path).toBe('edit-floor');
      expect(await f.decisions.remember(edit, given, { round: 1, index: 0 }, 'call', 'approval', liveRemember), path).toBe(false);
    }
    // F1 (B5): a write under missing folders plans them and the card names them; a floored new file still asks (lib/new/package.json).
    // A floor-named folder (lib/package.json/, Astra 2182 R3), a link component or a denied folder plans nothing; nothing is made.
    for (const [path, floored] of [['lib/new/package.json', true], ['notes/deep/first.txt', false]] as const) {
      const given = { path, content: 'x\n' };
      expect(await f.realEdits!.plan('write_file', given), path).toMatchObject({ ok: true });
      expect(f.realEdits!.floored('write_file', given), path).toBe(floored);
    }
    expect(f.realEdits!.preview('write_file', { path: 'notes/deep/first.txt', content: 'x\n' })).toContain('Also creates the folder(s): notes/, notes/deep/');
    expect(f.realEdits!.folders('write_file', { path: 'notes/deep/first.txt', content: 'x\n' })).toEqual(['notes', 'notes/deep']);
    await symlink(join(f.root, 'src'), join(f.root, 'linked'));
    for (const path of ['lib/package.json/x.txt', 'linked/new/x.txt', '.git/new/x.txt']) expect(await f.realEdits!.plan('write_file', { path, content: 'x' }), path).toMatchObject({ ok: false });
    expect(existsSync(join(f.root, 'notes')) || existsSync(join(f.root, 'lib')) || existsSync(join(f.root, 'src', 'new'))).toBe(false);
    const authority = { ...args, path: '.deckent/config.json' };
    expect(await f.decisions.authorize(edit, authority)).toBe('require-approval');
    expect(f.decisions.cell(edit, authority)).toBe('edit-authority');
    expect(await f.decisions.remember(edit, authority, { round: 1, index: 0 }, 'call', 'approval', liveRemember)).toBe(false);
    for (const path of ['src/a.ts', 'dist/x.js', 'scripts/b.mjs', 'assets/c.json']) {
      const given = { ...args, path };
      expect(await f.decisions.authorize(edit, given), path).toBe('require-approval');
      expect(f.decisions.cell(edit, given), path).toBe('edit-self-source');
    }
    expect(f.events()).toBe(0);
  });

  it('keeps self-source reads contained and card-free in full-auto while build output entries still ask', async context => {
    if (process.platform !== 'linux' || !existsSync('/proc/self/fd')) context.skip('WORKSPACE_PLATFORM_UNSUPPORTED: descriptor-backed read and write-set positive requires Linux /proc/self/fd');
    const base = snapshot('allow', 'full-auto') as { grants: unknown[] };
    const policy = resolvePolicyBindings({ schemaVersion: 2, revision: 'p', roles: [], separationOfDuties: [], restrictions: [], grants: [...base.grants,
      { id: 'shell', effect: 'require-approval', modeEligible: true, actions: ['invoke'], scopes: ['scope'], principals: [me], resource: { kind: 'agent-tool', ids: ['run_shell'] } },
      { id: 'run', effect: 'allow', actions: ['execute'], scopes: ['scope'], principals: [me], resource: { kind: 'operation', ids: ['host.shell.run'] } }] },
      { schemaVersion: 3, revision: 'b', bindings: [], modes: [{ id: 'mode', principal: me, scopes: ['scope'], mode: 'full-auto' }] });
    const f = await fixture([policy], { realAreas: true });
    const tool = { ...edit, name: 'run_shell', toolClass: 'shell' } as AgentToolSpec;
    for (const command of ['grep -rn x src/', 'git log -- src/a.ts', 'ls -R dist']) {
      const given = { command };
      expect(await f.decisions.authorize(tool, given), command).toBe('allow');
      expect(f.realShell!.containment(tool.name, given), command).toEqual({ realm: 'sandbox', contained: true });
      expect(f.decisions.prepare(tool, given), command).toEqual({ ok: true, requireApproval: false });
    }
    const given = { command: 'node scripts/build.mjs' };
    expect(await f.decisions.authorize(tool, given)).toBe('require-approval');
    expect(f.decisions.prepare(tool, given)).toEqual({ ok: true, requireApproval: true }); // Existing node always-ask: one pre-card.
    const overlayCall = { command: 'touch dist/x.js' };
    expect(await f.decisions.authorize(tool, overlayCall)).toBe('allow');
    const result = await f.decisions.execute(tool, overlayCall, { round: 1, index: 0 }, 'overlay', async (_gate, _authority, writes) => {
      const cell = classifySandboxWritePath(f.scope, () => false, 'dist/x.js', 'write', true);
      expect(cell).toBe('edit-self-source');
      if (cell === 'denied') throw new Error('unexpected denial');
      const upper = join(f.root, 'upper'); await mkdir(join(upper, 'dist'), { recursive: true });
      await writeFile(join(upper, 'dist/x.js'), 'build output');
      // The scan input is injected; this verifies settlement, not native overlay listing.
      const scan = { ok: true as const, refused: [], conflicts: [], emptyDirectories: [], directoryModes: new Map<string, number>(), newDirectories: new Set<string>(),
        changes: [{ kind: 'write' as const, rel: 'dist/x.js', lowerVersion: fileContentVersion(Buffer.from('a')), digest: 'a'.repeat(64), mode: 0o600, size: 12 }] };
      let effects = 0;
      const report = await applySandboxWriteSet({ scan, signal: new AbortController().signal, ensureParents: async () => true,
        classify: (rel, kind) => classifySandboxWritePath(f.scope, () => false, rel, kind, true), decider: writes!, async execute() { effects++; } });
      expect(report.notApplied).toEqual([{ rel: 'dist/x.js', reason: 'write-floor' }]);
      expect(effects).toBe(0);
      expect(await readFile(join(f.root, 'dist/x.js'), 'utf8')).toBe('a');
      expect(await readFile(join(upper, 'dist/x.js'), 'utf8')).toBe('build output');
      return { status: 'ok', text: 'checked' };
    });
    expect(result).toEqual({ status: 'ok', text: 'checked' });
  });

  it('uses the normalized edit target for self-source session keys', async () => {
    const memory = new SessionStanding(), session = 'normalized';
    const f = await fixture([snapshot('require-approval', 'ask')], { realAreas: true, standing: { memory, session } });
    const raw = { ...args, path: './src/a.ts' };
    if (process.platform !== 'linux' || !existsSync('/proc/self/fd')) {
      expect(await f.scope.resolve(raw.path)).toEqual({ ok: false, error: 'platform-unsupported' });
      expect(await f.decisions.authorize(edit, raw)).toBe('require-approval');
      expect(f.decisions.prepare(edit, raw)).toEqual({ ok: false, text: '[deckent] edit_file: error=parent-platform-unsupported' });
      expect(await f.decisions.remember(edit, raw, { round: 1, index: 0 }, 'call', 'approval', liveRemember)).toBe(false);
      expect(memory.has(session, 'v1:session:edit-self-source:edit_file:directory:src/*')).toBe(false);
      console.log('verify-not-run: ' + JSON.stringify({ file: 'tests/contracts/composition/agent-call-decisions.test.ts', test: expect.getState().currentTestName, state: 'skipped', variant: 'normalized-descriptor-backed-session-grant', reason: 'WORKSPACE_PLATFORM_UNSUPPORTED: platform-unsupported planning refusal has no remembered grant; Linux positive remains required' }));
      return;
    }
    expect(await f.decisions.authorize(edit, raw)).toBe('require-approval');
    expect(await f.decisions.remember(edit, raw, { round: 1, index: 0 }, 'call', 'approval', liveRemember)).toBe(true);
    expect(memory.has(session, 'v1:session:edit-self-source:edit_file:directory:src/*')).toBe(true);
    expect(await f.decisions.authorize(edit, args)).toBe('allow');
  });

});

describe('SELF-SOURCE-FLOOR session effect integration', () => {
  it('requires POSIX private audit keyring — full-access ordinary and static-floor decisions and audit payloads are byte-identical with self-source on or off', async context => { privateAudit(context);
    for (const floored of [false, true]) {
      const baseline = await fixture([withAccess('allow', 'allow')], { fullAccess: true, selfSource: false, floored, clockMs: 1000 });
      const derived = await fixture([withAccess('allow', 'allow')], { fullAccess: true, selfSource: true, floored, clockMs: 1000 });
      expect(await derived.decisions.authorize(edit, args)).toBe(await baseline.decisions.authorize(edit, args));
      expect(derived.decisions.cell(edit, args)).toBe(floored ? 'edit-floor' : 'edit');
      expect(JSON.stringify(derived.decisions.prepare(edit, args))).toBe(JSON.stringify(baseline.decisions.prepare(edit, args)));
      expect(await derived.execute()).toEqual(await baseline.execute());
      expect(JSON.stringify(derived.auditRecords().map(record => record.event))).toBe(JSON.stringify(baseline.auditRecords().map(record => record.event)));
    }
  });

  it('requires POSIX private audit keyring — a full-auto shell write set refuses dist self-source and authority paths before application, while ordinary customer writes stay allowed', async context => { privateAudit(context);
    const base = snapshot('allow', 'full-auto') as { grants: unknown[] };
    const policy = resolvePolicyBindings({ schemaVersion: 2, revision: 'p', roles: [], separationOfDuties: [], restrictions: [], grants: [...base.grants,
      { id: 'shell', effect: 'require-approval', modeEligible: true, actions: ['invoke'], scopes: ['scope'], principals: [me], resource: { kind: 'agent-tool', ids: ['run_shell'] } },
      { id: 'run', effect: 'allow', actions: ['execute'], scopes: ['scope'], principals: [me], resource: { kind: 'operation', ids: ['host.shell.run'] } }] },
    { schemaVersion: 3, revision: 'b', bindings: [], modes: [{ id: 'mode', principal: me, scopes: ['scope'], mode: 'full-auto' }] });
    const f = await fixture([policy], { shell: true, selfSource: true });
    const tool = { name: 'run_shell', version: 1, toolClass: 'shell', description: 'shell', inputSchema: { type: 'object' } } as AgentToolSpec;
    const given = { command: 'touch dist/a.js' };
    expect(await f.decisions.authorize(tool, given)).toBe('allow');
    const result = await f.decisions.execute(tool, given, { round: 1, index: 0 }, 'shell-call', async (_gate, authority, writes) => {
      expect(authority).toBe('full-auto');
      expect(writes).toBeDefined();
      expect(await writes!.decide('dist/a.js', 'edit-self-source')).toEqual({ ok: false, reason: 'write-floor', evidenceMissing: true });
      expect(await writes!.decide('deckent.json', 'edit-authority')).toEqual({ ok: false, reason: 'configuration-file', evidenceMissing: true });
      expect(await writes!.decide('docs/a.md', 'edit')).toMatchObject({ ok: true });
      return { status: 'ok', text: 'checked' };
    });
    expect(result).toEqual({ status: 'ok', text: 'checked' });
    // Only the shell call and the ordinary-write relaxation were audited; neither refused write reached an effect.
    expect(f.events()).toBe(2);
    // S5 D1: each entry the decision still asks for (the self-source floor, the configuration file) is an effect-stage refusal of the turn's
    // `policy-turn` record; the allowed ordinary write is not (it has its own relaxation event).
    expect(await f.decisions.flush()).toBe(true);
    const turn = f.auditRecords().find(record => record.event.subject.kind === 'policy-turn')!.event.subject as unknown as { refused: { calls: { cell: string; decision: string; stage: string; call: unknown }[] } };
    expect(turn.refused.calls).toEqual([expect.objectContaining({ cell: 'edit-self-source', decision: 'require-approval', stage: 'effect', call: { round: 1, index: 0, callId: 'shell-call' } }),
      expect.objectContaining({ cell: 'edit-authority', decision: 'require-approval', stage: 'effect' })]);
    expect(await f.decisions.flushRefusals()).toBeNull();
    const refusals = f.auditRecords().map(row => row.event.subject).filter(subject => subject.kind === 'access-refusal-summary');
    expect(refusals).toEqual([expect.objectContaining({ decisionSource: 'deckent-decision', evidenceBasis: 'shell-write-set',
      reasonCode: 'AGENT_TOOL_APPROVAL_REQUIRED', operationClass: 'write', operation: { id: 'workspace.file.write', version: 1 },
      target: { role: 'workspace-file', identity: null }, count: 2 })]);
    expect(refusals[0]?.samples).toEqual(Array.from({ length: 2 }, () => ({ turnId: 'turn', callId: 'shell-call', round: 1, index: 0 })));
    expect(JSON.stringify(refusals)).not.toMatch(/dist\/a\.js|deckent\.json|docs\/a\.md/u);
  });

  it('requires POSIX private audit keyring — a session-lowered self-source shell write-set entry records its sealed use before its effect', async context => { privateAudit(context);
    const base = snapshot('allow', 'full-auto') as { grants: unknown[] };
    const policy = resolvePolicyBindings({ schemaVersion: 2, revision: 'p', roles: [], separationOfDuties: [], restrictions: [], grants: [...base.grants,
      { id: 'shell', effect: 'require-approval', modeEligible: true, actions: ['invoke'], scopes: ['scope'], principals: [me], resource: { kind: 'agent-tool', ids: ['run_shell'] } },
      { id: 'run', effect: 'allow', actions: ['execute'], scopes: ['scope'], principals: [me], resource: { kind: 'operation', ids: ['host.shell.run'] } }] },
    { schemaVersion: 3, revision: 'b', bindings: [], modes: [{ id: 'mode', principal: me, scopes: ['scope'], mode: 'full-auto' }] });
    const changed = resolvePolicyBindings({ schemaVersion: 2, revision: 'changed', roles: [], separationOfDuties: [], restrictions: [], grants: policy.grants },
    { schemaVersion: 3, revision: 'b', bindings: [], modes: [{ id: 'mode', principal: me, scopes: ['scope'], mode: 'full-auto' }] });
    for (const loss of ['memory', 'policy'] as const) {
      const memory = new SessionStanding(), session = 'shell-source-session';
      memory.remember(session, 'v1:session:edit-self-source:run_shell:directory:dist/*');
      const f = await fixture(loss === 'policy' ? [policy, policy, policy, policy, changed] : [policy], { shell: true, selfSource: true, standing: { memory, session } });
      const tool = { name: 'run_shell', version: 1, toolClass: 'shell', description: 'shell', inputSchema: { type: 'object' } } as AgentToolSpec;
      const given = { command: 'touch dist/a.js' };
      expect(await f.decisions.authorize(tool, given)).toBe('allow');
      const result = await f.decisions.execute(tool, given, { round: 1, index: 0 }, 'shell-call', async (_gate, _authority, writes) => {
        const decision = await writes!.decide('dist/a.js', 'edit-self-source');
        expect(decision.ok).toBe(true);
        expect(f.auditRecords().at(-1)!.event.subject).toMatchObject({ kind: 'standing-approval', phase: 'used', source: 'session', cell: 'edit-self-source',
          summary: { kind: 'edit', path: 'dist/a.js' } });
        const second = await writes!.decide('dist/b.js', 'edit-self-source');
        expect(second.ok).toBe(true);
        const used = f.auditRecords().filter(record => record.event.subject.kind === 'standing-approval');
        expect(used.map(record => record.event.subject['summary'])).toEqual([{ kind: 'edit', path: 'dist/a.js' }, { kind: 'edit', path: 'dist/b.js' }]);
        if (!decision.ok) return { status: 'error', text: 'refused' };
        if (loss === 'memory') memory.forget(session);
        await expect(decision.gate.admit({ approval: 'policy' } as never, 'require-approval', {} as never, principal as never, { record: null } as never))
          .rejects.toMatchObject({ code: 'EFFECT_APPROVAL_REQUIRED' });
        return { status: 'ok', text: 'checked' };
      });
      expect(result).toEqual({ status: 'ok', text: 'checked' });
    }
  });

  it('requires POSIX private audit keyring — unavailable audit never remembers a self-source session or runs its lowered effect', async context => { privateAudit(context);
    const memory = new SessionStanding(), session = 'failed-audit-session';
    const key = 'v1:session:edit-self-source:edit_file:directory:src/*';
    const f = await fixture([snapshot('require-approval', 'ask')], { selfSource: true, standing: { memory, session } });
    expect(await f.decisions.authorize(edit, args)).toBe('require-approval');
    f.failAudit();
    expect(await f.decisions.remember(edit, args, { round: 1, index: 0 }, 'call_1', 'approval', liveRemember)).toBe(false);
    expect(memory.has(session, key)).toBe(false);
    expect(f.events()).toBe(0);
    // Existing session memory cannot bypass a lost audit key: no effect callback is reached.
    memory.remember(session, key);
    expect(await f.decisions.authorize(edit, args)).toBe('allow');
    const result = await f.execute();
    expect(result.outcome).toMatchObject({ status: 'error' });
    expect(result.outcome.text).toContain('audit-unavailable');
    expect(result.eventsAtRun).toBe(-1);
    expect(result.admissions).toEqual([]);
    expect(f.events()).toBe(0);
  });

  it('requires POSIX private audit keyring — self-source session answers are sealed before memory and used before effects; persisted-only grants never replace the answer', async context => { privateAudit(context);
    const asks = snapshot('require-approval', 'ask');
    const memory = new SessionStanding(), session = 'self-source-conversation';
    const key = 'v1:session:edit-self-source:edit_file:directory:src/*';
    const f = await fixture([asks], { standing: { memory, session }, selfSource: true });
    expect(await f.decisions.authorize(edit, args)).toBe('require-approval');
    expect(await f.decisions.remember(edit, args, { round: 1, index: 0 }, 'call_1', 'approval-self-source', liveRemember)).toBe(true);
    expect(f.auditRecords()[0]!.event.subject).toMatchObject({ kind: 'standing-approval', phase: 'remembered', source: 'session', cell: 'edit-self-source', grantId: null });
    expect(memory.has(session, key)).toBe(true);
    expect(memory.has(session, 'v1:edit_file:directory:src/*')).toBe(false);
    expect(await f.decisions.authorize(edit, args)).toBe('allow');
    expect(await f.execute()).toMatchObject({ outcome: { status: 'ok' }, eventsAtRun: 2, admissions: ['admitted', 'admitted'] });
    expect(f.auditRecords()[1]!.event.subject).toMatchObject({ kind: 'standing-approval', phase: 'used', source: 'session', cell: 'edit-self-source' });
    const restarted = await fixture([asks], { standing: { memory: new SessionStanding(), session }, selfSource: true });
    expect(await restarted.decisions.authorize(edit, args)).toBe('require-approval');
    const base = snapshot('require-approval', 'ask') as { grants: unknown[] };
    const persisted = resolvePolicyBindings({ schemaVersion: 2, revision: 'p', roles: [], separationOfDuties: [], restrictions: [], grants: [...base.grants,
      { id: 'standing-self-source', effect: 'allow', actions: ['invoke'], scopes: ['scope'], principals: [me], resource: { kind: 'agent-tool-call', ids: [key] } }] },
    { schemaVersion: 2, revision: 'b', bindings: [], modes: [{ id: 'asks', principal: me, scopes: ['scope'], mode: 'ask' }] });
    const granted = await fixture([persisted], { selfSource: true });
    expect(await granted.decisions.authorize(edit, args)).toBe('require-approval');
    expect(granted.events()).toBe(0);
  });

});

describe('B7 service-owned resolved snapshot standing guard', () => {
  it('refuses URL passwords with valid userinfo sub-delimiters even for historical session approvals', async () => {
    for (const delimiter of [';', '$', '&', '(', ')']) {
      const memory = new SessionStanding(), session = 'b7-url-fixture';
      const command = `printf '%s' 'https://user:fictitious${delimiter}tail@example.invalid/p'`;
      const policy = resolvePolicyBindings({ schemaVersion: 2, revision: 'b7-url', roles: [], separationOfDuties: [], restrictions: [], grants: [
        { id: 'shell', effect: 'require-approval', modeEligible: true, actions: ['invoke'], scopes: ['scope'], principals: [me], resource: { kind: 'agent-tool', ids: ['run_shell'] } },
        { id: 'execute', effect: 'allow', actions: ['execute'], scopes: ['scope'], principals: [me], resource: { kind: 'operation', ids: ['host.shell.run'] } },
      ] }, { schemaVersion: 3, revision: 'b7-url-bindings', bindings: [], modes: [{ id: 'me-mode', scopes: ['scope'], principal: me, mode: 'standart' }] });
      const f = await fixture([policy], { shell: true, shellTier: 'read-low', standing: { memory, session } });
      const tool = { ...edit, name: 'run_shell', toolClass: 'shell' } as AgentToolSpec;
      memory.remember(session, `v1:run_shell:command:${command}`);
      expect(await f.decisions.authorize(tool, { command })).toBe('require-approval');
      expect(await f.decisions.remember(tool, { command }, { round: 1, index: 0 }, 'fixture-call', 'fixture-card', liveRemember)).toBe(false);
      expect(f.events()).toBe(0);
    }
  });
  it.each([
    { knownSecret: 'fictitious-opaque-value', secondaryKnownSecret: undefined, command: 'echo fictitious-opaque-value', expected: 'echo ‹secret:B7_TEST›', matches: 1 },
    { knownSecret: 'fictitious-SHARED', secondaryKnownSecret: 'SHARED-tail-0123456789', command: 'echo fictitious-SHARED-tail-0123456789', expected: 'echo ‹secret:B7_TEST›‹secret:B7_SECOND›', matches: 2 },
  ])('uses actual loadConfig provenance to refuse remembered and historical session keys for a known secret command: $matches occurrence(s)', async ({ knownSecret, secondaryKnownSecret, command, expected, matches }) => {
    const memory = new SessionStanding(), session = 'b7-fixture';
    const key = `v1:run_shell:command:${command}`;
    const policy = resolvePolicyBindings({ schemaVersion: 2, revision: 'b7', roles: [], separationOfDuties: [], restrictions: [], grants: [
      { id: 'shell', effect: 'require-approval', modeEligible: true, actions: ['invoke'], scopes: ['scope'], principals: [me], resource: { kind: 'agent-tool', ids: ['run_shell'] } },
      { id: 'execute', effect: 'allow', actions: ['execute'], scopes: ['scope'], principals: [me], resource: { kind: 'operation', ids: ['host.shell.run'] } },
    ] }, { schemaVersion: 3, revision: 'b7-bindings', bindings: [], modes: [{ id: 'me-mode', scopes: ['scope'], principal: me, mode: 'standart' }] });
    const f = await fixture([policy], { shell: true, shellTier: 'read-low', knownSecret, secondaryKnownSecret, standing: { memory, session } });
    expect(redactForDecision(command, f.knownSecrets)).toEqual({ text: expected, knownMatches: matches, patternMatches: [] });
    const tool = { ...edit, name: 'run_shell', toolClass: 'shell' } as AgentToolSpec;
    memory.remember(session, key); // Historical entry is never trusted for a command classified as secret-bearing now.
    expect(await f.decisions.authorize(tool, { command })).toBe('require-approval');
    expect(await f.decisions.remember(tool, { command }, { round: 1, index: 0 }, 'fixture-call', 'fixture-card', liveRemember)).toBe(false);
    expect(f.events()).toBe(0);
    expect(redactForDecision(command).text).toBe(command); // Opaque value has no pattern-only detection.
  });
});

describe('S02 fenced remembered audit and final producer validity', () => {
  const asks = snapshot('require-approval', 'ask');
  it.for(['clear', 'stop', 'cancel', 'wall-expiry', 'monotonic-expiry'] as const)('requires POSIX private audit keyring — %s during a remembered audit cannot resurrect self-source permission', async (reason, context) => { privateAudit(context);
    const memory = new SessionStanding(), session = 'remember-race';
    const waiting = Promise.withResolvers<void>(), entered = Promise.withResolvers<void>();
    const controller = new AbortController();
    let wall = 1000, monotonic = 100;
    const guard = { valid: () => !controller.signal.aborted && wall < 1100 && monotonic - 100 < 100 };
    const f = await fixture([asks], { standing: { memory, session }, selfSource: true, auditWait: waiting.promise, auditStarted: () => entered.resolve() });
    expect(await f.decisions.authorize(edit, args)).toBe('require-approval');
    let settled = false;
    const remembering = f.decisions.remember(edit, args, { round: 1, index: 0 }, 'call', 'card', guard).finally(() => { settled = true; });
    await entered.promise;
    expect(settled).toBe(false);
    expect(memory.has(session, 'v1:session:edit-self-source:edit_file:directory:src/*')).toBe(false);
    if (reason === 'clear') memory.forget(session);
    else if (reason === 'stop') memory.clear();
    else if (reason === 'cancel') controller.abort();
    else if (reason === 'wall-expiry') wall = 1100;
    else monotonic = 200;
    waiting.resolve();
    expect(await remembering).toBe(false);
    expect(f.auditRecords()[0]!.event.subject).toMatchObject({ phase: 'remembered', cell: 'edit-self-source' });
    expect(memory.has(session, 'v1:session:edit-self-source:edit_file:directory:src/*')).toBe(false);
    expect(await f.decisions.authorize(edit, args)).toBe('require-approval');
  });

  it.for(['clear', 'cancel', 'policy-deny', 'policy-revision', 'target-changed'] as const)('requires POSIX private audit keyring — %s in final asynchronous policy revalidation is checked after audit and before the map write', async (reason, context) => { privateAudit(context);
    const memory = new SessionStanding(), session = 'final-recheck';
    const loads = [asks, asks, reason === 'policy-deny' ? snapshot('deny', 'ask') : reason === 'policy-revision' ? snapshot('require-approval', 'ask', 'changed') : asks];
    const entered = Promise.withResolvers<void>(), waiting = Promise.withResolvers<void>(), controller = new AbortController();
    const given = { ...args };
    const f = await fixture(loads, { standing: { memory, session }, selfSource: true, onPolicy: async read => {
      if (read === 3) { entered.resolve(); await waiting.promise; }
    } });
    expect(await f.decisions.authorize(edit, given)).toBe('require-approval');
    const remembering = f.decisions.remember(edit, given, { round: 1, index: 0 }, 'call', 'card', { valid: () => !controller.signal.aborted });
    await entered.promise;
    expect(f.auditRecords()[0]!.event.subject).toMatchObject({ phase: 'remembered', cell: 'edit-self-source' });
    if (reason === 'clear') memory.forget(session);
    else if (reason === 'cancel') controller.abort();
    else if (reason === 'target-changed') given.path = 'docs/a.md';
    waiting.resolve();
    expect(await remembering).toBe(false);
    for (const dir of ['src', 'docs']) expect(memory.has(session, `v1:session:edit-self-source:edit_file:directory:${dir}/*`)).toBe(false);
  });

  it('requires POSIX private audit keyring — a denied policy or invalid producer refuses before audit; released bindings do not exhaust later valid answers', async context => { privateAudit(context);
    const memory = new SessionStanding(1, 1), session = 'early-refusal';
    const denied = await fixture([asks, snapshot('deny', 'ask')], { standing: { memory, session }, selfSource: true });
    expect(await denied.decisions.authorize(edit, args)).toBe('require-approval');
    expect(await denied.decisions.remember(edit, args, { round: 1, index: 0 }, 'call', 'card', liveRemember)).toBe(false);
    expect(denied.events()).toBe(0);
    const valid = await fixture([asks], { standing: { memory, session }, selfSource: true });
    expect(await valid.decisions.authorize(edit, args)).toBe('require-approval');
    expect(await valid.decisions.remember(edit, args, { round: 1, index: 0 }, 'call', 'card', { valid: () => false })).toBe(false);
    expect(valid.events()).toBe(0);
    expect(await valid.decisions.remember(edit, args, { round: 1, index: 0 }, 'call', 'card', liveRemember)).toBe(true);
  });

});

// S5 D1 (AUDITOR-MODEL, owner Q5 2026-10-17): every refused decision and every plain allow of one turn reach ONE sealed `policy-turn` record,
// written when the turn flushes; nothing per call, so the call paths above keep their own events unchanged.
describe('policy-turn record of refused and silently allowed calls (S5 D1)', () => {
  const read: AgentToolSpec = { name: 'read_file', version: 1, toolClass: 'read', description: 'read', inputSchema: { type: 'object' } } as AgentToolSpec;
  const policyTurns = (f: Awaited<ReturnType<typeof fixture>>) => f.auditRecords().filter(record => record.event.subject.kind === 'policy-turn').map(record => record.event.subject);

  it('requires POSIX private audit keyring — seals a policy-stage deny, a cell-stage approval request, an effect-stage deny and a plain allow, each with its position', async context => { privateAudit(context);
    const denied = await fixture([snapshot('deny', null)]);
    expect(await denied.decisions.authorize(edit, args, { round: 1, index: 0, callId: 'c0' })).toBe('deny');
    expect(denied.events()).toBe(0);
    expect(await denied.decisions.flush()).toBe(true);
    expect(policyTurns(denied)).toEqual([{ kind: 'policy-turn', turnId: 'turn', ceiling: false, allowed: { count: 0, calls: [] }, refused: { count: 1, calls: [
      { tool: { name: 'edit_file', version: 1 }, call: { round: 1, index: 0, callId: 'c0' }, cell: null, decision: 'deny', stage: 'policy', argsDigest: expect.stringMatching(/^[a-f0-9]{64}$/u), revision: 'p-deny-null+b' }] } }]);
    // A replayed flush of the same content appends nothing.
    expect(await denied.decisions.flush()).toBe(true); expect(denied.events()).toBe(1);

    const asked = await fixture([snapshot('require-approval', 'ask')]);
    expect(await asked.decisions.authorize(edit, args, { round: 2, index: 1, callId: 'c1' })).toBe('require-approval');
    await asked.decisions.flush();
    expect(policyTurns(asked)[0]).toMatchObject({ refused: { count: 1, calls: [{ cell: 'edit', decision: 'require-approval', stage: 'cell', call: { round: 2, index: 1, callId: 'c1' } }] } });

    // Allowed when planned, denied at the effect: the effect-stage refusal is recorded and nothing ran.
    const changed = await fixture([snapshot('allow', null), snapshot('deny', null)]);
    expect(await changed.decisions.authorize(edit, args, { round: 1, index: 0, callId: 'call_1' })).toBe('allow');
    expect((await changed.execute()).eventsAtRun).toBe(-1);
    await changed.decisions.flush();
    expect(policyTurns(changed)[0]).toMatchObject({ allowed: { count: 0 }, refused: { count: 1, calls: [{ cell: 'edit', decision: 'deny', stage: 'effect', call: { round: 1, index: 0, callId: 'call_1' } }] } });

    // A plain allow that ran (edit through execute, a read through the turn's own path) is in `allowed`; the silent counter stays.
    const base = snapshot('allow', null, 'p-read') as { grants: unknown[] } & Record<string, unknown>;
    const withRead = resolvePolicyBindings({ schemaVersion: 2, revision: 'p-read', roles: [], separationOfDuties: [], restrictions: [], grants: [...base.grants,
      { id: 'read-tool', effect: 'allow', actions: ['invoke'], scopes: ['scope'], principals: [me], resource: { kind: 'agent-tool', ids: ['read_file'] } }] }, { schemaVersion: 1, revision: 'b', bindings: [] });
    const allowed = await fixture([withRead]);
    expect(await allowed.decisions.authorize(edit, args)).toBe('allow');
    // The plain allow reaches its effect (the fixture's gate stands in for the effect application) and is noted before it runs.
    expect((await allowed.execute()).admissions).toHaveLength(1);
    // Only a call this turn authorized is noted: an unknown read adds nothing.
    allowed.decisions.ranAllowed(read, { path: 'docs/x.md' }, { round: 1, index: 2 }, 'call_3');
    expect(await allowed.decisions.authorize(read, { path: 'src/a.ts' })).toBe('allow');
    allowed.decisions.ranAllowed(read, { path: 'src/a.ts' }, { round: 1, index: 1 }, 'call_2');
    expect(allowed.events()).toBe(0);
    await allowed.decisions.flush();
    expect(policyTurns(allowed)[0]).toMatchObject({ refused: { count: 0, calls: [] }, allowed: { count: 2, calls: [
      { tool: { name: 'edit_file', version: 1 }, cell: 'edit', call: { round: 1, index: 0, callId: 'call_1' } },
      { tool: { name: 'read_file', version: 1 }, cell: 'read', call: { round: 1, index: 1, callId: 'call_2' }, revision: expect.stringContaining('p-read') }] } });
  });

  it('requires POSIX private audit keyring — a policy deny after the owner approved a card is an effect-stage refusal on the cell the call was planned as', async context => { privateAudit(context);
    const f = await fixture([snapshot('require-approval', 'ask')]);
    expect(await f.decisions.authorize(edit, args, { round: 1, index: 0, callId: 'c0' })).toBe('require-approval');
    f.decisions.refusedAfterApproval(edit, args, { round: 1, index: 0, callId: 'c0' }, 'p-after');
    await f.decisions.flush();
    expect(policyTurns(f)[0]).toMatchObject({ refused: { count: 2, calls: [{ stage: 'cell', decision: 'require-approval' },
      { cell: 'edit', decision: 'deny', stage: 'effect', revision: 'p-after', call: { round: 1, index: 0, callId: 'c0' } }] } });
  });

  it('requires POSIX private audit keyring — a turn that decided nothing writes nothing; an unavailable audit is reported, never thrown, and changes no decision', async context => { privateAudit(context);
    const idle = await fixture([snapshot('allow', null)]);
    expect(await idle.decisions.flush()).toBe(true); expect(idle.events()).toBe(0);
    const broken = await fixture([snapshot('deny', null)]);
    broken.failAudit();
    expect(await broken.decisions.authorize(edit, args, { round: 1, index: 0, callId: 'c0' })).toBe('deny');
    expect(await broken.decisions.flush()).toBe(false);
  });

  it('keeps bounded call samples for exact refusal counts and reports an unavailable key only for an owed refusal', async context => {
    privateAudit(context);
    const f = await fixture([snapshot('deny', null)]), broken = await fixture([snapshot('deny', null)]);
    broken.failAudit();
    for (const [i, fixture] of [f, broken].entries()) {
      const count = i === 0 ? 66 : 1;
      for (let index = 0; index < count; index++)
        expect(await fixture.decisions.authorize(edit, args, { round: 1, index, callId: `denied-${index}` })).toBe('deny');
      expect(await fixture.decisions.flushRefusals()).toBe(i === 0 ? null : 'refusal-audit-loss');
      expect(await fixture.decisions.flushRefusals()).toBe(i === 0 ? null : 'refusal-audit-loss');
    }
    const [group] = f.auditRecords(), subject = group?.event.subject;
    expect(subject).toMatchObject({ kind: 'access-refusal-summary', count: 66, countBasis: 'exact', overflow: true });
    expect(subject?.['samples']).toHaveLength(64);
    expect(f.events()).toBe(1);
    expect(broken.events()).toBe(0);
  });

  it('seals a coordinator refusal for an unoffered tool without disclosing its name or executing it', async context => {
    privateAudit(context);
    const f = await fixture([snapshot('allow', null)]);
    const result = await runAgentTurn({ messages: [{ role: 'user', content: 'try the tool' }], tools: [edit], signal: new AbortController().signal, emit() {} }, {
      async invokeRound({ round }) {
        return { status: 'responded', content: '', reasoning: '', usage: null, finish: round === 1 ? 'tool_calls' : 'stop',
          toolCalls: round === 1 ? [
            { id: 'offer-boundary', name: 'private_tool', argumentsJson: '{}' },
            { id: 'malformed', name: edit.name, argumentsJson: '[' },
            { id: 'quarantined', name: edit.name, argumentsJson: JSON.stringify({ path: `private-target${String.fromCodePoint(0xe0041)}` }) },
          ] : [] };
      },
      authorize: f.decisions.authorize,
      refusal: f.decisions.coordinatorRefusal,
      describe: () => null,
      async execute() { throw new Error('UNEXPECTED_TOOL_EXECUTION'); },
      now: Date.now,
    });
    expect(result.toolCalls).toBe(0);
    expect(await f.decisions.flushRefusals()).toBeNull();
    const rows = f.auditRecords();
    const [row] = rows;
    expect(row?.event.subject).toMatchObject({ evidenceBasis: 'tool-offer', reasonCode: 'AGENT_TOOL_NOT_OFFERED',
      call: { turnId: 'turn', callId: 'offer-boundary', round: 1, index: 0 }, target: { role: 'tool-surface', identity: null } });
    expect(JSON.stringify(row)).not.toContain('private_tool');
    expect(rows).toHaveLength(2);
    expect(rows[1]?.event.subject).toMatchObject({ decisionSource: 'deckent-decision', evidenceBasis: 'model-ingress-quarantine',
      reasonCode: 'AGENT_TOOL_ARGUMENT_QUARANTINED', operationClass: 'invoke', count: 1,
      call: { turnId: 'turn', callId: 'quarantined', round: 1, index: 2 }, target: { role: 'tool-input', identity: null } });
    expect(JSON.stringify(rows[1])).not.toContain('private-target');
  });
});

it('K15: subscription profiles refuse explicit and fallback host realms before planning effects; sandbox/API plans remain', async () => {
  const { scope } = await fixture([snapshot('allow', null)]);
  const make = (profile: Record<string, unknown>, realm: 'host' | 'prefer-sandbox', sandbox = false, language: 'en' | 'tr' = 'en') => createAgentShell({
    scope, peer: {} as never, context: {} as never, config: { realm } as never, scopeId: 'scope', turnId: 'k15', channel: {} as never,
    scratch: null, productState: [], profile: profile as never, language,
    sandboxes: sandbox ? [{ kind: 'bubblewrap', usable: () => ({ ok: true, realm: { kind: 'bubblewrap' } as never, marker: 'sandbox: test',
      notice: null, posture: () => '', containment: 'sandbox' }) }] : [] });
  const subscription = { schemaVersion: 2, billingAxis: 'subscription', adapter: { id: 'fixture-adapter' } };
  const native = { schemaVersion: 1, adapter: { id: NATIVE_CLI_HEADLESS_ADAPTER_ID } };
  for (const realm of ['host', 'prefer-sandbox'] as const) for (const profile of [subscription, native]) {
    const shell = make(profile, realm);
    for (const command of ['cat /etc/passwd', 'cd ~ && cat .deckent/config.json']) expect(await shell.plan('run_shell', { command })).toMatchObject({ ok: false, text: expect.stringContaining('SUBSCRIPTION_HOST_SHELL_REFUSED') });
    expect(await shell.posture()).toEqual({ kind: 'unavailable' });
    expect(shell.preview('run_shell', { command: 'cat /etc/passwd' })).toBeUndefined();
  }
  expect(await make(subscription, 'host', false, 'tr').plan('run_shell', { command: 'pwd' })).toMatchObject({ ok: false, text: expect.stringContaining('terminal.shell.realm') });
  expect(await make(subscription, 'prefer-sandbox', false, 'tr').plan('run_shell', { command: 'pwd' })).toMatchObject({ ok: false, text: expect.stringContaining('bubblewrap da Landlock da çalışmıyor') });
  expect(await make(subscription, 'prefer-sandbox', true).plan('run_shell', { command: 'pwd' })).toMatchObject({ ok: true });
  expect(await make({ schemaVersion: 2, billingAxis: 'metered', adapter: { id: 'fixture-api' } }, 'host').plan('run_shell', { command: 'pwd' })).toMatchObject({ ok: true });
});

it('K15C: host warning is localized and survives long previews; sandbox and absent global state do not gain a warning', async () => {
  const { scope } = await fixture([snapshot('allow', null)]);
  const make = (language: 'en' | 'tr', roots = [scope.root], sandbox = false) => createAgentShell({ scope, peer: {} as never, context: {} as never,
    config: { realm: sandbox ? 'require-sandbox' : 'host' } as never, scopeId: 'scope', turnId: 'k15c', channel: {} as never,
    scratch: null, productState: [], globalStateRoots: roots, language,
    sandboxes: sandbox ? [{ kind: 'bubblewrap', usable: () => ({ ok: true, realm: { kind: 'bubblewrap' } as never, marker: 'sandbox: test',
      notice: null, posture: () => '', containment: 'sandbox' }) }] : [] });
  for (const [language, warning] of [['en', 'The working directory could not be verified;'], ['tr', 'Çalışma yeri doğrulanamadı; deckent durum klasörüne ulaşabilir.']] as const) {
    const shell = make(language);
    // A separate state directory keeps the project itself outside the named-root hard floor.
    const global = join(scope.root, `k15c-global-${language}`); await mkdir(global);
    const previousHome = process.env['DECKENT_HOME'];
    try {
      process.env['DECKENT_HOME'] = global;
      const protectedShell = make(language, [global]);
      for (const command of ['cat "$DECKENT_HOME/new"', 'cat "${DECKENT_HOME}/new"', 'printf x > "$DECKENT_HOME/new"',
        'target=${DECKENT_HOME}/new printf x', 'cat $DECKENT_HOME/headless/*/auth.json']) {
        expect(await protectedShell.plan('run_shell', { command }), command).toMatchObject({ ok: false,
          text: expect.stringContaining(language === 'en' ? "PRODUCT_STATE_PROTECTED; deckent's own state cannot be opened by any approval."
            : 'PRODUCT_STATE_PROTECTED; Hiçbir onay deckent durumunu açamaz.') });
      }
      for (const command of ['cat "$DECKENT_HOME_SUFFIX/new"', 'printf DECKENT_HOME', 'DECKENT_HOME=ordinary printf ok']) {
        expect(await protectedShell.plan('run_shell', { command }), command).toMatchObject({ ok: true });
      }
    } finally {
      if (previousHome === undefined) delete process.env['DECKENT_HOME']; else process.env['DECKENT_HOME'] = previousHome;
    }
    const planned = make(language, [global]), args = { command: `printf '%s' '$UNRESOLVED${'x'.repeat(16_000)}'` };
    expect(await planned.plan('run_shell', args)).toMatchObject({ ok: true });
    expect(planned.tier('run_shell', args)).toBe('always-ask');
    expect(planned.preview('run_shell', args)).toContain(warning);
    expect(planned.cardCall('run_shell', args)).toMatchObject({ command: args.command, reason: expect.stringContaining(warning) });
    const destructive = { command: 'cd /tmp && rm -rf k15c-fixture' };
    expect(await planned.plan('run_shell', destructive)).toMatchObject({ ok: true });
    expect(planned.tier('run_shell', destructive)).toBe('destructive');
    // The named root check wins over the unresolved warning, even in a translated plan.
    expect(await shell.plan('run_shell', { command: `cd '${scope.root}'` })).toMatchObject({ ok: false, text: expect.stringContaining('PRODUCT_STATE_PROTECTED') });
  }
  for (const shell of [make('en', [join(scope.root, 'absent')]), make('en', [], true)]) {
    const args = { command: 'cd /tmp && pwd' };
    expect(await shell.plan('run_shell', args)).toMatchObject({ ok: true });
    expect(shell.preview('run_shell', args)).not.toContain('The working directory could not be verified');
  }
});

it('K15B: subscription MCP specs and prompt omit host/fallback tools with a typed notice; API tools stay intact', () => {
  const entries = ['host', 'fallback', 'sandbox'].map(server => {
    const name = `mcp__${server}__read`, entry = { server, spec: { name, version: 1, toolClass: 'mcp' },
      display: `mcp:${server}/read`, projectReadOnly: server === 'sandbox' } as McpOfferedTool;
    return [name, entry] as const;
  });
  const mcp = mcpTurnTools(new Map(entries));
  const subscription = agentMcpToolScope(mcp, true), api = agentMcpToolScope(mcp, false);
  expect(subscription.specs.map(spec => spec.name)).toEqual(['mcp__sandbox__read']);
  expect(subscription.prompt).toEqual([{ name: 'mcp__sandbox__read', display: 'mcp:sandbox/read' }]);
  expect(subscription.notices).toEqual(['host', 'fallback'].map(name => ({ kind: 'not-decided', name, code: 'SUBSCRIPTION_HOST_MCP_REFUSED' })));
  expect(api.specs).toEqual(mcp.specs); expect(api.prompt).toEqual(mcp.prompt); expect(api.notices).toEqual([]);
});
