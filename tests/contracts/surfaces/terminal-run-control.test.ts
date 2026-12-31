import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRun, type RunSnapshot } from '#domain/index.js';
import { ErrorRegistry } from '#platform/index.js';
import { RunInspectionApplication, runLifecycleCommandSchema, type RunView } from '#engine/index.js';
import type { WorklineLedgerPorts } from '#surfaces/core/terminal-ledger/index.js';
import { workSurfaceLabels } from '#surfaces/core/work-labels/index.js';
import { createWorklineLedgerPorts } from '#surfaces/core/cli-terminal/index.js';
import { runControlActions, runRunsControl, type LocalExecution, type WorklinePanel } from '#surfaces/core/terminal-work/index.js';
import { execution, graph } from '../domain/acceptance-fixture.js';
import { unifiedDiff } from '../../../src/adapters/core/workspace-write/index.js';
import { exitTypedText, mountWorkline, settle, until, WORKLINE_TEST_LABELS } from '../support/workline-harness.js';

// Y1 (owner 2026-10-14): the Runs window's hold / resume / close keys. Each key opens a y/N card; only a single typed y sends the command to
// the same lifecycle application as `deckent run hold|resume|close`, which authorizes it and checks the Run's state at the shown revision.
const EN = workSurfaceLabels('en'), TR = workSurfaceLabels('tr'), ESC = '\u001b', CTRL_O = '\u000f', CTRL_Y = '\u0019', DOWN = '\u001b[B', TAB = '\t';
const RUNNING = '3f2a9c1e-8b4d-4e7a-9c55-1d2e3f4a5b6c', HELD = '7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d', DONE = '0b1c2d3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e';
function view(runId: string, state: RunView['state'], title: string, revision = 7): RunView {
  return { schemaVersion: 3, runId, scopeId: 'scope-a', revision, cancellationRequested: false, state, tasks: [{ id: 'task-id', phase: 'pending',
    taskBrief: { schemaVersion: 1, task: title, model: null, scopePaths: [], acceptance: null, criteria: [], profile: null, effort: null, contextRefs: [] } }] } as unknown as RunView;
}
const runs: Record<string, RunView> = {
  [RUNNING]: view(RUNNING, { kind: 'running' }, 'Fix checkout'),
  [HELD]: view(HELD, { kind: 'parked', reason: 'operator-hold', note: 'wait', since: 1, deadline: 2 } as never, 'Ship invoices', 4),
  [DONE]: view(DONE, { kind: 'terminal', outcome: 'completed', reason: 'completed' }, 'Old report', 9),
};
function ports(control?: WorklineLedgerPorts['controlRun']): WorklineLedgerPorts {
  return { scopeId: 'scope-a', listRunIds: async () => [RUNNING, HELD, DONE], inspectRun: async id => runs[id] ?? null,
    listWorkers: async () => ({ schemaVersion: 1, observedAt: Date.now(), scopeId: 'scope-a', sources: [] }) as never, listApprovalPage: async () => ({ items: [], nextAfter: null }),
    ...(control ? { controlRun: control } : {}) };
}
const mounted: ReturnType<typeof mountWorkline>[] = [];
afterEach(() => { for (const item of mounted.splice(0)) item.instance.unmount(); });
async function open(ledger: WorklineLedgerPorts, locale: 'en' | 'tr' = 'en', letterMs = 10) {
  const h = mountWorkline({ labels: { ...WORKLINE_TEST_LABELS, work: locale === 'en' ? EN : TR }, ledger, pollMs: 60_000 }, 160, { rows: 50, letterMs }); mounted.push(h);
  await settle(30); h.stdin.write('/runs\r');
  await until(() => h.stdout.frame.includes('Old report'), 'runs window');
  return h;
}
const press = async (h: ReturnType<typeof mountWorkline>, keys: string, ms = 60) => { h.stdin.write(keys); await settle(ms); };
const squeeze = (text: string) => text.replace(/[│┃\s]+/gu, '');

