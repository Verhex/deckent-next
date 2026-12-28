import { afterEach, expect, it } from 'vitest';
import type { AgentTurnStreamEvent } from '#domain/index.js';
import { activeWorkModelNote } from '#surfaces/core/terminal-work/index.js';
import { resumedHistoryEntries, type WorklineProps } from '#surfaces/core/terminal/index.js';
import type { ModelPanelChoice, ModelPanelReference } from '#surfaces/core/terminal-panels/index.js';
import { terminalPanelLabels } from '#surfaces/core/work-labels/index.js';
import { SLASH_WINDOW_TEST_LABELS } from '../support/slash-window-labels.js';
import { mountWorkline, settle, until, WORKLINE_TEST_LABELS } from '../support/workline-harness.js';

// Owner 379, the terminal's half: what the service handed over as a step, played by the real workline over fixture model rows.
const open: ReturnType<typeof mountWorkline>[] = [];
afterEach(() => { for (const view of open.splice(0)) view.instance.unmount(); });
const row = (modelId: string, billing: ModelPanelChoice['billing'], configured = false): ModelPanelChoice => ({ reference: { providerId: 'p', providerVersion: 1, modelId, modelVersion: 1 }, label: modelId, providerLabel: 'Provider',
  detail: '', group: 'p', blocked: null, exact: '', command: null, configured, ...(billing ? { billing } : {}) });
const NOW = row('plan-model', 'subscription', true), OTHER = row('other-plan', 'subscription'), PAID = row('paid-model', 'metered');
function terminal(candidates: readonly ModelPanelChoice[], named: boolean, windows = true) {
  const sent: string[] = [], inputs: { personSteps?: true; reference?: ModelPanelReference }[] = [];
  const view = mountWorkline({ labels: { ...WORKLINE_TEST_LABELS, ...(windows ? { windows: SLASH_WINDOW_TEST_LABELS } : {}) }, model: 'plan-model',
    panels: { labels: terminalPanelLabels('en'), ports: { model: { inspect: async () => ({ title: 'Models', notes: [], defaultBlocked: null, choices: [NOW, OTHER, PAID] }), pinned: () => null, pin: () => undefined } } },
    async *streamTurn(messages, _signal, input) {
      sent.push(String(messages.at(-1)?.content)); inputs.push(input ?? {});
      if (sent.length === 1) yield { kind: 'person-step', callId: 'c', named, step: { operation: 'model.use', candidates: candidates.map(choice => choice.reference) } } satisfies Extract<AgentTurnStreamEvent, { kind: 'person-step' }>;
      yield { kind: 'text', text: `ANSWER-${sent.length}` }; yield { kind: 'done', finish: 'stop' };
    } } as Partial<WorklineProps>);
  open.push(view);
  const say = async (text: string) => { await settle(60); view.stdin.write(text); await settle(30); view.stdin.write('\r'); };
  return { view, sent, inputs, say };
}

it('switches with no question only to a named model that costs nothing new; a paid one and an unnamed one ask first, and Enter keeps the current model', async () => {
  const direct = terminal([OTHER], true); await direct.say('use other-plan'); await until(() => direct.view.stdout.text.includes('This session uses other-plan'), 'the switch');
  expect(direct.view.stdout.text.replace(/[┃\s]+/gu, ' ')).toContain('The earlier model was plan-model');
  await direct.say('next'); await until(() => direct.inputs.length === 2, 'next turn'); expect(direct.inputs[1]!.reference).toEqual(OTHER.reference);
  for (const [candidates, named, says] of [[[PAID], true, 'paid per use'], [[OTHER], false, 'The model suggests this'], [[OTHER, PAID], false, 'The model suggests this']] as const) {
    const asked = terminal(candidates, named); await asked.say('hello');
    await until(() => asked.view.stdout.frame.includes(says), says); await settle(80); asked.view.stdin.write('\r');
    await until(() => asked.view.stdout.text.includes('The current model stays in use'), 'kept'); 
    // The model hears the refusal with the person's next message, as a note and never as the person's words.
    await asked.say('next'); await until(() => asked.sent.length === 2, 'next turn'); expect(asked.sent[1]).toMatch(/^next\n\n--- deckent session note[\s\S]*model\.use: the person kept the current model/u); expect(asked.inputs[1]!.reference).toBeUndefined();
  }
});

it('offers steps only where windows can open', async () => {
  const window = terminal([], true), line = terminal([], true, false);
  await window.say('a'); await line.say('a'); await until(() => window.inputs.length === 1 && line.inputs.length === 1, 'both turns');
  expect(window.inputs[0]!.personSteps).toBe(true); expect(line.inputs[0]).not.toHaveProperty('personSteps');
});

it('a turn the terminal started itself never shows in a resumed conversation as something the person said', () => {
  const rows = resumedHistoryEntries([{ role: 'user', content: 'connect it' }, { role: 'user', content: activeWorkModelNote({ active: null, runs: [], nowMs: 0, facts: ['provider.connect x: connected'] }) }, { role: 'assistant', content: 'In use now.' }]);
  expect(rows).toHaveLength(2); expect(JSON.stringify(rows)).not.toContain('session note');
});

it('an approved MCP server continues by itself in one new turn that holds no words of the person; a declined one does not', async () => {
  for (const status of ['ok', 'denied'] as const) {
    const sent: string[] = [];
    const view = mountWorkline({ labels: { ...WORKLINE_TEST_LABELS, windows: SLASH_WINDOW_TEST_LABELS }, async *streamTurn(messages) {
      sent.push(String(messages.at(-1)?.content));
      if (sent.length === 1) yield { kind: 'tool', phase: 'finished', callId: 'c', name: 'propose_mcp_server', target: 'fx', status, durationMs: 1 };
      yield { kind: 'text', text: `ANSWER-${sent.length}` }; yield { kind: 'done', finish: 'stop' };
    } } as Partial<WorklineProps>);
    open.push(view); await settle(60); view.stdin.write('add the fx server'); await settle(30); view.stdin.write('\r');
    await until(() => view.stdout.text.includes('ANSWER-1'), 'first answer');
    if (status === 'ok') { await until(() => sent.length === 2, 'the follow-up'); expect(sent[1]).toMatch(/^\s*--- deckent session note[\s\S]*The MCP server the person approved was added/u); }
    await settle(300); expect(sent).toHaveLength(status === 'ok' ? 2 : 1);
  }
});
