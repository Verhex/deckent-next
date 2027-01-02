import { SLASH_WINDOW_TEST_LABELS } from '../support/slash-window-labels.js';
import { withSurfaceSnapshot } from '#surfaces/core/terminal-admin/index.js';
import { decisionArmLabels } from '#surfaces/core/cli-human/index.js';
import { returnToCard } from '../support/workline-harness.js';
import { panelFixture } from '../support/workline-panel-fixture.js';
import { PassThrough, Writable } from 'node:stream';
import { createElement } from 'react';
import { render } from 'ink';
import { vi, afterEach, describe, expect, it } from 'vitest';
import { CardLetterDelay, DECISION_ARM_DEFAULT, DECISION_REPEAT_MS } from '#surfaces/core/terminal-window/index.js';
import { WorklineApp, WorklinePaletteProvider, resolveWorklinePalette, type WorklineLabels, type WorklineProps, type WorklineApproval,
  type WorkSurfaceLabels } from '#surfaces/core/terminal/index.js';
import type { RunProposalResult, RunView, WorkerObservationReport } from '#engine/index.js';
import { mcpPrincipalRef, type ApprovalRecord } from '#domain/index.js';
import { snapshotKnownSecrets, ErrorRegistry } from '#platform/index.js';
import { startApprovedWork } from '#surfaces/core/run-planning/index.js';
import { workSurfaceLabels } from '#surfaces/core/work-labels/index.js';
import { WORKER_LINE_EN as EN } from '../support/worker-line-labels.js';

/** The real EN window catalog (TS-WINDOW / T-APPROVAL-WINDOW); the older fields keep their probe tokens. */
const EN_WORK = workSurfaceLabels('en');
const work: WorkSurfaceLabels = { jobs: EN_WORK.jobs, workerLine: EN, panel: { title: 'LIVE-PANEL', more: '+{count} MORE' }, unavailable: 'UNWIRED',
  transcriptUsage: 'T-USAGE', transcriptNotFound: 'T-NOTFOUND {ref}', transcriptNoAttempt: 'T-NOATTEMPT {ref}', transcriptHeader: 'T-HEADER {n} {attempt}',
  approvalsNone: 'A-NONE', approvalItem: 'A-ITEM {n} {id} {summary}', approvalsTruncated: 'A-TRUNC {pages}', approvalNotFound: 'A-NOTFOUND {ref}',
  approvalTitle: 'A-TITLE', approvalSubject: 'A-SUBJECT {id} {run} {task} {requester}', approvalPreviewMore: 'A-PREVIEW-MORE {count}', approvalExpires: 'A-EXPIRES {duration}', approvalPrompt: 'A-PROMPT',
  approvalPending: 'A-PENDING', approvalAllowed: 'A-ALLOWED {id}', approvalDenied: 'A-DENIED {id}', approvalUnsettled: 'A-UNSETTLED {id}', approvalMore: 'A-MORE {count}',
  approvalNotify: 'A-NOTIFY {count}', approvalNotifyPartial: EN_WORK.approvalNotifyPartial, approvalCountUnknown: EN_WORK.approvalCountUnknown, approvalPollFailed: 'A-POLLFAIL', approvalCard: { risk: 'R-RISK {risk} {undo}', notDeclared: 'R-UNDECLARED', onExpiry: 'R-NOTHING-RUNS', assuranceTurnHere: 'R-TURN-HERE',
    assuranceTurnElsewhere: 'R-TURN-ELSEWHERE', assurancePeer: 'R-PEER', assuranceOther: 'R-OTHER {level}' },
  approvalStanding: { covers: 'S-COVERS {pattern}', promptBoth: 'S-PROMPT-BOTH', promptSession: 'S-PROMPT-SESSION', promptAlways: 'S-PROMPT-ALWAYS', savedSession: 'S-SAVED-SESSION {id}',
    savedAlways: 'S-SAVED-ALWAYS {id}', unconfirmedSession: 'S-UNCONFIRMED {id} {reason}', notSavedSession: 'S-NOT-SAVED-SESSION {id} {reason}', notSavedAlways: 'S-NOT-SAVED-ALWAYS {id} {reason}' }, cancelUsage: 'C-USAGE', cancelTitle: 'C-TITLE {run}',
  cancelDetail: 'C-DETAIL {revision} {phases}', cancelAlreadyRequested: 'C-ALREADY', cancelPrompt: 'C-PROMPT', cancelPending: 'C-PENDING', cancelKept: 'C-KEPT {run}', live: EN_WORK.live, window: EN_WORK.window, approvalWindow: EN_WORK.approvalWindow };
const labels: WorklineLabels = { banner: 'BANNER', prompt: '> ', statusReady: 'READY', statusBusy: 'BUSY', statusCancelling: 'CANCELLING',
  hint: 'HINT', roleUser: 'you', roleAssistant: 'bot', runCard: 'Run', workerCard: 'Worker', watchFailed: 'WATCH-FAILED', commandUnavailable: 'NO-PORT {part}',
  ledgerUnavailable: 'NO-LEDGER', runNotFound: 'NO-RUN', workersEmpty: 'NO-WORKERS', runsEmpty: 'NO-RUNS', serviceRestartUnavailable: 'NO-RESTART', queued: 'QUEUED', runUsage: 'USAGE',
  statusLine: 'STATUS-LINE', unknownCommand: 'UNKNOWN', work, decisionArm: decisionArmLabels('en'),
  render: { assistant: 'bot', thinking: 'THINKING {tokens} tok {seconds}s', thought: 'THOUGHT {seconds}s {tokens} tok', elapsed: '{seconds}s',
    tokens: '{prompt} in {completion} out', reasoningTokens: '{count} reasoning', truncated: 'TRUNCATED', cancelled: 'CANCELLED', failed: 'FAILED',
    code: 'code', moreAbove: '{count} more above', queued: '{count} queued' },
  composer: { pasteChip: '[PASTE {lines}]', search: 'SEARCH', exitArmed: 'EXIT-ARMED', shortcuts: 'KEYS\nENTER-SENDS', slash: { 'terminal.slash.run': 'RUN-DESC', 'terminal.slash.runArgument': '<RUN-ID>' } } };

class Screen extends Writable {
  text = '';
  /** Ink debug mode writes every frame whole (all static rows + the dynamic region) in one write. */
  frame = '';
  readonly isTTY = true; readonly columns = 220; readonly rows = 60;
  override _write(chunk: Buffer, _encoding: string, done: () => void) {
    const text = chunk.toString('utf8'); this.text += text;
    // A bare mode toggle (bracketed paste on/off when input ownership moves between a window and the composer) is not a frame.
    if (text.replaceAll('\u001B[?2004h', '').replaceAll('\u001B[?2004l', '') !== '') this.frame = text;
    done();
  }
}
function keyboard() {
  const stdin = Object.assign(new PassThrough(), { isTTY: true, setRawMode() { return stdin; }, ref() { return stdin; }, unref() { return stdin; } });
  return stdin;
}
/** The approval window's EN catalog strings these tests look for (T-APPROVAL-WINDOW). */
// TERMINAL-SABIT-DUZEN slice 2: the answers are list rows that name their letters; the hint row names Esc deny.
const W = { title: 'Approval needed ·', once: 'Yes, once (y)', deny: 'Esc deny', session: 'Yes, for this session', always: 'Always allow in this project', no: 'No (n)',
  covers: 's: your answer is remembered for' } as const;
