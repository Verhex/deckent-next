import { FIRST_RUN_V16_RULE_IDS, FIRST_RUN_V18_RULE_IDS, FIRST_RUN_V19_RULE_IDS } from '../support/first-run-v16.js';
import { terminalApplication, terminalRequest } from '../support/approval-terminal.js';
import { personMarkersUnset, unsetRunnerMarkers } from '../support/person-env.js';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FilePolicySource, withMcpPrincipal } from '#adapters/index.js';
import { FIRST_RUN_CURRENT_UPGRADE_RULE_IDS, FIRST_RUN_PROPOSAL_UPGRADE_RULE_IDS, FIRST_RUN_POLICY_TEMPLATE_VERSION, POLICY_CHANGE_MAX, firstRunExecutionRules, firstRunPolicyTemplate, mcpPrincipalRef, getPolicyVocabulary, installationOwnerPermissions, INSTALLATION_OWNER_ROLE_ID, type AgentTurnStreamEvent } from '#domain/index.js';
import { FIRST_RUN_EDIT_SHELL_TOOL_NAMES, FIRST_RUN_MCP_CALL_OPERATION_ID, FIRST_RUN_POLICY_ADMINISTER_OPERATION_ID, FIRST_RUN_PROPOSE_MCP_TOOL_NAME, FIRST_RUN_READ_TOOL_NAMES, FIRST_RUN_SCRATCH_TOOL_NAMES,
  FIRST_RUN_SCRATCH_WRITE_OPERATION_ID, FIRST_RUN_SHELL_OPERATION_ID, FIRST_RUN_WRITE_OPERATION_ID, FIRST_RUN_EXECUTION_ENVIRONMENT_IDS, FIRST_RUN_TOOL_NAMES } from '#engine/index.js';
import { configuredPolicyTemplateUpgrade } from '#composition/core/approvals/index.js';
import { openPermissionModesInstallation, upgradePolicyTemplateInstallation as upgradeInstallation } from '#composition/core/installation/index.js';
import { closeModeRuntimes, me, modeRuntime } from '../support/agent-turn-modes.js';
import { clearConfigCache } from '#platform/index.js';
import { policyPanelPort, type PolicyTemplateUpgradePort } from '#surfaces/core/cli-terminal/index.js';
import { FIRST_RUN_V15_RULE_IDS } from '../support/first-run-v15.js';

/** SEC-1 (I-POL): `init policy --upgrade --apply` is an authority write and vitest has no terminal, so this file attests the witness; the refusal
 * without one is tests/contracts/composition/policy-upgrade-witness.test.ts. */
const upgradePolicyTemplateInstallation = (...args: Parameters<typeof upgradeInstallation>) =>
  upgradeInstallation(args[0], args[1], args[2], args[3], { ...args[4], env: args[4]?.env ?? { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, DECKENT_GLOBAL_HOME: process.env.DECKENT_GLOBAL_HOME } }, args[5], args[6], { attest: async () => true });