describe('Runs window control keys', () => {
  for (const word of ['yarın', 'nasıl']) it('leaves the run control question open for ' + word, async () => {
    const control = vi.fn(async () => 'SENT'), h = await open(ports(control), 'en', 1000);
    await press(h, 'h', 120);
    await until(() => h.stdout.frame.includes('Hold run 3f2a9c1e'), 'hold card');
    for (const letter of word) await press(h, letter, 80);
    expect(h.stdout.frame).toContain('> ' + word);
    expect(h.stdout.frame).toContain('Hold run 3f2a9c1e');
    expect(control).not.toHaveBeenCalled();
  });

  it('lists the runs with a selection and offers only the keys each state allows; k shows the retained patch before the accept question and accepts the shown attempt', async () => {
    const expired = view(RUNNING, { kind: 'parked', reason: 'worker-approval-expired', since: 1, deadline: 200 }, 'Approval');
    const wait = { taskId: 'task-id', attemptId: 'old', approvalId: 'expired', since: 1, deadline: 200, status: 'awaiting-decision' as const };
    expect(runControlActions({ ...expired, workerApprovalWaits: [wait] })).toEqual(['hold', 'resume', 'close']);
    expect(runControlActions({ ...expired, workerApprovalWaits: [{ ...wait, renewalId: 'pending' }] })).toEqual(['hold', 'close']);
    for (const blocked of ['RUN_RESTART_EFFECT_SETTLED', 'RUN_RESTART_EFFECT_UNCERTAIN'] as const)
      expect(runControlActions({ ...expired, workerApprovalWaits: [{ ...wait, blocked }] })).toEqual(['hold', 'close']);
    expect(runControlActions({ ...expired, cancellationRequested: true, workerApprovalWaits: [wait] })).toEqual([]);
    const h = await open(ports(vi.fn()));
    expect(h.stdout.frame).toMatch(/› Fix checkout \[running\]/u);
    expect(h.stdout.frame).toContain(`${EN.runControl!.hints} · ${EN.runControl!.keyHold}`); expect(h.stdout.frame).not.toContain(EN.runControl!.keyResume);
    expect(h.stdout.frame).not.toContain(EN.runControl!.keyAccept!);
    await press(h, DOWN);
    expect(h.stdout.frame).toContain(`${EN.runControl!.hints} · ${EN.runControl!.keyResume} · ${EN.runControl!.keyClose}`);
    await press(h, DOWN);
    expect(h.stdout.frame).toContain(`${EN.runControl!.hints} · ${EN.runControl!.noKeys}`);
    // Owner 266 (§5.5, 10): a task whose worker could not confirm its check offers k; the card shows the attempt's retained patch first, then why it
    // waits and who alone can accept; n keeps; one typed y accepts the attempt the card showed at the shown revision.
    const UNCHECKED = '5d4c3b2a-1f0e-4d9c-8b7a-6f5e4d3c2b1a', base = view(UNCHECKED, { kind: 'running' }, 'Add the file', 6);
    const waiting = { ...base, tasks: [{ ...base.tasks[0]!, id: 'task-k', phase: 'awaiting-decision', decision: { reason: 'worker-check-unknown', since: 1, deadline: 2 } }] } as unknown as RunView;
    const accept = vi.fn(async () => 'ACCEPT-RESULT'), k = mountWorkline({ labels: { ...WORKLINE_TEST_LABELS, work: EN }, ledger: { ...ports(vi.fn()), listRunIds: async () => [UNCHECKED],
      inspectRun: async () => waiting, inspectTaskPatch: async () => ({ attemptId: 'attempt-k', files: [{ path: 'src/a.ts', added: 3, removed: 1 }, ...Array.from({ length: 12 }, (_, index) => ({ path: `src/f${index}.ts`, added: 1, removed: 0 }))], added: 15, removed: 1, shown: { binding: 'target', patch: 'digest' } }), acceptTask: accept }, pollMs: 60_000 }, 160, { rows: 50 });
    mounted.push(k); await settle(30); k.stdin.write('/runs\r'); await until(() => k.stdout.frame.includes('› Add the file'), 'unchecked run row');
    expect(k.stdout.frame).toContain(EN.runControl!.keyAccept!);
    await press(k, 'k', 120); await until(() => k.stdout.frame.includes('Accept the work of run 5d4c3b2a: Add the file?'), 'accept card');
    const card = squeeze(k.stdout.frame);
    expect(card.indexOf(squeeze('Retained patch of attempt attempt-k: 13 files, +15 -1'))).toBeGreaterThan(-1);
    expect(card).toContain(squeeze('and 1 more files (deckent task patch-preview shows them all)')); expect(card).not.toContain('src/f11.ts');
    expect(card.indexOf(squeeze('src/a.ts: +3 -1 lines'))).toBeLessThan(card.indexOf(squeeze('The worker could not confirm its acceptance check')));
    expect(card).toContain(squeeze('Only you can accept this, here: no AI, script, policy or card can.'));
    await press(k, 'n', 150); await until(() => k.stdout.frame.includes('Run 5d4c3b2a unchanged; nothing was sent.'), 'kept'); expect(accept).not.toHaveBeenCalled();
    await press(k, 'k', 120); await until(() => k.stdout.frame.includes('Accept the work of run'), 'card again');
    await press(k, 'y', 150); await until(() => accept.mock.calls.length === 1, 'accept sent');
    expect(accept).toHaveBeenCalledWith(UNCHECKED, 'task-k', 'attempt-k', 6, { binding: 'target', patch: 'digest' }); // Lead 4069-1: what the card showed
    await until(() => k.stdout.frame.includes('ACCEPT-RESULT'), 'result as window status');
    // With no retained patch to show (the same read's typed PATCH_UNAVAILABLE) the row offers no k and says why, with the next steps; any other
    // read failure keeps k, whose card surfaces it as before.
    const parked = { ...waiting, state: { kind: 'parked', reason: 'awaiting-decision', since: 1, deadline: 2 },
      tasks: [{ ...waiting.tasks[0]!, resultBrief: { schemaVersion: 1, attemptId: 'att', claimLabel: 'CLAIM', report: null, evaluation: null, runDelivery: null, openIssues: null } }] } as unknown as RunView;
    for (const code of ['PATCH_UNAVAILABLE', 'PATCH_CORRUPT']) {
      const gone = mountWorkline({ labels: { ...WORKLINE_TEST_LABELS, work: EN }, ledger: { ...ports(vi.fn()), listRunIds: async () => [UNCHECKED], inspectRun: async () => parked,
        inspectTaskPatch: async () => { throw Object.assign(new Error(code), { code }); }, acceptTask: accept }, pollMs: 60_000 }, 160, { rows: 50 });
      mounted.push(gone); await settle(30); gone.stdin.write('/runs\r'); await until(() => gone.stdout.frame.includes('› Add the file'), `${code} row`);
      const note = squeeze('The worker could not confirm its check, and there is no retained patch of attempt att to show, so this task cannot be accepted. Next: close the Run here (c), or reject the task in `deckent task`.');
      expect(squeeze(gone.stdout.frame).includes(note)).toBe(code === 'PATCH_UNAVAILABLE'); expect(gone.stdout.frame.includes(EN.runControl!.keyAccept!)).toBe(code !== 'PATCH_UNAVAILABLE');
      expect(gone.stdout.frame).toContain(EN.runControl!.keyClose);
    }
    expect(accept).toHaveBeenCalledTimes(1);
  });

  it('h opens the hold card (Alt+h, Ctrl+H, coalesced hh do not); Ctrl+Y, Alt+y, Ctrl+O y never hold; a single typed y holds at the shown revision', async () => {
    const control = vi.fn(async () => 'HELD-RESULT'), h = await open(ports(control));
    for (const keys of [`${ESC}h`, '\u0008', 'hh']) { await press(h, keys); expect(h.stdout.frame).not.toContain('Hold run 3f2a9c1e'); } // Alt+h, Ctrl+H, coalesced
    expect(h.quickEscape()).toBe(true); // a list: Escape only closes it
    await press(h, 'h', 120);
    await until(() => h.stdout.frame.includes('Hold run 3f2a9c1e: Fix checkout?'), 'hold card');
    expect(h.quickEscape()).toBe(false);
    expect(h.stdout.frame).toContain(EN.runControl!.holdDetail.slice(0, 40)); expect(h.stdout.frame).toContain('State running · revision 7');
    for (const keys of [CTRL_Y, `${ESC}y`]) { await press(h, keys, 100); expect(control).not.toHaveBeenCalled(); expect(h.stdout.frame).not.toContain('Text typed here'); }
    await press(h, `${CTRL_O}y`, 100); expect(control).not.toHaveBeenCalled();
    await exitTypedText(h, 'en', EN.runControl!.holdPrompt); expect(control).not.toHaveBeenCalled();
    expect(h.stdout.frame).toContain('Hold run 3f2a9c1e');
    await press(h, 'y', 150);
    await until(() => h.stdout.frame.includes('HELD-RESULT'), 'result as window status');
    expect(control).toHaveBeenCalledTimes(1); expect(control).toHaveBeenCalledWith(RUNNING, 'hold', 7, undefined);
    await press(h, ESC, 120);
    await until(() => h.stdout.text.includes('HELD-RESULT'), 'transcript summary');
  });

  it.each([['n'], ['\r'], [ESC], ['\u0003']])('%j on the card keeps the run and sends nothing', async key => {
    const control = vi.fn(async () => 'SENT'), h = await open(ports(control));
    await press(h, 'h', 120); await until(() => h.stdout.frame.includes('Hold run 3f2a9c1e'), 'card');
    await press(h, key, 150);
    await until(() => h.stdout.frame.includes('Run 3f2a9c1e unchanged; nothing was sent.'), 'kept status');
    expect(control).not.toHaveBeenCalled(); expect(h.stdout.frame).toContain('› Fix checkout');
  });

  it('a reason written with Tab is the hold note; resume and close carry no reason', async () => {
    const control = vi.fn(async () => 'OK'), h = await open(ports(control));
    await press(h, 'h', 120); await until(() => h.stdout.frame.includes('Hold run'), 'card');
    await press(h, TAB); await press(h, 'release window'); await press(h, TAB); await press(h, 'y', 150);
    await until(() => control.mock.calls.length === 1, 'hold sent');
    expect(control).toHaveBeenLastCalledWith(RUNNING, 'hold', 7, 'release window');
    await until(() => h.stdout.frame.includes('› Fix checkout'), 'list again');
    await press(h, DOWN); await press(h, 'r', 120); await until(() => h.stdout.frame.includes('Resume run 7a1b2c3d: Ship invoices?'), 'resume card');
    await press(h, 'y', 150); await until(() => control.mock.calls.length === 2, 'resume sent');
    expect(control).toHaveBeenLastCalledWith(HELD, 'resume', 4, undefined);
    await until(() => h.stdout.frame.includes('› Ship invoices'), 'list again, the acted-on run still selected');
    await press(h, 'c', 120); await until(() => h.stdout.frame.includes('Close parked run 7a1b2c3d'), 'close card');
    expect(h.stdout.frame).toContain(EN.runControl!.closeDetail.slice(0, 40));
    await press(h, 'y', 150); await until(() => control.mock.calls.length === 3, 'close sent');
    expect(control).toHaveBeenLastCalledWith(HELD, 'close', 4, undefined);
  });

  it('keys a state does not offer open nothing (a finished run, hold on a held run)', async () => {
    const control = vi.fn(), h = await open(ports(control));
    await press(h, 'r'); await press(h, 'c'); expect(h.stdout.frame).not.toMatch(/Resume run|Close parked run/u);
    await press(h, DOWN); await press(h, 'h'); expect(h.stdout.frame).not.toContain('Hold run');
    await press(h, DOWN); for (const key of ['h', 'r', 'c']) await press(h, key);
    expect(h.stdout.frame).not.toMatch(/Hold run|Resume run|Close parked run/u); expect(control).not.toHaveBeenCalled();
    // The selected Run failed between listing and the fresh read for resume.
    for (const work of [EN, TR]) {
      const held = runs[HELD]!, choices = ['resume:0', 'close'];
      const pick = vi.fn<WorklinePanel['pick']>(async () => choices.shift() ?? null);
      const summary = await runRunsControl({ pick } as WorklinePanel, { signal: new AbortController().signal } as LocalExecution,
        { ...ports(control), listRunIds: async () => [HELD], inspectRunControl: async () => ({ run: { ...held,
          state: { kind: 'parked', reason: 'dependency-failed', since: 1, deadline: 2 },
          tasks: [{ ...held.tasks[0]!, phase: 'failed', unreconciledExitDeadline: 1 }] } }) }, work, String, () => undefined);
      expect.soft(summary).toContain(work === EN ? 'target system' : 'hedef sistem');
      expect.soft(summary).not.toMatch(/ask for the work again|işi yeniden iste/u);
      expect(control).not.toHaveBeenCalled();
    }
  });

  it('a policy refusal is the typed reason in the window and in the summary; the list stays open', async () => {
    const denied = Object.assign(new Error('Policy denied run:cancel for this principal'), { code: 'POLICY_DENIED' });
    const h = await open(ports(vi.fn(async () => { throw denied; })));
    await press(h, 'h', 120); await until(() => h.stdout.frame.includes('Hold run'), 'card'); await press(h, 'y', 150);
    await until(() => h.stdout.frame.includes('ERR:Policy denied run:cancel'), 'refusal in the window');
    expect(h.stdout.frame).toContain('› Fix checkout');
    await press(h, ESC, 120); await until(() => h.stdout.text.includes('ERR:Policy denied run:cancel'), 'refusal summary');
  });

  it('the TR window and card speak Turkish', async () => {
    const h = await open(ports(vi.fn(async () => 'TAMAM')), 'tr');
    expect(h.stdout.frame).toContain(`${TR.runControl!.hints} · ${TR.runControl!.keyHold}`);
    await press(h, 'h', 120); await until(() => h.stdout.frame.includes('3f2a9c1e işi bekletilsin mi: Fix checkout?'), 'TR card');
    expect(squeeze(h.stdout.frame)).toContain(squeeze(TR.runControl!.holdPrompt));
  });

  it('without the lifecycle port /runs stays the read-only list (no keys, no cards)', async () => {
    const h = await open(ports());
    expect(h.stdout.frame).not.toContain(EN.runControl!.keyHold); await press(h, 'h', 120);
    expect(h.stdout.frame).not.toContain('Hold run');
  });
});

