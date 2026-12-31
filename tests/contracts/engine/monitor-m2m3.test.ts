import { describe, expect, it } from 'vitest';
import { bindTaskAcceptance, type RunSnapshot } from '#domain/index.js';
import { dispatchTerminalSchema, extractFailedTests, projectMonitorRun, projectRunWithDismissals, resultBriefSchema, projectResultBrief, type MonitorLedgerAttempt, type MonitorRunEvidence } from '#engine/index.js';
import { accepted, done, evidence, identity } from '../support/accepted-run.js';

/** M2/M3 producer side: the pure failed-test extractor, the close reason / turns / delivery outlook derivation. */
const line = (value: unknown) => `verify-failed-test: ${JSON.stringify(value)}`;

describe('extractFailedTests (M3)', () => {
  it('counts every reporter failure line and keeps only the first N names, bounded and cleaned', () => {
    const out = ['noise', ...Array.from({ length: 22 }, (_, i) => line({ file: `tests/f${i}.test.ts`, test: `suite > case ${i}`, state: 'failed' })), 'verify-evidence: {}'].join('\n');
    const found = extractFailedTests(out, 5)!;
    expect(found.count).toBe(22); expect(found.names).toEqual([0, 1, 2, 3, 4].map(i => `tests/f${i}.test.ts > suite > case ${i}`)); expect(found.truncated).toBe(true);
    expect(extractFailedTests(out, 50)).toMatchObject({ count: 22, truncated: false });
    expect(extractFailedTests(out, 50, false)).toMatchObject({ truncated: true });
  });
  it('names collection and unhandled errors, strips escapes and redacts, bounds a long name', () => {
    const found = extractFailedTests([line({ file: 'tests/x.test.ts', test: null, state: 'collection-error', reason: 'SyntaxError' }), line({ file: null, test: null, state: 'unhandled-error', reason: 'Error' }),
      line({ file: 'a.test.ts', test: `\u001b[31mred\u001b[0m ${'x'.repeat(400)}`, state: 'failed' })].join('\n'), 10)!;
    expect(found.names[0]).toBe('tests/x.test.ts (SyntaxError)'); expect(found.names[1]).toBe('— (Error)');
    expect(found.names[2]).not.toContain('\u001b'); expect(found.names[2]!.length).toBeLessThanOrEqual(200);
  });
  it('negative: no reporter lines, forged non-JSON or non-object lines yield nothing', () => {
    expect(extractFailedTests('FAIL tests/a.test.ts\n# fail 3', 5)).toBeNull();
    expect(extractFailedTests(`${'verify-failed-test: '}not json\n${'verify-failed-test: '}"str"\n${'verify-failed-test: '}null`, 5)).toBeNull();
    expect(extractFailedTests('  verify-failed-test: {"file":"a"}', 5)).toBeNull();
  });
});

const project = (value: MonitorRunEvidence) => projectMonitorRun(value);

