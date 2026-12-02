import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { targetQueueViewSchema, type QueueConsent, type EffectConfirmationView, type RunView, type TargetBatchExecution } from '#engine/index.js';
import type { WorklineLedgerPorts } from '#surfaces/core/terminal-ledger/index.js';
import { deliveryLines, shellWord } from '#surfaces/core/terminal-delivery/index.js';
import { awaitingDeliveryTargets, deliveredTargets, consentMatches, patchDiffs, terminalDeliveryPort, ticketOf, type DeliveryAnswer, type DeliveryFileDiff, type DeliveryPreview,
  type QueueRequest, type TerminalDeliveryPort, type VerificationCandidate } from '#surfaces/core/delivery-port/index.js';
import { deliveryWindowLabels, workSurfaceLabels } from '#surfaces/core/work-labels/index.js';
import { pendingBrainFixture } from '../support/brain-proposal.js';
import { mountWorkline, settle, until, WORKLINE_TEST_LABELS } from '../support/workline-harness.js';
import { SLASH_WINDOW_TEST_LABELS } from '../support/slash-window-labels.js';
import { homeEnv } from '../support/host-platform.js';
import { ErrorRegistry, type DeckentError } from '#platform/index.js';
import { DELIVERY_RENDER_LIMITS } from '#surfaces/core/delivery-summary/index.js';
import { deliverySummaryFixture } from '../support/delivery-summary-fixture.js';
import { prepareAttachmentDirectory } from '#adapters/index.js';
import { DECISION_ARM_DEFAULT } from '#surfaces/core/terminal-window/index.js';
import { decisionArmLabels } from '#surfaces/core/cli-human/index.js';

// TESLIM-PENCERESI (owner 2026-10-14): "bu teslimleri neden CLI'dan yapıyorum; … bana sorulması gerekiyorsa terminalden bana sorsun". The real Workline on an in-memory TTY with a recording port that calls the window's answer exactly where the production confirmation port does (after preparation, before the reference is written). The real port, Git and a real controlling PTY are in terminal-delivery-pty-process.
const EN = workSurfaceLabels('en'), WORDS = deliveryWindowLabels('en');
const focus = { composer: 'INPUT-FOCUS', window: 'WINDOW-FOCUS', decide: 'DECIDE-HINT' }, CTRL_O = '\u000f', CTRL_T = '\u0014', ESC = '\u001b', CTRL_U = '\u0015', DOWN = '\u001b[B';
const BASE = 'b'.repeat(40), COMMIT = 'c'.repeat(40), REF = `refs/deckent/deliveries/${'d'.repeat(64)}`;
const mounted: Array<{ unmount(): void }> = [];
afterEach(() => { for (const view of mounted.splice(0)) view.unmount(); });

const brief = (outlook: string) => ({ schemaVersion: 1, attemptId: 'a', claimLabel: 'CLAIM', report: null, evaluation: { verdict: 'accepted' }, runDelivery: null, openIssues: null,
  deliveryOutlook: outlook });
function run(state: RunView['state'], phase: string, outlook?: string, id = 'r', title = 'ORDER-TASK'): RunView {
  return { schemaVersion: 3, scopeId: 's', runId: id, revision: outlook ? 3 : 1, cancellationRequested: false, state,
    tasks: [{ id: 'task', phase, ...(outlook ? { resultBrief: brief(outlook) } : {}),
      taskBrief: { schemaVersion: 1, task: title, scopePaths: [], acceptance: null, criteria: [], profile: null, model: null, effort: null, contextRefs: [] } }] } as unknown as RunView;
}
const RUNNING = { kind: 'running' } as const, COMPLETED = { kind: 'terminal', outcome: 'completed', reason: 'completed' } as const;
const awaiting = (id = 'r', title = 'ORDER-TASK') => run(COMPLETED, 'accepted', 'awaiting-delivery', id, title);
const collidingDeliveries = () => [awaiting('r:part', 'FIRST-COLLISION'), awaiting('r', 'SECOND-COLLISION')].map((view, index) => ({
  ...view, tasks: [{ ...view.tasks[0]!, id: index === 0 ? 'task' : 'part:task' }],
}));

type PortOptions = { diffs?: readonly DeliveryFileDiff[]; targets?: readonly string[]; failFirst?: { code: string; message: string }; failAdopt?: { code: string; message: string }; viewFiles?: readonly string[];
  /** Y1: the installation's verification bar, the candidates each read returns (in order; the last repeats), and refusals by verification Run. */
  verification?: { kind: string; required: boolean }; candidates?: (readonly VerificationCandidate[])[]; refuseRun?: Readonly<Record<string, string>>; dismissable?: boolean; failPreview?: { code: string; message: string }; workingTree?: boolean;
  /** M1: how many person checks pass before the terminal is refused (a marked terminal: 0), and the stored-delivery read of an already delivered result. */
  personChecks?: number; previewDelivered?: boolean;
  /** M1: the delivery is durable, then its port call fails (as a receipt write failing after the Git publication); DW: the same for an adoption's branch move. */
  failAfterPublish?: { code: string; message: string }; failAfterAdopt?: { code: string; message: string };
  /** DW round 2: one refusal of the next delivery call by the engine's checks after its replay check (an open record whose reference is gone stays
   * open), one refusal of the next resumed open adoption (its repository or target changed), branches the adoption finds missing (before any claim),
   * and the record read (`record`, shown only): failing, or not readable for this Attempt. */
  refuseEngine?: { code: string; message: string }; refuseResume?: { code: string; message: string }; missingTargets?: readonly string[]; recordRead?: 'unreadable';
  /** DW round 4: the next delivery fails after its card was answered yes, before any record; the commit of the plan the engine builds next. */
  failAfterYes?: { code: string; message: string }; planCommit?: string };
type Recorded<T> = { state: 'open' | 'applied'; outcome: T; attemptId: string; kind?: string | undefined };
/** Records every step; `answer` is asked where the production port asks it, with the card the engine would build. The engine part keeps a durable
 * record per command, claimed (open) before its effect and applied after it, as the delivery and adoption journals do. */
function recordingPort(options: PortOptions = {}) {
  const calls: string[] = [], views: EffectConfirmationView[] = [], adoptions: { commandId: string; verificationRunId: string | undefined; targetRef: string; attemptId: string }[] = [], recordReads: string[] = [];
  let reads = 0; const aside = new Set<string>(), deliveries = new Map<string, Recorded<{ ref: string; commit: string; commandId: string }>>(),
    moved = new Map<string, Recorded<{ targetRef: string; fromCommit: string; toCommit: string; commandId: string; verifiedBy: string | null }>>();
  const refuse = (key: 'refuseEngine' | 'refuseResume' | 'failAfterYes') => { const failure = options[key]; if (failure) { delete options[key]; throw Object.assign(new Error(failure.message), { code: failure.code }); } };
  const card = (preview: DeliveryPreview, commandId: string, extra: Partial<EffectConfirmationView>): EffectConfirmationView => ({ operation: 'deliver-integration',
    scopeId: preview.identity.scopeId, commandId, actor: { id: 'owner', issuer: 'host', subject: '1000' }, resource: REF, from: BASE, to: options.planCommit ?? COMMIT,
    runId: preview.identity.runId, taskId: preview.identity.taskId, title: 'Ship order', files: options.viewFiles ?? ['note.txt'], added: 1, removed: 1, ...extra });
  const ask = async (answer: DeliveryAnswer, view: EffectConfirmationView) => {
    views.push(view);
    if (!await answer(view)) throw Object.assign(new Error('declined'), { code: 'DELIVERY_CONFIRMATION_DECLINED' });
  };
  const port: TerminalDeliveryPort = {
    async assertAvailable() {
      if (options.personChecks !== undefined && options.personChecks-- <= 0) throw Object.assign(new Error('Delivery/adoption requires a verified human terminal.'), { code: 'DELIVERY_INTERACTIVE_REQUIRED' });
    },
    async preview(target) {
      calls.push(`preview:${target.runId}`);
      if (options.failPreview) throw Object.assign(new Error(options.failPreview.message), { code: options.failPreview.code });
      return { target, identity: { scopeId: target.scopeId, runId: target.runId, taskId: target.taskId, attemptId: 'a', layoutRevision: 'l', generation: 1 },
        files: options.diffs ? options.diffs.map(diff => ({ path: diff.path, added: 1, removed: 1 })) : [{ path: 'note.txt', added: 1, removed: 1 }], ...(options.diffs ? { diffs: options.diffs } : {}), added: 1, removed: 1, source: 'SOURCE-FINGERPRINT', base: BASE, proposal: 'P'.repeat(20), outOfScope: [],
        adoptionTargets: options.targets ?? [], verification: options.verification ?? null };
    },
    // As the real port's stored-delivery read: the delivered result's files, no integration check (no base or source).
    ...(options.previewDelivered ? { async previewDelivered(target: { scopeId: string; runId: string; taskId: string }) {
      return { target, identity: { scopeId: target.scopeId, runId: target.runId, taskId: target.taskId, attemptId: 'a', layoutRevision: 'l', generation: 1 }, files: [{ path: 'note.txt', added: 1, removed: 1 }],
        added: 1, removed: 1, source: '', base: '', proposal: '', outOfScope: [], adoptionTargets: options.targets ?? [], verification: null } as never; } } : {}),
    async deliver(preview, ids, answer) {
      // As the production port: the person check, then the candidate preparation (skipped for an already prepared candidate), then the engine.
      calls.push('available'); await port.assertAvailable();
      if (!preview.target.candidateCommandId) {
        if (options.failFirst) { const failure = options.failFirst; delete options.failFirst; throw Object.assign(new Error(failure.message), { code: failure.code }); }
        calls.push('prepare');
      }
      // As the engine: an applied command replays its durable result; its checks come next (an open record whose reference is gone is refused and stays open); an open record whose reference is published only settles (no card, no second effect).
      const record = deliveries.get(ids.delivery); if (record?.state === 'applied') { calls.push('replay'); return record.outcome; }
      refuse('refuseEngine');
      if (record) { record.state = 'applied'; calls.push('replay'); return record.outcome; }
      await ask(answer, card(preview, ids.delivery, {})); refuse('failAfterYes');
      const outcome = { ref: REF, commit: options.planCommit ?? COMMIT, commandId: ids.delivery }; deliveries.set(ids.delivery, { state: 'open', outcome, attemptId: preview.identity.attemptId }); calls.push('publish'); // claimed, then published
      if (options.failAfterPublish) { const failure = options.failAfterPublish; delete options.failAfterPublish; throw Object.assign(new Error(failure.message), { code: failure.code }); }
      deliveries.get(ids.delivery)!.state = 'applied'; return outcome;
    },
    async adopt(preview, delivery, targetRef, commandId, answer, verificationRunId, send) {
      calls.push('available'); adoptions.push({ commandId, verificationRunId, targetRef, attemptId: preview.identity.attemptId });
      // As the production port: the verification kind (configured on a first send, held on a repeat) is named before the person check; then the engine checks the allow-list before `resume`.
      const kind = verificationRunId === undefined ? undefined : send?.kind ?? options.verification?.kind;
      if (verificationRunId !== undefined && kind === undefined) throw Object.assign(new Error('no verification configured'), { code: 'ADOPTION_VERIFICATION_NOT_CONFIGURED' });
      send?.sent?.(kind); await port.assertAvailable();
      if (!(options.targets ?? []).includes(targetRef)) throw Object.assign(new Error(`target ${targetRef} denied`), { code: 'ADOPTION_TARGET_DENIED' });
      // As the engine's `resume`: the same id with another whole command (its verification kind) conflicts; an applied command replays its durable result; an open one whose branch moved only settles (no card, no second move), unless its repository or target changed.
      const record = moved.get(commandId); if (record && record.kind !== kind) throw Object.assign(new Error('ADOPTION-CONFLICT'), { code: 'ADOPTION_CONFLICT' });
      if (record?.state === 'applied') { calls.push('adopt-replay'); return record.outcome; }
      if (record) { refuse('refuseResume'); record.state = 'applied'; calls.push('adopt-replay'); return record.outcome; }
      // As the engine: a named verification Run is checked (kind, commit, bar, phase) before the branch card is asked.
      const refused = verificationRunId === undefined ? undefined : options.refuseRun?.[verificationRunId];
      if (refused) throw Object.assign(new Error(`verification ${verificationRunId} refused`), { code: refused });
      if (options.verification?.required && verificationRunId === undefined) throw Object.assign(new Error('verification required'), { code: 'ADOPTION_NOT_VERIFIED' });
      // As the engine: a required verification is checked before the branch card is asked (no answer, no move); a missing branch before any claim.
      if (options.failAdopt) throw Object.assign(new Error(options.failAdopt.message), { code: options.failAdopt.code });
      if (options.missingTargets?.includes(targetRef)) throw Object.assign(new Error(`BRANCH-MISSING ${targetRef}`), { code: 'ADOPTION_TARGET_MISSING' });
      await ask(answer, card(preview, commandId, { operation: 'adopt-integration', resource: targetRef, from: BASE, to: delivery.commit, files: [] }));
      // As the engine: the open record is claimed, then the branch moves.
      const outcome = { targetRef, fromCommit: BASE, toCommit: delivery.commit, commandId, verifiedBy: verificationRunId ?? null }; moved.set(commandId, { state: 'open', outcome, attemptId: preview.identity.attemptId, kind });
      calls.push(`adopt:${targetRef}`);
      if (options.failAfterAdopt) { const failure = options.failAfterAdopt; delete options.failAfterAdopt; throw Object.assign(new Error(failure.message), { code: failure.code }); }
      moved.get(commandId)!.state = 'applied'; return outcome;
    },
    // As the production record read (the Run view's receipts of this Attempt): only a command applied as exactly this kind for this Attempt is listed.
    async record(identity, kind, commandId) {
      recordReads.push(commandId);
      if (options.recordRead === 'unreadable') return null;
      const found = (kind === 'delivery' ? deliveries : moved).get(commandId);
      if (found?.state !== 'applied' || found.attemptId !== identity.attemptId) return null;
      return 'ref' in found.outcome ? { ref: found.outcome.ref, commit: found.outcome.commit } : { ref: found.outcome.targetRef, commit: found.outcome.toCommit };
    },
    async verificationRuns() {
      calls.push('verification-runs'); const all = options.candidates ?? [[]];
      return all[Math.min(reads++, all.length - 1)]!;
    },
    // BeUser M-32: the retained patch alone (read-only), offered when the check refused.
    ...(options.failPreview ? { async patchOnly(target: { scopeId: string; runId: string; taskId: string }) { calls.push('patch-only');
      return { target, identity: { scopeId: target.scopeId, runId: target.runId, taskId: target.taskId, attemptId: 'a', layoutRevision: 'l', generation: 1 }, files: [{ path: 'src.js', added: 1, removed: 1 }],
        diffs: [{ path: 'src.js', lines: ['@@ -1 +1 @@', '-old line', '+WORKER LINE'], hidden: 0, unavailable: null }], added: 1, removed: 1, source: '', base: BASE, proposal: '', outOfScope: [], adoptionTargets: [], verification: null, ...(options.workingTree ? { workingTree: true } : {}) } as never; } } : {}),
    // BeUser M-33: the person's set-aside records; the harness Run view then says `set-aside`, as inspection does.
    ...(options.dismissable ? { async dismiss(target: { runId: string; taskId: string }, action: 'dismiss' | 'restore') { calls.push(`${action}:${target.runId}/${target.taskId}`);
      if (action === 'dismiss') aside.add(`${target.runId}/${target.taskId}`); else aside.delete(`${target.runId}/${target.taskId}`); } } : {}),
  };
  return { port, calls, views, adoptions, aside, recordReads };
}

/** A real Workline whose /do admits one Run (no approval); the Run then reaches acceptance with a patch awaiting delivery. */
function harness(options: PortOptions & { port?: boolean; scopeRuns?: readonly RunView[]; fullscreen?: boolean; rows?: number; decisionArmMs?: number } = {}) {
  let current: RunView = run(RUNNING, 'active');
  const recorded = recordingPort(options), pending = pendingBrainFixture();
  const withAside = (view: RunView): RunView => ({ ...view, tasks: view.tasks.map(task => recorded.aside.has(`${view.runId}/${task.id}`) && task.resultBrief?.deliveryOutlook === 'awaiting-delivery'
    ? { ...task, resultBrief: { ...task.resultBrief, setAside: true } } : task) });
  const ledger = { scopeId: 's', workerHeartbeatMs: 60_000, listRunIds: async () => (options.scopeRuns ?? [current]).map(item => item.runId),
    inspectRun: async (id: string) => withAside(options.scopeRuns?.find(item => item.runId === id) ?? current),
    listWorkers: async () => ({ schemaVersion: 1, scopeId: 's', sources: [] }), listApprovalPage: async () => ({ items: [], nextAfter: null }) } as unknown as WorklineLedgerPorts;
  const view = mountWorkline({ labels: { ...WORKLINE_TEST_LABELS, windows: SLASH_WINDOW_TEST_LABELS, focus, work: EN, delivery: WORDS }, ledger, pollMs: 25, maxTrackedRuns: 4,
    ...(options.port === false ? {} : { delivery: { port: recorded.port, confirmTimeoutMs: 60_000 } }),
    doPlan: { planning: 'PLANNING', cancelHint: 'CANCEL', requestHint: 'REQUEST', lines: () => ['PLAN-RESULT'],
      plan: async () => ({ ...pending, run: current, proposal: { ...pending.proposal, status: 'accepted', approval: null } }) },
    ...(options.fullscreen ? { fullscreen: true } : {}), decisionArmMs: options.decisionArmMs ?? 0 }, 160, { rows: options.rows ?? 48 });
  mounted.push(view.instance);
  return { view, ...recorded, armMs: options.decisionArmMs ?? 0, set: (next: RunView) => { current = next; } };
}
type Harness = ReturnType<typeof harness>;
const frame = (h: Harness) => h.view.stdout.frame;
const transcript = (h: Harness) => h.view.stdout.text;
/** Window rows hard-wrap long exact lines at the frame width: compare without whitespace and frame borders. */
const squeeze = (text: string) => text.replace(/[│┃\s]+/gu, '');
const press = async (h: Harness, keys: string, ms = 60) => { h.view.stdin.write(keys); await settle(ms); };
/** Types keys and waits for what they should show (no fixed time); `typedHint` shows once a refused window has processed a single `y` as typed text. */
const type = async (h: Harness, keys: string, done: () => boolean, label: string) => { h.view.stdin.write(keys); await until(done, label); };
const typedHint = (h: Harness) => squeeze(frame(h)).includes(squeeze(decisionArmLabels('en').typedText));
/** DW: the window says the held command's outcome is not known yet (the frame wraps long rows). */
const unknownShown = (h: Harness) => squeeze(frame(h)).includes(squeeze('is not known yet (it may already have taken effect)'));
/** /do admits the Run; its automatic result and /tasks windows are closed explicitly, as a person would. */
async function admit(h: Harness) {
  await settle(80); await press(h, '/do process order\r');
  await until(() => frame(h).includes('PLAN-RESULT'), 'result window'); await press(h, CTRL_O, h.armMs + 60); await press(h, ESC);
  await until(() => frame(h).includes(EN.live!.tasksTitle), 'automatic /tasks'); await press(h, CTRL_O, h.armMs + 60); await press(h, ESC);
  await until(() => frame(h).includes(`ORDER-TASK · r · ${EN.jobs!.runStates['running']}`), 'running row');
}
const windowTitle = 'Delivery · ORDER-TASK';

describe('delivery window — pure rules', () => {
  it('lists only accepted, work-input tasks of finished Runs whose patch awaits delivery', () => {
    const colliding = awaitingDeliveryTargets(collidingDeliveries(), 'FALLBACK');
    expect.soft(colliding.map(({ runId, taskId }) => [runId, taskId])).toEqual([['r:part', 'task'], ['r', 'part:task']]);
    expect(new Set(colliding.map(target => target.key)).size).toBe(2);
    expect(awaitingDeliveryTargets([awaiting('a'), run(RUNNING, 'accepted', 'awaiting-delivery', 'b'), run(COMPLETED, 'accepted', 'none', 'c'), run(COMPLETED, 'failed', 'awaiting-delivery', 'd'),
      { ...awaiting('e'), tasks: [{ ...awaiting('e').tasks[0]!, taskBrief: { ...awaiting('e').tasks[0]!.taskBrief!, task: null } }] } as RunView], 'FALLBACK').map(target => target.runId)).toEqual(['a']);
    expect(awaitingDeliveryTargets([awaiting('a', 'First line\nsecond')], 'FALLBACK')[0]).toMatchObject({ key: 'delivery:["s","a","task"]', title: 'First line' });
    // F2-5: the Brain's title wins over the instruction (the summary after delivery names the title, never the whole request).
    const titled = awaiting('a', 'Append the sixth line to notlar.txt with this exact wording');
    expect(awaitingDeliveryTargets([{ ...titled, tasks: [{ ...titled.tasks[0]!, taskBrief: { ...titled.tasks[0]!.taskBrief!, title: 'Add a line' } }] } as RunView], 'FALLBACK')[0]!.title).toBe('Add a line');
  });
  it('BeUser M-25/DR2-07: a delivered, not adopted result is offered for its adoption step with its delivery command and commit; adopted or undelivered ones are not', () => {
    const withDelivery = (id: string, state: string) => { const value = run(COMPLETED, 'accepted', undefined, id);
      return { ...value, tasks: [{ ...value.tasks[0]!, resultBrief: { runDelivery: { state, commit: 'c'.repeat(40), commandId: `delivery-${id}`, targetRef: `refs/deckent/deliveries/${id}` } } }] } as unknown as RunView; };
    expect(deliveredTargets([withDelivery('a', 'delivered'), withDelivery('b', 'adopted'), withDelivery('c', 'integrated'), awaiting('d')], 'FALLBACK'))
      .toEqual([expect.objectContaining({ runId: 'a', taskId: 'task', delivered: { ref: 'refs/deckent/deliveries/a', commit: 'c'.repeat(40), commandId: 'delivery-a' } })]);
  });
  it('matches a consent only to the same operation, ids, command, file set and base (delivery) or branch and commit (adoption)', () => {
    const view = { operation: 'deliver-integration', scopeId: 's', commandId: 'd', actor: { id: 'o', issuer: 'i', subject: 's' }, resource: REF, from: BASE, to: COMMIT,
      runId: 'r', taskId: 't', title: 'x', files: ['b', 'a'], added: 1, removed: 1 } as const;
    const consent = { operation: 'deliver-integration', scopeId: 's', runId: 'r', taskId: 't', commandId: 'd', files: ['a', 'b'], from: BASE } as const;
    expect(consentMatches(consent, view)).toBe(true);
    for (const changed of [{ files: ['a'] }, { files: ['a', 'b', 'c'] }, { from: 'e'.repeat(40) }, { commandId: 'other' }, { runId: 'x' }, { operation: 'adopt-integration' as const }])
      expect(consentMatches(consent, { ...view, ...changed })).toBe(false);
    const adopt = { operation: 'adopt-integration', scopeId: 's', runId: 'r', taskId: 't', commandId: 'a', resource: 'refs/heads/main', to: COMMIT } as const;
    expect(consentMatches(adopt, { ...view, operation: 'adopt-integration', commandId: 'a', resource: 'refs/heads/main', files: [] })).toBe(true);
    expect(consentMatches(adopt, { ...view, operation: 'adopt-integration', commandId: 'a', resource: 'refs/heads/other', files: [] })).toBe(false);
    expect(consentMatches(adopt, { ...view, operation: 'adopt-integration', commandId: 'a', resource: 'refs/heads/main', to: 'f'.repeat(40), files: [] })).toBe(false);
    // R9p: a working-tree yes binds every path's before/after digest too.
    const changes = [{ path: 'a', before: 'x', after: 'y' }];
    expect(consentMatches({ ...consent, changes }, { ...view, changes })).toBe(true);
    expect(consentMatches({ ...consent, changes }, { ...view, changes: [{ path: 'a', before: 'x', after: 'z' }] })).toBe(false);
    // B2-9: an old consent without digests needs a fresh yes for a card that carries them.
    expect(consentMatches(consent, { ...view, changes })).toBe(false);
    expect(consentMatches({ ...consent, changes }, view)).toBe(false);
    expect(consentMatches(consent, { ...view, changes: [] })).toBe(false);
    expect(consentMatches({ ...consent, changes: [] }, { ...view, changes: [] })).toBe(true);
    const ordered = [{ path: 'a', before: null, after: 'y' }, { path: 'b', before: 'x', after: null }];
    expect(consentMatches({ ...consent, changes: ordered }, { ...view, changes: ordered.map(({ path, before, after }) => ({ after, path, before })) })).toBe(true);
    for (const asked of [ordered.toReversed(), ordered.slice(1), [{ ...ordered[0]!, path: 'other' }, ordered[1]!],
      [{ ...ordered[0]!, before: 'x' }, ordered[1]!], [ordered[0]!, { ...ordered[1]!, after: 'y' }]])
      expect(consentMatches({ ...consent, changes: ordered }, { ...view, changes: asked })).toBe(false);
  });
});

