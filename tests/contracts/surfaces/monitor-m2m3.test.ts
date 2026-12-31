import { describe, expect, it } from 'vitest';
import type { MonitorRun, MonitorSnapshot } from '#engine/index.js';
import { loadMonitorSurface, renderBriefLines } from '#surfaces/core/monitor/index.js';
import { emptySnapshot, fullSnapshot, OBSERVED_AT } from '../../fixtures/monitor/snapshots.js';

/** M2/M3: worker narrative, typed delivery outlook and failed tests, EN + TR, from fixture snapshots (the producer side is covered by the engine and composition tests). */
const surface = await loadMonitorSurface();
const base = fullSnapshot.installs[0]!.runs.find(run => run.state === 'accepted')!;
const MIN = 60_000;
const snapshotWith = (run: MonitorRun): MonitorSnapshot => ({ ...emptySnapshot, installs: [{ ...emptySnapshot.installs[0]!, runs: [run] }] });
const detail = (snapshot: MonitorSnapshot, locale: 'en' | 'tr') => surface.buildMonitorView(snapshot, locale, true).tabs.runs
  .flatMap(block => block.kind === 'table' ? block.rows : []).flatMap(row => row.detail().map(line => line.map(item => item.text).join(''))).join('\n');
const summaryText = (snapshot: MonitorSnapshot, locale: 'en' | 'tr') => surface.renderMonitorText(snapshot, { locale, width: 200, ascii: true });
const patchless: MonitorRun = { ...base, runId: 'run-dt', delivery: null, deliveryOutlook: 'patch-not-prepared' };