describe('delivery outlook of an accepted Run (M2)', () => {
  it('DT-1 shape: accepted work with no retained patch is patch-not-prepared; a retained patch awaits delivery; no work input has nothing to deliver', () => {
    const work = accepted([{ id: 'w', work: true }]);
    expect(project(evidence(work, [done('w', {}, { patchRecorded: false })])).deliveryOutlook).toBe('patch-not-prepared');
    expect(project(evidence(work, [done('w', {}, { patchRecorded: true })])).deliveryOutlook).toBe('awaiting-delivery');
    // An empty patch whose worker put a start's change back is a change to deliver: the accepted measure decides, not the patch's own file count.
    const empty = evidence(work, [done('w', { content: { patch: { state: 'recorded', files: [], fileCount: 0, truncated: false, baseCommit: null } } } as never, { patchRecorded: true })]);
    const measured = (changedFiles: number) => project({ ...empty, run: { ...empty.run, evaluations: [bindTaskAcceptance(work, { schemaVersion: 1, evaluationId: 'e', identity: identity('w'), graphRevision: 1, attemptRevision: 3, criteria: [{ criterionId: 'ok', verdict: 'pass', evidenceIds: ['o'] }], workspaceChange: { schemaVersion: 1, patchDigest: 'a'.repeat(64), changedFiles } })] } }).deliveryOutlook;
    expect([measured(1), measured(0)]).toEqual(['awaiting-delivery', 'none']);
    expect(project(evidence(accepted([{ id: 'v', work: false }]), [done('v', {}, { patchRecorded: false })])).deliveryOutlook).toBe('none');
  });
  it('BeUser M-33: the Run says set aside only when every retained patch was; the wire outlook keeps its value', () => {
    const two = accepted([{ id: 'w', work: true }, { id: 'x', work: true }]), attempts = [done('w', {}, { patchRecorded: true }), done('x', {}, { patchRecorded: true })];
    const shown = (keys: string[]) => { const run = project({ ...evidence(two, attempts), dismissed: new Set(keys) }); return [run.deliveryOutlook, run.deliverySetAside]; };
    expect(shown(['s\0r\0w'])).toEqual(['awaiting-delivery', undefined]);
    expect(shown(['s\0r\0w', 's\0r\0x'])).toEqual(['awaiting-delivery', true]);
    expect(shown(['other\0r\0w', 'other\0r\0x'])).toEqual(['awaiting-delivery', undefined]);
  });
  it('BeUser M-33: inspection marks the set-aside task itself; an unread record set marks nothing and carries its code', async () => {
    const run = accepted([{ id: 'w', work: true }, { id: 'x', work: true }]), e = evidence(run, [done('w', {}, { patchRecorded: true }), done('x', {}, { patchRecorded: true })]);
    const one = await projectRunWithDismissals(e, async () => new Set(['w']));
    expect([one.setAside('w'), one.setAside('x'), one.unread, one.projected.deliveryOutlook]).toEqual([true, false, undefined, 'awaiting-delivery']);
    const failed = await projectRunWithDismissals(e, async () => { throw Object.assign(new Error('x'), { code: 'INTEGRITY_KEY_UNSAFE' }); });
    expect([failed.setAside('w'), failed.unread]).toEqual([false, 'INTEGRITY_KEY_UNSAFE']);
    const mixed = await projectRunWithDismissals(evidence(run, [done('w', {}, { patchRecorded: false }), done('x', {}, { patchRecorded: true })]), async () => new Set(['x']));
    expect(mixed.setAside('x')).toBe(true);
    expect(mixed.projected).toMatchObject({ deliveryStatus: 'patch-not-prepared', deliveryPending: false });
  });
  it('BeUser M-33 wire compatibility: a set-aside brief keeps a deliveryOutlook value an older reader knows, and an older brief still parses', () => {
    const OLDER_OUTLOOKS = ['none', 'patch-not-prepared', 'awaiting-delivery']; // the v1 values before M-33
    const brief = projectResultBrief('a', { verdict: 'accepted' }, null, null, { deliveryOutlook: 'awaiting-delivery', setAside: true });
    expect(OLDER_OUTLOOKS).toContain(brief.deliveryOutlook); expect(brief.schemaVersion).toBe(1);
    const older = { schemaVersion: 1, attemptId: 'a', claimLabel: 'CLAIM', report: null, evaluation: { verdict: 'accepted' }, runDelivery: null, openIssues: null, deliveryOutlook: 'awaiting-delivery' };
    expect(resultBriefSchema.parse(older)).toEqual(older);
    expect(resultBriefSchema.safeParse({ ...older, deliveryOutlook: 'set-aside' }).success).toBe(false); // the set-aside fact never travels as a new outlook value
  });
  it('negative: a missing patch on any accepted work task wins, a receipt suppresses the outlook, unknown evidence and unaccepted Runs give none', () => {
    const two = accepted([{ id: 'w', work: true }, { id: 'x', work: true }]);
    expect(project(evidence(two, [done('w', {}, { patchRecorded: true }), done('x', {}, { patchRecorded: false })])).deliveryOutlook).toBe('patch-not-prepared');
    expect(project(evidence(accepted([{ id: 'w', work: true }]), [done('w', {}, { patchRecorded: false })], { state: 'adopted', commit: null })).deliveryOutlook).toBeUndefined();
    expect(project(evidence(accepted([{ id: 'w', work: true }]), [done('w')])).deliveryOutlook).toBeUndefined();
    const failed = { ...accepted([{ id: 'w', work: true }]), state: { kind: 'terminal', outcome: 'failed', reason: 'completed' }, progress: [{ taskId: 'w', phase: 'failed', unresolvedEffects: false, eligibility: { kind: 'immediate' } }] } as unknown as RunSnapshot;
    expect(project(evidence(failed, [done('w', {}, { patchRecorded: false })])).deliveryOutlook).toBeUndefined();
  });
  it('counts only the current attempt and distinguishes integration, adoption and hidden evidence', () => {
    const run = accepted([{ id: 'w', work: true }]), source = evidence(run, [done('w', {}, { patchRecorded: true })]);
    const read = (state: 'integrated' | 'adopted', generation = 1, deliveryOutputPermitted = true) => {
      const receipt = { state, commit: null };
      return project({ ...source, run: { ...source.run, deliveryOutputPermitted, delivery: receipt,
        deliveryReceipts: [{ identity: { ...identity('w'), generation }, receipt }] } });
    };
    expect(read('adopted', 2)).toMatchObject({ deliveryStatus: 'awaiting-delivery', delivery: { state: 'adopted' } });
    expect(read('integrated').deliveryStatus).toBe('awaiting-delivery');
    expect(read('adopted').deliveryStatus).toBe('delivered');
    expect(read('adopted', 1, false).deliveryStatus).toBe('not-visible');
    expect(project(evidence(run, [done('w')])).deliveryStatus).toBe('unknown');
  });
  it('the shared result brief carries the outlook and failed tests and stays strict', () => {
    const brief = projectResultBrief('a', { verdict: 'accepted' }, null, null, { deliveryOutlook: 'patch-not-prepared', failedTests: { count: 2, names: ['t\u001b[31m > x'], truncated: false } });
    expect(brief).toMatchObject({ deliveryOutlook: 'patch-not-prepared', failedTests: { count: 2, names: ['t > x'] } });
    expect(resultBriefSchema.safeParse({ ...brief, deliveryOutlook: 'invented' }).success).toBe(false);
    expect(projectResultBrief('a', { verdict: 'accepted' })).not.toHaveProperty('deliveryOutlook');
  });
});