const settle = (ms = 30) => new Promise(resolve => setTimeout(resolve, ms));
async function until(check: () => boolean, label: string) {
  for (let attempt = 0; attempt < 300; attempt++) { if (check()) return; await settle(10); }
  throw new Error(`timed out waiting for ${label}`);
}
const mounted: Array<{ unmount(): void }> = [];
afterEach(() => { for (const instance of mounted.splice(0)) instance.unmount(); });

function mount(props: Partial<WorklineProps>, letterMs = 10) {
  const stdout = new Screen(), stdin = keyboard();
  const instance = render(createElement(CardLetterDelay.Provider, { value: letterMs }, createElement(WorklinePaletteProvider, { palette: resolveWorklinePalette('none'), children: createElement(WorklineApp, {
    labels, target: 'scope-a · model', systemPrompt: 'SYSTEM', historyMessages: 4, errorText: (error: unknown) => `ERR:${(error as Error).message}`,
    completeTurn: async () => 'unused', decisionArmMs: 0, ...props, ...panelFixture(props),
  }) })), { stdout: stdout as unknown as NodeJS.WriteStream, stdin: stdin as unknown as NodeJS.ReadStream, debug: true, exitOnCtrlC: false, patchConsole: false });
  mounted.push(instance);
  const type = async (text: string) => { for (const char of text) { stdin.write(char); await settle(2); } };
  const frame = () => stdout.frame;
  const count = (text: string) => stdout.frame.split(text).length - 1;
  /** Waits until a decision card is on screen and its key handler is subscribed (effects run after the frame is written). */
  const card = async (text: string, label: string) => { await until(() => frame().includes(text), label).catch(error => { throw new Error(`${String(error)}\n${frame()}`); }); await settle(40); };
  return { stdout, stdin, instance, type, frame, count, card };
}

const identity = (attemptId: string) => ({ scopeId: 'scope-a', runId: 'r', taskId: `t-${attemptId}`, attemptId, generation: 1, layoutRevision: 'l' });
function report(now: number): WorkerObservationReport {
  const usage = (tokens: number) => ({ provider: 'claude', model: 'claude-model', outcome: 'running', dropped: 0, unmapped: 0, cacheReadRatio: 0.5,
    tokens: { input: tokens / 2, output: 0, cacheRead: tokens / 2, cacheWrite: 0, thinking: null } });
  return { schemaVersion: 1, observedAt: now, scopeId: 'scope-a', control: 'observe-only', sources: [{ workers: [
    { taskId: 't-a1', identity: identity('a1'), provider: 'claude', process: 'running', authority: 'next-ledger',
      files: { provider: 'claude', eventsTruncated: false, activity: { phase: 'editing', target: 'src/x.ts', detail: null, atMs: 1, receivedAt: now - 12_000 }, usage: usage(18_400) } },
    { taskId: 't-a2', identity: identity('a2'), provider: 'codex', process: 'running', authority: 'next-ledger',
      files: { provider: 'codex', eventsTruncated: false, activity: { phase: 'starting', target: null, detail: null, atMs: 0, receivedAt: now - 2_000 },
        usage: { ...usage(0), provider: 'codex', model: null, cacheReadRatio: null, unmapped: 4 } } },
    { taskId: 'legacy-1', identity: null, provider: 'docker', process: 'running', authority: 'legacy-activity', files: null },
  ] }] } as unknown as WorkerObservationReport;
}
const baseLedger = { scopeId: 'scope-a', async listWorkers() { return report(Date.now()); }, async inspectRun() { return null; } };

describe('work surface: live worker panel', () => {
  it('shows human-readable worker lines in the live window fed only by the heartbeat poll', async () => {
    const polls: number[] = [];
    const view = mount({ pollMs: 60, ledger: { ...baseLedger, async listWorkers() { polls.push(performance.now()); return report(Date.now()); } } });
    await view.type('/tasks\r');
    await until(() => view.stdout.text.includes('LIVE-PANEL'), 'panel');
    // The window may open before its first poll answers (an empty list for one frame); the first read fills it in place.
    await until(() => view.stdout.text.includes('Task 1 · claude'), 'first poll in the window');
    expect(view.stdout.text).toContain('Task 1 · claude claude-model · editing src/x.ts · 12 s ago · 18.4k tokens (cache 50%)');
    expect(view.stdout.text).toContain('Task 2 · codex · starting · 2 s ago · 4 provider events not itemized yet');
    expect(view.stdout.text).toContain('Task 3 · docker · running');
    await settle(400);
    // Single-flight polls never run faster than the heartbeat: at most one per interval after the first. Intervals use the
    // monotonic clock: the WSL wall clock steps back by seconds (a -2877 ms interval was observed in a full verify).
    for (let index = 1; index < polls.length; index++) expect(polls[index]! - polls[index - 1]!).toBeGreaterThanOrEqual(55);
    // Esc closes the window and stops the watch; the conversation gets no line about a window.
    view.stdin.write('\u001B');
    await until(() => !view.frame().includes('LIVE-PANEL'), 'window closed when the watch stops'); await settle(40); expect(view.frame()).not.toContain('◆ deckent ·');
  });

  it('shows the live line in the /workers list window', async () => {
    const view = mount({ ledger: baseLedger });
    await view.type('/workers\r');
    await until(() => view.stdout.text.includes('Task 2'), 'cards');
    expect(view.stdout.text).toContain('Task 1 · claude claude-model · editing src/x.ts');
  });
});

describe('work surface: /transcript', () => {
  it('picks a worker and shows the sealed transcript in a window, preserving read-output policy denial', async () => {
    const asked: string[] = [];
    const view = mount({ ledger: { ...baseLedger, async inspectTranscript(attempt) {
      asked.push(attempt.attemptId); if (attempt.attemptId === 'a2') throw new Error('POLICY_DENIED'); return 'RENDERED-TIMELINE';
    } } });
    await view.type('/transcript\r'); await view.card('> Task 1', 'worker picker'); await view.type('\r');
    await view.card('RENDERED-TIMELINE', 'transcript window'); expect(view.frame()).toContain('T-HEADER 1 a1');
    view.stdin.write('\u001B'); await until(() => !view.frame().includes('RENDERED-TIMELINE'), 'transcript closed'); await settle(40);
    await view.type('/transcript\r'); await view.card('> Task 1', 'second picker'); view.stdin.write('\u001B[B'); await settle(30); await view.type('\r');
    await view.card('ERR:POLICY_DENIED', 'policy denial window'); view.stdin.write('\u001B');
    expect(asked).toEqual(['a1', 'a2']);
  });

  it('reports unwired work commands inside windows', async () => {
    const view = mount({ ledger: baseLedger });
    for (const command of ['/transcript', '/approvals', '/cancel']) {
      await view.type(`${command}\r`); await view.card('UNWIRED', 'unavailable window');
      expect(view.frame()).toContain(work.jobs!.hints); view.stdin.write('\u001B'); await settle(60);
    }
  });

});