describe('verification candidates (cli-terminal port, read-only)', () => {
  const identity = { scopeId: 's', runId: 'r', taskId: 'task', attemptId: 'a', layoutRevision: 'l', generation: 1 };
  const preview = { identity } as unknown as DeliveryPreview;
  const task = (kind: string, phase: string, id = 'check') => ({ id, kind, phase });
  function project(verification: unknown) {
    const root = mkdtempSync(join(tmpdir(), 'deckent-verify-candidates-')); mkdirSync(join(root, '.deckent'));
    writeFileSync(join(root, '.deckent', 'config.json'), JSON.stringify({ execution: { docker: { executable: 'docker', imageId: `sha256:${'a'.repeat(64)}`, memoryBytes: 2147483648, pids: 128, cpus: 2, logMaxSizeKiB: 1024, logMaxFiles: 2,
      tmpBytes: 1048576, deadlineMs: 60000, controlTimeoutMs: 5000, outputBytes: 65536 }, git: { gitExecutable: 'git', timeoutMs: 5000 }, adoption: { targets: ['refs/heads/main'], ...(verification ? { verification } : {}) } } }));
    return root;
  }
  const bar = { kind: 'verify', required: true, criteria: [{ evaluator: { id: 'process-exit', version: 1 }, parameters: { acceptedExitCodes: [0] } }] };
  function port(root: string, pages: readonly (readonly string[])[], views: Readonly<Record<string, readonly ReturnType<typeof task>[]>>, reader = true) {
    const inventoryCalls: (string | null)[] = [], inspected: string[] = [];
    const handlers = { inspectInventory: async (_root: string, query: { after: string | null }) => {
      inventoryCalls.push(query.after); const index = query.after === null ? 0 : Number(query.after);
      return { schemaVersion: 1, layout: {}, page: { entries: (pages[index] ?? []).map(runId => ({ identity: { ...identity, runId } })), nextAfter: index + 1 < pages.length ? String(index + 1) : null } };
    }, previewWorkspacePatch: async () => ({}), checkWorkspaceIntegration: async () => ({}), prepareWorkspaceIntegration: async () => ({}), renderUnifiedDiff: () => '',
      interactiveDelivery: () => ({}), ...(reader ? { inspectRun: async (_root: string, query: { runId: string }) => {
        inspected.push(query.runId); return { schemaVersion: 1, layout: {}, run: views[query.runId] ? { runId: query.runId, tasks: views[query.runId] } : null };
      } } : {}) };
    return { port: terminalDeliveryPort(root, handlers as never, { env: homeEnv(join(root, 'home')) })!, inventoryCalls, inspected };
  }

  it('lists only accepted one-task Runs of the configured kind; never the delivering Run, another kind, two tasks or an unfinished/failed task', async () => {
    const { port: subject, inspected } = port(project(bar), [['r', 'v-ok', 'v-two', 'v-kind'], ['v-failed', 'v-evaluating', 'v-ok', 'v-missing']], {
      r: [task('verify', 'accepted')], 'v-ok': [task('verify', 'accepted')], 'v-two': [task('verify', 'accepted'), task('verify', 'accepted', 'second')],
      'v-kind': [task('coding', 'accepted')], 'v-failed': [task('verify', 'failed')], 'v-evaluating': [task('verify', 'evaluating')] });
    expect(await subject.verificationRuns(preview)).toEqual([{ runId: 'v-ok', taskId: 'check' }]);
    expect(inspected).not.toContain('r'); expect(inspected.filter(id => id === 'v-ok')).toHaveLength(1); // the delivering Run is never read; each Run once
  });

  it('stops reading the inventory at the scan bound', async () => {
    const ids = Array.from({ length: 450 }, (_, index) => `v-${index}`), pages = [ids.slice(0, 150), ids.slice(150, 300), ids.slice(300)];
    const { port: subject, inventoryCalls, inspected } = port(project(bar), pages, Object.fromEntries(ids.map(id => [id, [task('verify', 'accepted')]])));
    expect(await subject.verificationRuns(preview)).toHaveLength(200);
    expect(inventoryCalls).toEqual([null, '1']); expect(inspected).toHaveLength(200);
  });

  it('says why instead of "none exists": no configured kind, or no Run reader in this terminal', async () => {
    await expect(port(project(null), [['v-ok']], { 'v-ok': [task('verify', 'accepted')] }).port.verificationRuns(preview)).rejects.toMatchObject({ code: 'ADOPTION_VERIFICATION_NOT_CONFIGURED' });
    await expect(port(project(bar), [['v-ok']], {}, false).port.verificationRuns(preview)).rejects.toMatchObject({ code: 'INVENTORY_UNAVAILABLE' });
    // Owner 11-30: what the Run view lists for one command, shown only: applied under exactly this kind, command id and Attempt; anything else is null.
    expect(port(project(bar), [], {}, false).port.record).toBeUndefined();
    const receipt = (state: string, commandId = 'cmd') => ({ state, commit: COMMIT, commandId, targetRef: REF });
    const delivery = (...receipts: ReturnType<typeof receipt>[]) => ({ ...receipts.at(-1)!, receipts });
    const read = async (runDelivery: unknown, attemptId: string | null = 'a', kind: 'delivery' | 'adoption' = 'delivery') => port(project(bar), [], { r: [{ id: 'task', kind: 'coding', phase: 'accepted',
      ...(attemptId === null ? {} : { resultBrief: { attemptId, runDelivery } }) }] } as never).port.record!(identity, kind, 'cmd');
    expect([await read(null, null), await read(delivery(receipt('delivered')), 'other'), await read(null), await read(delivery(receipt('delivered', 'other-command')))]).toEqual([null, null, null, null]);
    expect([await read(delivery(receipt('delivering'))), await read(delivery(receipt('delivered', 'delivery-cmd'), receipt('adopting')), 'a', 'adoption')]).toEqual([null, null]);
    // The same id applied as the other kind is not this command.
    expect([await read(delivery(receipt('delivered')), 'a', 'adoption'), await read(delivery(receipt('adopted')))]).toEqual([null, null]);
    expect([await read(delivery({ ...receipt('delivered'), schemaVersion: 2, application: 'working-tree' } as never)), await read(receipt('delivered')),
      await read(delivery(receipt('adopted')), 'a', 'adoption')]).toEqual([0, 1, 2].map(() => ({ ref: REF, commit: COMMIT })));
    expect([await read(delivery(receipt('integrated'))), await read(delivery(receipt('rolled-back')))]).toEqual([null, null]);
    // DW round 4: an adoption's first send reads the configured kind and names it before the command is sent; a repeat sends its held kind unchanged, with no configuration read (the adoption application checks it against today's policy).
    const commands: Record<string, unknown>[] = [], kinds: (string | undefined)[] = [], delivered = { ref: REF, commit: COMMIT, commandId: 'd' };
    const adopter = (root: string) => terminalDeliveryPort(root, { inspectInventory: async () => ({}), previewWorkspacePatch: async () => ({}), checkWorkspaceIntegration: async () => ({}),
      prepareWorkspaceIntegration: async () => ({}), renderUnifiedDiff: () => '', interactiveDelivery: () => ({ async assertAvailable() {}, async adopt(_root: string, command: Record<string, unknown>) {
        commands.push(command); return { targetRef: 'refs/heads/main', fromCommit: BASE, toCommit: COMMIT, status: 'adopted', verification: { status: 'verified', runId: 'v-1' } }; } }) } as never,
    { env: homeEnv(join(root, 'home')) })!;
    await adopter(project(bar)).adopt(preview, delivered, 'refs/heads/main', 'a-1', async () => true, 'v-1', { sent: kind => { kinds.push(kind); } });
    const repeat = await adopter(project(null)).adopt(preview, delivered, 'refs/heads/main', 'a-1', async () => true, 'v-1', { kind: 'verify' }).then(() => 'sent', (error: DeckentError) => error.code);
    expect([kinds, repeat, commands.map(command => command['verificationKind'])]).toEqual([['verify'], 'sent', ['verify', 'verify']]);
  });
});

describe('queue preparation without a work target (cli-terminal port)', () => {
  it('refuses with its own work-target message, in English and Turkish, before anything is queued', async () => {
    const root = mkdtempSync(join(tmpdir(), 'deckent-queue-no-target-')); mkdirSync(join(root, '.deckent'));
    writeFileSync(join(root, '.deckent', 'config.json'), JSON.stringify({ execution: { docker: { executable: 'docker', imageId: `sha256:${'a'.repeat(64)}`, memoryBytes: 2147483648, pids: 128, cpus: 2,
      logMaxSizeKiB: 1024, logMaxFiles: 2, tmpBytes: 1048576, deadlineMs: 60000, controlTimeoutMs: 5000, outputBytes: 65536 }, git: { gitExecutable: 'git', timeoutMs: 5000 }, adoption: { targets: ['refs/heads/main'] } } }));
    const identity = { scopeId: 's', runId: 'r', taskId: 'task', attemptId: 'a', layoutRevision: 'l', generation: 1 }, enqueued: unknown[] = [];
    const handlers = { inspectInventory: async () => ({ schemaVersion: 1, layout: {}, page: { entries: [{ identity }], nextAfter: null } }),
      previewWorkspacePatch: async () => ({}), checkWorkspaceIntegration: async () => ({}), prepareWorkspaceIntegration: async () => ({}), renderUnifiedDiff: () => '', interactiveDelivery: () => ({}),
      deliveryQueue: { async enqueueTargetQueue(input: unknown) { enqueued.push(input); throw new Error('must-not-enqueue'); } }, confirmDeliveryQueue: async () => { throw new Error('must-not-confirm'); } };
    const subject = terminalDeliveryPort(root, handlers as never, { env: homeEnv(join(root, 'home')) })!;
    let sent = 0; // owner 11-30: refused before the request could leave the process, so the window holds nothing
    const refusal = await subject.queue!.prepareCurrent({ scopeId: 's', runId: 'r', taskId: 'task' } as never, 'terminal-queue-1', { sent: () => { sent++; } }).catch((error: unknown) => error as DeckentError);
    expect(refusal).toMatchObject({ code: 'QUEUE_WORK_TARGET_REQUIRED' }); expect(enqueued).toEqual([]); expect(sent).toBe(0);
    // Not the verified-terminal text: it names the missing setting, the command and the /config panel.
    const [en, tr] = (['en', 'tr'] as const).map(locale => ErrorRegistry.get('QUEUE_WORK_TARGET_REQUIRED', locale)!.message);
    for (const message of [en!, tr!]) {
      expect(message).toContain('deckent config set execution.workTargets'); expect(message).toContain('/config');
      expect(message).not.toBe(ErrorRegistry.get('QUEUE_AUTHORITY_REQUIRED', 'en')!.message);
    }
    expect(en).toContain('No work target is configured'); expect(tr).toContain('çalışma hedefi');
    expect(tr).not.toContain('doğrulanmış gerçek terminal'); expect(en).not.toContain('verified controlling terminal');
  });
});

// Owner 2026-10-18 (A): the verified-terminal /deliver window always asks for the one bounded service re-attempt on its queue enqueue, unless the installation disables re-attempts (`targetQueue.reattempts: 0`): then neither the intent is recorded nor the line shown.
/** The real cli-terminal port over a tmp installation with one work target; the queue client records each enqueue request. */
function realQueuePort(targetQueue?: Readonly<{ reattempts: number }>, refusePreview = false, enqueueError?: Error) {
  const root = mkdtempSync(join(tmpdir(), 'deckent-queue-intent-')); mkdirSync(join(root, '.deckent'));
  writeFileSync(join(root, '.deckent', 'config.json'), JSON.stringify({ ...(targetQueue ? { targetQueue } : {}), execution: { docker: { executable: 'docker', imageId: `sha256:${'a'.repeat(64)}`, memoryBytes: 2147483648, pids: 128, cpus: 2,
    logMaxSizeKiB: 1024, logMaxFiles: 2, tmpBytes: 1048576, deadlineMs: 60000, controlTimeoutMs: 5000, outputBytes: 65536 }, git: { gitExecutable: 'git', timeoutMs: 5000 }, adoption: { targets: ['refs/heads/integration'] }, // a branch the queue accepts (BeUser DR2-06 refuses others before enqueue)
    workTargets: { schemaVersion: 1, targets: [{ id: 'app', kind: 'git', path: join(root, 'target'), baseRef: 'refs/heads/integration' }] } } }));
  const identity = { scopeId: 's', runId: 'r', taskId: 'task', attemptId: 'a', layoutRevision: 'l', generation: 1 }, enqueued: Record<string, unknown>[] = [];
  const handlers = { inspectInventory: async () => ({ schemaVersion: 1, layout: {}, page: { entries: [{ identity }], nextAfter: null } }),
    previewWorkspacePatch: async () => ({ patch: { changes: [] } }),
    checkWorkspaceIntegration: async () => { if (refusePreview) throw Object.assign(new Error('base advanced'), { code: 'PATCH_BASE_ADVANCED' }); return { observation: { source: 'SRC', head: BASE }, proposal: 'PROP', scope: { status: 'in-scope' } }; },
    prepareWorkspaceIntegration: async () => { throw new Error('must-not-prepare'); }, renderUnifiedDiff: () => '', interactiveDelivery: () => ({}),
    deliveryQueue: { async enqueueTargetQueue(input: Record<string, unknown>) { enqueued.push(input); if (enqueueError) throw enqueueError; if (refusePreview) throw new Error('queue-recorded'); return { recorded: true }; } },
    confirmDeliveryQueue: async () => { throw new Error('must-not-confirm'); } };
  return { subject: terminalDeliveryPort(root, handlers as never, { env: homeEnv(join(root, 'home')) })!, enqueued };
}
describe('delivery intent on the queue enqueue (cli-terminal port)', () => {
  async function enqueueThroughPort(targetQueue?: Readonly<{ reattempts: number }>) {
    const { subject, enqueued } = realQueuePort(targetQueue), target = { scopeId: 's', runId: 'r', taskId: 'task', key: 'k', title: 't' };
    const preview = await subject.preview(target), reattempt = await subject.queue!.reattempt();
    await subject.queue!.prepareCurrent(target, 'terminal-queue-1');
    return { preview, reattempt, enqueued };
  }
  it('sends deliveryIntent "service-reattempt" by default and the preview marks the line; the enqueue is otherwise unchanged', async () => {
    const { preview, reattempt, enqueued } = await enqueueThroughPort();
    expect(preview).toMatchObject({ queueTarget: 'refs/heads/integration', reattempt: true }); expect(reattempt).toBe(true);
    expect(enqueued).toEqual([{ schemaVersion: 1, commandId: 'terminal-queue-1', identity: { scopeId: 's', runId: 'r', taskId: 'task', attemptId: 'a', layoutRevision: 'l', generation: 1 },
      target: { kind: 'git-ref', id: 'refs/heads/integration' }, deliveryIntent: 'service-reattempt' }]);
    // Owner 11-30: `sent` names exactly the request right before it leaves the process; only a BUSY answer (refused at the service's admission) says it was never accepted; a repeat sends its own request unchanged (nothing resolved again).
    const target = { scopeId: 's', runId: 'r', taskId: 'task', key: 'k', title: 't' }, events: string[] = [];
    const send = { sent: (request: QueueRequest) => { events.push(`sent:${request.identity.attemptId}:${request.target}:${request.reattempt}`); }, unaccepted: () => { events.push('unaccepted'); } };
    const busy = realQueuePort(undefined, false, ErrorRegistry.createError('RUNTIME_SERVICE_BUSY')), lost = realQueuePort(undefined, false, new Error('RESPONSE-LOST'));
    await expect(busy.subject.queue!.prepareCurrent(target, 'q-busy', send)).rejects.toMatchObject({ code: 'RUNTIME_SERVICE_BUSY' });
    await expect(lost.subject.queue!.prepareCurrent(target, 'q-lost', send)).rejects.toThrow('RESPONSE-LOST');
    expect(events).toEqual(['sent:a:refs/heads/integration:true', 'unaccepted', 'sent:a:refs/heads/integration:true']);
    const held = { identity: { scopeId: 's', runId: 'r', taskId: 'task', attemptId: 'first', layoutRevision: 'l', generation: 1 }, target: 'refs/heads/held', reattempt: false };
    await expect(lost.subject.queue!.prepareCurrent(target, 'q-held', { request: held })).rejects.toThrow('RESPONSE-LOST');
    expect(lost.enqueued.at(-1)).toEqual({ schemaVersion: 1, commandId: 'q-held', identity: held.identity, target: { kind: 'git-ref', id: 'refs/heads/held' } });
  });
  it('targetQueue.reattempts 0: no intent in the enqueue (the record states the truth) and no line', async () => {
    const { preview, reattempt, enqueued } = await enqueueThroughPort({ reattempts: 0 });
    expect(preview.queueTarget).toBe('refs/heads/integration'); expect(preview).not.toHaveProperty('reattempt'); expect(reattempt).toBe(false);
    expect(enqueued).toHaveLength(1); expect(enqueued[0]).not.toHaveProperty('deliveryIntent');
  });
  it('the line is one catalog sentence in English and Turkish, shown with a queue target only', () => {
    const entry = { target: { key: 'k', scopeId: 's', runId: 'r', taskId: 'task', title: 't' }, stage: { kind: 'ready' } as const, delivered: null, adopted: null, selected: 0,
      preview: { target: { key: 'k', scopeId: 's', runId: 'r', taskId: 'task', title: 't' }, identity: { scopeId: 's', runId: 'r', taskId: 'task', attemptId: 'a', layoutRevision: 'l', generation: 1 },
        files: [], added: 0, removed: 0, source: 'SRC', base: BASE, proposal: 'PROP', outOfScope: [], adoptionTargets: [], verification: null } as DeliveryPreview };
    const texts = (preview: DeliveryPreview, locale: 'en' | 'tr') => deliveryLines({ ...entry, preview }, deliveryWindowLabels(locale)).map(row => row.spans.map(part => part.text).join(''));
    const queued = { ...entry.preview, queueTarget: 'refs/heads/integration', reattempt: true } as const;
    expect(texts(queued, 'en')).toContain('If the target moves on, deckent re-attempts this once on the new base; your cards still decide.');
    expect(texts(queued, 'tr')).toContain('Hedef ilerlerse deckent bunu yeni tabanda bir kez yeniden dener; kararı yine kartlarınız verir.');
    for (const preview of [entry.preview, { ...entry.preview, queueTarget: 'refs/heads/integration' }, { ...entry.preview, reattempt: true } as const])
      for (const locale of ['en', 'tr'] as const) expect(texts(preview, locale)).not.toContain(deliveryWindowLabels(locale).reattempt);
    // R9p: working-tree mode names the file write instead of the reference; a preview without an integration check (delivered) names no base or source.
    const files = { ...entry.preview, workingTree: true } as const, words = deliveryWindowLabels('tr');
    expect(texts(files, 'tr')).toContain(words.whereFiles); expect(texts(files, 'tr')).not.toContain(words.where);
    expect(texts({ ...files, source: '', base: '' }, 'tr').join('\n')).not.toMatch(/Uyum kontrolü|\{base\}|\{source\}/u);
  });
});