describe('offered keys by observed state (display only; the service decides)', () => {
  it.each([
    [{ kind: 'running' }, false, ['hold']], [{ kind: 'running' }, true, []], [{ kind: 'terminal', outcome: 'completed', reason: 'completed' }, false, []],
    [{ kind: 'parked', reason: 'operator-hold' }, false, ['resume', 'close']], [{ kind: 'parked', reason: 'progression-failed' }, false, ['hold', 'resume', 'close']],
    // Resume does not lift a question, a decision wait or a quota wait (domain resumeParkedRun): no `r` there, so no "resumed" line can mislead.
    [{ kind: 'parked', reason: 'needs-input' }, false, ['hold', 'close']], [{ kind: 'parked', reason: 'quota-exhausted' }, false, ['hold', 'close']],
    // MCP-AI-AKTOR: a hold over another park keeps that reason with an `operatorHold` overlay; `r` removes the overlay, `h` is not offered twice.
    [{ kind: 'parked', reason: 'needs-input', operatorHold: { schemaVersion: 1, note: 'wait' } }, false, ['resume', 'close']],
    [{ kind: 'parked', reason: 'progression-failed', operatorHold: { schemaVersion: 1, note: 'wait' } }, false, ['resume', 'close']],
  ] as const)('%j cancelling=%s → %j', (state, cancelling, keys) => {
    expect(runControlActions({ ...runs[RUNNING]!, state: { since: 1, deadline: 2, ...state } as never, cancellationRequested: cancelling })).toEqual(keys);
  });
});