function approval(id: string, patch: Partial<WorklineApproval> = {}): WorklineApproval {
  return { approvalId: id, runId: 'run-1', taskId: 'task-1', summary: `summary ${id}`, requester: 'svc', revision: 0, status: 'pending', decision: null,
    expiresAt: Date.now() + 600_000, ...patch };
}

describe('work surface: approvals', () => {
  function approvals(initial: WorklineApproval[]) {
    const records = new Map(initial.map(item => [item.approvalId, item]));
    const decisions: Array<{ id: string; revision: number; decision: string }> = [];
    let lists = 0;
    const ledger = { ...baseLedger,
      async listApprovalPage() { lists++; return { items: [...records.values()], nextAfter: null }; },
      async decideApproval(target: Pick<WorklineApproval, 'approvalId' | 'revision'>, decision: 'allow' | 'deny') {
        decisions.push({ id: target.approvalId, revision: target.revision, decision });
        const next = { ...records.get(target.approvalId)!, status: 'decided' as const, revision: 1, decision };
        records.set(target.approvalId, next); return { ...next, startWork: async () => ({ text: `A-STARTED ${target.approvalId.slice(0, 8)}` }) };
      } };
    return { ledger, decisions, records, lists: () => lists };
  }

  it('opens the named approval only after a complete answer, without taking a draft or approving on Enter', async () => {
    for (const scenario of ['stop', 'length', 'draft', 'gone', 'error', 'cancelled', 'repeat', 'choice'] as const) {
      const fake = approvals([approval('first'), approval('second')]), gate = Promise.withResolvers<void>();
      let started = false;
      const view = mount({ labels: { ...labels, windows: SLASH_WINDOW_TEST_LABELS }, ledger: fake.ledger, async *streamTurn() {
        started = true;
        const step = { operation: 'approvals.open', scopeId: 'scope-a', targets: [{ id: 'second', revision: 0 }, ...(scenario === 'choice' ? [{ id: 'first', revision: 0 }] : [])] } as const;
        yield { kind: 'person-step', named: true, callId: 'one', step };
        if (scenario === 'repeat') yield { kind: 'person-step', named: true, callId: 'one', step };
        await gate.promise;
        yield { kind: 'text', text: 'ANSWER' };
        yield { kind: 'done', finish: scenario === 'length' || scenario === 'error' || scenario === 'cancelled' ? scenario : 'stop' };
      } });
      await view.type('evet onayla\r'); await until(() => started, 'started');
      if (scenario === 'draft') await view.type('new text');
      if (scenario === 'gone') fake.records.delete('second');
      gate.resolve(); await until(() => view.stdout.text.includes('ANSWER'), 'finished'); await settle(100);
      if (scenario === 'choice') {
        await view.card('> A-ITEM 1 first', 'choose among visible records');
        view.stdin.write('\u001b[B'); await settle(40); await view.type('\r'); await view.card('Approval: second', 'picked card');
        expect(fake.decisions).toHaveLength(0); view.instance.unmount(); continue;
      }
      if (scenario === 'stop') { await view.card('summary second', 'right card'); await view.type('\r\r'); await settle(); }
      else expect(view.stdout.text, scenario).not.toContain('summary second');
      if (scenario === 'repeat' || scenario === 'length') expect.soft(view.stdout.text, scenario).toContain(scenario === 'repeat' ? 'multiple requests' : 'answer was incomplete');
      expect(view.stdout.text).not.toContain('summary first'); expect(fake.decisions.some(item => item.decision === 'allow')).toBe(false);
      view.instance.unmount();
    }
  });

  // The whole output after a yes whose job did not start: the terminal's own line says once that the decision is recorded.
  it.each((['en', 'tr'] as const).flatMap(locale => (['own', 'ai'] as const).map(who => [locale, who] as const)))('a yes without a start says once that it is recorded (%s, %s)', async (locale, who) => {
    const fake = approvals([approval('plan-1')]), person = { id: 'me', issuer: 'host', subject: 'me' }, requester = who === 'own' ? person : mcpPrincipalRef(person), real = workSurfaceLabels(locale);
    const record = { request: { schemaVersion: 3, approvalId: 'plan-1', scopeId: 's', subject: { kind: 'run-create', runId: 'r', commandId: 'c' }, requester }, decision: { decision: 'allow', actor: person } } as unknown as ApprovalRecord;
    const stored = { schemaVersion: 1, proposal: { status: 'pending', reason: null, approval: { approvalId: 'plan-1', expiresAt: 1 }, proposal: { scopeId: 's', runId: 'r' } }, run: null } as unknown as RunProposalResult;
    const startWork = () => startApprovedWork(record, { inspectRunProposal: async () => stored, proposeRun: async () => { throw ErrorRegistry.createError('RUNTIME_SERVICE_BUILD_MISMATCH'); }, inspectServiceBuild: async () => 'other' }, '/unused', {}, locale);
    const ledger = { ...fake.ledger, async decideApproval(...args: Parameters<typeof fake.ledger.decideApproval>) { return { ...await fake.ledger.decideApproval(...args), startWork }; } };
    const view = mount({ labels: { ...labels, work: { ...work, approvalAllowed: real.approvalAllowed } }, ledger, pollMs: 60, approvalPollMs: 10_000, maxTrackedRuns: 4 });
    await view.type('/approvals\r'); await view.card('> A-ITEM 1 plan-1', 'picker'); await view.type('\r'); await view.card('Approval: plan-1', 'card'); await view.type('y'); await until(() => /deckent\s+(?:┃\s+)?runtime\s+(?:┃\s+)?restart/u.test(view.frame()), 'outcome');
    expect(view.frame().match(/recorded|kaydedildi/giu), view.frame()).toHaveLength(1);
  });

  it.each([['en', 'Denied and recorded: job plan'], ['tr', 'Reddedildi ve kaydedildi: iş planı']] as const)('the line of a plan decision names the plan, never the first words of its card (%s)', async (locale, line) => {
    const fake = approvals([{ ...approval('plan-1'), plan: true, summary: 'If you approve, a second job will start.' }]), real = workSurfaceLabels(locale);
    const view = mount({ labels: { ...labels, work: { ...work, approvalDenied: real.approvalDenied, decidedPlan: real.decidedPlan } }, ledger: fake.ledger, pollMs: 60, approvalPollMs: 10_000, maxTrackedRuns: 4 });
    await view.type('/approvals\r'); await view.card('> A-ITEM', 'picker'); await view.type('\r'); await until(() => view.frame().includes('second job'), 'card'); await settle(60); await view.type('n');
    await until(() => fake.decisions.length > 0, 'denied'); await settle(60);
    expect(view.frame()).toContain(line); expect(view.frame()).not.toContain('If you approve');
  });

  it('a known secret that crosses the cut of the decision line is hidden whole', async () => {
    const secret = 'KNOWN-canary-7f3a91c2-long-value', known = snapshotKnownSecrets([{ name: 'DECIDED_TEST', value: secret }]);
    const fake = approvals([{ ...approval('plan-1'), summary: `${'x'.repeat(60)} ${secret}` }]), real = workSurfaceLabels('en');
    const view = mount({ labels: { ...labels, work: { ...work, approvalDenied: real.approvalDenied } }, knownSecrets: known, ledger: fake.ledger, pollMs: 60, approvalPollMs: 10_000, maxTrackedRuns: 4 });
    await view.type('/approvals\r'); await view.card('> A-ITEM', 'picker'); await view.type('\r'); await until(() => view.frame().includes('xxxx'), 'card'); await settle(60); await view.type('n');
    await until(() => view.frame().includes('Denied and recorded'), 'the line'); await settle(60);
    expect(view.frame()).not.toContain('KNOWN-');
  });

  // Owner 373: a plan card whose yes also grants a delivery permit offers "start, ask me at each delivery"; the permit is taken out before the yes.
  it.each([['lesser', 1, false], ['limits', 2, false], ['failed withdrawal', 1, true]] as const)('a plan card with a permit has three answers (%s)', async (kind, keys, fails) => {
    const fake = approvals([approval('plan-1')]), order: string[] = [], followed: string[] = [];
    const ledger = { ...fake.ledger, async inspectRun(runId: string) { followed.push(runId); return null; }, offersPermit: async () => true, async withdrawPermit({ runId }: { runId: string }) { order.push(`withdraw:${runId}`); if (fails) throw new Error('not recorded'); },
      async decideApproval(...args: Parameters<typeof fake.ledger.decideApproval>) { order.push(args[1]); return { ...await fake.ledger.decideApproval(...args), startWork: async () => ({ text: 'A-STARTED plan-1', run: { runId: 'started-run', scopeId: 'scope-a', revision: 1, cancellationRequested: false, state: { kind: 'running' }, tasks: [{ phase: 'active' }] } as unknown as RunView }) }; } };
    const view = mount({ labels: { ...labels, work: workSurfaceLabels('en') }, ledger, pollMs: 60, approvalPollMs: 10_000, maxTrackedRuns: 4 }), run = approval('plan-1').runId;
    await view.type('/approvals\r'); await until(() => fake.lists() > 0 && view.frame().includes('> 1.'), 'picker');
    await view.instance.waitUntilRenderFlush(); await settle(30); await view.type('\r');
    await until(() => view.frame().includes('Yes, start with these limits') && view.frame().includes('Start, ask me at each delivery') && !view.frame().includes('Yes, once'), 'three answers'); await settle(60);
    for (let up = 0; up < keys; up++) { await view.type('\u001b[A'); await settle(30); }
    await view.type('\r'); await until(() => order.length > 0, 'answered'); await settle(60);
    expect(order).toEqual(kind === 'limits' ? ['allow'] : fails ? [`withdraw:${run}`] : [`withdraw:${run}`, 'allow']);
    expect(view.stdout.text.includes('A-STARTED plan-1')).toBe(!fails); // both yes answers start the job and follow it; a failed withdrawal starts nothing
    if (!fails) await until(() => followed.includes('started-run'), 'the started job is followed'); else expect(followed).not.toContain('started-run');
  });

  it.each([
    ['en', 'y', 'Approved and recorded: summary 7a48a7f0'],
    ['tr', 'n', 'Reddedildi ve kaydedildi: summary 7a48a7f0'],
  ] as const)('%s: the decision notice is one plain line that names the work; the approval id stays in the card details and the record', async (locale, key, primary) => {
    const id = '7a48a7f0-1b2c-4d3e-8f90-a1b2c3d4e5f6';
    const fake = approvals([approval(id, { summary: 'summary 7a48a7f0' })]);
    const view = mount({ labels: { ...labels, work: workSurfaceLabels(locale) }, ledger: fake.ledger, pollMs: 10_000 });
    await view.type('/approvals\r');
    await until(() => fake.lists() > 0 && view.frame().includes('> 1.'), 'picker');
    await view.instance.waitUntilRenderFlush(); await settle(30);
    await view.type('\r');
    await until(() => view.frame().includes(id), 'approval window with the id in its details'); await settle(40);
    await view.type(key);
    await until(() => view.stdout.text.includes(primary), 'decision notice');
    const rows = view.frame().split('\n');
    const head = rows.findIndex(row => row.includes(primary));
    expect(rows[head]).not.toContain(id);
    expect(rows[head]).toContain('◆ deckent ·');
    expect(view.frame()).not.toContain(id);
  });

  it('F6: an allowed setting needs the original command to apply, a denial does not', async () => {
    for (const [locale, key, next] of [['en', 'y', 'Run the same command again'], ['tr', 'y', 'Aynı komutu yeniden çalıştırın'], ['en', 'n', 'Run the same command again']] as const) {
      const fake = approvals([approval('setting', { config: { action: 'set', layer: 'project', keyPath: 'terminal.theme', ruleId: 'company' } })]);
      const view = mount({ labels: { ...labels, work: workSurfaceLabels(locale) }, ledger: fake.ledger, pollMs: 10_000 });
      await view.type('/approvals\r');
      await until(() => fake.lists() > 0 && view.frame().includes('> 1.'), 'picker');
      await view.instance.waitUntilRenderFlush(); await settle(30); await view.type('\r');
      await until(() => view.frame().includes('terminal.theme'), 'setting card'); await settle(40);
      await view.type(key); await until(() => fake.decisions.length === 1, 'decision'); await settle(60);
      expect(view.stdout.text.includes(next)).toBe(key === 'y');
      view.instance.unmount();
    }
  });

  it('lists pending approvals and decides one card at a time: y approves, "a" never approves, Enter and Esc deny', async () => {
    const fake = approvals([approval('ap-1'), approval('ap-2'), approval('ap-3'), approval('done', { status: 'decided', revision: 1, decision: 'allow' })]);
    const view = mount({ ledger: fake.ledger, pollMs: 10_000 });
    await view.type('/approvals\r');
    await until(() => view.frame().includes('> A-ITEM 1 ap-1 summary ap-1') && view.frame().includes('A-ITEM 2 ap-2'), 'picker');
    expect(view.frame()).not.toContain('A-ITEM 4');
    expect(view.frame()).not.toContain(W.deny);
    await view.type('\r');
    await view.card('Approval: ap-1', 'card');
    expect(view.frame()).toContain('Run run-1 · task task-1'); expect(view.frame()).toContain('On behalf of: svc'); expect(view.frame()).toMatch(/What: +summary ap-1/u);
    // Keys that are not y/n/Enter/Esc (legacy "always" key, stray text, a paste) remain in the composer, leaving the card waiting.
    await view.type('a'); view.stdin.write('yes'); await settle(60);
    expect(fake.decisions).toEqual([]);
    expect(view.frame()).toContain('Approval: ap-1');
    await returnToCard(view, 'ayes'); expect(fake.decisions).toEqual([]);
    await view.type('y');
    await until(() => view.frame().includes('A-ALLOWED ap-1') && !view.frame().includes(W.deny), 'approved');
    await until(() => view.frame().includes('A-STARTED ap-1'), 'the approved job is started from this card');
    expect(view.frame()).toContain('A-MORE 2');
    await view.type('/approvals\r');
    await until(() => view.frame().includes('> A-ITEM 1 ap-2'), 'second picker'); await view.instance.waitUntilRenderFlush(); await settle(30);
    await view.type('\r');
    await view.card('Approval: ap-2', 'second card');
    view.stdin.write('\r');
    await until(() => view.frame().includes('A-DENIED ap-2'), 'enter denies'); expect(view.stdout.text).not.toContain('A-STARTED ap-2');
    await view.type('/approvals\r');
    await until(() => view.frame().includes('> A-ITEM 1 ap-3'), 'third picker'); await view.instance.waitUntilRenderFlush(); await settle(30);
    await view.type('\r');
    await view.card('Approval: ap-3', 'third card');
    view.stdin.write('\u001b');
    await until(() => view.frame().includes('A-DENIED ap-3'), 'esc denies');
    expect(fake.decisions).toEqual([{ id: 'ap-1', revision: 0, decision: 'allow' }, { id: 'ap-2', revision: 0, decision: 'deny' }, { id: 'ap-3', revision: 0, decision: 'deny' }]);
    await view.type('/approvals\r');
    await until(() => view.frame().includes('A-NONE'), 'nothing pending');
  });

  it('a typed selection opens the picker and a failed decision shows in a window', async () => {
    const fake = approvals([approval('ap-1'), approval('ap-2')]);
    const view = mount({ ledger: { ...fake.ledger, async decideApproval() { throw new Error('APPROVAL_CONFLICT'); } }, pollMs: 10_000 });
    // SLASH-WINDOWS I-1: a typed reference selects nothing; the picker opens as for the bare command.
    await view.type('/approvals ap-2\r'); await view.card('> A-ITEM 1 ap-1', 'picker');
    expect(fake.decisions).toEqual([]); await view.type('\r'); await view.card('Approval: ap-1', 'card');
    // B5 F10: the failed-decision window is read-only and opened right after the card: typing reaches the composer; Ctrl+O, then Esc closes it.
    await view.type('y'); await view.card('ERR:APPROVAL_CONFLICT', 'failed decision window'); await settle(40); view.stdin.write('next request');
    await until(() => view.frame().includes('next request'), 'typed text in the composer'); expect(view.frame()).toContain('ERR:APPROVAL_CONFLICT');
    view.stdin.write('\u000f'); await settle(40); view.stdin.write('\u001B');
    await until(() => view.frame().includes('◆ deckent') && !view.frame().includes(work.live!.hints), 'one system result');
  });

  it('does not list approvals more often than every 10 s by default, even with a fast worker heartbeat', async () => {
    const fake = approvals([approval('ap-1')]);
    const view = mount({ ledger: fake.ledger, pollMs: 40 });
    await until(() => view.stdout.text.includes('A-NOTIFY 1'), 'first notice');
    await settle(600);
    expect(fake.lists()).toBe(1);
  });

  it('announces new pending approvals once on the heartbeat without opening a card', async () => {
    expect(EN_WORK.approvalNotify).toBe('{count} pending approval(s) — /approvals to review.');
    expect(workSurfaceLabels('tr').approvalNotify).toBe('{count} bekleyen onay — incelemek için /approvals.');
    const fake = approvals([approval('ap-1')]);
    const view = mount({ ledger: fake.ledger, pollMs: 40, approvalPollMs: 40 });
    await until(() => view.stdout.text.includes('A-NOTIFY 1'), 'first notice');
    fake.records.set('ap-9', approval('ap-9')); fake.records.set('ap-8', approval('ap-8'));
    await until(() => view.stdout.text.includes('A-NOTIFY 3'), 'current pending count');
    const lists = fake.lists(); await settle(200);
    expect(fake.lists() - lists).toBeLessThanOrEqual(6);
    expect(view.count('A-NOTIFY')).toBe(1);
    expect(view.frame()).toContain('READY');
    expect(view.frame()).not.toContain('A-PROMPT');
    expect(fake.decisions).toEqual([]);
    fake.records.delete('ap-9'); fake.records.delete('ap-8');
    await until(() => view.frame().includes('A-NOTIFY 1'), 'pending count drops');
    fake.records.clear();
    await until(() => !view.frame().includes('A-NOTIFY'), 'no pending approvals');
  });
});