describe('delivery window on the real Workline', () => {
  it('appears on acceptance without taking the composer; composer y never confirms; Ctrl+O then y checks, prepares and delivers once', async () => {
    const h = harness(); await admit(h);
    h.set(awaiting());
    await until(() => frame(h).includes(windowTitle) && frame(h).includes('note.txt | +1 -1'), 'self-appearing window');
    expect(frame(h)).toContain('INPUT-FOCUS'); expect(frame(h)).toContain(`ORDER-TASK · ${EN.activeWork!.deliveryWaiting}`);
    expect(frame(h)).toContain(`affected files match base ${BASE.slice(0, 12)}`); expect(frame(h)).toContain('refs/deckent/deliveries/');
    // Keys on screen only while they count (TERMINAL-SABIT-DUZEN): behind the composer the window says how to reach it instead.
    expect(frame(h)).not.toContain(WORDS.hints); expect(h.calls).toEqual(['preview:r']);
    expect(frame(h)).toContain('DECIDE-HINT'); // the waiting decision window says how to reach it
    // A composer keystroke is typing, never a confirmation.
    await press(h, 'y'); await press(h, 'es-draft'); expect(frame(h)).toContain('yes-draft'); expect(h.calls).toEqual(['preview:r']); await press(h, CTRL_U);
    await press(h, CTRL_O); expect(frame(h)).toContain('WINDOW-FOCUS'); expect(frame(h)).not.toContain('DECIDE-HINT'); expect(frame(h)).toContain(WORDS.hints);
    await press(h, 'y', 120);
    await until(() => frame(h).includes(`Delivered: commit ${COMMIT}`), 'delivered result line');
    expect(h.calls).toEqual(['preview:r', 'available', 'prepare', 'publish']);
    // One answer, consumed by the port's card that matched what was shown: no second card was needed.
    expect(h.views).toHaveLength(1); expect(frame(h)).not.toContain(WORDS.confirmBody);
    expect(transcript(h)).toContain(`Delivered ORDER-TASK: commit ${COMMIT.slice(0, 12)} at ${REF}`);
    expect(frame(h)).not.toContain(WORDS.adoptHints); // no adoption targets configured: no branch choice at all
    await press(h, '\r', 100);
    expect(frame(h)).not.toContain(windowTitle); expect(frame(h)).not.toContain(`ORDER-TASK · ${EN.activeWork!.deliveryWaiting}`);
    await press(h, 'after'); expect(frame(h)).toContain('after'); await press(h, CTRL_U); // the composer holds input again
    await press(h, '/deliver\r', 150);
    await until(() => frame(h).includes(WORDS.none), 'nothing more to deliver'); // a task delivered in this session is never offered again
  });

  it('n and Esc write nothing, leave the task waiting in the strip, and the strip reopens it in the foreground', async () => {
    const h = harness(); await admit(h); h.set(awaiting());
    await until(() => frame(h).includes(windowTitle) && frame(h).includes('DECIDE-HINT'), 'window ready');
    await press(h, CTRL_O); await press(h, 'n', 100);
    expect(frame(h)).not.toContain(windowTitle); expect(h.calls).toEqual(['preview:r']);
    expect(transcript(h)).toContain('Delivery left waiting: ORDER-TASK. /deliver opens it again.');
    expect(frame(h)).toContain(`ORDER-TASK · ${EN.activeWork!.deliveryWaiting}`);
    await press(h, CTRL_T); await press(h, '\r', 120); // the waiting delivery is the first row after /do
    await until(() => frame(h).includes(windowTitle) && frame(h).includes(WORDS.hints), 'reopened');
    expect(frame(h)).toContain('WINDOW-FOCUS'); // a person-opened window takes focus
    await press(h, ESC, 100);
    expect(frame(h)).not.toContain(windowTitle); expect(h.calls.filter(call => call !== 'preview:r')).toEqual([]);
    // Owner 11-30: the Run view's receipt of the held command settles nothing (a filtered view proves nothing): the window keeps the command, r only shows that receipt for this Attempt, and the command's own y (the engine replays its durable result) settles it; it is never left "waiting".
    const held = harness({ failAfterPublish: { code: 'LEDGER_UNAVAILABLE', message: 'FINISH-FAILED' }, previewDelivered: true, targets: ['refs/heads/main'],
      failAfterAdopt: { code: 'LEDGER_UNAVAILABLE', message: 'ADOPT-FINISH-FAILED' } }); await admit(held); held.set(awaiting());
    await until(() => frame(held).includes(windowTitle) && frame(held).includes('DECIDE-HINT'), 'window ready');
    await type(held, CTRL_O, () => frame(held).includes(focus.window), 'window focus'); await type(held, 'y', () => frame(held).includes('FINISH-FAILED'), 'late failure');
    await type(held, ESC, () => !frame(held).includes(windowTitle), 'closed');
    await type(held, '/deliver\r', () => frame(held).includes(windowTitle) && unknownShown(held), 'reopened on the held command');
    const receipt = awaiting(); held.set({ ...receipt, tasks: [{ ...receipt.tasks[0]!, resultBrief: { runDelivery: { schemaVersion: 2, application: 'reference-only', state: 'delivered', commit: COMMIT,
      commandId: held.views[0]!.commandId, targetRef: REF } } }] } as unknown as RunView);
    await type(held, ESC, () => !frame(held).includes(windowTitle), 'closed before the receipt');
    await type(held, '/deliver\r', () => frame(held).includes(WORDS.heldHints) && unknownShown(held), 'the receipt settles nothing');
    // The engine's own record is still open (its finish failed): r says the result is not known yet and starts nothing.
    await type(held, 'r', () => squeeze(frame(held)).includes(squeeze(`This view does not confirm command ${held.views[0]!.commandId} as applied`)), 'r shows the record only');
    expect(unknownShown(held)).toBe(true); expect(held.calls.filter(call => call === 'replay')).toHaveLength(0);
    await type(held, 'y', () => squeeze(frame(held)).includes(squeeze(`Delivered: commit ${COMMIT}`)) && frame(held).includes(WORDS.adoptHints), 'its own y settles it');
    // DW round 4: what r showed belongs to that delivery command: the adoption held next shows its own notice, never that read.
    await type(held, 'y', () => frame(held).includes('ADOPT-FINISH-FAILED') && unknownShown(held), 'the adoption held next');
    expect(squeeze(frame(held))).not.toContain(squeeze(`does not confirm command ${held.views[0]!.commandId}`));
    await type(held, ESC, () => !frame(held).includes(windowTitle), 'closed after the receipt');
    expect(transcript(held)).not.toContain('Delivery left waiting'); expect(held.calls.filter(call => call === 'publish')).toHaveLength(1);
    // DW round 6: once the receipt lists the adoption, /deliver opens it from its hold: title, closing line and strip name the task, never its old row label.
    held.set({ ...receipt, tasks: [{ ...receipt.tasks[0]!, resultBrief: { runDelivery: { schemaVersion: 2, application: 'reference-only', state: 'adopted', commit: COMMIT, commandId: held.adoptions[0]!.commandId, targetRef: 'refs/heads/main' } } }] } as unknown as RunView);
    await type(held, '/deliver\r', () => frame(held).includes(windowTitle) && unknownShown(held), 'opened from its hold'); expect(frame(held)).not.toContain('(delivered, not adopted)'); expect(frame(held)).toContain(`${windowTitle} · ${EN.activeWork!.deliveryUnknown}`);
    await type(held, ESC, () => !frame(held).includes(windowTitle), 'closed from its hold'); expect(squeeze(frame(held))).toContain(squeeze(`ORDER-TASK: the outcome of command ${held.adoptions[0]!.commandId} is not known yet`)); expect(frame(held)).toContain(`ORDER-TASK · ${EN.activeWork!.deliveryUnknown}`); expect(frame(held)).not.toContain('not adopted)');
    // Owner 11-30: a receipt read while the delivery call still runs settles nothing and no record is read on its error path: the late error after its yes keeps the command held ("not known yet"), never "not done".
    const race = harness(), deliverOf = race.port.deliver; let failNow = () => {}, started = false; const gate = new Promise<void>(resolve => { failNow = resolve; });
    race.port.deliver = async (...args) => { started = true; await deliverOf(...args); await gate; throw Object.assign(new Error('LATE-ERROR'), { code: 'LEDGER_UNAVAILABLE' }); };
    await admit(race); race.set(awaiting()); await until(() => frame(race).includes(windowTitle) && frame(race).includes('DECIDE-HINT'), 'window ready');
    await type(race, CTRL_O, () => frame(race).includes(focus.window), 'window focus'); await type(race, 'y', () => started && race.views.length === 1, 'delivery running');
    const raced = awaiting(); race.set({ ...raced, tasks: [{ ...raced.tasks[0]!, resultBrief: { runDelivery: { schemaVersion: 2, application: 'reference-only', state: 'delivered', commit: COMMIT,
      commandId: race.views[0]!.commandId, targetRef: REF } } }] } as unknown as RunView);
    await type(race, CTRL_O, () => frame(race).includes(focus.composer), 'composer focus'); await type(race, '/deliver\r', () => frame(race).includes(focus.window), 'the receipt read meanwhile');
    failNow(); await until(() => !frame(race).includes(WORDS.working) && frame(race).includes('LATE-ERROR') && unknownShown(race), 'the late error keeps it held');
    expect(race.recordReads).toEqual([]); expect(race.calls.filter(call => call === 'publish')).toHaveLength(1);
    // Its record lists it delivered for this Attempt: r shows exactly that and still holds it (no release, no reload, no new command).
    await type(race, 'r', () => squeeze(frame(race)).includes(squeeze(`Recorded as delivered for this Attempt: command ${race.views[0]!.commandId}, commit ${COMMIT.slice(0, 12)}`)), 'r shows the record');
    expect(unknownShown(race)).toBe(true); expect(race.recordReads).toEqual([race.views[0]!.commandId]); expect(race.calls.filter(call => call === 'publish')).toHaveLength(1);
  });

  it('keeps both colon-containing deliveries in the pending strip and opens the selected one', async () => {
    const [first, second] = collidingDeliveries(), scopeRuns = [first!];
    const h = harness({ scopeRuns }); await settle(80);
    await press(h, '/deliver\r');
    await until(() => frame(h).includes('Delivery · FIRST-COLLISION') && frame(h).includes(WORDS.hints), 'first delivery opens');
    await press(h, ESC);
    scopeRuns[0] = second!;
    await press(h, '/deliver\r');
    expect.soft(frame(h)).toContain('Delivery · SECOND-COLLISION');
    await press(h, ESC);
    expect.soft(frame(h)).toContain(`FIRST-COLLISION · ${EN.activeWork!.deliveryWaiting}`);
    expect.soft(frame(h)).toContain(`SECOND-COLLISION · ${EN.activeWork!.deliveryWaiting}`);
    await press(h, CTRL_T); await press(h, DOWN);
    expect.soft(frame(h)).toMatch(/[>›] SECOND-COLLISION/u);
    await press(h, '\r');
    await until(() => frame(h).includes('Delivery · SECOND-COLLISION') && frame(h).includes(WORDS.hints), 'Enter reopens the chosen second delivery');
    expect(h.calls).toEqual(['preview:r:part', 'preview:r', 'preview:r']);
  });

  it('BeUser M-33: x sets the result aside (patch kept, restore named); /deliver lists it as set aside and Enter brings it back to its window', async () => {
    const h = harness({ dismissable: true }); await admit(h); h.set(awaiting());
    await until(() => frame(h).includes(windowTitle) && frame(h).includes('DECIDE-HINT'), 'window ready');
    await press(h, CTRL_O); await until(() => frame(h).includes(WORDS.dismissHint), 'x offered'); await press(h, 'x', 120);
    expect(frame(h)).not.toContain(windowTitle); expect(h.calls).toEqual(['preview:r', 'dismiss:r/task']);
    expect(squeeze(transcript(h))).toContain(squeeze('Set aside: ORDER-TASK (run r, task task).'));
    expect(squeeze(transcript(h))).toContain(squeeze('deckent task integration-restore --scope s --run r --task task'));
    expect(frame(h)).not.toContain(`ORDER-TASK · ${EN.activeWork!.deliveryWaiting}`);
    await press(h, '/deliver\r', 150);
    await until(() => frame(h).includes('ORDER-TASK — set aside; Enter brings it back'), 'set-aside row');
    await press(h, '\r', 150);
    await until(() => frame(h).includes(windowTitle) && frame(h).includes(WORDS.hints), 'restored window');
    expect(h.calls).toContain('restore:r/task'); expect(transcript(h)).toContain('Brought back: ORDER-TASK is offered in /deliver again.');
    // M1 round 6/7: x, then Esc and a reopen while the set-aside runs: its late success is recorded and the reopened window shows it set aside (no y, not waiting).
    const dismissOf = h.port.dismiss!; let letGo = () => {}, asked = false, setAside = false; const heldAside = new Promise<void>(resolve => { letGo = resolve; });
    h.port.dismiss = async (target, action) => { if (action !== 'dismiss') return dismissOf(target, action); asked = true; await heldAside; await dismissOf(target, action); setAside = true; };
    await type(h, 'x', () => asked, 'set-aside pending');
    await type(h, ESC, () => !frame(h).includes(windowTitle), 'closed while setting aside');
    await type(h, '/deliver\r', () => frame(h).includes(windowTitle) && frame(h).includes(WORDS.hints), 'reopened');
    letGo(); await until(() => setAside && frame(h).includes(WORDS.doneHints), 'reopened window shows the set-aside');
    expect(h.calls.filter(call => call === 'dismiss:r/task')).toHaveLength(2); expect(frame(h)).toContain(windowTitle); expect(frame(h)).not.toContain(WORDS.hints);
    expect(frame(h)).not.toContain(`ORDER-TASK · ${EN.activeWork!.deliveryWaiting}`);
    // M1 round 7/8: a refocus through /deliver without Esc is the same opening, so the set-aside's own result closes that window (and its lane row).
    await type(h, ESC, () => !frame(h).includes(windowTitle), 'set-aside window closed');
    await type(h, '/deliver\r', () => frame(h).includes('ORDER-TASK — set aside; Enter brings it back'), 'set-aside row');
    await type(h, '\r', () => frame(h).includes(windowTitle) && frame(h).includes(WORDS.hints), 'brought back');
    let letGoAgain = () => {}, askedAgain = false, setAsideAgain = false; const heldAgain = new Promise<void>(resolve => { letGoAgain = resolve; });
    h.port.dismiss = async (target, action) => { if (action !== 'dismiss') return dismissOf(target, action); askedAgain = true; await heldAgain; await dismissOf(target, action); setAsideAgain = true; };
    await type(h, 'x', () => askedAgain, 'second set-aside pending');
    await type(h, CTRL_O, () => frame(h).includes(focus.composer), 'composer focus');
    await type(h, '/deliver\r', () => frame(h).includes(focus.window) && frame(h).includes(windowTitle), 'refocused without Esc');
    letGoAgain(); await until(() => setAsideAgain && !frame(h).includes(windowTitle), 'the set-aside closes its own (refocused) window');
    expect(frame(h)).not.toContain(WORDS.hints); expect(frame(h)).not.toContain(`ORDER-TASK · ${EN.activeWork!.deliveryWaiting}`);
    // DW: a second Enter on the same set-aside row while its restore runs is the same request: the restored window still opens.
    let letBack = () => {}, restores = 0; const heldBack = new Promise<void>(resolve => { letBack = resolve; });
    h.port.dismiss = async (target, action) => { if (action === 'restore') { restores++; await heldBack; } return dismissOf(target, action); };
    await type(h, '/deliver\r', () => frame(h).includes('ORDER-TASK — set aside; Enter brings it back'), 'set-aside row');
    await type(h, '\r', () => restores === 1 && !frame(h).includes(WORDS.pickerTitle), 'restore pending');
    await type(h, '/deliver\r', () => frame(h).includes('ORDER-TASK — set aside; Enter brings it back'), 'set-aside row again');
    await type(h, '\r', () => !frame(h).includes(WORDS.pickerTitle), 'the same request again');
    letBack(); await until(() => frame(h).includes(windowTitle) && frame(h).includes(WORDS.hints), 'the restored window opens'); expect(restores).toBe(1);
    // M1 round 7: a result set aside elsewhere, first seen by this session's watcher, is shown read-only; only the person's /deliver choice restores it.
    const elsewhere = harness({ dismissable: true }), asideRun = awaiting(); await admit(elsewhere);
    elsewhere.set({ ...asideRun, tasks: [{ ...asideRun.tasks[0]!, resultBrief: { ...asideRun.tasks[0]!.resultBrief!, setAside: true } }] } as unknown as RunView);
    await until(() => frame(elsewhere).includes(windowTitle) && squeeze(frame(elsewhere)).includes(squeeze('Set aside: ORDER-TASK (run r, task task).')), 'set-aside shown read-only');
    expect(elsewhere.calls.some(call => call.startsWith('restore:'))).toBe(false);
    // DW round 4: a result whose command this window holds, set aside elsewhere meanwhile, is offered and opened as its held step: no restore while it is held.
    const keptAside = harness({ dismissable: true, failAfterPublish: { code: 'LEDGER_UNAVAILABLE', message: 'FINISH-FAILED' }, scopeRuns: [awaiting()] });
    await until(() => frame(keptAside).includes('READY'), 'workline ready'); await type(keptAside, '/deliver\r', () => frame(keptAside).includes(WORDS.hints), 'window ready');
    await type(keptAside, 'y', () => frame(keptAside).includes('FINISH-FAILED'), 'late failure');
    await type(keptAside, ESC, () => !frame(keptAside).includes(windowTitle), 'closed'); keptAside.aside.add('r/task');
    await type(keptAside, '/deliver\r', () => frame(keptAside).includes(WORDS.heldHints) && unknownShown(keptAside), 'its held step');
    expect(keptAside.calls.filter(call => call.startsWith('restore:'))).toEqual([]);
  });

  it('BeUser M-32: a refused check still lists what the worker changed; Enter shows the read-only diff, Esc goes back; nothing is prepared', async () => {
    const h = harness({ failPreview: { code: 'PATCH_CONFLICT', message: 'Workspace snapshot conflicts.' } });
    // The retained patch can arrive before the configuration read: it must survive the missing-target refusal too.
    h.port.queue = { async reattempt() { return false; }, async blocked() { await settle(); return ErrorRegistry.createError('QUEUE_WORK_TARGET_REQUIRED'); },
      async prepareCurrent() { throw new Error('must-not-prepare'); }, async inspect() { return null; }, async confirm() { throw new Error('must-not-confirm'); } };
    await admit(h); h.set(awaiting());
    await until(() => frame(h).includes(windowTitle) && frame(h).includes('What the worker changed'), 'refusal with the changes');
    expect(squeeze(frame(h))).toContain(squeeze('› src.js')); expect(h.calls).toEqual(['preview:r', 'patch-only']);
    await press(h, CTRL_O); await until(() => frame(h).includes(WORDS.failedDiffHints), 'diff keys');
    expect(frame(h)).not.toContain(WORDS.queue!.reprepare); await press(h, 'r');
    await press(h, '\r', 100); expect(frame(h)).not.toContain('+WORKER LINE'); expect(h.calls).toEqual(['preview:r', 'patch-only']);
    await press(h, DOWN); await press(h, '\r', 100); await until(() => frame(h).includes('+WORKER LINE'), 'diff body');
    // Ignored text inside the diff cannot become a delivery answer when Esc returns to the file list.
    await press(h, '/'); await press(h, 'y'); expect(h.calls).toEqual(['preview:r', 'patch-only']);
    await press(h, ESC, 100); expect(frame(h)).not.toContain('+WORKER LINE'); expect(frame(h)).toContain('What the worker changed');
    expect(h.calls).toEqual(['preview:r', 'patch-only']);
    // DW: bringing the refused window to the front while its changes are still being read keeps that read; a later read that fails takes nothing away.
    const slow = harness({ failPreview: { code: 'PATCH_CONFLICT', message: 'Workspace snapshot conflicts.' } }), patchOf = slow.port.patchOnly!; let letPatch = () => {}, patchReads = 0;
    const gate = new Promise<void>(resolve => { letPatch = resolve; });
    slow.port.patchOnly = async target => { if (++patchReads > 1) throw new Error('second read failed'); await gate; return patchOf(target); };
    await admit(slow); slow.set(awaiting()); await until(() => frame(slow).includes(windowTitle) && frame(slow).includes('Workspace snapshot conflicts'), 'refusal shown');
    await type(slow, '/deliver\r', () => patchReads === 2 && frame(slow).includes(focus.window), 'brought to the front');
    letPatch(); await until(() => frame(slow).includes('What the worker changed'), 'the changes of the first read');
    // DW round 2: of two successful reads, the newer one stays even when the older one returns after it.
    const order = harness({ failPreview: { code: 'PATCH_CONFLICT', message: 'Workspace snapshot conflicts.' } }), patchOrder = order.port.patchOnly!; let letOld = () => {}, orderReads = 0, oldDone = false;
    const oldGate = new Promise<void>(resolve => { letOld = resolve; });
    order.port.patchOnly = async target => { const n = ++orderReads, view = await patchOrder(target);
      if (n === 1) { await oldGate; oldDone = true; return { ...view, files: [{ path: 'old-read.js', added: 1, removed: 1 }] }; } return view; };
    await admit(order); order.set(awaiting()); await until(() => frame(order).includes(windowTitle) && frame(order).includes('Workspace snapshot conflicts'), 'refusal shown');
    await type(order, '/deliver\r', () => orderReads === 2 && frame(order).includes('src.js'), 'the newer read shown');
    letOld(); await until(() => oldDone, 'the older read returned'); await type(order, DOWN, () => frame(order).includes('› src.js') || frame(order).includes('› old-read.js'), 'the list after both reads');
    expect(frame(order)).not.toContain('old-read.js');
  });

  it('a stale base is refused in human words with the next step; nothing is prepared or written', async () => {
    const h = harness({ failFirst: { code: 'PATCH_BASE_ADVANCED', message: 'The delivery base changed.' } }); await admit(h); h.set(awaiting());
    await until(() => frame(h).includes(windowTitle) && frame(h).includes('DECIDE-HINT'), 'window ready');
    await press(h, CTRL_O); await press(h, 'y', 120);
    await until(() => frame(h).includes('ERR:The delivery base changed.'), 'typed refusal');
    expect(frame(h)).toContain(WORDS.next['PATCH_BASE_ADVANCED']!.slice(0, 40)); expect(h.calls).toEqual(['preview:r', 'available']);
    await press(h, ESC, 100);
    expect(transcript(h)).toContain('Delivery not done: ORDER-TASK — ERR:The delivery base changed.');
    expect(frame(h)).toContain(`ORDER-TASK · ${EN.activeWork!.deliveryWaiting}`); // still waiting: /deliver or the strip open it again
    // DW: a repeat refused before the engine reads its record (the person check) proves nothing about the earlier call: its command stays held, and the next repeat skips the candidate check (a moved base there would refuse it too) and settles from the durable record.
    const repeat: PortOptions = { failAfterPublish: { code: 'LEDGER_UNAVAILABLE', message: 'FINISH-FAILED' }, personChecks: 3 }, again = harness(repeat);
    await admit(again); again.set(awaiting()); await until(() => frame(again).includes(windowTitle) && frame(again).includes('DECIDE-HINT'), 'window ready');
    await type(again, CTRL_O, () => frame(again).includes(focus.window), 'window focus'); await type(again, 'y', () => frame(again).includes('FINISH-FAILED'), 'late failure');
    await type(again, ESC, () => !frame(again).includes(windowTitle), 'closed');
    await type(again, '/deliver\r', () => frame(again).includes(windowTitle) && unknownShown(again), 'reopened');
    await type(again, 'y', () => frame(again).includes('requires a verified human terminal'), 'the repeat refused by the person check');
    // Owner 11-30: that refused step offers r and Esc only: no y, no effect wording; a y there is typed text and sends nothing.
    expect(squeeze(frame(again))).not.toContain(squeeze('y repeats this same command')); expect(frame(again)).not.toContain(WORDS.where);
    await type(again, 'y', () => typedHint(again), 'y is text there'); expect(again.views).toHaveLength(1);
    await type(again, ESC, () => !frame(again).includes(windowTitle), 'closed again');
    expect(transcript(again)).not.toContain('Delivery not done');
    delete repeat.personChecks; repeat.failFirst = { code: 'PATCH_BASE_ADVANCED', message: 'The delivery base changed.' };
    await type(again, '/deliver\r', () => frame(again).includes(windowTitle) && unknownShown(again), 'reopened again');
    await type(again, 'y', () => squeeze(frame(again)).includes(squeeze(`Delivered: commit ${COMMIT}`)), 'settled from the durable record');
    expect(again.calls.filter(call => call === 'publish')).toHaveLength(1); expect(again.calls.filter(call => call === 'prepare')).toHaveLength(1); expect(again.views).toHaveLength(1);
    // DW round 2: a repeat refused by the engine's checks while its record stays open (its reference gone, the base moved) proves nothing about the first publication: the command stays held and Esc says "not known yet", never "Delivery not done".
    const goneOptions: PortOptions = { failAfterPublish: { code: 'LEDGER_UNAVAILABLE', message: 'FINISH-FAILED' } }, gone = harness(goneOptions);
    await admit(gone); gone.set(awaiting()); await until(() => frame(gone).includes(windowTitle) && frame(gone).includes('DECIDE-HINT'), 'window ready');
    await type(gone, CTRL_O, () => frame(gone).includes(focus.window), 'window focus'); await type(gone, 'y', () => frame(gone).includes('FINISH-FAILED'), 'late failure');
    await type(gone, ESC, () => !frame(gone).includes(windowTitle), 'closed');
    await type(gone, '/deliver\r', () => frame(gone).includes(windowTitle) && unknownShown(gone), 'reopened');
    goneOptions.refuseEngine = { code: 'PATCH_BASE_ADVANCED', message: 'BASE-MOVED-ON-REPEAT' };
    await type(gone, 'y', () => frame(gone).includes('BASE-MOVED-ON-REPEAT') && unknownShown(gone), 'the repeat refused, the command still held');
    await type(gone, ESC, () => !frame(gone).includes(windowTitle), 'closed after the refused repeat');
    expect(transcript(gone)).not.toContain('Delivery not done'); expect(gone.calls.filter(call => call === 'publish')).toHaveLength(1);
    expect(frame(gone)).not.toContain(`ORDER-TASK · ${EN.activeWork!.deliveryWaiting}`); // the strip says the outcome is not known, not "waiting"
  });

  it('refuses a session that is not a verified terminal before any preparation, with the next step', async () => {
    const h = harness({ failFirst: { code: 'DELIVERY_INTERACTIVE_REQUIRED', message: 'Delivery/adoption requires a verified human terminal.' } }); await admit(h); h.set(awaiting());
    await until(() => frame(h).includes(windowTitle) && frame(h).includes('DECIDE-HINT'), 'window ready');
    await press(h, CTRL_O); await press(h, 'y', 120);
    await until(() => frame(h).includes('requires a verified human terminal'), 'refusal');
    expect(frame(h)).toContain(WORDS.next['DELIVERY_INTERACTIVE_REQUIRED']!.slice(0, 40)); expect(h.calls).toEqual(['preview:r', 'available']);
    // M1 round 3: the person check is asked again before the adoption question; a delivery that happened stays on screen and in the closing line. These rows wait on the frame, the transcript or the key being read, never on a fixed time.
    const lost = harness({ targets: ['refs/heads/main'], personChecks: 2 }); await admit(lost); lost.set(awaiting());
    await until(() => frame(lost).includes(windowTitle) && frame(lost).includes('DECIDE-HINT'), 'window ready');
    await type(lost, CTRL_O, () => frame(lost).includes(focus.window), 'window focus'); await type(lost, 'y', () => frame(lost).includes(WORDS.next['DELIVERY_INTERACTIVE_REQUIRED']!.slice(0, 40)), 'adoption refused after the delivery');
    expect(frame(lost)).not.toContain(WORDS.adoptHints); expect(squeeze(frame(lost))).toContain(squeeze(REF));
    await type(lost, 'y', () => typedHint(lost), 'y processed'); await type(lost, ESC, () => squeeze(transcript(lost)).includes(squeeze(`Adoption not done; the delivery is recorded at ${REF}`)), 'closing line');
    expect(lost.calls).toEqual(['preview:r', 'available', 'prepare', 'publish']); expect(transcript(lost)).not.toContain('Delivery not done');
    // A marked terminal reopening an already delivered result keeps its ref and files readable; no adoption question, y moves nothing.
    const withDelivery = { ...awaiting('r9', 'DELIVERED-TASK'), tasks: [{ ...awaiting('r9', 'DELIVERED-TASK').tasks[0]!, resultBrief: { runDelivery: { schemaVersion: 2, application: 'reference-only', state: 'delivered', commit: COMMIT, commandId: 'delivery-r9', targetRef: REF } } }] } as unknown as RunView;
    const marked = harness({ targets: ['refs/heads/main'], personChecks: 0, previewDelivered: true, scopeRuns: [withDelivery] });
    await until(() => frame(marked).includes('READY'), 'workline ready'); // one waiting result: /deliver opens its window directly
    await type(marked, '/deliver\r', () => frame(marked).includes(WORDS.next['DELIVERY_INTERACTIVE_REQUIRED']!.slice(0, 40)), 'adoption refused, delivery shown');
    expect(frame(marked)).toContain('note.txt'); expect(squeeze(frame(marked))).toContain(squeeze(REF)); expect(frame(marked)).not.toContain(WORDS.adoptHints);
    await type(marked, 'y', () => typedHint(marked), 'y processed'); await type(marked, ESC, () => squeeze(transcript(marked)).includes(squeeze(`Adoption not done; the delivery is recorded at ${REF}`)), 'closing line');
    expect(marked.calls).toEqual([]); expect(transcript(marked)).not.toContain('Delivery not done');
    await type(marked, '/deliver\r', () => frame(marked).includes('note.txt'), 'the delivered result opens again');
    // M1 round 4: Esc while the delivered result still loads drops that late read and its refusal; /deliver then reads it afresh (a new file, today's person check).
    const lateOptions = { targets: ['refs/heads/main'], personChecks: 0 as number | undefined, previewDelivered: true, scopeRuns: [withDelivery] }, late = harness(lateOptions);
    let release = () => {}, reads = 0, lateDone = false; const held = new Promise<void>(resolve => { release = resolve; }), stored = late.port.previewDelivered!;
    // The first read is /deliver's offer filter, the second the window's own (held), the later ones the reopen.
    late.port.previewDelivered = async target => { const n = ++reads, view = await stored(target); if (n === 2) { await held; lateDone = true; }
      return n > 2 ? { ...view, files: [{ path: 'fresh.txt', added: 1, removed: 1 }] } : view; };
    await until(() => frame(late).includes('READY'), 'workline ready');
    await type(late, '/deliver\r', () => reads === 2 && frame(late).includes('Delivery · DELIVERED-TASK'), 'window reading');
    await type(late, ESC, () => !frame(late).includes('Delivery · DELIVERED-TASK'), 'closed while loading');
    release(); await until(() => lateDone, 'the held read returned');
    lateOptions.personChecks = undefined;
    await type(late, '/deliver\r', () => frame(late).includes('fresh.txt') && frame(late).includes(WORDS.adoptHints), 'a fresh read and a fresh person check');
    expect(frame(late)).not.toContain('requires a verified human terminal'); expect(reads).toBe(4);
    // M1 round 5: Esc while the person check of a delivered result is pending names its recorded delivery ref, never "left waiting".
    const gap = harness({ targets: ['refs/heads/main'], previewDelivered: true, scopeRuns: [withDelivery] });
    let checked = 0, allow = () => {}; const pending = new Promise<void>(resolve => { allow = resolve; });
    gap.port.assertAvailable = async () => { checked++; await pending; };
    await until(() => frame(gap).includes('READY'), 'workline ready');
    await type(gap, '/deliver\r', () => checked === 1 && frame(gap).includes('Delivery · DELIVERED-TASK'), 'person check pending');
    await type(gap, ESC, () => squeeze(transcript(gap)).includes(squeeze(`Not adopted into a branch; the delivery is recorded at ${REF}.`)), 'closing line names the delivery');
    expect(transcript(gap)).not.toContain('Delivery left waiting'); allow();
    // An undelivered result's older read (A) that returns after the reopen's read (B) started never writes into the reopened window.
    const fresh = harness({ scopeRuns: [awaiting('r8', 'UNDELIVERED-TASK')] }), previewOf = fresh.port.preview, gates: Array<() => void> = [], returned: number[] = [];
    fresh.port.preview = async target => { const n = gates.length, gate = new Promise<void>(resolve => { gates.push(resolve); }), view = await previewOf(target); await gate; returned.push(n);
      return { ...view, files: [{ path: n === 0 ? 'old-a.txt' : 'new-b.txt', added: 1, removed: 1 }] }; };
    await until(() => frame(fresh).includes('READY'), 'workline ready');
    await type(fresh, '/deliver\r', () => gates.length === 1 && frame(fresh).includes('Delivery · UNDELIVERED-TASK'), 'read A started');
    await type(fresh, ESC, () => !frame(fresh).includes('Delivery · UNDELIVERED-TASK'), 'closed while A loads');
    await type(fresh, '/deliver\r', () => gates.length === 2 && frame(fresh).includes('Delivery · UNDELIVERED-TASK'), 'read B started');
    gates[0]!(); await until(() => returned.includes(0), 'A returned');
    gates[1]!(); await until(() => frame(fresh).includes('new-b.txt'), 'B shown');
    expect(frame(fresh)).not.toContain('old-a.txt'); expect(frame(fresh)).toContain(WORDS.hints);
    // M1 round 6: an early close of a result delivered into the person's files names the files and its command, never the private operation ref.
    const withFiles = { ...awaiting('r7', 'FILES-TASK'), tasks: [{ ...awaiting('r7', 'FILES-TASK').tasks[0]!, resultBrief: { runDelivery: { schemaVersion: 2, application: 'working-tree',
      state: 'delivered', commit: COMMIT, commandId: 'delivery-r7', targetRef: REF } } }] } as unknown as RunView;
    const files = harness({ scopeRuns: [withFiles] });
    files.port.previewDelivered = async () => { throw Object.assign(new Error('READ-FAILED'), { code: 'PATCH_CORRUPT' }); };
    await until(() => frame(files).includes('READY'), 'workline ready');
    await type(files, '/deliver\r', () => frame(files).includes('READ-FAILED'), 'stored delivery unreadable');
    await type(files, ESC, () => squeeze(transcript(files)).includes(squeeze('was written into your files; no commit, index and branches unchanged. Delivery command delivery-r7.')), 'closing line names the files');
    expect(transcript(files)).not.toContain('is recorded at');
    // M1 round 8: a delivery that fails after its effect is durable keeps its command; the next y reads the durable receipt (no second effect) and shows it.
    const late8 = harness({ failAfterPublish: { code: 'LEDGER_UNAVAILABLE', message: 'FINISH-FAILED' } }); await admit(late8); late8.set(awaiting());
    await until(() => frame(late8).includes(windowTitle) && frame(late8).includes('DECIDE-HINT'), 'window ready');
    await type(late8, CTRL_O, () => frame(late8).includes(focus.window), 'window focus'); await type(late8, 'y', () => frame(late8).includes('FINISH-FAILED'), 'late failure shown');
    expect(squeeze(frame(late8))).toContain(squeeze('is not known yet (it may already have taken effect)')); expect(frame(late8)).not.toContain(WORDS.nextDefault);
    await type(late8, ESC, () => !frame(late8).includes(windowTitle), 'closed'); expect(transcript(late8)).not.toContain('Delivery not done');
    // DW: today's check now refuses (the files changed), yet the reopened window offers the held command from its own preview, warning and saying what y does.
    late8.port.preview = async () => { throw Object.assign(new Error('CHECK-REFUSED'), { code: 'PATCH_CONFLICT' }); };
    await type(late8, '/deliver\r', () => frame(late8).includes(windowTitle) && unknownShown(late8), 'reopened');
    // DW round 2: the notice names the keys that work at this stage (y repeats, r reads the record, Esc keeps it held), and the hints say the same.
    expect(squeeze(frame(late8))).toContain(squeeze('y repeats this same command (deckent reads its durable record before applying anything, so nothing is applied twice)'));
    expect(frame(late8)).not.toContain(WORDS.hints);
    await type(late8, 'y', () => squeeze(frame(late8)).includes(squeeze(`Delivered: commit ${COMMIT}`)), 'durable result shown');
    expect(late8.calls.filter(call => call === 'publish')).toHaveLength(1); expect(late8.calls).toContain('replay'); expect(late8.calls.filter(call => call === 'prepare')).toHaveLength(1);
    // Refocusing the open window during a delivery keeps its opening: the given y still counts and the result shows (ref: the adoption question; files: written).
    for (const files8 of [false, true]) {
      const r8 = harness({ targets: files8 ? [] : ['refs/heads/main'] }), previewOf8 = r8.port.preview, deliverOf8 = r8.port.deliver; let goOn = () => {}, started = false;
      const held8 = new Promise<void>(resolve => { goOn = resolve; });
      if (files8) r8.port.preview = async target => ({ ...await previewOf8(target), workingTree: true });
      r8.port.deliver = async (...args) => { started = true; await held8; return deliverOf8(...args); };
      await admit(r8); r8.set(awaiting()); await until(() => frame(r8).includes(windowTitle) && frame(r8).includes('DECIDE-HINT'), 'window ready');
      await type(r8, CTRL_O, () => frame(r8).includes(focus.window), 'window focus'); await type(r8, 'y', () => started, 'delivery started');
      await type(r8, CTRL_O, () => frame(r8).includes(focus.composer), 'composer focus');
      await type(r8, '/deliver\r', () => frame(r8).includes(focus.window), 'refocused during the delivery');
      goOn(); await until(() => frame(r8).includes(files8 ? 'Written into your files' : WORDS.adoptHints), 'the result shows after the refocus');
      expect(r8.calls.filter(call => call === 'publish')).toHaveLength(1);
      if (files8) { expect(squeeze(transcript(r8))).toContain(squeeze('was written into your files')); expect(transcript(r8)).not.toContain('is recorded at'); }
    }
  });

  it('adoption is offered only with configured targets and moves the chosen branch only after a second, separate y', async () => {
    const h = harness({ targets: ['refs/heads/main', 'refs/heads/release'] }); await admit(h); h.set(awaiting());
    await until(() => frame(h).includes(windowTitle) && frame(h).includes('DECIDE-HINT'), 'window ready');
    await press(h, CTRL_O); // keys and their notes show once the window holds the keyboard
    expect(frame(h)).toContain('adopting into a branch is a separate choice: refs/heads/main, refs/heads/release');
    await press(h, 'y', 120);
    await until(() => frame(h).includes(WORDS.adoptHints), 'adoption choice');
    expect(h.calls).toEqual(['preview:r', 'available', 'prepare', 'publish']); // delivered; no branch moved yet
    await press(h, DOWN); expect(frame(h)).toMatch(/› refs\/heads\/release/u);
    await press(h, 'y', 120);
    await until(() => frame(h).includes(`Adopted: refs/heads/release ${BASE} → ${COMMIT}`), 'adopted');
    expect(h.calls.at(-1)).toBe('adopt:refs/heads/release'); expect(h.views.map(view => view.operation)).toEqual(['deliver-integration', 'adopt-integration']);
    // BETA-BELGE: the adoption and delivery command ids are on the result line, so the person can roll back with the CLI.
    const [adoption] = h.adoptions;
    expect(adoption!.commandId).toMatch(/^terminal-adopt-/u); expect(adoption!.verificationRunId).toBeUndefined();
    expect(squeeze(frame(h))).toContain(squeeze(`not verified · adoption command ${adoption!.commandId}`));
    expect(squeeze(transcript(h))).toContain(squeeze(`Adopted into refs/heads/release: ${BASE.slice(0, 12)} → ${COMMIT.slice(0, 12)} (not verified). Adoption command ${adoption!.commandId}`));
    expect(squeeze(transcript(h))).toMatch(/deliverycommandterminal-delivery-[0-9a-f-]{36}\./u);
    // DW round 2: a repeat of an adoption whose record is open, refused because the repository changed, proves nothing about the branch it may have moved: the command stays held ("not known yet", never "not done"); y repeats it and the record settles it (the branch moved once).
    const movedOptions: PortOptions = { targets: ['refs/heads/main'], previewDelivered: true, failAfterAdopt: { code: 'LEDGER_UNAVAILABLE', message: 'ADOPT-FINISH-FAILED' } };
    const moved = harness(movedOptions); await admit(moved); moved.set(awaiting());
    await until(() => frame(moved).includes(windowTitle) && frame(moved).includes('DECIDE-HINT'), 'window ready');
    await type(moved, CTRL_O, () => frame(moved).includes(focus.window), 'window focus'); await type(moved, 'y', () => frame(moved).includes(WORDS.adoptHints), 'adoption choice');
    await type(moved, 'y', () => frame(moved).includes('ADOPT-FINISH-FAILED'), 'late adoption failure'); await type(moved, ESC, () => !frame(moved).includes(windowTitle), 'closed');
    // The Run view now lists the open adoption ("adopting"), and a newer Attempt b of the task exists: the held command keeps its first send (Attempt a, its delivery, branch and commit) whatever the current preview says.
    const done = awaiting(); moved.set({ ...done, tasks: [{ ...done.tasks[0]!, resultBrief: { runDelivery: { schemaVersion: 2, application: 'reference-only', state: 'adopting', commit: COMMIT,
      commandId: moved.adoptions[0]!.commandId, targetRef: 'refs/heads/main' } } }] } as unknown as RunView);
    const previewOf = moved.port.previewDelivered!; moved.port.previewDelivered = async target => { const view = await previewOf(target); return { ...view, identity: { ...view.identity, attemptId: 'b' } }; };
    const heldStep = () => squeeze(frame(moved)).includes(squeeze(`› refs/heads/main → ${COMMIT.slice(0, 12)}`)) && unknownShown(moved);
    await type(moved, '/deliver\r', heldStep, 'reopened on the held branch and commit'); expect(squeeze(frame(moved))).not.toContain(squeeze('This moves the branch')); for (const shown of ['The adoption request y repeats (the branch may already have moved):', 'Sent without a verification Run.']) expect(squeeze(frame(moved))).toContain(squeeze(shown));
    // Esc on that step keeps the held result listed: /deliver reaches it again.
    await type(moved, ESC, () => !frame(moved).includes(windowTitle), 'closed on the held step');
    await type(moved, '/deliver\r', heldStep, 'reopened after Esc');
    movedOptions.refuseResume = { code: 'ADOPTION_REPOSITORY_CHANGED', message: 'REPOSITORY-CHANGED' };
    await type(moved, 'y', () => frame(moved).includes('REPOSITORY-CHANGED'), 'the repeat refused'); expect(squeeze(frame(moved))).toContain(squeeze('/deliver then opens it again, where y repeats it (for a delivery or adoption only once this terminal passes the person check).'));
    // The refused step shows no branch row: y there sends nothing (r and Esc only).
    await type(moved, 'y', () => typedHint(moved), 'y is text there'); expect(moved.adoptions).toHaveLength(2);
    const lines = transcript(moved).length; await type(moved, ESC, () => !frame(moved).includes(windowTitle), 'closed after the refused repeat');
    expect(transcript(moved).slice(lines)).not.toContain('Adoption not done'); expect(squeeze(transcript(moved).slice(lines))).toContain(squeeze('is not known yet'));
    await type(moved, '/deliver\r', heldStep, 'reopened on the held branch again');
    await type(moved, 'y', () => moved.calls.includes('adopt-replay'), 'y repeats it');
    expect(new Set(moved.adoptions.map(item => item.commandId)).size).toBe(1); expect(moved.calls.filter(call => call.startsWith('adopt:'))).toEqual(['adopt:refs/heads/main']);
    expect(moved.adoptions.map(item => item.attemptId)).toEqual(['a', 'a', 'a']);
  });

  it('a required verification refuses adoption here with the exact command-line next step; the branch is never moved', async () => {
    const h = harness({ targets: ['refs/heads/main'], failAdopt: { code: 'ADOPTION_NOT_VERIFIED', message: 'This installation requires a verification Run for adoption.' } });
    await admit(h); h.set(awaiting());
    await until(() => frame(h).includes(windowTitle) && frame(h).includes('DECIDE-HINT'), 'window ready');
    await press(h, CTRL_O); await press(h, 'y', 120);
    await until(() => frame(h).includes(WORDS.adoptHints), 'adoption choice');
    await press(h, 'y', 120);
    await until(() => frame(h).includes('ERR:This installation requires a verification Run'), 'refusal');
    expect(frame(h)).toContain(WORDS.next['ADOPTION_NOT_VERIFIED']!.slice(0, 40));
    expect(h.calls.some(call => call.startsWith('adopt:'))).toBe(false); expect(h.views.map(view => view.operation)).toEqual(['deliver-integration']);
    // The next step names this attempt, its delivery command and the chosen branch, ready to add --verification-run.
    const rows = deliveryLines({ target: { key: 's:r:task', scopeId: 's', runId: 'r', taskId: 'task', title: 'ORDER-TASK' } as never,
      stage: { kind: 'failed', error: 'ERR', code: 'ADOPTION_NOT_VERIFIED' }, selected: 0, adopted: null,
      delivered: { ref: REF, commit: COMMIT, commandId: 'terminal-delivery-1' },
      preview: { identity: { scopeId: 's', runId: 'r', taskId: 'task', attemptId: 'a', layoutRevision: 'l', generation: 1 }, adoptionTargets: ['refs/heads/main'],
        files: [], added: 0, removed: 0, source: 'S', base: BASE, proposal: 'P'.repeat(20), outOfScope: [] } as never }, WORDS);
    expect(rows.at(-1)!.spans.map(part => part.text).join('')).toContain('`deckent task integration-adopt --scope s --run r --task task --attempt a --generation 1'
      + ' --layout-revision l --command-id <new-id> --delivery-command-id terminal-delivery-1 --target refs/heads/main --verification-run <run>`');
  });

  it('BeUser M-32: a patch conflict never suggests discarding; without a preview its command still names this task (no raw placeholder)', () => {
    const rows = deliveryLines({ target: { key: 's:r:task', scopeId: 's', runId: 'r', taskId: 'task', title: 'T' } as never, stage: { kind: 'failed', error: 'ERR', code: 'PATCH_CONFLICT' },
      selected: 0, adopted: null, delivered: null, preview: null }, WORDS);
    const text = rows.map(row => row.spans.map(part => part.text).join('')).join('\n');
    expect(text).toContain('nothing of yours is discarded'); expect(text).not.toMatch(/restore them/u); expect(text).toContain('deckent task patch-preview --scope s --run r --task task');
    expect(text).not.toContain('{run}');
    // R9p: the same conflict in working-tree mode says the files differ from the Run's base and offers /do again; nothing is written.
    const files = deliveryLines({ target: { key: 's:r:task', scopeId: 's', runId: 'r', taskId: 'task', title: 'T' } as never, stage: { kind: 'failed', error: 'ERR', code: 'PATCH_CONFLICT' },
      selected: 0, adopted: null, delivered: null, preview: null, patch: { workingTree: true } as DeliveryPreview }, deliveryWindowLabels('tr')).map(row => row.spans.map(part => part.text).join('')).join('\n');
    expect(files).toContain('/do ile yeniden gönderin'); expect(files).toContain('Hiçbir şey yazılmadı'); expect(files).toContain('deckent task patch-preview --scope s --run r --task task');
    // L1c (law audit N1): the worker starts from the person's current files, so the text never asks for a commit first.
    expect(files).not.toMatch(/commit/iu); expect(files).toContain('işçi çalışırken projenizde değişti');
  });
  it('L1c owner "güncel hâle göre yeniden yap": r on a working-tree conflict puts /do with the task\'s recorded request into the composer; nothing starts by itself', async () => {
    const h = harness({ failPreview: { code: 'PATCH_CONFLICT', message: 'Workspace snapshot conflicts.' }, workingTree: true }); await admit(h); h.set(awaiting());
    await until(() => frame(h).includes(windowTitle) && frame(h).includes('What the worker changed'), 'working-tree conflict');
    await press(h, CTRL_O); await until(() => frame(h).includes(WORDS.redoFiles), 'redo hint');
    // DW: inside the read-only diff the diff view decides every key first: r prepares nothing there.
    await type(h, '\r', () => frame(h).includes('+WORKER LINE'), 'diff body'); await type(h, 'r', () => typedHint(h), 'r is text in the diff');
    expect(frame(h)).toContain('+WORKER LINE'); await type(h, '\r', () => !typedHint(h), 'typed text cleared');
    await type(h, ESC, () => !frame(h).includes('+WORKER LINE') && frame(h).includes(WORDS.redoFiles), 'back to the list');
    await press(h, 'r', 150); await until(() => !frame(h).includes(windowTitle), 'window closed');
    expect(frame(h)).toContain('/do ORDER-TASK'); expect(h.calls).toEqual(['preview:r', 'patch-only']); expect(h.calls).not.toContain('deliver');
    // DW: files written, their receipt finished elsewhere: /deliver still offers the result while this window holds its command; opening it settles nothing (owner 11-30), its y repeats the command and the engine replays the written result.
    const written = harness({ failAfterPublish: { code: 'LEDGER_UNAVAILABLE', message: 'FINISH-FAILED' } }), previewOf = written.port.preview;
    written.port.preview = async target => ({ ...await previewOf(target), workingTree: true });
    written.port.previewDelivered = async target => ({ ...await previewOf(target), source: '', base: '', proposal: '', adoptionTargets: [], workingTree: true });
    await admit(written); written.set(awaiting()); await until(() => frame(written).includes(windowTitle) && frame(written).includes('DECIDE-HINT'), 'window ready');
    await type(written, CTRL_O, () => frame(written).includes(focus.window), 'window focus'); await type(written, 'y', () => frame(written).includes('FINISH-FAILED'), 'late failure');
    await type(written, ESC, () => !frame(written).includes(windowTitle), 'closed');
    const finished = awaiting(); written.set({ ...finished, tasks: [{ ...finished.tasks[0]!, resultBrief: { runDelivery: { schemaVersion: 2, application: 'working-tree', state: 'delivered',
      commit: COMMIT, commandId: written.views[0]!.commandId, targetRef: REF } } }] } as unknown as RunView);
    await type(written, '/deliver\r', () => frame(written).includes(WORDS.heldHints) && unknownShown(written), 'the held delivery opens on its own step');
    expect(written.calls).not.toContain('replay'); // DW round 6: its step names the last card answered yes (not a write) and offers no fresh yes/no
    expect(squeeze(frame(written))).toContain(squeeze('The last card answered yes in this terminal:')); expect(squeeze(frame(written))).not.toContain(squeeze('nothing is written'));
    // DW round 5: a record that could not be read says so (never "does not list"); a files delivery the record lists is written into the files, never a commit at its record's ref (deckent's private journal). Both settle nothing.
    const writtenId = written.views[0]!.commandId;
    written.port.record = async () => { throw Object.assign(new Error('RECORD-READ-LOST'), { code: 'LEDGER_UNAVAILABLE' }); };
    await type(written, 'r', () => squeeze(frame(written)).includes(squeeze(`deckent's record could not be read for command ${writtenId}: its result is not known yet.`)), 'r says the record was not read');
    written.port.record = async (_identity, kind, id) => kind === 'delivery' && id === writtenId ? { ref: REF, commit: COMMIT } : null;
    await type(written, 'r', () => squeeze(frame(written)).includes(squeeze(`Recorded as written into your files for this Attempt (no commit): command ${writtenId}.`)), 'r shows the files record');
    expect(squeeze(frame(written))).not.toContain(squeeze(`commit ${COMMIT.slice(0, 12)} at ${REF}`)); expect(unknownShown(written)).toBe(true); expect(written.calls).not.toContain('replay');
    await type(written, 'y', () => frame(written).includes('Written into your files'), 'its y settles it');
    expect(written.calls.filter(call => call === 'publish')).toHaveLength(1); expect(frame(written)).toContain(WORDS.doneHints);
  });

  it('the suggested command keeps every hostile identity one shell word and runs no side command (Astra 2543 P1)', () => {
    const marker = join(mkdtempSync(join(tmpdir(), 'deckent-shell-word-')), 'MARKER');
    const hostile = { scope: "s 1", run: `r;touch ${marker}`, task: `task$(touch ${marker})`, attempt: "a'b", layout: 'l`touch ' + marker + '`', target: 'refs/heads/feat x' };
    const rows = deliveryLines({ target: { key: 'k', scopeId: hostile.scope, runId: hostile.run, taskId: hostile.task, title: 'ORDER-TASK' } as never,
      stage: { kind: 'failed', error: 'ERR', code: 'ADOPTION_NOT_VERIFIED' }, selected: 0, adopted: null,
      delivered: { ref: REF, commit: COMMIT, commandId: "d'1 $(x)" },
      preview: { identity: { scopeId: hostile.scope, runId: hostile.run, taskId: hostile.task, attemptId: hostile.attempt, layoutRevision: hostile.layout, generation: 1 },
        adoptionTargets: [hostile.target], files: [], added: 0, removed: 0, source: 'S', base: BASE, proposal: 'P'.repeat(20), outOfScope: [] } as never }, WORDS);
    const text = rows.at(-1)!.spans.map(part => part.text).join(''), start = text.indexOf('deckent task integration-adopt'), command = text.slice(start, text.lastIndexOf('`'));
    // The person fills the two placeholders and pastes the line into a POSIX shell; here printf stands in for deckent and prints argv.
    const filled = command.replace('<new-id>', 'adopt-1').replace('<run>', 'v-1').replace(/^deckent /u, "printf '%s\\n' ");
    const argv = execFileSync('sh', ['-c', filled], { encoding: 'utf8' }).trimEnd().split('\n');
    expect(argv).toEqual(['task', 'integration-adopt', '--scope', hostile.scope, '--run', hostile.run, '--task', hostile.task, '--attempt', hostile.attempt,
      '--generation', '1', '--layout-revision', hostile.layout, '--command-id', 'adopt-1', '--delivery-command-id', "d'1 $(x)", '--target', hostile.target,
      '--verification-run', 'v-1']);
    expect(existsSync(marker)).toBe(false);
    expect(shellWord('refs/heads/main')).toBe('refs/heads/main'); expect(shellWord("a'b")).toBe(`'a'\\''b'`);
  });

  it('n after delivery finishes without adopting; the branch is never moved', async () => {
    const h = harness({ targets: ['refs/heads/main'] }); await admit(h); h.set(awaiting());
    await until(() => frame(h).includes(windowTitle) && frame(h).includes('DECIDE-HINT'), 'window ready');
    await press(h, CTRL_O); await press(h, 'y', 120);
    await until(() => frame(h).includes(WORDS.adoptHints), 'adoption choice');
    await press(h, 'n', 100);
    expect(frame(h)).not.toContain(windowTitle); expect(h.calls.some(call => call.startsWith('adopt:'))).toBe(false);
    expect(squeeze(transcript(h))).toContain(squeeze(`Not adopted into a branch; the delivery is recorded at ${REF}.`)); // the longer line wraps at the frame width
    expect(frame(h)).not.toContain(`ORDER-TASK · ${EN.activeWork!.deliveryWaiting}`);
    // Owner 11-30: an adoption refused before its card was answered yes (its branch is missing) claimed nothing, whatever a record read says (here none can be read): it is not held, Esc says it was not done, and /deliver offers the branch choice again, where another branch gets a new command. The delivery made in this window closes the direct delivery: no key sends a second one.
    const missingOptions: PortOptions = { targets: ['refs/heads/main', 'refs/heads/release'], missingTargets: ['refs/heads/release'], previewDelivered: true, recordRead: 'unreadable' };
    const missing = harness(missingOptions);
    await admit(missing); missing.set(awaiting()); await until(() => frame(missing).includes(windowTitle) && frame(missing).includes('DECIDE-HINT'), 'window ready');
    await type(missing, CTRL_O, () => frame(missing).includes(focus.window), 'window focus'); await type(missing, 'y', () => frame(missing).includes(WORDS.adoptHints), 'adoption choice');
    await type(missing, DOWN, () => /› refs\/heads\/release/u.test(frame(missing)), 'second branch'); await type(missing, 'y', () => frame(missing).includes('BRANCH-MISSING'), 'missing branch refused');
    expect(unknownShown(missing)).toBe(false); delete missingOptions.recordRead;
    await type(missing, 'r', () => typedHint(missing), 'r starts nothing: no reload into a new delivery step');
    expect(missing.calls.filter(call => call === 'publish')).toHaveLength(1); expect(missing.adoptions).toHaveLength(1);
    await type(missing, ESC, () => squeeze(transcript(missing)).includes(squeeze(`Adoption not done; the delivery is recorded at ${REF}`)), 'closing line: not done');
    expect(unknownShown(missing)).toBe(false); expect(transcript(missing)).not.toContain('is not known yet');
    const delivered = awaiting(); missing.set({ ...delivered, tasks: [{ ...delivered.tasks[0]!, resultBrief: { runDelivery: { schemaVersion: 2, application: 'reference-only', state: 'delivered', commit: COMMIT,
      commandId: missing.views[0]!.commandId, targetRef: REF } } }] } as unknown as RunView);
    await type(missing, '/deliver\r', () => frame(missing).includes(WORDS.adoptHints) && /› refs\/heads\/main/u.test(frame(missing)), 'the branch choice again');
    await type(missing, 'y', () => missing.calls.includes('adopt:refs/heads/main'), 'another branch adopted');
    expect(missing.adoptions.map(item => item.targetRef)).toEqual(['refs/heads/release', 'refs/heads/main']); expect(missing.adoptions[1]!.commandId).not.toBe(missing.adoptions[0]!.commandId);
  });

  it('a port card that differs from what was shown is displayed exactly and needs a fresh y; n declines without writing', async () => {
    const h = harness({ viewFiles: ['note.txt', 'unexpected.txt'] }); await admit(h); h.set(awaiting());
    await until(() => frame(h).includes(windowTitle) && frame(h).includes('DECIDE-HINT'), 'window ready');
    await press(h, CTRL_O); await press(h, 'y', 120);
    await until(() => frame(h).includes(WORDS.confirmBody) && frame(h).includes('unexpected.txt'), 'exact port card');
    expect(frame(h)).toContain(`Reference ${REF} · ${BASE} → `); // the exact line hard-wraps at the window width expect(h.calls).toEqual(['preview:r', 'available', 'prepare']);
    await press(h, 'n', 120);
    await until(() => frame(h).includes(WORDS.next['DELIVERY_CONFIRMATION_DECLINED']!), 'declined');
    expect(h.calls).not.toContain('publish');
    // DW round 4: a delivery interrupted after its yes, before any record, keeps the definite card it answered: its step shows that reference, base and commit, and a repeat whose new plan differs (another commit) shows the exact card again for a fresh y; a repeat interrupted after that yes keeps the newer card, so the next y sends what its step shows and needs no card.
    const OTHER = 'e'.repeat(40), planOptions: NonNullable<Parameters<typeof harness>[0]> = { failAfterYes: { code: 'LEDGER_UNAVAILABLE', message: 'CLAIM-LOST' }, scopeRuns: [awaiting()] };
    const plan = harness(planOptions); await until(() => frame(plan).includes('READY'), 'workline ready');
    await type(plan, '/deliver\r', () => frame(plan).includes(WORDS.hints), 'window ready'); await type(plan, 'y', () => frame(plan).includes('CLAIM-LOST') && unknownShown(plan), 'held after its yes');
    await type(plan, ESC, () => !frame(plan).includes(windowTitle), 'closed');
    await type(plan, '/deliver\r', () => frame(plan).includes(WORDS.heldHints) && unknownShown(plan), 'reopened on its step');
    expect.soft(squeeze(frame(plan))).toContain(squeeze(`Reference ${REF} · ${BASE} → ${COMMIT}`)); planOptions.planCommit = OTHER;
    await type(plan, 'y', () => frame(plan).includes(WORDS.confirmBody) && squeeze(frame(plan)).includes(squeeze(`→ ${OTHER}`)), 'the new plan asked again');
    expect(plan.calls).not.toContain('publish'); planOptions.failAfterYes = { code: 'LEDGER_UNAVAILABLE', message: 'CLAIM-LOST-AGAIN' };
    await type(plan, 'y', () => frame(plan).includes('CLAIM-LOST-AGAIN') && unknownShown(plan), 'held after the new yes');
    await type(plan, ESC, () => !frame(plan).includes(windowTitle), 'closed again');
    await type(plan, '/deliver\r', () => frame(plan).includes(WORDS.heldHints) && squeeze(frame(plan)).includes(squeeze(`Reference ${REF} · ${BASE} → ${OTHER}`)), 'its step shows the newer card');
    await type(plan, 'y', () => squeeze(frame(plan)).includes(squeeze(`Delivered: commit ${OTHER}`)), 'delivered with no further card');
  });

  it('a differing card confirmed with its own y delivers', async () => {
    const h = harness({ viewFiles: ['note.txt', 'unexpected.txt'] }); await admit(h); h.set(awaiting());
    await until(() => frame(h).includes(windowTitle) && frame(h).includes('DECIDE-HINT'), 'window ready');
    await press(h, CTRL_O); await press(h, 'y', 120);
    await until(() => frame(h).includes(WORDS.confirmBody), 'exact port card');
    await press(h, 'y', 120);
    await until(() => frame(h).includes(`Delivered: commit ${COMMIT}`), 'delivered');
    expect(h.calls).toEqual(['preview:r', 'available', 'prepare', 'publish']);
  });

  it('Ctrl+Y, Alt+y and a coalesced Ctrl+O y never deliver, confirm or adopt; only a single typed y does (TERMINAL-UX)', async () => {
    const CTRL_Y = '\u0019', ALT_Y = `${ESC}y`, COALESCED = `${CTRL_O}y`;
    const h = harness({ targets: ['refs/heads/main'], viewFiles: ['note.txt', 'unexpected.txt'] }); await admit(h); h.set(awaiting());
    await until(() => frame(h).includes(windowTitle) && frame(h).includes('DECIDE-HINT'), 'window ready');
    await press(h, CTRL_O); expect(frame(h)).toContain('WINDOW-FOCUS');
    // ready → deliver
    for (const keys of [CTRL_Y, ALT_Y, COALESCED]) { await press(h, keys, 120); expect(h.calls).toEqual(['preview:r']); }
    expect(frame(h)).toContain(windowTitle);
    await press(h, '\r', 120); expect(h.calls).toEqual(['preview:r']); expect(frame(h)).toContain(windowTitle); // Enter decides nothing either
    await press(h, 'y', 120);
    // confirm (a port card that differs from what was shown)
    await until(() => frame(h).includes(WORDS.confirmBody), 'exact port card');
    for (const keys of [CTRL_Y, ALT_Y]) { await press(h, keys, 120); expect(h.calls).toEqual(['preview:r', 'available', 'prepare']); }
    expect(frame(h)).toContain(WORDS.confirmBody);
    await press(h, 'y', 120);
    // delivered → adopt
    await until(() => frame(h).includes(WORDS.adoptHints), 'adoption choice');
    expect(h.calls).toEqual(['preview:r', 'available', 'prepare', 'publish']);
    for (const keys of [CTRL_Y, ALT_Y, '\r']) { await press(h, keys, 120); expect(h.calls.some(call => call.startsWith('adopt:'))).toBe(false); }
    expect(frame(h)).toContain(WORDS.adoptHints);
    await press(h, 'y', 120);
    await until(() => h.calls.at(-1) === 'adopt:refs/heads/main', 'adopted by the typed y');
    expect(h.calls.filter(call => call.startsWith('adopt:'))).toHaveLength(1);
  });

  // Y1 (owner 2026-10-14): adoption with a verification Run from this window, as `task integration-adopt --verification-run` does.
  const REQUIRED = { kind: 'verify', required: true } as const, V1 = { runId: 'verify-run-1', taskId: 'check' }, V2 = { runId: 'verify-run-2', taskId: 'check' };
  async function toVerification(h: Harness) {
    await admit(h); h.set(awaiting());
    await until(() => frame(h).includes(windowTitle) && frame(h).includes('DECIDE-HINT'), 'window ready');
    await press(h, CTRL_O, h.armMs + 60); await press(h, 'y', h.armMs + 120);
    await until(() => frame(h).includes(WORDS.adoptHints), 'adoption choice');
    await press(h, 'y', h.armMs + 120);
    await until(() => frame(h).includes('Verification for refs/heads/main: choose an accepted Run of kind verify'), 'verification step');
  }

  it('a configured verification: the branch y opens the choice; Ctrl+Y, Alt+y, a coalesced key and Enter never adopt; y adopts with the chosen Run', async () => {
    const CTRL_Y = '\u0019', ALT_Y = `${ESC}y`, COALESCED = `${CTRL_O}y`, UP = '\u001b[A';
    const h = harness({ targets: ['refs/heads/main'], verification: REQUIRED, candidates: [[V1, V2]] }); await toVerification(h);
    await until(() => frame(h).includes('Run verify-run-2 · task check · accepted'), 'candidates');
    expect(frame(h)).toContain(WORDS.verifyHints); expect(frame(h)).not.toContain('Adopt without verification'); // required: no unverified row
    expect(frame(h)).toMatch(/› Run verify-run-1/u);
    for (const keys of [CTRL_Y, ALT_Y, COALESCED, '\r']) { await press(h, keys, 120); expect(h.adoptions).toEqual([]); }
    expect(frame(h)).toContain('Nothing was chosen.'); expect(frame(h)).toContain(WORDS.verifyHints); expect(frame(h)).not.toContain('Text typed here'); // The first Enter left typed text without adopting.
    await press(h, DOWN); expect(frame(h)).toMatch(/› Run verify-run-2/u); await press(h, UP); await press(h, DOWN);
    await press(h, 'y', 150);
    await until(() => h.calls.at(-1) === 'adopt:refs/heads/main', 'adopted');
    expect(h.adoptions).toHaveLength(1); expect(h.adoptions[0]!.verificationRunId).toBe('verify-run-2');
    await until(() => squeeze(frame(h)).includes(squeeze(`verified by Run verify-run-2 · adoption command ${h.adoptions[0]!.commandId}`)), 'result line with the command');
    expect(squeeze(transcript(h))).toContain(squeeze(`(verified by Run verify-run-2). Adoption command ${h.adoptions[0]!.commandId}`));
  });

  it('no accepted verification Run: says so and how to make one for this delivery; y does nothing; r reads again and then y adopts', async () => {
    const h = harness({ targets: ['refs/heads/main'], verification: REQUIRED, candidates: [[], [V1]] }); await toVerification(h);
    await until(() => frame(h).includes(WORDS.verifyNoneHints), 'none hints');
    expect(frame(h)).toContain('No accepted Run of kind verify exists in this scope yet.');
    const flat = squeeze(frame(h));
    expect(flat).toMatch(/--delivery-command-idterminal-delivery-[0-9a-f-]{36};/u); expect(flat).toContain('deckentruncreate--scopes');
    await press(h, 'y', 120); expect(h.adoptions).toEqual([]);
    await press(h, 'r', 120);
    expect(h.calls.filter(call => call === 'verification-runs')).toHaveLength(1); // The ignored y started text; r is text too.
    await press(h, '\r'); expect(h.adoptions).toEqual([]); await press(h, 'r', 120);
    await until(() => frame(h).includes('Run verify-run-1 · task check · accepted'), 'read again');
    expect(h.calls.filter(call => call === 'verification-runs')).toHaveLength(2);
    await press(h, 'y', 150);
    await until(() => h.calls.at(-1) === 'adopt:refs/heads/main', 'adopted');
    expect(h.adoptions.map(item => item.verificationRunId)).toEqual(['verify-run-1']);
  });

  it('D1 an identical-list refresh preserves V2 for the next separate-read y', async () => {
    const h = harness({ targets: ['refs/heads/main'], verification: REQUIRED, candidates: [[V1, V2]], decisionArmMs: DECISION_ARM_DEFAULT });
    const read = h.port.verificationRuns;
    let finishRefresh!: () => void;
    const refresh = new Promise<void>(resolve => { finishRefresh = resolve; });
    h.port.verificationRuns = async (...args) => {
      const runs = await read(...args);
      if (h.calls.filter(call => call === 'verification-runs').length > 1) await refresh;
      return runs.map(run => ({ ...run }));
    };
    await toVerification(h);
    await press(h, DOWN); expect(frame(h)).toMatch(/› Run verify-run-2/u);
    await press(h, 'r'); expect(frame(h)).toContain(WORDS.verifyLoading);
    expect(h.adoptions).toEqual([]); finishRefresh();
    await until(() => frame(h).includes('Run verify-run-2 · task check · accepted'), 'same candidates returned');
    await press(h, 'y');
    expect(h.adoptions.map(item => item.verificationRunId)).toEqual(['verify-run-2']);
    await until(() => h.calls.includes('adopt:refs/heads/main'), 'adopted with preserved V2');
  });

  it('D1 reordered, changed-task and shortened verification lists reset selection and require a fresh answer', async () => {
    const changedTask = { ...V1, taskId: 'other-check' };
    const h = harness({ targets: ['refs/heads/main'], verification: REQUIRED,
      candidates: [[V1, V2], [V2, V1], [V2, changedTask], [V2]], decisionArmMs: DECISION_ARM_DEFAULT });
    await toVerification(h);
    for (const selected of [V2, V1, changedTask]) {
      await press(h, DOWN); expect(frame(h)).toContain(`› Run ${selected.runId} · task ${selected.taskId} · accepted`);
      await press(h, 'r'); expect(frame(h)).toMatch(/› Run verify-run-2 · task check/u);
      await press(h, 'y'); expect(h.adoptions).toEqual([]);
      await settle(DECISION_ARM_DEFAULT + 60);
    }
    await press(h, 'y');
    expect(h.adoptions.map(item => item.verificationRunId)).toEqual(['verify-run-2']);
    await until(() => h.calls.includes('adopt:refs/heads/main'), 'fresh answer on the shortened list');
  });

  it('an optional verification also offers adopting without one, recorded as not verified', async () => {
    const h = harness({ targets: ['refs/heads/main'], verification: { kind: 'verify', required: false }, candidates: [[V1]] }); await toVerification(h);
    await until(() => frame(h).includes('Adopt without verification'), 'unverified row');
    await press(h, DOWN); expect(frame(h)).toMatch(/› Adopt without verification/u);
    await press(h, 'r'); expect(frame(h)).toMatch(/› Adopt without verification/u);
    await press(h, 'y', 150);
    await until(() => h.calls.at(-1) === 'adopt:refs/heads/main', 'adopted');
    expect(h.adoptions.map(item => item.verificationRunId)).toEqual([undefined]);
    await until(() => squeeze(frame(h)).includes('notverified·adoptioncommand'), 'not verified result');
  });

  it('a refused verification Run returns to the choice with the typed reason; nothing moved; a retry is a new adoption command', async () => {
    const h = harness({ targets: ['refs/heads/main'], verification: REQUIRED, candidates: [[V1, V2]], refuseRun: { 'verify-run-1': 'ADOPTION_VERIFICATION_MISMATCH' } });
    await toVerification(h);
    await until(() => frame(h).includes('Run verify-run-1 · task check · accepted'), 'candidates');
    await press(h, 'y', 150);
    await until(() => frame(h).includes('ERR:verification verify-run-1 refused'), 'typed refusal in the step');
    expect(frame(h)).toContain(WORDS.verifyHints); expect(h.calls.some(call => call.startsWith('adopt:'))).toBe(false);
    expect(h.views.map(view => view.operation)).toEqual(['deliver-integration']);
    await press(h, DOWN); await press(h, 'y', 150);
    await until(() => h.calls.at(-1) === 'adopt:refs/heads/main', 'adopted with the second Run');
    expect(h.adoptions.map(item => item.verificationRunId)).toEqual(['verify-run-1', 'verify-run-2']);
    expect(h.adoptions[1]!.commandId).not.toBe(h.adoptions[0]!.commandId);
    // DW: an adoption a late error left open keeps its branch and verification: reopened, the choice stays on that branch (another one waits) and y repeats the same command with its own verification; the branch moved once.
    const openOptions: PortOptions = { targets: ['refs/heads/main', 'refs/heads/release'], verification: { kind: 'verify', required: false }, candidates: [[V1, V2]], previewDelivered: true,
      failAfterAdopt: { code: 'LEDGER_UNAVAILABLE', message: 'ADOPT-FINISH-FAILED' } }, open = harness(openOptions); await admit(open); open.set(awaiting());
    await until(() => frame(open).includes(windowTitle) && frame(open).includes('DECIDE-HINT'), 'window ready');
    await type(open, CTRL_O, () => frame(open).includes(focus.window), 'window focus'); await type(open, 'y', () => frame(open).includes(WORDS.adoptHints), 'adoption choice');
    await type(open, DOWN, () => /› refs\/heads\/release/u.test(frame(open)), 'second branch'); await type(open, 'y', () => frame(open).includes('Run verify-run-1 · task check · accepted'), 'candidates');
    await type(open, 'y', () => frame(open).includes('ADOPT-FINISH-FAILED'), 'late adoption failure'); await type(open, ESC, () => !frame(open).includes(windowTitle), 'closed');
    const done = awaiting(); open.set({ ...done, tasks: [{ ...done.tasks[0]!, resultBrief: { runDelivery: { schemaVersion: 2, application: 'reference-only', state: 'delivered', commit: COMMIT,
      commandId: open.views[0]!.commandId, targetRef: REF } } }] } as unknown as RunView);
    // DW round 2: the held branch has left the configured list: the reopened window shows that branch by name (what y sends), never another row as the selected one; its y is refused by the allow-list before the record is read, so the command stays held.
    openOptions.targets = ['refs/heads/main'];
    await type(open, '/deliver\r', () => /› refs\/heads\/release/u.test(frame(open)) && !frame(open).includes('refs/heads/main'), 'reopened on the held branch, shown by name');
    await type(open, 'y', () => frame(open).includes('target refs/heads/release denied') && unknownShown(open), 'refused by the allow-list, still held');
    // DW round 4: the configured verification kind changes meanwhile: the held command keeps the kind of its first send (the engine compares the whole command).
    openOptions.targets = ['refs/heads/main', 'refs/heads/release']; openOptions.verification = { kind: 'verify-next', required: false };
    // Owner 11-30: the refused step offers r and Esc only; /deliver opens the held step again, where y repeats it and the step names its verification.
    await type(open, ESC, () => !frame(open).includes(windowTitle), 'closed, still held');
    await type(open, '/deliver\r', () => /› refs\/heads\/release/u.test(frame(open)) && unknownShown(open), 'the held step again');
    expect.soft(squeeze(frame(open))).toContain(squeeze('Verification sent with it: Run verify-run-1 of kind verify.'));
    await type(open, 'y', () => open.calls.includes('adopt-replay'), 'the same adoption repeated');
    const held = open.adoptions[0]!.commandId;
    expect(open.adoptions.map(item => [item.commandId, item.verificationRunId, item.targetRef])).toEqual([0, 1, 2].map(() => [held, 'verify-run-1', 'refs/heads/release']));
    expect(open.calls.filter(call => call.startsWith('adopt:'))).toEqual(['adopt:refs/heads/release']); expect(open.views.filter(view => view.operation === 'adopt-integration')).toHaveLength(1);
  });

  it('n, Esc and Ctrl+C in the verification step go back to the branch choice; the branch is never moved', async () => {
    for (const key of ['n', ESC, '\u0003']) {
      const h = harness({ targets: ['refs/heads/main'], verification: REQUIRED, candidates: [[V1]] }); await toVerification(h);
      await until(() => frame(h).includes('Run verify-run-1'), 'candidates');
      await press(h, key, 150);
      await until(() => frame(h).includes(WORDS.adoptHints), 'back at the branch choice');
      expect(h.adoptions).toEqual([]); expect(frame(h)).toContain(windowTitle);
      for (const view of mounted.splice(0)) view.unmount();
    }
  });

  it('/deliver lists the scope\'s waiting tasks; the chosen window opens in the foreground', async () => {
    const h = harness({ scopeRuns: [awaiting('r1', 'FIRST-TASK'), awaiting('r2', 'SECOND-TASK'), run(COMPLETED, 'accepted', 'none', 'r3', 'NOTHING-TASK')] });
    await settle(80); await press(h, '/deliver\r', 150);
    await until(() => frame(h).includes(WORDS.pickerTitle) && frame(h).includes('SECOND-TASK'), 'picker');
    expect(frame(h)).not.toContain('NOTHING-TASK');
    await press(h, DOWN); await press(h, '\r', 150);
    await until(() => frame(h).includes('Delivery · SECOND-TASK') && frame(h).includes(WORDS.hints), 'chosen window');
    expect(frame(h)).toContain('WINDOW-FOCUS'); expect(h.calls).toEqual(['preview:r2']);
  });

  it('/deliver says the part is unavailable without the trusted delivery port', async () => {
    const h = harness({ port: false }); await settle(80);
    await press(h, '/deliver\r', 150);
    await until(() => transcript(h).includes('NO-PORT deliver'), 'unavailable');
  });
});


