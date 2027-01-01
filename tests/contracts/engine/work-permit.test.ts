import { bindChatOperations } from '#composition/core/chat-operations/index.js';
import * as invocation from '#composition/core/model-invocation/index.js';
import * as monitor from '#composition/core/monitor/index.js';
import * as reads from '#composition/core/runs/index.js';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SqliteAuditStore, fingerprintGitSource, GitIntegrationAdoption, GitIntegrationDelivery, GitIntegrationTarget, GitQueueTarget, WORKSPACE_WRITE_APPROVAL_FLOOR, openSqliteAttemptStore, openSqliteRunProposalStore } from '#adapters/index.js';
import { SqliteTargetQueue } from '#adapters/core/target-queue-store/index.js';
import { drawStartPermit, workClassRegistryDigest } from '#engine/core/work-permit/index.js';
import { deliveryAskClient, recordTargetBatchDecision, type BatchWitnessAuthority, bindIntegrationCandidate, patchDigest, patchExclusions, patchFile, queueCommandIds, workspacePatchSchema, type TargetQueuePreparation, ApprovalApplication, RunAdmissionApplication, RunProposalApplication, RUNTIME_SERVICE_SCHEMA_VERSION, TargetQueueApplication, WorkPermitApplication, WORK_PERMIT_HOLD_REASONS,
  assertRunDeliveryIntent, handoffEventCommandId, autonomyRuleDigest, composeRunWorkPermit, permitGaps, permitGapLines, permitKinds, createTargetQueueService, deliveredUnderPermit, deliverUnderPermit, permitLines, permitOmittedLine, projectDeliverySummary, approvalRequestDigest, sealApproval, sensitivePaths, stepRunDelivery, targetQueueKey, workspacePatchChangeFacts, verifyWorkPermitGrant, patchStartsOf, permitPatchStarts, withdrawWorkPermit, refuseWorkPermitPart, declineWorkPermitPart, deliveryDismissalEvent, runtimeTargetQueueTerminal, createWorkspaceQueueEffects, queueTicketCommandIds, WorkspaceAdoptionApplication, type EffectConfirmation,
  type QueueServiceContext, type TargetBatchEffects, type TargetQueueView, type WorkPermitConditions } from '#engine/index.js';
import { AuditError, queueServiceActor, deliveryOrder, CORE_WORK_CLASSES, mcpPrincipalRef, queueRequeueBound, type ApprovalRecord, type RunProposal, type RunSnapshot, type TargetQueueRecord, type VerifiedPrincipal } from '#domain/index.js';
import { renderQueueStatus } from '#surfaces/core/effect-confirmation/index.js';
import { fixtureExecution } from '../support/execution-registry.js';
import { fixtureRunAuthority } from '../support/run-authority.js';

// Owner 373 (2026-12-25), slice 1: on an installation that turned it on, the person's one "yes" to a job also covers the delivery of its small parts to
// the registered, unprotected delivery branch. The Run, its approval and its admission digest below are the real ones (propose -> decide -> create).
const person: VerifiedPrincipal = { id: 'owner', issuer: 'local-test', subject: 'owner', assurance: 'os-user', scopeIds: ['s'] };
const ref = 'refs/heads/dogfood/adopted', target = { kind: 'git-ref', id: ref };
const display = { schemaVersion: 1, labelKey: 'queue.git.target', basisKey: 'queue.git.basis', versionKey: 'queue.git.version', prepareActionKey: 'queue.git.prepare' } as const;
const task = (id: string, workClass = 'small', kind = workClass, dependencies: readonly unknown[] = [], paths: readonly string[] = [`src/${id}/**`]) => ({ id, kind, workClass, dependencies, acceptanceCriteria: ['exit'],
  workInput: { schemaVersion: 1, model: { channelId: 'c', modelId: 'm', auxiliaryModelIds: [] }, title: `Part ${id}`, task: `Change ${id}`, acceptance: 'tests pass', scope: { paths } } });
/** Starts from another part's accepted patch, so its own patch carries that part's change too. */
const after = (taskId: string) => ({ taskId, startFrom: 'accepted-patch' });
const proposal = (tasks: readonly ReturnType<typeof task>[], runId = 'r') => ({ schemaVersion: 1, commandId: `propose-${runId}`, proposalId: `plan-${runId}`, scopeId: 's', runId,
  proposer: { id: person.id, issuer: person.issuer, subject: person.subject }, source: { kind: 'human' }, budgetCeiling: { currency: 'USD', limitMinorUnits: 0 }, requiredPermissions: [],
  graph: { schemaVersion: 4, revision: 1, tasks, criterionDefinitions: [{ id: 'exit', version: 1, description: 'Zero exit', evaluator: { id: 'process-exit', version: 1 }, parameters: {} }] } }) as unknown as RunProposal;