describe('worker close narrative (M2)', () => {
  const run = accepted([{ id: 'w', work: false }]);
  const reason = (attempt: MonitorLedgerAttempt) => project(evidence(run, [attempt])).tasks[0]!.lastAttempt!;
  it('derives the close reason from the dispatch terminal and the observation, and turns/outcome from sealed events only', () => {
    expect(reason(done('w')).closeReason).toBe('exit-ok');
    expect(reason(done('w', {}, { terminal: { exitCode: 3, signal: null, interrupted: false } })).closeReason).toBe('exit-error');
    expect(reason(done('w', {}, { terminal: { exitCode: null, signal: 'SIGKILL', interrupted: false } })).closeReason).toBe('signal');
    expect(reason(done('w', {}, { terminal: { exitCode: 0, signal: null, interrupted: true } })).closeReason).toBe('interrupted');
    expect(reason(done('w', { observedKind: 'cancelled' })).closeReason).toBe('cancelled');
    // PRE-34: a recorded exit has no `signal` key at all (strict schema: exit code XOR signal); it closes as an exit, never as a signal.
    const exit = (exitCode: number) => dispatchTerminalSchema.parse({ handle: 'h', exitCode, interrupted: false }) as never;
    expect(reason(done('w', {}, { terminal: exit(0) })).closeReason).toBe('exit-ok');
    expect(reason(done('w', {}, { terminal: exit(3) })).closeReason).toBe('exit-error');
    const events = { provider: 'p', model: 'm', outcome: 'success', turns: 8, durationMs: 1, apiDurationMs: null, tokenUsageRecorded: false } as never;
    expect(reason(done('w', { content: { usage: events, transcript: { state: 'sealed', excerpt: [], truncated: false }, patch: { state: 'missing', files: [], fileCount: null, truncated: false, baseCommit: null }, finalReport: null } }))).toMatchObject({ turns: 8, sessionOutcome: 'success' });
  });
  it('negative: a running attempt has no close reason and no events means no turns or outcome', () => {
    const open = reason(done('w', {}, { terminal: null }));
    expect(open).not.toHaveProperty('closeReason'); expect(open).not.toHaveProperty('turns'); expect(open).not.toHaveProperty('sessionOutcome');
  });
});

describe('exited work awaiting evaluation without a retained patch (M2)', () => {
  const waiting = (work: boolean, patchRecorded: boolean | undefined) => {
    const run = accepted([{ id: 'w', work }]);
    const evaluating = { ...run, state: { kind: 'running' }, progress: [{ taskId: 'w', phase: 'evaluating', unresolvedEffects: false, eligibility: { kind: 'immediate' } }] } as unknown as RunSnapshot;
    return project(evidence(evaluating, [done('w', { evaluationObserved: false }, { patchRecorded })])).blocker;
  };
  it('names a missing patch on a work task; a recorded patch, an unknown record or a task without work input add no detail', () => {
    expect(waiting(true, false)).toMatchObject({ code: 'worker-exited-unevaluated', taskId: 'w', detail: 'patch-missing' });
    expect(waiting(true, true)).toMatchObject({ code: 'worker-exited-unevaluated', detail: null });
    expect(waiting(true, undefined)).toMatchObject({ detail: null }); expect(waiting(false, false)).toMatchObject({ detail: null });
  });
});

it('D1 a prepared or refused candidate still awaits delivery; another task or Attempt cannot hide it', () => {
  const run = accepted([{ id: 'w', work: true }, { id: 'x', work: true }]), base = evidence(run, [done('w', {}, { patchRecorded: true }), done('x', {}, { patchRecorded: true })]);
  const receipt = (task: string, state: 'integrated' | 'delivering' | 'delivered', generation = 1) => ({ identity: { ...identity(task), generation }, receipt: { state, commit: null } });
  for (const state of ['integrated', 'delivering'] as const) {
    const e = { ...base, run: { ...base.run, delivery: { state, commit: null }, deliveryReceipts: [receipt('w', state), receipt('x', 'delivered')] } };
    expect(project(e).deliveryOutlook).toBe('awaiting-delivery');
  }
  const stale = { ...base, run: { ...base.run, deliveryReceipts: [receipt('w', 'delivered', 2), receipt('x', 'delivered')] } };
  expect(project(stale).deliveryOutlook).toBe('awaiting-delivery');
  const settled = { ...base, run: { ...base.run, deliveryReceipts: [receipt('w', 'delivered'), receipt('x', 'delivered')] } };
  expect(project(settled).deliveryOutlook).not.toBe('awaiting-delivery');
});