it('routes a registered target into the queue and asks each exact batch card with a fresh single y', async () => {
  const h = harness(), originalPreview = h.port.preview;
  const display = { schemaVersion: 1, labelKey: 'queue.git.target', basisKey: 'queue.git.basis', versionKey: 'queue.git.version', prepareActionKey: 'queue.git.prepare' } as const;
  let commandId = '', state = 'queued', phase = 0, marked = true;
  const view = () => targetQueueViewSchema.parse({ schemaVersion: 1, commandId, identity: { scopeId: 's', runId: 'r', taskId: 'task', attemptId: 'a', generation: 1, layoutRevision: 'l' },
    operation: 'delivery', target: { kind: 'git-ref', id: 'refs/heads/integration' }, display, state, outcome: state === 'settled' ? 'adopted' : null,
    revision: phase, observedAt: Date.now(), freshness: 'last-known', position: state === 'settled' ? null : 1,
    nextAction: state === 'awaiting-confirmation' ? 'confirm-batch' : state === 'settled' ? 'inspect-receipt' : state === 'expired' ? 'prepare-current' : 'wait-service', responsibility: 'service', basis: null, verification: null, evidenceRefs: [] });
  h.port.preview = async target => ({ ...await originalPreview(target), queueTarget: 'refs/heads/integration' });
  h.port.queue = { async reattempt() { return false; },
    async prepareCurrent(_target, id) { commandId = id; h.calls.push('enqueue'); return view(); },
    async inspect() { return view(); },
    async confirm(_scope, _command, ask) {
      // M1: the first confirmation comes from a marked terminal; the client refuses it before any card.
      if (marked) { marked = false; throw ErrorRegistry.createError('DELIVERY_INTERACTIVE_REQUIRED'); }
      for (const operation of ['publish', 'adopt'] as const) {
        const card: Omit<QueueConsent, 'capability'> = { schemaVersion: 1, digest: 'd'.repeat(64), operation, expiresAt: Date.now() + 60000,
          target: { kind: 'git-ref', id: 'refs/heads/integration' }, display, items: [{ commandId, from: BASE, to: COMMIT, candidateDigest: 'c'.repeat(64), verificationReceipt: 'e'.repeat(64), changes: ['note.txt'] }] };
        if (!await ask(card)) throw new Error('declined'); phase++;
      }
      state = 'settled'; h.calls.push('queue-settled'); return { settledPrefix: 1, items: [{ commandId, published: true, state: 'settled' }] };
    },
  };
  await admit(h); h.set(awaiting()); await until(() => frame(h).includes(windowTitle) && frame(h).includes('DECIDE-HINT'), 'delivery ready');
  await press(h, CTRL_O); await press(h, 'y'); await until(() => frame(h).includes('Queued'), 'durable queue state');
  expect(h.calls).toContain('enqueue'); expect(h.calls).not.toContain('prepare'); expect(h.calls).not.toContain('publish');
  // M1 round 6: a reopened ticket reads afresh; an older read (A) that fails after the reopen's read (B) never replaces B's view.
  let releaseA = () => {}, inspects = 0, aFailed = false; const heldA = new Promise<void>(resolve => { releaseA = resolve; });
  h.port.queue.inspect = async () => { if (++inspects === 1) { await heldA; aFailed = true; throw Object.assign(new Error('STALE-READ'), { code: 'QUEUE_UNAVAILABLE' }); } return view(); };
  await type(h, ESC, () => !frame(h).includes(windowTitle), 'ticket window closed');
  await type(h, '/deliver\r', () => inspects === 1 && frame(h).includes(windowTitle), 'read A pending');
  await type(h, ESC, () => !frame(h).includes(windowTitle), 'closed while A loads');
  await type(h, '/deliver\r', () => inspects === 2 && frame(h).includes(windowTitle) && frame(h).includes('Queued'), 'B shown');
  releaseA(); await until(() => aFailed, 'A failed late');
  expect(frame(h)).not.toContain('STALE-READ'); expect(frame(h)).toContain('Queued'); h.port.queue.inspect = async () => view();
  // M1 round 7: a ticket the service no longer returns says so and stays closable; a reopen reads it afresh. DW round 6: Esc writes its last read state (expired) and next action.
  state = 'expired'; await type(h, 'r', () => frame(h).includes('Expired'), 'an expired ticket read'); h.port.queue.inspect = async () => null;
  await type(h, 'r', () => squeeze(frame(h)).includes(squeeze('can no longer be read in this scope')), 'missing ticket said'); const beforeMissing = transcript(h).length;
  await type(h, ESC, () => !frame(h).includes(windowTitle) && transcript(h).slice(beforeMissing).includes('the queue ticket as deckent last read it'), 'missing ticket window closes');
  for (const shown of ['Expired', 'Next: Re-prepare on current base']) expect(squeeze(frame(h))).toContain(squeeze(shown)); expect(transcript(h).slice(beforeMissing)).not.toContain('left waiting'); h.port.queue.inspect = async () => view(); state = 'queued';
  await type(h, '/deliver\r', () => frame(h).includes(windowTitle) && frame(h).includes('Queued'), 'ticket read afresh');
  state = 'awaiting-confirmation'; await press(h, 'r'); await press(h, 'y');
  // The refused confirmation names the next step; the ticket survives, r reads it again and a fresh y asks the cards.
  await until(() => frame(h).includes(WORDS.next['DELIVERY_INTERACTIVE_REQUIRED']!.slice(0, 40)) && phase === 0, 'refused confirmation, ticket kept');
  expect(squeeze(frame(h))).toContain(squeeze('From the earlier preview of Attempt a#1 (not read again): 1 files changed')); expect(squeeze(frame(h))).not.toContain(squeeze(WORDS.where)); // DW round 8
  await press(h, 'r'); await press(h, 'y');
  await until(() => frame(h).includes('Publish delivery references'), 'exact publication card');
  await press(h, 'yy'); await press(h, '\u0019'); expect(phase).toBe(0);
  await press(h, 'y'); expect(phase).toBe(0); await press(h, '\r'); expect(phase).toBe(0);
  await press(h, 'y'); await until(() => frame(h).includes('Adopt the verified prefix'), 'separate adoption card'); expect(phase).toBe(1);
  // M1 round 8: refocusing the window while the confirmed ticket is read again keeps that read; its result shows.
  let releaseRead = () => {}, readHeld = false; const heldRead = new Promise<void>(resolve => { releaseRead = resolve; });
  h.port.queue.inspect = async () => { readHeld = true; await heldRead; return view(); };
  await type(h, 'y', () => readHeld, 'post-confirmation read pending'); expect(phase).toBe(2);
  await type(h, CTRL_O, () => frame(h).includes(focus.composer), 'composer focus');
  await type(h, '/deliver\r', () => frame(h).includes(focus.window), 'refocused during the read');
  releaseRead(); await until(() => frame(h).includes('Adopted'), 'retained queue result'); expect(phase).toBe(2);
  expect(h.calls).toContain('queue-settled');
  // DW round 2: a later status read that fails keeps the ticket's known state on screen with the failure, and Esc never says "not done" for a ticket that exists (the missing-ticket read above included).
  h.port.queue.inspect = async () => { throw Object.assign(new Error('LATER-READ-LOST'), { code: 'QUEUE_UNAVAILABLE' }); };
  await type(h, 'r', () => frame(h).includes('LATER-READ-LOST'), 'a later read failed');
  expect(frame(h)).toContain('Adopted'); await type(h, ESC, () => !frame(h).includes(windowTitle), 'closed after the failed read');
  expect(transcript(h)).not.toContain('Delivery not done');
  // DW: the confirmation's own returned outcome is kept on the window: a good status read after it never erases it, and when a later read fails Esc names it, never "not done". DW round 6: one combination per execution (a refusal stops the batch): published then refused; settled, the next one "publication not confirmed" (`published: false` proves no absence); not known. Three tickets confirmed: the count is of returned outcomes. DW round 7: "press r" follows the last read ticket (`state`), never the returned outcome.
  const combos: readonly { result: (id: string) => TargetBatchExecution; lines: (id: string) => readonly string[]; waiting: boolean; state: string }[] = [{ result: id => ({ settledPrefix: 0, items: [{ commandId: id, published: true, state: 'refused', reason: 'QUEUE_CONFLICT' }] }), lines: id => ['Returned ticket outcomes: 0 of 1 settled', `${id}: refused (published).`], waiting: true, state: 'queued' },
    { result: id => ({ settledPrefix: 1, items: [{ commandId: id, published: true, state: 'settled' }, { commandId: 'terminal-queue-second', published: false, state: 'refused', reason: 'QUEUE_CONFLICT' }] }),
      lines: id => ['Returned ticket outcomes: 1 of 2 settled', `${id}: settled (published)`, 'terminal-queue-second: refused (publication not confirmed).'], waiting: false, state: 'awaiting-confirmation' },
    { result: id => ({ settledPrefix: 0, items: [{ commandId: id, published: false, state: 'unknown', reason: 'QUEUE_CONFLICT' }] }), lines: id => ['Returned ticket outcomes: 0 of 1 settled', `${id}: outcome not known (publication not confirmed)`], waiting: false, state: 'settled' }];
  for (const combo of combos) {
    const lost = harness({ scopeRuns: [awaiting()] }), previewOf = lost.port.preview; state = 'awaiting-confirmation'; phase = 0; let statusReads = 0;
    lost.port.preview = async target => ({ ...await previewOf(target), queueTarget: 'refs/heads/integration' });
    lost.port.queue = { async reattempt() { return false; }, async prepareCurrent(_target, id) { commandId = id; return view(); }, async inspect() { return view(); }, async confirm(_scope, _command, ask) {
        if (!await ask({ schemaVersion: 1, digest: 'd'.repeat(64), operation: 'publish', expiresAt: Date.now() + 60000, target: { kind: 'git-ref', id: 'refs/heads/integration' }, display,
          items: [commandId, 'terminal-queue-second', 'terminal-queue-third'].map(id => ({ commandId: id, from: BASE, to: COMMIT, candidateDigest: 'c'.repeat(64), verificationReceipt: 'e'.repeat(64), changes: ['note.txt'] })) })) throw new Error('declined');
        lost.port.queue!.inspect = async () => { if (++statusReads === 1) return view(); throw Object.assign(new Error('STATUS-READ-LOST'), { code: 'QUEUE_UNAVAILABLE' }); };
        state = combo.state; return combo.result(commandId); } };
    await until(() => frame(lost).includes('READY'), 'workline ready'); await type(lost, '/deliver\r', () => frame(lost).includes(WORDS.hints), 'delivery ready');
    await type(lost, 'y', () => frame(lost).includes(WORDS.queue!.hints), 'ticket shown'); await type(lost, 'y', () => frame(lost).includes('Publish delivery references'), 'publication card'); await type(lost, 'y', () => statusReads === 1 && frame(lost).includes(WORDS.queue!.hints), 'a good status read');
    await type(lost, 'r', () => frame(lost).includes('STATUS-READ-LOST'), 'a later status read failed');
    const outcomes = combo.lines(commandId).map(squeeze); for (const line of outcomes) expect(squeeze(frame(lost))).toContain(line); expect(squeeze(frame(lost))).not.toContain(squeeze(WORDS.where)); // DW round 7: no earlier preview's "where"
    expect(squeeze(frame(lost)).includes(squeeze(WORDS.queue!.waiting))).toBe(combo.waiting); expect(squeeze(frame(lost))).not.toContain('notpublished'); expect(frame(lost)).not.toContain('Confirmed batch');
    await type(lost, ESC, () => !frame(lost).includes(windowTitle) && outcomes.every(line => squeeze(frame(lost)).includes(line)), 'closed: the summary names each returned outcome');
    expect(squeeze(frame(lost))).not.toContain(squeeze(WORDS.queue!.waiting)); expect(squeeze(transcript(lost))).not.toContain('notpublished'); expect(transcript(lost)).not.toContain('Delivery not done');
  }
});