describe('work surface: /cancel', () => {
  const run = { runId: 'run-7', scopeId: 'scope-a', revision: 3, cancellationRequested: false, tasks: [{ id: 'readme-clone-note', kind: 'verify', phase: 'active' }] } as unknown as RunView;
  it('keeps the cancellation question open for a sentence', async () => {
    const cancelRun = vi.fn(async () => 'CANCELLED');
    const view = mount({ ledger: { ...baseLedger, async listRunIds() { return ['run-7']; }, async inspectRun() { return run; }, cancelRun } }, 1000);
    await view.type('/cancel\r'); await view.card('> readme-clone-note (verify task)', 'cancel picker'); await view.type('\r');
    await view.card('C-PROMPT', 'cancel question');
    for (const word of ['yarın', 'nasıl']) {
      for (const ch of word) { view.stdin.write(ch); await settle(80); }
      await returnToCard(view, word);
      expect(view.frame()).toContain('C-PROMPT'); expect(cancelRun).not.toHaveBeenCalled();
    }
  });
  it('asks before requesting cancellation, keeps the run on N and requests it against the inspected revision on y', async () => {
    const cancelled: Array<[string, number]> = [];
    const view = mount({ ledger: { ...baseLedger, async listRunIds() { return ['run-7']; }, async inspectRun(runId: string) { return runId === 'run-7' ? run : null; },
      async cancelRun(runId: string, revision: number) { cancelled.push([runId, revision]); return 'CANCEL-OUTCOME rendered'; } } });
    await view.type('/cancel\r'); await view.card('> readme-clone-note (verify task)', 'cancel picker'); await view.type('\r');
    await view.card('C-PROMPT', 'confirm card');
    expect(view.frame()).toContain('C-TITLE run-7'); expect(view.frame()).toContain('C-DETAIL 3 active:1');
    await view.type('n');
    await until(() => view.frame().includes('C-KEPT run-7') && !view.frame().includes('C-PROMPT'), 'kept');
    expect(cancelled).toEqual([]);
    // Ctrl+C on an open card is the safe answer (keep running) and never exits the terminal.
    let exited = false; void view.instance.waitUntilExit().then(() => { exited = true; });
    await view.type('/cancel\r'); await view.card('> readme-clone-note (verify task)', 'cancel picker'); await view.type('\r');
    await view.card('C-PROMPT', 'ctrl+c card');
    view.stdin.write('\u0003');
    await until(() => view.frame().includes('C-KEPT run-7') && !view.frame().includes('C-PROMPT'), 'ctrl+c keeps the run');
    expect(exited).toBe(false); expect(cancelled).toEqual([]);
    await view.type('/cancel\r'); await view.card('> readme-clone-note (verify task)', 'cancel picker'); await view.type('\r');
    await view.card('C-PROMPT', 'second card');
    await view.type('y');
    await until(() => view.stdout.text.includes('CANCEL-OUTCOME rendered'), 'typed outcome');
    expect(cancelled).toEqual([['run-7', 3]]);
  });
});

