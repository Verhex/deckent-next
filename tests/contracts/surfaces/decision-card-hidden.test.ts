import { PassThrough, Writable } from 'node:stream';
import { resolve } from 'node:path';
import { createElement, Fragment, type ReactElement } from 'react';
import { render, Text, useInput } from 'ink';
import { describe, expect, it } from 'vitest';
import { ApprovalDecisionCard, approvalCardPresentation, CancellationDecisionCard, cancellationCardPresentation, PanelWindow } from '#surfaces/core/terminal-approval/index.js';
// eslint-disable-next-line no-restricted-imports -- The three Run cards are private to the work surface; only their keys are exercised here.
import { RunAcceptDecisionCard, RunAnswerDecisionCard, RunControlDecisionCard } from '../../../src/surfaces/core/terminal-work/internal/run-control.js';
import { workSurfaceLabels } from '#surfaces/core/work-labels/index.js';
import { worklineLabels } from '#surfaces/core/terminal-labels/index.js';
import { resolveWorklinePalette, WorklinePaletteProvider } from '#surfaces/core/terminal-kit-ink/index.js';
import { DECISION_ARM_DEFAULT, DecisionArmLabelsContext, useFocusOwner, WindowStackProvider } from '#surfaces/core/terminal-window/index.js';
import { terminalBuffers } from '../../fixtures/terminal-screen.js';
import { DRIVER, execute } from '../support/init-pty.js';
import { personMarkersUnset } from '../support/person-env.js';
import { awaiting } from '../support/delivery-window-runs.js';
import { until } from '../support/workline-harness.js';

// Rule (REV-362 follow-up): while the person cannot see the question, no key writes a decision for them.
const work = workSurfaceLabels('en'), labels = {}, settle = (ms = 40) => new Promise(done => setTimeout(done, ms)), ARMED = DECISION_ARM_DEFAULT + 150;
type Decide = (yes: boolean) => void;
const run = { ...awaiting(), state: { kind: 'running' } } as never;
const CARDS: Readonly<Record<string, (decide: Decide) => ReactElement>> = {
  approval: decide => createElement(ApprovalDecisionCard, { presentation: approvalCardPresentation({ approvalId: 'appr-1', summary: 'QUESTION', requester: 'w', runId: 'r', taskId: 't', revision: 0, status: 'pending', expiresAt: Date.now() + 600_000 } as never), work, labels, preview: 'p', scoped: null, onDecide: decide }),
  cancel: decide => createElement(CancellationDecisionCard, { presentation: cancellationCardPresentation(run), work, labels, onDecide: decide }),
  'panel window': decide => createElement(PanelWindow, { window: { kind: 'window', title: 'QUESTION', body: ['b'], hints: 'h', confirm: true } as never, labels, pending: false, onAnswer: answer => { decide(answer === 'allow'); } }),
  hold: decide => createElement(RunControlDecisionCard, { value: { kind: 'run-control', run, action: 'hold' } as never, work, labels, pending: false, onDecide: decide }),
  resume: decide => createElement(RunControlDecisionCard, { value: { kind: 'run-control', run, action: 'resume' } as never, work, labels, pending: false, onDecide: decide }),
  close: decide => createElement(RunControlDecisionCard, { value: { kind: 'run-control', run, action: 'close' } as never, work, labels, pending: false, onDecide: decide }),
  answer: decide => createElement(RunAnswerDecisionCard, { value: { kind: 'run-answer', run, question: 'QUESTION' } as never, work, labels, pending: false, onDecide: decide }),
  accept: decide => createElement(RunAcceptDecisionCard, { value: { kind: 'run-accept', run, patch: { attemptId: 'a', files: [], added: 0, removed: 0 } } as never, work, labels, pending: false, onDecide: decide }),
};
function Input({ typed }: { readonly typed: string[] }) {
  const owner = useFocusOwner(); useInput((input, key) => { typed.push(key.ctrl ? `^${input}` : input); }, { isActive: owner.composing }); return createElement(Text, null, owner.composing ? 'INPUT' : 'CARD');
}
function mount(card: (decide: Decide) => ReactElement, rows: number, composerDefault = true) {
  const said: boolean[] = [], typed: string[] = [], screen = { frame: '' };
  const stdout = Object.assign(new Writable({ write(chunk, _encoding, done) { screen.frame = String(chunk); done(); } }), { isTTY: true, columns: 100, rows });
  const stdin = Object.assign(new PassThrough(), { isTTY: true, setRawMode: () => stdin, ref: () => stdin, unref: () => stdin });
  const instance = render(createElement(WorklinePaletteProvider, { palette: resolveWorklinePalette('none'), children: createElement(DecisionArmLabelsContext.Provider, { value: worklineLabels('en', '-').decisionArm! },
    createElement(WindowStackProvider, { composerDefault, reservedRows: 1, children: [createElement(Input, { typed, key: 'i' }), createElement(Fragment, { key: 'c' }, card(yes => { said.push(yes); }))] })) }),
  { stdout: stdout as never, stdin: stdin as never, debug: true, exitOnCtrlC: false, patchConsole: false, interactive: true });
  return { said, typed, screen, press: async (key: string) => { stdin.write(key); await settle(); }, size: async (to: number) => { Object.assign(stdout, { rows: to }); stdout.emit('resize'); await settle(ARMED); }, close: () => { instance.unmount(); } };
}