/** A queued ticket of Attempt b#1 (DW round 8: newer than the previewed Attempt a#1). */
const ticket = (id: string, target: string) => targetQueueViewSchema.parse({ schemaVersion: 1, commandId: id, identity: { scopeId: 's', runId: 'r', taskId: 'task', attemptId: 'b', generation: 1, layoutRevision: 'l' },
  operation: 'delivery', target: { kind: 'git-ref', id: target }, display: { schemaVersion: 1, labelKey: 'queue.git.target', basisKey: 'queue.git.basis', versionKey: 'queue.git.version',
    prepareActionKey: 'queue.git.prepare' }, state: 'queued', outcome: null, revision: 0, observedAt: Date.now(), freshness: 'last-known', position: 1, nextAction: 'wait-service', responsibility: 'service', basis: null, verification: null, evidenceRefs: [] });
it('shows the re-attempt line in the window frame before the y that enqueues; without it the frame stays as before', async () => {
  for (const reattempt of [true, false]) {
    const h = harness(), originalPreview = h.port.preview, enqueued: string[] = [];
    h.port.preview = async target => ({ ...await originalPreview(target), queueTarget: 'refs/heads/integration', ...(reattempt ? { reattempt: true as const } : {}) });
    h.port.queue = { async reattempt() { return reattempt; }, async prepareCurrent(_target, id) { enqueued.push(id); throw new Error('queue-recorded'); }, async inspect() { return null; }, async confirm() { throw new Error('must-not-confirm'); } };
    // The ready preview (its file row), not the loading frame, is what the person reads before y.
    await admit(h); h.set(awaiting()); await until(() => frame(h).includes(windowTitle) && frame(h).includes('note.txt') && frame(h).includes('DECIDE-HINT'), 'delivery ready');
    expect(squeeze(frame(h)).includes(squeeze(WORDS.reattempt))).toBe(reattempt); expect(enqueued).toEqual([]);
    await press(h, CTRL_O); await press(h, 'y'); await until(() => frame(h).includes('queue-recorded'), 'enqueue reached');
    expect(enqueued).toHaveLength(1); expect(h.calls).not.toContain('prepare'); expect(h.calls).not.toContain('publish');
  }
  // Owner 11-30: an enqueue whose response is lost stays held with its own request (Attempt, branch, intent), shown in its window; r only shows a ticket read that matches that request and releases nothing; y sends the same request under the same id until its own answer comes back (the store replays the same ticket). The configured branch changing meanwhile changes nothing that is sent.
  const lost = harness(), previewOf = lost.port.preview, sent: string[] = [], requests: QueueRequest[] = [];
  lost.port.preview = async target => ({ ...await previewOf(target), queueTarget: 'refs/heads/integration', summary: deliverySummaryFixture(), diffs: [{ path: 'note.txt', lines: ['@@ -1 +1 @@', '+NOTE LINE'], hidden: 0, unavailable: null }] });
  let branch = 'refs/heads/integration', inspects = 0;
  // As the real port: the request is resolved locally (today's branch) unless repeated, `sent` comes before it leaves the process; the third send is answered.
  lost.port.queue = { async reattempt() { return false; }, async prepareCurrent(_target, id, send) {
    const request = send?.request ?? { identity: { scopeId: 's', runId: 'r', taskId: 'task', attemptId: 'b', generation: 1, layoutRevision: 'l' }, target: branch, reattempt: false };
    send?.sent?.(request); sent.push(id); requests.push(request); if (sent.length < 3) throw Object.assign(new Error('RESPONSE-LOST'), { code: 'LOCAL_RUNTIME_UNAVAILABLE' });
    return ticket(id, request.target); },
    async inspect(_scope, id) { inspects++; return ticket(id, 'refs/heads/other'); }, async confirm() { throw new Error('must-not-confirm'); } };
  await admit(lost); lost.set(awaiting()); await until(() => frame(lost).includes(windowTitle) && frame(lost).includes('DECIDE-HINT'), 'delivery ready');
  await type(lost, CTRL_O, () => frame(lost).includes(focus.window), 'window focus'); await type(lost, 'y', () => frame(lost).includes('RESPONSE-LOST'), 'response lost');
  // DW round 8: the earlier preview keeps its own Attempt (a#1), named beside the Attempt the request sends (b#1), before and after the reopen, with its diff.
  const attributed = () => { for (const shown of ['This command is for Attempt b#1; the evidence shown here is from Attempt a#1.', 'From the earlier preview of Attempt a#1 (not read again):',
    "Worker's own report", 'note.txt']) expect(squeeze(frame(lost))).toContain(squeeze(shown)); }; attributed();
  await type(lost, ESC, () => !frame(lost).includes(windowTitle), 'closed'); branch = 'refs/heads/other';
  expect(transcript(lost)).not.toContain('Delivery not done'); expect(squeeze(transcript(lost))).toContain(squeeze('is not known yet (it may already have taken effect)'));
  await type(lost, '/deliver\r', () => frame(lost).includes(WORDS.heldHints) && unknownShown(lost), 'reopened');
  expect(squeeze(frame(lost))).toContain(squeeze('Queue preparation for Attempt b#1 onto refs/heads/integration')); attributed();
  await type(lost, '\r', () => frame(lost).includes('+NOTE LINE'), 'its diff after the reopen'); await type(lost, ESC, () => !frame(lost).includes('+NOTE LINE'), 'back to its step'); attributed();
  // A ticket read of another request is not this ticket: r shows the result is not known and releases nothing.
  await type(lost, 'r', () => inspects === 1 && squeeze(frame(lost)).includes(squeeze(`This view does not confirm command ${sent[0]!} as applied`)), 'r shows no matching ticket');
  expect(frame(lost)).not.toContain('Queued'); expect(unknownShown(lost)).toBe(true);
  // DW round 4: a ticket matching every field the view shows (id, Attempt, Git branch) is named by those fields only: the view does not show the re-attempt intent, so its status is not shown as this request's and the result stays not known.
  lost.port.queue.inspect = async (_scope, id) => ticket(id, 'refs/heads/integration');
  await type(lost, 'r', () => squeeze(frame(lost)).includes(squeeze(`A ticket with command ${sent[0]!} is listed for Attempt b#1 onto refs/heads/integration`)), 'r names the shown fields');
  expect(frame(lost)).not.toContain('Queued'); expect(unknownShown(lost)).toBe(true);
  const listed = ticket(sent[0]!, 'refs/heads/integration');
  expect([ticketOf(listed, sent[0]!, requests[0]!), ticketOf({ ...listed, target: { kind: 'erp-order', id: 'refs/heads/integration' } }, sent[0]!, requests[0]!)]).toEqual([true, false]);
  await type(lost, 'y', () => sent.length === 2 && frame(lost).includes('RESPONSE-LOST') && unknownShown(lost), 'the same request, still held');
  await type(lost, ESC, () => !frame(lost).includes(windowTitle), 'closed again');
  await type(lost, '/deliver\r', () => frame(lost).includes(WORDS.heldHints) && unknownShown(lost), 'reopened again');
  await type(lost, 'y', () => frame(lost).includes('Queued'), 'its own answer');
  expect(sent).toEqual([sent[0], sent[0], sent[0]]); expect(requests.map(request => request.target)).toEqual(['refs/heads/integration', 'refs/heads/integration', 'refs/heads/integration']);
});