describe('work surface: /cancel window in human words (T2 integration: L1 window x L3 card words)', () => {
  const runId = '3f2a9c1e-8b4d-4e7a-9c55-1d2e3f4a5b6c';
  const run = { runId, scopeId: 'scope-a', revision: 4, cancellationRequested: false, tasks: [{ id: 'readme-clone-note', kind: 'verify', phase: 'pending' }, { phase: 'pending' }, { phase: 'active' }] } as unknown as RunView;
  it.each(['en', 'tr'] as const)('shows the vault warning on the %s cancellation card and still requires confirmation', async locale => {
    const cancelRun = vi.fn(async () => 'CANCEL-OUTCOME rendered');
    const view = mount({ labels: { ...labels, work: workSurfaceLabels(locale) }, ledger: { ...baseLedger,
      async listRunIds() { return [runId]; }, async inspectRun() { return { ...run, workTextHidden: 'deck' as const }; }, cancelRun } });
    await view.type('/cancel\r'); await view.card('readme-clone-note', 'cancel picker'); await view.type('\r');
    await view.card(locale === 'en' ? 'Cancel run 3f2a9c1e?' : '3f2a9c1e işi iptal edilsin mi?', 'cancel window');
    expect(view.frame()).toContain(locale === 'en' ? 'Cannot read .deck' : '.deck okunamadı');
    expect(view.frame()).toContain('deckent secret list'); expect(cancelRun).not.toHaveBeenCalled();
    await view.type('y'); await until(() => view.stdout.text.includes('CANCEL-OUTCOME rendered'), 'cancelled');
    expect(cancelRun).toHaveBeenCalledWith(runId, run.revision);
  });
  it.each([
    ['en', 'Cancel run 3f2a9c1e?', '2 waiting, 1 running', `Run identity: ${runId}`, 'Run 3f2a9c1e was not cancelled.'],
    ['tr', '3f2a9c1e işi iptal edilsin mi?', '2 bekliyor, 1 çalışıyor', `İş kimliği: ${runId}`, '3f2a9c1e işi iptal edilmedi.'],
  ] as const)('%s: short run id in the title, phases as counts in words, the full id only on its detail line', async (locale, title, phases, identityLine, kept) => {
    const view = mount({ labels: { ...labels, work: workSurfaceLabels(locale) }, ledger: { ...baseLedger, async listRunIds() { return [runId]; }, async inspectRun(id: string) { return id === runId ? run : null; },
      async cancelRun() { return 'unused'; } } });
    await view.type('/cancel\r'); await view.card(locale === 'en' ? '> readme-clone-note (verify task)' : '> readme-clone-note (verify işi)', 'cancel picker'); await view.type('\r');
    await view.card(title, 'cancel window');
    const frame = view.frame();
    expect(frame).toContain(phases); expect(frame).toContain(identityLine);
    expect(frame).not.toContain('pending:2'); expect(frame).not.toContain('active:1');
    // The full identity appears once: on its detail line, never in the title row.
    expect(frame.split(runId).length - 1).toBe(1);
    expect(frame.split('\n').find(row => row.includes(title))).not.toContain(runId);
    await view.type('n');
    await until(() => view.stdout.text.includes(kept), 'kept notice with the short id');
  });
});