describe('terminal lifecycle port over the CLI handler', () => {
  const lifecycle = () => ({ schemaVersion: 1 as const, layout: {} as never,
    lifecycle: { schemaVersion: 1 as const, commandId: 'x', run: { ...runs[RUNNING]!, revision: 8 } } });
  const make = (apply: ReturnType<typeof vi.fn>, locale: 'en' | 'tr' = 'en') => createWorklineLedgerPorts({ root: '/project', scopeId: 'scope-a', options: { env: {} }, locale, renderRunCancellation: () => '',
    inspectWorkers: async () => ({}) as never, inspectRun: async () => ({}) as never, applyRunLifecycle: apply as never })!;

  it('does not claim a worker continues when the held job has only pending tasks', async () => {
    const result = lifecycle();
    const port = make(vi.fn(async () => ({ ...result, lifecycle: { ...result.lifecycle, run: runs[HELD] } })), 'tr');
    const text = await port.controlRun!(HELD, 'hold', 3);
    expect(text).toContain('Yeni görev başlamaz');
    expect(text).not.toContain('çalışan iş sürer');
    const working = { ...runs[HELD]!, tasks: [{ ...runs[HELD]!.tasks[0]!, phase: 'active' as const }] };
    const live = make(vi.fn(async () => ({ ...result, lifecycle: { ...result.lifecycle, run: working } })), 'tr');
    expect(await live.controlRun!(HELD, 'hold', 3)).toContain('çalışan iş sürer');
  });

  it('builds exactly the CLI lifecycle command (one schema), with the default or the person\'s hold note, and names the command id', async () => {
    const apply = vi.fn<(root: string, command: unknown) => Promise<ReturnType<typeof lifecycle>>>(async () => lifecycle()), port = make(apply);
    const held = await port.controlRun!(RUNNING, 'hold', 7);
    const [root, command] = apply.mock.calls[0]! as unknown as [string, Record<string, unknown>];
    expect(root).toBe('/project'); expect(runLifecycleCommandSchema.parse(command)).toEqual(command);
    expect(command).toMatchObject({ schemaVersion: 1, scopeId: 'scope-a', runId: RUNNING, action: 'hold', expectedRevision: 7, holdReason: 'Held by the person in the deckent terminal.' });
    expect(String(command['commandId'])).toMatch(/^terminal-run-hold-[0-9a-f-]{36}$/u);
    expect(held).toBe(`Run 3f2a9c1e hold recorded, now running (revision 8): no new task starts; running work continues. Command ${String(command['commandId'])}`);
    await port.controlRun!(RUNNING, 'hold', 7, '  release window  ');
    expect(apply.mock.calls[1]![1]).toMatchObject({ holdReason: 'release window' });
    for (const action of ['resume', 'close'] as const) {
      await port.controlRun!(HELD, action, 4, 'ignored');
      const sent = apply.mock.calls.at(-1)![1] as Record<string, unknown>;
      expect(sent).toEqual({ schemaVersion: 1, commandId: sent['commandId'], scopeId: 'scope-a', runId: HELD, action, expectedRevision: 4 });
    }
    expect(await make(vi.fn<(root: string, command: unknown) => Promise<ReturnType<typeof lifecycle>>>(async () => lifecycle()), 'tr').controlRun!(RUNNING, 'resume', 7)).toMatch(/^3f2a9c1e işi için sürdürme kaydedildi, şimdi çalışıyor \(revizyon 8\)\. Komut terminal-run-resume-/u);
    // Owner 266: the accept is `deckent task accept --attempt`'s command, bound to the attempt the card showed; its patch is patch-preview's own read.
    const accepted = { ...lifecycle(), lifecycle: { schemaVersion: 1 as const, commandId: 'x', run: { ...runs[RUNNING]!, revision: 8,
      tasks: [{ ...runs[RUNNING]!.tasks[0]!, phase: 'accepted', acceptedEvidence: 'model-unverified', acceptedCause: 'worker-check-unknown' }] } as RunView } };
    const acceptApply = vi.fn<(root: string, command: unknown, options: unknown, shown: unknown) => Promise<typeof accepted>>(async () => accepted);
    // Lead 4065-1: the card's accept goes through the person entry only; the public entry alone gives no accept port.
    expect(make(acceptApply).acceptTask).toBeUndefined();
    const personPorts = createWorklineLedgerPorts({ root: '/project', scopeId: 'scope-a', options: { env: {} }, locale: 'en', renderRunCancellation: () => '',
      inspectWorkers: async () => ({}) as never, inspectRun: async () => ({}) as never, applyRunLifecycle: vi.fn() as never, applyPersonRunLifecycle: acceptApply as never })!;
    const said = await personPorts.acceptTask!(RUNNING, 'task-id', 'attempt-k', 7, { binding: 'target', patch: 'digest' }), sentAccept = acceptApply.mock.calls[0]![1] as Record<string, unknown>;
    expect(runLifecycleCommandSchema.parse(sentAccept)).toEqual(sentAccept); expect(acceptApply.mock.calls[0]![3]).toEqual({ binding: 'target', patch: 'digest' });
    expect(sentAccept).toEqual({ schemaVersion: 1, commandId: sentAccept['commandId'], scopeId: 'scope-a', runId: RUNNING, action: 'accept', taskId: 'task-id', attemptId: 'attempt-k', expectedRevision: 7 });
    expect(said).toBe(`Run 3f2a9c1e, task task-id: Accepted by you; the worker could not confirm its check; model evidence unverified · your accept: declared, not verified (revision 8). Command ${String(sentAccept['commandId'])}`);
    const identity = { scopeId: 'scope-a', runId: RUNNING, taskId: 'task-id', attemptId: 'attempt-k', layoutRevision: 'l', generation: 1 };
    const patchPort = createWorklineLedgerPorts({ root: '/project', scopeId: 'scope-a', options: {}, renderRunCancellation: () => '', inspectWorkers: async () => ({}) as never, inspectRun: async () => ({}) as never,
      inspectInventory: async () => ({ page: { entries: [{ identity }], nextAfter: null } }) as never, renderUnifiedDiff: unifiedDiff,
      previewWorkspacePatch: async () => ({ receipt: { digest: 'digest' }, binding: 'target', patch: { changes: [{ path: 'src/a.ts', before: null, after: { mode: '100644', text: 'a\nb\n', digest: 'a'.repeat(64) } }] } }) as never })!;
    expect(await patchPort.inspectTaskPatch!(RUNNING, 'task-id')).toEqual({ attemptId: 'attempt-k', files: [{ path: 'src/a.ts', added: 2, removed: 0 }], added: 2, removed: 0, shown: { binding: 'target', patch: 'digest' } });
    expect(make(apply).inspectTaskPatch).toBeUndefined();
  });

  it('a refusal is the application\'s typed error, unchanged; without the handler there is no port', async () => {
    const denied = Object.assign(new Error('denied'), { code: 'POLICY_DENIED' });
    await expect(make(vi.fn(async () => { throw denied; })).controlRun!(RUNNING, 'hold', 7)).rejects.toBe(denied);
    expect(createWorklineLedgerPorts({ root: '/p', scopeId: 's', options: {}, renderRunCancellation: () => '', inspectWorkers: async () => ({}) as never, inspectRun: async () => ({}) as never })!.controlRun).toBeUndefined();
  });
});