it('offers current-base queue preparation after a typed stale-base refusal', async () => {
  const h = harness(), queued: string[] = [], inspected: string[] = [], identity = { scopeId: 's', runId: 'r', taskId: 'task', attemptId: 'a', generation: 1, layoutRevision: 'l' };
  const busy = () => ErrorRegistry.createError('RUNTIME_SERVICE_BUSY');
  h.port.preview = async () => { throw Object.assign(new Error('base advanced'), { code: 'PATCH_BASE_ADVANCED' }); };
  // As the real port: `sent` before the request leaves the process; the repeat is answered BUSY at the service's admission.
  h.port.queue = { async reattempt() { return false; }, async prepareCurrent(_target, command, send) {
    send?.sent?.(send.request ?? { identity, target: 'refs/heads/integration', reattempt: false }); queued.push(command);
    if (queued.length > 1) { send?.unaccepted?.(); throw busy(); } throw new Error('adapter unavailable'); },
    async inspect(_scope, command) { inspected.push(command); return null; }, async confirm() { throw new Error('must-not-confirm'); } };
  await admit(h); h.set(awaiting()); await until(() => frame(h).includes('base advanced'), 'typed base refusal');
  // The re-prepare key is offered next to closing, never instead of it (keys show once the window holds the keyboard).
  await press(h, CTRL_O); expect(frame(h)).toContain(WORDS.queue!.reprepare); expect(frame(h)).toContain(WORDS.failedHints);
  await press(h, 'r'); await until(() => frame(h).includes('adapter unavailable'), 'queue preparation refusal');
  expect(queued).toHaveLength(1); expect(h.calls).not.toContain('publish');
  // Owner 11-30: the refused enqueue left this process, so its id stays held: no re-prepare of a new ticket is offered, no record read releases it; r only shows its ticket read (none) and sends nothing, the refused step offers r and Esc, and its own step's y sends that same request again.
  expect(frame(h)).not.toContain(WORDS.queue!.reprepare); expect(unknownShown(h)).toBe(true); expect(inspected).toEqual([]);
  await type(h, 'r', () => inspected.length === 1 && frame(h).includes('adapter unavailable') && squeeze(frame(h)).includes(squeeze(`This view does not confirm command ${queued[0]!} as applied`)), 'r shows no ticket');
  expect(queued).toHaveLength(1); expect(inspected).toEqual([queued[0]]); expect(squeeze(frame(h))).not.toContain(squeeze('y repeats this same command'));
  expect(squeeze(frame(h))).not.toContain(squeeze('sends this same request')); // DW round 4: the refused step announces no y
  // DW round 5: a ticket read that fails observed nothing: r says the record could not be read, never that it lists no ticket; nothing is sent.
  h.port.queue.inspect = async () => { throw Object.assign(new Error('INSPECT-LOST'), { code: 'QUEUE_UNAVAILABLE' }); };
  await type(h, 'r', () => squeeze(frame(h)).includes(squeeze(`deckent's record could not be read for command ${queued[0]!}`)), 'r says the ticket was not read'); expect(queued).toHaveLength(1);
  await type(h, ESC, () => !frame(h).includes(windowTitle), 'closed, still held');
  await type(h, '/deliver\r', () => frame(h).includes(WORDS.heldHints) && unknownShown(h), 'its own step');
  // A repeat of an uncertain enqueue is never released by a BUSY answer: the first call may have been accepted.
  await type(h, 'y', () => queued.length === 2 && frame(h).includes('request capacity'), 'the same enqueue sent again'); expect(queued[1]).toBe(queued[0]); expect(unknownShown(h)).toBe(true);
  // The first call of a new id refused BUSY at the service's admission was never accepted: it is not held (Esc says not done), and a new id comes next.
  const first = harness(), ids: string[] = [];
  first.port.preview = h.port.preview;
  first.port.queue = { async reattempt() { return false; }, async prepareCurrent(_target, command, send) {
    send?.sent?.({ identity, target: 'refs/heads/integration', reattempt: false }); ids.push(command); send?.unaccepted?.(); throw busy(); },
    async inspect() { return null; }, async confirm() { throw new Error('must-not-confirm'); } };
  await admit(first); first.set(awaiting()); await until(() => frame(first).includes('base advanced'), 'typed base refusal');
  await type(first, CTRL_O, () => frame(first).includes(WORDS.queue!.reprepare), 'window focus'); await type(first, 'r', () => ids.length === 1 && frame(first).includes('request capacity'), 'refused BUSY');
  expect(unknownShown(first)).toBe(false);
  await type(first, ESC, () => transcript(first).includes('Delivery not done'), 'not done');
  await type(first, '/deliver\r', () => frame(first).includes(WORDS.queue!.reprepare), 'reopened'); await type(first, 'r', () => ids.length === 2, 'a new enqueue');
  expect(ids[1]).not.toBe(ids[0]);
  // DW round 8: a refused check's patch sent by r stays, once the reply is lost, the worker's earlier patch of its Attempt (never "nothing was written") across a reopen; the ticket its repeat returns (Attempt b#1), refused at confirmation, still shows it with both Attempts named, its diff and no no-write default.
  const patched = harness({ failPreview: { code: 'PATCH_BASE_ADVANCED', message: 'base advanced' } }), sends: string[] = [];
  patched.port.queue = { async reattempt() { return false; }, async prepareCurrent(_target, command, send) { const request = send?.request ?? { identity, target: 'refs/heads/integration', reattempt: false };
    send?.sent?.(request); sends.push(command); if (sends.length === 1) throw Object.assign(new Error('REPLY-LOST'), { code: 'LOCAL_RUNTIME_UNAVAILABLE' });
    return { ...ticket(command, request.target), state: 'awaiting-confirmation', nextAction: 'confirm-batch' }; }, async inspect() { return null; }, async confirm() { throw ErrorRegistry.createError('DELIVERY_INTERACTIVE_REQUIRED'); } };
  const patchKept = () => { for (const shown of ["The worker's earlier patch for Attempt a#1 (read-only, not read again): 1 file(s), +1 / -1", 'src.js']) expect(squeeze(frame(patched))).toContain(squeeze(shown));
    expect(squeeze(frame(patched))).not.toContain(squeeze('nothing was written')); };
  await admit(patched); patched.set(awaiting()); await until(() => frame(patched).includes('What the worker changed'), 'refused check with its patch');
  await type(patched, CTRL_O, () => frame(patched).includes(focus.window), 'window focus'); await type(patched, 'r', () => frame(patched).includes('REPLY-LOST') && unknownShown(patched), 'enqueue reply lost'); patchKept();
  await type(patched, ESC, () => !frame(patched).includes(windowTitle), 'closed, held'); await type(patched, '/deliver\r', () => frame(patched).includes(WORDS.heldHints), 'its own step'); patchKept();
  await type(patched, 'y', () => frame(patched).includes(WORDS.queue!.hints), 'the repeat returns its ticket');
  await type(patched, 'y', () => frame(patched).includes(WORDS.next['DELIVERY_INTERACTIVE_REQUIRED']!.slice(0, 40)), 'confirmation refused'); patchKept();
  expect(squeeze(frame(patched))).toContain(squeeze('This command is for Attempt b#1; the evidence shown here is from Attempt a#1.')); expect(squeeze(frame(patched))).not.toContain(squeeze(WORDS.nextDefault));
  await type(patched, '\r', () => frame(patched).includes('+WORKER LINE'), 'its diff opens'); expect(sends).toEqual([sends[0], sends[0]]);
});