describe('work surface: approval of a running turn\'s tool call (T-L4)', () => {
  it('shows the call preview on a decision card, sends a single y as allow for exactly that approval, and continues the turn', async () => {
    const decided: { approvalId: string; revision: number; decision: string }[] = [];
    let release!: () => void; const answered = new Promise<void>(resolve => { release = resolve; });
    const streamTurn = async function* () {
      yield { kind: 'approval' as const, phase: 'requested' as const, callId: 'c1', approvalId: 'appr-1', revision: 0,
        summary: 'edit_file · src/a.ts · 0123456789ab', preview: ['--- src/a.ts', '+++ src/a.ts', '-old line', '+new line', ...Array.from({ length: 60 }, (_, i) => `ctx ${i}`)].join('\n'),
        expiresAt: Date.now() + 600_000 };
      await answered;
      yield { kind: 'approval' as const, phase: 'settled' as const, callId: 'c1', approvalId: 'appr-1', outcome: 'allow' as const };
      yield { kind: 'text' as const, text: 'Edited.' }; yield { kind: 'done' as const, finish: 'stop' as const };
    };
    const ledger = { scopeId: 'scope-a', async listWorkers() { return { schemaVersion: 1, scopeId: 'scope-a', sources: [] } as never; }, async inspectRun() { return null; },
      async decideApproval(approval: { approvalId: string; revision: number }, decision: 'allow' | 'deny') {
        decided.push({ approvalId: approval.approvalId, revision: approval.revision, decision }); release();
        return { approvalId: approval.approvalId, runId: '-', taskId: '-', summary: '', requester: '-', revision: 1, status: 'decided' as const, decision, expiresAt: 0 };
      } };
    const view = mount({ streamTurn, ledger: ledger as never });
    await settle(20); await view.type('edit it\r');
    await view.card(W.title, 'turn approval card');
    // The sealed binding (with its argument digest) is not on the primary rows; it is in the details at the end of the body.
    expect(view.frame()).not.toContain('0123456789ab'); expect(view.stdout.text).toContain('+new line');
    // The whole preview is in the window; it is longer than the capped body, so it scrolls (End shows the last row).
    expect(view.frame()).toMatch(/rows 1–\d+ of \d+/u); expect(view.frame()).not.toContain('ctx 59');
    expect(view.frame()).toMatch(/What: +A file will be edited: src\/a\.ts/u); expect(view.frame()).toMatch(/File: +src\/a\.ts/u);
    view.stdin.write('\u001B[F'); await until(() => view.frame().includes('ctx 59'), 'scrolled to the end');
    expect(view.frame()).toContain('Bound call: edit_file · src/a.ts · 0123456789ab');
    await view.type('y');
    await until(() => view.frame().includes('Edited.') && !view.frame().includes(W.title), 'turn continues with the card closed');
    expect(decided).toEqual([{ approvalId: 'appr-1', revision: 0, decision: 'allow' }]);
  });

  it('closes the card without a decision when the approval settles elsewhere (expiry, cancel)', async () => {
    const decided: unknown[] = [];
    const streamTurn = async function* () {
      yield { kind: 'approval' as const, phase: 'requested' as const, callId: 'c1', approvalId: 'appr-2', revision: 0, summary: 'grep · x · 0123456789ab',
        preview: 'grep {}', expiresAt: Date.now() + 600_000 };
      await settle(150);
      yield { kind: 'approval' as const, phase: 'settled' as const, callId: 'c1', approvalId: 'appr-2', outcome: 'expired' as const };
      yield { kind: 'text' as const, text: 'Gave up.' }; yield { kind: 'done' as const, finish: 'stop' as const };
    };
    const ledger = { scopeId: 'scope-a', async listWorkers() { return { schemaVersion: 1, scopeId: 'scope-a', sources: [] } as never; }, async inspectRun() { return null; },
      async decideApproval(...args: unknown[]) { decided.push(args); throw new Error('must not decide'); } };
    const view = mount({ streamTurn, ledger: ledger as never });
    await settle(20); await view.type('go\r');
    await view.card(W.title, 'card');
    await until(() => view.frame().includes('Gave up.') && !view.frame().includes(W.title), 'turn ends with the card closed');
    expect(decided).toEqual([]);
  });

  // Astra 2092 R1 (inverted repro): A's decision commits, the turn settles A and asks B, then A's delayed answer (success or failure)
  // arrives; it closes only its own card, so B's card stays open and B is still decided on its own.
  for (const late of ['answers', 'fails'] as const) {
    it(`keeps the newer call's card open when the earlier decision ${late} late`, async () => {
      let decideStarted!: () => void, finishDecision!: () => void, finishTurn!: () => void;
      const started = new Promise<void>(resolve => { decideStarted = resolve; });
      const reply = new Promise<void>(resolve => { finishDecision = resolve; });
      const end = new Promise<void>(resolve => { finishTurn = resolve; });
      const decided: string[] = [];
      const streamTurn = async function* () {
        yield { kind: 'approval' as const, phase: 'requested' as const, callId: 'a', approvalId: 'approval-a', revision: 0,
          summary: 'FIRST-CARD', preview: 'read first', expiresAt: Date.now() + 600_000 };
        await started;
        yield { kind: 'approval' as const, phase: 'settled' as const, callId: 'a', approvalId: 'approval-a', outcome: 'allow' as const };
        yield { kind: 'approval' as const, phase: 'requested' as const, callId: 'b', approvalId: 'approval-b', revision: 0,
          summary: 'SECOND-CARD', preview: 'read second', expiresAt: Date.now() + 600_000 };
        await end;
        yield { kind: 'text' as const, text: 'Both done.' }; yield { kind: 'done' as const, finish: 'stop' as const };
      };
      const ledger = { scopeId: 'scope-a', async listWorkers() { return { schemaVersion: 1, scopeId: 'scope-a', sources: [] } as never; }, async inspectRun() { return null; },
        async decideApproval(approval: { approvalId: string }, decision: 'allow' | 'deny') {
          decided.push(`${approval.approvalId}:${decision}`);
          if (approval.approvalId === 'approval-a') {
            decideStarted(); await reply;
            if (late === 'fails') throw new Error('late failure');
          } else finishTurn();
          return { approvalId: approval.approvalId, runId: '-', taskId: '-', summary: '', requester: '-', revision: 1, status: 'decided' as const, decision, expiresAt: 0 };
        } };
      // Production arming (slice 2): a new card takes the keyboard by itself but swallows keys until a quiet period has passed.
      const view = mount({ streamTurn, ledger: ledger as never, decisionArmMs: DECISION_ARM_DEFAULT }, 1000);
      await settle(20); await view.type('go\r');
      await view.card('FIRST-CARD', 'first card'); await until(() => view.frame().includes(W.deny), 'first card armed'); await settle(DECISION_REPEAT_MS); await view.type('y');
      await view.card('SECOND-CARD', 'second card'); finishDecision();
      await until(() => view.stdout.text.includes(late === 'answers' ? 'A-ALLOWED approval-a' : 'ERR:late failure'), 'late answer shown');
      await settle(40);
      if (late === 'fails') {
        expect(view.stdout.text).not.toContain('A-UNSETTLED approval-a');
        expect(view.stdout.text).toContain('deckent approval inspect');
      }
      expect(view.frame()).toContain('SECOND-CARD');
      await view.type('y'); await settle(40);
      expect(decided).toEqual(['approval-a:allow']); // A key at once never answers the new card (it is still arming).
      await until(() => view.frame().includes('press it again'), 'newer card armed for same y'); expect(decided).toEqual(['approval-a:allow']); await settle(DECISION_REPEAT_MS); await view.type('y');
      await until(() => view.frame().includes('Both done.') && !view.frame().includes(W.title), 'second decided, turn ends');
      expect(decided).toEqual(['approval-a:allow', 'approval-b:allow']);
    });
  }

  it('closes the card and says so when the service could not confirm closing the request (unsettled)', async () => {
    const streamTurn = async function* () {
      yield { kind: 'approval' as const, phase: 'requested' as const, callId: 'c1', approvalId: 'appr-3', revision: 0, summary: 'edit_file · x · 0123456789ab',
        preview: 'diff', expiresAt: Date.now() + 600_000 };
      await settle(150);
      yield { kind: 'approval' as const, phase: 'settled' as const, callId: 'c1', approvalId: 'appr-3', outcome: 'unsettled' as const };
      yield { kind: 'done' as const, finish: 'cancelled' as const };
    };
    const ledger = { scopeId: 'scope-a', async listWorkers() { return { schemaVersion: 1, scopeId: 'scope-a', sources: [] } as never; }, async inspectRun() { return null; },
      async decideApproval() { throw new Error('must not decide'); } };
    const view = mount({ streamTurn, ledger: ledger as never });
    await settle(20); await view.type('go\r');
    await view.card(W.title, 'card');
    await until(() => view.stdout.text.includes('A-UNSETTLED appr-3') && !view.frame().includes(W.title), 'card closed with the unsettled notice');
  });
});