describe('M2 delivery outlook of an accepted Run', () => {
  it('shows a single patch being delivered without prompting a second delivery', () => {
    const run: MonitorRun = { ...base, tasks: base.tasks.slice(0, 1), delivery: { state: 'delivering', commit: null }, deliveryOutlook: 'awaiting-delivery' };
    for (const [locale, active, waiting] of [['en', 'delivering', 'awaiting delivery'], ['tr', 'teslim ediliyor', 'teslim bekliyor']] as const) {
      const snapshot = snapshotWith(run);
      for (const text of [summaryText(snapshot, locale), detail(snapshot, locale)]) {
        expect(text).toContain(active);
        expect(text).not.toContain(waiting);
      }
    }
  });
  it('shows a remaining patch alongside another task’s delivery receipt', () => {
    const run: MonitorRun = { ...base, delivery: { state: 'delivered', commit: '123abcd' }, deliveryOutlook: 'awaiting-delivery' };
    for (const [locale, waiting, delivered] of [['en', 'awaiting delivery', 'delivered'], ['tr', 'teslim bekliyor', 'teslim edildi']] as const) {
      const snapshot = snapshotWith(run), tabs = surface.buildMonitorView(snapshot, locale, true).tabs;
      for (const tab of [tabs.summary, tabs.runs]) {
        const cells = tab.flatMap(block => block.kind === 'table' ? block.rows.flatMap(row => row.cells) : []);
        expect(cells).toContainEqual(expect.objectContaining({ text: waiting, role: 'info' }));
      }
      const text = detail(snapshot, locale);
      expect(text).toContain(waiting);
      expect(text).toContain(delivered);
      expect(text).toContain('123abcd');
      expect(text).toContain('/deliver');
      expect(detail(snapshotWith({ ...run, deliverySetAside: true }), locale)).not.toContain(waiting);
    }
  });
  it('names a prepared-nothing accepted Run as "patch not prepared" in the Runs table, the detail and the summary (EN + TR), without claiming a cause', () => {
    const en = summaryText(snapshotWith(patchless), 'en'), tr = summaryText(snapshotWith(patchless), 'tr');
    expect(en).toContain('patch not prepared'); expect(tr).toContain('yama hazırlanamadı');
    expect(detail(snapshotWith(patchless), 'en')).toContain("Accepted · patch not prepared: no retained patch exists for this Run's accepted work");
    expect(detail(snapshotWith(patchless), 'tr')).toContain('Kabul edildi · yama hazırlanamadı: bu iş');
    expect(detail(snapshotWith(patchless), 'en')).toContain('does not record why'); expect(detail(snapshotWith(patchless), 'en')).not.toMatch(/PATCH_LIMIT|artifacts\.maxBytes/);
    const summary = surface.buildMonitorView(snapshotWith(patchless), 'en', true).tabs.summary.filter(block => block.kind === 'line').map(block => block.line.map(item => item.text).join(''));
    expect(summary).toContain('! run-dt · accepted · patch not prepared');
  });
  it('words each outlook and keeps the receipt for an unprepared patch', () => {
    for (const [outlook, en, tr] of [['none', 'no delivery', 'teslim yok'], ['awaiting-delivery', 'awaiting delivery', 'teslim bekliyor']] as const) {
      const run: MonitorRun = { ...base, runId: 'run-x', delivery: null, deliveryOutlook: outlook };
      expect(summaryText(snapshotWith(run), 'en')).toContain(en); expect(summaryText(snapshotWith(run), 'tr')).toContain(tr);
    }
    const delivered: MonitorRun = { ...base, runId: 'run-y', delivery: { state: 'adopted', commit: null }, deliveryOutlook: 'patch-not-prepared' };
    expect(surface.renderMonitorText(snapshotWith(delivered), { locale: 'en', width: 200, ascii: true })).toContain('adopted');
  });
  it('negative: a Run without an outlook (open, failed, or older reader) shows no delivery claim', () => {
    const plain: MonitorRun = { ...base, runId: 'run-z', delivery: undefined as never };
    const { deliveryOutlook, ...without } = plain as MonitorRun & { deliveryOutlook?: unknown }; void deliveryOutlook;
    const text = summaryText(snapshotWith(without as MonitorRun), 'en');
    expect(text).not.toContain('patch not prepared'); expect(text).not.toContain('awaiting delivery'); expect(text).not.toContain('no delivery');
  });
  it('run inspect / worker brief carries the same outlook and failed tests through the shared brief lines', () => {
    const result = { schemaVersion: 1 as const, attemptId: 'a', claimLabel: 'CLAIM' as const, report: null, evaluation: { verdict: 'accepted' as const }, runDelivery: null, openIssues: null,
      deliveryOutlook: 'patch-not-prepared' as const, failedTests: { count: 7, names: ['a.test.ts > one', 'b.test.ts > two'], truncated: true } };
    const en = renderBriefLines(undefined, result, 'en').join('\n'), tr = renderBriefLines(undefined, result, 'tr').join('\n');
    expect(en).toContain('Accepted · patch not prepared'); expect(tr).toContain('Kabul edildi · yama hazırlanamadı');
    expect(en).toContain('Failed tests: 7 (first 2): a.test.ts > one; b.test.ts > two'); expect(en).toContain('… 5 more not listed');
    expect(tr).toContain('Başarısız testler: 7 (ilk 2)');
    // Walk B8 F1: run inspect's evaluation line reads the worker's report: an unknown acceptance check is one the worker could not confirm.
    const unconfirmed = { ...result, evaluation: { verdict: 'rejected' as const, reason: 'declared-check-not-passed' as const }, report: { schemaVersion: 1 as const, kind: 'native-worker-report' as const,
      status: 'reported' as const, report: { schemaVersion: 1 as const, summary: 's', changedFiles: [], checks: [{ command: 'git diff', outcome: 'unknown' as const, checkId: 'hello', role: 'acceptance' as const }], openIssues: [] } } };
    expect(renderBriefLines(undefined, unconfirmed, 'en')).toContain('Evaluation: rejected · Not accepted: the worker could not confirm its acceptance check.');
    expect(renderBriefLines(undefined, { ...result, deliveryOutlook: undefined, failedTests: undefined }, 'en').join('\n')).toContain('Delivery/landing receipt: not recorded');
    // F-W5: a task not evaluated yet with no report record is still working: no "missing / unreadable" (EN/TR); an evaluated one without a report keeps it.
    const working = { ...result, deliveryOutlook: undefined, failedTests: undefined, evaluation: { verdict: 'pending' as const } };
    expect(renderBriefLines(undefined, working, 'en')).toContain('No final report yet (the Run is still working).'); expect(renderBriefLines(undefined, working, 'tr')).toContain('Henüz son rapor yok (iş hâlâ çalışıyor).');
    expect(renderBriefLines(undefined, working, 'en').join('\n')).not.toContain('missing / unreadable'); expect(en).toContain('Final report claim missing / unreadable');
    // L206: a worker CLI without a report channel is accepted without a report; the person is told so, not "missing / unreadable".
    const silent = { ...result, report: { schemaVersion: 1 as const, kind: 'native-worker-report' as const, status: 'unavailable' as const, reason: 'unsupported' as const } };
    expect(renderBriefLines(undefined, silent, 'en').join('\n')).toContain('offers no report channel, so its result was judged without one'); expect(renderBriefLines(undefined, silent, 'tr').join('\n')).toContain('raporsuz değerlendirildi');
    // A5 #16, B4 F5: a delivered task shows its settled receipt once, without the candidate step or the "not proven" caveat (EN + TR).
    const candidate = { state: 'integrated' as const, commandId: 'cand', targetRef: null, commit: null }, delivered = { state: 'delivered' as const, commandId: 'dlv', targetRef: 'refs/deckent/deliveries/x', commit: 'c'.repeat(40) };
    const landed = { ...result, deliveryOutlook: undefined, failedTests: undefined, runDelivery: { ...delivered, receipts: [candidate, delivered] } } as never;
    const shown = renderBriefLines(undefined, landed, 'en').join('\n');
    expect(shown).toContain('Run receipt · delivered'); expect(shown).not.toContain('candidate ready'); expect(shown).not.toContain('not proven by this receipt alone');
    expect(shown).toContain('Delivered: the receipt above records that delivery; later edits to those files are not tracked here.'); expect(renderBriefLines(undefined, landed, 'tr').join('\n')).toContain('Teslim edildi: yukarıdaki makbuz');
    const brief = { schemaVersion: 1, task: 'T', scopePaths: [], acceptance: null, criteria: [], profile: null, model: null, effort: null, contextRefs: [] } as const;
    for (const locale of ['en', 'tr'] as const) {
      const legacy = { index: 0, channelId: 'fixture', modelId: 'newer', reason: 'WORKER_MODEL_CLI_TOO_OLD' };
      const shown = renderBriefLines({ ...brief, cliSkips: { subscription: false, rows: [legacy] } }, undefined, locale).join('\n');
      expect(shown).toContain(locale === 'en' ? 'The versions were not recorded.' : 'Sürümler kaydedilmedi.');
      expect(shown).toContain('deckent toolchains update --apply');
    }
    expect(renderBriefLines(brief, undefined, 'en').join('\n')).toContain('Requested reasoning effort: none requested; an attempt line names the level that applied when one was recorded.');
  });
  it('BeUser M-33: a set-aside result names its restore command; an unread set-aside record keeps "awaiting delivery" and says why (EN + TR)', () => {
    const result = { schemaVersion: 1 as const, attemptId: 'a', claimLabel: 'CLAIM' as const, report: null, evaluation: { verdict: 'accepted' as const }, runDelivery: null, openIssues: null };
    const ids = { scope: 's', run: 'r', task: 't' };
    expect(renderBriefLines(undefined, { ...result, deliveryOutlook: 'awaiting-delivery', setAside: true }, 'en', ids).join('\n')).toContain('Accepted · patch set aside: it is kept and nothing was delivered. Bring it back from /deliver or: deckent task integration-restore --scope s --run r --task t');
    expect(renderBriefLines(undefined, { ...result, deliveryOutlook: 'awaiting-delivery', setAside: true }, 'tr', ids).join('\n')).toContain('yama kenara kondu');
    const unread = renderBriefLines(undefined, { ...result, deliveryOutlook: 'awaiting-delivery', dismissalUnread: 'AUDIT_UNAVAILABLE' }, 'en', ids).join('\n');
    expect(unread).toContain('awaiting delivery'); expect(unread).toContain('Set-aside records could not be read (AUDIT_UNAVAILABLE)');
    // A4: an undelivered accepted result names /deliver and a filled review command, with no placeholder (EN + TR).
    expect(renderBriefLines(undefined, { ...result, deliveryOutlook: 'awaiting-delivery' }, 'en', ids).join('\n')).toContain('awaiting delivery: nothing has been delivered yet. Deliver it with /deliver in deckent; to review the change first: `deckent task patch-preview --scope s --run r --task t`');
    expect(renderBriefLines(undefined, { ...result, deliveryOutlook: 'awaiting-delivery' }, 'tr', ids).join('\n')).toContain('deckent içinde /deliver ile teslim edin');
  });
});