it('a refused preview offering r shows the re-attempt line before r, and that enqueue carries the intent; at 0 neither (real port)', async () => {
  for (const reattempts of [1, 0]) {
    const h = harness(), real = realQueuePort({ reattempts }, true);
    h.port.preview = real.subject.preview; h.port.queue = real.subject.queue!;
    await admit(h); h.set(awaiting()); await until(() => frame(h).includes('base advanced'), 'typed base refusal');
    await press(h, CTRL_O); expect(frame(h)).toContain(WORDS.queue!.reprepare);
    expect(squeeze(frame(h)).includes(squeeze(WORDS.reattempt))).toBe(reattempts > 0); expect(real.enqueued).toEqual([]);
    await press(h, 'r'); await until(() => frame(h).includes('queue-recorded'), 'enqueue reached');
    expect(real.enqueued).toHaveLength(1);
    if (reattempts > 0) expect(real.enqueued[0]).toMatchObject({ deliveryIntent: 'service-reattempt', target: { kind: 'git-ref', id: 'refs/heads/integration' } });
    else expect(real.enqueued[0]).not.toHaveProperty('deliveryIntent');
    expect(h.calls).not.toContain('prepare'); expect(h.calls).not.toContain('publish');
  }
});

it('without a queue port a stale-base refusal offers only closing; r does nothing', async () => {
  const h = harness();
  h.port.preview = async () => { throw Object.assign(new Error('base advanced'), { code: 'PATCH_BASE_ADVANCED' }); };
  await admit(h); h.set(awaiting()); await until(() => frame(h).includes('base advanced'), 'typed base refusal');
  await press(h, CTRL_O); expect(frame(h)).toContain(WORDS.failedHints); expect(frame(h)).not.toContain(WORDS.queue!.reprepare);
  await press(h, 'r'); expect(frame(h)).toContain('base advanced'); expect(h.calls).not.toContain('prepare');
  // DW round 2: while a delivery command is held (a late error left its record open), r never starts a queue ticket, even where a queue target and a re-preparable refusal would offer one: it reads that command's record again (still open, still held).
  const heldOptions: PortOptions = { failAfterPublish: { code: 'LEDGER_UNAVAILABLE', message: 'FINISH-FAILED' } }, held = harness(heldOptions), tickets: string[] = [];
  held.port.queue = { async reattempt() { return false; }, async prepareCurrent(_target, id) { tickets.push(id); throw new Error('must-not-enqueue'); }, async inspect() { return null; },
    async confirm() { throw new Error('must-not-confirm'); } };
  await admit(held); held.set(awaiting()); await until(() => frame(held).includes(windowTitle) && frame(held).includes('DECIDE-HINT'), 'window ready');
  await type(held, CTRL_O, () => frame(held).includes(focus.window), 'window focus'); await type(held, 'y', () => frame(held).includes('FINISH-FAILED'), 'late failure');
  await type(held, ESC, () => !frame(held).includes(windowTitle), 'closed');
  await type(held, '/deliver\r', () => frame(held).includes(windowTitle) && unknownShown(held), 'reopened on the held command');
  heldOptions.refuseEngine = { code: 'PATCH_CONFLICT', message: 'REPEAT-CONFLICT' };
  await type(held, 'y', () => frame(held).includes('REPEAT-CONFLICT'), 'the repeat refused');
  const before = held.recordReads.length;
  await type(held, 'r', () => held.recordReads.length > before, 'r reads the held command\'s record');
  expect(tickets).toEqual([]); expect(unknownShown(held)).toBe(true); expect(held.calls.filter(call => call === 'publish')).toHaveLength(1);
});

// Read-only diff inside the delivery window (alpha.46): the port carries bounded per-file hunks, the window shows them; seeing never delivers.
describe('bounded per-file diffs (cli-terminal port)', () => {
  const file = (text: string | null) => text === null ? null : { text, mode: '100644', digest: 'd' };
  const render = (path: string, before: string | null, after: string | null) => ['--- a/' + path, '+++ b/' + path, '@@ -1 +1 @@', `-${before ?? ''}`, `+${after ?? ''}`].join('\n');
  const change = (path: string, before: string | null, after: string | null) => ({ path, before: file(before), after: file(after) }) as never;
  it('renders a normal change; a NUL, a byte-oversized side and files beyond the file bound carry a typed reason and never reach the renderer', () => {
    let rendered = 0;
    const count = (path: string, before: string | null, after: string | null) => { rendered++; return render(path, before, after); };
    const [normal, binary, big] = patchDiffs([change('a.txt', 'x\n', 'y\n'), change('b.bin', 'a\0b', 'c'), change('c.txt', 'x', 'y'.repeat(70_000))], count);
    expect(normal).toMatchObject({ path: 'a.txt', lines: ['@@ -1 +1 @@', '-x', '+y'], hidden: 0, unavailable: null });
    expect(binary).toMatchObject({ path: 'b.bin', lines: [], unavailable: 'binary' }); expect(big).toMatchObject({ path: 'c.txt', lines: [], unavailable: 'too-large' });
    expect(rendered).toBe(1);
    const many = patchDiffs(Array.from({ length: 52 }, (_, index) => change(`f${String(index).padStart(2, '0')}.txt`, 'x', 'y')), render);
    expect(many.slice(0, 50).every(diff => diff.unavailable === null)).toBe(true); expect(many.slice(50).map(diff => diff.unavailable)).toEqual(['too-large', 'too-large']);
  });
  it('cuts a long body at the line bound and counts what it hid; a mode-only change shows its mode line', () => {
    const [long] = patchDiffs([change('l.txt', 'x', 'y')], () => ['--- a', '+++ b', ...Array.from({ length: 600 }, (_, index) => `+line ${index}`)].join('\n'));
    expect(long!.lines).toHaveLength(400); expect(long!.hidden).toBe(200);
    const [mode] = patchDiffs([{ path: 'm.sh', before: { text: 'same', mode: '100644', digest: 'd' }, after: { text: 'same', mode: '100755', digest: 'e' } } as never], render);
    expect(mode!.lines).toEqual(['mode 100644 -> 100755 m.sh']);
  });
  it('the real port keeps the Attempt, base and proposal of the preview and adds the diffs of the same patch', async () => {
    const root = mkdtempSync(join(tmpdir(), 'deckent-port-diffs-')); mkdirSync(join(root, '.deckent'));
    writeFileSync(join(root, '.deckent', 'config.json'), JSON.stringify({ execution: { docker: { executable: 'docker', imageId: `sha256:${'a'.repeat(64)}`, memoryBytes: 2147483648, pids: 128, cpus: 2,
      logMaxSizeKiB: 1024, logMaxFiles: 2, tmpBytes: 1048576, deadlineMs: 60000, controlTimeoutMs: 5000, outputBytes: 65536 }, git: { gitExecutable: 'git', timeoutMs: 5000 }, adoption: { targets: [] } } }));
    const identity = { scopeId: 's', runId: 'r', taskId: 'task', attemptId: 'a', layoutRevision: 'l', generation: 3 };
    let unreadable = false, sourceVersion = 2;
    const handlers = { inspectInventory: async () => ({ schemaVersion: 1, layout: {}, page: { entries: [{ identity }], nextAfter: null } }),
      previewWorkspacePatch: async () => { if (unreadable) throw ErrorRegistry.createError('PATCH_CORRUPT');
        return { patch: { source: { schemaVersion: 1, adapter: { id: 'git', version: sourceVersion } }, changes: [change('a.txt', 'x\n', 'y\n')] } }; },
      checkWorkspaceIntegration: async () => ({ observation: { source: 'SRC', head: BASE }, proposal: 'PROP', scope: { status: 'in-scope' } }),
      prepareWorkspaceIntegration: async () => ({}), renderUnifiedDiff: render, interactiveDelivery: () => ({}) };
    const subject = terminalDeliveryPort(root, handlers as never, { env: homeEnv(join(root, 'home')) })!;
    const target = { scopeId: 's', runId: 'r', taskId: 'task', key: 'k', title: 't' }, preview = await subject.preview(target);
    expect(preview).toMatchObject({ identity, base: BASE, proposal: 'PROP', files: [{ path: 'a.txt', added: 1, removed: 1 }], diffs: [{ path: 'a.txt', lines: ['@@ -1 +1 @@', '-x', '+y'] }] });
    expect(preview.changes).toEqual([{ path: 'a.txt', before: 'd', after: 'd' }]);
    expect((await subject.previewDelivered!(target)).workingTree).toBe(true);
    sourceVersion = 1;
    expect(await subject.previewDelivered!(target)).not.toHaveProperty('workingTree');
    unreadable = true;
    await expect(subject.previewDelivered!(target)).rejects.toMatchObject({ code: 'PATCH_CORRUPT' });
  });
});

describe('read-only diff view in the delivery window', () => {
  const diffs: DeliveryFileDiff[] = [
    { path: 'one.txt', lines: ['@@ -1 +1 @@', '-old-one', '+new-one'], hidden: 0, unavailable: null },
    { path: 'big.bin', lines: [], hidden: 0, unavailable: 'binary' },
    { path: 'long.txt', lines: Array.from({ length: 40 }, (_, index) => `+row-${index}`), hidden: 7, unavailable: null },
  ];
  async function ready(options: PortOptions & { fullscreen?: boolean; rows?: number } = {}) {
    const h = harness({ diffs, viewFiles: (options.diffs ?? diffs).map(diff => diff.path), ...options, ...(options.fullscreen ? { scopeRuns: [awaiting()] } : {}) });
    if (options.fullscreen) {
      // The full window opens the waiting task through /deliver (in the foreground); the inline path below admits it through /do.
      await settle(80); await press(h, '/deliver\r', 150); if (frame(h).includes(WORDS.pickerTitle)) await press(h, '\r', 150);
      await until(() => frame(h).includes(windowTitle) && frame(h).includes(WORDS.hints), 'window keys');
      return h;
    }
    await admit(h); h.set(awaiting());
    // Behind the composer the window shows the "Ctrl+O to decide" line, not its keys; they show once it holds the keyboard and is armed.
    await until(() => frame(h).includes(windowTitle) && frame(h).includes('DECIDE-HINT'), 'window ready'); await press(h, CTRL_O);
    await until(() => frame(h).includes(WORDS.hints), 'window keys');
    return h;
  }
  it('Enter opens the selected file; arrows choose and scroll, j and k are ordinary letters (owner 111); Esc goes back to the list and then closes only on the next Esc; nothing is delivered', async () => {
    const h = await ready();
    expect(frame(h)).toContain(WORDS.diffListHints); expect(frame(h)).toContain('› one.txt | +1 -1');
    // Owner 111: k is text on a card, so k then y delivers nothing and moves nothing; the Enter after it opens nothing.
    await press(h, 'k'); await press(h, 'y', 120); await press(h, '\r'); expect(frame(h)).toContain('› one.txt | +1 -1'); expect(frame(h)).not.toContain('one.txt (1/3)');
    expect(h.calls).toEqual(['preview:r']); expect(h.views).toEqual([]);
    await press(h, DOWN); expect(frame(h)).toContain('› big.bin'); await press(h, '\u001b[A'); expect(frame(h)).toContain('› one.txt');
    await press(h, '\r'); expect(frame(h)).toContain('one.txt (1/3)'); expect(frame(h)).toContain('-old-one'); expect(frame(h)).toContain('+new-one'); expect(frame(h)).toContain(WORDS.diffHints);
    expect(frame(h)).toContain('attempt a#1'); expect(frame(h)).toContain(`base ${BASE.slice(0, 12)}`); expect(frame(h)).toContain('proposal PPPPPPPPPPPP');
    await press(h, ESC); expect(frame(h)).toContain(WORDS.diffListHints); expect(frame(h)).toContain(windowTitle);
    await press(h, DOWN); await press(h, DOWN); await press(h, '\r'); expect(frame(h)).toContain('+row-0'); expect(frame(h)).not.toContain('+row-30');
    await press(h, DOWN); await press(h, DOWN); expect(frame(h)).not.toContain('+row-0\n'); expect(frame(h)).toContain('diff lines 3-20 of 40');
    expect(frame(h)).toContain('+7 more diff lines'); await press(h, ESC);
    expect(h.calls).toEqual(['preview:r']);
  });
  it('a 24-row full window: PgUp/PgDn page the window to the diff page\'s last rows; the arrows still scroll the diff, y still never delivers', async () => {
    const PGUP = '\u001b[5~', PGDN = '\u001b[6~';
    const h = await ready({ fullscreen: true, rows: 24 }); await press(h, DOWN); await press(h, DOWN); await press(h, '\r');
    await until(() => frame(h).includes('long.txt (3/3)'), 'diff of long.txt');
    // The page does not fit: its position row and the hidden-lines row are below the window's view.
    expect(frame(h)).not.toContain('diff lines 1-18 of 40'); expect(frame(h)).not.toContain('+7 more diff lines');
    await press(h, PGDN); await press(h, PGDN); await press(h, PGDN);
    await until(() => frame(h).includes('diff lines 1-18 of 40') && frame(h).includes('+7 more diff lines'), 'window paged to the end of the diff page');
    expect(frame(h)).toContain('+row-17');
    await press(h, DOWN); await until(() => frame(h).includes('diff lines 2-19 of 40'), 'Down scrolls the diff'); expect(frame(h)).toContain('+row-18');
    await press(h, PGUP); await press(h, PGUP); await press(h, PGUP); expect(frame(h)).toContain('long.txt (3/3)');
    await press(h, 'y', 120); expect(h.calls).toEqual(['preview:r']); expect(h.views).toEqual([]);
    await press(h, ESC); expect(frame(h)).toContain('› long.txt'); expect(h.calls).toEqual(['preview:r']);
  });
  it('a binary or too-large file says it cannot be shown instead of an empty or partial diff', async () => {
    const h = await ready(); await press(h, DOWN); await press(h, '\r');
    expect(frame(h)).toContain('big.bin (2/3)'); expect(frame(h)).toContain(WORDS.diffUnavailable); expect(h.calls).toEqual(['preview:r']);
  });
  it('seeing a diff never delivers: y, n and Enter inside the diff do nothing, and only the list step y delivers once', async () => {
    const h = await ready(); await press(h, '\r'); await press(h, 'y', 120); await press(h, 'n'); await press(h, '\r');
    expect(frame(h)).toContain('one.txt (1/3)'); expect(h.calls).toEqual(['preview:r']); expect(h.views).toEqual([]);
    await press(h, ESC); await press(h, 'y', 120);
    await until(() => frame(h).includes(`Delivered: commit ${COMMIT}`), 'delivered after the explicit list-step y');
    expect(h.calls).toEqual(['preview:r', 'available', 'prepare', 'publish']); expect(h.views).toHaveLength(1);
    // DW round 2: a held command's notice stands in the window's common part on every view, the diff of the sent preview included (no key there).
    const held = await ready({ failAfterPublish: { code: 'LEDGER_UNAVAILABLE', message: 'FINISH-FAILED' } });
    await type(held, 'y', () => frame(held).includes('FINISH-FAILED'), 'late failure'); await type(held, ESC, () => !frame(held).includes(windowTitle), 'closed');
    await type(held, '/deliver\r', () => frame(held).includes(windowTitle) && unknownShown(held), 'reopened on the held command');
    await type(held, '\r', () => frame(held).includes('one.txt (1/3)'), 'the sent preview\'s diff');
    // Below the diff header, so in the window itself (the transcript above also holds the closing line).
    const shown = squeeze(frame(held)); expect(shown.lastIndexOf(squeeze('is not known yet (it may already have taken effect)'))).toBeGreaterThan(shown.indexOf(squeeze('one.txt (1/3)')));
    expect(held.calls.filter(call => call === 'publish')).toHaveLength(1);
  });
  it('hostile terminal text and a known secret in a diff cannot corrupt the screen or leak', async () => {
    const hostile: DeliveryFileDiff[] = [{ path: 'evil\u001b[2Jname.txt', lines: ['@@ -1 +1 @@', '+\u001b[2J\u001b]0;pwned\u0007\u001b[31mred\u0000\r\u202e', '+token sk-ant-api03-' + 'A'.repeat(40)], hidden: 0, unavailable: null }];
    const h = await ready({ diffs: hostile }); await press(h, '\r');
    const out = h.view.stdout.text;
    expect(out).not.toContain('\u001b[2J'); expect(out).not.toContain('pwned\u0007'); expect(out).not.toContain('\u202e'); expect(out).not.toContain('A'.repeat(40));
    expect(frame(h)).toContain('evil');
  });
  it('a stale base after viewing the diff is the same typed refusal row; a denied preview shows its typed row and no diff', async () => {
    const stale = await ready({ failFirst: { code: 'PATCH_BASE_ADVANCED', message: 'The delivery base changed.' } });
    await press(stale, '\r'); await press(stale, ESC); await press(stale, 'y', 120);
    await until(() => frame(stale).includes('ERR:The delivery base changed.'), 'typed stale refusal'); expect(frame(stale)).toContain(WORDS.next['PATCH_BASE_ADVANCED']!.slice(0, 40));
    expect(stale.calls).not.toContain('publish');
    const denied = harness({ diffs }); denied.port.preview = async () => { throw Object.assign(new Error('access denied'), { code: 'POLICY_DENIED' }); };
    await admit(denied); denied.set(awaiting()); await until(() => frame(denied).includes('access denied'), 'typed denial');
    expect(frame(denied)).toContain(WORDS.next['POLICY_DENIED']!.slice(0, 40)); expect(frame(denied)).not.toContain('old-one');
    await press(denied, CTRL_O); await press(denied, '\r'); expect(frame(denied)).not.toContain('old-one');
  });
});

