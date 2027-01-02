import { unpermittedAsk } from '../support/delivery-ask.js';
import { expectVerificationHints } from '../support/delivery-verification-hints.js';
import { keyClock } from '../support/key-clock.js';
import { BASE, COMMIT, REF, recordingPort, type PortOptions } from '../support/recording-delivery-port.js';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { targetQueueViewSchema, type QueueConsent, type RunView, type TargetBatchExecution } from '#engine/index.js';
import type { WorklineLedgerPorts } from '#surfaces/core/terminal-ledger/index.js';
import { deliveryLines, shellWord } from '#surfaces/core/terminal-delivery/index.js';
import { fillTemplate } from '#surfaces/core/terminal-render/index.js';
import { awaitingDeliveryTargets, deliveredTargets, patchDiffs, terminalDeliveryPort, ticketOf, type DeliveryFileDiff, type DeliveryPreview, type QueueRequest } from '#surfaces/core/delivery-port/index.js';
import { deliveryWindowLabels, workSurfaceLabels } from '#surfaces/core/work-labels/index.js';
import { awaiting, collidingDeliveries, COMPLETED, receiptRuns, run, RUNNING } from '../support/delivery-window-runs.js';
import { pendingBrainFixture } from '../support/brain-proposal.js';
import { mountWorkline, settle, until, WORKLINE_TEST_LABELS } from '../support/workline-harness.js';
import { SLASH_WINDOW_TEST_LABELS } from '../support/slash-window-labels.js';
import { homeEnv } from '../support/host-platform.js';
import { ErrorRegistry, type DeckentError } from '#platform/index.js';
import { deliverySummaryFixture } from '../support/delivery-summary-fixture.js';
import { prepareAttachmentDirectory } from '#adapters/index.js';
import { DECISION_ARM_DEFAULT, DECISION_REPEAT_MS } from '#surfaces/core/terminal-window/index.js';
import { decisionArmLabels } from '#surfaces/core/cli-human/index.js';
// TESLIM-PENCERESI (owner 2026-10-14): "bu teslimleri neden CLI'dan yapıyorum; … bana sorulması gerekiyorsa terminalden bana sorsun". The real Workline on an in-memory TTY with a recording port that calls the window's answer exactly where the production confirmation port does (after preparation, before the reference is written). The real port, Git and a real controlling PTY are in terminal-delivery-pty-process.
const EN = workSurfaceLabels('en'), WORDS = deliveryWindowLabels('en');
const focus = { composer: 'INPUT-FOCUS', window: 'WINDOW-FOCUS', decide: 'DECIDE-HINT' }, CTRL_O = '\u000f', CTRL_T = '\u0014', ESC = '\u001b', CTRL_U = '\u0015', DOWN = '\u001b[B';
const mounted: Array<{ unmount(): void }> = [];
afterEach(() => { for (const view of mounted.splice(0)) view.unmount(); });
function harness(options: PortOptions & { locale?: 'en' | 'tr'; port?: boolean; scopeRuns?: readonly RunView[]; fullscreen?: boolean; rows?: number; letterMs?: number; decisionArmMs?: number } = {}) {
  let current: RunView = run(RUNNING, 'active');
  const recorded = recordingPort(options), pending = pendingBrainFixture();
  const withAside = (view: RunView): RunView => ({ ...view, tasks: view.tasks.map(task => recorded.aside.has(`${view.runId}/${task.id}`) && task.resultBrief?.deliveryOutlook === 'awaiting-delivery'
    ? { ...task, resultBrief: { ...task.resultBrief, setAside: true } } : task) });
  const ledger = { scopeId: 's', workerHeartbeatMs: 60_000, listRunIds: async () => (options.scopeRuns ?? [current]).map(item => item.runId),
    inspectRun: async (id: string) => withAside(options.scopeRuns?.find(item => item.runId === id) ?? current),
    listWorkers: async () => ({ schemaVersion: 1, scopeId: 's', sources: [] }), listApprovalPage: async () => ({ items: [], nextAfter: null }) } as unknown as WorklineLedgerPorts;
  const view = mountWorkline({ labels: { ...WORKLINE_TEST_LABELS, windows: SLASH_WINDOW_TEST_LABELS, focus, work: options.locale ? workSurfaceLabels(options.locale) : EN, delivery: options.locale ? deliveryWindowLabels(options.locale) : WORDS }, ledger, pollMs: 25, maxTrackedRuns: 4,
    ...(options.port === false ? {} : { delivery: { port: recorded.port, confirmTimeoutMs: 60_000 } }),
    doPlan: { planning: 'PLANNING', cancelHint: 'CANCEL', requestHint: 'REQUEST', lines: () => ['WORK-STARTED', 'PLAN-RESULT'],
      plan: async () => ({ ...pending, run: current, proposal: { ...pending.proposal, status: 'accepted', approval: null } }) },
    ...(options.fullscreen ? { fullscreen: true } : {}), decisionArmMs: options.decisionArmMs ?? 0 }, 160, { rows: options.rows ?? 48, letterMs: options.letterMs ?? 10 });
  mounted.push(view.instance);
  return { view, ...recorded, armMs: options.decisionArmMs ?? 0, set: (next: RunView) => { current = next; } };
}
type Harness = ReturnType<typeof harness>;
const frame = (h: Harness) => h.view.stdout.frame;
const transcript = (h: Harness) => h.view.stdout.text;
const squeeze = (text: string) => text.replace(/[│┃\s]+/gu, '');
const press = async (h: Harness, keys: string, ms = 60) => { h.view.stdin.write(keys); await settle(ms); };
const type = async (h: Harness, keys: string, done: () => boolean, label: string) => { h.view.stdin.write(keys); await until(done, label); };
const windowReady = (h: Harness) => frame(h).includes(focus.window) && !squeeze(frame(h)).includes(squeeze(decisionArmLabels('en').arming));
const typedHint = (h: Harness) => squeeze(frame(h)).includes(squeeze(decisionArmLabels('en').typedText));
const unknownShown = (h: Harness) => squeeze(frame(h)).includes(squeeze('is not known yet (it may already have taken effect)'));
async function admit(h: Harness) {
  await settle(80); await press(h, '/do process order\r');
  await until(() => frame(h).includes('PLAN-RESULT'), 'result window'); await press(h, CTRL_O, h.armMs + 60); await press(h, ESC);
  await until(() => frame(h).includes(EN.live!.tasksTitle), 'automatic /tasks'); await press(h, CTRL_O, h.armMs + 60); await press(h, ESC);
  await until(() => frame(h).includes(`ORDER-TASK · r · ${EN.jobs!.runStates['running']}`), 'running row');
}
const windowTitle = 'Delivery · ORDER-TASK';
describe('delivery window — pure rules', () => {
  it('lists only accepted, work-input tasks of finished Runs whose patch awaits delivery', () => {
    const source = awaiting(), first = source.tasks[0]!;
    const open = { state: 'delivering' as const, commit: null, commandId: 'open-d' };
    for (const state of ['delivering', 'integrated', 'delivered'] as const) {
      const runDelivery = { state, commit: COMMIT, commandId: 'later', receipts: [open] };
      const runs = [{ ...source, tasks: [{ ...first, resultBrief: { ...first.resultBrief!, runDelivery } }] }];
      expect.soft([...awaitingDeliveryTargets(runs, ''), ...deliveredTargets(runs, '')], state).toEqual([]);
    }
    const colliding = awaitingDeliveryTargets(collidingDeliveries(), 'FALLBACK');
    expect.soft(colliding.map(({ runId, taskId }) => [runId, taskId])).toEqual([['r:part', 'task'], ['r', 'part:task']]);
    expect(new Set(colliding.map(target => target.key)).size).toBe(2);
    expect(awaitingDeliveryTargets([awaiting('a'), run(RUNNING, 'accepted', 'awaiting-delivery', 'b'), run(COMPLETED, 'accepted', 'none', 'c'), run(COMPLETED, 'failed', 'awaiting-delivery', 'd'),
      { ...awaiting('e'), tasks: [{ ...awaiting('e').tasks[0]!, taskBrief: { ...awaiting('e').tasks[0]!.taskBrief!, task: null } }] } as RunView], 'FALLBACK').map(target => target.runId)).toEqual(['a']);
    expect(awaitingDeliveryTargets([awaiting('a', 'First line\nsecond')], 'FALLBACK')[0]).toMatchObject({ key: 'delivery:["s","a","task"]', title: 'First line' });
    const pending = awaiting('pending'), task = pending.tasks[0]!;
    expect(awaitingDeliveryTargets([{ ...pending, tasks: [{ ...task, resultBrief: { ...task.resultBrief!, dismissalUnread: 'AUDIT_UNAVAILABLE' } }] }], 'FALLBACK'))
      .toEqual([expect.objectContaining({ runId: 'pending' })]);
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
});
describe('verification candidates (cli-terminal port, read-only)', () => {
  const identity = { scopeId: 's', runId: 'r', taskId: 'task', attemptId: 'a', layoutRevision: 'l', generation: 1 };
  const preview = { identity } as unknown as DeliveryPreview;
  const task = (kind: string, phase: string, id = 'check', verificationFor?: string) => ({ id, kind, phase, resultBrief: { verificationFor } });
  function project(verification: unknown) {
    const root = mkdtempSync(join(tmpdir(), 'deckent-verify-candidates-')); mkdirSync(join(root, '.deckent'));
    writeFileSync(join(root, '.deckent', 'config.json'), JSON.stringify({ execution: { docker: { executable: 'docker', imageId: `sha256:${'a'.repeat(64)}`, memoryBytes: 2147483648, pids: 128, cpus: 2, logMaxSizeKiB: 1024, logMaxFiles: 2,
      tmpBytes: 1048576, deadlineMs: 60000, controlTimeoutMs: 5000, outputBytes: 65536 }, git: { gitExecutable: 'git', timeoutMs: 5000 }, adoption: { targets: ['refs/heads/main'], ...(verification ? { verification } : {}) } } }));
    return root;
  }
  const bar = { kind: 'verify', required: true, criteria: [{ evaluator: { id: 'process-exit', version: 1 }, parameters: { acceptedExitCodes: [0] } }] };
  function port(root: string, pages: readonly (readonly string[])[], views: Readonly<Record<string, readonly ReturnType<typeof task>[]>>, reader = true, started = pages.flat()) {
    const inventoryCalls: (string | null)[] = [], inspected: string[] = [];
    const handlers = { inspectInventory: async (_root: string, query: { after: string | null }) => {
      inventoryCalls.push(query.after); const index = query.after === null ? 0 : Number(query.after);
      return { schemaVersion: 1, layout: {}, page: { entries: (pages[index] ?? []).map(runId => ({ identity: { ...identity, runId } })), nextAfter: index + 1 < pages.length ? String(index + 1) : null } };
    }, previewWorkspacePatch: async () => ({}), checkWorkspaceIntegration: async () => ({}), prepareWorkspaceIntegration: async () => ({}), renderUnifiedDiff: () => '',
      interactiveDelivery: () => ({ verificationRunIds: async (_root: string, _identity: unknown, _delivery: string, limit: number) => [...new Set(started)].slice(0, limit) }), ...(reader ? { inspectRun: async (_root: string, query: { runId: string }) => {
        inspected.push(query.runId); if (query.runId.startsWith('no-')) throw ErrorRegistry.createError(query.runId.slice(3) as never); return { schemaVersion: 1, layout: {}, run: views[query.runId] ? { runId: query.runId, tasks: views[query.runId] } : null };
      } } : {}) };
    return { port: terminalDeliveryPort(root, { askDelivery: unpermittedAsk, ...handlers } as never, { env: homeEnv(join(root, 'home')) })!, inventoryCalls, inspected };
  }
  it('lists only accepted one-task Runs of the configured kind; never the delivering Run, another kind, two tasks or an unfinished/failed task', async () => {
    const { port: subject, inspected } = port(project(bar), [['r', 'v-ok', 'v-two', 'other'], ['v-failed', 'v-evaluating', 'v-ok', 'v-missing', 'v-kind', 'custom']], {
      other: [task('verify', 'accepted', 'verify', 'D1')], custom: [task('verify', 'accepted', 'verify', 'D2')],
      r: [task('verify', 'accepted')], 'v-ok': [task('verify', 'accepted')], 'v-two': [task('verify', 'accepted'), task('verify', 'accepted', 'second')],
      'v-kind': [task('coding', 'accepted')], 'v-failed': [task('verify', 'failed')], 'v-evaluating': [task('verify', 'evaluating')] });
    expect(await subject.verificationRuns(preview, 'D2')).toEqual({ kind: 'verify', preferred: 'custom', runs: [{ runId: 'custom', taskId: 'verify' }, { runId: 'v-ok', taskId: 'check' }] }); // B22-8 (j): the kind it read
    expect(inspected).not.toContain('r'); expect(inspected.filter(id => id === 'v-ok')).toHaveLength(1); // the delivering Run is never read; each Run once
  });
  it('L225/L229: any number of Runs on other commits neither hides the Run on the delivered commit nor is offered beside it', async () => {
    const ids = [...Array.from({ length: 250 }, (_, index) => `other-${index}`), 'mine'], { port: subject, inspected } = port(project(bar), [ids], Object.fromEntries(ids.map(id => [id, [task('verify', 'accepted')]])), true, ['mine']);
    expect(await subject.verificationRuns(preview, 'D2')).toEqual({ kind: 'verify', runs: [{ runId: 'mine', taskId: 'check' }] }); expect(inspected).toEqual(['mine']); const list = (first: string) => port(project(bar), [[first, 'mine']], { mine: [task('verify', 'accepted')] }).port.verificationRuns(preview, 'D2'); // a Run this person may not read is left out; another failure is never hidden
    expect((await list('no-POLICY_DENIED')).runs.map(run => run.runId)).toEqual(['mine']); await expect(list('no-LEDGER_UNAVAILABLE')).rejects.toMatchObject({ code: 'LEDGER_UNAVAILABLE' });
  });
  it('stops at the scan bound also among the Runs of the delivered commit', async () => {
    const ids = Array.from({ length: 450 }, (_, index) => `v-${index}`), pages = [ids.slice(0, 150), ids.slice(150, 300), ids.slice(300)];
    const { port: subject, inventoryCalls, inspected } = port(project(bar), pages, Object.fromEntries(ids.map(id => [id, [task('verify', 'accepted')]])));
    const capped = await subject.verificationRuns(preview, 'D2'); expect(capped.runs).toHaveLength(200); expect(capped.capped).toBe(200); expect(inventoryCalls).toEqual([]); expect(inspected).toHaveLength(200); // B22-8 (k): the bound it hit
  });
  it('says why instead of "none exists": no configured kind, or no Run reader in this terminal', async () => {
    await expect(port(project(null), [['v-ok']], { 'v-ok': [task('verify', 'accepted')] }).port.verificationRuns(preview, 'D2')).rejects.toMatchObject({ code: 'ADOPTION_VERIFICATION_NOT_CONFIGURED' });
    await expect(port(project(bar), [['v-ok']], {}, false).port.verificationRuns(preview, 'D2')).rejects.toMatchObject({ code: 'INVENTORY_UNAVAILABLE' });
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
    const adopter = (root: string) => terminalDeliveryPort(root, { askDelivery: unpermittedAsk, inspectInventory: async () => ({}), previewWorkspacePatch: async () => ({}), checkWorkspaceIntegration: async () => ({}),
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
    const subject = terminalDeliveryPort(root, { askDelivery: unpermittedAsk, ...handlers } as never, { env: homeEnv(join(root, 'home')) })!;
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
function realQueuePort(targetQueue?: Readonly<{ reattempts: number }>, refusePreview = false, enqueueError?: Error, assertAvailable = async () => {}) {
  const root = mkdtempSync(join(tmpdir(), 'deckent-queue-intent-')); mkdirSync(join(root, '.deckent'));
  writeFileSync(join(root, '.deckent', 'config.json'), JSON.stringify({ ...(targetQueue ? { targetQueue } : {}), execution: { docker: { executable: 'docker', imageId: `sha256:${'a'.repeat(64)}`, memoryBytes: 2147483648, pids: 128, cpus: 2,
    logMaxSizeKiB: 1024, logMaxFiles: 2, tmpBytes: 1048576, deadlineMs: 60000, controlTimeoutMs: 5000, outputBytes: 65536 }, git: { gitExecutable: 'git', timeoutMs: 5000 }, adoption: { targets: ['refs/heads/integration'] }, // a branch the queue accepts (BeUser DR2-06 refuses others before enqueue)
    workTargets: { schemaVersion: 1, targets: [{ id: 'app', kind: 'git', path: join(root, 'target'), baseRef: 'refs/heads/integration' }] } } }));
  const identity = { scopeId: 's', runId: 'r', taskId: 'task', attemptId: 'a', layoutRevision: 'l', generation: 1 }, enqueued: Record<string, unknown>[] = [];
  const state = { run: awaiting() };
  const handlers = { inspectRun: async () => state, inspectInventory: async () => ({ schemaVersion: 1, layout: {}, page: { entries: [{ identity }], nextAfter: null } }),
    previewWorkspacePatch: async () => ({ patch: { changes: [] } }),
    checkWorkspaceIntegration: async () => { if (refusePreview) throw Object.assign(new Error('base advanced'), { code: 'PATCH_BASE_ADVANCED' }); return { observation: { source: 'SRC', head: BASE }, proposal: 'PROP', scope: { status: 'in-scope' } }; },
    prepareWorkspaceIntegration: async () => { throw new Error('must-not-prepare'); }, renderUnifiedDiff: () => '', interactiveDelivery: () => ({ assertAvailable, readDelivery: async () => { throw new Error('no direct send'); } }),
    deliveryQueue: { async enqueueTargetQueue(input: Record<string, unknown>) { enqueued.push(input); if (enqueueError) throw enqueueError; if (refusePreview) throw new Error('queue-recorded'); return { ...input, operation: 'delivery', recorded: true }; } },
    confirmDeliveryQueue: async () => { throw new Error('must-not-confirm'); } };
  return { subject: terminalDeliveryPort(root, { askDelivery: unpermittedAsk, ...handlers } as never, { env: homeEnv(join(root, 'home')) })!, enqueued, state };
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
    const checked = realQueuePort(), current = await checked.subject.preview(target), expected = { identity: current.identity, target: current.queueTarget!, reattempt: true };
    for (const different of [{ ...expected, identity: held.identity }, { ...expected, target: held.target }, { ...expected, reattempt: false }]) {
      await expect(checked.subject.queue!.prepareCurrent(target, 'q-drift', { expected: different })).rejects.toMatchObject({ code: 'RUN_STORE_CONFLICT' });
    }
    await expect(checked.subject.queue!.prepareCurrent(target, 'q-closed', { expected, active: () => false })).rejects.toMatchObject({ code: 'DELIVERY_CONFIRMATION_UNANSWERED' });
    checked.state.run = awaiting('different-run');
    await expect(checked.subject.queue!.prepareCurrent(target, 'q-stale', { expected })).rejects.toMatchObject({ code: 'RUN_STORE_CONFLICT' });
    expect(checked.enqueued).toEqual([]);
    const unaccepted = vi.fn();
    await expect(busy.subject.queue!.prepareCurrent(target, 'q-repeat', { request: held, unaccepted })).rejects.toMatchObject({ code: 'RUNTIME_SERVICE_BUSY' });
    expect(unaccepted).not.toHaveBeenCalled();
    const denied = realQueuePort(undefined, false, undefined, async () => { throw ErrorRegistry.createError('DELIVERY_INTERACTIVE_REQUIRED'); });
    const deniedSent = vi.fn();
    await expect(denied.subject.queue!.prepareCurrent(target, 'q-witness-lost', { sent: deniedSent }))
      .rejects.toMatchObject({ code: 'DELIVERY_INTERACTIVE_REQUIRED' });
    expect(deniedSent).not.toHaveBeenCalled(); expect(denied.enqueued).toEqual([]);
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
    // The ready step names the re-attempt setting this preview read, on or off, and that the first send reads it again with the Attempt and branch.
    expect(texts(queued, 'en')).toContain('Re-attempt is on in the setting this preview read: if the target moves on, deckent re-attempts this once on the new base. The setting is read again when it starts; your cards still decide.');
    expect(texts(queued, 'tr')).toContain('Bu önizlemenin okuduğu ayarda yeniden deneme açık: hedef ilerlerse deckent bunu yeni tabanda bir kez yeniden dener. Ayar başladığında yeniden okunur; kararı yine kartlarınız verir.');
    expect(texts({ ...entry.preview, queueTarget: 'refs/heads/integration' }, 'en')).toContain('Re-attempt is off in the setting this preview read: no re-attempt is asked. The setting is read again when it starts.');
    expect(texts({ ...entry.preview, queueTarget: 'refs/heads/integration' }, 'tr')).toContain(deliveryWindowLabels('tr').previewNoReattempt);
    for (const preview of [entry.preview, { ...entry.preview, reattempt: true } as const]) for (const locale of ['en', 'tr'] as const) {
      const words = deliveryWindowLabels(locale);
      for (const shown of [words.reattempt, words.previewReattempt, words.previewNoReattempt]) expect(texts(preview, locale)).not.toContain(shown);
    }
    // The card names the shown branch and refuses drift before enqueue. It has no direct-delivery explanation or summary decision line.
    for (const locale of ['en', 'tr'] as const) {
      const prepared = texts({ ...queued, summary: deliverySummaryFixture() }, locale), words = deliveryWindowLabels(locale);
      expect(prepared).toContain(fillTemplate(words.queueWhere, { target: 'refs/heads/integration' })); expect(prepared).not.toContain(words.where);
      expect(prepared.filter(row => /^(Yes|Evet): /u.test(row))).toEqual([]);
    }
    expect(fillTemplate(WORDS.queueWhere, { target: 'refs/heads/integration' })).toMatch(/^Yes prepares a queue ticket[^]*for the shown Attempt on refs\/heads\/integration\. If the Attempt, branch or re-attempt setting changes, the ticket is refused\./u);
    // R9p: working-tree mode names the file write instead of the reference; a preview without an integration check (delivered) names no base or source.
    const files = { ...entry.preview, workingTree: true } as const, words = deliveryWindowLabels('tr');
    expect(texts(files, 'tr')).toContain(words.whereFiles); expect(texts(files, 'tr')).not.toContain(words.where);
    expect(texts({ ...files, source: '', base: '' }, 'tr').join('\n')).not.toMatch(/Uyum kontrolü|\{base\}|\{source\}/u);
  });
});
describe('delivery window on the real Workline', () => {
  for (const word of ['yarın', 'nasıl']) it('keeps the focused delivery unanswered for ' + word, async () => {
    const h = harness({ letterMs: 1000 }); await admit(h); h.set(awaiting());
    await until(() => frame(h).includes('DECIDE-HINT') && frame(h).includes('note.txt'), 'pending offer');
    await press(h, CTRL_O); for (const letter of word) await press(h, letter, 80);
    expect(frame(h)).toContain(word); expect(frame(h)).toContain('DECIDE-HINT');
    expect(h.calls).toEqual(['preview:r']);
  });
  it('appears on acceptance without taking the composer; composer y never confirms; Ctrl+O then y checks, prepares and delivers once', async () => {
    const h = harness(), title = ['sk', 'SK'].join('-') + ' ve secret=true', cardTitle = 'Delivery · ' + title, job = awaiting(); await admit(h);
    h.set({ ...job, tasks: job.tasks.map(task => ({ ...task, taskBrief: { ...task.taskBrief!, title } })) });
    await until(() => frame(h).includes(cardTitle) && frame(h).includes('note.txt | +1 -1'), 'self-appearing window');
    expect(frame(h)).toContain(title + ' · ' + EN.jobs!.runStates['completed']); expect(frame(h)).toContain('INPUT-FOCUS'); expect(frame(h)).toContain(`${title} · ${EN.activeWork!.deliveryWaiting}`);
    expect(frame(h)).toContain(`affected files match base ${BASE.slice(0, 12)}`); expect(frame(h)).toContain('refs/deckent/deliveries/');
    // Keys on screen only while they count (TERMINAL-SABIT-DUZEN): behind the composer the window says how to reach it instead.
    expect(frame(h)).not.toContain(WORDS.hints); expect(h.calls).toEqual(['preview:r']);
    expect(frame(h)).toContain('DECIDE-HINT'); // the waiting decision window says how to reach it
    await press(h, 'y'); await press(h, 'es-draft'); expect(frame(h)).toContain('yes-draft'); expect(h.calls).toEqual(['preview:r']); await press(h, CTRL_U); // A composer keystroke is typing, never a confirmation.
    await press(h, CTRL_O); expect(frame(h)).toContain('WINDOW-FOCUS'); expect(frame(h)).not.toContain('DECIDE-HINT'); expect(frame(h)).toContain(WORDS.hints);
    await press(h, 'y', 120);
    await until(() => frame(h).includes(`Delivered: commit ${COMMIT}`), 'delivered result line');
    expect(h.calls).toEqual(['preview:r', 'available', 'prepare', 'publish']);
    // One answer, consumed by the port's card that matched what was shown: no second card was needed.
    expect(h.views).toHaveLength(1); expect(frame(h)).not.toContain(WORDS.confirmBody);
    expect(transcript(h).split('\n').find(line => line.includes('Delivered ') && line.includes('commit'))).toContain(`Delivered ${title}: commit ${COMMIT.slice(0, 12)} at ${REF}`); expect(transcript(h)).not.toContain('Preparing or reusing candidate');
    expect(frame(h)).not.toContain(WORDS.adoptHints); // no adoption targets configured: no branch choice at all
    // B5 F10: the delivered result is the card's own read-only pane: typing stays in the composer while it shows; Ctrl+O, then Enter closes it.
    await press(h, 'after'); expect(frame(h)).toContain('after'); expect(frame(h)).toContain(cardTitle); expect(frame(h)).toContain('INPUT-FOCUS'); await press(h, CTRL_U);
    // F-W4: behind the composer the pane names no keys of its own (no "Enter/Esc close"), and a slash command typed now runs: the pane steps aside for it.
    expect(frame(h)).not.toContain(WORDS.doneHints); expect(frame(h)).not.toContain(`${title} · ${EN.activeWork!.deliveryWaiting}`);
    await press(h, '/tasks\r', 150); await until(() => frame(h).includes(EN.live!.tasksTitle), '/tasks shows at once'); expect(frame(h)).not.toContain(cardTitle);
    expect(frame(h)).toContain('WINDOW-FOCUS'); // the window the person opened takes the keys (owner journey J2: its x reached the composer)
    await press(h, ESC, 100); await press(h, '/deliver\r', 150);
    await until(() => frame(h).includes(WORDS.none), 'nothing more to deliver'); // a task delivered in this session is never offered again
  });
  it('reopens /deliver after a rollback in the same terminal with a new command', async () => {
    const h = harness({ workingTree: true }); await admit(h); h.set(awaiting());
    await until(() => frame(h).includes(windowTitle) && frame(h).includes('DECIDE-HINT'), 'first card');
    await type(h, CTRL_O, () => windowReady(h), 'focus');
    await type(h, 'y', () => h.views.length === 1, 'written');
    const source = awaiting(), task = source.tasks[0]!;
    h.set({ ...source, tasks: [{ ...task, resultBrief: { ...task.resultBrief!, runDelivery: {
      schemaVersion: 2, application: 'working-tree', state: 'rolled-back', commit: COMMIT, commandId: h.views[0]!.commandId, targetRef: REF } } }] });
    await type(h, '/deliver\r', () => frame(h).includes(WORDS.none) || windowReady(h), 'new delivery');
    expect(frame(h)).toContain(windowTitle);
    await type(h, 'y', () => h.views.length === 2, 'written again');
    expect(h.views[1]!.commandId).not.toBe(h.views[0]!.commandId);
  });
  it('n and Esc write nothing, leave the task waiting in the strip, and the strip reopens it in the foreground', async () => {
    // Reopening after an interrupted publication has only the Run receipt, no in-memory consent.
    const source = awaiting(), task = source.tasks[0]!;
    const scopeRuns = [{ ...source, tasks: [{ ...task, resultBrief: { ...task.resultBrief!,
      runDelivery: { state: 'delivering', commandId: 'original-d', commit: null } } }] }] as const;
    const restarted = harness({ scopeRuns });
    const recover = vi.fn(async () => ({ state: 'unknown' as const, expected: { ref: REF, commit: COMMIT, repo: '/work/my repo' } }));
    restarted.port.reconcile = recover;
    await settle(80); await press(restarted, '/deliver\r', 160);
    expect(frame(restarted)).toContain('original-d');
    expect(frame(restarted)).toContain('r Check');
    await press(restarted, ESC, 100);
    expect.soft(frame(restarted)).not.toContain('command held');
    expect.soft(frame(restarted)).toContain('delivery outcome unknown');
    expect(recover).not.toHaveBeenCalled();
    await press(restarted, '/deliver\r', 160);
    await press(restarted, 'r');
    expect(recover).toHaveBeenCalledWith(expect.objectContaining({ scopeId: 's', runId: 'r', taskId: 'task', attemptId: 'a', commandId: 'original-d' }));
    for (const part of ['target could not be verified', 'still unknown', COMMIT, `git -C '/work/my repo' rev-parse --verify ${REF}`, 'deckent run inspect --scope s --id r', 'r Check original delivery'])
      expect.soft(squeeze(frame(restarted))).toContain(squeeze(part));
    restarted.port.reconcile = async () => ({ state: 'unpublished', candidateCommandId: 'original-c' });
    await type(restarted, 'r', () => frame(restarted).includes('d Drop command'), 'publication never started');
    expect(frame(restarted)).toContain('never started');
    expect(frame(restarted)).toContain(`ORDER-TASK · ${EN.activeWork!.deliveryUnknown}`);
    restarted.port.reconcile = recover;
    await type(restarted, 'd', () => frame(restarted).includes('still unknown'), 'drop rechecks a changed target');
    expect(frame(restarted)).not.toContain('d Drop command');
    restarted.port.reconcile = async () => ({ state: 'completed', commandId: 'original-d', ref: REF, commit: COMMIT, application: 'reference-only' });
    await type(restarted, 'r', () => frame(restarted).includes(`Delivered: commit ${COMMIT}`), 'verified original publication');
    expect(restarted.calls).not.toContain('publish');
    expect(restarted.calls).not.toContain('prepare');
    await press(restarted, ESC);
    const turkish = harness({ scopeRuns, locale: 'tr' });
    turkish.port.reconcile = recover;
    await settle(80);
    await type(turkish, '/deliver\r', () => frame(turkish).includes('r İlk teslimi kontrol et'), 'original delivery in Turkish');
    await type(turkish, 'r', () => frame(turkish).includes('hâlâ belirsiz'), 'unknown in Turkish');
    for (const part of ['hedef doğrulanamadı', `Beklenen commit: ${COMMIT}`, `git -C '/work/my repo' rev-parse --verify ${REF}`, 'deckent run inspect --scope s --id r', 'r İlk teslimi kontrol et'])
      expect(squeeze(frame(turkish))).toContain(squeeze(part));
    await press(turkish, ESC);
    expect(frame(turkish)).not.toContain('komut tutuluyor');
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
    // D8-R B1 1.6: delivered in another terminal, the open card here reads again as delivered; nothing is prepared again.
    const other = harness({ previewDelivered: true }), base = awaiting(); await admit(other); other.set(base); await until(() => frame(other).includes('DECIDE-HINT'), 'other ready'); other.set({ ...base, tasks: [{ ...base.tasks[0]!, resultBrief: { runDelivery: { schemaVersion: 2, application: 'working-tree', state: 'delivered', commit: COMMIT, commandId: 'delivery-elsewhere', targetRef: REF } } }] } as unknown as RunView);
    await type(other, '/deliver\r', () => frame(other).includes('delivery-elsewhere'), 'read again as delivered'); expect(frame(other)).not.toContain(WORDS.hints); expect(other.calls).toEqual(['preview:r']);
    // Owner 11-30: the Run view's receipt of the held command settles nothing (a filtered view proves nothing): the window keeps the command, r only shows that receipt for this Attempt, and the command's own y (the engine replays its durable result) settles it; it is never left "waiting".
    const held = harness({ failAfterPublish: { code: 'LEDGER_UNAVAILABLE', message: 'FINISH-FAILED' }, previewDelivered: true, targets: ['refs/heads/main'],
      failAfterAdopt: { code: 'LEDGER_UNAVAILABLE', message: 'ADOPT-FINISH-FAILED' } }); await admit(held); held.set(awaiting());
    await until(() => frame(held).includes(windowTitle) && frame(held).includes('DECIDE-HINT'), 'window ready');
    await type(held, CTRL_O, () => windowReady(held), 'window focus'); await type(held, 'y', () => frame(held).includes('FINISH-FAILED'), 'late failure');
    await type(held, ESC, () => !frame(held).includes(windowTitle), 'closed'); await type(held, '/deliver\r', () => frame(held).includes(windowTitle) && unknownShown(held), 'reopened on the held command');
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
    await type(race, CTRL_O, () => windowReady(race), 'window focus'); await type(race, 'y', () => started && race.views.length === 1, 'delivery running');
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
    const [first, second] = collidingDeliveries(), task = first!.tasks[0]!;
    const scopeRuns: RunView[] = [{ ...first!, tasks: [{ ...task, resultBrief: { ...task.resultBrief!, runDelivery: { state: 'integrating', commandId: 'unfinished-c', commit: null } } }] }];
    for (const { runs, delivered, exact } of receiptRuns(first!)) {
      const [target] = (delivered ? deliveredTargets : awaitingDeliveryTargets)(runs, 'FALLBACK');
      if (exact) { expect(delivered ? target?.delivered?.commandId : target?.candidateCommandId).toBe('ready-id'); continue; }
      expect(target?.candidateCommandId ?? target?.delivered?.commandId).toBeUndefined();
      const blocked = harness({ scopeRuns: runs }); await settle(80); await press(blocked, '/deliver\r');
      expect(squeeze(frame(blocked))).toContain('original');
      expect(blocked.calls).toEqual([]);
      await press(blocked, ESC);
    }
    const h = harness({ scopeRuns }); await settle(80);
    await press(h, '/deliver\r');
    await until(() => frame(h).includes('Delivery · FIRST-COLLISION') && frame(h).includes(WORDS.hints), 'first delivery opens');
    const strip = (title: string) => frame(h).includes(`${title} · ${EN.activeWork!.deliveryWaiting}`);
    await type(h, ESC, () => !frame(h).includes('Delivery · FIRST-COLLISION') && strip('FIRST-COLLISION'), 'the first delivery left waiting');
    scopeRuns[0] = second!;
    await type(h, '/deliver\r', () => frame(h).includes('Delivery · SECOND-COLLISION') && frame(h).includes(WORDS.hints), 'second delivery opens');
    await type(h, ESC, () => !frame(h).includes('Delivery · SECOND-COLLISION') && strip('FIRST-COLLISION') && strip('SECOND-COLLISION'), 'both deliveries wait in the strip');
    await type(h, CTRL_T, () => /[>›] FIRST-COLLISION/u.test(frame(h)), 'the strip takes the keyboard');
    await type(h, DOWN, () => /[>›] SECOND-COLLISION/u.test(frame(h)), 'the second delivery is selected');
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
    await type(h, '/deliver\r', () => frame(h).includes('Older and set aside: 1'), 'counted row'); expect(frame(h)).not.toContain('ORDER-TASK — set aside');
    await type(h, '\r', () => frame(h).includes('ORDER-TASK — set aside; Enter brings it back'), 'set-aside row');
    await press(h, '\r', 150);
    await until(() => frame(h).includes(windowTitle) && frame(h).includes(WORDS.hints), 'restored window');
    expect(h.calls).toContain('restore:r/task'); expect(transcript(h)).toContain('Brought back: ORDER-TASK is offered in /deliver again.');
    // M1 round 6/7: x, then Esc and a reopen while the set-aside runs: its late success is recorded and the reopened window shows it set aside (no y, not waiting).
    const dismissOf = h.port.dismiss!; let letGo = () => {}, asked = false, setAside = false; const heldAside = new Promise<void>(resolve => { letGo = resolve; });
    h.port.dismiss = async (target, action) => { if (action !== 'dismiss') return dismissOf(target, action); asked = true; await heldAside; await dismissOf(target, action); setAside = true; };
    await type(h, 'x', () => asked, 'set-aside pending');
    await type(h, ESC, () => !frame(h).includes(windowTitle), 'closed while setting aside');
    await type(h, '/deliver\r', () => frame(h).includes(windowTitle) && frame(h).includes(WORDS.hints), 'reopened');
    letGo(); await until(() => setAside && squeeze(frame(h)).includes(squeeze('Set aside: ORDER-TASK')), 'reopened window shows the set-aside'); // F-W4: read-only behind the composer, no keys of its own
    expect(h.calls.filter(call => call === 'dismiss:r/task')).toHaveLength(2); expect(frame(h)).toContain(windowTitle); expect(frame(h)).not.toContain(WORDS.hints);
    expect(frame(h)).not.toContain(`ORDER-TASK · ${EN.activeWork!.deliveryWaiting}`);
    // M1 round 7/8: a refocus through /deliver without Esc is the same opening, so the set-aside's own result closes that window (and its lane row).
    await press(h, CTRL_O, h.armMs + 60); await type(h, ESC, () => !frame(h).includes(windowTitle), 'set-aside window closed'); // B5 F10: a read-only result
    await type(h, '/deliver\r', () => frame(h).includes('Older and set aside: 1'), 'counted row'); await type(h, '\r', () => frame(h).includes('ORDER-TASK — set aside; Enter brings it back'), 'set-aside row');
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
    await type(h, '/deliver\r', () => frame(h).includes('Older and set aside: 1'), 'counted row'); await type(h, '\r', () => frame(h).includes('ORDER-TASK — set aside; Enter brings it back'), 'set-aside row');
    await type(h, '\r', () => restores === 1 && !frame(h).includes(WORDS.pickerTitle), 'restore pending');
    await type(h, '/deliver\r', () => frame(h).includes('Older and set aside: 1'), 'counted row'); await type(h, '\r', () => frame(h).includes('ORDER-TASK — set aside; Enter brings it back'), 'set-aside row again');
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
    await type(again, CTRL_O, () => windowReady(again), 'window focus'); await type(again, 'y', () => frame(again).includes('FINISH-FAILED'), 'late failure');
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
    await type(gone, CTRL_O, () => windowReady(gone), 'window focus'); await type(gone, 'y', () => frame(gone).includes('FINISH-FAILED'), 'late failure');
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
    await type(lost, CTRL_O, () => windowReady(lost), 'window focus'); await type(lost, 'y', () => frame(lost).includes(WORDS.next['DELIVERY_INTERACTIVE_REQUIRED']!.slice(0, 40)), 'adoption refused after the delivery');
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
    // /deliver's list takes the mode from the Run view and reads no patch: the first read is the window's own (held), the later one the reopen.
    late.port.previewDelivered = async target => { const n = ++reads, view = await stored(target); if (n === 1) { await held; lateDone = true; }
      return n > 1 ? { ...view, files: [{ path: 'fresh.txt', added: 1, removed: 1 }] } : view; };
    await until(() => frame(late).includes('READY'), 'workline ready');
    await type(late, '/deliver\r', () => reads === 1 && frame(late).includes('Delivery · DELIVERED-TASK'), 'window reading');
    await type(late, ESC, () => !frame(late).includes('Delivery · DELIVERED-TASK'), 'closed while loading');
    release(); await until(() => lateDone, 'the held read returned');
    lateOptions.personChecks = undefined;
    await type(late, '/deliver\r', () => frame(late).includes('fresh.txt') && frame(late).includes(WORDS.adoptHints), 'a fresh read and a fresh person check');
    expect(frame(late)).not.toContain('requires a verified human terminal'); expect(reads).toBe(2);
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
    await type(files, ESC, () => squeeze(transcript(files)).includes(squeeze('was written into your files; no commit, index and branches unchanged.')), 'closing line names the files');
    expect(transcript(files)).not.toContain('is recorded at');
    // M1 round 8: a delivery that fails after its effect is durable keeps its command; the next y reads the durable receipt (no second effect) and shows it.
    const late8 = harness({ failAfterPublish: { code: 'LEDGER_UNAVAILABLE', message: 'FINISH-FAILED' } }); await admit(late8); late8.set(awaiting());
    await until(() => frame(late8).includes(windowTitle) && frame(late8).includes('DECIDE-HINT'), 'window ready');
    await type(late8, CTRL_O, () => windowReady(late8), 'window focus'); await type(late8, 'y', () => frame(late8).includes('FINISH-FAILED'), 'late failure shown');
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
      await type(r8, CTRL_O, () => windowReady(r8), 'window focus'); await type(r8, 'y', () => started, 'delivery started');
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
    await type(moved, CTRL_O, () => windowReady(moved), 'window focus'); await type(moved, 'y', () => frame(moved).includes(WORDS.adoptHints), 'adoption choice');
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
    expectVerificationHints();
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
    expect(files).not.toMatch(/commit/iu); expect(files).toContain('önceki teslim'); expect(WORDS.nextConflictFiles).toMatch(/previous delivery.*\/do/u);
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
    await type(written, CTRL_O, () => windowReady(written), 'window focus'); await type(written, 'y', () => frame(written).includes('FINISH-FAILED'), 'late failure');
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
    expect(frame(written)).toMatch(/^[│┃ ]*deckent task integration-rollback --scope s --run \S+ --task \S+ *[│┃]? *$/mu); // F-W10: the rollback command is one unbroken row
    expect(written.calls.filter(call => call === 'publish')).toHaveLength(1); expect(frame(written)).not.toContain(WORDS.doneHints); // F-W4: the result pane waits read-only behind the composer
  });

  it('the suggested command keeps every hostile identity one shell word and runs no side command (Astra 2543 P1)', () => {
    const marker = join(mkdtempSync(join(tmpdir(), 'deckent-shell-word-')), 'MARKER');
    const hostile = { scope: "s 1", run: `r;touch ${marker}`, task: `task$(touch ${marker})`, attempt: "a'b", layout: 'l`touch ' + marker + '`', target: 'refs/heads/feat x' };
    const rows = deliveryLines({ target: { key: 'k', scopeId: hostile.scope, runId: hostile.run, taskId: hostile.task, title: 'ORDER-TASK' } as never,
      stage: { kind: 'failed', error: 'ERR', code: 'ADOPTION_NOT_VERIFIED' }, selected: 0, adopted: null,
      delivered: { ref: REF, commit: COMMIT, commandId: "d'1 $(x)" },
      preview: { identity: { scopeId: hostile.scope, runId: hostile.run, taskId: hostile.task, attemptId: hostile.attempt, layoutRevision: hostile.layout, generation: 1 },
        adoptionTargets: [hostile.target], files: [], added: 0, removed: 0, source: 'S', base: BASE, proposal: 'P'.repeat(20), outOfScope: [] } as never }, WORDS);
    const command = rows.at(-1)!.spans.map(part => part.text).join('').replace(/^deckent /u, "printf '%s\\n' ");
    const argv = execFileSync('sh', ['-c', command], { encoding: 'utf8', env: { ADOPT_ID: 'adopt-1', VERIFY_RUN: 'v-1' } }).trimEnd().split('\n');
    expect(() => execFileSync('sh', ['-c', command], { env: {}, stdio: 'pipe' })).toThrow();
    expect(argv).toEqual(['task', 'integration-adopt', '--scope', hostile.scope, '--run', hostile.run, '--task', hostile.task, '--attempt', hostile.attempt,
      '--generation', '1', '--layout-revision', hostile.layout, '--command-id', 'adopt-1', '--delivery-command-id', "d'1 $(x)", '--target', hostile.target,
      '--verification-run', 'v-1']);
    // F-W10: a files delivery's rollback command is its own word-wrapped row, each identity one shell word; the sentence row above it wraps between words too.
    const files = deliveryLines({ target: { key: 'k', scopeId: hostile.scope, runId: hostile.run, taskId: hostile.task, title: 'ORDER-TASK' } as never, stage: { kind: 'delivered' }, selected: 0, adopted: null,
      delivered: { ref: REF, commit: COMMIT, commandId: 'terminal-delivery-1', application: 'working-tree' } } as never, WORDS);
    const back = files.find(row => row.spans.map(part => part.text).join('').startsWith('deckent task integration-rollback'))!;
    expect(back.exact).toBeUndefined(); expect(files.some(row => row.exact && row.spans.some(part => part.text.includes('terminal-delivery-1')))).toBe(false);
    expect(execFileSync('sh', ['-c', back.spans.map(part => part.text).join('').replace(/^deckent /u, "printf '%s\\n' ")], { encoding: 'utf8' }).trimEnd().split('\n'))
      .toEqual(['task', 'integration-rollback', '--scope', hostile.scope, '--run', hostile.run, '--task', hostile.task]);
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
    await type(missing, CTRL_O, () => windowReady(missing), 'window focus'); await type(missing, 'y', () => frame(missing).includes(WORDS.adoptHints), 'adoption choice');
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
    const expired = harness({ scopeRuns: [awaiting()] });
    await until(() => frame(expired).includes('READY'), 'workline ready');
    await type(expired, '/deliver\r', () => frame(expired).includes(WORDS.hints), 'preview ready');
    const now = vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 60_001);
    try {
      await type(expired, 'y', () => expired.calls.filter(call => call === 'preview:r').length === 2
        && squeeze(transcript(expired)).includes(squeeze(WORDS.previewExpired!)), 'expired preview refreshed');
      expect(expired.calls).toEqual(['preview:r', 'preview:r']);
    } finally { now.mockRestore(); }
    const h = harness({ viewFiles: ['note.txt', 'unexpected.txt'] }); await admit(h); h.set(awaiting());
    await until(() => frame(h).includes(windowTitle) && frame(h).includes('DECIDE-HINT'), 'window ready');
    await press(h, CTRL_O); await press(h, 'y', 120);
    await until(() => frame(h).includes(WORDS.confirmBody) && frame(h).includes('unexpected.txt'), 'exact port card');
    expect(frame(h)).toContain(`Reference ${REF} · ${BASE} → `); // the exact line hard-wraps at the window width expect(h.calls).toEqual(['preview:r', 'available', 'prepare']);
    await press(h, 'n', 120);
    await until(() => frame(h).includes(WORDS.next['DELIVERY_CONFIRMATION_DECLINED']!), 'declined');
    expect(h.calls).not.toContain('publish');
    for (const adoption of [false, true]) {
      const failure = { code: 'LEDGER_UNAVAILABLE', message: 'BEFORE-CLAIM' };
      const release = harness({ scopeRuns: [awaiting()], targets: ['refs/heads/main'], previewDelivered: true,
        ...(!adoption ? { failAfterYes: failure } : {}) });
      release.port.status = async () => ({ state: 'absent' });
      await until(() => frame(release).includes('READY'), 'workline ready');
      await type(release, '/deliver\r', () => frame(release).includes(WORDS.hints), 'preview');
      if (adoption) {
        await type(release, 'y', () => frame(release).includes(WORDS.adoptHints), 'delivered');
        release.port.adopt = async (_preview, delivery, targetRef, commandId, answer) => {
          await answer({ ...release.views[0]!, operation: 'adopt-integration', commandId, resource: targetRef, to: delivery.commit, files: [] });
          throw Object.assign(new Error(failure.message), failure);
        };
      }
      await type(release, 'y', () => frame(release).includes('BEFORE-CLAIM'), 'local failure');
      const before = release.views.length;
      const canDrop = () => squeeze(frame(release)).includes(squeeze('Drop command'));
      const absent = release.port.status;
      await type(release, 'r', canDrop, 'proved absent');
      expect(frame(release)).not.toContain('outcome not known yet');
      expect(unknownShown(release)).toBe(false);
      release.port.status = async () => ({ state: 'started' });
      await type(release, 'd', () => frame(release).includes('No completion is recorded'), 'new intent wins');
      expect(canDrop()).toBe(false);
      release.port.status = async () => { throw new Error('unreadable'); };
      await type(release, 'r', () => frame(release).includes('could not be read'), 'read failure');
      expect(canDrop()).toBe(false);
      if (adoption) {
        release.port.status = async () => ({ state: 'unapplied' });
        await type(release, 'r', () => frame(release).includes('recorded as not applied'), 'released adoption started');
        expect(canDrop()).toBe(false);
      }
      release.port.status = absent;
      await type(release, 'r', canDrop, 'new absence proof');
      if (!adoption) {
        let resume!: () => void;
        release.port.status = () => new Promise(resolve => { resume = () => resolve({ state: 'absent' }); });
        await type(release, 'd', () => !!resume, 'checking again');
        await type(release, ESC, () => !frame(release).includes(windowTitle), 'close before reply');
        await type(release, '/deliver\r', () => frame(release).includes(WORDS.heldHints), 'new opening');
        resume(); await settle(60);
        expect(canDrop()).toBe(false);
        expect(unknownShown(release)).toBe(true);
        release.port.status = absent;
        await type(release, 'r', canDrop, 'read again after reopen');
      }
      await type(release, 'd', () => frame(release).includes(adoption ? WORDS.adoptHints : WORDS.hints), 'fresh preview');
      expect(release.views).toHaveLength(before);
      expect(release.calls.filter(call => call === 'prepare')).toHaveLength(1);
      if (!adoption) {
        await type(release, 'y', () => frame(release).includes(WORDS.adoptHints), 'fresh yes');
        expect(release.views[1]!.commandId).not.toBe(release.views[0]!.commandId);
        expect(release.calls.filter(call => call === 'prepare')).toHaveLength(1);
      }
    }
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
    await press(h, CTRL_O, h.armMs + 60); await press(h, 'y', h.armMs ? DECISION_REPEAT_MS + 60 : 120); // each y is a separate press
    await until(() => frame(h).includes(WORDS.adoptHints), 'adoption choice');
    await type(h, 'y', () => frame(h).includes('Verification for refs/heads/main: choose an accepted Run of kind verify') && windowReady(h), 'verification step armed');
  }
  it('presets no verification Run when none is recorded for this delivery: y adopts nothing until the person chooses a row', async () => {
    for (const [key, chosen] of [[DOWN, V1], ['\u001b[A', V2]] as const) {
      const h = harness({ targets: ['refs/heads/main'], verification: REQUIRED, candidates: [[V1, V2]], unbound: true }); await toVerification(h);
      await until(() => frame(h).includes('No row is chosen'), 'nothing preset');
      expect(frame(h)).not.toMatch(/› Run/u);
      await press(h, 'y', 150); expect(h.adoptions).toEqual([]); expect(frame(h)).not.toContain('Text typed here');
      await press(h, key); expect(frame(h)).toContain(`› Run ${chosen.runId}`); expect(frame(h)).not.toContain('No row is chosen');
      await press(h, 'y', 150); await until(() => h.adoptions.length === 1, 'adopted'); expect(h.adoptions[0]!.verificationRunId).toBe(chosen.runId);
    }
  });
  it('a configured verification: the branch y opens the choice; Ctrl+Y, Alt+y, a coalesced key and Enter never adopt; y adopts with the chosen Run', async () => {
    const CTRL_Y = '\u0019', ALT_Y = `${ESC}y`, COALESCED = `${CTRL_O}y`, UP = '\u001b[A';
    const more = Array.from({ length: 60 }, (_, i) => ({ ...V2, runId: `other-${i}` }));
    const h = harness({ targets: ['refs/heads/main'], verification: REQUIRED, candidates: [[V1, V2, ...more]] }); await toVerification(h);
    await until(() => frame(h).includes('Run verify-run-2 · task check · accepted'), 'candidates');
    expect(frame(h)).toContain(WORDS.verifyHints); expect(frame(h)).not.toContain('Adopt without verification'); // required: no unverified row
    expect(frame(h)).toMatch(/› Run verify-run-1/u);
    for (const keys of [CTRL_Y, ALT_Y, COALESCED, '\r']) { await press(h, keys, 120); expect(h.adoptions).toEqual([]); }
    expect(frame(h)).toContain('Nothing was chosen.'); expect(frame(h)).toContain(WORDS.verifyHints); expect(frame(h)).not.toContain('Text typed here'); // The first Enter left typed text without adopting.
    await press(h, '\u001b[6~'); expect(frame(h)).not.toContain('Verification for refs/heads/main');
    await press(h, 'y'); expect(h.adoptions).toEqual([]); expect(frame(h)).toContain('Verification for refs/heads/main'); // y away from the choice brings it back and adopts nothing
    expect(frame(h)).toContain('Your choice is shown again. Nothing was approved'); expect(frame(h)).not.toContain('The rest is now shown');
    await press(h, DOWN); expect(frame(h)).toMatch(/› Run verify-run-2/u); await press(h, UP); await press(h, DOWN);
    await press(h, 'y', 150);
    await until(() => h.calls.at(-1) === 'adopt:refs/heads/main', 'adopted');
    expect(h.adoptions).toHaveLength(1); expect(h.adoptions[0]!.verificationRunId).toBe('verify-run-2');
    await until(() => squeeze(frame(h)).includes(squeeze(`verified by Run verify-run-2 · adoption command ${h.adoptions[0]!.commandId}`)), 'result line with the command');
    expect(squeeze(transcript(h))).toContain(squeeze(`(verified by Run verify-run-2). Adoption command ${h.adoptions[0]!.commandId}`));
  });
  it('no accepted verification Run: says so and how to make one for this delivery; y does nothing; r reads again and then y adopts', async () => {
    const h = harness({ targets: ['refs/heads/main'], verification: REQUIRED, candidates: [[], [V1]] });
    const read = h.port.verificationRuns; h.port.verificationRuns = async () => ({ kind: 'verify', runs: [], templateInput: 'missing' });
    await toVerification(h);
    await until(() => squeeze(frame(h)).includes('deckentcodingtemplate--approve-verification'), 'approval first');
    expect(frame(h)).not.toContain('--verify-delivery');
    h.port.verificationRuns = read; await press(h, 'r', 120);
    await until(() => frame(h).includes(WORDS.verifyNoneHints), 'none hints');
    expect(frame(h)).toContain('No accepted Run of kind verify exists in this scope yet.');
    expect(squeeze(frame(h))).toMatch(/deckentruncreate--scopes--verify-deliveryterminal-delivery-[0-9a-f-]{36}/u); expect(frame(h)).not.toContain('--graph');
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
      return { ...runs, runs: runs.runs.map(run => ({ ...run })) };
    };
    await toVerification(h);
    await press(h, DOWN); expect(frame(h)).toMatch(/› Run verify-run-2/u);
    await press(h, 'r'); expect(frame(h)).toContain(WORDS.verifyLoading);
    expect(h.adoptions).toEqual([]); finishRefresh();
    await until(() => frame(h).includes('Run verify-run-2 · task check · accepted'), 'same candidates returned');
    await settle(DECISION_ARM_DEFAULT); // the list was replaced by the loading line, so it must be readable again before y counts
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
      await settle(DECISION_REPEAT_MS + 60);
    }
    await press(h, 'y'); expect(h.adoptions).toEqual([]);
    await until(() => h.adoptions.length === 1, 'the separate answer');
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
    expect(squeeze(frame(h))).toContain('deckentruncreate--scopes');
    expect(frame(h)).toContain(WORDS.verifyHints); expect(h.calls.some(call => call.startsWith('adopt:'))).toBe(false);
    expect(h.views.map(view => view.operation)).toEqual(['deliver-integration']);
    await type(h, 'r', () => frame(h).includes('Run verify-run-2') && !frame(h).includes('ERR:verification'), 'fresh candidates');
    expect(squeeze(frame(h))).not.toContain('deckentruncreate--scopes');
    await press(h, DOWN); await press(h, 'y', 150);
    await until(() => h.calls.at(-1) === 'adopt:refs/heads/main', 'adopted with the second Run');
    expect(h.adoptions.map(item => item.verificationRunId)).toEqual(['verify-run-1', 'verify-run-2']);
    expect(h.adoptions[1]!.commandId).not.toBe(h.adoptions[0]!.commandId);
    // DW: an adoption a late error left open keeps its branch and verification: reopened, the choice stays on that branch (another one waits) and y repeats the same command with its own verification; the branch moved once.
    const openOptions: PortOptions = { targets: ['refs/heads/main', 'refs/heads/release'], verification: { kind: 'verify', required: false }, candidates: [[V1, V2]], previewDelivered: true,
      failAfterAdopt: { code: 'LEDGER_UNAVAILABLE', message: 'ADOPT-FINISH-FAILED' } }, open = harness(openOptions); await admit(open); open.set(awaiting());
    await until(() => frame(open).includes(windowTitle) && frame(open).includes('DECIDE-HINT'), 'window ready');
    await type(open, CTRL_O, () => windowReady(open), 'window focus'); await type(open, 'y', () => frame(open).includes(WORDS.adoptHints), 'adoption choice');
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
        if (await ask(card) !== 'yes') throw new Error('declined'); phase++;
      }
      state = 'settled'; h.calls.push('queue-settled'); return { settledPrefix: 1, items: [{ commandId, published: true, state: 'settled' }] };
    },
  };
  await admit(h); h.set(awaiting()); await until(() => frame(h).includes(windowTitle) && frame(h).includes('DECIDE-HINT'), 'delivery ready');
  await press(h, CTRL_O); expect(squeeze(frame(h))).toContain(squeeze(WORDS.queueHints)); expect(squeeze(frame(h))).not.toContain(squeeze(WORDS.hints)); // B22-8 (b)
  await press(h, 'y'); await until(() => frame(h).includes('Queued'), 'durable queue state');
  expect(h.calls).toContain('enqueue'); expect(h.calls).not.toContain('prepare'); expect(h.calls).not.toContain('publish');
  // B22-8 (e): a ticket that does not await confirmation offers no y.
  expect(frame(h)).not.toContain(windowTitle); expect(squeeze(frame(h))).not.toContain(squeeze(WORDS.queue!.refreshOnly)); expect(squeeze(frame(h))).not.toContain(squeeze(WORDS.queue!.hints));
  // M1 round 6: a reopened ticket reads afresh; an older read (A) that fails after the reopen's read (B) never replaces B's view.
  let releaseA = () => {}, inspects = 0, aFailed = false; const heldA = new Promise<void>(resolve => { releaseA = resolve; });
  h.port.queue.inspect = async () => { if (++inspects === 1) { await heldA; aFailed = true; throw Object.assign(new Error('STALE-READ'), { code: 'QUEUE_UNAVAILABLE' }); } return view(); };
  state = 'awaiting-confirmation';
  await type(h, '/deliver\r', () => inspects === 1 && frame(h).includes(windowTitle), 'read A pending');
  await type(h, ESC, () => !frame(h).includes(windowTitle), 'closed while A loads');
  await type(h, '/deliver\r', () => inspects === 2 && frame(h).includes(windowTitle) && frame(h).includes('Awaiting human confirmation'), 'B shown');
  releaseA(); await until(() => aFailed, 'A failed late');
  expect(frame(h)).not.toContain('STALE-READ'); expect(frame(h)).toContain('Awaiting human confirmation'); h.port.queue.inspect = async () => view();
  // M1 round 7: a ticket the service no longer returns says so and stays closable; a reopen reads it afresh. DW round 6: Esc writes its last read state (expired) and next action.
  state = 'expired'; await type(h, 'r', () => frame(h).includes('Expired'), 'an expired ticket read'); h.port.queue.inspect = async () => null;
  await type(h, 'r', () => squeeze(frame(h)).includes(squeeze('can no longer be read in this scope')), 'missing ticket said'); const beforeMissing = transcript(h).length;
  await type(h, ESC, () => !frame(h).includes(windowTitle) && transcript(h).slice(beforeMissing).includes('the queue ticket as deckent last read it'), 'missing ticket window closes');
  for (const shown of ['Expired', 'Next: Re-prepare on current base']) expect(squeeze(frame(h))).toContain(squeeze(shown)); expect(transcript(h).slice(beforeMissing)).not.toContain('left waiting'); h.port.queue.inspect = async () => view(); state = 'awaiting-confirmation';
  await type(h, '/deliver\r', () => frame(h).includes(windowTitle) && frame(h).includes('Awaiting human confirmation'), 'ticket read afresh');
  const offersYes = () => squeeze(frame(h)).includes(squeeze(WORDS.queue!.hints)); await until(offersYes, 'ticket awaits confirmation'); await press(h, 'y');
  // The refused confirmation names the next step; the ticket survives, r reads it again and a fresh y asks the cards.
  await until(() => frame(h).includes(WORDS.next['DELIVERY_INTERACTIVE_REQUIRED']!.slice(0, 40)) && phase === 0, 'refused confirmation, ticket kept');
  expect(squeeze(frame(h))).toContain(squeeze('From the earlier preview of Attempt a#1 (not read again): 1 file changed')); expect(squeeze(frame(h))).not.toContain(squeeze(WORDS.where)); // DW round 8
  await type(h, 'r', () => offersYes() && !frame(h).includes(WORDS.next['DELIVERY_INTERACTIVE_REQUIRED']!.slice(0, 40)), 'ticket read again'); await press(h, 'y');
  await until(() => frame(h).includes('Publish delivery references'), 'exact publication card');
  await press(h, 'yy'); await press(h, '\u0019'); expect(phase).toBe(0);
  await press(h, 'y'); expect(phase).toBe(0); await press(h, '\r'); expect(phase).toBe(0);
  await press(h, 'y'); await until(() => frame(h).includes('Adopt the verified prefix'), 'separate adoption card'); expect(phase).toBe(1);
  // Settlement stands on the execution response. A later read cannot reopen it or replace it with an error.
  let reads = 0; h.port.queue.inspect = async () => { reads++; throw Object.assign(new Error('LATER-READ-LOST'), { code: 'QUEUE_UNAVAILABLE' }); };
  await type(h, 'y', () => frame(h).includes('Delivered: ORDER-TASK → integration'), 'the settlement line');
  expect(phase).toBe(2); expect(reads).toBe(0); expect(h.calls).toContain('queue-settled');
  expect(frame(h)).not.toContain(windowTitle); expect(frame(h)).not.toContain('refresh queue');
  expect(transcript(h)).not.toContain('Delivery not done');
  // Keep each outcome when the ticket moves into the background or a later read fails. DW round 6: one combination per execution (a refusal stops the batch): published then refused; settled, the next one "publication not confirmed" (`published: false` proves no absence); not known. Three tickets confirmed: the count is of returned outcomes. DW round 7: "press r" follows the last read ticket (`state`), never the returned outcome.
  const combos: readonly { result: (id: string) => TargetBatchExecution; lines: (id: string) => readonly string[]; waiting: boolean; state: string }[] = [{ result: id => ({ settledPrefix: 0, items: [{ commandId: id, published: true, state: 'refused', reason: 'QUEUE_CONFLICT' }] }), lines: id => ['Returned ticket outcomes: 0 of 1 settled', `${id}: refused (published).`], waiting: true, state: 'queued' },
    { result: id => ({ settledPrefix: 1, items: [{ commandId: id, published: true, state: 'settled' }, { commandId: 'terminal-queue-second', published: false, state: 'refused', reason: 'QUEUE_CONFLICT' }] }),
      lines: id => ['Returned ticket outcomes: 1 of 2 settled', `${id}: settled (published)`, 'second: refused (publication not confirmed).'], waiting: false, state: 'awaiting-confirmation' },
    { result: id => ({ settledPrefix: 0, items: [{ commandId: id, published: false, state: 'unknown', reason: 'QUEUE_CONFLICT' }] }), lines: id => ['Returned ticket outcomes: 0 of 1 settled', `${id}: outcome not known (publication not confirmed)`], waiting: false, state: 'settled' }];
  for (const combo of [...combos, { ...combos[1]!, closeAfterRead: true }]) {
    const lost = harness({ scopeRuns: [awaiting()] }), previewOf = lost.port.preview; state = 'awaiting-confirmation'; phase = 0; let statusReads = 0;
    lost.port.preview = async target => ({ ...await previewOf(target), queueTarget: 'refs/heads/integration' });
    lost.port.queue = { async reattempt() { return false; }, async prepareCurrent(_target, id) { commandId = id; return view(); }, async inspect() { return view(); }, async confirm(_scope, _command, ask) {
        if (await ask({ schemaVersion: 1, digest: 'd'.repeat(64), operation: 'publish', expiresAt: Date.now() + 60000, target: { kind: 'git-ref', id: 'refs/heads/integration' }, display,
          items: [commandId, 'terminal-queue-second', 'terminal-queue-third'].map(id => ({ commandId: id, from: BASE, to: COMMIT, candidateDigest: 'c'.repeat(64), verificationReceipt: 'e'.repeat(64), changes: ['note.txt'] })) }) !== 'yes') throw new Error('declined');
        lost.port.queue!.inspect = async () => { if (++statusReads === 1) return view(); throw Object.assign(new Error('STATUS-READ-LOST'), { code: 'QUEUE_UNAVAILABLE' }); };
        state = combo.state; return combo.result(commandId); } };
    await until(() => frame(lost).includes('READY'), 'workline ready'); await type(lost, '/deliver\r', () => frame(lost).includes(WORDS.queueHints), 'delivery ready');
    await type(lost, 'y', () => frame(lost).includes(WORDS.queue!.hints), 'ticket shown'); await type(lost, 'y', () => frame(lost).includes('Publish delivery references'), 'publication card');
    const outcomes = combo.lines(commandId.replace('terminal-queue-', '').slice(0, 8)).map(squeeze);
    if (combo.state !== 'awaiting-confirmation') {
      const final = combo.waiting ? 'Queued' : 'Delivered: ORDER-TASK';
      await type(lost, 'y', () => statusReads === 1 && frame(lost).includes(final), 'the current state after the batch');
      expect(frame(lost)).not.toContain(windowTitle); expect(frame(lost)).not.toContain('refresh queue');
      for (const line of outcomes) expect(squeeze(frame(lost))).toContain(line);
      expect(squeeze(frame(lost)).lastIndexOf(squeeze(final))).toBeGreaterThan(squeeze(frame(lost)).lastIndexOf(outcomes.at(-1)!));
      if (!combo.waiting) continue;
      await type(lost, '/deliver\r', () => frame(lost).includes('STATUS-READ-LOST'), 'reopen after the service stops responding');
    } else {
      await type(lost, 'y', () => statusReads === 1 && frame(lost).includes(WORDS.queue!.hints), 'a good status read');
      if ('closeAfterRead' in combo) {
        const before = transcript(lost).length;
        await type(lost, ESC, () => !frame(lost).includes(windowTitle), 'closed from the status step');
        expect(squeeze(transcript(lost).slice(before))).toContain(squeeze('Returned ticket outcomes: 1 of 2 settled'));
        continue;
      }
      await type(lost, 'r', () => frame(lost).includes('STATUS-READ-LOST'), 'a later status read failed');
    }
    for (const line of outcomes) expect(squeeze(frame(lost))).toContain(line); expect(squeeze(frame(lost))).not.toContain(squeeze(WORDS.where)); // DW round 7: no earlier preview's "where"
    expect(squeeze(frame(lost)).includes(squeeze(WORDS.queue!.waiting))).toBe(combo.waiting); expect(squeeze(frame(lost))).not.toContain('notpublished'); expect(frame(lost)).not.toContain('Confirmed batch');
    await type(lost, ESC, () => !frame(lost).includes(windowTitle) && outcomes.every(line => squeeze(frame(lost)).includes(line)), 'closed: the summary names each returned outcome');
    expect(squeeze(frame(lost))).not.toContain(squeeze(WORDS.queue!.waiting)); expect(squeeze(transcript(lost))).not.toContain('notpublished'); expect(transcript(lost)).not.toContain('Delivery not done');
  }
});

/** A queued ticket of Attempt b#1 (DW round 8: newer than the previewed Attempt a#1). */
const ticket = (id: string, target: string) => targetQueueViewSchema.parse({ schemaVersion: 1, commandId: id, identity: { scopeId: 's', runId: 'r', taskId: 'task', attemptId: 'b', generation: 1, layoutRevision: 'l' },
  operation: 'delivery', target: { kind: 'git-ref', id: target }, display: { schemaVersion: 1, labelKey: 'queue.git.target', basisKey: 'queue.git.basis', versionKey: 'queue.git.version',
    prepareActionKey: 'queue.git.prepare' }, state: 'queued', outcome: null, revision: 0, observedAt: Date.now(), freshness: 'last-known', position: 1, nextAction: 'wait-service', responsibility: 'service', basis: null, verification: null, evidenceRefs: [] });
it('shows the re-attempt setting this preview read, on or off, in the window frame before the y that enqueues', async () => {
  for (const reattempt of [true, false]) {
    const h = harness(), originalPreview = h.port.preview, enqueued: string[] = [];
    h.port.preview = async target => ({ ...await originalPreview(target), queueTarget: 'refs/heads/integration', ...(reattempt ? { reattempt: true as const } : {}) });
    h.port.queue = { async reattempt() { return reattempt; }, async prepareCurrent(_target, id) { enqueued.push(id); throw new Error('queue-recorded'); }, async inspect() { return null; }, async confirm() { throw new Error('must-not-confirm'); } };
    // The ready preview (its file row), not the loading frame, is what the person reads before y.
    await admit(h); h.set(awaiting()); await until(() => frame(h).includes(windowTitle) && frame(h).includes('note.txt') && frame(h).includes('DECIDE-HINT'), 'delivery ready');
    expect(squeeze(frame(h))).toContain(squeeze(reattempt ? WORDS.previewReattempt : WORDS.previewNoReattempt));
    expect(squeeze(frame(h)).includes(squeeze(reattempt ? WORDS.previewNoReattempt : WORDS.previewReattempt))).toBe(false); expect(enqueued).toEqual([]);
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
  await type(lost, CTRL_O, () => windowReady(lost), 'window focus'); await type(lost, 'y', () => frame(lost).includes('RESPONSE-LOST'), 'response lost');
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
  // The re-prepare key is offered next to closing, never instead of it (keys show once the window holds the keyboard). That refusal is a question: only y prepares, r reads again (REV-360).
  await press(h, CTRL_O); expect(frame(h)).toContain(WORDS.queue!.reprepare); expect(frame(h)).toContain(WORDS.failedHints);
  expect(squeeze(frame(h))).toContain(squeeze(WORDS.queue!.reprepareAsk)); await press(h, 'r'); await press(h, '\u0019'); await until(() => frame(h).includes('base advanced'), 'read again'); expect(queued).toEqual([]); await press(h, 'y'); await until(() => frame(h).includes('adapter unavailable'), 'queue preparation refusal');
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
  await type(first, CTRL_O, () => frame(first).includes(WORDS.queue!.reprepare), 'window focus'); await type(first, 'y', () => ids.length === 1 && frame(first).includes('request capacity'), 'refused BUSY');
  expect(unknownShown(first)).toBe(false);
  await type(first, ESC, () => transcript(first).includes('Delivery not done'), 'not done');
  await type(first, '/deliver\r', () => frame(first).includes(WORDS.queue!.reprepare), 'reopened'); await type(first, 'y', () => ids.length === 2, 'a new enqueue');
  expect(ids[1]).not.toBe(ids[0]);
  // DW round 8: a refused check's patch sent by y stays, once the reply is lost, the worker's earlier patch of its Attempt (never "nothing was written") across a reopen; the ticket its repeat returns (Attempt b#1), refused at confirmation, still shows it with both Attempts named, its diff and no no-write default.
  const patched = harness({ failPreview: { code: 'PATCH_BASE_ADVANCED', message: 'base advanced' } }), sends: string[] = [];
  patched.port.queue = { async reattempt() { return false; }, async prepareCurrent(_target, command, send) { const request = send?.request ?? { identity, target: 'refs/heads/integration', reattempt: false };
    send?.sent?.(request); sends.push(command); if (sends.length === 1) throw Object.assign(new Error('REPLY-LOST'), { code: 'LOCAL_RUNTIME_UNAVAILABLE' });
    return { ...ticket(command, request.target), state: 'awaiting-confirmation', nextAction: 'confirm-batch' }; }, async inspect() { return null; }, async confirm() { throw ErrorRegistry.createError('DELIVERY_INTERACTIVE_REQUIRED'); } };
  const patchKept = () => { for (const shown of ["The worker's earlier patch for Attempt a#1 (read-only, not read again): 1 file(s), +1 / -1", 'src.js']) expect(squeeze(frame(patched))).toContain(squeeze(shown));
    expect(squeeze(frame(patched))).not.toContain(squeeze('nothing was written')); };
  await admit(patched); patched.set(awaiting()); await until(() => frame(patched).includes('What the worker changed'), 'refused check with its patch');
  await type(patched, CTRL_O, () => windowReady(patched), 'window focus'); for (const shown of [WORDS.queue!.reprepareAsk, WORDS.queue!.reprepare]) expect(squeeze(frame(patched))).toContain(squeeze(shown)); await type(patched, 'y', () => frame(patched).includes('REPLY-LOST') && unknownShown(patched), 'enqueue reply lost'); patchKept();
  await type(patched, ESC, () => !frame(patched).includes(windowTitle), 'closed, held'); await type(patched, '/deliver\r', () => frame(patched).includes(WORDS.heldHints), 'its own step'); patchKept();
  await type(patched, 'y', () => frame(patched).includes(WORDS.queue!.hints), 'the repeat returns its ticket');
  await type(patched, 'y', () => frame(patched).includes(WORDS.next['DELIVERY_INTERACTIVE_REQUIRED']!.slice(0, 40)), 'confirmation refused'); patchKept();
  expect(squeeze(frame(patched))).toContain(squeeze('This command is for Attempt b#1; the evidence shown here is from Attempt a#1.')); expect(squeeze(frame(patched))).not.toContain(squeeze(WORDS.nextDefault));
  await type(patched, '\r', () => frame(patched).includes('+WORKER LINE'), 'its diff opens'); expect(sends).toEqual([sends[0], sends[0]]);
});

it('a refused preview asks before it prepares: r only reads again, y sends; the re-attempt line stands before that y, and that enqueue carries the intent; at 0 neither (real port)', async () => {
  for (const reattempts of [1, 0]) {
    const h = harness(), real = realQueuePort({ reattempts }, true);
    h.port.preview = real.subject.preview; h.port.queue = real.subject.queue!;
    await admit(h); h.set(awaiting()); await until(() => frame(h).includes('base advanced'), 'typed base refusal');
    await press(h, CTRL_O); expect(frame(h)).toContain(WORDS.queue!.reprepare);
    expect(squeeze(frame(h)).includes(squeeze(WORDS.reattempt))).toBe(reattempts > 0); expect(real.enqueued).toEqual([]);
    await press(h, 'r'); await until(() => frame(h).includes('base advanced'), 'read again'); await settle(); expect(real.enqueued).toEqual([]); await press(h, 'y'); await until(() => frame(h).includes('queue-recorded'), 'enqueue reached');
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
  await press(h, 'r'); await press(h, 'y'); expect(frame(h)).toContain('base advanced'); expect(squeeze(frame(h))).not.toContain(squeeze(WORDS.queue!.reprepareAsk)); expect(h.calls).not.toContain('prepare');
  // DW round 2: while a delivery command is held (a late error left its record open), r never starts a queue ticket, even where a queue target and a re-preparable refusal would offer one: it reads that command's record again (still open, still held).
  const heldOptions: PortOptions = { failAfterPublish: { code: 'LEDGER_UNAVAILABLE', message: 'FINISH-FAILED' } }, held = harness(heldOptions), tickets: string[] = [];
  held.port.queue = { async reattempt() { return false; }, async prepareCurrent(_target, id) { tickets.push(id); throw new Error('must-not-enqueue'); }, async inspect() { return null; },
    async confirm() { throw new Error('must-not-confirm'); } };
  await admit(held); held.set(awaiting()); await until(() => frame(held).includes(windowTitle) && frame(held).includes('DECIDE-HINT'), 'window ready');
  await type(held, CTRL_O, () => windowReady(held), 'window focus'); await type(held, 'y', () => frame(held).includes('FINISH-FAILED'), 'late failure');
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
    const subject = terminalDeliveryPort(root, { askDelivery: unpermittedAsk, ...handlers } as never, { env: homeEnv(join(root, 'home')) })!;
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
    await press(h, CTRL_O);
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
  it('a 9-row full window: only an unanswered question says "too short, it keeps waiting"; a running, failed, held or delivered one keeps its own rows', async () => {
    const PGDN = '\u001b[6~', HOME = '\u001b[H', END = '\u001b[F', waits = squeeze('The result keeps waiting'), many = Array.from({ length: 25 }, (_, index) => ({ ...diffs[0]!, path: `file-${index}.txt` }));
    const screen = (h: Harness) => squeeze(frame(h)), shows = (h: Harness, words: string) => () => screen(h).includes(squeeze(words));
    // Each step is awaited by the card's position row (first, last, total; none when all fits); a yes counts once the end is on screen.
    const position = (h: Harness) => /rows(\d+)–(\d+)of(\d+)/u.exec(screen(h));
    const atEnd = (h: Harness) => { const at = position(h); return !at || at[2] === at[3]; };
    const resize = async (h: Harness, rows: number, done: () => boolean, label: string) => { Object.assign(h.view.stdout, { rows }); h.view.stdout.emit('resize'); await until(done, label); };
    const readAll = async (h: Harness) => { await type(h, HOME, () => (position(h)?.[1] ?? '1') === '1', 'first page'); let seen = screen(h); expect(seen).not.toContain(waits);
      while (!atEnd(h)) { const from = position(h)![1]; await type(h, PGDN, () => position(h)?.[1] !== from, 'next page'); expect(screen(h)).not.toContain(waits); seen += screen(h); }
      return seen; };
    const send = async (h: Harness, done: () => boolean, label: string) => { await type(h, END, () => atEnd(h), 'end of card'); await settle(); await type(h, 'y', done, label); };
    // Not answered: it waits. The person's yes went out and nothing came back yet: it does not.
    const running = await ready({ diffs: many, fullscreen: true, rows: 24 }); let started = false;
    running.port.deliver = () => { started = true; return new Promise(() => {}); };
    await resize(running, 9, () => screen(running).includes(waits), 'waits'); await resize(running, 24, shows(running, WORDS.hints), 'card again');
    await send(running, () => started && shows(running, WORDS.working)(), 'sent'); await resize(running, 9, () => position(running) !== null, 'short again'); expect(await readAll(running)).toContain(squeeze(WORDS.working));
    // The effect may have happened: the failed step and the reopened step of the held command both show that, whatever the height.
    const held = await ready({ diffs: many, fullscreen: true, rows: 24, failAfterPublish: { code: 'LEDGER_UNAVAILABLE', message: 'FINISH-FAILED' } });
    await send(held, shows(held, fillTemplate(WORDS.heldTitle!, { title: windowTitle })), 'late failure shown'); await resize(held, 9, () => position(held) !== null, 'short');
    const failed = await readAll(held); expect(failed).toContain('FINISH-FAILED'); expect(failed).toContain(squeeze('is not known yet'));
    await type(held, ESC, () => !frame(held).includes(windowTitle), 'closed'); await type(held, '/deliver\r', () => Number(position(held)?.[3]) > many.length, 'reopened card read'); expect(await readAll(held)).toContain(squeeze('is not known yet'));
    // Delivered, the branch step open: the text names the delivery as done and only that step as waiting.
    const branch = await ready({ diffs: many, fullscreen: true, rows: 24, targets: ['refs/heads/main', 'refs/heads/release'] });
    await send(branch, () => frame(branch).includes('refs/heads/release') && branch.calls.includes('publish'), 'delivered'); await resize(branch, 9, shows(branch, 'The result is delivered; only the branch step waits'), 'branch step'); expect(screen(branch)).not.toContain(waits);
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
    await type(held, 'y', () => frame(held).includes('FINISH-FAILED'), 'late failure'); await type(held, ESC, () => !frame(held).includes(windowTitle), 'closed'); await type(held, '/deliver\r', () => frame(held).includes(windowTitle) && unknownShown(held), 'reopened on the held command');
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
    await type(stale, '\r', () => frame(stale).includes('one.txt (1/3)'), 'diff'); await type(stale, ESC, () => frame(stale).includes(WORDS.diffListHints), 'list'); await press(stale, 'y');
    await until(() => frame(stale).includes('ERR:The delivery base changed.'), 'typed stale refusal'); expect(frame(stale)).toContain(WORDS.next['PATCH_BASE_ADVANCED']!.slice(0, 40));
    expect(stale.calls).not.toContain('publish');
    const denied = harness({ diffs }); denied.port.preview = async () => { throw Object.assign(new Error('access denied'), { code: 'POLICY_DENIED' }); };
    await admit(denied); denied.set(awaiting()); await until(() => frame(denied).includes('access denied'), 'typed denial');
    expect(frame(denied)).toContain(WORDS.next['POLICY_DENIED']!.slice(0, 40)); expect(frame(denied)).not.toContain('old-one');
    await press(denied, CTRL_O); await press(denied, '\r'); expect(frame(denied)).not.toContain('old-one');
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

const armedCard = async (h: Harness, card: string) => { await until(() => squeeze(frame(h)).includes(squeeze(card)) && windowReady(h), `${card} armed`); await settle(); expect(h.view.quickEscape(), `${card}: an arrow key cut after its ESC`).toBe(false); };
/** Answers the delivery card of a permission transition yes, on the test's key clock; the permission question (`PERMISSION`) follows. */
async function deliverYes(h: Harness, clock: ReturnType<typeof keyClock>) { await admit(h); h.set(awaiting()); await until(() => frame(h).includes('1 file changed'), 'delivery preview');
  h.view.stdin.write(CTRL_O); await armedCard(h, '1 file changed'); clock.advance(DECISION_ARM_DEFAULT); await press(h, 'y'); }
const PERMISSION = 'Others can write to this folder';
it.skipIf(process.platform === 'win32' || !process.getuid)('D1 transition NEGATIVE: separately read held y keys cannot answer the new permission question', async () => {
  const fixture = permissionTransition(), { h } = fixture, clock = keyClock();
  try {
    await deliverYes(h, clock); await armedCard(h, PERMISSION);
    clock.advance(500); await press(h, 'y', 90); expect(fixture.mode()).toBe(0o775);
    clock.advance(90); await type(h, 'y', () => frame(h).includes('Too quick: wait a moment'), 'the held key is told');
    for (let repeat = 0; repeat < 2; repeat++) { clock.advance(30); await press(h, 'y', 30); }
    expect(fixture.mode()).toBe(0o775); expect(frame(h)).toContain('Too quick: wait a moment');
    // A new wait starts with each key inside it; no paste/burst is involved.
    for (let repeat = 0; repeat < 3; repeat++) { clock.advance(DECISION_ARM_DEFAULT / 4); await press(h, 'y', DECISION_ARM_DEFAULT / 4); }
    await armedCard(h, PERMISSION);
    expect(fixture.mode()).toBe(0o775); expect(h.calls).not.toContain('publish');
    expect(frame(h)).toContain('Others can write to this folder');
    await press(h, ESC); await until(() => frame(h).includes('You chose to leave'), 'permission declined');
    expect(fixture.mode()).toBe(0o775);
  } finally { clock.restore(); await fixture.close(); }
});

it.skipIf(process.platform === 'win32' || !process.getuid)('D1 transition POSITIVE: a fresh y after quiet narrows the pinned root and delivery proceeds once', async () => {
  const fixture = permissionTransition(), { h } = fixture, clock = keyClock();
  try {
    await deliverYes(h, clock); await until(() => frame(h).includes(PERMISSION), 'permission card');
    await press(h, 'y'); // carried-over single key, too soon after the delivery yes
    expect(fixture.mode()).toBe(0o775); expect(h.calls).not.toContain('publish');
    await armedCard(h, PERMISSION); clock.advance(DECISION_REPEAT_MS + 60); await press(h, 'y');
    await until(() => frame(h).includes('Written into your files'), 'delivery after fresh permission answer');
    expect(fixture.mode()).toBe(0o755); expect(h.calls.filter(call => call === 'publish')).toHaveLength(1);
    await press(h, 'y'); await press(h, '\r');
    expect(h.calls.filter(call => call === 'publish')).toHaveLength(1);
  } finally { clock.restore(); await fixture.close(); }
});

it.skipIf(process.platform === 'win32' || !process.getuid)('D1 delayed adoption question rejects an old separate-read y and accepts a fresh y after its own quiet period', async () => {
  const fixture = permissionTransition(false), { h } = fixture, deliver = h.port.deliver, clock = keyClock();
  let finishWork!: () => void;
  const work = new Promise<void>(resolve => { finishWork = resolve; });
  h.port.deliver = async (...args) => { const outcome = await deliver(...args); await work; return outcome; };
  try {
    await deliverYes(h, clock); await armedCard(h, PERMISSION); clock.advance(DECISION_REPEAT_MS + 60); await press(h, 'y');
    await until(() => h.calls.includes('publish'), 'permission answered and delivery still working');
    expect(fixture.mode()).toBe(0o755);
    // No input while the asynchronous work outlasts the previous question's quiet period.
    clock.advance(DECISION_ARM_DEFAULT + 60); finishWork();
    await until(() => frame(h).includes('› refs/heads/main'), 'new adoption question');
    await press(h, 'y'); // first separate-read repeat carried from the permission answer
    expect(h.adoptions).toEqual([]); expect(h.calls).not.toContain('adopt:refs/heads/main');
    expect(frame(h)).toContain('› refs/heads/main');
    await armedCard(h, '› refs/heads/main'); clock.advance(DECISION_REPEAT_MS + 60); await press(h, 'y');
    await until(() => h.calls.includes('adopt:refs/heads/main'), 'fresh adoption answer');
    expect(h.adoptions).toHaveLength(1);
  } finally { finishWork(); clock.restore(); await fixture.close(); }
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
    await admit(h); h.set(awaiting()); await until(() => frame(h).includes('1 file changed'), 'delivery preview');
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
