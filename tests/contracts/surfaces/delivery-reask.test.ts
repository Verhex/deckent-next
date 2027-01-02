import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { targetQueueViewSchema, type RunView } from '#engine/index.js';
import { clearConfigCache, ErrorRegistry } from '#platform/index.js';
import { deliverTask } from '#surfaces/core/cli-task/index.js';
import { awaitingDeliveryTargets, terminalDeliveryPort } from '#surfaces/core/delivery-port/index.js';
import { DECISION_ARM_DEFAULT, DECISION_REPEAT_MS } from '#surfaces/core/terminal-window/index.js';
import { deliveryWindowLabels, workSurfaceLabels } from '#surfaces/core/work-labels/index.js';
import { unpermittedAsk } from '../support/delivery-ask.js';
import { awaiting } from '../support/delivery-window-runs.js';
import { homeEnv } from '../support/host-platform.js';
import { SLASH_WINDOW_TEST_LABELS } from '../support/slash-window-labels.js';
import { mountWorkline, settle, until, WORKLINE_TEST_LABELS } from '../support/workline-harness.js';

// The person's own ticket over the terminal's real delivery port. As in the service, the preparation of a ticket leaves its integration receipt in the Run view, so what
// the window read before the ticket is no longer the current selection (walk f31d6a2).
const roots: string[] = [], REF = 'refs/heads/integration', bare = (text: string) => text.replace(/[│┃\s]+/gu, '');
afterEach(() => { clearConfigCache(); for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
type Change = Readonly<{ conflict?: boolean; armMs?: number; lang?: 'en' | 'tr'; runsAgain?: () => Promise<boolean>; reattempts?: number; heartbeatMs?: number }>;
async function terminal(change: Change = {}) {
  const root = mkdtempSync(join(tmpdir(), 'deckent-reask-')); roots.push(root); mkdirSync(join(root, '.deckent'));
  writeFileSync(join(root, '.deckent', 'config.json'), JSON.stringify({ targetQueue: { reattempts: change.reattempts ?? 1 }, execution: { docker: { executable: 'docker', imageId: `sha256:${'a'.repeat(64)}`, memoryBytes: 2147483648, pids: 128, cpus: 2,
    logMaxSizeKiB: 1024, logMaxFiles: 2, tmpBytes: 1048576, deadlineMs: 60000, controlTimeoutMs: 5000, outputBytes: 65536 }, git: { gitExecutable: 'git', timeoutMs: 5000 }, adoption: { targets: [REF] },
  workTargets: { schemaVersion: 1, targets: [{ id: 'app', kind: 'git', path: join(root, 'target'), baseRef: REF }] } } }));
  const identity = { scopeId: 's', runId: 'r', taskId: 'task', attemptId: 'a', layoutRevision: 'l', generation: 1 }, lang = change.lang ?? 'en';
  const state = { run: awaiting(), refused: false, ticket: { state: 'verifying', nextAction: 'wait-service' } as Record<string, unknown> }, made: string[] = [], confirmed: string[] = [];
  /** The queue prepared a candidate of this part. */
  const candidate = (commandId: string) => { const task = state.run.tasks[0]!; state.run = { ...state.run, tasks: [{ ...task, resultBrief: { ...task.resultBrief!, runDelivery: { state: 'integrated', commandId, commit: null, receipts: [{ state: 'integrated', commandId, commit: null }] } } }] } as RunView; };
  const view = (commandId: string) => targetQueueViewSchema.parse({ schemaVersion: 1, commandId, identity, operation: 'delivery', target: { kind: 'git-ref', id: REF },
    display: { schemaVersion: 1, labelKey: 'queue.git.target', basisKey: 'queue.git.basis', versionKey: 'queue.git.version', prepareActionKey: 'queue.git.prepare' }, outcome: null, revision: 0, observedAt: 0, freshness: 'last-known', position: 1, responsibility: 'service', basis: null, verification: null, evidenceRefs: [], ...state.ticket });
  const port = terminalDeliveryPort(root, { askDelivery: unpermittedAsk, inspectRun: async () => ({ run: state.run }), inspectInventory: async () => ({ schemaVersion: 1, layout: {}, page: { entries: [{ identity }], nextAfter: null } }),
    previewWorkspacePatch: async () => ({ patch: { changes: [{ path: 'note.txt', before: null, after: { text: 'after\n' } }], baseCommit: 'b'.repeat(40) } }),
    checkWorkspaceIntegration: async () => { if (change.conflict) throw ErrorRegistry.createError('PATCH_CONFLICT'); if (state.refused) throw ErrorRegistry.createError('PATCH_BASE_ADVANCED'); return { observation: { source: 'SRC', head: 'b'.repeat(40) }, proposal: 'PROP', scope: { status: 'in-scope' } }; },
    prepareWorkspaceIntegration: async () => { throw new Error('must-not-prepare'); }, renderUnifiedDiff: () => '--- a\n+++ b\n@@ -0,0 +1 @@\n+after\n', interactiveDelivery: () => ({ assertAvailable: async () => {}, readDelivery: async () => { throw new Error('no direct send'); } }),
    ...(change.runsAgain ? { workRunsAgain: change.runsAgain } : {}),
    deliveryQueue: { async enqueueTargetQueue(input: { commandId: string }) { made.push(input.commandId); candidate(`candidate-${made.length}`); return view(input.commandId); }, inspectTargetQueue: async (input: { commandId: string }) => ({ schemaVersion: 1, record: view(input.commandId) }), listTargetQueue: async () => ({ schemaVersion: 1, records: [] }) },
    confirmDeliveryQueue: async (input: { commandId: string }) => { confirmed.push(input.commandId); throw new Error('unused'); } } as never, { env: homeEnv(join(root, 'home')) })!;
  const labels = { ...WORKLINE_TEST_LABELS, windows: SLASH_WINDOW_TEST_LABELS, work: workSurfaceLabels(lang), delivery: deliveryWindowLabels(lang) };
  const ledger = { scopeId: 's', workerHeartbeatMs: change.heartbeatMs ?? 25, listRunIds: async () => ['r'], inspectRun: async (id: string) => id === 'r' ? state.run : id === 'retry-job' ? awaiting(id) : null, listWorkers: async () => ({ schemaVersion: 1, scopeId: 's', sources: [] }), listApprovalPage: async () => ({ items: [], nextAfter: null }) };
  const shown = mountWorkline({ labels, ledger, pollMs: 25, maxTrackedRuns: 4, delivery: { port, confirmTimeoutMs: 60_000 }, decisionArmMs: change.armMs ?? 0 } as never, 160, { rows: 48 });
  const has = (text: string) => bare(shown.stdout.frame).includes(bare(text)), sees = (text: string) => until(() => has(text), text), press = async (key: string) => { await settle(40 + (change.armMs ?? 0)); shown.stdin.write(key); };
  return { ...shown, port, state, made, confirmed, candidate, view, has, sees, press, open: () => press('/deliver\r') };
}
const PREPARE = 'y prepare a queue ticket', ASK = 'Prepare a new queue ticket on the current base?', CONFLICT = ErrorRegistry.get('RUN_STORE_CONFLICT', 'en')!.message.slice(0, 30);
const stopped = (reason: string) => ({ state: 'parked', nextAction: 'prepare-current', responsibility: 'human', reason, position: null });

it('a service wait releases the input and a later delivery is announced once without a window', async () => {
  const shown = await terminal(); try {
    await shown.open(); await shown.sees(PREPARE); await shown.press('y'); await shown.sees('Verifying candidate');
    expect(shown.stdout.frame).not.toMatch(/refresh queue|Delivery · ORDER-TASK/u);
    await shown.press('draft'); await shown.sees('> draft');
    shown.state.ticket = { state: 'settled', outcome: 'adopted', nextAction: 'inspect-receipt' };
    await shown.sees('Delivered: ORDER-TASK'); await settle(100);
    expect(shown.stdout.frame.split('Delivered: ORDER-TASK')).toHaveLength(2);
    expect(shown.has('> draft')).toBe(true); expect(shown.has('refresh queue')).toBe(false);
  } finally { shown.instance.unmount(); }
});
it.each(['QUEUE_BASE_MOVED', 'QUEUE_DEADLINE_PASSED', 'QUEUE_AHEAD_REMOVED', 'QUEUE_VERIFICATION_TIMED_OUT'])('Reopening a ticket stopped by %s opens the current preview; only a new yes makes a new ticket', async reason => {
  const shown = await terminal(); try {
    await shown.open(); await shown.sees(PREPARE); await shown.press('y'); await shown.sees('Verifying candidate'); expect(shown.made).toHaveLength(1);
    shown.state.ticket = stopped(reason); await shown.open(); await until(() => shown.has(PREPARE) || shown.has(CONFLICT), 'a new preview'); expect(shown.has(CONFLICT)).toBe(false); await settle(80); expect(shown.made).toHaveLength(1);
    shown.state.ticket = { state: 'queued', nextAction: 'wait-service' }; await shown.press('y'); await until(() => shown.made.length === 2, 'the new ticket'); expect(shown.made[1]).not.toBe(shown.made[0]);
  } finally { shown.instance.unmount(); }
});
it('r on a refused preview reads the current selection again, and a yes given to an older card is still refused', async () => {
  const shown = await terminal(); try {
    await shown.open(); await shown.sees(PREPARE); await shown.press('y'); await shown.sees('Verifying candidate');
    shown.state.ticket = stopped('QUEUE_BASE_MOVED'); shown.state.refused = true; await shown.open(); await until(() => shown.has(ASK) || shown.has(CONFLICT), 'an answer to r'); expect(shown.has(ASK)).toBe(true);
    shown.candidate('candidate-of-another-terminal'); shown.state.refused = false; await shown.press('r'); await until(() => shown.has(PREPARE) || shown.has(CONFLICT), 'the current preview'); expect(shown.has(CONFLICT)).toBe(false);
    shown.candidate('candidate-after-this-card'); await shown.press('y'); await shown.sees(CONFLICT); expect(shown.made).toHaveLength(1);
  } finally { shown.instance.unmount(); }
});
it('the current selection is read with the same bounds as the check: nothing to deliver, set aside or an unusable receipt is refused', async () => {
  const shown = await terminal(); try {
    const old = awaitingDeliveryTargets([shown.state.run], 'x')[0]!, first = shown.state.run; shown.candidate('c-1');
    expect(await shown.port.reselect!(old)).toMatchObject({ key: old.key, title: old.title, candidateCommandId: 'c-1' });
    const brief = (over: object) => { const task = first.tasks[0]!; shown.state.run = { ...first, tasks: [{ ...task, resultBrief: { ...task.resultBrief!, ...over } }] } as RunView; };
    for (const over of [{ deliveryOutlook: 'none' }, { setAside: true }, { runDelivery: { state: 'integrated', commandId: 'open-\u0085c', commit: null } }]) { brief(over); await expect(shown.port.reselect!(old)).rejects.toMatchObject({ code: 'RUN_STORE_CONFLICT' }); }
  } finally { shown.instance.unmount(); }
});
it('the ticket opens behind the draft, which keeps both y keys until Ctrl+O', async () => {
  const shown = await terminal({ armMs: DECISION_ARM_DEFAULT }); try {
    await shown.open(); await shown.sees(PREPARE); await shown.press('y'); await shown.sees('Verifying candidate'); await shown.press('y'); await settle(80); expect(shown.confirmed).toEqual([]);
    shown.state.ticket = { state: 'awaiting-confirmation', nextAction: 'confirm-batch' }; await shown.sees('Awaiting your approval'); shown.stdin.write('y'); await settle(80); expect(shown.confirmed).toEqual([]);
    await shown.sees('> yy'); await shown.sees('Awaiting human confirmation'); await shown.press('\u000f'); await shown.sees('r: refresh queue');
    await settle(DECISION_REPEAT_MS); await shown.press('y'); await until(() => shown.confirmed.length === 1, 'the exact card of a new yes');
  } finally { shown.instance.unmount(); }
});
it.each([['/qqqqzzzz ', SLASH_WINDOW_TEST_LABELS.unknown.all], ['/tasks', workSurfaceLabels('en').live!.tasksTitle]])('a ticket ready behind %s leaves that window in place and opens without taking input', async (command, title) => {
  const shown = await terminal(); try {
    await shown.open(); await shown.sees(PREPARE); await shown.press('y'); await shown.sees('Verifying candidate');
    await shown.press(command + '\r'); await shown.sees(title);
    shown.state.ticket = { state: 'awaiting-confirmation', nextAction: 'confirm-batch' }; await shown.sees('Awaiting your approval');
    expect(shown.has(title)).toBe(true);
    await shown.press('\u001b'); await shown.sees('Awaiting human confirmation');
    await shown.press('y'); await shown.sees('> y'); expect(shown.confirmed).toEqual([]);
  } finally { shown.instance.unmount(); }
});
it.each(['requeue', 'retry'])('follows the part to its new ticket without a permit watch or a second answer (%s)', async how => {
  const shown = await terminal(); try {
    shown.state.ticket = how === 'requeue' ? { state: 'parked', nextAction: 'wait-service', reason: 'QUEUE_BASE_MOVED', position: null,
      delegation: { grantedBy: { id: 'h', issuer: 'os', subject: '1' }, runId: 'r', requeues: 0 } }
      : { state: 'settled', outcome: 'conflict-needs-reattempt', nextAction: 'wait-service', reason: 'PATCH_BASE_ADVANCED',
      reattempt: { state: 'running', runId: 'retry-job', count: 1, bound: 1, cause: 'PATCH_BASE_ADVANCED' } };
    await shown.open(); await shown.sees(PREPARE); await shown.press('y'); await shown.sees('The service is retrying');
    const old = shown.view(shown.made[0]!), runId = how === 'retry' ? 'retry-job' : 'r';
    const next = targetQueueViewSchema.parse({ ...old, commandId: 'successor', identity: { ...old.identity, runId }, reattempt: undefined,
      state: 'awaiting-confirmation', outcome: null, nextAction: 'confirm-batch', responsibility: 'human', reason: null, position: 1 });
    await shown.press('draft');
    let delivered = false;
    if (how === 'retry') {
      shown.state.ticket.reattempt = { ...old.reattempt, state: 'enqueued', commandId: next.commandId };
      Object.assign(shown.port.queue!, { inspect: async (_scope: string, id: string) => id !== next.commandId ? shown.view(id)
        : delivered ? { ...next, state: 'settled', outcome: 'adopted', nextAction: 'inspect-receipt' } : next });
    } else shown.state.run = { ...shown.state.run, targetQueue: { truncated: false, records: [old, next, { ...next, commandId: 'other', identity: { ...next.identity, taskId: 'other' } }] } };
    await shown.sees('Awaiting your approval'); await settle(100);
    expect(shown.stdout.frame).not.toMatch(/new attempt|new candidate/u);
    expect(shown.has('Confirm exact batch')).toBe(how === 'retry');
    expect(shown.stdout.frame.split('Awaiting your approval')).toHaveLength(2);
    expect(shown.has('ORDER-TASK · awaiting delivery')).toBe(true);
    expect(shown.has('> draft')).toBe(true);
    if (how === 'requeue') Object.assign(shown.port.queue!, { inspect: async (_scope: string, id: string) => id === 'successor' ? next : old });
    else expect(shown.has('retry-job')).toBe(true);
    if (how === 'retry') {
      await shown.sees('successor'); await shown.press('y'); await shown.sees('> drafty'); await shown.press('\u000f');
    } else { await shown.press('\u0015'); await shown.open(); await shown.sees('successor'); }
    if (how === 'retry') {
      expect(shown.has('Run retry-job · Task task')).toBe(true);
      await shown.press('\u001b'); await shown.sees('waits for your answer');
      await settle(150); expect(shown.has('Awaiting human confirmation')).toBe(false);
      await shown.press('\u0014'); await shown.press('\r'); await shown.sees('successor');
      expect(shown.has('Run retry-job · Task task')).toBe(true);
      await shown.press('\u001b'); await until(() => !shown.has('refresh queue'), 'ticket closed');
      delivered = true;
      await shown.sees('Delivered: ORDER-TASK'); await settle(100);
      expect(shown.stdout.frame.split('Delivered: ORDER-TASK')).toHaveLength(2);
      expect(shown.has('ORDER-TASK · awaiting delivery')).toBe(false);
    }
    expect(shown.made).toHaveLength(1); expect(shown.confirmed).toEqual([]);
  } finally { shown.instance.unmount(); }
});
it.each([['refused', 'The service declined the retry'], ['failed', 'The retry failed'], ['exhausted', 'No retries left'],
  ['cycle', 'could not verify the next ticket'], ['mismatch', 'could not verify the next ticket']] as const)('stops following a retry on %s', async (state, message) => {
  const shown = await terminal(); try {
    await shown.open(); await shown.sees(PREPARE); await shown.press('y'); await shown.sees('Verifying candidate');
    const original = shown.made[0]!, reads: string[] = [];
    const conflict = { state: 'settled', outcome: 'conflict-needs-reattempt', reason: 'PATCH_BASE_ADVANCED', nextAction: 'wait-service' };
    const link = { state: 'enqueued', count: 1, bound: 2, cause: 'PATCH_BASE_ADVANCED', runId: 'retry-job', commandId: 'second' };
    shown.state.ticket = { ...conflict, reattempt: state === 'cycle' || state === 'mismatch' ? link : { state, count: 1, bound: 1, cause: link.cause } };
    Object.assign(shown.port.queue!, { inspect: async (_scope: string, id: string) => {
      reads.push(id);
      const view = shown.view(id);
      return id === original ? view : { ...view, identity: { ...view.identity, runId: link.runId, scopeId: state === 'mismatch' ? 'other' : 's' },
        reattempt: { ...link, count: 2, runId: 'r', commandId: original } };
    } });
    await shown.sees(message); const count = reads.length; await settle(120);
    expect(reads).toHaveLength(count);
    expect(shown.confirmed).toEqual([]); expect(shown.has('Delivered:')).toBe(false);
  } finally { shown.instance.unmount(); }
});
// Review REV-362, P2: the two readers of one ticket.
it('while a reopened ticket is being read there are no background reads', async () => {
  const shown = await terminal({ heartbeatMs: 300 }); try {
    await shown.open(); await shown.sees(PREPARE); await shown.press('y'); await shown.sees('Verifying candidate');
    const queue = shown.port.queue!, { inspect } = queue; let reads = 0, hold = false, release = () => {}; const held = new Promise<void>(resolve => { release = resolve; });
    Object.assign(queue, { inspect: async (...args: Parameters<typeof inspect>) => { reads++; const view = await inspect(...args); if (hold) await held; return view; } });
    await until(() => reads === 1, 'a read of its own'); hold = true; await shown.open(); await until(() => reads === 2, 'the read on reopen'); await settle(700); expect(reads).toBe(2);
    hold = false; release(); await until(() => reads > 2, 'its own reads again');
  } finally { shown.instance.unmount(); }
});
it('a next step that changes under the same state and revision is drawn too', async () => {
  const shown = await terminal(), parked = { state: 'parked', reason: 'QUEUE_BASE_MOVED', position: null }; try {
    await shown.open(); await shown.sees(PREPARE); await shown.press('y'); await shown.sees('Verifying candidate');
    shown.state.ticket = { ...parked, nextAction: 'wait-service' }; await settle(100); expect(shown.has('Re-prepare on current base')).toBe(false);
    shown.state.ticket = stopped('QUEUE_BASE_MOVED'); await shown.sees('Re-prepare on current base'); expect(shown.made).toHaveLength(1);
  } finally { shown.instance.unmount(); }
});
it.each([['en', 'does not run this work again', 'Prepare a new queue ticket'], ['tr', 'bu işi yeniden çalıştırmaz', 'yeni kuyruk bileti hazırlansın mı']] as const)('a change to the same file under a worker that is not run again says so and offers /do, not a ticket that ends the same way (%s)', async (lang, text, ask) => {
  const shown = await terminal({ lang, runsAgain: async () => false }); try {
    shown.state.refused = true; await shown.open(); await shown.sees(text); expect(shown.has('/do')).toBe(true); expect(shown.has(ask)).toBe(false); expect(shown.has(deliveryWindowLabels(lang).reattempt)).toBe(false);
    await shown.press('r'); await shown.sees('/do ORDER-TASK'); expect(shown.made).toEqual([]);
  } finally { shown.instance.unmount(); }
});
it('a y on that screen prepares nothing', async () => {
  const shown = await terminal({ runsAgain: async () => false }); try { shown.state.refused = true; await shown.open(); await shown.sees('does not run this work again'); await shown.press('y'); await settle(80); expect(shown.made).toEqual([]); expect(shown.has('does not run this work again')).toBe(true); } finally { shown.instance.unmount(); }
});
it.each([['the worker runs again', { runsAgain: async () => true }, true], ['this cannot be read', { runsAgain: async () => { throw new Error('away'); } }, true], ['the setting is off', { runsAgain: async () => true, reattempts: 0 }, false]] as const)('the same conflict when %s', async (_how, change, asks) => {
  const shown = await terminal(change); try { shown.state.refused = true; await shown.open(); await shown.sees(asks ? ASK : 'does not run this work again'); expect(shown.has(ASK)).toBe(asks); } finally { shown.instance.unmount(); }
});
it.each([[false, false], [true, true]] as const)('deckent task deliver on the same conflict: run again %j, asks for a ticket %j', async (again, asks) => {
  const shown = await terminal({ runsAgain: async () => again }), said: string[] = [], cards: string[] = []; try {
    shown.state.refused = true; const target = awaitingDeliveryTargets([shown.state.run], 'x')[0]!;
    await deliverTask(shown.port, target, { locale: 'en', print: (text: string) => { said.push(text); }, ask: async (card: { title: string }) => { cards.push(card.title); return null; } } as never).catch((error: { code: string }) => { said.push(error.code); });
    expect(cards.some(title => title.includes('current base'))).toBe(asks); expect(said.join('\n').includes('does not run this work again')).toBe(!asks); expect(said.includes('PATCH_BASE_ADVANCED')).toBe(!asks); expect(shown.made).toEqual([]);
  } finally { shown.instance.unmount(); }
});

it('R2: task deliver asks again for the remaining files and reuses both command ids', async () => {
  const root = mkdtempSync(join(tmpdir(), 'deckent-resume-')); roots.push(root);
  const identity = { scopeId: 's', runId: 'r', taskId: 'b', attemptId: 'b1', layoutRevision: 'l', generation: 1 };
  const recovery = { ...identity, commandId: 'held' }, target = { key: 'b', title: 'B', ...identity, recovery };
  const base = 'b'.repeat(40), after = { text: 'B\n', digest: 'a'.repeat(64), mode: '100644' };
  const effective = { source: { adapter: { id: 'git', version: 2 } }, baseCommit: base, changes: [{ path: 'b.txt', before: null, after }] };
  const sent: unknown[] = [];
  const port = terminalDeliveryPort(root, { askDelivery: unpermittedAsk, inspectRun: async () => ({ run: awaiting() }),
    inspectInventory: async () => ({ page: { entries: [{ identity }], nextAfter: null } }),
    previewWorkspacePatch: async () => ({ binding: 'binding', patch: { ...effective, changes: [{ path: 'a.txt', before: null, after }, ...effective.changes] } }),
    checkWorkspaceIntegration: async () => ({ effective, observation: { source: 'SRC', head: base }, proposal: 'PROP', scope: { status: 'in-scope' } }),
    prepareWorkspaceIntegration: async () => { throw new Error('must-not-prepare'); }, renderUnifiedDiff: () => '--- a\n+++ b\n@@ -0,0 +1 @@\n+B\n',
    interactiveDelivery: (answer: (view: unknown) => Promise<string>) => ({ async assertAvailable() {}, async readDelivery() { throw new Error('fresh delivery'); },
      async reconcileDelivery() { return { state: 'remaining', candidateCommandId: 'original' }; },
      async deliver(_root: string, command: unknown) {
        expect(await answer({ operation: 'deliver-integration', ...identity, commandId: 'held', from: base, files: ['b.txt'],
          changes: [{ path: 'b.txt', before: null, after: after.digest }] })).toBe('yes');
        sent.push(command); return { plan: { ref: 'ref', commit: 'commit' }, application: 'working-tree' };
      } }) } as never, { env: homeEnv(join(root, 'home')) })!;
  for (const choice of ['no', 'yes']) {
    const cards: string[] = [];
    await deliverTask(port, target, { locale: 'en', print() {}, async ask(card) { cards.push(JSON.stringify(card)); return cards.length === 1 ? 'yes' : choice; } });
    expect(cards).toHaveLength(2);
    expect(cards[1]).toContain('b.txt'); expect(cards[1]).not.toContain('a.txt');
    expect(sent).toHaveLength(choice === 'no' ? 0 : 1);
  }
  expect(sent[0]).toMatchObject({ identity, commandId: 'held', integrationCommandId: 'original' });
});

it('R2b: task deliver gives a way out of a file conflict in both languages', async () => {
  for (const locale of ['en', 'tr'] as const) {
    const message = ErrorRegistry.createError('PATCH_CONFLICT', { locale }).message;
    const shown = await terminal({ conflict: true, lang: locale });
    try {
      const target = awaitingDeliveryTargets([shown.state.run], 'x')[0]!, cards: string[] = [];
      await expect(deliverTask(shown.port, target, { locale, print() {}, async ask(card) {
        cards.push(card.body?.[0] ?? ''); return null;
      } })).rejects.toMatchObject({ code: 'PATCH_CONFLICT' });
      expect.soft(cards).toEqual([message]);
      expect(shown.made).toEqual([]);
    } finally { shown.instance.unmount(); }
    expect(message).toContain('/do');
    expect(message).toContain(locale === 'en' ? 'current files' : 'güncel dosyalar');
  }
});