// BR2 (K7 port, owner 2026-10-23 Q1): a worker's needs-input question is answered from the Runs window (`a` on its row) through the same in-process
// lifecycle command as `deckent run resume --task --answer`; the answer is typed in the card (Tab) and sent only with a single typed y.
const ASKING = '9c8b7a6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';
function asking(revision = 5): RunView {
  const deadline = Date.now() + 60_000;
  return { ...view(ASKING, { kind: 'parked', reason: 'needs-input', since: 1, deadline } as never, 'Pick a branch', revision),
    tasks: [{ id: 'task-ask', phase: 'awaiting-decision', decision: { reason: 'needs-input', question: 'Which branch should I use?', since: 1, deadline },
      taskBrief: { schemaVersion: 1, task: 'Pick a branch', model: null, scopePaths: [], acceptance: null, criteria: [], profile: null, effort: null, contextRefs: [] } }] } as unknown as RunView;
}
describe('needs-input answer from the Runs window (BR2)', () => {
  function answerPorts(answer: WorklineLedgerPorts['answerTask'], current: () => RunView = () => asking()): WorklineLedgerPorts {
    return { ...ports(vi.fn()), listRunIds: async () => [ASKING], inspectRun: async id => id === ASKING ? current() : null, ...(answer ? { answerTask: answer } : {}) };
  }
  async function openAsking(ledger: WorklineLedgerPorts, locale: 'en' | 'tr' = 'en') {
    const h = mountWorkline({ labels: { ...WORKLINE_TEST_LABELS, work: locale === 'en' ? EN : TR }, ledger, pollMs: 60_000 }, 160, { rows: 50 }); mounted.push(h);
    await settle(30); h.stdin.write('/runs\r');
    await until(() => h.stdout.frame.includes('› Pick a branch'), 'asking run row');
    return h;
  }
  it('a opens the card with the question; y with no answer sends nothing; a written answer goes with one y at the shown revision', async () => {
    const answer = vi.fn(async () => 'ANSWER-RESULT');
    const inspectRunAnswer = vi.fn(async () => ({ run: asking(), selectAnswerQuestion: () => ({
      taskId: 'task-ask', question: 'Which branch should I use?', source: {
        scopeId: 'scope-a', runId: ASKING, taskId: 'task-ask', attemptId: 'attempt-ask', layoutRevision: 'layout', generation: 1,
      },
    }) }));
    const h = await openAsking({ ...answerPorts(answer), inspectRunAnswer });
    expect(h.stdout.frame).toContain(EN.runControl!.keyAnswer!);
    for (const keys of [`${ESC}a`, 'aa']) { await press(h, keys); expect(h.stdout.frame).not.toContain('Answer run'); } // Alt+a, coalesced
    await press(h, 'a', 120); await until(() => h.stdout.frame.includes('Answer run 9c8b7a6d: Pick a branch?'), 'answer card'); expect(h.quickEscape()).toBe(false);
    expect(inspectRunAnswer).toHaveBeenCalledExactlyOnceWith(ASKING);
    expect(h.stdout.frame).toContain('The worker asks: Which branch should I use?'); expect(h.stdout.frame).toContain('State parked · revision 5');
    await press(h, 'y', 150);
    await until(() => h.stdout.frame.includes('Run 9c8b7a6d: no answer was written; nothing was sent.'), 'empty answer refused here');
    expect(answer).not.toHaveBeenCalled();
    await until(() => h.stdout.frame.includes('› Pick a branch'), 'the Runs window is back');
    await press(h, 'a', 120); await until(() => h.stdout.frame.includes('Answer run'), 'card again');
    for (const keys of [CTRL_Y, `${ESC}y`, `${CTRL_O}y`]) { await press(h, keys, 100); expect(answer).not.toHaveBeenCalled(); }
    await press(h, TAB); await press(h, 'use release/2 (y is text here)'); await press(h, TAB);
    expect(answer).not.toHaveBeenCalled();
    await press(h, 'y', 150); await until(() => answer.mock.calls.length === 1, 'answer sent');
    expect(answer).toHaveBeenCalledWith(ASKING, 'task-ask', 'use release/2 (y is text here)', 5);
    await until(() => h.stdout.frame.includes('ANSWER-RESULT'), 'result as window status');
    await press(h, ESC, 120); await until(() => h.stdout.text.includes('ANSWER-RESULT'), 'result summary');

    const query = { schemaVersion: 1 as const, scopeId: 'scope-a', runId: ASKING };
    const identity = { scopeId: query.scopeId, runId: query.runId, layoutRevision: 'layout' };
    const sources = ['first', 'next'].map(taskId => ({ ...identity, taskId, attemptId: `attempt-${taskId}`, generation: 1 }));
    const questions = ['Which branch should I use?', 'Which region should I use?'];
    const deadlines = [200, 300];
    const twoTasks = { ...graph, tasks: sources.map(source => ({ ...graph.tasks[0]!, id: source.taskId })) };
    const base = createRun(identity, twoTasks, 0, execution(twoTasks));
    const snapshot: RunSnapshot = { ...base, revision: 7, state: { kind: 'parked', reason: 'operator-hold', note: 'Waiting for input', since: 100, deadline: 400 },
      bindings: sources.map(source => ({ identity: source, observedKind: 'exited', observedRevision: 1 })),
      progress: base.progress.map((task, index) => ({ ...task, phase: 'awaiting-decision',
        decision: { reason: 'needs-input', since: 100, deadline: deadlines[index]!, question: questions[index]! } })) };
    const app = new RunInspectionApplication({ async loadRun() { return snapshot; } },
      { async verify() { return { id: 'operator', issuer: 'fixture', subject: 'operator', assurance: 'os-user', scopeIds: [query.scopeId] }; } },
      { async authorize() {} });
    const send = vi.fn(async () => 'NEXT-ANSWER');
    const choices = ['answer:0', 'answer:0', 'close'];
    const pick = vi.fn<WorklinePanel['pick']>(async (_execution, card) => card.kind === 'run-answer' ? 'allow' : choices.shift() ?? null);
    const selections: unknown[] = [];
    let now = 100, read = 0;
    const terminal = createWorklineLedgerPorts({ root: '/project', scopeId: query.scopeId, options: {}, renderRunCancellation: () => '',
      inspectWorkers: async () => ({}) as never, async inspectRun(_root, input, _options, taskId) {
        const inspected = await app.inspectWithModels(input, undefined, taskId);
        if (taskId !== null) return { schemaVersion: 1, layout: {} as never, ...inspected };
        now = deadlines[read++]!;
        return { schemaVersion: 1, layout: {} as never, ...inspected, selectAnswerQuestion() {
          const selection = inspected.selectAnswerQuestion!();
          selections.push(selection);
          return selection;
        } };
      } })!;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    try {
      const summary = await runRunsControl({ pick } as WorklinePanel, { signal: new AbortController().signal } as LocalExecution, {
        ...answerPorts(send), inspectRun: terminal.inspectRun, inspectRunAnswer: terminal.inspectRunAnswer!,
      }, EN, String, () => 'use west');
      expect(pick.mock.calls[1]?.[1]).toMatchObject({ kind: 'run-answer', question: questions[1], run: { revision: 7 } });
      expect(selections).toEqual([{ taskId: sources[1]!.taskId, question: questions[1], source: sources[1] }, null]);
      expect(send).toHaveBeenCalledExactlyOnceWith(ASKING, sources[1]!.taskId, 'use west', 7);
      expect(summary).toBe(`NEXT-ANSWER · ${EN.runAnswer!.none.replace('{run}', '9c8b7a6d')}`);
    } finally { clock.mockRestore(); }
  });
  it.each([['n'], ['\r'], [ESC], ['\u0003']])('%j on the answer card keeps the run and sends nothing, even with an answer written', async key => {
    const answer = vi.fn(async () => 'SENT'), h = await openAsking(answerPorts(answer));
    await press(h, 'a', 120); await until(() => h.stdout.frame.includes('Answer run'), 'card');
    await press(h, TAB); await press(h, 'main'); await press(h, TAB); await press(h, key, 150);
    await until(() => h.stdout.frame.includes('Run 9c8b7a6d unchanged; nothing was sent.'), 'kept');
    expect(answer).not.toHaveBeenCalled();
  });
  it('a stale revision rereads the run and asks again (bounded); a Run that stopped asking sends nothing', async () => {
    const stale = Object.assign(new Error('store conflict'), { code: 'RUN_STORE_CONFLICT' });
    let current = asking(), calls = 0;
    const answer = vi.fn(async () => { calls++; if (calls === 1) { current = asking(6); throw stale; } return 'AFTER-REREAD'; }), h = await openAsking(answerPorts(answer, () => current));
    await press(h, 'a', 120); await until(() => h.stdout.frame.includes('Answer run'), 'card');
    await press(h, TAB); await press(h, 'main'); await press(h, TAB); await press(h, 'y', 150);
    await until(() => h.stdout.frame.includes('read again') && h.stdout.frame.includes('revision 6'), 'reread card at the new revision');
    await press(h, TAB); await press(h, 'main'); await press(h, TAB); await press(h, 'y', 150);
    await until(() => h.stdout.frame.includes('AFTER-REREAD'), 'sent after reread');
    expect(answer).toHaveBeenCalledTimes(2); expect(answer).toHaveBeenLastCalledWith(ASKING, 'task-ask', 'main', 6);
    current = { ...asking(7), state: { kind: 'running' }, tasks: [{ ...asking().tasks[0]!, phase: 'active', decision: undefined }] } as unknown as RunView;
    await press(h, ESC, 120); await settle(60); h.stdin.write('/runs\r');
    await until(() => h.stdout.frame.includes('› Pick a branch'), 'window again');
    await press(h, 'a', 150); expect(h.stdout.frame).not.toContain('Answer run'); expect(answer).toHaveBeenCalledTimes(2);
  });
  it('stale conflicts stop after the registry retries and show the typed error', async () => {
    const stale = Object.assign(new Error('store conflict'), { code: 'RUN_STORE_CONFLICT' }), answer = vi.fn(async () => { throw stale; }), h = await openAsking(answerPorts(answer));
    await press(h, 'a', 120);
    for (let round = 0; round < 3; round++) {
      await until(() => h.stdout.frame.includes('Answer run'), `card round ${round}`);
      await press(h, TAB); await press(h, 'main'); await press(h, TAB); await press(h, 'y', 150);
    }
    await until(() => h.stdout.frame.includes('ERR:store conflict'), 'typed error after the retries');
    expect(answer).toHaveBeenCalledTimes(3);
  });
  it('a dropped connection is the typed line, the list stays open and nothing is retried on its own', async () => {
    const dropped = Object.assign(new Error('connection lost'), { code: 'SERVICE_UNAVAILABLE' }), answer = vi.fn(async () => { throw dropped; }), h = await openAsking(answerPorts(answer));
    await press(h, 'a', 120); await until(() => h.stdout.frame.includes('Answer run'), 'card');
    await press(h, TAB); await press(h, 'main'); await press(h, TAB); await press(h, 'y', 150);
    await until(() => h.stdout.frame.includes('ERR:connection lost'), 'typed line');
    await settle(200); expect(answer).toHaveBeenCalledTimes(1); expect(h.stdout.frame).toContain('› Pick a branch');
  });
  it('without the answer port the row offers no a and opens no card; the TR card speaks Turkish', async () => {
    const h = await openAsking(answerPorts(undefined));
    expect(h.stdout.frame).not.toContain(EN.runControl!.keyAnswer!); await press(h, 'a', 120); expect(h.stdout.frame).not.toContain('Answer run');
    const tr = await openAsking(answerPorts(vi.fn(async () => 'TAMAM')), 'tr');
    expect(tr.stdout.frame).toContain(TR.runControl!.keyAnswer!); await press(tr, 'a', 120);
    await until(() => tr.stdout.frame.includes('9c8b7a6d işine cevap verilsin mi: Pick a branch?'), 'TR card');
    expect(tr.stdout.frame).toContain('İşçi soruyor: Which branch should I use?');
  });
  it('a run not waiting on a question never offers a (running, held)', async () => {
    const h = await open(ports(vi.fn()), 'en'); await press(h, 'a', 120); expect(h.stdout.frame).not.toContain('Answer run');
  });
  it('hides the answer action when a fresh read finds cancellation or an elapsed decision', async () => {
    const openQuestion = asking();
    const task = openQuestion.tasks[0]!;
    for (const [locale, words, ineligible] of [
      ['en', EN, { ...openQuestion, cancellationRequested: true }],
      ['tr', TR, { ...openQuestion, tasks: [{ ...task, decision: { ...task.decision!, deadline: 2 } }] }],
    ] as const) {
      let current = openQuestion;
      const answer = vi.fn(async () => 'SENT');
      const h = await openAsking(answerPorts(answer, () => current), locale);
      expect(h.stdout.frame).toContain(words.runControl!.keyAnswer!);
      current = { ...ineligible, revision: openQuestion.revision + 1 };
      await press(h, 'a', 120);
      expect.soft(h.stdout.frame, locale).toContain(words.runAnswer!.none.replace('{run}', '9c8b7a6d'));
      expect.soft(h.stdout.frame, locale).not.toContain(words.runControl!.keyAnswer!);
      expect.soft(h.stdout.frame, locale).not.toContain('Which branch should I use?');
      expect(answer).not.toHaveBeenCalled();
      h.instance.unmount();
    }
  });
});