// PERSISTENT-APPROVALS G6: a card the service marks with standing scopes offers exactly those keys; the choice reaches the port as a typed
// argument; the view shows what the service answered (saved or the reason), and never offers a key the service did not name.
describe('work surface: approval card with standing scopes (G6)', () => {
  const scoped = (scopes: readonly ('session' | 'always')[], id: string) => async function* () {
    yield { kind: 'approval' as const, phase: 'requested' as const, callId: 'c1', approvalId: id, revision: 0, summary: 'run_shell · npm test · 0123456789ab',
      preview: '$ npm test', expiresAt: Date.now() + 600_000, standing: { scopes, pattern: 'npm test' } };
    await settle(400);
    yield { kind: 'text' as const, text: 'Done.' }; yield { kind: 'done' as const, finish: 'stop' as const };
  };
  const port = (calls: unknown[][], answer: (standing: string | undefined) => unknown = () => undefined) => ({ scopeId: 'scope-a', async listWorkers() { return { schemaVersion: 1, scopeId: 'scope-a', sources: [] } as never; },
    async inspectRun() { return null; },
    async decideApproval(approval: { approvalId: string; revision: number }, decision: 'allow' | 'deny', standing?: string) {
      calls.push([approval.approvalId, decision, standing]);
      return { approvalId: approval.approvalId, runId: '-', taskId: '-', summary: '', requester: '-', revision: 1, status: 'decided' as const, decision, expiresAt: 0, ...(answer(standing) as object ?? {}) };
    } });
  const open = async (scopes: readonly ('session' | 'always')[], calls: unknown[][], answer?: (standing: string | undefined) => unknown) => {
    const view = mount({ streamTurn: scoped(scopes, 'appr-s') as never, ledger: port(calls, answer) as never });
    await settle(20); await view.type('run it\r');
    await view.card(W.title, 'scoped card');
    return view;
  };

  it('keeps a definitively refused session decision visible and actionable', async () => {
    const calls: unknown[][] = [];
    const view = await open(['session'], calls, standing => {
      if (standing) throw Object.assign(new Error('Permission denied'), { code: 'APPROVAL_DENIED' });
    });
    await view.type('s');
    await until(() => view.stdout.text.includes('ERR:Permission denied'), 'refusal shown');
    expect(view.stdout.text).not.toContain('transport-unknown');
    expect(view.frame()).toContain(W.session);
    await view.type('n');
    await until(() => calls.length === 2, 'one-time decision still available');
    expect(calls[1]).toEqual(['appr-s', 'deny', undefined]);
  });

  it('shows what a standing answer covers and the offered keys; s and a decide allow with that scope and report what the service saved', async () => {
    const calls: unknown[][] = [];
    const view = await open(['session', 'always'], calls, standing => ({ standing: { scope: standing, saved: true } }));
    expect(view.stdout.text).toContain(`${W.covers} npm test in this session`); for (const row of [W.once, W.session, W.always, W.no, W.deny]) expect(view.frame()).toContain(row);
    await view.type('a');
    await until(() => view.stdout.text.includes('S-SAVED-ALWAYS appr-s'), 'always saved shown');
    expect(calls).toEqual([['appr-s', 'allow', 'always']]);
    const session: unknown[][] = [];
    const second = await open(['session', 'always'], session, standing => ({ standing: { scope: standing, saved: true } }));
    await second.type('s');
    await until(() => second.stdout.text.includes('S-SAVED-SESSION appr-s'), 'session saved shown');
    expect(session).toEqual([['appr-s', 'allow', 'session']]);
  });

  it('a scope the service did not offer is not a key; y stays once, n and Enter deny; a not-saved answer is shown with its reason', async () => {
    const onlySession: unknown[][] = [];
    const view = await open(['session'], onlySession);
    for (const row of [W.once, W.session, W.no, W.deny]) expect(view.frame()).toContain(row); expect(view.frame()).not.toContain(W.always);
    await view.type('a'); await settle(60);
    expect(onlySession).toEqual([]);
    await returnToCard(view, 'a'); expect(onlySession).toEqual([]);
    await view.type('y');
    await until(() => view.stdout.text.includes('A-ALLOWED appr-s'), 'once');
    expect(onlySession).toEqual([['appr-s', 'allow', undefined]]);
    const refused: unknown[][] = [];
    const second = await open(['session', 'always'], refused, standing => ({ standing: { scope: standing, saved: false, reason: 'STANDING_DELEGATION' } }));
    await second.type('a');
    await until(() => second.stdout.text.includes('S-NOT-SAVED-ALWAYS appr-s STANDING_DELEGATION'), 'not saved shown');
    const denied: unknown[][] = [];
    const third = await open(['session', 'always'], denied);
    await third.type('\r');
    await until(() => third.stdout.text.includes('A-DENIED appr-s'), 'enter denies');
    expect(denied).toEqual([['appr-s', 'deny', undefined]]);
  });

  it('without standing scopes the card is the plain y/N card: s and a do nothing', async () => {
    const calls: unknown[][] = [];
    const view = mount({ streamTurn: (async function* () {
      yield { kind: 'approval' as const, phase: 'requested' as const, callId: 'c1', approvalId: 'appr-p', revision: 0, summary: 's', preview: 'p', expiresAt: Date.now() + 600_000 };
      await settle(400);
      yield { kind: 'done' as const, finish: 'stop' as const };
    }) as never, ledger: port(calls) as never });
    await settle(20); await view.type('go\r');
    await view.card(W.deny, 'plain card');
    for (const row of [W.once, W.no, W.deny]) expect(view.frame()).toContain(row); expect(view.frame()).not.toContain(W.session);
    await view.type('sa'); await settle(60);
    expect(calls).toEqual([]);
    await returnToCard(view, 'sa'); expect(calls).toEqual([]);
    await view.type('n');
    await until(() => view.stdout.text.includes('A-DENIED appr-p'), 'denied');
  });

  it('shows the whole pattern a standing answer covers: 200 characters, inner double spaces and all — never clipped or flattened', async () => {
    const pattern = `echo ${'x'.repeat(60)}  ${'y'.repeat(120)}`;
    const view = mount({ streamTurn: (async function* () {
      yield { kind: 'approval' as const, phase: 'requested' as const, callId: 'c1', approvalId: 'appr-w', revision: 0, summary: 's', preview: 'p', expiresAt: Date.now() + 600_000,
        standing: { scopes: ['session' as const], pattern } };
      await settle(400);
      yield { kind: 'done' as const, finish: 'stop' as const };
    }) as never, ledger: port([]) as never });
    await settle(20); await view.type('go\r');
    await view.card(W.covers, 'covers line');
    // Exact rows keep every character: a row that ends short stands for one space, so the inner rows joined give the pattern back whole.
    const inner = view.frame().split('\n').filter(row => row.startsWith('│ ')).map(row => row.slice(2, 2 + 220 - 4)).map(row => row.trimEnd() === row ? row : `${row.trimEnd()} `).join('');
    expect(inner).toContain(`${W.covers} ${pattern} in this session`);
    await view.type('n');
  });
});