describe('M2 worker narrative', () => {
  const task = base.tasks[0]!;
  const run = (over: Partial<NonNullable<typeof task.lastAttempt>>): MonitorRun => ({ ...base, tasks: [{ ...task, lastAttempt: { ...task.lastAttempt!, startedAtMs: OBSERVED_AT - 5 * MIN, endedAtMs: OBSERVED_AT - 4 * MIN, ...over } }] });
  it('tells provider/model, start, finish with duration, turns and close reason in EN and TR', () => {
    const closed = run({ provider: 'cli-a', model: 'model-q', exitCode: 0, closeReason: 'exit-ok', turns: 8, sessionOutcome: 'success', endedAtSource: 'sealed' });
    expect(detail(snapshotWith(closed), 'en')).toMatch(/worker cli-a\/model-q \| started \d\d:\d\d:\d\dZ \| finished \d\d:\d\d:\d\dZ \(1 min 0 s\) \| 8 turns \| closed: exited normally \| session: completed/);
    expect(detail(snapshotWith(closed), 'tr')).toMatch(/işçi: cli-a\/model-q \| başladı \d\d:\d\d:\d\dZ \| bitti \d\d:\d\d:\d\dZ \(1 dk 0 sn\) \| 8 tur \| kapanış: normal çıkış \| oturum: tamamlandı/);
    expect(detail(snapshotWith(run({ closeReason: 'exit-error', exitCode: 2 })), 'en')).toContain('closed: exited with code 2');
    expect(detail(snapshotWith(run({ closeReason: 'cancelled' })), 'en')).toContain('closed: cancelled');
  });
  it('negative: no proven times means no narrative, and an unproven end or missing turns is never invented', () => {
    const none = detail(snapshotWith(run({ startedAtMs: null, endedAtMs: null })), 'en');
    expect(none).not.toContain('worker claude/'); expect(none).not.toMatch(/\bturns\b/);
    const open = detail(snapshotWith(run({ endedAtMs: null })), 'en');
    expect(open).toContain('end not proven'); expect(open).not.toContain('turns'); expect(open).not.toContain('closed:');
  });
});