describe('terminal answer port over the CLI handler (BR2)', () => {
  it('builds exactly the CLI lifecycle answer command (one schema) and names the command id; a refusal is the typed error unchanged', async () => {
    const lifecycle = { schemaVersion: 1 as const, layout: {} as never, lifecycle: { schemaVersion: 1 as const, commandId: 'x', run: { ...asking(), revision: 6, state: { kind: 'running' } } } };
    const apply = vi.fn<(root: string, command: unknown) => Promise<typeof lifecycle>>(async () => lifecycle);
    const port = createWorklineLedgerPorts({ root: '/project', scopeId: 'scope-a', options: { env: {} }, locale: 'en', renderRunCancellation: () => '',
      inspectWorkers: async () => ({}) as never, inspectRun: async () => ({}) as never, applyRunLifecycle: apply as never })!;
    const text = await port.answerTask!(ASKING, 'task-ask', 'use main', 5);
    const [root, command] = apply.mock.calls[0]! as unknown as [string, Record<string, unknown>];
    expect(root).toBe('/project'); expect(runLifecycleCommandSchema.parse(command)).toEqual(command);
    expect(command).toEqual({ schemaVersion: 1, commandId: command['commandId'], scopeId: 'scope-a', runId: ASKING, action: 'answer', taskId: 'task-ask', answer: 'use main', expectedRevision: 5 });
    expect(String(command['commandId'])).toMatch(/^terminal-run-answer-[0-9a-f-]{36}$/u);
    expect(text).toBe(`Answer for run 9c8b7a6d recorded, now running (revision 6). Command ${String(command['commandId'])}`);
    const denied = Object.assign(new Error('denied'), { code: 'POLICY_DENIED' });
    const refusing = createWorklineLedgerPorts({ root: '/p', scopeId: 's', options: {}, renderRunCancellation: () => '', inspectWorkers: async () => ({}) as never, inspectRun: async () => ({}) as never,
      applyRunLifecycle: vi.fn(async () => { throw denied; }) as never })!;
    await expect(refusing.answerTask!(ASKING, 'task-ask', 'x', 1)).rejects.toBe(denied);
    expect(createWorklineLedgerPorts({ root: '/p', scopeId: 's', options: {}, renderRunCancellation: () => '', inspectWorkers: async () => ({}) as never, inspectRun: async () => ({}) as never })!.answerTask).toBeUndefined();
  });
});

it('119-C4: /runs Enter opens the bound diagnosis; h and cancel remain person operations while AI cancel is missing (EN/TR)', async () => {
  for (const locale of ['en', 'tr'] as const) {
    const item = runs[RUNNING]!, now = Date.now();
    const progression = { schemaVersion: 1 as const, scopeId: item.scopeId, runId: item.runId, revision: item.revision, observedAtMs: now, validUntilMs: now + 60000, actorClass: 'ai' as const,
      state: 'blocked' as const, reason: 'POLICY_DENIED', session: 'eligible' as const, suspended: true, parkUnavailable: true,
      missing: ['reserve', 'cancel'].map(action => ({ kind: 'run' as const, id: item.runId, action, scope: item.scopeId, reason: 'NO_GRANT', code: 'POLICY_DENIED' as const })) };
    const control = vi.fn(async () => 'PERSON-HOLD'), cancel = vi.fn(async () => 'PERSON-CANCEL');
    const ledger = { ...ports(control), cancelRun: cancel, inspectRunObservation: async (id: string) => id === RUNNING ? { ...item, progression } : runs[id] ?? null };
    const h = await open(ledger, locale);
    expect(h.stdout.frame).toContain(locale === 'en' ? 'AI execution permission is missing' : 'Yapay zekâ yürütme izni eksik');
    await press(h, '\r', 150);
    await until(() => h.stdout.frame.includes('RUN_PROGRESSION_PARK_UNAVAILABLE'), 'diagnosis detail');
    const text = squeeze(h.stdout.frame);
    expect(text).toContain(squeeze('deckent policy upgrade --template current --only ai-execution --scope scope-a --preview'));
    expect(text).toContain(squeeze(`run/${RUNNING}/cancel`));
    await press(h, ESC, 120); await press(h, 'h', 120);
    await until(() => h.stdout.frame.includes(locale === 'en' ? 'Hold run' : 'beklet'), 'person hold card');
    await press(h, 'y', 150); await until(() => control.mock.calls.length === 1, 'person hold');
    expect(control).toHaveBeenCalledWith(RUNNING, 'hold', 7, undefined);
    await press(h, ESC, 120); h.stdin.write('/cancel\r');
    await settle(150); await press(h, '\r', 120); await press(h, 'y', 150);
    await until(() => cancel.mock.calls.length === 1, 'person cancel');
    expect(cancel).toHaveBeenCalledWith(RUNNING, 7);
    h.instance.unmount();
    for (const reason of ['DENIED', 'APPROVAL_REQUIRED']) {
      const restricted = { ...ledger, inspectRunObservation: async (id: string) => id === RUNNING ? { ...item, progression: { ...progression,
        missing: [{ ...progression.missing[0]!, reason }] } } : runs[id] ?? null };
      const frame = await open(restricted, locale);
      expect(frame.stdout.frame).toContain(reason === 'DENIED' ? locale === 'en' ? 'AI execution is explicitly denied' : 'Yapay zekâ yürütmesi açıkça reddedildi'
        : locale === 'en' ? 'AI execution requires approval' : 'Yapay zekâ yürütmesi için onay gerekiyor');
      await press(frame, '\r', 150);
      await until(() => frame.stdout.frame.includes(reason), 'restricted policy detail');
      expect(squeeze(frame.stdout.frame)).not.toContain('--onlyai-execution');
      frame.instance.unmount();
    }
  }
});