// Owner request 2026-10-07 (lead): the existing-installation migration as one governed product command, `deckent policy upgrade --template v5`
// (preview, then apply through `policy.administer@1`: I2, `expect` revision, `authority-change` audit, authority archive as backup, rollback by id;
// hand-added rules kept, a second run changes nothing). Two policy shapes: (a) a first-run v4 policy whose person also holds the installation-owner
// role (authority to run the chain and to delegate) — the whole path to a real model call; (b) a pure first-run v4 policy — the preview names what
// the person lacks and apply writes nothing (the K1 decision point of the integration review).
const FIXTURE = resolve('tests/fixtures/mcp-stdio-server.mjs');
const roots: string[] = [];
beforeEach(unsetRunnerMarkers); // M1: an in-process person journey: the runner's own markers are not this person's
afterEach(async () => { vi.unstubAllEnvs(); await closeModeRuntimes(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
/** The v13 delta (I-POL), the v14 delta (S4) and the v15 delta (S4B-1 + S7), which the plan adds last; rollback removes only the current (v20) delta
 * (earlier rules stay once added). A v4-era plan is longer than one policy change since v15: the same run again adds the rest. */
const DELTA: readonly string[] = FIRST_RUN_CURRENT_UPGRADE_RULE_IDS, MODIFIED = DELTA[0]!;
const V13: readonly string[] = ['first-run-execution-environment-install', 'first-run-installation-repair', 'first-run-model-deactivation', 'first-run-decision-inspect',
  'first-run-monitor-scope-diagnostics', 'first-run-standing-grants-all', 'first-run-mcp-observe-pool', 'first-run-memory-inspect', 'first-run-mcp-observe-memory', ...FIRST_RUN_V15_RULE_IDS, ...FIRST_RUN_V16_RULE_IDS, 'first-run-first-commit', ...FIRST_RUN_V18_RULE_IDS, ...FIRST_RUN_V19_RULE_IDS, ...FIRST_RUN_PROPOSAL_UPGRADE_RULE_IDS, ...DELTA];
/** Applies the add-only plan batch by batch (POLICY_CHANGE_MAX rules each) until it is current; returns how many batches it took. */
async function applyAll(upgrade: (mode: 'apply') => Promise<{ status: string }>) {
  for (let batch = 0; batch < 4; batch++) { const result = await upgrade('apply'); if (result.status === 'current') return batch; expect(result).toMatchObject({ status: 'upgraded' }); }
  throw new Error('plan-not-current');
}
/** The MCP actor's v19 rules and the person's other rules: a customized current-delta rule that carries the person's only policy.administer. */
const asPersonAdmin = (rule: { id: string }) => rule.id === MODIFIED ? { ...rule, effect: 'allow', principals: me, actions: ['execute'], resource: { kind: 'operation', ids: ['policy.administer'] } } : rule;
const echo = { name: 'echo', description: 'Echo the arguments', inputSchema: { type: 'object', properties: { text: { type: 'string' } } } };

/** The first-run v4 grants of this test's scope and person: the v5 template without its MCP rules and without the proposal tool. */
function v4Grants() {
  const v5 = firstRunPolicyTemplate({ scopeId: 'scope', principal: me[0]!, readToolNames: FIRST_RUN_READ_TOOL_NAMES, scratchToolNames: FIRST_RUN_SCRATCH_TOOL_NAMES,
    scratchWriteOperationId: FIRST_RUN_SCRATCH_WRITE_OPERATION_ID, editShellToolNames: FIRST_RUN_EDIT_SHELL_TOOL_NAMES, writeOperationId: FIRST_RUN_WRITE_OPERATION_ID,
    shellOperationId: FIRST_RUN_SHELL_OPERATION_ID, proposeMcpToolName: FIRST_RUN_PROPOSE_MCP_TOOL_NAME, mcpCallOperationId: FIRST_RUN_MCP_CALL_OPERATION_ID, policyAdministerOperationId: FIRST_RUN_POLICY_ADMINISTER_OPERATION_ID,
    firstCommitOperationId: 'coding.first-commit', uninstallOperationIds: ['installation.remove-cache', 'installation.remove-data', 'installation.remove-image', 'installation.remove-service'], executionEnvironmentIds: FIRST_RUN_EXECUTION_ENVIRONMENT_IDS }).policy as
    unknown as { grants: { id: string; resource: { kind: string; ids: unknown } }[] };
  return v5.grants.filter(grant => !grant.id.startsWith('first-run-mcp-observe-') && !['first-run-mcp-servers', 'first-run-mcp-call-operation', 'first-run-policy-administer', 'first-run-approvals', 'first-run-secret-switch', 'first-run-model-activation', 'first-run-model-invocation', 'first-run-backup', 'first-run-runs', 'first-run-pools', 'first-run-attempts', 'first-run-work-targets', 'first-run-quota-release', 'first-run-integration', 'first-run-work-target-adopt', ...V13].includes(grant.id))
    .map(grant => grant.id === 'first-run-read-tools' ? { ...grant, resource: { ...grant.resource, ids: FIRST_RUN_READ_TOOL_NAMES } } : grant);
}
const HAND_ADDED = { id: 'hand-added-fetch', effect: 'require-approval', actions: ['invoke'], scopes: ['scope'], principals: me, resource: { kind: 'agent-tool', ids: ['fetch_url'] } };

async function project(shape: 'owner-role' | 'pure') {
  const f = await modeRuntime({ grants: [], mode: 'full-auto' });
  const policy = JSON.parse(readFileSync(join(f.data, 'policy.json'), 'utf8')) as { grants: unknown[] };
  // (a) the harness's model/approval grants + v4 + one hand-added rule + the installation-owner role; (b) v4 alone.
  const kinds = getPolicyVocabulary().resources.map(resource => resource.kind);
  writeFileSync(join(f.data, 'policy.json'), JSON.stringify({ schemaVersion: 2, revision: 'first-run-template-v4', separationOfDuties: [], restrictions: [],
    roles: shape === 'owner-role' ? [{ id: INSTALLATION_OWNER_ROLE_ID, permissions: installationOwnerPermissions(kinds) }] : [],
    grants: shape === 'owner-role' ? [...policy.grants, ...v4Grants(), HAND_ADDED] : v4Grants() }), { mode: 0o600 });
  writeFileSync(join(f.data, 'bindings.json'), JSON.stringify({ schemaVersion: 2, revision: 'b-v4', modes: [{ id: 'me-mode', principal: me[0], scopes: ['scope'], mode: 'full-auto' }],
    bindings: shape === 'owner-role' ? [{ id: 'root', principals: me, roles: [INSTALLATION_OWNER_ROLE_ID], scopes: 'all' }] : [] }), { mode: 0o600 });
  // This positive control is a markerless person; the PTY helper otherwise inherits the test host's agent markers.
  const personTerminal = { ...f, env: { ...f.env, ...personMarkersUnset() } };
  const upgrade = (mode: 'preview' | 'apply' | 'rollback', expect?: string, only?: 'ai-proposals' | 'ai-execution') => terminalApplication<Awaited<ReturnType<typeof configuredPolicyTemplateUpgrade>>>(personTerminal, 'policy-upgrade', 'scope',
    { mode, reason: 'test upgrade', ...(expect ? { expect } : {}), ...(only ? { only } : {}) });
  const grants = () => (JSON.parse(readFileSync(join(f.data, 'policy.json'), 'utf8')) as { grants: { id: string; resource: { kind: string; ids: unknown } }[] }).grants;
  return { f, upgrade, grants, bytes: () => readFileSync(join(f.data, 'policy.json'), 'utf8') };
}
async function turnOf(f: Awaited<ReturnType<typeof modeRuntime>>, name: string, args: Record<string, unknown>, decision: 'allow' | 'deny', turnId: string) {
  f.script(name, args);
  const answer = await terminalRequest(f, 'chatTurn', { schemaVersion: 1, scopeId: 'scope', turnId, messages: [{ role: 'user', content: 'go' }] }, decision);
  const events = answer.events as AgentTurnStreamEvent[];

  const finished = events.find(event => event.kind === 'tool.finished');
  return { cards: events.filter(event => event.kind === 'approval.requested').length, status: finished?.kind === 'tool.finished' ? finished.status : null };
}

describe.skipIf(process.platform !== 'linux')('deckent policy upgrade --template v5 (governed migration, owner request 2026-10-07)', () => {
  it('refuses the subordinate human decision in a noninteractive policy upgrade without changing policy authority', async () => {
    const { f, bytes } = await project('owner-role');
    const before = bytes();
    await expect(configuredPolicyTemplateUpgrade(f.project, 'scope', { env: f.env }, { mode: 'apply', reason: 'headless' }))
      .rejects.toMatchObject({ code: 'AUTHORITY_WITNESS_REQUIRED' });
    // The v20-only entry still reaches the subordinate human decision and retains its own noninteractive refusal (an unmarked headless process).
    unsetRunnerMarkers();
    // Q1: the terminal check runs before any write context: no audit row, approval card, scope pin or policy revision appears.
    const ledger = () => ['audit_events', 'approvals', 'scope_registry'].map(table => f.rows(`SELECT * FROM ${table}`)), ledgerBefore = ledger();
    await expect(configuredPolicyTemplateUpgrade(f.project, 'scope', { env: f.env }, { mode: 'apply', only: 'ai-proposals', reason: 'headless subordinate decision' }))
      .rejects.toMatchObject({ code: 'APPROVAL_INTERACTIVE_REQUIRED' });
    expect(ledger()).toEqual(ledgerBefore);
    expect(bytes()).toBe(before);
    expect(f.audit().filter(entry => entry.event.subject['kind'] === 'authority-change')).toHaveLength(0);
  });

  it('(a) preview → apply on the previewed revision → a second run changes nothing; hand-added rules stay; audited and archived; trust then writes the grant and the model calls the tool without a card in full-auto; a deny keeps the v20 rollback inside I2', async () => {
    const { f, upgrade, grants } = await project('owner-role');
    const before = grants().map(grant => grant.id);
    const preview = await upgrade('preview');
    expect(preview).toMatchObject({ status: 'preview', missing: [] });
    // The harness's own approval grant already covers approval inspect/decide, so that rule is not added again.
    expect(preview.rules.map(rule => rule.id)).toEqual(['first-run-mcp-servers', 'first-run-mcp-call-operation', 'first-run-mcp-propose-tool', 'first-run-policy-administer', 'first-run-secret-switch', 'first-run-model-activation', 'first-run-model-invocation', 'first-run-backup', 'first-run-mcp-observe-run', 'first-run-mcp-observe-scope', 'first-run-mcp-observe-approval', 'first-run-mcp-observe-model-activation', 'first-run-mcp-observe-model-invocation', 'first-run-mcp-observe-provider-spend-account', 'first-run-runs', 'first-run-pools', 'first-run-attempts', 'first-run-work-targets', 'first-run-quota-release', 'first-run-integration', 'first-run-work-target-adopt', ...V13].slice(0, POLICY_CHANGE_MAX));
    expect(preview.summary).toContain('+ grant first-run-mcp-servers');
    // Security: besides this person, a rule names only their MCP actor (observation) or their memory distiller workload (S4B-1 D1–D4, its own floor).
    for (const rule of preview.rules) expect(rule.principals).toEqual(rule.id.startsWith('first-run-mcp-observe-') ? [{ ...me[0]!, issuer: `${me[0]!.issuer}/mcp` }]
      : rule.id.startsWith('first-run-memory-distiller') ? [{ ...me[0]!, issuer: `${me[0]!.issuer}/memory-distiller` }] : me);
    expect(grants().map(grant => grant.id)).toEqual(before); // preview writes nothing
    expect(await upgrade('apply', 'stale-revision')).toMatchObject({ status: 'conflict' });
    expect(await upgrade('apply', preview.revision)).toMatchObject({ status: 'upgraded' });
    expect(grants().map(grant => grant.id)).toEqual([...before, ...['first-run-mcp-servers', 'first-run-mcp-call-operation', 'first-run-mcp-propose-tool', 'first-run-policy-administer', 'first-run-secret-switch', 'first-run-model-activation', 'first-run-model-invocation', 'first-run-backup', 'first-run-mcp-observe-run', 'first-run-mcp-observe-scope', 'first-run-mcp-observe-approval', 'first-run-mcp-observe-model-activation', 'first-run-mcp-observe-model-invocation', 'first-run-mcp-observe-provider-spend-account', 'first-run-runs', 'first-run-pools', 'first-run-attempts', 'first-run-work-targets', 'first-run-quota-release', 'first-run-integration', 'first-run-work-target-adopt', ...V13].slice(0, POLICY_CHANGE_MAX)]);
    expect(grants().find(grant => grant.id === HAND_ADDED.id)).toEqual(HAND_ADDED);
    // The rest of the plan (POLICY_CHANGE_MAX per change): since v19 two more batches, then current.
    expect(await applyAll(upgrade)).toBe(2);
    expect(f.audit().filter(entry => entry.event.subject['kind'] === 'authority-change')).toHaveLength(3);
    expect(existsSync(join(f.data, 'audit', 'authority-revisions'))).toBe(true);
    // The upgraded installation: the first-use trust windows (yes) write this person's mcp-server grant; full-auto then runs the call without a card.
    const root = mkdtempSync(join(tmpdir(), 'deckent-upgrade-mcp-')); roots.push(root);
    const tools = join(root, 'tools.json'), log = join(root, 'log.jsonl'); writeFileSync(tools, JSON.stringify([echo])); appendFileSync(log, '');
    mkdirSync(join(f.project, '.deckent'), { recursive: true });
    writeFileSync(join(f.project, '.deckent', 'mcp.json'), JSON.stringify({ mcpServers: { files: { command: process.execPath, args: [FIXTURE, '--mode', 'dual', '--tools', tools, '--log', log], realm: 'host' } } }));
    expect((await turnOf(f, 'mcp__files__echo', { text: 'trust' }, 'allow', 't1')).status).toBe('ok');
    expect(grants().filter(grant => grant.id.startsWith('mcp-')).map(grant => [grant.resource.kind, grant.resource.ids])).toEqual([['mcp-server', ['files']]]);
    expect(await turnOf(f, 'mcp__files__echo', { text: 'auto' }, 'deny', 't2')).toEqual({ cards: 0, status: 'ok' });
    const calls = readFileSync(log, 'utf8').split('\n').filter(line => line.includes('"call"'));
    expect(calls).toHaveLength(2);
    // I2 also bounds removal: a deny on a current (v20) delta cell binds the person, so removing the MCP actor's rule is refused.
    // MCP trust is preserved by the current-version rollback boundary.
    const current = JSON.parse(readFileSync(join(f.data, 'policy.json'), 'utf8')) as { grants: unknown[] };
    writeFileSync(join(f.data, 'policy.json'), JSON.stringify({ ...current, grants: [...current.grants,
      { id: 'run-card', effect: 'deny', actions: ['create'], scopes: ['scope'], principals: me, resource: { kind: 'run', ids: 'all' } }] }));
    const guarded = readFileSync(join(f.data, 'policy.json'), 'utf8');
    expect(await upgrade('rollback', undefined, 'ai-proposals')).toMatchObject({ status: 'refused', missing: ['delegation'] });
    expect(readFileSync(join(f.data, 'policy.json'), 'utf8')).toBe(guarded);
    expect(grants().map(grant => grant.id).filter(id => id.startsWith('first-run-mcp') && !id.startsWith('first-run-mcp-observe-') && !DELTA.includes(id))).toHaveLength(12); // v5's three, v19's five and v20's four stay
    expect(grants().map(grant => grant.id).filter(id => DELTA.includes(id))).toEqual(DELTA);
  }, 180_000);

  it('(c) rollback removes only the current (v20) delta rules, keeps older authority (the v11 rules too) and hand-added rules, and is idempotent', async () => {
    const { upgrade, grants } = await project('owner-role');
    expect(await applyAll(upgrade)).toBe(3);
    const upgraded = grants();
    expect(await upgrade('rollback')).toMatchObject({ status: 'rolled-back', reason: DELTA.join(',') });
    expect(grants()).toEqual(upgraded.filter(grant => !DELTA.includes(grant.id)));
    expect(grants().some(grant => grant.id === 'first-run-integration')).toBe(true);
    expect(grants().some(grant => grant.id === 'first-run-policy-administer')).toBe(true);
    expect(grants().some(grant => grant.id === HAND_ADDED.id)).toBe(true);
    const before = grants();
    expect(await upgrade('rollback')).toMatchObject({ status: 'nothing-to-roll-back' });
    expect(grants()).toEqual(before);
    expect(await upgrade('preview')).toMatchObject({ status: 'preview' });
  }, 120_000);

  it('(d) deckent init policy --upgrade (owner step): a first-run v4 policy with a hand-added MCP wire rule previews, applies on the previewed revision, stays current on a second run; then trust writes the grant and the model calls the tool (full-auto, no card); another person\'s first-run policy is not changed', async () => {
    const { f, grants, bytes } = await project('pure');
    const wire = { id: 'hand-mcp-files', effect: 'allow', actions: ['invoke'], scopes: ['scope'], principals: me, resource: { kind: 'agent-tool', ids: ['mcp__files__echo'] } };
    // The harness's model and scope grants (the first-run template does not carry them) plus the hand-added rule, on the v4 revision.
    const harness = { id: 'invoke', effect: 'allow', actions: ['invoke', 'inspect', 'inspect-content', 'cancel-invocation'], scopes: ['scope'], principals: me,
      resource: { kind: 'model-invocation', ids: 'all' } }, scope = { id: 'scope', effect: 'allow', actions: ['inspect'], scopes: ['scope'], principals: me, resource: { kind: 'scope', ids: ['scope'] } };
    const v4 = JSON.parse(bytes()) as { grants: unknown[] };
    writeFileSync(join(f.data, 'policy.json'), JSON.stringify({ ...v4, grants: [...v4.grants, harness, scope, wire] }), { mode: 0o600 });
    const before = grants().map(grant => grant.id);
    const preview = await upgradePolicyTemplateInstallation(f.project, 'scope', false, undefined, { env: f.env });
    expect(preview).toMatchObject({ status: 'preview', revision: 'first-run-template-v4', wireRules: ['hand-mcp-files'], conflicts: [] });
    // v7: the harness's own model-invocation rule (ids all, this scope) covers the invocation rule; only activation is added.
    expect(preview.rules.map(rule => (rule as { id: string }).id)).toEqual(['first-run-mcp-servers', 'first-run-mcp-call-operation', 'first-run-mcp-propose-tool', 'first-run-policy-administer', 'first-run-approvals', 'first-run-secret-switch', 'first-run-model-activation', 'first-run-backup', 'first-run-mcp-observe-run', 'first-run-mcp-observe-scope', 'first-run-mcp-observe-approval', 'first-run-mcp-observe-model-activation', 'first-run-mcp-observe-model-invocation', 'first-run-mcp-observe-provider-spend-account', 'first-run-runs', 'first-run-pools', 'first-run-attempts', 'first-run-work-targets', 'first-run-quota-release', 'first-run-integration', 'first-run-work-target-adopt', ...V13].filter(id => !FIRST_RUN_CURRENT_UPGRADE_RULE_IDS.includes(id)).slice(0, POLICY_CHANGE_MAX).concat(FIRST_RUN_CURRENT_UPGRADE_RULE_IDS));
    expect(grants().map(grant => grant.id)).toEqual(before);
    expect(await upgradePolicyTemplateInstallation(f.project, 'scope', true, preview.expect!, { env: f.env })).toMatchObject({ status: 'upgraded' });
    const firstBatch = grants().map(grant => grant.id);
    expect(grants().map(grant => grant.id)).toEqual([...before, ...['first-run-mcp-servers', 'first-run-mcp-call-operation', 'first-run-mcp-propose-tool', 'first-run-policy-administer', 'first-run-approvals', 'first-run-secret-switch', 'first-run-model-activation', 'first-run-backup', 'first-run-mcp-observe-run', 'first-run-mcp-observe-scope', 'first-run-mcp-observe-approval', 'first-run-mcp-observe-model-activation', 'first-run-mcp-observe-model-invocation', 'first-run-mcp-observe-provider-spend-account', 'first-run-runs', 'first-run-pools', 'first-run-attempts', 'first-run-work-targets', 'first-run-quota-release', 'first-run-integration', 'first-run-work-target-adopt', ...V13].filter(id => !FIRST_RUN_CURRENT_UPGRADE_RULE_IDS.includes(id)).slice(0, POLICY_CHANGE_MAX).concat(FIRST_RUN_CURRENT_UPGRADE_RULE_IDS)]);
    // The rest (POLICY_CHANGE_MAX per change; since v19 two more batches), then current.
    expect(await applyAll(() => upgradePolicyTemplateInstallation(f.project, 'scope', true, undefined, { env: f.env }))).toBe(2);
    expect(grants().map(grant => grant.id).slice(0, firstBatch.length)).toEqual(firstBatch);
    const upgraded = bytes();
    expect(await upgradePolicyTemplateInstallation(f.project, 'scope', true, undefined, { env: f.env })).toMatchObject({ status: 'current' });
    expect(bytes()).toBe(upgraded);
    const root = mkdtempSync(join(tmpdir(), 'deckent-upgrade-init-')); roots.push(root);
    const tools = join(root, 'tools.json'), log = join(root, 'log.jsonl'); writeFileSync(tools, JSON.stringify([echo])); appendFileSync(log, '');
    mkdirSync(join(f.project, '.deckent'), { recursive: true });
    writeFileSync(join(f.project, '.deckent', 'mcp.json'), JSON.stringify({ mcpServers: { files: { command: process.execPath, args: [FIXTURE, '--mode', 'dual', '--tools', tools, '--log', log], realm: 'host' } } }));
    expect((await turnOf(f, 'mcp__files__echo', { text: 'trust' }, 'allow', 't1')).status).toBe('ok');
    expect(grants().filter(grant => grant.id.startsWith('mcp-')).map(grant => [grant.resource.kind, grant.resource.ids])).toEqual([['mcp-server', ['files']]]);
    // PRE-9 (b): the stored full-auto counts only with its grant: the owner opens it with the product command (`init policy --modes full-auto`).
    expect(await openPermissionModesInstallation(f.project, 'scope', { modes: ['full-auto'], apply: true }, { env: f.env }, process.getuid?.(), { attest: async () => true }))
      .toMatchObject({ status: 'applied' });
    expect(await turnOf(f, 'mcp__files__echo', { text: 'auto' }, 'deny', 't2')).toEqual({ cards: 0, status: 'ok' });
    // Another person's first-run policy (the read rule names someone else): not this person's to upgrade; nothing is written.
    const other = { ...JSON.parse(upgraded) as { grants: { id: string; principals: unknown }[] } };
    const theirs = { ...other, revision: 'a-other', grants: other.grants.map(grant => grant.id === 'first-run-read-tools' ? { ...grant, principals: [{ issuer: 'os', subject: 'someone-else' }] } : grant) };
    writeFileSync(join(f.data, 'policy.json'), JSON.stringify(theirs), { mode: 0o600 });
    const kept = bytes();
    expect(await upgradePolicyTemplateInstallation(f.project, 'scope', true, undefined, { env: f.env })).toMatchObject({ status: 'unavailable', reason: 'not-this-person' });
    expect(bytes()).toBe(kept);
  }, 180_000);

  it('(e) rollback without archived provenance keeps a custom current-delta id holding the only policy.administer grant', async () => {
    const { f, upgrade, bytes } = await project('pure');
    const v5 = firstRunPolicyTemplate({ scopeId: 'scope', principal: me[0]!, readToolNames: FIRST_RUN_READ_TOOL_NAMES, scratchToolNames: FIRST_RUN_SCRATCH_TOOL_NAMES,
      scratchWriteOperationId: FIRST_RUN_SCRATCH_WRITE_OPERATION_ID, editShellToolNames: FIRST_RUN_EDIT_SHELL_TOOL_NAMES, writeOperationId: FIRST_RUN_WRITE_OPERATION_ID,
      shellOperationId: FIRST_RUN_SHELL_OPERATION_ID, proposeMcpToolName: FIRST_RUN_PROPOSE_MCP_TOOL_NAME, mcpCallOperationId: FIRST_RUN_MCP_CALL_OPERATION_ID,
      policyAdministerOperationId: FIRST_RUN_POLICY_ADMINISTER_OPERATION_ID, firstCommitOperationId: 'coding.first-commit', uninstallOperationIds: ['installation.remove-cache', 'installation.remove-data', 'installation.remove-image', 'installation.remove-service'], executionEnvironmentIds: FIRST_RUN_EXECUTION_ENVIRONMENT_IDS }).policy;
    writeFileSync(join(f.data, 'policy.json'), JSON.stringify({ ...v5, grants: [...v5.grants, ...firstRunExecutionRules([], me[0]!, ['scope']).wanted].filter(rule => rule.id !== 'first-run-policy-administer')
      .map(asPersonAdmin) }), { mode: 0o600 });
    const before = bytes();
    expect(await upgrade('rollback')).toMatchObject({ status: 'unavailable', reason: 'history-unavailable', conflicts: [MODIFIED] });
    expect(bytes()).toBe(before);
    expect(f.audit().filter(entry => entry.event.subject['kind'] === 'authority-change')).toHaveLength(0);
  }, 120_000);

  it('(e, archived) preserves the customized sole v19 delta and only admin grant without writing; the writer refuses losing approval authority and a hand-staged headless state cannot roll back', async () => {
    const { f, upgrade, grants, bytes } = await project('pure');
    // Installer upgrade supplies real provenance; a later archived customization is not an upgrade-owned rule.
    expect(await applyAll(() => upgradePolicyTemplateInstallation(f.project, 'scope', true, undefined, { env: f.env }))).toBe(3);
    const source = new FilePolicySource({ path: join(f.data, 'policy.json'), bindingsPath: join(f.data, 'bindings.json'),
      archivePath: join(f.data, 'audit', 'authority-revisions'), ownerUid: process.getuid!(), maxBytes: 65_536 });
    await source.updateAuthority(state => ({ write: { policy: { ...state.policy, revision: 'a-custom-admin',
      grants: (state.policy as { grants: { id: string }[] }).grants.filter(rule => rule.id !== 'first-run-policy-administer').map(asPersonAdmin) }, bindings: null, order: 'policy-first' }, result: null }), 'fixture-custom-admin');
    const before = grants(), auditCount = f.audit().filter(entry => entry.event.subject['kind'] === 'authority-change').length;
    const customAdmin = before.find(rule => rule.id === MODIFIED);
    expect(DELTA).toEqual(['first-run-mcp-progress-run-reserve', 'first-run-mcp-progress-run-cancel', 'first-run-mcp-progress-attempts']);
    expect(await upgrade('rollback')).toMatchObject({ status: 'rolled-back', conflicts: [MODIFIED], reason: DELTA.slice(1).join(',') });
    expect(grants()).toEqual(before.filter(rule => !DELTA.slice(1).includes(rule.id)));
    expect(grants().find(rule => rule.id === MODIFIED)).toEqual(customAdmin);
    expect(f.audit().filter(entry => entry.event.subject['kind'] === 'authority-change')).toHaveLength(auditCount + 1);
    const kept = bytes();
    expect(await upgrade('rollback')).toMatchObject({ status: 'nothing-to-roll-back', conflicts: [MODIFIED] });
    expect(bytes()).toBe(kept);

    const guarded = await project('pure');
    expect(await applyAll(() => upgradePolicyTemplateInstallation(guarded.f.project, 'scope', true, undefined, { env: guarded.f.env }))).toBe(3);
    const guardedSource = new FilePolicySource({ path: join(guarded.f.data, 'policy.json'), bindingsPath: join(guarded.f.data, 'bindings.json'),
      archivePath: join(guarded.f.data, 'audit', 'authority-revisions'), ownerUid: process.getuid!(), maxBytes: 65_536 });
    // The governed writer itself refuses to remove the last approval authority (P0); assert that, then stage the headless state on disk.
    const upgradedBytes = guarded.bytes();
    await expect(guardedSource.updateAuthority(state => ({ write: { policy: { ...state.policy, revision: 'a-no-approval',
      grants: state.policy.grants.filter(rule => rule.id !== 'first-run-approvals') }, bindings: null, order: 'policy-first' }, result: null }), 'fixture-no-approval'))
      .rejects.toMatchObject({ code: 'POLICY_LAST_ADMIN' });
    expect(guarded.bytes()).toBe(upgradedBytes);
    const headless = JSON.parse(upgradedBytes) as { grants: { id: string }[] };
    writeFileSync(join(guarded.f.data, 'policy.json'), JSON.stringify({ ...headless, revision: 'a-no-approval',
      grants: headless.grants.filter(rule => rule.id !== 'first-run-approvals') }), { mode: 0o600 });
    const guardedBytes = guarded.bytes(), guardedAudit = guarded.f.audit().filter(entry => entry.event.subject['kind'] === 'authority-change');
    // A hand-staged headless state has no archived provenance for its revision: rollback refuses before any write or audit.
    expect(await guarded.upgrade('rollback')).toMatchObject({ status: 'unavailable', reason: 'history-unavailable', missing: [] });
    expect(guarded.bytes()).toBe(guardedBytes);
    expect(guarded.f.audit().filter(entry => entry.event.subject['kind'] === 'authority-change')).toEqual(guardedAudit);
  }, 120_000);

  it('(b) a pure first-run v4 policy: the preview names what the person lacks (policy.administer, deciding the card, the authority itself); apply writes nothing', async () => {
    const { f, upgrade, bytes } = await project('pure');
    const before = bytes();
    expect(await upgrade('preview')).toMatchObject({ status: 'preview', missing: ['policy-administer', 'approval-decide', 'delegation'] });
    expect(await upgrade('apply')).toMatchObject({ status: 'refused', missing: ['policy-administer', 'approval-decide', 'delegation'] });
    expect(bytes()).toBe(before);
    // Security: the governed path writes nothing and records no authority change for a person without policy.administer.
    expect(f.audit().filter(entry => entry.event.subject['kind'] === 'authority-change')).toEqual([]);
  }, 120_000);
});

describe.skipIf(process.platform !== 'linux')('R4a fresh-install withdraw (owner 2026-11-05)', () => {
  it('R4a (owner 2026-11-05): a fresh v19 install withdraws exactly its MCP-actor rules on the person\'s card; a non-terminal or MCP rollback is refused; --apply re-adds them', async () => {
    const { f, upgrade: all, grants, bytes } = await project('pure');
    const DELTA = FIRST_RUN_PROPOSAL_UPGRADE_RULE_IDS, upgrade = (mode: 'preview' | 'apply' | 'rollback', expect?: string, only: 'ai-proposals' | 'ai-execution' = 'ai-proposals') => all(mode, expect, only);
    const fresh = firstRunPolicyTemplate({ scopeId: 'scope', principal: me[0]!, ...FIRST_RUN_TOOL_NAMES });
    writeFileSync(join(f.data, 'policy.json'), JSON.stringify(fresh.policy), { mode: 0o600 }); writeFileSync(join(f.data, 'bindings.json'), JSON.stringify(fresh.bindings), { mode: 0o600 }); clearConfigCache();
    const before = bytes(), changes = () => f.audit().filter(entry => entry.event.subject['kind'] === 'authority-change').length;
    unsetRunnerMarkers(); // Q1: an unmarked headless process keeps the card's own terminal refusal
    await expect(configuredPolicyTemplateUpgrade(f.project, 'scope', { env: f.env }, { mode: 'rollback', reason: 'headless', only: 'ai-proposals' })).rejects.toMatchObject({ code: 'APPROVAL_INTERACTIVE_REQUIRED' });
    // The MCP actor owns no template delta and cannot administer policy: its rollback finds nothing it may remove and writes nothing.
    expect(await withMcpPrincipal(() => configuredPolicyTemplateUpgrade(f.project, 'scope', { env: f.env }, { mode: 'rollback', reason: 'mcp', only: 'ai-proposals' })))
      .toMatchObject({ status: 'refused', missing: ['policy-administer'] });
    expect(bytes()).toBe(before); expect(changes()).toBe(0);
    expect(await upgrade('rollback')).toMatchObject({ status: 'rolled-back', reason: DELTA.join(','), conflicts: [] });
    expect(grants()).toEqual(fresh.policy.grants.filter(rule => !DELTA.includes(rule.id)));
    expect(changes()).toBe(1);
    // alpha.64 (/policy re-enable): `only: 'ai-proposals'` restores exactly the v20 rules; an older rule the person removed by hand stays removed.
    const handEdited = { ...JSON.parse(bytes()), revision: `first-run-template-v${FIRST_RUN_POLICY_TEMPLATE_VERSION}`, grants: grants().filter(rule => rule.id !== 'first-run-backup') };
    writeFileSync(join(f.data, 'policy.json'), JSON.stringify(handEdited), { mode: 0o600 }); clearConfigCache();
    expect(await upgrade('preview', undefined, 'ai-proposals')).toMatchObject({ status: 'preview', rules: DELTA.map(id => ({ id })), held: [] });
    expect(await upgrade('apply', undefined, 'ai-proposals')).toMatchObject({ status: 'upgraded' });
    expect(grants().filter(rule => DELTA.includes(rule.id))).toEqual(fresh.policy.grants.filter(rule => DELTA.includes(rule.id)));
    expect(grants().some(rule => rule.id === 'first-run-backup')).toBe(false);
    expect(await upgrade('preview', undefined, 'ai-proposals')).toMatchObject({ status: 'current', held: DELTA });
    // The scoped re-enable is the person's governed change, so the row's revoke removes it again.
    expect(await upgrade('rollback')).toMatchObject({ status: 'rolled-back', reason: DELTA.join(',') });
    // Lead 2026-11-09 (side effects B, C): a role binding of the AI actor that allows every v20 cell covers the delta (its effective grants), so the
    // re-enable adds nothing, and /policy's row names the covering grants instead of saying "not on this policy" (en and tr).
    const ai = mcpPrincipalRef(me[0]!), cells = [['run', 'create'], ['config', 'write'], ['pool', 'use'], ['work-target', 'use']] as const;
    writeFileSync(join(f.data, 'policy.json'), JSON.stringify({ ...JSON.parse(bytes()), revision: 'a-role', roles: [{ id: 'ai-all', permissions: cells.map(([kind, action]) => ({ id: kind, effect: 'allow', actions: [action], resource: { kind, ids: 'all' } })) }] }), { mode: 0o600 });
    const bindings = JSON.parse(readFileSync(join(f.data, 'bindings.json'), 'utf8')) as { bindings: unknown[] };
    writeFileSync(join(f.data, 'bindings.json'), JSON.stringify({ ...bindings, revision: 'b-role', bindings: [...bindings.bindings, { id: 'ai-bound', principals: [ai], roles: ['ai-all'], scopes: 'all' }] }), { mode: 0o600 }); clearConfigCache();
    const covered = cells.map(([kind]) => `ai-bound/ai-all/${kind}`);
    expect(await upgrade('preview', undefined, 'ai-proposals')).toMatchObject({ status: 'current', held: [], covered: DELTA.map((ruleId, index) => ({ ruleId, heldBy: covered[index] })) });
    const port: PolicyTemplateUpgradePort = (_root, _scope, input) => upgrade(input.mode, input.expect, input.only);
    for (const [locale, words] of [['en', 'covered by an existing grant: '], ['tr', 'mevcut bir izinle karşılanıyor: ']] as const) {
      const panel = policyPanelPort(f.project, { inspectMcpCapabilities: async () => ({ groups: [] }) } as never, { env: f.env }, locale, undefined, undefined, port);
      expect((await panel.inspect('scope')).groups.find(row => row.id === ':ai-proposals')?.detail).toBe(`${words}${covered.join(', ')}`);
    }
  }, 120_000);
});

describe.skipIf(process.platform !== 'linux')('119-C2 execution permission coverage', () => {
  it('reports managed execution rules as held and a replacement allow as covered', async () => {
    const { f } = await project('pure');
    const path = join(f.data, 'policy.json');
    const fresh = firstRunPolicyTemplate({ scopeId: 'scope', principal: me[0]!, ...FIRST_RUN_TOOL_NAMES });
    const execution = firstRunExecutionRules([], me[0]!, ['scope']).wanted;
    const seed = (rules: typeof execution) => writeFileSync(path, JSON.stringify({ ...fresh.policy, grants: [...fresh.policy.grants, ...rules] }), { mode: 0o600 });
    const preview = () => configuredPolicyTemplateUpgrade(f.project, 'scope', { env: f.env }, { mode: 'preview', only: 'ai-execution', reason: 'observe' });

    seed(execution);
    expect(await preview()).toMatchObject({ status: 'current', held: ['first-run-mcp-progress-run-reserve', 'first-run-mcp-progress-run-cancel', 'first-run-mcp-progress-attempts'] });

    seed(execution.map(rule => rule.id === 'first-run-mcp-progress-run-cancel' ? { ...rule, id: 'custom-cancel' } : rule));
    expect(await preview()).toMatchObject({ status: 'current', held: ['first-run-mcp-progress-run-reserve', 'first-run-mcp-progress-attempts'],
      covered: [{ ruleId: 'first-run-mcp-progress-run-cancel', heldBy: 'custom-cancel' }] });
  });
});

describe.skipIf(process.platform !== 'linux')('Astra 2596: the governed upgrade names the configured runtime service', () => {
  const configure = (f: Awaited<ReturnType<typeof modeRuntime>>, serviceId: string) => {
    const path = join(f.project, '.deckent', 'config.json'), config = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
    writeFileSync(path, JSON.stringify({ ...config, service: { ...(config['service'] as object | undefined), identity: { scopeId: 'scope', serviceId } } }), { mode: 0o600 });
    // This file's v4 fixture is cut from the current template: a real v4 never had the two v12 owner rules.
    const policyPath = join(f.data, 'policy.json'), policy = JSON.parse(readFileSync(policyPath, 'utf8')) as { grants: { id: string }[] };
    writeFileSync(policyPath, JSON.stringify({ ...policy, grants: policy.grants.filter(rule => !['first-run-scope-inspect', 'first-run-service-shutdown'].includes(rule.id)) }), { mode: 0o600 });
    clearConfigCache();
  };
  const service = (rules: readonly { id: string; resource: { kind: string; ids: unknown } }[]) => rules.filter(rule => rule.resource.kind === 'service');
  it('a custom configured id is the one the stop rule names (never the `<scope>-runtime` default)', async () => {
    const { f } = await project('pure');
    configure(f, 'custom');
    const preview = await configuredPolicyTemplateUpgrade(f.project, 'scope', { env: f.env }, { mode: 'preview', reason: 'test' });
    expect(service(preview.rules)).toEqual([expect.objectContaining({ id: 'first-run-service-shutdown', actions: ['shutdown'], scopes: ['scope'], principals: me, resource: { kind: 'service', ids: ['custom'] } })]);
  });
  it('an existing allow that covers the configured service adds no second stop rule for the person (no grant for another service)', async () => {
    const { f, grants } = await project('pure');
    configure(f, 'local');
    const path = join(f.data, 'policy.json'), policy = JSON.parse(readFileSync(path, 'utf8')) as { grants: unknown[] };
    writeFileSync(path, JSON.stringify({ ...policy, grants: [...policy.grants, { id: 'own-stop', effect: 'allow', actions: ['shutdown'], scopes: ['scope'], principals: me,
      resource: { kind: 'service', ids: ['local'] } }] }), { mode: 0o600 });
    const preview = await configuredPolicyTemplateUpgrade(f.project, 'scope', { env: f.env }, { mode: 'preview', reason: 'test' });
    expect(service(preview.rules)).toEqual([]);
    expect(preview.rules.map(rule => rule.id)).toContain('first-run-scope-inspect');
    expect(service(grants())).toEqual([expect.objectContaining({ id: 'own-stop' })]);
  });
});