describe('M3 failed tests on a failed verification Run', () => {
  const failed = fullSnapshot.installs[0]!.runs.find(run => run.state === 'failed')!;
  const withTests = (failedTests: NonNullable<NonNullable<MonitorRun['tasks'][number]['lastAttempt']>['failedTests']>): MonitorRun => ({ ...failed,
    tasks: failed.tasks.map(task => task.phase === 'failed' ? { ...task, lastAttempt: { ...task.lastAttempt!, failedTests } } : task) });
  it('shows the true count and only the first names, in the detail and the summary (EN + TR)', () => {
    const run = withTests({ count: 22, names: ['tests/a.test.ts > one', 'tests/b.test.ts > two'], truncated: true });
    const en = detail(snapshotWith(run), 'en'), tr = detail(snapshotWith(run), 'tr');
    expect(en).toContain('failed tests: 22 (showing 2)'); expect(en).toContain('x tests/a.test.ts > one'); expect(en).toContain('… 20 more not listed');
    expect(tr).toContain('başarısız test: 22 (2 tanesi gösteriliyor)'); expect(tr).toContain('… 20 test daha listelenmedi');
    expect(summaryText(snapshotWith(run), 'en')).toContain('22 failed tests, first: tests/a.test.ts > one');
    expect(summaryText(snapshotWith(run), 'tr')).toContain('22 test başarısız, ilki: tests/a.test.ts > one');
    expect(en).not.toContain('tests/c.test.ts');
  });
  it('a partial recorded output says the list may be incomplete; no failed tests means no such lines', () => {
    expect(detail(snapshotWith(withTests({ count: 1, names: ['t > x'], truncated: true })), 'en')).toContain('the recorded output is partial');
    expect(detail(snapshotWith(failed), 'en')).not.toContain('failed tests:');
  });
});