it.each([['en', 'refreshing…'], ['tr', 'yenileniyor…']] as const)('a refresh marks the earlier rows and offers none of their keys until they are read again; a window that left writes nothing (%s)', async (locale, word) => {
  const words = locale === 'en' ? EN : TR, waiting = (title: string, revision: number) => { const base = view(HELD, { kind: 'running' }, title, revision);
    return { ...base, tasks: [{ ...base.tasks[0]!, id: 'task-k', phase: 'awaiting-decision', decision: { reason: 'worker-check-unknown', since: 1, deadline: 2 } }] } as unknown as RunView; };
  type Feed = { read(): readonly { spans: readonly { text: string }[]; actions: readonly string[]; refreshing?: string }[]; ready(): boolean };
  const windows: { feed: Feed; answer: (choice: string | null) => void }[] = [];
  const panel = { controller: { snapshot: () => ({}) }, presentation: () => null, choose: () => true,
    pick: (_execution: unknown, value: { feed: Feed }) => new Promise<string | null>(answer => { windows.push({ feed: value.feed, answer }); }) };
  const slowPatch = Promise.withResolvers<void>(), third = Promise.withResolvers<void>(); let patches = 0, run = waiting('EARLIER', 1);
  const ledger = { ...ports(vi.fn()), listRunIds: async () => [HELD, DONE], acceptTask: vi.fn(),
    inspectRun: async (id: string) => { if (windows.length === 3) await third.promise; return id === HELD ? run : runs[id] ?? null; },
    inspectTaskPatch: async () => { if (++patches === 1) await slowPatch.promise; return {} as never; } } as unknown as WorklineLedgerPorts;
  const text = (at: number, row = 0) => windows[at]!.feed.read()[row]!.spans.map(item => item.text).join('');
  const done = runRunsControl(panel as never, { signal: new AbortController().signal } as never, ledger, words, String, () => undefined);
  await until(() => patches === 1, 'the first window still makes its row'); expect(windows[0]!.feed.ready()).toBe(false);
  run = waiting('LATER', 2); windows[0]!.answer('refresh');
  await until(() => windows.length === 2 && text(1).includes('LATER'), 'second window'); expect(windows[1]!.feed.read()[0]!.actions).toContain('accept');
  slowPatch.resolve(); await settle(40); expect(text(1)).toContain('LATER');
  windows[1]!.answer('refresh'); await until(() => windows.length === 3, 'refresh');
  const marked = windows[2]!.feed.read()[0]!;
  expect(text(2)).toContain('LATER'); expect(text(2)).toContain(word); expect(marked).toMatchObject({ actions: [], refreshing: word }); expect(windows[2]!.feed.ready()).toBe(true);
  third.resolve(); await until(() => !text(2).includes(word), 'read again'); expect(windows[2]!.feed.read()[0]!.actions).toContain('accept');
  windows[2]!.answer(null); await done;
});

it('a key pressed on a row that is being refreshed opens nothing; the row says it is refreshing', async () => {
  const again = Promise.withResolvers<void>(); let blocked = false; const control = vi.fn(async () => 'RESULT');
  const h = await open({ ...ports(control), inspectRunObservation: async (id: string) => { if (blocked) await again.promise; return runs[id] as never; } });
  await press(h, 'h', 120); await until(() => h.stdout.frame.includes('Hold run 3f2a9c1e'), 'hold card'); blocked = true; await press(h, 'n', 120);
  await until(() => h.stdout.frame.includes('refreshing… Ship invoices'), 'marked row'); await press(h, DOWN);
  expect(h.stdout.frame).toContain(`${EN.runControl!.hints} · refreshing…`); expect(h.stdout.frame).not.toContain(EN.runControl!.keyResume);
  await press(h, 'r', 120); expect(h.stdout.frame).not.toContain('Resume run'); expect(control).not.toHaveBeenCalled();
  again.resolve(); await until(() => !h.stdout.frame.includes('refreshing…') && h.stdout.frame.includes(EN.runControl!.keyResume), 'read again');
});

type LiveFeed = { read(): readonly { actions: readonly string[]; refreshing?: string }[]; renew(runId?: string): void; compare(runs: readonly RunView[]): void };
/** The Runs window's loop on a bare panel: every window's feed, and how often each Run was read. */
function liveRuns(ids: string[], readMs: number, state: Record<string, RunView> = { ...runs }) {
  const feeds: LiveFeed[] = [], reads: string[] = []; let answer: (choice: string | null) => void = () => undefined, value: unknown;
  const panel = { controller: { snapshot: () => ({ picker: { pickerHandle: 'p' } }) }, presentation: () => value, choose: (_handle: string, choice: string) => { answer(choice); return true; },
    pick: (_execution: unknown, next: { feed: LiveFeed }) => new Promise<string | null>(resolve => { value = next; feeds.push(next.feed); answer = resolve; }) };
  const ledger = { ...ports(vi.fn()), listRunIds: async () => [...ids], inspectRun: async (id: string) => { reads.push(id); const now = state[id]!; await settle(readMs); return now; } } as unknown as WorklineLedgerPorts;
  const done = runRunsControl(panel as never, { signal: new AbortController().signal } as never, ledger, EN, String, () => undefined);
  return { feeds, reads, state, row: (at: number) => feeds.at(-1)!.read()[at]!, end: async () => { answer(null); await done; } };
}

it('a changed Run is marked and loses its keys at once, is read again alone, and the other rows stay as they are', async () => {
  const h = liveRuns([RUNNING, HELD], 60);
  await until(() => h.feeds.length === 1 && h.row(1).actions.includes('resume'), 'rows'); h.reads.length = 0;
  h.state[RUNNING] = view(RUNNING, { kind: 'terminal', outcome: 'completed', reason: 'completed' }, 'Fix checkout', 8); h.feeds[0]!.renew(RUNNING);
  expect(h.row(0)).toMatchObject({ actions: [], refreshing: 'refreshing…' }); expect(h.row(1).actions).toContain('resume'); expect(h.row(1).refreshing).toBeUndefined();
  await until(() => !h.row(0).refreshing, 'read again'); expect(h.row(0).actions).not.toContain('hold');
  expect(h.reads).toEqual([RUNNING]); expect(h.feeds).toHaveLength(1);
  // A view just read with another revision, or a Run no longer among the open ones, says the same.
  h.state[HELD] = view(HELD, { kind: 'running' }, 'Ship invoices', 5); h.feeds[0]!.compare([h.state[HELD]!]); expect(h.row(1).refreshing).toBeDefined();
  await until(() => h.row(1).actions.includes('hold'), 'compared'); h.feeds[0]!.compare([h.state[HELD]!]); expect(h.row(1).refreshing).toBeUndefined();
  h.feeds[0]!.compare([]); expect(h.row(1).refreshing).toBeDefined(); expect(h.row(0).refreshing).toBeUndefined(); await h.end();
});