// alpha.53 A3 (TESLIM-KARTI-OZET): the window and its port carry the shared summary ABOVE every exact card; no shadow line ever reaches a consent card.
describe('delivery card summaries in the window and its port (alpha.53 A3)', () => {
  const target = { key: 'k', scopeId: 's', runId: 'r', taskId: 'task', title: 't' }, identity = { scopeId: 's', runId: 'r', taskId: 'task', attemptId: 'a', layoutRevision: 'l', generation: 1 };
  const preview: DeliveryPreview = { target, identity, files: [{ path: 'note.txt', added: 1, removed: 1 }], added: 1, removed: 1, source: 'SRC', base: BASE, proposal: 'PROP',
    outOfScope: [], adoptionTargets: [], verification: null };
  const ticket = targetQueueViewSchema.parse({ schemaVersion: 1, commandId: 'q1', identity, operation: 'delivery', target: { kind: 'git-ref', id: 'refs/heads/integration' },
    display: { schemaVersion: 1, labelKey: 'queue.git.target', basisKey: 'queue.git.basis', versionKey: 'queue.git.version', prepareActionKey: 'queue.git.prepare' },
    state: 'awaiting-confirmation', outcome: null, revision: 1, observedAt: 1, freshness: 'last-known', position: 1, nextAction: 'confirm-batch', responsibility: 'human',
    basis: { observed: 'o', effective: 'e', candidate: 'c' }, verification: null, evidenceRefs: [], reason: null });
  const consent: Omit<QueueConsent, 'capability'> = { schemaVersion: 1, digest: 'd'.repeat(64), operation: 'publish', expiresAt: 2_000_000_000_000, target: ticket.target, display: ticket.display,
    items: [{ commandId: 'q1', from: BASE, to: COMMIT, candidateDigest: 'c'.repeat(64), verificationReceipt: 'e'.repeat(64), changes: ['note.txt'] }] };
  const texts = (entry: Parameters<typeof deliveryLines>[0], locale: 'en' | 'tr' = 'en') => deliveryLines(entry, deliveryWindowLabels(locale)).map(row => row.spans.map(part => part.text).join(''));
  const base = { target, delivered: null, adopted: null, selected: 0 };
  it('ready: the brief summary (claim, acceptance, checks, model, risk, yes/no) stands above "where"; title and files are the window\'s own rows', () => {
    const rows = texts({ ...base, stage: { kind: 'ready' }, preview: { ...preview, summary: deliverySummaryFixture() } });
    const claim = rows.findIndex(row => row.startsWith("Worker's own report")), where = rows.indexOf(WORDS.where);
    expect(claim).toBeGreaterThan(rows.findIndex(row => row.includes('note.txt'))); expect(where).toBeGreaterThan(claim);
    expect(rows.slice(claim, where).at(-1)).toBe('Yes: the target moves to this result · No: the target stays as it is');
    // F2-4: a working-tree delivery says yes/no once, in its own sentence (no second "Yes:" from the summary).
    const tree = texts({ ...base, stage: { kind: 'ready' }, preview: { ...preview, workingTree: true, summary: deliverySummaryFixture() } as DeliveryPreview });
    expect(tree.filter(row => row.startsWith('Yes: '))).toEqual([WORDS.whereFiles]);
    const files = { ...preview, workingTree: true, summary: deliverySummaryFixture() } as DeliveryPreview, card = { resource: REF, from: BASE, to: 'PREVIEW', files: true }; // DW round 6: a held files card
    const heldRows = texts({ ...base, stage: { kind: 'ready' }, preview: files, uncertain: 'd1', sent: { delivery: { candidate: 'c1', delivery: 'd1', preview: files, card } } });
    expect(heldRows).toContain(`The last card answered yes in this terminal: Writes into your files (no commit) · base ${BASE} · preview PREVIEW`); expect(heldRows.filter(row => /Yes: |No: |Written into/u.test(row))).toEqual([]); expect(heldRows).toContain('From the earlier preview of Attempt a#1 (not read again):'); const evidence = heldRows.slice(heldRows.indexOf('From the earlier preview of Attempt a#1 (not read again):') + 1); // DW round 7/8: its evidence, labelled with its Attempt
    for (const start of ["Worker's own report", 'Accepted · 2 criteria', 'System verification (queue-verify-1)', 'Model channel/model-x', 'Risk: ']) expect(evidence.filter(row => row.startsWith(start)), start).toHaveLength(1);
    expect(rows.join('\n')).not.toMatch(/Work: |Changed: |Main paths/u);
    expect(texts({ ...base, stage: { kind: 'ready' }, preview: { ...preview, summary: null } })).toContain('Summary: not available (no permission or no record)');
    expect(texts({ ...base, stage: { kind: 'ready' }, preview })).toEqual(texts({ ...base, stage: { kind: 'ready' }, preview: { ...preview } }));
  });
  it('queue consent: the summary block is above the exact card, the card rows are unchanged and exact, and no shadow words appear', () => {
    const stage = { kind: 'queue-confirm' as const, view: consent, resolve: () => undefined };
    const plain = deliveryLines({ ...base, stage, preview: null }, WORDS), withSummary = deliveryLines({ ...base, stage: { ...stage, summaries: [deliverySummaryFixture()] }, preview: null }, WORDS);
    const card = WORDS.queue!.card(consent).split('\n');
    expect(withSummary.slice(-card.length).map(row => row.spans.map(part => part.text).join(''))).toEqual(plain.slice(-card.length).map(row => row.spans.map(part => part.text).join('')));
    expect(withSummary.slice(-card.length).every(row => row.exact)).toBe(true);
    const shown = withSummary.map(row => row.spans.map(part => part.text).join(''));
    expect(shown[1]).toBe('Summary (your yes approves the exact card below, nothing else):'); expect(shown[2]).toBe('Work: Login banner fix');
    expect(shown.join('\n')).not.toMatch(/Rule off|would have/u);
  });
  it('queue status: the ticket summary stands above the status card once read; a failed read says its error, the ticket and returned outcomes only; loading names the read', () => {
    const rows = texts({ ...base, stage: { kind: 'queue' }, preview: null, queue: ticket, queueSummary: deliverySummaryFixture() }, 'tr');
    expect(rows[1]).toBe('İş: Login banner fix'); expect(rows.indexOf(deliveryWindowLabels('tr').queue!.status(ticket).split('\n')[0]!)).toBeGreaterThan(1);
    expect(texts({ ...base, stage: { kind: 'queue' }, preview: null, queue: ticket }, 'tr')[1]).not.toBe('İş: Login banner fix');
    const lostRead = [{ preview, queueResult: 'RETURNED-OUTCOME' }, { preview: null, patch: { ...preview, diffs: [{ path: 'src.js', lines: ['+W'], hidden: 0, unavailable: null }] } }].map(extra => texts({ ...base, stage: { kind: 'failed', error: 'READ-LOST', code: 'QUEUE_UNAVAILABLE', read: true }, queue: ticket, ...extra }).join('\n'));
    expect(lostRead[0]).toContain('RETURNED-OUTCOME'); for (const shown of lostRead) expect(shown).not.toMatch(/stay unchanged|nothing (more )?was written|note\.txt|src\.js/iu);
    for (const shown of lostRead) expect(shown).toMatch(/READ-LOST\nIntegration target: refs\/heads\/integration\n[^]*\nQueue q1 · [^\n]* · Awaiting human confirmation · /u); // DW round 8: the error and the ticket as last read
    // DW round 8: a refused confirmation keeps the earlier preview under its Attempt with no consent or no-write line; a later one keeps the saved outcomes and its typed next step, unless that step says nothing was written; a settled ticket's returned reason stays on its line.
    const refused = (code: string, extra = {}) => texts({ ...base, stage: { kind: 'failed', error: 'CONFIRM-REFUSED', code }, queue: ticket, preview: { ...preview, summary: deliverySummaryFixture() }, ...extra });
    const first = refused('QUEUE_UNAVAILABLE'), later = refused('DELIVERY_INTERACTIVE_REQUIRED', { queueResult: 'RETURNED-OUTCOME' }).join('\n'), stale = refused('PATCH_BASE_ADVANCED').join('\n');
    expect(later).toContain('RETURNED-OUTCOME'); expect(later).toContain('Next: to confirm a new delivery, adoption or rollback, open an unmarked interactive terminal');
    for (const shown of ['From the earlier preview of Attempt a#1 (not read again):', 'note.txt | +1 -1', 'Risk: small task']) expect(first.find(row => row.startsWith(shown)), shown).toBeDefined();
    for (const shown of [first.join('\n'), later, stale]) expect(shown).not.toMatch(/stay unchanged|nothing (more )?was written|Yes: |SRC/iu);
    expect([texts({ ...base, stage: { kind: 'loading' }, preview: null, queue: ticket }).at(-1), texts({ ...base, stage: { kind: 'loading' }, preview: null, uncertain: 'd1' })[1]]).toEqual(['Reading the queue ticket…', 'Checking that a person can answer in this terminal…']);
    expect(WORDS.queue!.result({ settledPrefix: 1, items: [{ commandId: 'q1', published: true, state: 'settled', reason: 'QUEUE_CONFLICT' }] })).toContain(`q1: settled (published). ${ErrorRegistry.createError('QUEUE_CONFLICT', { locale: 'en' }).message}`);
  });
  it('the port reads summaries only with a reader bound: the preview asks for the direct delivery facts, consent asks per ticket, status per ticket', async () => {
    const asked: unknown[] = [];
    const reader = async (_root: string, requests: readonly { verificationRunId: string | null }[]) => { asked.push(...requests); return requests.map(() => deliverySummaryFixture()); };
    const root = mkdtempSync(join(tmpdir(), 'deckent-summary-port-')); mkdirSync(join(root, '.deckent')); writeFileSync(join(root, '.deckent', 'config.json'), '{}');
    const handlers = (describe?: typeof reader) => ({ inspectInventory: async () => ({ schemaVersion: 1, layout: {}, page: { entries: [{ identity }], nextAfter: null } }),
      previewWorkspacePatch: async () => ({ patch: { changes: [] } }), checkWorkspaceIntegration: async () => ({ observation: { source: 'SRC', head: BASE }, proposal: 'PROP', scope: { status: 'in-scope' } }),
      prepareWorkspaceIntegration: async () => ({}), renderUnifiedDiff: () => '', interactiveDelivery: () => ({}),
      deliveryQueue: { inspectTargetQueue: async () => ({ schemaVersion: 1, record: ticket }) },
      confirmDeliveryQueue: async (_query: unknown, ask: (view: unknown) => Promise<boolean>) => { await ask(consent); return { settledPrefix: 0, items: [] }; },
      ...(describe ? { describeDeliverySummaries: describe } : {}) });
    const options = { env: homeEnv(join(root, 'home')) }, bound = terminalDeliveryPort(root, handlers(reader) as never, options)!, unbound = terminalDeliveryPort(root, handlers() as never, options)!;
    expect((await bound.preview(target)).summary).toMatchObject({ title: { text: 'Login banner fix' } });
    expect(asked.shift()).toEqual({ schemaVersion: 1, identity, operation: 'deliver', target: null, verificationRunId: null, topPaths: 0 });
    let seen: readonly unknown[] = ['unset'];
    await bound.queue!.confirm('s', 'q1', async (_view, summaries) => { seen = summaries; return false; });
    expect(seen).toHaveLength(1); expect(asked.shift()).toMatchObject({ operation: 'deliver', topPaths: 0, target: { id: 'refs/heads/integration', protected: false } });
    expect(await bound.queue!.summary!(ticket)).toMatchObject({ schemaVersion: 1 }); expect(asked.shift()).toMatchObject({ operation: 'adopt', topPaths: DELIVERY_RENDER_LIMITS.cardTopPaths });
    expect(await unbound.preview(target)).not.toHaveProperty('summary'); expect(unbound.queue!.summary).toBeUndefined();
    await unbound.queue!.confirm('s', 'q1', async (_view, summaries) => { seen = summaries; return false; }); expect(seen).toEqual([]);
  });
});

/** Real Window arming and pinned-directory narrowing; the recording port isolates the transition from worker execution. */
function permissionTransition(workingTree = true) {
  const root = mkdtempSync(join(tmpdir(), 'deckent-permission-transition-')), directory = join(root, '.git');
  mkdirSync(directory); chmodSync(directory, 0o775);
  const h = harness({ workingTree, targets: workingTree ? [] : ['refs/heads/main'], decisionArmMs: DECISION_ARM_DEFAULT }), original = h.port.deliver, preview = h.port.preview;
  h.port.preview = async target => ({ ...await preview(target), workingTree });
  h.port.deliver = async (preview, ids, answer, permission) => {
    try { await prepareAttachmentDirectory(directory, async () => undefined, async path => await permission!(path, '0775', '0755', `chmod go-w -- ${shellWord(path)}`)); }
    catch { throw ErrorRegistry.createError('PATCH_UNSAFE', { params: { reason: 'git-directory-declined', path: directory, command: 'chmod go-w -- folder' } }); }
    return original(preview, ids, answer);
  };
  return { h, mode: () => statSync(directory).mode & 0o777,
    async close() { h.view.instance.unmount(); await settle(); rmSync(root, { recursive: true, force: true }); } };
}

it.skipIf(process.platform === 'win32' || !process.getuid)('D1 transition NEGATIVE: separately read held y keys cannot answer the new permission question', async () => {
  const fixture = permissionTransition(), { h } = fixture;
  try {
    await admit(h); h.set(awaiting()); await until(() => frame(h).includes('1 files changed'), 'delivery preview');
    await press(h, CTRL_O, DECISION_ARM_DEFAULT + 60); await press(h, 'y');
    await until(() => frame(h).includes('Others can write to this folder'), 'permission card');
    // Each write is a separate read, inside the production quiet period; no paste/burst is involved.
    for (let repeat = 0; repeat < 3; repeat++) await press(h, 'y', DECISION_ARM_DEFAULT / 4);
    await settle(DECISION_ARM_DEFAULT + 60);
    expect(fixture.mode()).toBe(0o775); expect(h.calls).not.toContain('publish');
    expect(frame(h)).toContain('Others can write to this folder');
    await press(h, ESC); await until(() => frame(h).includes('You chose to leave'), 'permission declined');
    expect(fixture.mode()).toBe(0o775);
  } finally { await fixture.close(); }
});

it.skipIf(process.platform === 'win32' || !process.getuid)('D1 transition POSITIVE: a fresh y after quiet narrows the pinned root and delivery proceeds once', async () => {
  const fixture = permissionTransition(), { h } = fixture;
  try {
    await admit(h); h.set(awaiting()); await until(() => frame(h).includes('1 files changed'), 'delivery preview');
    await press(h, CTRL_O, DECISION_ARM_DEFAULT + 60); await press(h, 'y');
    await until(() => frame(h).includes('Others can write to this folder'), 'permission card');
    await press(h, 'y'); // carried-over single key, before the new question has armed
    expect(fixture.mode()).toBe(0o775); expect(h.calls).not.toContain('publish');
    await settle(DECISION_ARM_DEFAULT + 60); await press(h, 'y');
    await until(() => frame(h).includes('Written into your files'), 'delivery after fresh permission answer');
    expect(fixture.mode()).toBe(0o755); expect(h.calls.filter(call => call === 'publish')).toHaveLength(1);
    await press(h, 'y'); await press(h, '\r');
    expect(h.calls.filter(call => call === 'publish')).toHaveLength(1);
  } finally { await fixture.close(); }
});

it.skipIf(process.platform === 'win32' || !process.getuid)('D1 delayed adoption question rejects an old separate-read y and accepts a fresh y after its own quiet period', async () => {
  const fixture = permissionTransition(false), { h } = fixture, deliver = h.port.deliver;
  let finishWork!: () => void;
  const work = new Promise<void>(resolve => { finishWork = resolve; });
  h.port.deliver = async (...args) => { const outcome = await deliver(...args); await work; return outcome; };
  try {
    await admit(h); h.set(awaiting()); await until(() => frame(h).includes('1 files changed'), 'delivery preview');
    await press(h, CTRL_O, DECISION_ARM_DEFAULT + 60); await press(h, 'y');
    await until(() => frame(h).includes('Others can write to this folder'), 'permission card');
    await settle(DECISION_ARM_DEFAULT + 60); await press(h, 'y');
    await until(() => h.calls.includes('publish'), 'permission answered and delivery still working');
    expect(fixture.mode()).toBe(0o755);
    // No input while the asynchronous work outlasts the previous question's quiet period.
    await settle(DECISION_ARM_DEFAULT + 60); finishWork();
    await until(() => frame(h).includes('› refs/heads/main'), 'new adoption question');
    await press(h, 'y'); // first separate-read repeat carried from the permission answer
    expect(h.adoptions).toEqual([]); expect(h.calls).not.toContain('adopt:refs/heads/main');
    expect(frame(h)).toContain('› refs/heads/main');
    await settle(DECISION_ARM_DEFAULT + 60); await press(h, 'y');
    await until(() => h.calls.includes('adopt:refs/heads/main'), 'fresh adoption answer');
    expect(h.adoptions).toHaveLength(1);
  } finally { finishWork(); await fixture.close(); }
});

it('D1 the delivery permission card requires its own explicit answer; no leaves it refused, yes continues without adoption', async () => {
  for (const command of ['chmod go-w -- folder', '']) for (const choice of ['n', '\r', 'y']) {
    const yes = choice === 'y';
    const h = harness({ workingTree: true, targets: ['refs/heads/main'] }), original = h.port.deliver, preview = h.port.preview;
    h.port.preview = async target => ({ ...await preview(target), workingTree: true });
    h.port.deliver = async (preview, ids, answer, permission) => {
      expect(permission).toBeTypeOf('function');
      if (!await permission!("/project's/.git", '0775', '0755', command)) throw ErrorRegistry.createError('PATCH_UNSAFE', { params: { reason: 'git-directory-declined', path: "/project's/.git", command } });
      return original(preview, ids, answer);
    };
    await admit(h); h.set(awaiting()); await until(() => frame(h).includes('1 files changed'), 'delivery preview');
    await press(h, CTRL_O); await press(h, 'y');
    await until(() => frame(h).includes('Others can write to this folder'), 'permission card');
    expect(frame(h)).toContain("/project's/.git"); expect(frame(h)).toContain('0775 → 0755');
    if (!command) { expect(squeeze(frame(h))).toContain(squeeze('no command is offered')); expect(frame(h)).not.toContain('chmod'); }
    await press(h, choice);
    await until(() => yes ? frame(h).includes('Written into your files') : frame(h).includes('You chose to leave'), 'permission answer');
    expect(h.calls.some(call => call.startsWith('adopt:'))).toBe(false);
    h.view.instance.unmount();
  }
});