describe('M2 blocker detail for exited work without a patch', () => {
  it('words patch-missing in EN and TR instead of the raw code', () => {
    const waiting: MonitorRun = { ...base, runId: 'run-w', state: 'waiting', delivery: null, blocker: { code: 'worker-exited-unevaluated', taskId: 'build', sinceMs: OBSERVED_AT - 3 * MIN, detail: 'patch-missing' } };
    expect(detail(snapshotWith(waiting), 'en')).toContain('worker exited, not evaluated (no patch prepared yet)');
    expect(detail(snapshotWith(waiting), 'tr')).toContain('yama henüz hazırlanmadı'); expect(detail(snapshotWith(waiting), 'en')).not.toContain('patch-missing');
  });
});

/** PRE-1 B3 (owner 2026-10-20 "Önerilen yol"): an exit-code acceptance is never shown as a plain "accepted" evaluation line. */
describe('the evaluation line says what an acceptance rests on', () => {
  const task = (evaluators: readonly { id: string; version: number }[]) => ({ schemaVersion: 1 as const, task: 'Add a note', scopePaths: null, acceptance: null,
    criteria: evaluators.map((evaluator, index) => ({ id: `c${index}`, description: 'Process exit alone is not durable proof.', evaluator })),
    profile: null, model: null, effort: null, contextRefs: [] });
  const result = (verdict: 'accepted' | 'accepted-unverified' | 'rejected' | 'unknown') => ({ schemaVersion: 1 as const, attemptId: 'a', claimLabel: 'CLAIM' as const,
    report: null, evaluation: { verdict }, runDelivery: null, openIssues: null });
  const exit = { id: 'process-exit', version: 1 }, operation = { id: 'operation-evidence', version: 1 };
  const evaluation = (lines: string[]) => lines.find(line => line.startsWith('Evaluation') || line.startsWith('Değerlendirme'))!;
  it('qualifies an exit-code acceptance with the shared label (EN/TR), once per distinct evaluator', () => {
    expect(evaluation(renderBriefLines(task([exit, exit]), result('accepted'), 'tr'))).toMatch(/· çıkış kodu · içerik bağımsız doğrulanmadı$/);
    expect(evaluation(renderBriefLines(task([exit]), result('accepted'), 'en'))).toMatch(/· exit code · content not independently verified$/);
    expect(evaluation(renderBriefLines(task([exit, operation]), result('accepted'), 'en')))
      .toContain('exit code · content not independently verified; operation record read back by the system · checked by the system, not by the worker\'s claim');
  });
  it('negative: a non-accepted verdict, a model-unverified acceptance and a brief without criteria keep their line unchanged', () => {
    for (const verdict of ['rejected', 'unknown', 'accepted-unverified'] as const) {
      expect(evaluation(renderBriefLines(task([exit]), result(verdict), 'en'))).not.toContain('exit code');
    }
    expect(evaluation(renderBriefLines(task([]), result('accepted'), 'en'))).not.toContain('exit code');
    expect(evaluation(renderBriefLines(undefined, result('accepted'), 'en'))).not.toContain('exit code');
  });
});