it('a change while the Run is being read leaves its row marked until a read that began after it', async () => {
  const h = liveRuns([RUNNING, HELD], 60); await until(() => h.feeds.length === 1 && h.reads.length === 1, 'first read');
  h.state[RUNNING] = view(RUNNING, { kind: 'parked', reason: 'operator-hold', note: 'x', since: 1, deadline: 2 } as never, 'Fix checkout', 8); h.feeds[0]!.renew(RUNNING);
  for (let beat = 0; beat < 60; beat++) { await settle(5); expect(h.row(0).actions).not.toContain('hold'); }
  expect(h.row(0).actions).toContain('resume'); await h.end();
});

it('a constant stream of one Run\'s changes, or of Runs the list lacks, keeps the other rows and their keys', async () => {
  const h = liveRuns([RUNNING, HELD], 60); await until(() => h.feeds.length === 1 && h.row(1).actions.includes('resume'), 'rows');
  for (let beat = 0; beat < 60; beat++) { h.feeds.at(-1)!.renew(RUNNING); await settle(10); expect(h.row(1).actions).toContain('resume'); }
  expect(h.feeds).toHaveLength(1); let usable = 0;
  for (let beat = 0; beat < 80; beat++) { h.feeds.at(-1)!.renew('new-run'); await settle(10); if (h.row(1).actions.includes('resume')) usable++; }
  expect(h.feeds.length).toBeGreaterThan(1); expect(usable).toBeGreaterThan(20); await h.end();
});

it('a view just read that would draw another row renews it at the same revision: a held pool, a pending cancel, a new diagnosis; the same or an older view does not', async () => {
  const h = liveRuns([RUNNING, HELD], 60), base = h.state[RUNNING]!; await until(() => h.feeds.length === 1 && h.row(1).actions.includes('resume'), 'rows'); h.reads.length = 0;
  const text = () => (h.row(0) as unknown as { spans: { text: string }[] }).spans.map(item => item.text).join('');
  const told = async (over: object, shows: (row: string) => boolean) => {
    h.state[RUNNING] = { ...base, ...over } as RunView; h.feeds[0]!.compare([h.state[RUNNING]!, h.state[HELD]!]);
    expect(h.row(0)).toMatchObject({ actions: [], refreshing: 'refreshing…' }); expect(h.row(1).refreshing).toBeUndefined();
    await until(() => !h.row(0).refreshing, 'read again'); expect(shows(text()), text()).toBe(true);
    h.feeds[0]!.compare([h.state[RUNNING]!, h.state[HELD]!]); expect(h.row(0).refreshing).toBeUndefined();
  };
  const pool = { poolId: 'p1', waiting: [{ taskId: 'task-id', reason: { code: 'pool-held', poolId: 'p1' } }] };
  await told({ pool }, row => row.includes('p1')); await told({}, row => !row.includes('p1')); await told({ cancellationRequested: true }, row => row !== '');
  await told({ progression: { state: 'unknown' } }, row => row.includes('service diagnosis')); expect(h.reads).toEqual(Array(4).fill(RUNNING)); expect(h.feeds).toHaveLength(1);
  h.feeds[0]!.compare([{ ...base, revision: 6, pool } as unknown as RunView, h.state[HELD]!]); expect(h.row(0).refreshing).toBeUndefined(); await h.end();
});

it('a view that comes while its row is being read is not lost: the row stays marked and is read once more', async () => {
  const h = liveRuns([RUNNING, HELD], 60), pool = { poolId: 'p1', waiting: [{ taskId: 'task-id', reason: { code: 'pool-held', poolId: 'p1' } }] };
  await until(() => h.reads.length === 1, 'first read'); h.state[RUNNING] = { ...h.state[RUNNING]!, pool } as unknown as RunView; h.feeds[0]!.compare([h.state[RUNNING]!, h.state[HELD]!]);
  let clean = 0; const text = () => (h.row(0) as unknown as { spans: { text: string }[] }).spans.map(item => item.text).join('');
  for (let beat = 0; beat < 60; beat++) { await settle(5); if (!h.row(0).refreshing && text().includes('[') && !text().includes('p1')) clean++; }
  expect(clean).toBe(0); expect(text()).toContain('p1'); expect(h.reads.filter(id => id === RUNNING)).toHaveLength(2); await h.end();
});

it.each(['en', 'tr'] as const)('/runs names a Run whose record is damaged, keeps the others and their keys, and Enter says what a person can do (%s)', async locale => {
  const words = locale === 'en' ? { row: 'damaged record; Enter says what you can do', next: ['deckent doctor', 'deckent backup', 'Do not edit the ledger by hand'] }
    : { row: 'kayıt bozuk; Enter ne yapabileceğinizi gösterir', next: ['deckent doctor', 'deckent backup'] };
  const h = await open({ ...ports(vi.fn()), inspectRun: async (id: string) => { if (id === HELD) throw ErrorRegistry.createError('RUN_STORE_CORRUPT'); return runs[id] ?? null; } }, locale);
  await until(() => h.stdout.frame.includes(words.row), 'damaged row'); expect(h.stdout.frame).toContain(`${words.row} · ${HELD.slice(0, 8)}`);
  expect(h.stdout.frame).toContain('Fix checkout'); expect(h.stdout.frame).toContain((locale === 'en' ? EN : TR).runControl!.keyHold);
  await press(h, DOWN); expect(h.stdout.frame).not.toContain((locale === 'en' ? EN : TR).runControl!.keyResume); await press(h, '\r');
  await until(() => squeeze(h.stdout.frame).includes(squeeze(words.next[0]!)), 'what to do'); for (const text of [...words.next, HELD]) expect(squeeze(h.stdout.frame)).toContain(squeeze(text));
  expect(h.stdout.frame).toContain('Old report');
});

it('a gap in the events marks every open row until the list is read again', async () => {
  const h = liveRuns([RUNNING, HELD], 20); await until(() => h.feeds.length === 1 && h.row(1).actions.includes('resume'), 'rows');
  h.feeds[0]!.renew(); expect(h.row(0).refreshing).toBeDefined(); expect(h.row(1).refreshing).toBeDefined();
  await until(() => h.feeds.length === 2 && h.row(0).actions.includes('hold') && h.row(1).actions.includes('resume'), 'read again'); await h.end();
});

it('the terminal marks the row when the event arrives, before the snapshot the event asks for', async () => {
  const event = Promise.withResolvers<void>(), snapshot = Promise.withResolvers<void>(), again = Promise.withResolvers<void>(); let blocked = false;
  const h = await open({ ...ports(vi.fn(async () => 'RESULT')), inspectRunObservation: async (id: string) => { if (blocked) await again.promise; return runs[id] as never; },
    readSurfaceSnapshot: async () => { if (blocked) await snapshot.promise; return { scopeId: 'scope-a', denied: [], runs: [runs[RUNNING]!, runs[HELD]!] }; },
    followEvents: async function* () { yield { control: 'start', scopeId: 'scope-a', cursors: { approval: 0, run: 0, worker: 0 } }; await event.promise;
      yield { kind: 'run', scopeId: 'scope-a', sequence: 1, id: RUNNING, text: '' }; await new Promise(() => undefined); } } as unknown as WorklineLedgerPorts);
  await until(() => h.stdout.frame.includes(EN.runControl!.keyHold), 'rows'); blocked = true; event.resolve();
  await until(() => h.stdout.frame.includes('refreshing… Fix checkout'), 'marked'); expect(h.stdout.frame).not.toContain(EN.runControl!.keyHold); expect(h.stdout.frame).not.toContain('refreshing… Ship invoices');
  again.resolve(); await until(() => h.stdout.frame.includes(EN.runControl!.keyHold), 'read again'); snapshot.resolve();
});