/** Subscription workers: the store derives `not-metered` from the admitted profiles, never from the proposal. */
const subscription = (value: ReturnType<typeof fixtureExecution>) => ({ ...value, tasks: value.tasks.map(row => ({ ...row, profile: { ...row.profile, parameters: { ...row.profile.parameters, nativeSubscription: { schemaVersion: 2, provider: 'claude' } } } })) });
/** A real repository with `main` checked out and a registered delivery branch; the queue's own Git target writes its generation there. */
function repository() {
  const root = mkdtempSync(join(tmpdir(), 'deckent-permit-git-')), sourceRoot = join(root, 'source'), workspaceRoot = join(root, 'workspaces');
  mkdirSync(sourceRoot, { mode: 0o700 }); mkdirSync(workspaceRoot, { mode: 0o700 }); closers.push(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync('/usr/bin/git', ['-C', sourceRoot, ...args], { encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main'); git('config', 'user.email', 'test@example.invalid'); git('config', 'user.name', 'Test'); git('config', 'gc.auto', '0');
  writeFileSync(join(sourceRoot, 'note.txt'), 'base\n'); git('add', '.'); git('commit', '-qm', 'base'); git('branch', 'dogfood/adopted'); writeFileSync(join(sourceRoot, 'wip.txt'), 'own work\n');
  const options = { sourceRoot, workspaceRoot, gitExecutable: '/usr/bin/git', timeoutMs: 10_000, outputBytes: 65_536, baseRef: ref };
  const queueTarget = new GitQueueTarget(options, 'installation', 'registered', [ref], []);
  const base = git('rev-parse', ref), checked = new Map<string, string>();
  const patch = (identity: TargetQueueRecord['request']['identity']) => workspacePatchSchema.parse({
    schemaVersion: 1, kind: 'workspace-patch', identity, source: { schemaVersion: 1, adapter: { id: 'git', version: 1 },
      sourceFingerprint: fingerprintGitSource({ schemaVersion: 1, sourceRoot, repositoryRoot: sourceRoot }) },
    baseCommit: base, snapshotDigest: patchDigest(identity.taskId), exclusions: patchExclusions,
    changes: [{ path: `src/${identity.taskId}/x.ts`, before: null, after: patchFile(Buffer.from(identity.taskId + '\n'), '100644') }] });
  const receipt = (value: unknown) => ({ schemaVersion: 1 as const, scopeId: 's', digest: patchDigest(JSON.stringify(value)), byteLength: Buffer.byteLength(JSON.stringify(value)) });
  const prepare = async (record: TargetQueueRecord, previous: TargetQueueRecord | null) => {
    const { identity } = record.request, input = patch(identity), ids = queueCommandIds(record);
    const prior = previous && prepared.get(queueCommandIds(previous).candidate);
    const target = new GitIntegrationTarget(options, { maxBytes: 65536, maxEntries: 1000, maxDepth: 32, maxPathBytes: 1024 },
      prior ? { commit: prior.plan.commit, repository: prior.manifest.workspace } : undefined, undefined, 'queue');
    const command = { schemaVersion: 1 as const, commandId: ids.candidate, identity, proposal: '0'.repeat(20) };
    const manifest = await target.prepare({ schemaVersion: 1, command, patch: receipt(input), observation: (await target.observe(input)).digest,
      actor: { id: person.id, issuer: person.issuer, subject: person.subject } }, input);
    await target.verify(manifest, input);
    const plan = await new GitIntegrationDelivery(options).plan({ schemaVersion: 1, identity, commandId: ids.delivery, integrationCommandId: ids.candidate }, manifest, input);
    return { manifest, plan, input };
  };
  const prepared = new Map<string, { manifest: Awaited<ReturnType<GitIntegrationTarget['prepare']>>; plan: Awaited<ReturnType<GitIntegrationDelivery['plan']>>; input: ReturnType<typeof patch> }>();
  return { git, queueTarget, checked, checkout: () => [git('rev-parse', 'main'), git('symbolic-ref', 'HEAD'), git('status', '--porcelain'), git('ls-files', '-s')],
    output: (identity: TargetQueueRecord['request']['identity']) => receipt(patch(identity)).digest,
    async prepare(record: TargetQueueRecord, previous: TargetQueueRecord | null) {
      const value = await prepare(record, previous); prepared.set(queueCommandIds(record).candidate, value);
      return bindIntegrationCandidate(record.request.target, value.input, value.manifest, receipt(value.manifest), value.plan, ['1'.repeat(64)], '2'.repeat(64));
    },
    async verify(record: TargetQueueRecord) {
      const { manifest, plan, input } = prepared.get(queueCommandIds(record).candidate)!;
      const result = execFileSync('/usr/bin/git', ['-C', manifest.workspace, 'show', plan.commit + ':' + input.changes[0]!.path], { encoding: 'utf8' });
      expect(result.trim()).toBe(record.request.identity.taskId);
      checked.set(queueCommandIds(record).verificationRun, plan.commit);
    },
    async publish(record: TargetQueueRecord, fence: string) {
      const { manifest, plan, input } = prepared.get(queueCommandIds(record).candidate)!;
      await new GitIntegrationDelivery(options, JSON.parse(fence)).publish(plan, manifest, input);
    },
    async move(record: TargetQueueRecord, fence: string) {
      const adapter = new GitIntegrationAdoption(options, JSON.parse(fence)), observed = await adapter.observe(ref);
      await adapter.move(ref, record.candidate!.effectiveVersion, record.candidate!.candidateVersion, observed.fence,
        { sequence: (observed.fence?.sequence ?? 0) + 1, scopeId: 's', commandId: queueCommandIds(record).adoption });
    } };
}
const closers: (() => void)[] = [], EPOCH = 'e'.repeat(64);
afterEach(() => { for (const close of closers.splice(0).reverse()) close(); });

async function job(options: { on?: boolean; feature?: boolean; ask?: readonly string[]; target?: string; tasks?: readonly ReturnType<typeof task>[]; ruleDigest?: string } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'deckent-permit-')), path = join(root, 'ledger.db'), sqlite = { busyTimeoutMs: 1000, journalMode: 'wal', durability: 'full' } as const;
  const store = await openSqliteAttemptStore(path, sqlite, { now: () => 100, timeoutMs: 1000 });
  await store.createExecutionPool({ schemaVersion: 1, poolId: 'p', capacity: { executionSlots: 2, inFlightSlots: 2 } });
  const all = (id: string, kind: string, actions: readonly string[]) => ({ id, effect: 'allow', actions, scopes: ['s'], principals: 'all', resource: { kind, ids: 'all' } });
  const source = { async load() { return { schemaVersion: 1, revision: 'p1', restrictions: [], grants: [all('run', 'run', ['create']), all('task', 'task', ['execute']), { ...all('approve', 'approval', []), actions: 'all' }] }; } };
  const f = fixtureRunAuthority(path, source, () => 100), proposals = await openSqliteRunProposalStore(path, sqlite);
  closers.push(() => { f.close(); store.close(); proposals.close(); rmSync(root, { recursive: true, force: true }); });
  const runs = new RunAdmissionApplication(store, { verify: async () => person }, f.authority, { authorize: async () => {} }, { async resolve(command) { return { now: 100, layoutRevision: 'l',
    execution: subscription(fixtureExecution({ ...command.graph, tasks: command.graph.tasks.map(({ workInput: _input, ...row }) => { void _input; return row; }) })), policy: { schemaVersion: 2, poolId: 'p', capacity: { executionSlots: 2, inFlightSlots: 2 }, ordering: command.graph.tasks.map(row => row.id) } }; } });
  const app = new RunProposalApplication(proposals, { verify: async () => person }, f.authority, runs, { registry: undefined, clock: f.clock, loadBudget: async () => null,
    classifySpending: async () => ({ semantics: 'not-metered', digest: 'd'.repeat(64) }), verifySource: async () => {},
    permit: (value: RunProposal, bound: never, now: number) => { const made = composeRunWorkPermit({ epoch: EPOCH, setting: { schemaVersion: 1, enabled: options.on !== false, validityMs: 60_000, ...(options.feature ? { coveredClasses: 'small-and-feature' as const } : {}), ...(options.ask ? { alwaysAskPaths: options.ask } : {}) }, targetRef: options.target ?? ref, runId: 'r', graph: value.graph, binding: bound, reattempts: 1, now });
      return made && options.ruleDigest ? { ...made, rule: { ...made.rule, digest: options.ruleDigest } } : made; } } as never);
  const sessions = { verifySession: async () => ({ principal: person, session: { schemaVersion: 1, sessionId: 'human', authorityRef: 'verified-test-authority', kind: 'os-user',
    principalRef: { id: person.id, issuer: person.issuer, subject: person.subject }, scopeIds: ['s'], authenticatedAt: 0, expiresAt: 10_000 } }), isSessionActive: async () => true, revoke: async () => {} };
  const approvals = new ApprovalApplication(f.approvals, { verify: async () => person }, sessions as never, source, f.integrity, f.clock, 'local-terminal-card', 100, undefined, undefined, { interactive: async () => true });
  const start = async (tasks: readonly ReturnType<typeof task>[], runId = 'r') => {
    const wanted = proposal(tasks, runId), first = await app.propose(wanted), record = f.approvals.findRunCreate('s', wanted.commandId);
    if (record) await approvals.decide({ schemaVersion: 1, commandId: `decide-${runId}`, scopeId: 's', approvalId: record.request.approvalId, expectedRevision: record.revision, decision: 'allow', reason: 'Start with these limits' });
    const accepted = await app.propose(wanted); if (accepted.proposal.status !== 'accepted') throw new Error(JSON.stringify([first.proposal.status, accepted.proposal.reason, accepted.reasonParams]));
    return { first, accepted, card: record, run: (await store.loadRun('s', runId))! };
  };
  const started = await start(options.tasks ?? [task('a'), task('b'), task('c')]);
  return { ...f, path, store, start, started };
}

/** The job's accepted parts, a real queue on the same ledger, the real permit decision and a service whose adapter effects are counted. */
async function delivery(options: Parameters<typeof job>[0] & { manual?: boolean; later?: string; summary?: 'large' | 'null' | 'throws'; git?: ReturnType<typeof repository>; requeueMax?: number } = {}) {
  const binding = options.git ? await options.git.queueTarget.resolveTarget(target) : { schemaVersion: 1 as const, installationId: 'i', adapter: { id: 'git', version: 1 }, resourceBinding: 'a'.repeat(64), target };
  const j = await job(options), queue = new SqliteTargetQueue(j.db), bounds = { capacity: 16, perTarget: 8, activeTargets: 2, batchSize: 4, batchWindowMs: 1, leaseMs: 1000, verificationTimeoutMs: 60_000, revalidations: 2, reattempts: 1, requeueMax: options.requeueMax ?? 0 };
  const done = (run: RunSnapshot) => ({ ...run, progress: run.graph.tasks.map(row => ({ taskId: row.id, phase: 'accepted', unresolvedEffects: false, eligibility: { kind: 'immediate' } })),
    bindings: run.graph.tasks.map(row => ({ identity: { scopeId: 's', runId: run.identity.runId, taskId: row.id, attemptId: `${run.identity.runId}-${row.id}`, generation: 1, layoutRevision: 'l' }, observedKind: 'exited' })) }) as unknown as RunSnapshot;
  const runs = new Map([['r', done(j.started.run)]]);
  const state = { undone: {} as Record<string, { taskId: string; how: 'undone' }[]>, output: 'c'.repeat(64), binding, now: 100, worker: null as 'failed' | 'not-run' | null, policy: 'p1', configured: true, merged: false, principal: person as VerifiedPrincipal, terminal: 'tty', mcp: false, size: options.summary, proven: true, failAudit: false, on: true, epoch: EPOCH as string | null, feature: options.feature === true, allowed: true, rules: [] as unknown[], bytes: 40, ask: options.ask ?? [] as readonly string[], paths: null as readonly string[] | null, outOfScope: [] as readonly string[], unverified: false, tickets: (rows: readonly TargetQueueRecord[]) => rows, restrictions: [] as unknown[], registry: undefined as WorkPermitConditions['registry'], limits: { maxFiles: 10, maxLines: 300, maxBytes: 65_536 }, loaded: null as ApprovalRecord | null };
  const conditions = async (): Promise<WorkPermitConditions> => ({ verificationConfigured: state.configured, workClasses: !state.on ? [] : state.feature ? ['small', 'feature'] : ['small'], alwaysAskPaths: state.ask, registry: state.registry, limits: state.limits, permitEpoch: state.epoch, targetAllowed: value => state.allowed && value === ref, policy: { schemaVersion: 1, revision: state.policy, grants: state.rules, restrictions: state.restrictions } as never });
  const audit = { load: (scope: string, id: string) => j.audit.load(scope, id), listKind: j.audit.listKind.bind(j.audit), listRecentKind: j.audit.listRecentKind.bind(j.audit), record: (event: Parameters<typeof j.audit.record>[0]) => { if (state.failAudit) throw new Error('disk full'); return j.audit.record(event); } } as typeof j.audit;
  const permit = new WorkPermitApplication({ visible: async () => true, requeueMax: options.requeueMax ?? 0, integrity: j.integrity, audit, now: () => state.now, conditions, loadRun: async (_scope, runId) => runs.get(runId) ?? null,
    tickets: (scopeId: string, runId: string) => state.tickets(queue.forRun(scopeId, runId, 16)),
    loadApproval: (scopeId, id) => state.loaded ?? j.approvals.load(scopeId, id),
    async undone({ taskId }) { return state.undone[taskId] ?? []; },
    async summarize(record) {
      if (state.size === 'throws') throw new Error('unreadable'); if (state.size === 'null') return null;
      const run = runs.get(record.request.identity.runId)!, taskId = record.request.identity.taskId, accepted = { ...run, graph: { ...run.graph, tasks: run.graph.tasks.map(row => ({ ...row, acceptanceCriteria: ['exit'] })) } } as RunSnapshot;
      return { ...(state.merged ? { merge: { verificationConfigured: state.configured } } : {}), startsProven: state.proven, changedPaths: state.paths ?? [`src/${taskId}/x.ts`], changedBytes: state.bytes, summary: projectDeliverySummary({ operation: 'deliver', identity: record.request.identity, run: accepted, target: { id: ref, protected: false }, report: state.worker ? { status: 'reported', report: { summary: 'done', checks: [{ outcome: state.worker }] } } as never : null,
        model: { provider: 'native-a', evidenceCapability: 'session-events', requested: { channelId: 'c', modelId: 'm', auxiliaryModelIds: [] }, init: 'm', usage: ['m'], verdict: 'start-name-matched', unexpected: [], evidence: 'sealed' } as never,
        verification: state.unverified ? null : { runId: 'verify', run: { ...accepted, identity: { ...accepted.identity, runId: 'verify' } } as RunSnapshot },
        change: { adapter: 'workspace-patch', paths: [`src/${taskId}/x.ts`], added: state.size === 'large' ? 5000 : 3, removed: 1, scope: state.outOfScope.length ? 'out-of-scope' : 'in-scope', outOfScope: state.outOfScope } }) };
    } });
  const grantOf = (run: RunSnapshot) => { const grant = permit.grant(run); return grant && { target: grant.permit.target, grantedBy: grant.grantedBy }; };
  const app = new TargetQueueApplication(queue, { async authorize() {}, async validate(request) { if (request.delegation) { const run = runs.get(request.identity.runId) ?? null; assertRunDeliveryIntent(run, request, run && grantOf(run)); } } }, bounds, () => {});
  const context: QueueServiceContext = { get principal() { return state.principal; }, document: { revision: 'p1' }, config: { targetQueue: { capacity: 16, ttlMs: 600_000 } }, queue, bounds, app,
    target: { async binding() { return binding; }, async describe() { return display; }, async current() { return state.binding; } }, accepted: async identity => ({ acceptedRevision: 3, outputDigest: options.git?.output(identity) ?? state.output }), async describeCandidate() { return { changes: ['x'] }; } };
  let head = 0; const id = (taskId: string) => Buffer.from(taskId.padEnd(32, 'x')).toString('hex');
  const candidate = (record: TargetQueueRecord, previous: TargetQueueRecord | null) => ({ schemaVersion: 1, target: binding, identity: record.request.identity, sourceBinding: 'd'.repeat(64), outputDigest: record.request.outputDigest, observedVersion: `V${head}`, effectiveVersion: previous?.candidate?.candidateVersion ?? `V${head}`,
    candidateVersion: `V${Number(previous?.candidate?.candidateVersion.slice(1) ?? head) + 1}`, candidateDigest: id(record.request.identity.taskId), custodyReceipt: 'f'.repeat(64), criteria: ['1'.repeat(64)], profileFingerprint: '2'.repeat(64), replacesCommandId: null }) as const;
  const pending = new Set<string>(), failed = new Set<string>();
  const preparation: TargetQueuePreparation = { async prepare(record, previous) { return options.git ? options.git.prepare(record, previous) : candidate(record, previous); },
    async admitVerification(record) { await options.git?.verify(record); }, effectIds: record => Object.values(queueCommandIds(record)),
    async evidence(record: TargetQueueRecord) { const c = record.candidate!; return { schemaVersion: 1, candidateDigest: c.candidateDigest, custodyReceipt: c.custodyReceipt, sourceBinding: c.sourceBinding, candidateVersion: c.candidateVersion,
      profileFingerprint: c.profileFingerprint, criteria: c.criteria, identity: c.identity, evidenceReceipt: options.git ? patchDigest(options.git.checked.get(queueCommandIds(record).verificationRun)!) : '3'.repeat(64), phase: pending.has(record.request.identity.taskId) ? 'pending' as const : failed.has(record.request.identity.taskId) ? 'failed' as const : 'accepted' as const }; } };
  const decisions = () => j.audit.list('s', 0, 100).filter(row => row.event.subject.kind === 'work-permit-decision').map(row => row.event);
  const refusals = () => j.audit.list('s', 0, 100).filter(row => row.event.subject.kind === 'work-permit-refused').map(row => row.event.subject);
  const moves: string[] = [], during = { publish: (() => {}) as () => void | Promise<void>, adopt: (() => {}) as () => void | Promise<void>, target: undefined as (() => void) | undefined, /** Once, while the next service turn holds the target's lock. */ turn: undefined as (() => Promise<void>) | undefined };
  const effects: TargetBatchEffects = { fence: async (value, owner, epoch) => options.git ? JSON.stringify(await options.git.queueTarget.fence(targetQueueKey(value), owner, epoch)) : 'fence', async validate() {}, async publish(record, fence) { expect(!runs.get(record.request.identity.runId)?.proposal?.permit || refusals().length > 0 || decisions().some(row => (row.subject as { commandId?: string }).commandId === record.request.commandId)).toBe(true);
      await options.git?.publish(record, fence); moves.push(`publish:${record.request.identity.taskId}`); await during.publish(); return { state: 'settled', evidenceRefs: ['4'.repeat(64)] }; },
    async adopt(record, fence) { await during.adopt(); await options.git?.move(record, fence); moves.push(`adopt:${record.request.identity.taskId}`); head++; return { state: 'settled', evidenceRefs: ['5'.repeat(64)] }; },
    async lookup(record) { return moves.includes(`adopt:${record.request.identity.taskId}`) ? { state: 'settled', evidenceRefs: ['5'.repeat(64)] } : { state: 'not-applied' }; }, release: async () => ({ state: 'refused', evidenceRefs: ['6'.repeat(64)] }) };
  const answered = vi.fn<BatchWitnessAuthority['record']>(async () => {});
  /** As the adoption: its guard, the target checks, then the last read right before the move. */
  const checked = (consent: (operation: 'adopt', last?: true) => Promise<void>): TargetBatchEffects => ({ ...effects, async adopt(...input) { if (during.target) { await consent('adopt'); during.target(); await consent('adopt', true); } return effects.adopt(...input); } });
  const ready = new Map<string, { identity: TargetQueueRecord['request']['identity']; outputDigest: string; paths: string[]; unknown: boolean; revision: number }>();
  const accept = vi.fn(async ({ identity: { runId } }: { identity: TargetQueueRecord['request']['identity'] }) => {
    const run = runs.get(runId)!;
    runs.set(runId, { ...run, progress: run.progress.map(part => ({ ...part, phase: 'accepted', decision: undefined, acceptedCause: 'worker-check-unknown', acceptedEvidence: 'model-unverified' })) } as RunSnapshot);
  });
  const make = (instanceId: string) => createTargetQueueService({ instanceId,
    sentenceParts: async () => [...ready.values()], acceptSentence: async (_c: unknown, part: Parameters<typeof accept>[0]) => accept(part),
    sentenceEffects: async (_c: unknown, consent: never) => checked(consent), config: { targetQueue: { capacity: 16, candidateSlots: 2, batchWindowMs: 1 } }, withScope: async (_scope, _peer, _read, work) => work(context), snapshot: async () => queue.pending(16),
    withActor: (async (_subject: unknown, work: () => Promise<unknown>) => work()) as never, effects: async (_c: unknown, _peer: unknown, consent: never) => checked(consent), permit: async () => { const { turn } = during; during.turn = undefined; await turn?.(); return permit; }, permitted: async (_c, record) => deliveredUnderPermit(j.audit, record), permitEnded: (_c, record) => permit.ended(record, state.principal), preparation: async () => preparation, isMcp: () => state.mcp, record: answered,
    captureProcess: async () => state.terminal ? { processStart: 'start', terminal: state.terminal } : null, reattempts: async () => [],
    reattempt: async (_c: unknown, record: TargetQueueRecord) => {
      const retry = queue.load('s', 'retry');
      return retry?.request.reattempt?.sourceCommandId === record.request.commandId
        ? { state: 'enqueued', runId: retry.request.identity.runId, commandId: retry.request.commandId, count: 1, cause: 'PATCH_BASE_ADVANCED' } : null;
    },
    waiting: async (scopeId: string) => permit.waiting(scopeId, state.principal, { pending: queue.pending(16), runs: queue.intentRuns(8) }),
    intents: async () => queue.intentRuns(8), deliver: async (_c, item) => { const run = runs.get(item.runId)!, grant = await permit.active(run, person);
      return stepRunDelivery({ requeueMax: bounds.requeueMax, policyRevision: 'p1', ttlMs: 600_000, now: Date.now, forRun: (scopeId, runId) => queue.forRun(scopeId, runId, 16), binding: async () => binding, accepted: context.accepted,
        submit: request => app.submitDelegated(request, person) }, run, typeof grant === 'string' ? null : { target: grant.permit.target, grantedBy: grant.grantedBy, except: (taskId: string) => permit.partRefused({ scopeId: 's', runId: item.runId, taskId }) !== null }); } } as never);
  let service = make('service'), started = 1;
  /** A new service process on the same ledger: nothing the old one held in memory is left. */
  const restart = async () => { service = make(`service-${++started}`); expect(await service.recover()).toEqual([]); };
  const call = <T>(operation: string, input: unknown) => service.execute({ schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: operation, operation, input, delivery: { maxResultBytes: 1 << 16 } } as never, { pid: 42, uid: 1000 }, 1 << 17) as Promise<T>;
  const ticket = (taskId: string, runId = 'r') => queue.forRun('s', runId, 16).find(row => row.request.identity.taskId === taskId)!;
  const move = (taskId: string, runId = 'r') => call<{ settledPrefix: number; items: { state: string; reason?: string }[] }>('executeTargetQueue', { schemaVersion: 1, scopeId: 's', commandId: ticket(taskId, runId).request.commandId, permit: true });
  /** Service turns until the front ticket waits for its answer. */
  const wait = async (turns = 12) => { for (let turn = 0; turn < turns; turn++) { await new Promise(resolve => setTimeout(resolve, 3)); await service.tick(); } };
  if (options.later) {
    const full = runs.get('r')!;
    runs.set('r', { ...full, progress: full.progress.filter(row => row.taskId !== options.later) });
    await wait(); runs.set('r', full);
  }
  if (!options.manual) await wait();
  const front = () => queue.pending(16)[0]!.request.identity.taskId;
  return { ...j, ready, accept, preparation, pending, failed, get service() { return service; }, queue, runs, state, permit, moves, during, decisions, answered, call, ticket, move, wait, front, restart, refusals, app, done, bounds };
}
const held = (reason: typeof WORK_PERMIT_HOLD_REASONS[number]) => ({ code: 'WORK_PERMIT_HOLD', params: { reason } });
const nothingMoved = (f: Awaited<ReturnType<typeof delivery>>) => { expect(f.moves).toEqual([]); expect(f.decisions()).toEqual([]); expect(f.ticket(f.front()).state).toBe('awaiting-confirmation'); };

describe('owner 373: one yes covers the delivery of a job\'s small parts', () => {
  it('three small parts: one plan card that states the limits, three moves, one sealed row before each, and no recorded human answer', async () => {
    const repo = repository(), before = repo.checkout(), f = await delivery({ git: repo });
    expect(f.started.first.proposal).toMatchObject({ status: 'pending', binding: { permit: { kind: 'target-queue', target, tasks: ['a', 'b', 'c'], maxFiles: 10, maxLines: 300, workClasses: ['small'], rule: { id: 'autonomy', version: 1 }, expiresAt: 60_100 } } });
    expect(f.approvals.list('s', null, 10)).toHaveLength(1);
    for (const text of ['work class small (3 of 3)', 'dogfood/adopted', '10 files', '300 lines', 'src/a/**', 'deckent permit withdraw --run r']) expect(f.started.card!.request.summary).toContain(text);
    for (let n = 1; n <= 3; n++) { const next = f.front(); expect(await f.move(next)).toMatchObject({ settledPrefix: 1, items: [{ state: 'settled' }] }); expect(f.decisions()).toHaveLength(n); await f.wait(); }
    expect(f.moves).toHaveLength(6); expect(f.queue.pending(16)).toEqual([]);
    expect(new Set(f.decisions().map(row => (row.subject as { taskId: string }).taskId))).toEqual(new Set(['a', 'b', 'c']));
    expect(f.decisions()[0]).toMatchObject({ principal: { issuer: person.issuer, subject: person.subject }, subject: { actor: 'system', grantedBy: { issuer: person.issuer, subject: person.subject }, approvalId: f.started.card!.request.approvalId, verdict: 'deliver' } });
    expect(f.answered).not.toHaveBeenCalled();
    expect(repo.git('rev-list', '--count', `main..${ref}`)).toBe('3'); expect(repo.checkout()).toEqual(before); // main, HEAD, index and the person's own file
    // Replay: a settled ticket is not delivered again.
    const [first] = f.queue.forRun('s', 'r', 16); await expect(f.call('executeTargetQueue', { schemaVersion: 1, scopeId: 's', commandId: first!.request.commandId, permit: true })).rejects.toBeDefined(); expect(f.moves).toHaveLength(6);
  });

  it('what a part was built on: each content its starts wrote, in their order, and what every path held when its worker started', () => {
    const file = (text: string, mode = '100644') => ({ mode, digest: text, text }), patch = (...rows: (readonly [string, object | null, object | null])[]) => ({ changes: rows.map(([path, before, after]) => ({ path, before, after })) }) as never;
    const graph = (...edges: (readonly [string, ...string[]])[]) => ({ tasks: edges.map(([id, ...above]) => ({ id, dependencies: above.map(after) })) }) as never, chained = graph(['a'], ['b', 'a'], ['c', 'b'], ['d', 'c']);
    const a = patch(['x', file('0'), file('1')], ['gone', file('g'), null], ['mode', file('m'), file('m', '100755')]);
    // One path written by both, a deletion taken over, a mode put back to the first base (its patch then does not name the path).
    const b = patch(['x', file('0'), file('2')], ['gone', file('g'), null]), c = patch(['x', file('0'), file('1')], ['gone', file('g'), file('back')]);
    const starts = patchStartsOf(chained, 'd', new Map([['c', c], ['a', a], ['b', b]]))!;
    expect(Object.fromEntries(starts.written)).toEqual({ x: [file('1'), file('2'), file('1')], gone: [null, file('back')], mode: [file('m', '100755'), file('m')] });
    // A part after `b` finds the mode as `b`'s own delivery put it back, so that content is one of its starts' writes too.
    expect(Object.fromEntries(starts.left!)).toEqual({ x: file('1'), gone: file('back'), mode: file('m') });
    expect(patchStartsOf(chained, 'd', new Map([['c', c], ['b', b]]))!.left).toBeNull(); expect(patchStartsOf(chained, 'a', new Map())).toBeNull(); expect(patchStartsOf({ tasks: [{ id: 'a', dependencies: [] }, { id: 'b', dependencies: ['a'] }] } as never, 'b', new Map([['a', a]]))).toBeNull();
    // Two starts side by side, each repeating the part both were built on: its content is not written twice.
    const side = graph(['a'], ['b', 'a'], ['c', 'a'], ['d', 'b', 'c']), one = patch(['x', file('0'), file('1')]);
    expect(Object.fromEntries(patchStartsOf(side, 'd', new Map([['a', one], ['b', patch(['x', file('0'), file('1')], ['y', null, file('y')])], ['c', patch(['x', file('0'), file('1')], ['z', null, file('z')])]]))!.written)).toEqual({ x: [file('1')], y: [file('y')], z: [file('z')] });
  });
  it('a Run that is not known, or that does not hold the part, has no starts: nothing else is read for its cards', async () => {
    const read = vi.fn(async () => { throw new Error('read'); }), patch = { identity: { scopeId: 's', runId: 'r', taskId: 'b', attemptId: 'x', layoutRevision: 'l', generation: 1 } } as never;
    for (const run of [null, { proposal: null, bindings: [] }, { proposal: { digest: 'd' }, bindings: [], graph: { tasks: [task('a'), task('b', 'small', 'small', [after('a')])] } }])
      expect(await permitPatchStarts({ loadRun: async () => run, loadBoundDispatch: read } as never, { read } as never, 1000, read)(patch)).toBeNull();
    expect(read).not.toHaveBeenCalled();
  });
  it('a part with a permit asks for no more rights when it was built on no other part, and otherwise for its own and each start\'s before that start is read', async () => {
    const id = (taskId: string) => ({ scopeId: 's', runId: 'r', taskId, attemptId: `x-${taskId}`, layoutRevision: 'l', generation: 1 }), read = vi.fn(async () => { throw new Error('read'); }), asked: string[] = [];
    const run = { proposal: { permit: {} }, graph: { tasks: [task('a'), task('b', 'small', 'small', [after('a')])] }, bindings: ['a', 'b'].map(taskId => ({ identity: id(taskId), observedKind: 'exited' })), progress: [{ taskId: 'a', phase: 'accepted' }] };
    const starts = (denied: string) => permitPatchStarts({ loadRun: async () => run, loadBoundDispatch: read, receipt: async () => null } as never, { read } as never, 1000, async ({ taskId }) => { asked.push(taskId); if (taskId === denied) throw Object.assign(new Error('denied'), { code: 'POLICY_DENIED' }); });
    expect(await starts('')({ identity: id('a') } as never)).toBeNull(); expect(asked).toEqual([]);
    for (const denied of ['b', 'a']) await expect(starts(denied)({ identity: id('b') } as never)).rejects.toMatchObject({ code: 'POLICY_DENIED' }); expect(asked).toEqual(['b', 'b', 'a']); expect(read).not.toHaveBeenCalled();
    // L429: a recorded start is asked for before its own record is read, in a job without a permit too.
    const receipt = vi.fn(async (_scope: string, command: string) => command === handoffEventCommandId(id('b')) ? { snapshot: { identity: id('b') }, command: JSON.stringify({ schemaVersion: 1, identity: id('b'), events: [{ kind: 'workspace-started-from-patch', source: id('a'), digest: 'a'.repeat(64) }] }) } : null);
    await expect(permitPatchStarts({ loadRun: async () => ({ ...run, proposal: null }), loadBoundDispatch: read, receipt } as never, { read } as never, 1000, async ({ taskId }) => { if (taskId === 'a') throw Object.assign(new Error('denied'), { code: 'POLICY_DENIED' }); })({ identity: id('b') } as never)).rejects.toMatchObject({ code: 'POLICY_DENIED' });
    expect(receipt).toHaveBeenCalledTimes(1);
  });
  it('the branch commit a decision was made for is the one its delivery needs: moved since, the delivery refuses before anything is written', async () => {
    const f = await delivery({ tasks: [task('a')] }), record = f.ticket('a'), item = { from: record.candidate!.effectiveVersion } as never; let tip = record.candidate!.effectiveVersion;
    const effects = createWorkspaceQueueEffects({ allowedTargets: [ref], validate: async () => {}, authorization: { authorizeIdentity: async () => {} } } as never,
      { store: { assertAdoptionFence: async () => {} }, evidence: async () => ({ phase: 'accepted' }), adoption: () => ({ observe: async () => ({ tip }) }) } as never);
    await effects.validate(record, item); tip = 'e'.repeat(40); await expect(effects.validate(record, item)).rejects.toMatchObject({ code: 'QUEUE_CONFLICT' });
  });
  it('a part whose start was delivered once but is not on its candidate\'s base now asks, before any size or place, and no decision is written', async () => {
    const f = await delivery({ tasks: [task('a'), task('b', 'small', 'small', [after('a')])] }); await f.move('a'); await f.wait(); f.state.proven = false; f.state.paths = ['package.json'];
    await expect(f.move('b')).rejects.toMatchObject({ code: 'WORK_PERMIT_HOLD', params: { reason: 'predecessor' } }); expect(f.decisions()).toHaveLength(1); expect(f.moves).toEqual(['publish:a', 'adopt:a']);
    f.state.proven = true; await expect(f.move('b')).rejects.toMatchObject({ params: { reason: 'sensitive' } }); f.state.paths = null; await f.move('b'); expect(f.moves).toHaveLength(4);
  });

  it('off: the proposal, its digest basis and its card carry no permit, nothing is queued, and a direct request is refused', async () => {
    const f = await delivery({ on: false });
    expect(f.started.accepted.proposal.binding).not.toHaveProperty('permit'); expect(f.started.card?.request.summary ?? '').not.toContain('permit withdraw');
    expect(f.queue.intentRuns(8)).toEqual([]); expect(f.queue.pending(16)).toEqual([]);
    expect(await f.permit.active(f.runs.get('r')!, person)).toBe('no-permit');
    // The person's own ticket for the same part: asking for it under a permit is refused, and only its cards deliver it.
    const own = { schemaVersion: 1, commandId: 'mine', identity: f.runs.get('r')!.bindings[0]!.identity, target }; await f.call('enqueueTargetQueue', own); await f.wait();
    await expect(f.call('executeTargetQueue', { schemaVersion: 1, scopeId: 's', commandId: 'mine', permit: true })).rejects.toMatchObject(held('no-permit')); expect(f.moves).toEqual([]); expect(f.decisions()).toEqual([]);
  });

  it.each<[typeof WORK_PERMIT_HOLD_REASONS[number], (f: Awaited<ReturnType<typeof delivery>>) => void]>([
    ['no-permit', f => { const run = f.runs.get('r')!, { permit: _permit, ...rest } = run.proposal!; void _permit; f.runs.set('r', { ...run, proposal: rest } as RunSnapshot); }],
    ['grant-invalid', f => { const run = f.runs.get('r')!; f.runs.set('r', { ...run, proposal: { ...run.proposal!, permit: { ...run.proposal!.permit!, maxLines: 9999 } } } as RunSnapshot); }],
    ['off', f => { f.state.on = false; }],
    ['restored', f => { f.state.epoch = 'a'.repeat(64); }], // a restore from a backup left a new permit epoch
    ['restored', f => { f.state.epoch = null; }],
    ['target', f => { f.state.allowed = false; }], // protected, checked out or no longer registered: the composition answers from the configuration of now
    ['withdrawn', f => { withdrawWorkPermit(f.audit, { scopeId: 's', runId: 'r', principal: person, policyRevision: 'p1', atMs: 101 }); }],
    ['ask-each', f => { withdrawWorkPermit(f.audit, { scopeId: 's', runId: 'r', principal: person, policyRevision: 'p1', atMs: f.started.card!.request.createdAt }); }], // the plan card's own "ask me at each delivery"
    ['expired', f => { f.state.now = 60_100; }],
    ['policy', f => { f.state.rules = [{ id: 'company-deny', effect: 'deny', actions: ['use'], scopes: ['s'], principals: 'all', resource: { kind: 'work-permit', ids: 'all' } }]; }],
    ['policy', f => { f.state.rules = [{ id: 'company-ask', effect: 'require-approval', actions: ['use'], scopes: ['s'], principals: 'all', resource: { kind: 'work-permit', ids: 'all' } }]; }],
    ['job-stopped', f => { f.runs.set('r', { ...f.runs.get('r')!, cancelRequested: true } as RunSnapshot); }],
    ['size', f => { f.state.size = 'large'; }],
    ['scope', f => { f.state.outOfScope = ['docs/x.md']; }],
    ['rule', f => { f.state.unverified = true; }],
    ['unreadable', f => { f.state.size = 'null'; }],
    ['unreadable', f => { f.state.size = 'throws'; }],
    ['unreadable', f => { f.runs.clear(); }],
  ])('holds (%s): nothing moves, no decision is sealed and the ticket keeps waiting for its card', async (reason, change) => {
    const f = await delivery(), next = f.front(); change(f);
    await expect(f.move(next)).rejects.toMatchObject(held(reason)); nothingMoved(f);
  });

  it('a part outside the small class asks, although the same job has a permit', async () => {
    const f = await delivery({ tasks: [task('a', 'feature'), task('b')] });
    expect(f.started.run.proposal!.permit!.tasks).toEqual(['b']);
    const record = f.ticket('a');
    await expect(f.permit.assert({ ...record, candidate: f.ticket(f.front()).candidate, verification: f.ticket(f.front()).verification } as TargetQueueRecord, person)).rejects.toMatchObject(held('task'));
    expect(composeRunWorkPermit({ epoch: EPOCH, setting: { schemaVersion: 1, enabled: true, validityMs: 60_000 }, targetRef: ref, runId: 'r', graph: proposal([task('a', 'feature')]).graph, binding: f.started.run.proposal!, reattempts: 1, now: 1 })).toBeNull();
    const unbound = proposal([{ ...task('a'), kind: 'erp-post' }]).graph; // Only its proposer's label would place it.
    expect(composeRunWorkPermit({ epoch: EPOCH, setting: { schemaVersion: 1, enabled: true, validityMs: 60_000 }, targetRef: ref, runId: 'r', graph: unbound, binding: f.started.run.proposal!, reattempts: 1, now: 1 })).toBeNull();
  });

  it('owner 375: where the setting names feature, such a part moves under the same bounds; the card names the classes and the seal carries them', async () => {
    const parts = [task('a', 'feature'), task('b'), task('c', 'architecture'), task('d', 'security-critical'), task('e', 'design')];
    const f = await delivery({ tasks: parts, feature: true }), next = f.front();
    expect(f.started.run.proposal!.permit).toMatchObject({ tasks: ['a', 'b'], workClasses: ['small', 'feature'], maxFiles: 10, maxLines: 300 }); expect(f.started.card!.request.summary).toContain('work class small, feature (2 of 5)');
    expect(next).toBe('a'); expect(await f.move(next)).toMatchObject({ items: [{ state: 'settled' }] });
    expect(f.decisions()[0]!.subject).toMatchObject({ taskId: 'a', rule: { digest: f.started.run.proposal!.permit!.rule.digest } }); expect(f.started.run.proposal!.permit!.rule.digest).not.toBe(autonomyRuleDigest());
  });
  it('owner 375: a job of small parts seals and shows small only, also where the setting covers feature', async () => {
    const f = await delivery({ tasks: [task('a')], feature: true });
    expect(f.started.run.proposal!.permit!.workClasses).toEqual(['small']); expect(f.started.card!.request.summary).toContain('work class small (1 of 1)');
  });
  it('owner 375: the size bound holds a feature part too, and a later setting only narrows a sealed permit', async () => {
    const large = await delivery({ tasks: [task('a', 'feature')], feature: true }); large.state.size = 'large'; await expect(large.move('a')).rejects.toMatchObject(held('size')); nothingMoved(large);
    const narrowed = await delivery({ tasks: [task('a', 'feature')], feature: true }); narrowed.state.feature = false; await expect(narrowed.move('a')).rejects.toMatchObject(held('off')); nothingMoved(narrowed);
    const widened = await delivery({ tasks: [task('a', 'feature'), task('b')] }); widened.state.feature = true;
    expect(widened.started.run.proposal!.permit).toMatchObject({ tasks: ['b'], workClasses: ['small'] });
    await expect(widened.permit.assert({ ...widened.ticket('a'), candidate: widened.ticket('b').candidate, verification: widened.ticket('b').verification } as TargetQueueRecord, person)).rejects.toMatchObject(held('task'));
  });

  // Review 2 of PR #322 (P1): whatever would stop the installation from making this permit now also stops the one it made before, for the first delivery and for a re-attempt.
  type State = Awaited<ReturnType<typeof delivery>>['state'];
  it.each<[string, typeof WORK_PERMIT_HOLD_REASONS[number], (state: State) => void]>([
    ['the setting off', 'off', state => { state.on = false; }],
    ['the class of the task kind, under a small label', 'off', state => { state.feature = false; }],
    ['the registered class of the task kind', 'off', state => { state.registry = { ...CORE_WORK_CLASSES, schemaVersion: undefined, bindings: CORE_WORK_CLASSES.bindings.map(row => row.kind === 'coding' ? { ...row, classId: 'architecture' } : row) } as never; }],
    ['files', 'size', state => { state.limits = { ...state.limits, maxFiles: 9 }; }],
    ['lines', 'size', state => { state.limits = { ...state.limits, maxLines: 299 }; }],
    ['bytes', 'size', state => { state.limits = { ...state.limits, maxBytes: 65_535 }; }],
    ['the target branch', 'target', state => { state.allowed = false; }],
    ['the permit epoch', 'restored', state => { state.epoch = 'a'.repeat(64); }],
    ['a place that always asks', 'rule-changed', state => { state.ask = ['pricing/**']; }],
  ])('a setting narrowed after the yes stops the permit: %s', async (_field, reason, narrow) => {
    const f = await delivery({ tasks: [task('a', 'small', 'coding')], feature: true }), run = f.runs.get('r')!;
    expect(await f.permit.coversReattempt(run, 'a', person, 0)).toBe(true); narrow(f.state);
    expect(await f.permit.coversReattempt(run, 'a', person, 0)).toBe(false); await expect(f.move('a')).rejects.toMatchObject(held(reason)); nothingMoved(f);
  });
  it('a target name the card cannot show whole gives no permit, and the card says so', async () => {
    const at = async (length: number) => job({ tasks: [task('a')], target: `refs/heads/${'t'.repeat(length)}` });
    expect((await at(160)).started.run.proposal!.permit).toBeDefined(); const long = await at(161); expect(long.started.run.proposal!.permit).toBeUndefined();
    expect(long.started.first.proposal.binding).toMatchObject({ permitOmitted: 'target' });
    for (const locale of ['en', 'tr'] as const) expect(permitOmittedLine('target', locale)).toContain(locale === 'en' ? 'name of the target branch' : 'Hedef dalın adı');
  });
  it('a permit sealed for an older rule text asks', async () => {
    const f = await delivery({ ruleDigest: 'f'.repeat(64) }); await expect(f.move(f.front())).rejects.toMatchObject(held('rule-changed')); nothingMoved(f);
  });

  it('another job\'s ticket at the front is never carried along, and a permit does not cover another job', async () => {
    const f = await delivery({ tasks: [task('a')] });
    const other = await f.start([task('z')], 'r2'); f.runs.set('r2', f.done(other.run)); await f.wait();
    await expect(f.move('z', 'r2')).rejects.toMatchObject({ code: 'QUEUE_CONFLICT' }); nothingMoved(f);
    // The same revision too: only the ticket's own identity tells the front from the requested one. Nothing is sealed and no effect is built.
    const front = f.ticket('a'), foreign = { ...front, request: { ...front.request, commandId: 'z', identity: { ...front.request.identity, runId: 'r2' } } } as TargetQueueRecord, decide = vi.spyOn(f.permit, 'decide'), effects = vi.fn();
    const direct = (requested: TargetQueueRecord) => deliverUnderPermit(f.permit, { scopeId: 's', commandId: requested.request.commandId, pending: [front, foreign], context: { app: f.app, queue: { load: () => requested } as never, bounds: f.bounds,
      principal: person, document: { revision: 'p1' }, config: { targetQueue: { ttlMs: 60_000 } } }, witness: { processStart: 'p', terminal: 't' } as never, live: async () => null, effects });
    await expect(direct(foreign)).rejects.toMatchObject({ code: 'QUEUE_CONFLICT' }); expect(decide).not.toHaveBeenCalled(); expect(effects).not.toHaveBeenCalled();
    // Run r2 carrying r's approval, or r's permit: neither is the input that approval sealed.
    const r = f.runs.get('r')!, r2 = f.runs.get('r2')!;
    expect(f.permit.grant(r2)).not.toBeNull();
    expect(f.permit.grant({ ...r2, authority: r.authority } as RunSnapshot)).toBeNull();
    expect(f.permit.grant({ ...r2, proposal: { ...r2.proposal!, permit: { ...r.proposal!.permit!, tasks: ['z', 'a'] } } } as RunSnapshot)).toBeNull();
  });

  it('an AI never grants, uses, withdraws or asks for it; a tampered or non-person approval grants nothing', async () => {
    const f = await delivery(), next = f.front(), run = f.runs.get('r')!, ai = { ...person, ...mcpPrincipalRef(person) } as VerifiedPrincipal;
    expect(await f.permit.active(run, ai)).toBe('grant-invalid');
    expect(await f.permit.active(run, { ...person, subject: 'someone-else' })).toBe('grant-invalid');
    expect(() => withdrawWorkPermit(f.audit, { scopeId: 's', runId: 'r', principal: ai, policyRevision: 'p1', atMs: 1 })).toThrow(expect.objectContaining({ code: 'POLICY_DENIED' }) as never);
    f.state.mcp = true; await expect(f.move(next)).rejects.toMatchObject({ code: 'QUEUE_AUTHORITY_REQUIRED' }); f.state.mcp = false;
    f.state.terminal = ''; await expect(f.move(next)).rejects.toMatchObject({ code: 'QUEUE_AUTHORITY_REQUIRED' }); f.state.terminal = 'tty'; // no open terminal, no move
    const card = f.approvals.load('s', f.started.card!.request.approvalId)!;
    for (const actor of [{ ...card.decision!.actor, subject: 'forged' }, { ...card.decision!.actor, ...mcpPrincipalRef(person) }])
      expect(verifyWorkPermitGrant(run, { ...card, decision: { ...card.decision!, actor } } as ApprovalRecord, f.integrity)).toBeNull();
    expect(verifyWorkPermitGrant(run, { ...card, decision: { ...card.decision!, decision: 'deny' } } as ApprovalRecord, f.integrity)).toBeNull();
    // Correctly sealed, but no person answered it (an AI policy or the system): still no grant. The control is the same record sealed as the person's.
    const sealed = (deciderClass: string) => sealApproval({ request: card.request, revision: card.revision, status: card.status, decision: { ...card.decision!, deciderClass } as never }, f.integrity);
    expect(['human-tty', 'ai-policy', 'system'].map(kind => verifyWorkPermitGrant(run, sealed(kind), f.integrity) !== null)).toEqual([true, false, false]);
    expect(verifyWorkPermitGrant(run, null, f.integrity)).toBeNull();
    nothingMoved(f);
  });

  it('asks before a merged delivery without a configured check and applies the permit to its effective change', async () => {
    const f = await delivery({ tasks: [task('a')], ask: ['pricing/**'] });
    f.state.merged = true; f.state.configured = false;
    await expect(f.move('a')).rejects.toMatchObject(held('merge-verification'));
    f.state.configured = true; f.state.paths = ['pricing/offer'];
    await expect(f.move('a')).rejects.toMatchObject(held('sensitive'));
    f.state.paths = ['src/a/x.ts']; f.state.bytes = 65537;
    await expect(f.move('a')).rejects.toMatchObject(held('size')); nothingMoved(f);
    f.state.bytes = 40; expect(await f.move('a')).toMatchObject({ settledPrefix: 1 });
  });

  it('the decision row that cannot be written stops the move before any effect', async () => {
    const f = await delivery(), next = f.front(); f.state.failAudit = true;
    await expect(f.move(next)).rejects.toThrow('disk full'); nothingMoved(f);
    f.state.failAudit = false; expect(await f.move(next)).toMatchObject({ settledPrefix: 1 }); expect(f.decisions()).toHaveLength(1);
  });

  it.each(['withdrawal', 'terminal closed'] as const)('%s between publish and adopt: the branch does not move and nothing is repeated', async kind => {
    const f = await delivery(), next = f.front();
    f.during.publish = () => { if (kind === 'withdrawal') withdrawWorkPermit(f.audit, { scopeId: 's', runId: 'r', principal: person, policyRevision: 'p1', atMs: 100 }); else f.state.terminal = ''; };
    expect(await f.move(next)).toMatchObject({ settledPrefix: 0, items: [{ state: 'refused', reason: kind === 'withdrawal' ? 'WORK_PERMIT_HOLD' : 'QUEUE_AUTHORITY_REQUIRED' }] });
    expect(f.moves).toEqual([`publish:${next}`]); expect(f.ticket(next).state).toBe('parked');
    f.state.terminal = 'tty'; await expect(f.move(next)).rejects.toBeDefined(); expect(f.moves).toEqual([`publish:${next}`]);
  });

  it('an unknown adoption outcome is reconciled, never repeated', async () => {
    const f = await delivery(), next = f.front(); f.during.adopt = () => { f.moves.push(`adopt:${next}`); throw new Error('lost connection'); };
    expect(await f.move(next)).toMatchObject({ settledPrefix: 1, items: [{ state: 'settled' }] });
    expect(f.moves).toEqual([`publish:${next}`, `adopt:${next}`]); expect(f.ticket(next).state).toBe('settled'); expect(f.decisions()).toHaveLength(1);
  });

  // Independent security review of slice 1 (2026-12-25), SEC-001: a part that starts from another part's accepted patch carries that part's change.
  it('SEC-001: a part whose predecessor is not covered is not covered either, directly, through another part or by the system\'s own order', async () => {
    const f = await delivery({ tasks: [task('p', 'architecture'), task('direct', 'small', 'small', [after('p')]), task('indirect', 'small', 'small', [after('direct')]),
      task('overlap', 'small', 'small', [], ['src/p/deep/x.ts']), task('order', 'small', 'small', ['p']), task('free')] });
    expect(f.started.run.graph.tasks.find(row => row.id === 'overlap')!.dependencies).toEqual([{ taskId: 'p', startFrom: 'accepted-patch', origin: 'scope-conflict' }]);
    expect(f.started.run.proposal!.permit!.tasks).toEqual(['order', 'free']);
  });
  it('SEC-001: a covered part waits until its covered predecessor is on this target; then it moves', async () => {
    const f = await delivery({ tasks: [task('a'), task('b', 'small', 'small', [after('a')])] }), first = f.ticket('a');
    const b = { ...f.ticket('b'), candidate: first.candidate, verification: first.verification } as TargetQueueRecord, as = (change: object) => { f.state.tickets = rows => rows.map(row => row.request.identity.taskId === 'a' ? { ...row, ...change } as TargetQueueRecord : row); };
    for (const change of [{ state: 'parked' }, { state: 'expired' }, { state: 'settled', outcome: 'verification-failed' }, { state: 'settled', outcome: 'stale-refused' }, { state: 'awaiting-confirmation' },
      { state: 'settled', outcome: 'adopted', key: 'another-target' }, { state: 'settled', outcome: 'adopted', request: { ...first.request, identity: { ...first.request.identity, attemptId: 'older' } } }]) {
      as(change); await expect(f.permit.assert(b, person), JSON.stringify(change)).rejects.toMatchObject(held('predecessor'));
    }
    f.state.tickets = () => []; await expect(f.permit.assert(b, person)).rejects.toMatchObject(held('predecessor'));
    f.state.tickets = () => { throw new Error('unreadable'); }; await expect(f.permit.assert(b, person)).rejects.toMatchObject(held('unreadable'));
    const adopted = { ...first, state: 'settled', outcome: 'adopted' } as TargetQueueRecord; f.state.tickets = () => [adopted, { ...first, request: { ...first.request, operation: 'rollback', commandId: 'undo' } } as TargetQueueRecord];
    await expect(f.permit.assert(b, person)).rejects.toMatchObject(held('predecessor')); // taken back from the target: b would bring it in again
    f.state.tickets = rows => rows; expect(await f.move('a')).toMatchObject({ items: [{ state: 'settled' }] }); await f.wait(); expect(await f.move('b')).toMatchObject({ items: [{ state: 'settled' }] });
  });

  // SEC-002, review of PR #322 (P1): once the person has been asked about a part, only the person delivers it. The record is written before the card is shown,
  // for the Run and Task, so no way a card can end, no new ticket or Attempt and no service restart gives the part back to the permit.
  type Delivery = Awaited<ReturnType<typeof delivery>>;
  const waiting = (f: Delivery) => f.queue.pending(16)[0]!, inspect = (f: Delivery, commandId: string) => f.call<{ record: TargetQueueView }>('inspectTargetQueue', { schemaVersion: 1, scopeId: 's', commandId });
  const underPermit = (f: Delivery) => f.call('executeTargetQueue', { schemaVersion: 1, scopeId: 's', commandId: waiting(f).request.commandId, permit: true });
  const open = async (f: Delivery, publishDigest?: string) => f.call<{ digest: string; capability: string }>('challengeTargetQueue', { schemaVersion: 1, scopeId: 's', commandId: waiting(f).request.commandId, operation: publishDigest ? 'adopt' : 'publish', ...(publishDigest ? { publishDigest } : {}) });
  const answer = (f: Delivery, shown: { digest: string; capability: string }, value: 'allow' | 'decline') => f.call('answerTargetQueue', { schemaVersion: 1, scopeId: 's', digest: shown.digest, capability: shown.capability, answer: value });
  const personDelivers = async (f: Delivery) => {
    const { commandId } = waiting(f).request, publish = await open(f); await answer(f, publish, 'allow'); const adopt = await open(f, publish.digest); await answer(f, adopt, 'allow');
    return f.call('executeTargetQueue', { schemaVersion: 1, scopeId: 's', commandId, publishDigest: publish.digest, adoptDigest: adopt.digest });
  };
  const later = () => { const real = Date.now, from = real(); vi.spyOn(Date, 'now').mockImplementation(() => real() - from + from + 600_001); };
  it.each<[string, (f: Delivery, shown: { digest: string; capability: string }) => Promise<unknown>]>([
    ['a no after the card and its ticket ran out', async (f, shown) => { later(); await f.wait(); await expect(answer(f, shown, 'decline')).rejects.toMatchObject({ code: 'QUEUE_CONFIRMATION_REQUIRED' }); }],
    ['no answer until the time is up', async f => { later(); await f.wait(); }],
    ['the terminal killed while the card was open', async f => { f.state.terminal = ''; await f.wait(); f.state.terminal = 'tty'; }],
    ['a new Attempt of the part', async f => { const run = f.runs.get('r')!; f.runs.set('r', { ...run, bindings: run.bindings.map(row => ({ ...row, identity: { ...row.identity, attemptId: 'r-a-2', generation: 2 } })) } as RunSnapshot); }],
  ])('after the delivery card was opened, %s: the permit never delivers the part again, the person\'s yes does', async (_name, end) => {
    const f = await delivery({ tasks: [task('a')], requeueMax: 3 }), asked = waiting(f).request.commandId, shown = await open(f);
    expect(f.refusals()).toEqual([{ kind: 'work-permit-refused', runId: 'r', taskId: 'a', cause: 'asked', commandId: asked }]);
    await expect(underPermit(f)).rejects.toMatchObject(held('refused')); // while the card is open
    try {
      await end(f, shown); await f.restart(); await f.wait();
      const again = waiting(f); expect(again.state).toBe('awaiting-confirmation'); expect(again.request.commandId).not.toBe(asked); // parked or expired, then queued again by the service
      await expect(underPermit(f)).rejects.toMatchObject(held('refused')); expect(f.moves).toEqual([]); expect(f.decisions()).toEqual([]);
      expect(await personDelivers(f)).toMatchObject({ items: [{ state: 'settled' }] }); expect(f.moves).toEqual(['publish:a', 'adopt:a']); expect(f.refusals()).toHaveLength(1);
      expect((await inspect(f, again.request.commandId)).record.delegation).not.toHaveProperty('permit');
    } finally { vi.restoreAllMocks(); }
  });
  // Attack review r1 (2026-12-26), P1-1 and P1-2: a no or a set-aside holds nobody else up, and no other part's yes carries that part along.
  const three = { tasks: [task('a'), task('b'), task('c')], requeueMax: 3 }, no = async (f: Delivery, publishDigest?: string) => expect(answer(f, await open(f, publishDigest), 'decline')).rejects.toMatchObject({ code: 'DELIVERY_CONFIRMATION_DECLINED' });
  const ask = (f: Delivery, taskId: string, how: 'person' | 'offer' | 'no') => f.call<object>('challengeTargetQueue', { schemaVersion: 1, scopeId: 's', runId: 'r', taskId, ask: how });
  it('reads both v1 ticket shapes without rewriting them, and rejects an unknown record version', async () => {
    const f = await delivery({ tasks: [task('a')] }), ticket = waiting(f);
    expect(ticket.schemaVersion).toBe(1);
    const { reason, verifyingSince, ...legacy } = ticket; void reason;
    expect(verifyingSince).toBeDefined();
    const write = (record: unknown) => f.db.prepare('UPDATE target_queue SET record=? WHERE scope_id=? AND command_id=?')
      .run(JSON.stringify(record), 's', ticket.request.commandId);
    write(legacy); expect(waiting(f)).toEqual(legacy);
    write({ ...legacy, schemaVersion: 3 }); expect(() => waiting(f)).toThrow('QUEUE_CORRUPT');
  });
  it('an independent permitted ticket passes a waiting person and the older ticket is checked on the new base', async () => {
    const repo = repository(), before = repo.checkout(), f = await delivery({ tasks: [task('a'), task('b')], git: repo, later: 'b' });
    const original = waiting(f), old = await open(f);
    expect(original).toMatchObject({ state: 'awaiting-confirmation', request: { identity: { taskId: 'a' } } });
    expect(await ask(f, 'b', 'offer')).toMatchObject({ state: 'delivering' });
    await f.wait();
    expect(f.front()).toBe('a');
    const publish = repo.publish;
    repo.publish = async (row, fence) => {
      expect((await inspect(f, original.request.commandId)).record).toMatchObject({ position: 2, basis: null });
      expect((await inspect(f, row.request.commandId)).record.position).toBe(1);
      await publish(row, fence);
    };
    expect(await f.move('b')).toMatchObject({ settledPrefix: 1 }); repo.publish = publish;
    await expect(answer(f, old, 'allow')).rejects.toMatchObject({ code: 'QUEUE_CONFIRMATION_REQUIRED' });
    expect(f.answered).not.toHaveBeenCalled();
    await expect(answer(f, { ...old, capability: '0'.repeat(old.capability.length) }, 'decline')).rejects.toMatchObject({ code: 'QUEUE_CONFIRMATION_REQUIRED' });
    expect(f.refusals()).toMatchObject([{ cause: 'asked' }]);
    const b = repo.git('rev-parse', ref);
    expect(repo.git('ls-tree', '-r', '--name-only', b)).toBe('note.txt\nsrc/b/x.ts');
    await f.wait();
    const fresh = waiting(f);
    expect(fresh).toMatchObject({ state: 'awaiting-confirmation', ordinal: original.ordinal, request: original.request, candidate: { effectiveVersion: b }, verification: { phase: 'accepted' } });
    expect(repo.checked.size).toBe(3);
    expect(repo.checked.get(queueCommandIds(fresh).verificationRun)).toBe(fresh.candidate!.candidateVersion);
    expect(fresh.verification!.evidenceReceipt).not.toBe(original.verification!.evidenceReceipt);
    await expect(answer(f, old, 'allow')).rejects.toMatchObject({ code: 'QUEUE_CONFIRMATION_REQUIRED' });
    await expect(underPermit(f)).rejects.toMatchObject(held('refused'));
    const confirm = runtimeTargetQueueTerminal(f.call as never, async () => {});
    expect(await confirm({ schemaVersion: 1, scopeId: 's', commandId: original.request.commandId }, async card => {
      expect(card.items[0]).toMatchObject({ from: b, to: fresh.candidate!.candidateVersion }); return 'yes';
    })).toMatchObject({ settledPrefix: 1 });
    expect(repo.git('rev-parse', ref + '^')).toBe(b);
    expect(repo.git('ls-tree', '-r', '--name-only', ref)).toBe('note.txt\nsrc/a/x.ts\nsrc/b/x.ts');
    expect(f.moves).toEqual(['publish:b', 'adopt:b', 'publish:a', 'adopt:a']); expect(repo.checkout()).toEqual(before);
  });
  it('rebuilds a chained candidate alone, recovers its priority and still honors a withdrawal before publication', async () => {
    const f = await delivery(three), original = waiting(f), chained = f.ticket('b');
    expect(chained.candidate!.effectiveVersion).toBe(original.candidate!.candidateVersion);
    await open(f); await f.wait();
    const rows = f.queue.pending(16);
    f.app.reschedule(rows, rows[1]!, 'first', original.ownerInstance!, Date.now());
    const first = waiting(f);
    expect(first.request.identity.taskId).toBe('b');
    expect(first.candidate!.effectiveVersion).toBe(original.candidate!.effectiveVersion);
    expect(first.effectCommandIds).not.toEqual(chained.effectCommandIds);
    expect(f.queue.pending(1, first)[0]!.request.commandId).toBe(original.request.commandId);
    await f.restart();
    expect(waiting(f)).toMatchObject({ schedule: { role: 'first' }, ownerInstance: 'service-2' });
    expect(() => f.app.transition(first, { state: 'publishing', batchDigest: '9'.repeat(64) })).toThrow('QUEUE_CONFLICT');
    withdrawWorkPermit(f.audit, { scopeId: 's', runId: 'r', principal: person, policyRevision: 'p1', atMs: 110 });
    await expect(underPermit(f)).rejects.toMatchObject(held('withdrawn')); await f.wait();
    expect(f.front()).toBe('a'); nothingMoved(f);
  });
  it('does not pass an unmet predecessor, a held permit, or an earlier recorded answer', async () => {
    const f = await delivery({ tasks: [task('a'), task('b', 'small', 'small', [after('a')]), task('c', 'small', 'small', [after('b')])] });
    await open(f); await f.wait();
    expect(f.front()).toBe('a'); expect(f.ticket('b').schedule).toBeUndefined(); expect(f.ticket('c').schedule).toBeUndefined();
    const g = await delivery(three); g.state.paths = ['package.json'];
    const card = await open(g); await g.wait(); expect(g.front()).toBe('a'); nothingMoved(g);
    await answer(g, card, 'allow'); g.state.paths = null; await g.wait();
    expect(g.front()).toBe('a'); expect(g.ticket('b').schedule).toBeUndefined();
  });
  it('a restart during the independent check keeps the waiting prefix and only the current service can answer', async () => {
    const f = await delivery({ tasks: [task('a'), task('b')], later: 'b' }), card = await open(f);
    await f.wait(2);
    expect(f.ticket('b')).toMatchObject({ schedule: { role: 'probe' }, state: 'awaiting-confirmation' });
    expect(f.front()).toBe('a');
    await f.restart();
    await expect(answer(f, card, 'allow')).rejects.toMatchObject({ code: 'QUEUE_CONFIRMATION_REQUIRED' });
    expect(f.front()).toBe('a'); await f.wait();
    expect(f.front()).toBe('a'); expect(await f.move('b')).toMatchObject({ settledPrefix: 1 });
    await f.wait(); expect(f.front()).toBe('a'); expect(await personDelivers(f)).toMatchObject({ settledPrefix: 1 });
  });
  it('rolls back a failed promotion and refuses a stale prefix after another process starts publishing', async () => {
    const f = await delivery({ tasks: [task('a'), task('b')], later: 'b' }), old = waiting(f);
    await open(f);
    const schedule = f.queue.reschedule.bind(f.queue);
    const writer = vi.spyOn(f.queue, 'reschedule').mockImplementation((rows, replace, audit) => schedule(rows, replace, (store, row) => {
      audit(store, row); if (row.schedule?.role === 'first') throw new Error('lost audit');
    }));
    await f.wait(); await expect(f.move('b')).rejects.toThrow('lost audit'); writer.mockRestore();
    expect(waiting(f)).toEqual(old); expect(f.ticket('b').schedule?.role).toBe('probe');
    const snapshot = f.queue.pending(16);
    // A competing writer crashes with its transaction open, then commits the same publishing CAS on the next run.
    const publish = (commit: boolean) => execFileSync(process.execPath, ['--input-type=module', '-e', `
      import { DatabaseSync } from 'node:sqlite';
      const db = new DatabaseSync(process.argv[1]);
      db.exec('BEGIN IMMEDIATE');
      const n = db.prepare("UPDATE target_queue SET state='publishing', revision=revision+1, record=? WHERE command_id=? AND record=?")
        .run(...process.argv.slice(2));
      if (n.changes !== 1) throw new Error('lost race');
      if (${commit}) db.exec('COMMIT');
      process.exit(0);
    `, f.path, JSON.stringify({ ...old, revision: old.revision + 1, state: 'publishing', batchDigest: 'a'.repeat(64) }), old.request.commandId, JSON.stringify(old)]);
    publish(false); expect(f.queue.pending(16)).toEqual(snapshot);
    publish(true);
    expect(() => f.app.reschedule(snapshot, snapshot[1]!, 'first', old.ownerInstance!, Date.now())).toThrow('QUEUE_CONFLICT');
    await f.wait(); expect(waiting(f).state).toBe('publishing'); expect(f.moves).toEqual([]);
  });
  const change = (f: Delivery, taskId: string, action: 'dismiss' | 'restore') => f.audit.record(deliveryDismissalEvent({ scopeId: 's', principal: person, policyRevision: 'p1', runId: 'r', taskId, attemptId: `r-${taskId}`, action, atMs: Date.now() }));
  const setAside = (f: Delivery, taskId: string) => { change(f, taskId, 'dismiss'); refuseWorkPermitPart(f.audit, { scopeId: 's', runId: 'r', taskId, cause: 'set-aside', principal: person, policyRevision: 'p1', atMs: Date.now() }); };
  it.each(['the card', 'its second card', 'the part itself'] as const)('a no on %s takes the middle part out of the queue; the others arrive under the permit and it never does, also after a restart', async where => {
    const f = await delivery(three); expect(await underPermit(f)).toMatchObject({ settledPrefix: 1 }); await f.wait(); const middle = f.front(), last = ['a', 'b', 'c'].find(id => !f.moves.includes(`adopt:${id}`) && id !== middle)!, ticket = f.ticket(middle).request.commandId;
    if (where === 'the card') await no(f);
    else if (where === 'its second card') { const first = await open(f); await answer(f, first, 'allow'); await no(f, first.digest); }
    else expect(await ask(f, middle, 'no')).toEqual({ state: 'declined', dropped: true });
    expect((await inspect(f, ticket)).record.state).toBe('cancelled'); await f.restart(); await f.wait();
    expect(f.front()).toBe(last); expect(await underPermit(f)).toMatchObject({ settledPrefix: 1 }); await f.wait();
    expect(f.moves).not.toContain(`publish:${middle}`); expect(f.queue.pending(16)).toEqual([]); expect(await ask(f, middle, 'no')).toEqual({ state: 'declined', dropped: true }); // it is out: the surface may say so
    // The person's own new ticket asks again, and only their yes delivers it.
    const { delegation: _delegation, ...own } = f.queue.forRun('s', 'r', 16).find(row => row.request.commandId === ticket)!.request; void _delegation; await f.app.submit({ ...own, actor: { id: person.id, issuer: person.issuer, subject: person.subject }, commandId: 'mine', submittedAt: Date.now(), deadline: Date.now() + 600_000 }, person); await f.wait();
    await expect(underPermit(f)).rejects.toMatchObject(held('refused')); expect(await personDelivers(f)).toMatchObject({ items: [{ state: 'settled' }] }); expect(f.moves.at(-1)).toBe(`adopt:${middle}`);
  });
  // Attack review r2 (2026-12-26), P2-1.
  it('a no to a part whose ticket the no before it parked holds: the service makes no new ticket, also after a restart, and the part behind both arrives', async () => {
    const f = await delivery({ ...three, requeueMax: 3 }), order = f.queue.pending(16).map(row => row.request.identity.taskId) as [string, string, string];
    expect(await ask(f, order[0], 'no')).toEqual({ state: 'declined', dropped: true }); expect(f.ticket(order[1])).toMatchObject({ state: 'parked', reason: 'QUEUE_AHEAD_REMOVED', batchDigest: null });
    // Unlike a moved target, it adds no re-queue.
    expect(queueRequeueBound(f.ticket(order[1]), { requeueMax: 3, revalidations: 2 }, () => null)).toBe(3);
    expect(await ask(f, order[1], 'no')).toEqual({ state: 'declined', dropped: false });
    await f.wait(); await f.restart(); await f.wait(); expect(f.queue.pending(16).map(row => row.request.identity.taskId)).toEqual([order[2]]);
    expect(await underPermit(f)).toMatchObject({ settledPrefix: 1 }); expect(f.moves).toEqual([`publish:${order[2]}`, `adopt:${order[2]}`]);
  });
  // Walk f936cfc: whose tickets a no stops. A batch holds one actor's tickets, so a no to the service's ticket never stops one a person made behind it.
  it('a no stops the person\'s own tickets prepared on that part, says why and leaves them to the person; it never stops a person\'s ticket behind the service\'s', async () => {
    const f = await delivery(three), mine = async (taskId: string) => { const { delegation: _d, deliveryIntent: _i, ...own } = f.ticket(taskId).request; void _d; void _i;
      return f.app.submit({ ...own, actor: { id: person.id, issuer: person.issuer, subject: person.subject }, commandId: `mine-${taskId}`, submittedAt: Date.now(), deadline: Date.now() + 600_000 }, person); };
    const load = (id: string) => f.queue.load('s', id)!, order = f.queue.pending(16).map(row => row.request.identity.taskId) as [string, string, string];
    for (const taskId of [order[2], order[1]]) await ask(f, taskId, 'no'); await mine(order[1]); await f.wait();
    expect(f.ticket(order[0]).state).toBe('awaiting-confirmation'); expect(load(`mine-${order[1]}`).state).toBe('queued'); // behind the service's ticket, not prepared on it
    expect(await ask(f, order[0], 'no')).toEqual({ state: 'declined', dropped: true }); expect(load(`mine-${order[1]}`).state).toBe('queued');
    await mine(order[0]); await mine(order[2]); await f.wait(); const front = f.queue.pending(16)[0]!, behind = f.queue.pending(16).slice(1);
    expect(front.request.commandId).toBe(`mine-${order[1]}`); expect(behind.map(row => row.state)).toEqual(['awaiting-confirmation', 'awaiting-confirmation']);
    expect(await ask(f, order[1], 'no')).toEqual({ state: 'declined', dropped: true });
    for (const row of behind) expect((await f.call<{ record: object }>('inspectTargetQueue', { schemaVersion: 1, scopeId: 's', commandId: row.request.commandId })).record).toMatchObject({ state: 'parked', reason: 'QUEUE_AHEAD_REMOVED', nextAction: 'prepare-current', responsibility: 'human' });
    await f.wait(); expect(f.queue.pending(16)).toEqual([]); expect(f.moves).toEqual([]);
  });
  // CI 2026-12-26: the no is kept first and then waits for the target; a service turn already there reads it and takes the ticket out itself.
  it('a no whose ticket the service\'s own turn takes out first still says that it left the queue', async () => {
    const f = await delivery(three), first = f.front(); let said: Promise<object> | undefined;
    f.during.turn = async () => { said = ask(f, first, 'no'); await vi.waitFor(() => expect(f.refusals()).toContainEqual(expect.objectContaining({ taskId: first, cause: 'declined' }))); };
    await f.wait(); expect(said).toBeDefined(); expect(await said).toEqual({ state: 'declined', dropped: true }); expect(f.ticket(first).state).toBe('cancelled');
  });
  it('a no that was kept while its ticket could not be taken out holds: the next turn takes it out', async () => {
    const f = await delivery(three), first = f.front(), { commandId } = f.ticket(first).request; declineWorkPermitPart(f.audit, { scopeId: 's', runId: 'r', taskId: first, principal: person, policyRevision: 'p1', atMs: Date.now() });
    await f.wait(); expect((await inspect(f, commandId)).record.state).toBe('cancelled'); expect(f.front()).not.toBe(first);
  });
  // Owner decision 12 (2026-12-26).
  it('a part built on a declined or set-aside part\'s patch says so on its question and its exact card, says when it cannot be read, and nothing once that part was delivered', async () => {
    const f = await delivery({ tasks: [task('a'), task('b', 'small', 'small', [after('a')])], requeueMax: 3 }); expect(f.front()).toBe('a');
    const said = async (carries: unknown) => {
      const mark = (row: object) => (row as { carries?: unknown }).carries; expect(mark(await ask(f, 'b', 'person'))).toEqual(carries);
      const card = (operation: string, publishDigest?: string) => f.call<{ digest: string; items: object[] }>('challengeTargetQueue', { schemaVersion: 1, scopeId: 's', commandId: waiting(f).request.commandId, operation, ...(publishDigest ? { publishDigest } : {}) });
      const first = await card('publish'); for (const shown of [first, await card('adopt', first.digest)]) expect(shown.items.map(mark)).toEqual([carries]);
    };
    await ask(f, 'a', 'person'); await no(f); await f.wait(); expect(f.front()).toBe('b'); expect(f.refusals()).toMatchObject([{ cause: 'asked' }, { cause: 'declined', taskId: 'a' }]);
    await said([{ taskId: 'a', how: 'declined' }]);
    setAside(f, 'a'); await said([{ taskId: 'a', how: 'set-aside' }]); change(f, 'a', 'restore'); await said([{ taskId: 'a', how: 'declined' }]);
    const load = f.audit.load.bind(f.audit), broken = vi.spyOn(f.audit, 'load').mockImplementation((scope, id) => { const row = load(scope, id); if (row?.event.subject.kind === 'work-permit-refused' && row.event.subject.cause === 'declined') throw new Error('unreadable'); return row; });
    await said('unknown'); broken.mockRestore();
    f.state.tickets = rows => rows.map(row => row.request.identity.taskId === 'a' ? { ...row, state: 'settled', outcome: 'adopted' } as TargetQueueRecord : row); await said(undefined);
    f.state.tickets = rows => rows; const { permit: _permit, ...proposal } = f.runs.get('r')!.proposal!; void _permit; f.runs.set('r', { ...f.runs.get('r')!, proposal } as RunSnapshot); await said(undefined); // a job without a permit: today's card
  });
  it('owner 387: a part whose change a part delivered before it had put back never moves by itself; its question and exact card say so, with and without a permit', async () => {
    const back = [{ taskId: 'b', how: 'undone' as const }], f = await delivery({ tasks: [task('a'), task('b', 'small', 'small', [after('a')])] }); f.state.undone = { a: back };
    await expect(f.move('a')).rejects.toMatchObject({ code: 'WORK_PERMIT_HOLD', params: { reason: 'returns' } }); expect(f.moves).toEqual([]); expect(f.decisions()).toHaveLength(0);
    await expect(f.permit.checkOrder({ ...f.ticket('a').request.identity }, person, ref, 'p1')).rejects.toMatchObject({ params: { reason: 'returns' } });
    expect(await ask(f, 'a', 'person')).toMatchObject({ state: 'asked', reason: 'returns', carries: back });
    const card = () => f.call<{ items: { carries?: unknown }[] }>('challengeTargetQueue', { schemaVersion: 1, scopeId: 's', commandId: waiting(f).request.commandId, operation: 'publish' });
    expect((await card()).items.map(row => row.carries)).toEqual([back]);
    const { permit: _permit, ...plain } = f.runs.get('r')!.proposal!; void _permit; f.runs.set('r', { ...f.runs.get('r')!, proposal: plain } as RunSnapshot); expect((await card()).items.map(row => row.carries)).toEqual([back, undefined]); // one card for both parts
    f.state.undone = {}; expect((await card()).items.map(row => row.carries)).toEqual([undefined, undefined]);
  });
  it('owner 387: one card never holds a part together with a later one that was queued before it: delivering that one changes what this card must say', async () => {
    const f = await delivery({ on: false, tasks: [task('a'), task('b', 'small', 'small', [after('a')])] }); for (const n of [1, 0]) await f.call('enqueueTargetQueue', { schemaVersion: 1, commandId: `mine-${n}`, identity: f.runs.get('r')!.bindings[n]!.identity, target }); await f.wait();
    expect(f.front()).toBe('b'); const shown: number[] = [];
    f.state.tickets = rows => { f.state.undone = rows.some(row => row.request.identity.taskId === 'b' && row.state === 'settled') || f.moves.includes('publish:b') ? { a: [{ taskId: 'b', how: 'undone' }] } : {}; return rows; };
    const confirm = runtimeTargetQueueTerminal(f.call as never, async () => {});
    expect(await confirm({ schemaVersion: 1, scopeId: 's', commandId: waiting(f).request.commandId }, async view => { shown.push(view.items.length); return 'yes'; })).toMatchObject({ items: [{ state: 'settled' }] });
    expect(shown).toEqual([1, 1]); expect(f.moves).toEqual(['publish:b', 'adopt:b']);
  });
  // Owner decision 2026-12-27: only an explicit no is a No; a card that ran out or was closed sends nothing.
  it.each((['publish', 'adopt'] as const).flatMap(step => (['expired', 'closed', 'no'] as const).map(how => [step, how] as const)))('the %s card answered with "%s": only a no reaches the service, and what nobody answered is asked afresh and delivered', async (step, how) => {
    const f = await delivery({ tasks: [task('a'), task('b')], requeueMax: 3 }), { commandId } = waiting(f).request, sent: string[] = [], shown: string[] = [];
    const confirm = runtimeTargetQueueTerminal((async (operation: string, input: { answer?: string }) => { sent.push(input.answer ?? operation); return f.call(operation, input); }) as never, async () => {}), query = { schemaVersion: 1 as const, scopeId: 's', commandId };
    await expect(confirm(query, async view => view.operation === step ? how : 'yes')).rejects.toMatchObject({ code: how === 'no' ? 'DELIVERY_CONFIRMATION_DECLINED' : 'DELIVERY_CONFIRMATION_UNANSWERED' });
    expect(sent.filter(value => value === 'decline')).toHaveLength(how === 'no' ? 1 : 0); expect(sent).not.toContain('executeTargetQueue'); expect(f.moves).toEqual([]);
    await f.wait(); expect(f.refusals().map(row => (row as { cause: string }).cause)).toEqual(how === 'no' ? ['asked', 'declined'] : ['asked']);
    if (how === 'no') { expect(f.front()).toBe('b'); return; }
    if (step === 'publish') { expect(f.front()).toBe('a'); expect(await f.move('b')).toMatchObject({ settledPrefix: 1 }); await f.wait(); }
    expect(waiting(f)).toMatchObject({ state: 'awaiting-confirmation', request: { commandId } }); await expect(underPermit(f)).rejects.toMatchObject(held('refused'));
    expect(await confirm(query, async view => { shown.push(view.operation); return 'yes'; })).toMatchObject({ items: [{ state: 'settled' }] }); expect(shown).toEqual(['publish', 'adopt']); expect(f.moves).toEqual([...(step === 'publish' ? ['publish:b', 'adopt:b'] : []), 'publish:a', 'adopt:a']);
  });
  // Review REV-322 P1 (2026-12-26): what the card said about the refused parts is part of what the yes answers.
  const built = async () => { const f = await delivery({ tasks: [task('a'), task('b', 'small', 'small', [after('a')])], requeueMax: 3 }); await ask(f, 'a', 'person'); setAside(f, 'a'); await f.wait(); expect(f.front()).toBe('b'); return f; };
  const decline = (f: Delivery) => declineWorkPermitPart(f.audit, { scopeId: 's', runId: 'r', taskId: 'a', principal: person, policyRevision: 'p1', atMs: Date.now() });
  const unreadable = (f: Delivery) => { const load = f.audit.load.bind(f.audit); vi.spyOn(f.audit, 'load').mockImplementation((scope, id) => { const row = load(scope, id); if (row?.event.subject.kind === 'work-permit-refused' && row.event.subject.taskId === 'a') throw new Error('unreadable'); return row; }); };
  it.each([
    ['a no', (f: Delivery) => { change(f, 'a', 'restore'); decline(f); }, [{ taskId: 'a', how: 'declined' }]],
    ['a record that can no longer be read', unreadable, 'unknown'],
    ['a part brought back', (f: Delivery) => change(f, 'a', 'restore'), undefined],
  ] as const)('an open card does not cover %s that came after it was drawn: nothing moves and the current card asks again', async (_name, late, now) => {
    const f = await built(), shown: unknown[] = [], moved: number[] = [];
    try {
      const result = await runtimeTargetQueueTerminal(f.call as never, async () => {})({ schemaVersion: 1, scopeId: 's', commandId: waiting(f).request.commandId }, async view => {
        shown.push(view.items[0]!.carries); moved.push(f.moves.length); if (shown.length === 2) late(f); return 'yes'; });
      expect(shown).toEqual([[{ taskId: 'a', how: 'set-aside' }], [{ taskId: 'a', how: 'set-aside' }], now, now]); expect(moved).toEqual([0, 0, 0, 0]);
      expect(result).toMatchObject({ items: [{ state: 'settled' }] }); expect(f.moves).toEqual(['publish:b', 'adopt:b']);
    } finally { vi.restoreAllMocks(); }
  });
  it('the service reads it again itself right before each effect: a no between publishing and moving the branch leaves the branch where it was', async () => {
    const f = await built(), first = await open(f); await answer(f, first, 'allow'); const second = await open(f, first.digest); await answer(f, second, 'allow');
    f.during.publish = () => { change(f, 'a', 'restore'); decline(f); }; const { commandId } = waiting(f).request;
    expect(await f.call('executeTargetQueue', { schemaVersion: 1, scopeId: 's', commandId, publishDigest: first.digest, adoptDigest: second.digest })).toMatchObject({ settledPrefix: 0, items: [{ state: 'refused', reason: 'DELIVERY_CARD_CHANGED' }] });
    expect(f.moves).toEqual(['publish:b']);
  });
  it('a no given while the branch is checked, after the guard, still leaves the branch where it was', async () => {
    const f = await built(), first = await open(f); await answer(f, first, 'allow'); const second = await open(f, first.digest); await answer(f, second, 'allow'); f.during.target = () => { change(f, 'a', 'restore'); decline(f); };
    expect(await f.call('executeTargetQueue', { schemaVersion: 1, scopeId: 's', commandId: waiting(f).request.commandId, publishDigest: first.digest, adoptDigest: second.digest })).toMatchObject({ items: [{ state: 'refused', reason: 'DELIVERY_CARD_CHANGED' }] });
    expect(f.moves).toEqual(['publish:b']);
  });
  it('the queue\'s adoption hands that last read to the one place that moves the branch', async () => {
    const f = await delivery({ tasks: [task('a')] }), record = f.ticket('a'), asked: unknown[] = [], key = queueTicketCommandIds('s', record.request.commandId); let confirmation: EffectConfirmation | undefined;
    const adopt = vi.spyOn(WorkspaceAdoptionApplication.prototype, 'adopt').mockImplementation(async function (this: WorkspaceAdoptionApplication) { confirmation = (this as unknown as { confirmation: EffectConfirmation }).confirmation; throw new Error('seen'); });
    const effects = createWorkspaceQueueEffects({ allowedTargets: [ref] } as never, { store: { loadRun: async () => ({ graph: { tasks: [{ kind: 'verify' }] } }) }, delivery: () => ({}), adoption: () => ({}), sessions: async () => ({}), consent: async (...input: unknown[]) => { asked.push(input); } } as never);
    try { await expect(effects.adopt(record, '{}')).rejects.toThrow('seen'); } finally { adopt.mockRestore(); }
    const guard = await confirmation!.confirm({ operation: 'adopt-integration', scopeId: 's', commandId: key.adoption, resource: ref, from: record.candidate!.effectiveVersion, to: record.candidate!.candidateVersion } as never);
    asked.length = 0; await guard.last!(); expect(asked).toEqual([['adopt', true]]);
  });
  // Review REV-322 P2.
  it('a no to a part whose card named its re-attempt\'s ticket takes that ticket out, and says when none was taken out', async () => {
    const f = await delivery({ tasks: [task('a')] }), old = f.ticket('a'), retry = { ...old, request: { ...old.request, commandId: 'retry', identity: { ...old.request.identity, runId: 'r2' } } } as TargetQueueRecord, dropped: string[] = [];
    let open: TargetQueueRecord = retry, state: 'enqueued' | 'failed' = 'enqueued'; const settled = { ...old, state: 'settled', outcome: 'conflict-needs-reattempt' } as TargetQueueRecord;
    const permit = new WorkPermitApplication({ ...(f.permit as unknown as { ports: ConstructorParameters<typeof WorkPermitApplication>[0] }).ports, tickets: (_scope, runId) => runId === 'r2' ? [open] : [settled] });
    const queue = { target: async () => old.key, front: async () => undefined, preparing: () => false, reattempt: async () => ({ state, count: 1, bound: 1, cause: 'PATCH_BASE_ADVANCED' as const, runId: 'r2', commandId: 'retry' }),
      drop: async (record: TargetQueueRecord) => { if (record.state !== 'awaiting-confirmation') return 'none' as const; dropped.push(record.request.commandId); return 'dropped' as const; } };
    const say = (how: 'person' | 'no') => permit.ask({ scopeId: 's', runId: 'r', taskId: 'a', ask: how }, person as VerifiedPrincipal, 'p1', queue);
    expect(await say('person')).toMatchObject({ state: 'asked', commandId: 'retry' }); expect(await say('no')).toEqual({ state: 'declined', dropped: true }); expect(dropped).toEqual(['retry']);
    open = { ...retry, request: { ...retry.request, operation: 'rollback' } } as TargetQueueRecord; expect(await say('person')).toMatchObject({ state: 'asked', commandId: null }); // taking a part back has its own card
    state = 'failed';
    open = { ...retry, state: 'cancelled' } as TargetQueueRecord; expect(await say('no')).toEqual({ state: 'declined', dropped: true }); expect(await say('person')).toMatchObject({ state: 'asked', commandId: null }); state = 'enqueued'; // out already: its next card makes a new ticket
    open = { ...retry, state: 'expired' } as TargetQueueRecord; expect(await say('no')).toEqual({ state: 'declined', dropped: false });
    open = { ...retry, state: 'publishing' } as TargetQueueRecord; expect(await say('no')).toEqual({ state: 'delivering' }); expect(dropped).toEqual(['retry']);
  });
  it('a no to a part while its taking back waits names no ticket in the record', async () => {
    const f = await delivery({ tasks: [task('a')] }), old = f.ticket('a'), back = { ...old, request: { ...old.request, operation: 'rollback' } } as TargetQueueRecord; f.state.tickets = () => [back];
    await f.call('challengeTargetQueue', { schemaVersion: 1, scopeId: 's', runId: 'r', taskId: 'a', ask: 'no' }); expect(f.refusals().map(row => (row as { cause: string }).cause)).toContain('declined'); for (const row of f.refusals()) expect(row).not.toHaveProperty('commandId');
  });
  it('setting a part aside is not kept as a no: brought back, the part built on it carries nothing refused', async () => {
    const f = await delivery({ tasks: [task('a'), task('b', 'small', 'small', [after('a')])] }); setAside(f, 'a'); await ask(f, 'a', 'no'); expect(await ask(f, 'b', 'person')).toMatchObject({ carries: [{ how: 'set-aside' }] });
    change(f, 'a', 'restore'); expect(await ask(f, 'b', 'person')).not.toHaveProperty('carries');
  });
  it('one card names one part of a job with a permit, so its yes delivers no other, asked, declined or set aside', async () => {
    const f = await delivery(three); f.state.paths = ['package.json']; const [first, second, third] = f.queue.pending(16).map(row => row.request.identity.taskId) as [string, string, string]; expect(f.ticket(second).state).toBe('awaiting-confirmation');
    await ask(f, second, 'offer'); const shown = await f.call<{ items: unknown[] }>('challengeTargetQueue', { schemaVersion: 1, scopeId: 's', commandId: waiting(f).request.commandId, operation: 'publish' }); expect(shown.items).toHaveLength(1);
    setAside(f, second); expect(await personDelivers(f)).toMatchObject({ items: [{ state: 'settled' }] }); await f.wait(); expect(f.moves).toEqual([`publish:${first}`, `adopt:${first}`]);
    expect(f.front()).toBe(third); expect(await personDelivers(f)).toMatchObject({ items: [{ state: 'settled' }] }); await f.wait(); expect(f.queue.pending(16)).toEqual([]); expect(f.moves.join()).not.toContain(`:${second}`);
  });
  it('a job without a permit keeps its group card and its declined ticket, but a set-aside part does not go with the group, not even when set aside after the card was drawn', async () => {
    const plain = async () => { const f = await delivery(three), run = f.runs.get('r')!; f.runs.set('r', { ...run, proposal: { ...run.proposal!, permit: undefined } } as unknown as RunSnapshot); return f; };
    const names = async (f: Delivery) => (await f.call<{ items: unknown[] }>('challengeTargetQueue', { schemaVersion: 1, scopeId: 's', commandId: waiting(f).request.commandId, operation: 'publish' })).items.length;
    const f = await plain(), wanted = waiting(f).request.commandId; expect(await names(f)).toBe(3); await no(f); expect((await inspect(f, wanted)).record.state).toBe('awaiting-confirmation');
    const publish = await open(f); await answer(f, publish, 'allow'); const adopt = await open(f, publish.digest); await answer(f, adopt, 'allow'); const second = f.queue.pending(16)[1]!.request.identity.taskId; change(f, second, 'dismiss');
    await expect(f.call('executeTargetQueue', { schemaVersion: 1, scopeId: 's', commandId: wanted, publishDigest: publish.digest, adoptDigest: adopt.digest })).rejects.toMatchObject({ code: 'QUEUE_CONFLICT' }); expect(f.moves).toEqual([]); expect(await names(f)).toBe(1); change(f, second, 'restore'); expect(await names(f)).toBe(3);
  });
  it('a part set aside while its ticket waits leaves the queue on the next turn and gets no new ticket; a delivery that had started is not touched', async () => {
    const f = await delivery(three), aside = f.front(), ticket = f.ticket(aside).request.commandId; setAside(f, aside); await f.wait(); expect((await inspect(f, ticket)).record.state).toBe('cancelled'); await f.restart(); await f.wait();
    for (let left = 2; left; left--) { expect(await underPermit(f)).toMatchObject({ settledPrefix: 1 }); await f.wait(); } expect(f.moves).toHaveLength(4); expect(f.moves.join()).not.toContain(`:${aside}`); expect(f.queue.forRun('s', 'r', 16).filter(row => row.request.identity.taskId === aside)).toHaveLength(1);
    const late = await delivery({ tasks: [task('a')] }); let during: unknown; late.during.publish = async () => { during = await ask(late, 'a', 'no'); };
    expect(await underPermit(late)).toMatchObject({ settledPrefix: 1 }); expect(during).toEqual({ state: 'delivering' }); expect(late.moves).toEqual(['publish:a', 'adopt:a']);
  });
  it('a no or a question that meets the terminal\'s own permit request waits for its answer: a refused request is no started delivery', async () => {
    for (const how of ['no', 'offer'] as const) {
      const f = await delivery({ tasks: [task('a')] }); f.state.paths = ['package.json']; let go!: () => void; const gate = new Promise<void>(resolve => { go = resolve; }), real = f.permit.decide.bind(f.permit);
      vi.spyOn(f.permit, 'decide').mockImplementation(async (...args) => { await gate; return real(...args); });
      const request = underPermit(f).catch((error: unknown) => error); await new Promise(resolve => setTimeout(resolve, 20)); const said = ask(f, 'a', how); await new Promise(resolve => setTimeout(resolve, 20)); go();
      expect(await said).toMatchObject(how === 'no' ? { state: 'declined', dropped: true } : { state: 'asked', reason: 'sensitive' }); expect(await request).toMatchObject(held('sensitive')); expect(f.moves).toEqual([]);
    }
  });
  it('the person\'s card waits for the terminal\'s own permit request on the same branch instead of being refused as busy', async () => {
    const f = await delivery(three); f.state.paths = ['package.json']; let go!: () => void; const gate = new Promise<void>(resolve => { go = resolve; }), real = f.permit.decide.bind(f.permit);
    vi.spyOn(f.permit, 'decide').mockImplementationOnce(async (...args) => { await gate; return real(...args); });
    const request = underPermit(f).catch((error: unknown) => error); await new Promise(resolve => setTimeout(resolve, 20)); const card = personDelivers(f); await new Promise(resolve => setTimeout(resolve, 20)); go();
    expect(await request).toMatchObject(held('sensitive')); expect(await card).toMatchObject({ items: [{ state: 'settled' }] });
  });
  it('a part behind an unanswered card says whose answer it waits for, and moves after that answer', async () => {
    const f = await delivery(three), [first, second] = f.queue.pending(16).map(row => row.request.identity.taskId) as [string, string]; expect(await ask(f, second, 'offer')).toEqual({ state: 'delivering' }); // the permit still delivers the first
    await open(f); const after = { scopeId: 's', runId: 'r', taskId: first }; expect(await ask(f, second, 'offer')).toEqual({ state: 'delivering', after }); expect(f.refusals()).toHaveLength(1);
    expect(await ask(f, second, 'person')).toMatchObject({ state: 'asked', after }); expect(await ask(f, first, 'person')).not.toHaveProperty('after');
    expect(await personDelivers(f)).toMatchObject({ items: [{ state: 'settled' }] }); await f.wait();
    expect(await ask(f, 'c', 'offer')).toEqual({ state: 'delivering', after: { ...after, taskId: second } });
    expect(f.front()).toBe(second); expect(await f.move('c')).toMatchObject({ settledPrefix: 1 });
  });
  it('the card does not open when that record cannot be written, and the person is told; an unreadable record holds too', async () => {
    const f = await delivery({ tasks: [task('a')] }); f.state.failAudit = true; await expect(open(f)).rejects.toMatchObject({ code: 'QUEUE_ASK_NOT_RECORDED' }); expect(f.answered).not.toHaveBeenCalled();
    f.state.failAudit = false; expect(await underPermit(f)).toMatchObject({ settledPrefix: 1 }); // nobody was asked
    const blind = await delivery({ tasks: [task('a')] }), load = blind.audit.load.bind(blind.audit); vi.spyOn(blind.audit, 'load').mockImplementation((scope, id) => { if (id.startsWith('permit-refused')) throw new Error('unreadable'); return load(scope, id); });
    await expect(blind.move('a')).rejects.toMatchObject(held('unreadable')); nothingMoved(blind);
  });
  it('a conflict re-attempts a covered part at most as often as its card said', async () => {
    const f = await delivery({ tasks: [task('a')] }), run = f.runs.get('r')!, may = (done: number) => f.permit.coversReattempt(run, 'a', person, done);
    expect(run.proposal!.permit!.reattempts).toBe(1); expect([await may(0), await may(1)]).toEqual([true, false]); await open(f); expect(await may(0)).toBe(false);
  });
  it('listing and inspecting end nothing; a job without a permit gets no record', async () => {
    const f = await delivery({ tasks: [task('a')] }); await f.call('listTargetQueue', { schemaVersion: 1, scopeId: 's', after: null, limit: 8 }); await inspect(f, waiting(f).request.commandId);
    expect(f.refusals()).toEqual([]); expect(await underPermit(f)).toMatchObject({ settledPrefix: 1 });
    const plain = await delivery({ tasks: [task('a')] }); plain.runs.set('r', { ...plain.runs.get('r')!, proposal: { ...plain.runs.get('r')!.proposal!, permit: undefined } } as unknown as RunSnapshot);
    await open(plain); expect(plain.refusals()).toEqual([]);
  });

  const question = (f: Delivery, ask: 'person' | 'offer') => f.call<{ state: string; reason?: string | null; commandId?: string | null }>('challengeTargetQueue', { schemaVersion: 1, scopeId: 's', runId: 'r', taskId: 'a', ask });
  // PERMIT-R5, item 3: a delivery left open keeps its one ticket, in every terminal.
  const other: VerifiedPrincipal = { ...person, id: 'other', subject: 'other' };
  const enqueue = (f: Delivery, commandId: string, runId = 'r') => f.call<{ commandId: string }>('enqueueTargetQueue', { schemaVersion: 1, commandId, identity: f.runs.get(runId)!.bindings[0]!.identity, target });
  it.each([['without a permit', false], ['with a permit', true]] as const)('a delivery left open %s: the next terminal gets its ticket, two at once make one, another person gets neither the ticket nor its name', async (_name, on) => {
    const f = await delivery({ on, tasks: [task('a')] }); if (on) { await f.app.cancel(waiting(f), person); f.state.on = false; }
    const made = await Promise.all([enqueue(f, 'first'), enqueue(f, 'second')]), own = made[0]!.commandId; expect(made.map(view => view.commandId)).toEqual([own, own]); expect(f.queue.pending(16)).toHaveLength(1);
    await f.wait(); const records = f.refusals().length; expect(await question(f, 'person')).toMatchObject({ state: 'asked', commandId: own }); expect(await question(f, 'offer')).toMatchObject({ commandId: own }); expect(f.refusals()).toHaveLength(on ? records + 1 : 0);
    f.state.principal = other; expect(await question(f, 'person')).toMatchObject({ state: 'asked', commandId: null }); expect((await enqueue(f, 'theirs')).commandId).toBe('theirs'); f.state.principal = person;
    const run = f.runs.get('r')!; f.runs.set('r', { ...run, bindings: run.bindings.map(row => ({ ...row, identity: { ...row.identity, attemptId: 'r-a-2', generation: 2 } })) } as RunSnapshot);
    expect(await question(f, 'person')).toMatchObject({ commandId: null }); expect((await enqueue(f, 'again')).commandId).toBe('again'); // a new Attempt is its own delivery
    f.runs.set('r', run); await f.app.cancel(f.queue.load('s', own)!, person); expect(await question(f, 'person')).toMatchObject({ commandId: null }); expect((await enqueue(f, 'after')).commandId).toBe('after');
  });
  it('two open tickets of one delivery from before: the first stays, the other leaves before any effect and only when nothing stands on it; another person\'s stays', async () => {
    const f = await delivery({ on: false, tasks: [task('a')] }); await enqueue(f, 'first');
    const twin = (commandId: string, ordinal: number, actor: object = person) => f.db.prepare(`INSERT INTO target_queue SELECT scope_id,?1,target_key,?2,revision,state,json_set(record,'$.request.commandId',?1,'$.ordinal',CAST(?2 AS INTEGER),'$.request.actor.id',?3,'$.request.actor.subject',?3) FROM target_queue WHERE command_id='first'`).run(commandId, ordinal, (actor as { id: string }).id);
    twin('twin', 2); twin('theirs', 3, other); await f.wait();
    expect(f.queue.pending(16).map(row => row.request.commandId)).toEqual(['first', 'theirs']); expect(f.queue.load('s', 'twin')).toMatchObject({ state: 'cancelled' }); expect(f.moves).toEqual([]);
    expect(await personDelivers(f)).toMatchObject({ items: [{ commandId: 'first', state: 'settled' }] }); expect(f.moves).toEqual(['publish:a', 'adopt:a']);
  });
  // PERMIT-R5, item 4: what stands still until the person answers is named to them alone, and reading it changes nothing.
  const still = (f: Delivery) => f.call<{ waiting: object[] }>('challengeTargetQueue', { schemaVersion: 1, scopeId: 's', ask: 'waiting' });
  const counts = (f: Delivery) => [f.refusals().length, f.decisions().length, f.db.prepare('SELECT count(*) AS n FROM target_queue').get()?.n, f.db.prepare('SELECT count(*) AS n FROM target_queue_events').get()?.n];
  /** Job `r` without a permit, then job `r2` with three permitted parts. */
  const behind = async (first: boolean, limit = false, restored = false) => {
    const options: { on: boolean; tasks: ReturnType<typeof task>[] } = { on: false, tasks: [task('z')] }, f = await delivery(options); if (first) { await enqueue(f, 'mine'); await f.wait(); }
    options.on = true; const next = await f.start([task('a'), task('b'), task('c')], 'r2'); let { run } = next;
    if (limit) { // the same start, decided by a drawn limit without delivery terms instead of the person's own card
      const { request, revision, status, decision } = f.approvals.load('s', run.authority!.approval!.approvalId)!, { commandId, sessionId, channel, reason, decidedAt, commandDigest, idempotencyKeyHash } = decision!, { id, issuer, subject } = person;
      const drawn = drawStartPermit(f.audit, { scopeId: 's', principal: person, policyRevision: 'p1', atMs: 100, enabled: true, terms: { epoch: EPOCH, folders: { matcher: 1, paths: ['src'] }, workClasses: ['small'], registryDigest: workClassRegistryDigest(undefined), maxJobs: 1, maxJobsPerDay: 1, maxJobsAtOnce: 1, tasksPerJob: 3, timeZone: 'UTC', endsAt: 1_000_000 },
        policy: { schemaVersion: 1, revision: 'p1', grants: [{ id: 'approve', effect: 'allow', actions: 'all', scopes: ['s'], principals: 'all', resource: { kind: 'approval', ids: 'all' } }], restrictions: [] } as never });
      const started = { ...request, approvalId: `standing-permit:${drawn.permitId}:x` } as typeof request, requestDigest = approvalRequestDigest(started);
      f.state.loaded = sealApproval({ request: started, revision, status, decision: { schemaVersion: 5, commandId, sessionId, channel, reason, decidedAt, requestDigest, commandDigest, idempotencyKeyHash, decision: 'allow', basis: 'standing-permit', actor: { id: 'deckent', issuer: 'system', subject: 'standing-permit' },
        grantedBy: { id, issuer, subject }, permitId: drawn.permitId, permitDigest: drawn.digest } as never }, f.integrity); run = { ...run, authority: { ...run.authority!, approval: { ...run.authority!.approval!, approvalId: started.approvalId, requestDigest } } } as RunSnapshot;
    }
    if (restored) f.state.epoch = 'a'.repeat(64); f.runs.set('r2', f.done(run)); await f.wait(); return f;
  };
  it.each(['job-stopped', 'unreadable', 'grant-invalid', 'lease'] as const)('returns interrupted priority after restart (%s)', async reason => {
    const f = await behind(true), rows = f.queue.pending(16);
    // The previous service stopped between the priority write and the first effect.
    expect(f.front()).toBe('z'); f.app.reschedule(rows, rows[1]!, 'first', rows[0]!.ownerInstance!, Date.now());
    expect(f.front()).toBe('a');
    const run = f.runs.get('r2')!;
    if (reason === 'job-stopped') f.runs.set('r2', { ...run, cancelRequested: true } as RunSnapshot);
    if (reason === 'unreadable') f.state.size = 'throws';
    if (reason === 'grant-invalid') f.runs.set('r2', { ...run, proposal: { ...run.proposal!, permit: { ...run.proposal!.permit!, maxLines: 9999 } } } as RunSnapshot);
    await f.restart();
    if (reason === 'lease') {
      await f.permit.assert(waiting(f), person);
      const expires = waiting(f).leaseDeadline!, clock = vi.spyOn(Date, 'now').mockReturnValue(expires);
      try { await f.wait(1); } finally { clock.mockRestore(); }
    } else await expect(f.permit.assert(waiting(f), person)).rejects.toMatchObject(held(reason));
    await f.wait();
    expect(f.front()).toBe('z');
    expect(await personDelivers(f)).toMatchObject({ items: [{ commandId: 'mine', state: 'settled' }] });
    expect(f.moves).toEqual(['publish:z', 'adopt:z']);
  });
  it('keeps the original card usable without a terminal to start the permitted delivery', async () => {
    const f = await delivery({ tasks: [task('a'), task('b')], later: 'b' }), original = waiting(f);
    await open(f); f.state.terminal = ''; await f.wait();
    await expect(f.move('b')).rejects.toMatchObject({ code: 'QUEUE_AUTHORITY_REQUIRED' });
    f.state.terminal = 'tty';
    expect(waiting(f)).toEqual(original);
    expect(f.ticket('b')).toMatchObject({ state: 'awaiting-confirmation', schedule: { role: 'probe' } });
    expect(await personDelivers(f)).toMatchObject({ items: [{ commandId: original.request.commandId, state: 'settled' }] });
    expect(f.moves).toEqual(['publish:a', 'adopt:a']);
  });
  it('releases a promotion under the target lock if the decision cannot be sealed', async () => {
    const f = await behind(true);
    f.state.failAudit = true;
    await expect(f.move('a', 'r2')).rejects.toThrow('disk full');
    expect(f.front()).toBe('z'); expect(f.ticket('a', 'r2').schedule?.role).toBe('normal');
    expect(f.decisions()).toEqual([]); expect(f.moves).toEqual([]);
    f.state.failAudit = false; await f.wait();
    expect(await personDelivers(f)).toMatchObject({ items: [{ commandId: 'mine', state: 'settled' }] });
  });
  it('skips a persistent probe failure and delivers the next independent ticket', async () => {
    const f = await behind(true);
    f.preparation.canProbe = async row => { if (row.request.identity.taskId === 'b') throw new Error('unreadable patch'); return true; };
    expect(await f.move('a', 'r2')).toMatchObject({ settledPrefix: 1 }); await f.wait();
    expect(f.ticket('b', 'r2').state).toBe('queued');
    expect(await f.move('c', 'r2')).toMatchObject({ settledPrefix: 1 });
    expect(f.moves).toEqual(['publish:a', 'adopt:a', 'publish:c', 'adopt:c']);
  });
  it('checks the ticket revision on answer before the next turn invalidates the card', async () => {
    const f = await delivery(three), card = await open(f);
    await f.app.cancel(waiting(f), person);
    await expect(answer(f, card, 'allow')).rejects.toMatchObject({ code: 'QUEUE_CONFIRMATION_REQUIRED' });
    expect(f.answered).not.toHaveBeenCalled(); expect(f.moves).toEqual([]);
  });
  it('parks the passed queued ticket if the no on its original card cannot be recorded', async () => {
    const f = await behind(true), shown = await open(f);
    await f.move('a', 'r2');
    expect(f.ticket('z').state).toBe('queued');
    f.answered.mockRejectedValueOnce(new Error('disk full'));
    await expect(answer(f, shown, 'decline')).rejects.toThrow('disk full');
    expect(f.ticket('z')).toMatchObject({ state: 'parked', reason: 'WORK_PERMIT_HOLD' });
  });
  it('releases the answer lock before taking a declined ticket out under its own lock', async () => {
    const f = await delivery(three), first = waiting(f), turn = vi.fn(async () => {});
    const decline = f.permit.declined.bind(f.permit);
    vi.spyOn(f.permit, 'declined').mockImplementationOnce(async (...args) => {
      f.during.turn = turn;
      await f.service.tick();
      await decline(...args);
    });
    await no(f);
    expect(turn).toHaveBeenCalledOnce();
    expect(f.app.current(first).state).toBe('cancelled');
  }, 5000);
  it('keeps a live card for a no on every shown patch after a revision change, never for a yes', async () => {
    const f = await delivery(three), run = f.runs.get('r')!;
    f.runs.set('r', { ...run, proposal: { ...run.proposal!, permit: undefined } } as unknown as RunSnapshot);
    const shown = await open(f), rows = f.queue.pending(16);
    await f.app.cancel(rows[2]!, person);
    await f.service.tick();
    await expect(answer(f, shown, 'allow')).rejects.toMatchObject({ code: 'QUEUE_CONFIRMATION_REQUIRED' });
    f.answered.mockImplementationOnce(async (peer, digest, operation, value, batch) => {
      recordTargetBatchDecision(peer, digest, operation, value, { processStart: 'start', terminal: 'tty' },
        new SqliteAuditStore(f.db), f.integrity, 'p1', Date.now(), batch.items.map(item => f.queue.load(item.scopeId, item.commandId)!));
    });
    await expect(answer(f, shown, 'decline')).rejects.toMatchObject({ code: 'DELIVERY_CONFIRMATION_DECLINED' });
    await expect(answer(f, shown, 'decline')).rejects.toMatchObject({ code: 'QUEUE_CONFIRMATION_REQUIRED' });
    await f.restart();
    expect(f.audit.listRecentKind('s', 'target-batch-decision', 0, 10)).toMatchObject([{ event: { schemaVersion: 6, subject: {
      declinedParts: rows.map(({ key, request }) => ({ commandId: request.commandId, targetKey: key, outputDigest: request.outputDigest })) } } }]);
    expect(f.moves).toEqual([]);
  });
  it('refuses publication of a verified but non-head ticket inside the SQLite transaction', async () => {
    const f = await delivery(three), second = f.queue.pending(16)[1]!;
    expect(second.state).toBe('awaiting-confirmation');
    expect(() => f.app.transition(second, { state: 'publishing', batchDigest: '9'.repeat(64) })).toThrow('QUEUE_TARGET_BUSY');
    expect(f.app.current(second)).toEqual(second);
  });
  it('the oldest permitted parts pass a manual ticket up to its durable bound, then only its owner hears about it', async () => {
    const f = await behind(true);
    f.bounds.revalidations = 8; // More base retries never let a third part pass the same unanswered card.
    for (const next of ['a', 'b']) {
      expect(f.front()).toBe('z'); expect(f.ticket(next, 'r2').schedule?.role).toBe('probe'); expect(await f.move(next, 'r2')).toMatchObject({ settledPrefix: 1 }); await f.wait();
    }
    await f.restart(); await f.wait();
    expect(f.queue.pending(16).map(row => row.request.identity.taskId)).toEqual(['z', 'c']); expect(waiting(f).schedule?.passed).toBe(2);
    expect(f.ticket('c', 'r2').state).toBe('queued');
    const before = counts(f);
    expect((await still(f)).waiting).toEqual([{ scopeId: 's', runId: 'r', taskId: 'z', commandId: 'mine', reason: null }]); f.state.on = false; expect((await still(f)).waiting).toHaveLength(1); f.state.on = true; // the setting changes nothing here
    f.state.principal = other; expect((await still(f)).waiting).toEqual([]); f.state.principal = person; f.state.mcp = true; await expect(still(f)).rejects.toBeTruthy(); f.state.mcp = false; expect(counts(f)).toEqual(before);
    expect(await personDelivers(f)).toMatchObject({ items: [{ commandId: 'mine', state: 'settled' }] }); await f.wait(); expect((await still(f)).waiting).toEqual([]); expect(await f.move('c', 'r2')).toMatchObject({ settledPrefix: 1 }); // the permit was not used up by the reading
  });
  it('ready parts of a job whose start limit covers no delivery have no ticket: the drawer, and nobody else, hears why until they answer', async () => {
    const f = await behind(false, true), ready = (taskId: string) => ({ scopeId: 's', runId: 'r2', taskId, commandId: null, reason: 'limit' }), before = counts(f); expect(f.queue.pending(16)).toEqual([]);
    expect((await still(f)).waiting).toEqual(['a', 'b', 'c'].map(ready)); f.state.principal = other; expect((await still(f)).waiting).toEqual([]); expect(await f.permit.active(f.runs.get('r2')!, other)).toBe('grant-invalid'); f.state.principal = person; expect(counts(f)).toEqual(before); const load = f.audit.load.bind(f.audit), fails = (error: Error) => vi.spyOn(f.audit, 'load').mockImplementation((scope, id) => { if (id.startsWith('permit-granted:')) throw error; return load(scope, id); }), blind = fails(new Error('busy')); await expect(f.call('challengeTargetQueue', { schemaVersion: 1, scopeId: 's', runId: 'r2', taskId: 'a', ask: 'offer' })).rejects.toMatchObject(held('unreadable')); blind.mockRestore(); expect(counts(f)).toEqual(before); /* a limit unread for a moment ends nothing; a forged one grants nothing */ const forged = fails(new AuditError('AUDIT_INTEGRITY')); expect(await f.permit.active(f.runs.get('r2')!, person)).toBe('grant-invalid'); forged.mockRestore();
    expect(await f.call('challengeTargetQueue', { schemaVersion: 1, scopeId: 's', runId: 'r2', taskId: 'a', ask: 'person' })).toEqual({ state: 'asked', reason: 'limit', commandId: null, targetKey: targetQueueKey(f.state.binding) }); // the card the person opens says it too
    expect((await still(f)).waiting).toHaveLength(3); await f.call('challengeTargetQueue', { schemaVersion: 1, scopeId: 's', runId: 'r2', taskId: 'a', ask: 'no' }); expect((await still(f)).waiting).toEqual(['b', 'c'].map(ready)); // an opened card is no answer, a no is
  });
  it('ready parts of a job permitted before a restore have no ticket: the person who gave the permit, and nobody else, hears why', async () => {
    const f = await behind(false, false, true), before = counts(f); expect(f.queue.pending(16)).toEqual([]);
    expect((await still(f)).waiting).toEqual(['a', 'b', 'c'].map(taskId => ({ scopeId: 's', runId: 'r2', taskId, commandId: null, reason: 'restored' })));
    f.state.principal = other; expect((await still(f)).waiting).toEqual([]); expect(counts(f)).toEqual(before);
  });
  it.each([['cancelled', { cancelRequested: true }], ['on hold', { state: { kind: 'parked', reason: 'operator-hold', note: 'wait', since: 1, deadline: 2 } }]])('a job permitted before a restore that is %s names nothing to anybody and delivers nothing', async (_why, stopped) => {
    const f = await behind(false, false, true); f.runs.set('r2', { ...f.runs.get('r2')!, ...stopped } as unknown as RunSnapshot); expect(await f.permit.active(f.runs.get('r2')!, person)).toBe('job-stopped'); expect((await still(f)).waiting).toEqual([]);
    const g = await delivery(), next = g.front(); g.state.epoch = 'a'.repeat(64); g.runs.set('r', { ...g.runs.get('r')!, ...stopped } as unknown as RunSnapshot); await expect(g.move(next)).rejects.toMatchObject(held('job-stopped')); nothingMoved(g); expect((await still(g)).waiting).toEqual([]);
  });
  it('a ticket that stopped after its permit had ended is its person\'s: the part is named with the reason, the view does not say to wait for the service, and a held job stays silent', async () => {
    const f = await delivery({ requeueMax: 3 }), tickets = ['a', 'b', 'c'].map(taskId => f.ticket(taskId).request.commandId), epoch = f.state.epoch, steps = async () => Promise.all(tickets.map(async id => { const { state, nextAction, responsibility } = (await inspect(f, id)).record; return [state, nextAction, responsibility]; }));
    f.state.epoch = 'a'.repeat(64); await f.restart(); await f.wait(); expect(f.queue.pending(16)).toEqual([]); const before = counts(f); // a restart parks what waited, and nothing queues it again
    expect((await still(f)).waiting).toEqual(['a', 'b', 'c'].map(taskId => ({ scopeId: 's', runId: 'r', taskId, commandId: null, reason: 'restored' }))); expect(await steps()).toEqual(tickets.map(() => ['parked', 'prepare-current', 'human']));
    f.state.principal = other; expect((await still(f)).waiting).toEqual([]); f.state.principal = person; expect(counts(f)).toEqual(before); expect(f.moves).toEqual([]);
    const run = f.runs.get('r')!; f.runs.set('r', { ...run, cancelRequested: true } as RunSnapshot); expect((await still(f)).waiting).toEqual([]); f.runs.set('r', run);
    await f.call('enqueueTargetQueue', { schemaVersion: 1, commandId: 'mine', identity: run.bindings[0]!.identity, target }); await f.wait(); expect((await still(f)).waiting.map(part => (part as { taskId: string }).taskId)).toEqual(['b', 'c']); // the person's own ticket is there now
    f.state.epoch = epoch; expect(await steps()).toEqual(tickets.map(() => ['parked', 'wait-service', 'service'])); // while the permit holds the service makes them again
  });
  it('a card that would open by itself: none while the permit delivers the part; otherwise the question is recorded before its reason and ticket are given', async () => {
    const f = await delivery({ tasks: [task('a')] }); expect(await question(f, 'offer')).toEqual({ state: 'delivering' }); expect(f.refusals()).toEqual([]);
    expect(await underPermit(f)).toMatchObject({ settledPrefix: 1 }); expect([await question(f, 'offer'), await question(f, 'person')]).toEqual([{ state: 'delivered' }, { state: 'delivered' }]); expect(f.refusals()).toEqual([]);
    const s = await delivery({ tasks: [task('a')] }); s.state.paths = ['package.json']; s.state.failAudit = true; await expect(question(s, 'offer')).rejects.toBeTruthy(); expect(s.refusals()).toEqual([]);
    s.state.failAudit = false; expect(await question(s, 'offer')).toEqual({ state: 'asked', reason: 'sensitive', commandId: waiting(s).request.commandId }); expect(s.refusals()).toMatchObject([{ taskId: 'a', cause: 'asked' }]);
    s.state.paths = undefined; await expect(underPermit(s)).rejects.toMatchObject(held('refused')); nothingMoved(s);
  });
  it.each(['throws', 'null'] as const)('a card that would open by itself: a summary that cannot be read (%s) records nothing and the permit delivers once it can; the person\'s own question still ends it', async size => {
    const f = await delivery({ tasks: [task('a')] }), { size: whole } = f.state; f.state.size = size; await expect(question(f, 'offer')).rejects.toMatchObject(held('unreadable')); expect(f.refusals()).toEqual([]); nothingMoved(f); f.state.size = whole; expect(await question(f, 'offer')).toEqual({ state: 'delivering' }); expect(await underPermit(f)).toMatchObject({ settledPrefix: 1 });
    const own = await delivery({ tasks: [task('a')] }); own.state.size = size; expect(await question(own, 'person')).toMatchObject({ state: 'asked', reason: 'unreadable' }); expect(own.refusals()).toMatchObject([{ cause: 'asked' }]);
  });
  it('the person\'s own question ends the permit for the part, unless its delivery has already started', async () => {
    const f = await delivery({ tasks: [task('a')] }); expect(await question(f, 'person')).toMatchObject({ state: 'asked', reason: null }); await expect(underPermit(f)).rejects.toMatchObject(held('refused')); nothingMoved(f);
    const late = await delivery({ tasks: [task('a')] }); let during: unknown; late.during.publish = async () => { during = await question(late, 'person'); };
    expect(await underPermit(late)).toMatchObject({ settledPrefix: 1 }); expect(during).toEqual({ state: 'delivering' }); expect(late.refusals()).toEqual([]); expect(late.moves).toEqual(['publish:a', 'adopt:a']);
  });
  it('the plan card names every part of a two-part job, keeps every limit and counts the places the person added', async () => {
    const paths = (id: string) => Array.from({ length: 4 }, (_row, n) => `src/${id}/module-${n}/file.ts`), tasks = ['a', 'b'].map(id => { const row = task(id, 'small', 'small', [], paths(id)); return { ...row, workInput: { ...row.workInput, title: `Part ${id} ${'with a long title '.repeat(4)}`.trim() } }; });
    const j = await job({ tasks, ask: Array.from({ length: 57 }, (_row, n) => `private-${n}/**`) }), { summary } = j.started.card!.request;
    for (const text of ['Part a with', 'Part b with', '10 files', '300 lines', 'dogfood/adopted', '2 of 2', 'terminal is open', 'patterns: 57', 'deckent permit withdraw --run r', ...paths('a'), ...paths('b')]) expect(summary).toContain(text);
    expect((await job({ tasks: [task('a')] })).started.card!.request.summary).not.toContain('patterns:');
    const many = await job({ tasks: ['c', 'd', 'e', 'f', 'g'].map(id => { const row = task(id, 'small', 'small', [], [`src/${id}/module/component-file-${id}.ts`]); return { ...row, workInput: { ...row.workInput, title: `Part ${id} ${'with a long title '.repeat(9)}`.trim() } }; }) }), full = many.started.card!.request.summary;
    for (const text of ['Part c', 'Part d', 'Part e', 'Part f', 'Part g', '10 files', '300 lines', '5 of 5', 'src/g/module/component-file-g.ts', 'terminal is open', 'deckent permit withdraw --run r']) expect(full).toContain(text);
  });

  // SEC-003: the person sees every place the yes covers, whole.
  it('SEC-003: the card shows every covered path in full; when it cannot, there is no permit and one line says why', async () => {
    const paths = Array.from({ length: 10 }, (_row, n) => `src/a/${n}/file.ts`), long = `src/a/${'d'.repeat(100)}/file.ts`, shown = await delivery({ tasks: [task('a', 'small', 'small', [], paths), task('b', 'small', 'small', [], [long])] });
    for (const path of [...paths, long]) expect(shown.started.card!.request.summary).toContain(path);
    for (const hidden of [Array.from({ length: 13 }, (_row, n) => `src/a/${n}.ts`), [`src/${'d'.repeat(250)}/x.ts`], ['src/a\u200b/x.ts']]) {
      const j = await job({ tasks: [task('a', 'small', 'small', [], hidden)] }), said = 'No delivery permit: not every covered path fits on this card';
      expect(j.started.run.proposal!.permit, hidden[0]).toBeUndefined(); expect(j.started.first.proposal.binding).toMatchObject({ permitOmitted: 'paths' });
      expect(j.started.card?.request.summary ?? said).toContain(said);
    }
  });

  it('SEC-004: a job on hold delivers nothing under its permit', async () => {
    const f = await delivery(), next = f.front(), state = f.runs.get('r')!.state;
    for (const parked of [{ kind: 'parked', reason: 'operator-hold', note: 'wait', since: 1, deadline: 2 }, { kind: 'parked', reason: 'quota', operatorHold: { schemaVersion: 1, note: 'wait' }, since: 1, deadline: 2 }]) {
      f.runs.set('r', { ...f.runs.get('r')!, state: parked } as unknown as RunSnapshot); await expect(f.move(next)).rejects.toMatchObject(held('job-stopped')); nothingMoved(f);
    }
    f.runs.set('r', { ...f.runs.get('r')!, state } as RunSnapshot); expect(await f.move(next)).toMatchObject({ settledPrefix: 1 });
  });
  const own = { schemaVersion: 2, revision: 'kinds', classes: [], bindings: [{ kind: 'claude-coding', classId: 'feature' }] } as const;
  const gapInput = (tasks: readonly ReturnType<typeof task>[], over: object = {}) => ({ setting: { schemaVersion: 1 as const, enabled: true, validityMs: 60_000 }, targetRef: ref as string | null, graph: proposal(tasks).graph,
    binding: { schemaVersion: 1, proposalId: 'p', digest: 'a'.repeat(64), budgetCeiling: null, requiredPermissions: [], admission: { budgetSemantics: 'not-metered' } } as never, registry: undefined, ...over });
  it('an AI label never widens a permit: a kind bound to feature needs feature, and an unbound one gets none', () => {
    const labelled = [task('a', 'small', 'claude-coding')], permit = (over: object) => composeRunWorkPermit({ epoch: EPOCH, ...gapInput(labelled, over), runId: 'r', reattempts: 1, now: 1 });
    expect(permit({})).toBeNull(); expect(permitGaps(gapInput(labelled))!.parts).toEqual([{ taskId: 'a', reason: 'kind', kind: 'claude-coding' }]);
    expect(permit({ registry: own })).toBeNull();
    expect(permitGaps(gapInput(labelled, { registry: own }))!.parts).toEqual([{ taskId: 'a', reason: 'class', kind: 'claude-coding', label: 'small', bound: 'feature' }]);
    const both = { setting: { schemaVersion: 1 as const, enabled: true, validityMs: 60_000, coveredClasses: 'small-and-feature' as const }, registry: own };
    expect(permit(both)).toMatchObject({ tasks: ['a'], workClasses: ['small'], requiredClasses: ['small', 'feature'] });
    // The card of a covered part names the class the kind is registered for beside the label.
    expect(permitLines({ graph: gapInput(labelled).graph, runId: 'r', permit: permit(both) as never }, false, 'en')[0]).toContain('small (task kind: feature)');
  });
  it('names one reason per part and one for the job, in both languages, each with a next step', () => {
    const none = { ...task('d'), workInput: { ...task('d').workInput, scope: { paths: [] } } };
    const mixed = [task('a'), task('b', 'small', 'claude-coding'), task('c', 'feature'), none, task('e', 'small', 'small', [after('c')]), task('f', 'design')], graph = gapInput(mixed).graph;
    const gaps = permitGaps(gapInput(mixed))!;
    expect(gaps.job).toBeNull(); expect(gaps.parts.map(row => [row.taskId, row.reason])).toEqual([['b', 'kind'], ['c', 'class'], ['d', 'paths'], ['e', 'predecessor'], ['f', 'class']]);
    const en = permitGapLines(gaps, graph, false, 'en').join('\n'), tr = permitGapLines(gaps, graph, false, 'tr').join('\n');
    for (const text of [en, tr]) for (const word of ['claude-coding', 'deckent coding template --kind claude-coding --work-class feature', 'deckent config set execution.adoption.workPermit.coveredClasses', 'design', 'Part b']) expect(text).toContain(word);
    expect(en).toContain('has no registered work class'); expect(tr).toContain('kayıtlı iş sınıfı yok');
    expect(permitGapLines(gaps, graph, true, 'en')).toHaveLength(1);
    expect(permitGapLines({ ...gaps, coding: ['coding'] }, graph, false, 'en').join('\n')).not.toContain('coding template'); // Not a kind that command can bind.
    expect(permitGaps(gapInput(mixed, { targetRef: null }))).toMatchObject({ job: 'target' });
    expect(permitGaps(gapInput(mixed, { binding: { admission: { budgetSemantics: 'admission-check-only' } } }))).toMatchObject({ job: 'metered' });
    expect(permitGaps(gapInput(mixed, { setting: { schemaVersion: 1, enabled: false, validityMs: 60_000 } }))).toBeNull(); expect(permitGaps(gapInput(mixed, { setting: undefined }))).toBeNull();
  });
  it('lists every task kind as covered, outside or without a class', () => {
    expect(permitKinds({ schemaVersion: 1, enabled: true, validityMs: 60_000 }, undefined, ['small', 'coding', 'claude-coding'])).toEqual([
      { kind: 'small', classId: 'small', state: 'covered' }, { kind: 'coding', classId: 'feature', state: 'outside' }, { kind: 'claude-coding', classId: null, state: 'unbound' }]);
  });
  it('SEC-005: a small label on a task kind bound to a class the setting does not cover gives no permit', async () => {
    const parts = [task('a', 'small', 'coding'), task('b', 'small', 'architecture'), task('c')], tasks = async (feature: boolean) => (await job({ tasks: parts, feature })).started.run.proposal!.permit!.tasks;
    expect(await tasks(false)).toEqual(['c']); expect(await tasks(true)).toEqual(['a', 'c']);
  });
  it('SEC-007: the changed bytes of one part have an upper limit, sealed and shown on the card', async () => {
    const f = await delivery({ tasks: [task('a')] }), { maxBytes } = f.started.run.proposal!.permit! as unknown as { maxBytes: number }; expect(f.started.card!.request.summary).toContain(`${maxBytes.toLocaleString('en')} bytes`);
    f.state.bytes = maxBytes + 1; await expect(f.move('a')).rejects.toMatchObject(held('size')); nothingMoved(f);
    f.state.bytes = maxBytes; expect(await f.move('a')).toMatchObject({ settledPrefix: 1 });
  });

  it('SEC-008: the queue says that the system delivered it with your permit, and never says so for a delivery your card answered', async () => {
    const f = await delivery({ tasks: [task('a')] }), inspect = async () => (await f.call<{ record: TargetQueueView }>('inspectTargetQueue', { schemaVersion: 1, scopeId: 's', commandId: f.ticket('a').request.commandId })).record;
    expect((await inspect()).delegation).not.toHaveProperty('permit'); await f.move('a');
    const view = await inspect(); expect(view.delegation).toMatchObject({ permit: true, runId: 'r' });
    expect(renderQueueStatus(view, 'tr')).toContain('sizin izninizle, sistem'); expect(renderQueueStatus(view, 'en')).toContain('with your permit, by the system');
    // The decision was sealed, the move stopped before its effect, then the person's cards delivered it: theirs, however many decisions came later.
    const own = await delivery({ tasks: [task('a')] }), wanted = own.ticket('a').request.commandId; await own.permit.decide(own.ticket('a'), person, 'p1'); await personDelivers(own);
    expect(own.decisions()).toHaveLength(1); expect(own.ticket('a').state).toBe('settled'); expect((await own.call<{ record: TargetQueueView }>('inspectTargetQueue', { schemaVersion: 1, scopeId: 's', commandId: wanted })).record.delegation).not.toHaveProperty('permit');
  });

  // The class is the plan author's own label (often an AI), so places that can change what runs or who may do what ask whatever the label or the plan says.
  const patch = (...rows: readonly (readonly [string, string | null, string | null, ('100755' | '100644')?])[]) => workspacePatchChangeFacts({ changes: rows.map(([path, before, now, mode = '100644']) => ({ path,
    before: before === null ? null : { mode: '100644', text: before, digest: 'x' }, after: now === null ? null : { mode, text: now, digest: 'y' } })) } as never, { status: 'in-scope', declared: [], outOfScope: [] } as never).paths;
  it.each([['named in the plan', patch(['package.json', 'a', 'b'])], ['in a subfolder', patch(['apps/web/package.json', 'a', 'b'])], ['deleted', patch(['apps/web/package-lock.json', 'a', null])], ['mode only', patch(['tools/run.sh', 'a', 'a', '100755'])],
    ['renamed away', patch(['ci-old.yml', null, 'a'], ['.github/workflows/ci.yml', 'a', null])], ['renamed into place', patch(['notes.txt', 'a', null], ['.husky/pre-commit', null, 'a'])], ['other letter case', patch(['Apps/PACKAGE.JSON', 'a', 'b'])],
    ['an agent instruction', patch(['docs/agents.md', 'a', 'b'])], ['a permission source', patch(['src/engine/core/runs/internal/Authority.ts', 'a', 'b'])]] as const)('a sensitive place asks although the class is small and the plan names it: %s', async (_name, paths) => {
    const f = await delivery({ tasks: [task('a', 'small', 'small', [], ['**', 'package.json'])] }); f.state.paths = ['src/a/x.ts', ...paths];
    expect(f.started.run.proposal!.permit!.tasks).toEqual(['a']); expect(f.started.card!.request.summary).toContain('These still ask:');
    await expect(f.move('a')).rejects.toMatchObject(held('sensitive')); nothingMoved(f); f.state.paths = ['src/a/x.ts']; expect(await f.move('a')).toMatchObject({ settledPrefix: 1 });
  });
  // Every kind of place the card names is one the registry really catches, in both languages and in the short line beside sealed packages.
  it.each(['en', 'tr'] as const)('the card promises no place the list does not hold (%s)', locale => {
    const proof: Readonly<Record<string, string>> = { packages: 'web/package.json', package: 'web/package.json', paket: 'web/package.json', build: 'Makefile', derleme: 'Makefile', script: 'tools/run.sh', betik: 'tools/run.sh', 'ci files': 'ci/x.yml', ci: 'ci/x.yml', 'ci dosyaları': 'ci/x.yml',
      'git files': '.gitattributes', 'git dosyaları': '.gitattributes', hooks: '.husky/x', hook: '.husky/x', kancalar: '.husky/x', kanca: '.husky/x', 'agent instructions': 'AGENTS.md', agent: 'AGENTS.md', 'ajan talimatları': 'AGENTS.md', ajan: 'AGENTS.md', '.deckent': '.deckent/config.json',
      keys: 'a/server.key', anahtar: 'a/server.key', secrets: 'src/secret-store.ts', secret: 'src/secret-store.ts', 'sır': 'src/secret-store.ts', 'sign-in': 'src/login.ts', 'giriş': 'src/login.ts', encryption: 'src/crypto.ts', 'şifreleme': 'src/crypto.ts',
      policy: 'src/policy.ts', politika: 'src/policy.ts', approval: 'src/approval.ts', onay: 'src/approval.ts', permission: 'src/permission.ts', izin: 'src/permission.ts', identity: 'src/identity.ts', kimlik: 'src/identity.ts', delivery: 'src/delivery.ts', teslim: 'src/delivery.ts',
      sandbox: 'src/sandbox.ts', 'kum havuzu': 'src/sandbox.ts', audit: 'src/audit.ts', denetim: 'src/audit.ts' };
    const card = { graph: { tasks: [task('a')] } as never, runId: 'r', permit: { schemaVersion: 1, kind: 'target-queue', target: { kind: 'git-ref', id: 'refs/heads/x' }, tasks: ['a'], workClasses: ['small'], requiredClasses: ['small'], maxFiles: 1, maxLines: 1, maxBytes: 1, rule: { id: 'r', version: 1, digest: 'd' }, expiresAt: 1 } as never };
    // The promise is about the workers; the recovery decision deckent makes for a lost one may still be a paid call.
    expect(permitLines(card, false, locale)).toContain(locale === 'en' ? 'No worker is pay-per-use; a recovery decision may be paid from the scope budget. Subscription extras excluded.'
      : 'Ücretli API işçisi yok; kurtarma kararı kapsam bütçesinden ödenebilir. Abonelik aşımı hariç.');
    const whole = /^(?:These still ask|Şunlar yine sorulur): (.+?)\. (?:File|Dosya)/u.exec(permitLines(card, false, locale)[2]!)![1]!, brief = /\. ([^.]+?) (?:files still ask|dosyaları yine sorulur)/u.exec(permitLines(card, true, locale)[0]!)![1]!;
    for (const list of [whole, brief]) { const nouns = list.toLocaleLowerCase('en').split(/, | and | ve /u); expect(nouns.length).toBeGreaterThan(5);
      for (const noun of nouns) { expect(proof[noun], noun).toBeDefined(); expect(sensitivePaths([proof[noun]!]), noun).toHaveLength(1); } }
  });
  it('the architecture and dependency rules at the root of the work target always ask, a file of the same name below it does not, and a permit given under the list without them asks again', async () => {
    const f = await delivery({ tasks: [task('a')] });
    for (const path of ['arch.json', 'dependencies.json']) { f.state.paths = [path]; await expect(f.move('a'), path).rejects.toMatchObject(held('sensitive')); }
    nothingMoved(f); expect(sensitivePaths(['src/a/arch.json', 'src/a/dependencies.json'])).toEqual([]);
    // The rule digest of revision permit-sensitive-paths-2026-12-26, as permits given before this list carry it.
    const old = await delivery({ tasks: [task('a')], ruleDigest: '849285569aa6e3a865ce7080dd1db596155edd10abd937a25812685313c60745' }); await expect(old.move('a')).rejects.toMatchObject(held('rule-changed')); nothingMoved(old);
  });
  it('the setting only adds sensitive places; changing them, like the shipped list, ends an already given permit', async () => {
    const f = await delivery({ tasks: [task('a')], ask: ['Pricing/**'] }), digest = f.started.run.proposal!.permit!.rule.digest; f.state.paths = ['pricing/table.ts']; await expect(f.move('a')).rejects.toMatchObject(held('sensitive'));
    f.state.paths = ['package.json']; await expect(f.move('a')).rejects.toMatchObject(held('sensitive')); f.state.paths = ['src/a/x.ts'];
    for (const ask of [[], ['Pricing/**', 'other/**']]) { f.state.ask = ask; await expect(f.move('a')).rejects.toMatchObject(held('rule-changed')); } nothingMoved(f);
    f.state.ask = ['Pricing/**']; expect(await f.move('a')).toMatchObject({ settledPrefix: 1 }); expect((await job({ tasks: [task('a')] })).started.run.proposal!.permit!.rule.digest).not.toBe(digest);
    for (const pattern of WORKSPACE_WRITE_APPROVAL_FLOOR) expect(sensitivePaths([pattern.replaceAll('**/', 'x/').replaceAll('**', 'y/z')]), pattern).toHaveLength(1); // never narrower than what a file tool must ask for
    const authority = ['src/adapters/core/shell-sandbox-bwrap/internal/arguments.ts', 'src/adapters/core/host-shell/native/shell_sandbox.c', 'src/composition/core/execution/internal/worker-floor.ts', 'src/adapters/core/workspace-write/internal/floor.ts',
      'src/adapters/core/native-cli-headless/internal/login.ts', 'src/adapters/core/backup-store/internal/crypto.ts', 'src/engine/core/effect/internal/batch-confirmation.ts', 'src/adapters/core/git-patch/internal/queue-target.ts',
      'assets/delivery-summary/risk.json', 'assets/delivery-summary/autonomy-1.json'];
    expect(sensitivePaths(authority)).toEqual(authority);
    // Ordinary work in any layer stays free, in this product and in a customer's.
    expect(sensitivePaths(['src/adapters/core/monitor-ledger/internal/run-page.ts', 'src/surfaces/core/cli-admin/internal/backup.ts', 'src/engine/core/memory/index.ts', 'src/app/core/config/theme.ts', 'src/adapters/orders.ts', 'src/a/x.ts', 'README.md', 'src/hooks/useThing.ts', 'lib/package.ts'])).toEqual([]);
  });
});


describe('one delivery sentence at the witnessed queue', () => {
  const peer = { pid: 42, uid: 1000 };
  it('accepts only the entire direct order, with any identifier supplied by the person', () => {
    for (const words of ['işleri teslim al', 'tüm işleri teslim al', 'bitenleri teslim al', 'lütfen işleri teslim al', 'isleri teslim al lütfen.  ', 'Lütfen, tüm işleri teslim al.', 'hepsini teslim et', 'hazır işleri teslim al', 'deliver the finished jobs', 'biten işleri teslim al',
      'hepsini teslim al', 'teslimleri yap', 'teslimi sen yap', 'teslim et hepsini', 'deliver them all', 'handle the delivery', 'deliver all the jobs', 'make the deliveries', 'deliver all of them', 'you handle the delivery', 'take delivery of the finished jobs']) expect(deliveryOrder(words)).toEqual({ run: null });
    expect(deliveryOrder("aabdd22a'yı teslim et")).toEqual({ run: 'aabdd22a' });
    for (const words of ['aabdd22a işini teslim al', 'deliver job aabdd22a']) expect(deliveryOrder(words)).toEqual({ run: 'aabdd22a' });
    for (const words of ['işleri teslim al ama c hariç', 'lütfen işleri teslim alma', 'işleri teslim al?', 'işleri teslim alma', '“işleri teslim al”', 'işleri teslim al\nno', 'evet', 'deliver it', 'do not deliver the finished jobs']) expect(deliveryOrder(words)).toBeNull();
  });
  it('requires configured verification for a merge at grant and again before moving the branch', async () => {
    const f = await delivery({ on: false, tasks: [task('a')] });
    await f.call('enqueueTargetQueue', { schemaVersion: 1, commandId: 'mine', identity: f.runs.get('r')!.bindings[0]!.identity, target });
    await f.wait();
    f.state.merged = true; f.state.configured = false;
    await expect(f.permit.sentence(f.ticket('a'), person, { orderDigest: 'd'.repeat(64), wordsDigest: 'e'.repeat(64), expiresAt: Date.now() + 1000 })).rejects.toMatchObject(held('merge-verification'));
    f.state.configured = true;
    f.during.publish = () => { f.state.configured = false; };
    const order = await f.service.deliverySentence('s', peer, person, 'deliver all', 'once');
    await order!(['r'], new AbortController().signal);
    expect(f.moves).toEqual(['publish:a']);
  });
  const waitingCard = async () => {
    const f = await delivery({ on: false, tasks: [task('z')] });
    await f.call('enqueueTargetQueue', { schemaVersion: 1, commandId: 'waiting', identity: f.runs.get('r')!.bindings[0]!.identity, target });
    await f.wait();
    return f;
  };
  const orderBehind = async (f: Awaited<ReturnType<typeof delivery>>, ids: string[], dependent?: string) => {
    for (const id of ids) {
      const tasks = id === dependent ? [task('parent'), task(id, 'small', 'small', [after('parent')])] : [task(id)];
      const run = f.done((await f.start(tasks, id)).run);
      f.runs.set(id, run);
      f.ready.set(id, { identity: run.bindings.at(-1)!.identity, paths: ['src/x.ts'], outputDigest: 'c'.repeat(64), unknown: false, revision: run.revision });
    }
    const order = await f.service.deliverySentence('s', peer, person, 'işleri teslim al', ids.join('-'));
    expect(await order!(ids, new AbortController().signal)).toEqual(ids.map(() => ['queued']));
  };
  it('charges no permit passes for separate orders and keeps the same probe deadline on restart', async () => {
    const f = await waitingCard();
    f.bounds.revalidations = 8;
    await orderBehind(f, ['a']); await f.wait(2);
    const probe = f.ticket('a', 'a'), seal = f.permit.ordered(probe, person);
    expect(probe).toMatchObject({ state: 'awaiting-confirmation', schedule: { role: 'probe' } });
    expect(seal).toBeTruthy();
    const resume = vi.spyOn(f.app, 'resumeOrder');
    f.state.now += 1000;
    await f.restart();
    expect(resume).toHaveBeenCalledWith(probe, 'service-2', expect.any(Number));
    expect(f.permit.ordered(f.ticket('a', 'a'), person)).toEqual(seal);
    expect(f.ticket('a', 'a').verifyingSince).toBe(probe.verifyingSince);
    await f.wait(1);
    expect(f.ticket('z').deferredDeadline).toBe(seal!.expiresAt + 600_000);
    await f.wait();
    const resumed = f.ticket('z');
    expect(resumed.deferredDeadline).toBe(resumed.verifyingSince! + 600_000);
    for (const id of ['b', 'c']) { await orderBehind(f, [id]); await f.wait(); }
    expect(f.moves).toEqual(['publish:a', 'adopt:a', 'publish:b', 'adopt:b', 'publish:c', 'adopt:c']);
    expect(f.ticket('z').schedule?.passed).toBe(0);
    expect(f.decisions()).toEqual([]);
  });
  it.each(['separate orders', 'middle dependency'] as const)('ends the first priority group at %s', async reason => {
    const f = await waitingCard();
    if (reason === 'separate orders') {
      await orderBehind(f, ['a']); await orderBehind(f, ['b', 'c']);
    } else await orderBehind(f, ['a', 'b', 'c'], 'b');
    await f.wait(3);
    expect(f.moves).toEqual(['publish:a', 'adopt:a']);
    expect(f.queue.pending(16).map(row => row.request.identity.taskId)).toEqual(['z', 'b', 'c']);
  });
  it('names the waiting job outside a single-job order even with permit passes disabled', async () => {
    const f = await waitingCard(), id = 'aabdd22a', waiting = vi.fn();
    f.bounds.revalidations = 0;
    const run = f.done((await f.start([task('a')], id)).run);
    f.runs.set(id, run);
    f.ready.set(id, { identity: run.bindings[0]!.identity, paths: ['src/a/x.ts'], outputDigest: 'c'.repeat(64), unknown: false, revision: run.revision });
    const order = await f.service.deliverySentence('s', peer, person, 'deliver job aabdd22a', 'named');
    expect(await order!([id], new AbortController().signal, waiting)).toEqual([['queued']]);
    expect(waiting).toHaveBeenCalledWith('r');
    await f.wait();
    expect(f.moves).toEqual(['publish:a', 'adopt:a']);
    expect(f.ticket('z')).toMatchObject({ state: 'awaiting-confirmation', schedule: { passed: 0 } });
  });
  it('never gives a dependent patch priority and leaves a recorded yes ahead of an independent order', async () => {
    const f = await waitingCard();
    await orderBehind(f, ['b'], 'b'); await f.wait();
    expect(f.ticket('b', 'b').schedule).toBeUndefined();
    const card = await f.call<{ digest: string; capability: string }>('challengeTargetQueue', { schemaVersion: 1, scopeId: 's', commandId: 'waiting', operation: 'publish' });
    await f.call('answerTargetQueue', { schemaVersion: 1, scopeId: 's', digest: card.digest, capability: card.capability, answer: 'allow' });
    await orderBehind(f, ['c']); await f.wait();
    expect(f.ticket('c', 'c').schedule).toBeUndefined();
    const all = await f.service.deliverySentence('s', peer, person, 'deliver all', 'including-head');
    await all!(['r', 'c'], new AbortController().signal);
    await f.wait();
    expect(f.moves).toEqual([]);
  });
  it('returns the whole order to its place if sealing the first delivery fails', async () => {
    const f = await waitingCard();
    await orderBehind(f, ['a', 'b']);
    await f.wait(2);
    f.state.failAudit = true;
    await expect(f.wait(1)).rejects.toThrow('disk full');
    expect(f.queue.pending(16).map(row => row.request.identity.taskId)).toEqual(['z', 'a', 'b']);
    expect(f.moves).toEqual([]);
  });
  it('keeps the unanswered card while one witnessed order delivers three independent jobs once without a yes', async () => {
    const repo = repository(), f = await delivery({ git: repo, on: false, tasks: [task('z')], ask: ['src/z/**'] });
    await f.call('enqueueTargetQueue', { schemaVersion: 1, commandId: 'waiting', identity: f.runs.get('r')!.bindings[0]!.identity, target });
    await f.wait();
    const query = { schemaVersion: 1, scopeId: 's', commandId: 'waiting' };
    const card = () => f.call<{ capability: string; digest: string }>('challengeTargetQueue', { ...query, operation: 'publish' });
    const stale = await card(), ids = ['a', 'b', 'c'];
    for (const id of ids) {
      const run = f.done((await f.start([task(id)], id)).run), identity = run.bindings[0]!.identity;
      f.runs.set(id, run);
      f.ready.set(id, { identity, outputDigest: repo.output(identity), paths: [`src/${id}/x.ts`], unknown: false, revision: run.revision });
    }
    const order = await f.service.deliverySentence('s', peer, person, 'işleri teslim al', 'once');
    expect(await order!(['r', ...ids], new AbortController().signal)).toEqual([['sensitive'], ['queued'], ['queued'], ['queued']]);
    f.state.terminal = ''; await f.wait(3);
    expect(f.queue.pending(16).map(ticket => ticket.request.identity.taskId)).toEqual(['b', 'c', 'z']);
    await f.restart(); await f.wait();
    expect(f.answered).not.toHaveBeenCalled();
    expect(repo.git('rev-list', '--count', `main..${ref}`)).toBe('3');
    expect(repo.git('ls-tree', '-r', '--name-only', ref)).toBe('note.txt\nsrc/a/x.ts\nsrc/b/x.ts\nsrc/c/x.ts');
    expect(f.moves).toEqual(ids.flatMap(id => [`publish:${id}`, `adopt:${id}`]));
    expect(f.queue.pending(16)).toMatchObject([{ schemaVersion: 2, state: 'awaiting-confirmation', request: { commandId: 'waiting' },
      schedule: { passed: 0 }, candidate: { effectiveVersion: repo.git('rev-parse', ref) } }]);
    f.state.terminal = 'tty';
    const decline = (shown: typeof stale) => f.call('answerTargetQueue', { schemaVersion: 1, scopeId: 's', capability: shown.capability, digest: shown.digest, answer: 'decline' });
    await expect(decline(stale)).rejects.toMatchObject({ code: 'QUEUE_CONFIRMATION_REQUIRED' });
    await expect(decline(await card())).rejects.toMatchObject({ code: 'DELIVERY_CONFIRMATION_DECLINED' });
    expect(f.answered).toHaveBeenCalledOnce();
  }, 30_000);
  it('queues accepted attempts, resumes verification after restart and moves only passed patches on Git', async () => {
    const repo = repository(), before = repo.checkout(), f = await delivery({ git: repo, on: false, ask: ['src/e/**'] });
    for (const id of ['a', 'b', 'c', 'd', 'e']) {
      const run = f.done((await f.start([task(id)], id)).run), unknown = id === 'c';
      f.runs.set(id, unknown ? { ...run, progress: [{ ...run.progress[0], phase: 'awaiting-decision', decision: { reason: 'worker-check-unknown' } }] } as RunSnapshot : run);
      f.ready.set(id, { identity: run.bindings[0]!.identity, paths: [`src/${id}/x.ts`], outputDigest: repo.output(run.bindings[0]!.identity), unknown, revision: run.revision });
    }
    const order = await f.service.deliverySentence('s', peer, person, 'biten işleri teslim al', 'once'), signal = new AbortController().signal;
    expect(await order!([...f.ready.keys()], signal)).toEqual([['queued'], ['queued'], ['queued'], ['queued'], ['sensitive']]);
    expect(f.accept).toHaveBeenCalledOnce();
    await expect(order!(['a'], signal)).rejects.toThrow();
    f.pending.add('a'); f.failed.add('d'); await f.wait(); expect(f.ticket('a', 'a').state).toBe('verifying');
    f.state.terminal = ''; await f.restart(); f.pending.clear(); await f.wait(); await f.restart(); await f.wait();
    expect(f.moves).toEqual(['publish:a', 'adopt:a', 'publish:b', 'adopt:b', 'publish:c', 'adopt:c']);
    expect(f.ticket('d', 'd').outcome).toBe('verification-failed');
    const results = await f.permit.waiting('s', person, { pending: [], runs: [] });
    expect(results.map(row => row.reason)).toEqual(['order-failed', 'order-done', 'order-done', 'order-done']);
    const failed = f.ticket('d', 'd');
    f.state.tickets = rows => rows[0]?.request.identity.runId === 'd'
      ? [...rows, { ...failed, ordinal: failed.ordinal + 1, request: { ...failed.request, commandId: 'manual' }, outcome: 'adopted' }] : rows;
    expect((await f.permit.waiting('s', person, { pending: [], runs: [] })).some(row => row.reason === 'order-failed')).toBe(false);
    const last = f.ticket('a', 'a');
    expect(f.permit.ordered(last, person)).toBeNull();
    await expect(f.permit.sentence(last, person, 'consume')).rejects.toBeDefined();
    expect(repo.git('rev-list', '--count', `main..${ref}`)).toBe('3'); expect(repo.checkout()).toEqual(before); expect(f.answered).not.toHaveBeenCalled();
  });
  it('honors a no, dismissal, changed patch and expiry across restarts and never accepts without a configured check', async () => {
    const f = await delivery({ on: false }), signal = new AbortController().signal;
    for (const id of ['a', 'b', 'c', 'd', 'e']) {
      const run = f.done((await f.start([task(id)], id)).run), unknown = id === 'e';
      f.runs.set(id, unknown ? { ...run, progress: [{ ...run.progress[0], phase: 'awaiting-decision', decision: { reason: 'worker-check-unknown' } }] } as RunSnapshot : run);
      f.ready.set(id, { identity: run.bindings[0]!.identity, outputDigest: 'c'.repeat(64), revision: run.revision, paths: ['src/x.ts'], unknown });
    }
    f.state.configured = false;
    const order = await f.service.deliverySentence('s', peer, person, 'teslimleri yap', 'once');
    expect(await order!([...f.ready.keys()], signal)).toEqual([['queued'], ['queued'], ['queued'], ['queued'], ['unconfigured']]);
    expect(f.accept).not.toHaveBeenCalled();
    expect(await f.call('challengeTargetQueue', { schemaVersion: 1, ask: 'no', scopeId: 's', runId: 'a', taskId: 'a' })).toMatchObject({ state: 'declined', dropped: true });
    const ticket = f.ticket('b', 'b');
    expect(f.permit.ordered(ticket, person)).toBeTruthy();
    expect(f.permit.ordered({ ...ticket, request: { ...ticket.request, outputDigest: '0'.repeat(64) } }, person)).toBeNull();
    declineWorkPermitPart(f.audit, { scopeId: 's', runId: 'b', taskId: 'b', principal: person, atMs: Date.now(), policyRevision: 'p1' });
    const third = f.ticket('c', 'c'), { identity } = third.request;
    f.audit.record(deliveryDismissalEvent({ scopeId: 's', principal: person, policyRevision: 'p1', runId: 'c', taskId: 'c', attemptId: identity.attemptId, action: 'dismiss', atMs: Date.now() }));
    await expect(f.permit.checkOrder(identity, person, ref, 'p1')).rejects.toMatchObject({ params: { reason: 'refused' } });
    f.audit.record(deliveryDismissalEvent({ scopeId: 's', principal: person, policyRevision: 'p1', runId: 'c', taskId: 'c', attemptId: identity.attemptId, action: 'restore', atMs: Date.now() }));
    f.pending.add('d'); await f.restart(); await f.wait();
    expect(f.moves).toEqual([]);
    expect(f.ticket('c', 'c')).toMatchObject({ state: 'parked', reason: 'WORK_PERMIT_HOLD' });
    expect(f.ticket('d', 'd').state).toBe('verifying'); f.pending.clear();
    expect(f.permit.ordered(f.ticket('d', 'd'), person)).toBeTruthy();
    const expires = f.permit.ordered(f.ticket('d', 'd'), person)!.expiresAt;
    expect(expires - f.ticket('d', 'd').request.submittedAt).toBeGreaterThan(86_300_000);
    f.state.now = expires - 1; expect(f.permit.ordered(f.ticket('d', 'd'), person)).toBeTruthy();
    f.state.now++;
    expect(f.permit.ordered(f.ticket('d', 'd'), person)).toBeNull();
    await f.restart(); await f.wait();
    expect(f.moves).toEqual([]);
  });
  it('binds the person and terminal, rejects changed input, missing evidence, denied targets and failed audit', async () => {
    const f = await delivery({ on: false, tasks: [task('a')] }), signal = new AbortController().signal;
    const capture = (actor = person) => f.service.deliverySentence('s', peer, actor, 'hepsini teslim et', 'turn');
    f.state.mcp = true; expect(await capture()).toBeNull(); f.state.mcp = false;
    expect(await capture({ ...person, ...mcpPrincipalRef(person) })).toBeNull();
    f.state.terminal = ''; expect(await capture()).toBeNull(); f.state.terminal = 'tty';
    const early = await capture();
    await f.call('enqueueTargetQueue', { schemaVersion: 1, commandId: 'mine', identity: f.runs.get('r')!.bindings[0]!.identity, target }); await f.wait();
    expect(await early!(['r'], signal)).toEqual([['waiting']]);
    const send = async () => (await capture())!(['r'], signal);
    const original = await capture(); f.state.terminal = 'another';
    expect(await original!(['r'], signal)).toEqual([['blocked']]); f.state.terminal = 'tty';
    for (const outcome of ['failed', 'not-run'] as const) {
      f.state.worker = outcome;
      await expect(f.permit.sentence(f.ticket('a'), person, { orderDigest: 'd'.repeat(64), wordsDigest: 'e'.repeat(64), expiresAt: Date.now() + 1000 })).rejects.toMatchObject(held('rule'));
      expect(await send()).toEqual([['blocked']]);
    }
    f.state.worker = null;
    f.state.policy = 'p2'; expect(await send()).toEqual([['blocked']]); f.state.policy = 'p1';
    f.state.unverified = true; expect(await send()).toEqual([['blocked']]); f.state.unverified = false;
    f.state.allowed = false; expect(await send()).toEqual([['blocked']]); f.state.allowed = true;
    f.state.failAudit = true; expect(await send()).toEqual([['blocked']]); f.state.failAudit = false;
    const aborted = new AbortController(); aborted.abort();
    expect(await (await capture())!(['r'], aborted.signal)).toEqual([['waiting']]);
    const named = await f.service.deliverySentence('s', peer, person, "aabdd22a'yı teslim et", 'named');
    await expect(named!(['r'], signal)).rejects.toThrow('QUEUE_AUTHORITY_REQUIRED');
    const before = await capture(), read = f.queue.load.bind(f.queue);
    const changed = vi.spyOn(f.queue, 'load').mockImplementation((scope, id) => {
      const old = read(scope, id); return old && { ...old, request: { ...old.request, outputDigest: '0'.repeat(64) } };
    });
    expect(await before!(['r'], signal)).toEqual([['blocked']]); changed.mockRestore();
    declineWorkPermitPart(f.audit, { scopeId: 's', runId: 'r', taskId: 'a', principal: person, atMs: 100, policyRevision: 'p1' });
    expect(await send()).toEqual([['refused']]);
    nothingMoved(f);
  });
  it('starts the ticket clock at verification even for an existing queued ticket and keeps the original request intact', async () => {
    const f = await delivery({ on: false, tasks: [task('a'), task('b')] });
    for (const { identity } of f.runs.get('r')!.bindings)
      await f.call('enqueueTargetQueue', { schemaVersion: 1, commandId: identity.taskId, identity, target });
    const request = f.ticket('b').request;
    const send = await f.service.deliverySentence('s', peer, person, 'deliver all', 'existing');
    expect(await send!(['r'], new AbortController().signal)).toEqual([['queued', 'queued']]);
    f.pending.add('a'); await f.wait();
    const now = vi.spyOn(Date, 'now').mockReturnValue(request.deadline + 1);
    try {
      f.state.now = Date.now(); await f.wait();
      expect(f.ticket('a')).toMatchObject({ state: 'parked' });
      expect(f.ticket('b').request).toEqual(request);
      expect(f.moves).toEqual(['publish:b', 'adopt:b']);
    } finally { now.mockRestore(); }
  });
  it('removes a declined sensitive permit ticket so other jobs can proceed', async () => {
    const f = await delivery({ tasks: [task('a')], ask: ['src/a/**'] }), run = f.runs.get('r')!;
    f.ready.set('r', { identity: run.bindings[0]!.identity, outputDigest: 'c'.repeat(64), paths: ['src/a/x.ts'], revision: run.revision, unknown: false });
    expect(f.ticket('a').state).toBe('awaiting-confirmation');
    const order = await f.service.deliverySentence('s', peer, person, 'deliver all', 'one');
    expect(await order!(['r'], new AbortController().signal)).toEqual([['sensitive']]);
    const { digest, capability } = await f.call<{ digest: string; capability: string }>('challengeTargetQueue', { schemaVersion: 1, scopeId: 's', ask: 'sensitive' });
    await expect(f.call('answerTargetQueue', { schemaVersion: 1, scopeId: 's', answer: 'decline', digest, capability })).rejects.toMatchObject({ code: 'DELIVERY_CONFIRMATION_DECLINED' });
    await f.wait();
    expect(f.ticket('a').state).toBe('cancelled');
    expect(f.moves).toEqual([]);
  });
  const recordDeliveryCard = (f: Delivery) => f.answered.mockImplementation(async (who, digest, operation, value, batch) => {
      if (batch.operation !== 'deliver') throw new Error('unexpected second card');
      recordTargetBatchDecision(who, digest, operation, value, { processStart: 'start', terminal: 'tty' },
        new SqliteAuditStore(f.db), f.integrity, 'p1', f.state.now, [], batch);
    });
  it('keeps a changed patch out of a witnessed yes, asks again and rechecks sensitivity between publication and adoption', async () => {
    const f = await delivery({ on: false, tasks: [task('a'), task('b')], ask: ['src/a/**'] }), run = f.runs.get('r')!;
    const part = { identity: run.bindings[0]!.identity, outputDigest: 'c'.repeat(64), paths: ['src/a/x.ts'], revision: run.revision, unknown: false };
    f.ready.set('r', part);
    const order = await f.service.deliverySentence('s', peer, person, 'deliver all', 'one');
    expect(await order!(['r'], new AbortController().signal)).toEqual([['sensitive']]);
    const card = () => f.call<{ digest: string; capability: string }>('challengeTargetQueue', { schemaVersion: 1, scopeId: 's', ask: 'sensitive' });
    const yes = ({ digest, capability }: Awaited<ReturnType<typeof card>>) => f.call('answerTargetQueue', { schemaVersion: 1, scopeId: 's', answer: 'allow', digest, capability });
    const shown = await card();
    f.state.mcp = true; await expect(yes(shown)).rejects.toMatchObject({ code: 'QUEUE_AUTHORITY_REQUIRED' }); f.state.mcp = false;
    f.state.principal = { ...person, ...mcpPrincipalRef(person) }; await expect(yes(shown)).rejects.toThrow(); f.state.principal = person;
    await expect(yes({ ...shown, capability: 'model' })).rejects.toThrow();
    expect(f.answered).not.toHaveBeenCalled();
    recordDeliveryCard(f);
    f.state.output = 'b'.repeat(64);
    f.ready.set('r', { ...part, outputDigest: f.state.output });
    expect(await yes(shown)).toMatchObject({ stopped: ['r'], changed: true });
    expect(f.queue.pending(16)).toHaveLength(0);
    const second = await card(); expect(second.digest).not.toBe(shown.digest);
    f.state.output = part.outputDigest; f.ready.set('r', part);
    expect(await yes(second)).toMatchObject({ stopped: ['r'], changed: true });
    const original = f.state.binding;
    f.state.binding = { ...original, resourceBinding: 'f'.repeat(64) };
    expect(await yes(await card())).toMatchObject({ stopped: ['r'], changed: true });
    f.state.binding = original;
    expect(await yes(await card())).toMatchObject({ stopped: ['r'], changed: true });
    f.state.ask = [];
    expect(await yes(await card())).toMatchObject({ stopped: ['r'], changed: true });
    const last = await card();
    f.ready.set('b', { ...part, identity: run.bindings[1]!.identity, paths: ['src/b/x.ts'] });
    expect(await yes(last)).toMatchObject({ queued: ['r'] });
    expect(f.ticket('b')).toBeUndefined();
    f.during.target = () => { f.state.ask = ['src/a/**']; };
    await f.wait();
    expect(f.moves).toEqual(['publish:a']);
  });
  it('separates a work class outside the order from sensitive paths', async () => {
    const f = await delivery({ on: false, tasks: [task('a', 'test'), task('b', 'design'), task('c', 'architecture')] });
    for (const { identity } of f.runs.get('r')!.bindings)
      await expect(f.permit.checkOrder(identity, person, ref, 'p1', ['src/a.ts'])).rejects.toMatchObject({ params: { reason: 'work-class' } });
  });
  it('keeps a hold, close or batch refusal effective even after the job looks ready again', async () => {
    for (const action of ['hold', 'close', 'decline'] as const) {
      const f = await delivery({ on: false, tasks: [task('a')] }), run = f.runs.get('r')!;
      f.state.now = Date.now();
      f.ready.set('r', { identity: run.bindings[0]!.identity, outputDigest: 'c'.repeat(64), paths: ['src/a/x.ts'], revision: run.revision, unknown: false });
      const send = await f.service.deliverySentence('s', peer, person, 'deliver all', action);
      expect(await send!(['r'], new AbortController().signal)).toEqual([['queued']]);
      f.audit.record({ schemaVersion: 1, eventId: action, scopeId: 's', principal: { issuer: person.issuer, subject: person.subject }, policyRevision: 'p1',
        atMs: Date.now(), subject: action === 'decline'
          ? { kind: 'target-batch-decision', operation: 'publish', batchDigest: 'a'.repeat(64), answer: action, peerPid: 42, witnessDigest: 'b'.repeat(64) }
          : { kind: 'run-lifecycle', runId: 'r', commandId: action, action, taskId: null, revision: 4, evidence: null } });
      await f.wait();
      expect(f.ticket('a')).toMatchObject({ state: 'parked', reason: 'WORK_PERMIT_HOLD' });
      expect(f.moves).toEqual([]);
    }
  });
  describe.each([true, false])('shown No, permit %s', on => {
    it.each([
      ['preview', 'none', 1, false], ['queued', on ? 'dropped' : 'none', 1, false], ['waiting', on ? 'dropped' : 'none', 1, false],
      ['parked behind', 'none', 1, false], ['expired', 'none', 1, false],
      ['retry', on ? 'dropped' : 'none', 1, false], ['publishing', 'started', 0, false],
      ['published', 'published', 0, false], ['parked after publication', 'published', 0, false], ['adopted', 'delivered', 0, false],
      ['patch', 'QUEUE_CONFLICT', 0, true], ['target', 'QUEUE_CONFLICT', 0, true],
      ['attempt', 'QUEUE_CONFLICT', 0, true], ['person', 'QUEUE_CONFLICT', 0, true],
    ] as const)('%s → %s, %i refusals, next delivery %s', async (scenario, result, refusals, delivered) => {
      const f = await delivery({ on, tasks: [task('a')], manual: true }), binding = f.state.binding;
      recordDeliveryCard(f);
      const client = deliveryAskClient({ carriesPermit: async () => on, carries: async () => null, queued: async () => true, interactive: async () => {},
        direct: async () => null, call: (op, input) => f.call(op, input) });
      const part = { scopeId: 's', runId: 'r', taskId: 'a' }, run = f.runs.get('r')!, actor = { id: person.id, issuer: person.issuer, subject: person.subject };
      const request = { schemaVersion: 1, commandId: 'original', identity: run.bindings[0]!.identity, target: binding, actor, policyRevision: 'p1',
        outputDigest: f.state.output, acceptedRevision: 3, submittedAt: Date.now(), deadline: Date.now() + 60000, payloadDigest: 'a'.repeat(64), deliveryIntent: 'service-reattempt' };
      const retry = scenario === 'retry', runId = retry ? 'r2' : 'r';
      if (scenario !== 'preview') {
        const original = await f.app.submit(request, person);
        if (retry) {
          f.app.transition(f.app.reserve(original, 'service', Date.now())[0]!, { state: 'settled', outcome: 'conflict-needs-reattempt', reason: 'PATCH_BASE_ADVANCED' });
          const second = f.done((await f.start([task('a')], runId)).run); f.runs.set(runId, second);
          f.state.output = 'b'.repeat(64);
          await f.app.submitReattempt({ ...request, identity: second.bindings[0]!.identity, outputDigest: f.state.output, commandId: 'retry', actor: queueServiceActor(actor),
            reattempt: { sourceCommandId: 'original', intentCommandId: 'original', cause: 'PATCH_BASE_ADVANCED', approvedBy: actor, count: 1 } }, person);
        }
        if (scenario !== 'queued') await f.wait();
      }
      // Without a permit the retry's card is opened on r2 itself. Answer through r to exercise the same chain lookup.
      const card = await client(on ? part : { ...part, runId }, 'person'), ticket = f.ticket('a', runId), identity = f.runs.get(runId)!.bindings[0]!.identity;
      if (card.state !== 'asked') throw new Error('No delivery card');
      expect(card.asked.commandId).toBe(ticket?.request.commandId ?? null);
      const shown = card.asked.commandId ? { commandId: card.asked.commandId } : { identity, target: ref, targetKey: card.asked.targetKey!, outputDigest: f.state.output };
      if (scenario === 'parked behind') f.app.transition(ticket, { state: 'parked', reason: 'QUEUE_AHEAD_REMOVED' });
      if (scenario === 'expired') f.app.transition(ticket, { state: 'expired' });
      const begun = ['publishing', 'published', 'parked after publication', 'adopted'].includes(scenario);
      if (begun) {
        const publishing = f.app.transition(ticket, { state: 'publishing', batchDigest: 'd'.repeat(64) });
        if (scenario !== 'publishing') {
          const published = f.app.transition(publishing, { state: 'adopting', evidenceRefs: [ticket.candidate!.custodyReceipt] });
          if (scenario === 'parked after publication') f.app.transition(f.app.transition(published, { state: 'reconciling' }),
            { state: 'parked', reason: 'ADOPTION_NOT_APPLIED', evidenceRefs: [...published.evidenceRefs, '6'.repeat(64)] });
          if (scenario === 'adopted') f.app.transition(published, { state: 'settled', outcome: 'adopted' });
        }
      }
      if (scenario === 'patch') f.state.output = '0'.repeat(64);
      if (scenario === 'target') f.state.binding = { ...binding, resourceBinding: '1'.repeat(64) };
      if (scenario === 'attempt') f.runs.set('r', { ...run, bindings: run.bindings.map(row => ({ ...row, identity: { ...row.identity, attemptId: 'new' } })) });
      if (scenario === 'person') f.state.principal = { ...person, subject: 'other' };
      const answer = await client.decline(part, shown).catch((error: { code: string }) => error.code);
      const count = f.audit.listKind('s', 'target-batch-decision', 0, 100).length;
      // With the original person, patch, attempt and target restored, only a real No blocks the next order.
      f.runs.set('r', run); f.state.principal = person; f.state.binding = binding; f.state.output = ticket?.request.outputDigest ?? request.outputDigest;
      if (!begun) f.ready.set(runId, { identity, outputDigest: f.state.output, paths: ['src/a/x.ts'], revision: run.revision, unknown: false });
      const send = await f.service.deliverySentence('s', peer, person, 'deliver all', 'next');
      const order = await send!([runId], new AbortController().signal);
      expect({ answer, count, delivered: f.moves.includes('adopt:a') }).toEqual({ answer: result, count: refusals, delivered });
      expect(f.permit.partRefused(identity) !== null).toBe(on && refusals === 1);
      if (ticket && refusals) expect(f.ticket('a', runId).state).toBe(result === 'dropped' ? 'cancelled' : scenario === 'parked behind' ? 'parked' : scenario === 'expired' ? 'expired' : ticket.state);
      if (refusals) expect(order).toEqual([['declined']]);
    });
  });
  it('reads the ticket again when another delivery holds the target until adoption', async () => {
    const f = await delivery({ tasks: [task('a')] }), ticket = f.ticket('a');
    const client = deliveryAskClient({ carriesPermit: async () => true, queued: async () => true, interactive: async () => {},
      direct: async () => null, call: (op, input) => f.call(op, input) });
    let answer: Promise<string> | undefined;
    f.during.turn = async () => {
      answer = client.decline(ticket.request.identity, { commandId: ticket.request.commandId });
      await new Promise(resolve => setImmediate(resolve));
      const publishing = f.app.transition(ticket, { state: 'publishing', batchDigest: 'd'.repeat(64) });
      const published = f.app.transition(publishing, { state: 'adopting', evidenceRefs: [ticket.candidate!.custodyReceipt] });
      f.app.transition(published, { state: 'settled', outcome: 'adopted' });
    };
    await f.wait(1);
    expect(await answer).toBe('delivered'); expect(f.answered).not.toHaveBeenCalled();
  });
  it('keeps a no on the shown ticket after the preceding no parks it, only for the same patch and target', async () => {
    const f = await delivery({ tasks: [task('a'), task('b')], requeueMax: 3 }), [first, second] = f.queue.pending(16);
    const { identity, commandId, outputDigest } = second!.request;
    const ask = (taskId: string, how: 'person' | 'no', ticket?: string) => f.call('challengeTargetQueue',
      { schemaVersion: 1, scopeId: 's', runId: 'r', taskId, ask: how, ...(ticket ? { shown: { commandId: ticket } } : {}) });
    recordDeliveryCard(f);
    expect(await ask(identity.taskId, 'person')).toMatchObject({ commandId });
    expect(await ask(first!.request.identity.taskId, 'no', first!.request.commandId)).toEqual({ state: 'declined', dropped: true });
    expect(f.ticket(identity.taskId)).toMatchObject({ state: 'parked', reason: 'QUEUE_AHEAD_REMOVED' });
    const refuse = () => ask(identity.taskId, 'no', commandId), binding = f.state.binding;
    f.state.binding = { ...binding, resourceBinding: '1'.repeat(64) };
    await expect(refuse()).rejects.toMatchObject({ code: 'QUEUE_CONFLICT' }); f.state.binding = binding;
    f.state.output = '0'.repeat(64);
    await expect(refuse()).rejects.toMatchObject({ code: 'QUEUE_CONFLICT' }); f.state.output = outputDigest;
    expect(f.answered).toHaveBeenCalledOnce();
    expect(await refuse()).toEqual({ state: 'declined', dropped: false });
    await f.restart(); await f.wait();
    expect(f.permit.declinedDelivery(identity, second!.key, outputDigest)).toBe(true);
    expect(f.queue.pending(16)).toEqual([]);
  });
  it('only the person may decline the preview they saw, never a replacement patch or target', async () => {
    const f = await delivery({ on: false, tasks: [task('a')] }), identity = f.runs.get('r')!.bindings[0]!.identity;
    const shown = { identity, target: ref, targetKey: targetQueueKey(f.state.binding), outputDigest: f.state.output };
    const no = () => f.call('challengeTargetQueue', { schemaVersion: 1, scopeId: 's', runId: 'r', taskId: 'a', ask: 'no', shown });
    f.state.mcp = true; await expect(no()).rejects.toMatchObject({ code: 'QUEUE_AUTHORITY_REQUIRED' }); f.state.mcp = false;
    f.state.principal = { ...person, assurance: 'workload-verified' }; await expect(no()).rejects.toMatchObject({ code: 'POLICY_DENIED' }); f.state.principal = person;
    f.state.output = '0'.repeat(64); await expect(no()).rejects.toMatchObject({ code: 'QUEUE_CONFLICT' }); f.state.output = shown.outputDigest;
    const first = f.state.binding; f.state.binding = { ...first, resourceBinding: '1'.repeat(64) };
    await expect(no()).rejects.toMatchObject({ code: 'QUEUE_CONFLICT' }); expect(f.answered).not.toHaveBeenCalled();
    f.state.binding = first; recordDeliveryCard(f);
    expect(await no()).toEqual({ state: 'declined', dropped: false }); expect(f.answered).toHaveBeenCalledOnce();
    expect(f.permit.declinedDelivery(identity, shown.targetKey, shown.outputDigest)).toBe(true);
    f.state.output = '0'.repeat(64); f.state.ask = ['src/a/**'];
    f.ready.set('r', { identity, outputDigest: f.state.output, paths: ['src/a/x.ts'], revision: f.runs.get('r')!.revision, unknown: false });
    const order = await f.service.deliverySentence('s', peer, person, 'deliver all', 'changed');
    expect(await order!(['r'], new AbortController().signal)).toEqual([['sensitive']]);
  });
  it('honours a legacy batch decline on an expired ticket before granting a new order', async () => {
    const f = await delivery({ on: false, tasks: [task('a')] }), identity = f.runs.get('r')!.bindings[0]!.identity;
    await f.call('enqueueTargetQueue', { schemaVersion: 1, commandId: 'old', identity, target }); await f.wait();
    const { request, key } = f.ticket('a');
    f.audit.record({ schemaVersion: 1, eventId: 'old-no', scopeId: 's', principal: { issuer: person.issuer, subject: person.subject }, policyRevision: 'p1',
      atMs: request.submittedAt + 1, subject: { kind: 'target-batch-decision', operation: 'adopt', batchDigest: 'a'.repeat(64), answer: 'decline', peerPid: 42, witnessDigest: 'b'.repeat(64) } });
    const clock = vi.spyOn(Date, 'now').mockReturnValue(request.deadline + 1);
    try {
      await f.wait();
      expect(f.ticket('a').reason).toBe('QUEUE_DEADLINE_PASSED');
      expect(f.permit.declinedDelivery(identity, key, '0'.repeat(64))).toBe(false);
      expect(f.permit.declinedDelivery(identity, '0'.repeat(64), request.outputDigest)).toBe(false);
      f.ready.set('r', { identity, outputDigest: request.outputDigest, paths: ['src/a/x.ts'], revision: 3, unknown: false });
      const send = await f.service.deliverySentence('s', peer, person, 'deliver all', 'new');
      expect(await send!(['r'], new AbortController().signal)).toEqual([['declined']]);
      expect(f.queue.pending(16)).toEqual([]);
    } finally { clock.mockRestore(); }
  });
  it('reports each part of a named job and leaves a later job outside the order', async () => {
    const f = await delivery({ on: false, ask: ['src/b/**'] }), runId = 'aabdd22a-0000-4000-8000-000000000000';
    const run = f.done((await f.start([task('a'), task('b')], runId)).run); f.runs.set(runId, run);
    for (const { identity } of [...run.bindings, f.runs.get('r')!.bindings[2]!])
      await f.call('enqueueTargetQueue', { schemaVersion: 1, commandId: identity.taskId, identity, target });
    await f.wait();
    const deliver = await f.service.deliverySentence('s', peer, person, "aabdd22a'yı teslim et", 'turn');
    expect(await deliver!([runId], new AbortController().signal)).toEqual([['delivered', 'sensitive']]);
    expect(f.moves).toEqual(['publish:a', 'adopt:a']);
  });
  it('moves three verified jobs in order without a card, holds the sensitive fourth and cannot replay', async () => {
    const f = await delivery({ on: false, ask: ['src/d/**'] }), ids = ['aabdd22a', 'aa000002', 'aa000003', 'aa000004'];
    for (const [index, runId] of ids.entries()) {
      const run = f.done((await f.start([task('abcd'[index]!)], runId)).run); f.runs.set(runId, run);
      await f.call('enqueueTargetQueue', { schemaVersion: 1, commandId: runId, identity: run.bindings[0]!.identity, target });
    }
    await f.wait();
    expect(f.queue.pending(16).map(row => row.state)).toEqual(Array(4).fill('awaiting-confirmation'));
    const deliver = await f.service.deliverySentence('s', peer, person, 'işleri teslim al', 'turn');
    const signal = new AbortController().signal;
    // Replace only the chat inventory and principal lookup. The actual step, policy, queue, verification evidence and sealed audit run in-process.
    const grants = [['run', 'inspect'], ['attempt', 'read-output']].map(([kind, action]) => ({ id: kind, principals: [{ issuer: person.issuer, subject: person.subject }, mcpPrincipalRef(person)], scopes: ['s'], resource: { kind, ids: 'all' }, actions: [action], effect: 'allow' }));
    const load = vi.spyOn(invocation, 'loadPeerInvocationContext').mockResolvedValue({ config: { inspection: { workers: { maxEntries: 50 } } },
      principal: { ...person, ...mcpPrincipalRef(person) }, document: { schemaVersion: 1, revision: 'p1', grants, restrictions: [] } } as never);
    const access = vi.spyOn(monitor, 'inspectSurfaceAccess').mockResolvedValue(true as never);
    const listed = vi.spyOn(monitor, 'inspectSurfaceRunIds').mockResolvedValue(ids);
    const views = vi.spyOn(reads, 'readConfiguredDeliveryRuns').mockResolvedValue(ids.map(runId => {
      const ticket = f.queue.load('s', runId)!;
      return { runId, state: { kind: 'terminal' }, tasks: [{ phase: 'accepted', resultBrief: { attemptId: ticket.request.identity.attemptId } }],
        targetQueue: { records: [{ state: ticket.state, identity: ticket.request.identity }] } };
    }) as never);
    try {
      const request = vi.fn(), tool = bindChatOperations()({ projectRoot: '.', options: {}, scopeId: 's', person, peer: peer as never, reference: {} as never, language: 'tr',
        steps: { words: 'işleri teslim al', request, deliver: deliver!, cardWindows: { version: 1, deliveries: true, typedDelivery: true } } });
      const args = { operation: 'deliveries.open' };
      expect(await tool.execute({ ...args, input: { run: ids[0] } }, signal, 'narrow')).toMatchObject({ status: 'error' });
      expect(await tool.authorize(args)).toMatchObject({ decision: 'allow' });
      expect(await tool.execute(args, signal, 'one')).toMatchObject({ status: 'ok' });
      expect(f.moves).toEqual([]);
      expect(await tool.openCard!(signal, true)).toBe('Teslim edildi: aabdd22a, aa000002, aa000003. Hassas değişiklikler kararınızı bekliyor: aa000004.');
      expect(request).not.toHaveBeenCalled();
    } finally { load.mockRestore(); access.mockRestore(); listed.mockRestore(); views.mockRestore(); }
    expect(f.moves).toEqual(['publish:a', 'adopt:a', 'publish:b', 'adopt:b', 'publish:c', 'adopt:c']);
    expect(f.answered).not.toHaveBeenCalled();
    const records = f.audit.list('s', 0, 100).map(row => row.event).filter(event => event.subject.kind === 'delivery-sentence');
    expect(records).toHaveLength(3);
    expect(records[0]).toMatchObject({ schemaVersion: 6, principal: { subject: 'owner' }, subject: { runId: ids[0], wordsDigest: expect.stringMatching(/^[0-9a-f]{64}$/u), outputDigest: 'c'.repeat(64) } });
    await expect(deliver!(ids, signal)).rejects.toThrow();
  });
});