it('D2 F3 a bounded snapshot cannot prove zero when a later page has pending work', async () => {
  const readPages: (string | null)[] = [];
  const ledger = withSurfaceSnapshot({ ...baseLedger, decideApproval: async () => { throw new Error('must not decide'); }, listApprovalPage: async after => {
    readPages.push(after); const page = after === null ? 1 : Number(after) + 1;
    return { items: [approval(`page-${page}`, page <= 10 ? { status: 'decided', decision: 'allow' } : {})], nextAfter: page < 11 ? String(page) : null };
  } }, async () => ({ binding: 'same', kinds: ['approval'] }) as never);
  const snap = await ledger.readSurfaceSnapshot!(['approval'], new AbortController().signal);
  expect(snap.approvals).toEqual([]); expect(snap.approvalsTruncated).toBe(true); expect(readPages).toHaveLength(10);
  const view = mount({ ledger: { ...ledger, readSurfaceSnapshot: async () => snap, followEvents: async function* (signal) {
    yield { control: 'start', scopeId: 'scope-a', cursors: { worker: 0, run: 0, approval: 0 } };
    await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
  } } });
  await until(() => view.frame().includes(EN_WORK.approvalCountUnknown!), 'partial zero is unknown');
  expect(view.frame()).not.toContain('A-NOTIFY 0');
  await view.type('/approvals\r'); await view.card(EN_WORK.approvalCountUnknown!, 'partial empty window');
  expect(view.frame()).not.toContain('A-NONE');
  const poll = mount({ pollMs: 40, approvalPollMs: 40, ledger: { ...baseLedger, listApprovalPage: async after => {
    const page = after === null ? 1 : Number(after) + 1;
    return { items: [approval(`poll-${page}`, page <= 10 ? { status: 'decided', decision: 'allow' } : {})], nextAfter: page < 11 ? String(page) : null };
  } } });
  await until(() => poll.frame().includes(EN_WORK.approvalCountUnknown!), 'partial polling is unknown');
  await until(() => poll.frame().includes('At least 1 pending approval(s)'), 'later page is a lower bound');
});