describe.each(Object.keys(CARDS))('the %s card', name => {
  it('hidden by a small terminal: n, Esc and Enter write nothing, before and after the quiet period; grown back, n and Esc are a No', async () => {
    for (const no of ['n', '\u001b']) {
      const view = mount(CARDS[name]!, 5);
      try {
        await settle(); for (const key of ['n', '\u001b']) await view.press(key); expect(view.said).toEqual([]);
        await settle(ARMED); for (const key of ['n', '\u001b', '\r', 'y']) { await view.press(key); await settle(ARMED); } expect(view.said).toEqual([]);
        expect(view.screen.frame).toMatch(/Enlarge the terminal|Make the window at least/u); expect(view.screen.frame).toContain('CARD');
        await view.size(48); await view.press(no); if (!view.said.length) { await settle(ARMED); await view.press('\r'); await view.press(no); } // text typed before is not an answer: Enter first
        expect(view.said).toEqual([false]);
      } finally { view.close(); }
    }
  }, 30_000);
  it.each([[true], [false]])('hidden: Ctrl+C gives the keyboard to the input and decides nothing; Ctrl+O comes back (input beside windows: %s)', async composerDefault => {
    const view = mount(CARDS[name]!, 5, composerDefault);
    try {
      await settle(ARMED); await view.press('\u0003'); expect(view.said).toEqual([]); await until(() => view.screen.frame.includes('INPUT'), 'the input');
      await view.press('\u0003'); expect(view.typed).toEqual(['^c']); // the second one is the input's own: it leaves the terminal
      await view.press('\u000f'); await until(() => view.screen.frame.includes('CARD'), 'the card again'); await view.size(48); await view.press('\u0003'); expect(view.said).toEqual([false]);
    } finally { view.close(); }
  }, 30_000);
  it('on a whole card an n before the quiet period does not count', async () => {
    const view = mount(CARDS[name]!, 48); try { await settle(5); await view.press('n'); expect(view.said).toEqual([]); } finally { view.close(); }
  });
});

// The compiled Workline on a real terminal: the card comes while the window is 5 or 12 rows tall, then the person enlarges it.
const FIXTURE = resolve('tests/contracts/surfaces/approval-card-short-pty.fixture.mjs'), WAIT = 1.2;
async function pty(steps: readonly (readonly [string, string, number])[], rows: number) {
  const env = { ...process.env, ...personMarkersUnset(), TERM: 'xterm-256color' };
  const { stdout } = await execute('python3', ['-c', DRIVER, JSON.stringify([['HAZIR-HEDEF', 'RAW:git', 0.5], ['git', 'RAW:\r', 0.5], ...steps]), JSON.stringify([process.execPath, FIXTURE]), process.cwd(), JSON.stringify([rows, 100])], { env, maxBuffer: 1 << 25 }).catch((error: { stdout: string }) => { throw new Error(error.stdout.slice(-3000)); });
  return JSON.parse(stdout) as { status: number; output: string; marks: number[] };
}
it.skipIf(process.platform === 'win32').each([5, 12])('on a real terminal of %i rows n and Esc leave the approval waiting; enlarged, the card is there and its n denies', async rows => {
  const { output, status, marks } = await pty([['Pencereyi', 'RAW:n', WAIT], ['', 'RAW:\u001b', WAIT], ['', 'RESIZE:[60, 100]', WAIT], ['Hayır (n)', 'RAW:\r', WAIT], ['', 'RAW:n', WAIT]], rows);
  expect(output.slice(0, marks[4])).not.toContain('CLOSED'); expect(terminalBuffers(output.slice(0, marks[5]), 100, 60).text).toContain('line 9.');
  expect(output).toContain('CLOSED deny'); expect(status).toBe(0);
}, 60_000);
it.skipIf(process.platform === 'win32')('on a real terminal of 5 rows Ctrl+C goes to the input, which takes text; enlarged, Ctrl+O comes back to the card', async () => {
  const { output, status, marks } = await pty([['Pencereyi', 'RAW:\u0003', WAIT], ['', 'RAW:taslak', WAIT], ['', 'RESIZE:[60, 100]', WAIT], ['', 'RAW:\u000f', WAIT], ['', 'RAW:n', WAIT]], 5);
  expect(output.slice(0, marks[6])).not.toContain('CLOSED'); const shown = terminalBuffers(output.slice(0, marks[5]), 100, 60).text; expect(shown).toContain('Onay gerekiyor'); expect(shown).toContain('taslak');
  expect(output).toContain('CLOSED deny'); expect(status).toBe(0);
}, 60_000);
