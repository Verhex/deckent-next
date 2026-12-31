import { decisionArmLabels } from '#surfaces/core/cli-human/index.js';
import { pendingBrainFixture } from '../support/brain-proposal.js';
import { awaiting, run, RUNNING } from '../support/delivery-window-runs.js';
import { deliverySummaryFixture } from '../support/delivery-summary-fixture.js';
import { targetQueueViewSchema, type RunView } from '#engine/index.js';
import { COMMIT, recordingPort } from '../support/recording-delivery-port.js';
import type { WorklineLedgerPorts } from '#surfaces/core/terminal-ledger/index.js';
import { afterEach, expect, it, vi } from 'vitest';
import type { AgentTurnStreamEvent } from '#domain/index.js';
import { activeWorkModelNote } from '#surfaces/core/terminal-work/index.js';
import { resumedHistoryEntries, type WorklineProps } from '#surfaces/core/terminal/index.js';
import type { ModelPanelChoice, ModelPanelReference } from '#surfaces/core/terminal-panels/index.js';
import { terminalPanelLabels, deliveryWindowLabels, workSurfaceLabels } from '#surfaces/core/work-labels/index.js';
import { SLASH_WINDOW_TEST_LABELS } from '../support/slash-window-labels.js';
import { mountWorkline, returnToCard, settle, until, WORKLINE_TEST_LABELS } from '../support/workline-harness.js';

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
  expect(direct.view.stdout.text).not.toContain('It is your default model');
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

type Played = Readonly<{ steps?: readonly string[]; mcp?: string; tokens?: number; trust?: string; hang?: true; finish?: 'error'; /** After the connections, the model also asks to use this one. */ use?: ModelPanelChoice }>;
/** A terminal with one ready model whose provider windows really open; `play` says what the service streams for each turn. */
function connecting(play: (turn: number) => Played, options: Readonly<{ letterMs?: number; defaultSet?: true; alsoReady?: ModelPanelChoice; /** The connection names no model, so its window cannot offer one. */ silent?: true; /** Holds every model read after the connection was made. */ lookup?: Promise<void> }> = {}) {
  const sent: string[] = [], references: (ModelPanelReference | undefined)[] = [], ready: ModelPanelChoice[] = [NOW], defaults: string[] = [];
  const made = (kind: string): ModelPanelChoice => ({ ...row(`${kind}-model`, 'subscription'), reference: { ...NOW.reference, providerId: kind, modelId: `${kind}-model` }, group: kind });
  const provider = { transparency: [], prepareKey: async () => ({ grant: false, lines: [] }), kindLabel: (id: string) => id, provides: (kind: string, reference: ModelPanelReference) => reference.providerId === kind,
    inspect: async () => ({ title: 'Providers', notes: [], kinds: ['one', 'two'].map(id => ({ id, label: id, detail: '', blocked: null, keyName: null, keyStored: false, endpointEditable: false, endpointDefault: null, keyRequired: false, endpointChoices: [], models: [], modelBlocked: null })) }),
    connect: async ({ kind }: { kind: string }) => { if (options.alsoReady) ready.push(options.alsoReady); ready.push(made(kind)); return { stored: true, title: `Connected: ${kind}`, lines: [], ...(options.silent ? {} : { models: [made(kind).reference] }) }; } };
  const view = mountWorkline({ labels: { ...WORKLINE_TEST_LABELS, windows: SLASH_WINDOW_TEST_LABELS }, model: 'plan-model',
    panels: { labels: terminalPanelLabels('en'), ports: { provider, model: { pinned: () => null, pin: () => undefined, makeDefault: async (choice: ModelPanelChoice) => { defaults.push(choice.label); return { status: 'applied', lines: ['DEFAULT-SAVED'] }; },
      // One model is the default by itself; with two and none chosen, a new session has none.
      inspect: async () => ready.length > 1 && await options.lookup || ({ title: 'Models', notes: [], defaultBlocked: null, choices: ready.map(choice => ({ ...choice, configured: choice.label === 'plan-model' && (options.defaultSet === true || ready.length === 1) })), ...(ready.length > 1 && !options.defaultSet ? { defaultUnset: true } : {}) }) } } },
    async *streamTurn(messages, signal, input) {
      sent.push(String(messages.at(-1)?.content)); references.push(input?.reference); const played = play(sent.length);
      if (played.trust) yield { kind: 'approval', phase: 'requested', callId: `mcp-trust-${played.trust}-launch`, approvalId: 'a', revision: 1, summary: 's', preview: 'p', expiresAt: Date.now() + 60_000 };
      for (const connection of played.steps ?? []) yield { kind: 'person-step', callId: connection, named: true, step: { operation: 'provider.connect', connection } };
      if (played.use) yield { kind: 'person-step', callId: 'use', named: true, step: { operation: 'model.use', candidates: [played.use.reference] } };
      if (played.mcp) { const card = { kind: 'approval', callId: `propose-mcp-server-${played.mcp}-proposal`, approvalId: 'p' };
        yield { ...card, phase: 'requested', revision: 1, summary: 's', preview: 'p', expiresAt: Date.now() + 60_000 }; yield { ...card, phase: 'settled', outcome: 'allow' };
        yield { kind: 'tool', phase: 'finished', callId: 'm', name: 'propose_mcp_server', target: '.', status: 'ok', ms: 1 }; }
      if (played.tokens) yield { kind: 'context', promptTokens: played.tokens, windowTokens: 200_000, quality: 'measured' };
      if (played.hang) await new Promise<void>(done => signal.addEventListener('abort', () => done(), { once: true }));
      yield { kind: 'text', text: `ANSWER-${sent.length}` }; yield { kind: 'done', finish: played.hang ? 'cancelled' : played.finish ?? 'stop' };
    } } as unknown as Partial<WorklineProps>, 200, { letterMs: options.letterMs ?? 10 });
  open.push(view);
  const say = async (text: string) => { await settle(60); view.stdin.write(text); await settle(30); view.stdin.write('\r'); };
  /** The person's part of one connection: yes in its window, then the answer to the window's own "use it now" (without one, the result closed). */
  const connect = async (id: string, answer = '\r') => { await until(() => view.stdout.frame.includes(`Connect ${id} now?`), `the window of ${id}`); await settle(80); view.stdin.write('y');
    await until(() => view.stdout.frame.includes(`Connected: ${id}`), `${id} connected`); if (!options.silent) await until(() => view.stdout.frame.includes(`Use ${id}-model now`), 'use it now'); await settle(80); if (answer !== '\r') { view.stdin.write(answer); await settle(80); } view.stdin.write('\r'); };
  return { view, sent, references, defaults, say, connect, text: () => view.stdout.text.replace(/[┃\s]+/gu, ' ') };
}

it('keeps the automatic provider confirmation open for a sentence', async () => {
  const { view, say } = connecting(() => ({ steps: ['one'] }), { letterMs: 1000 });
  await say('connect one');
  await until(() => view.stdout.frame.includes('Connect one now?'), 'connection question');
  for (const word of ['yarın', 'nasıl']) {
    for (const ch of word) { view.stdin.write(ch); await settle(80); }
    await returnToCard(view, word);
    expect(view.stdout.frame).toContain('Connect one now?'); expect(view.stdout.text).not.toContain('Connected: one');
  }
});

it('the connection window asks once whether to use the model, also with a new context in a large conversation; its no is the answer', async () => {
  const large = connecting(at => at === 1 ? { steps: ['one', 'two'], tokens: 60_000 } : {});
  // The second window still knows the size, although the first answer already moved the session (a pin forgets the measurement).
  await large.say('connect one and two'); for (const id of ['one', 'two']) { await until(() => large.view.stdout.frame.includes(`Connect ${id} now?`), id); await settle(80); large.view.stdin.write('y');
    await until(() => large.view.stdout.frame.includes(`Use ${id}-model now`), 'use it now'); expect(large.view.stdout.frame).toContain('New context'); await settle(80); large.view.stdin.write('\r'); }
  await until(() => large.sent.length === 2, 'the follow-up'); expect(large.references[1]).toMatchObject({ modelId: 'two-model' }); expect(large.text()).toContain('The earlier model was plan-model');
  const later = connecting(at => at === 1 ? { steps: ['one'] } : {}, { defaultSet: true }); await later.say('connect one'); await later.connect('one', '\u001b[B');
  await settle(400); expect(later.sent).toHaveLength(1); expect(later.text()).not.toContain('Which model should this chat use');
  await later.say('next'); await until(() => later.sent.length === 2, 'the next message'); expect(later.sent[1]).toContain('the person kept the current model'); expect(later.references[1]).toEqual(NOW.reference);
});

it('a connection whose window could not offer its model is settled after it, still asking about a new context', async () => {
  const turn = connecting(at => at === 1 ? { steps: ['one'], tokens: 60_000 } : {}, { silent: true });
  await turn.say('connect one'); await turn.connect('one');
  await until(() => turn.view.stdout.frame.includes('one-model') && turn.view.stdout.frame.includes('Which model'), 'the context question');
  expect(turn.sent).toHaveLength(1);
});

it('Esc while the window looks the new model up is no answer to "use it now": the connection stays and the model does not change', async () => {
  let release = () => {}; const lookup = new Promise<void>(done => { release = done; });
  const turn = connecting(at => at === 1 ? { steps: ['one'] } : {}, { defaultSet: true, lookup });
  await turn.say('connect one'); await until(() => turn.view.stdout.frame.includes('Connect one now?'), 'the window'); await settle(80); turn.view.stdin.write('y');
  await until(() => !turn.view.stdout.frame.includes('Connect one now?'), 'the lookup'); await settle(150); turn.view.stdin.write('\u001b');
  await until(() => turn.view.stdout.frame.includes('Connected: one'), 'the result alone'); release(); await settle(80); turn.view.stdin.write('\r'); await settle(500);
  expect(turn.sent).toHaveLength(1); expect(turn.text()).not.toContain('Which model'); expect(turn.text()).not.toContain('Switch this chat');
  await turn.say('next'); await until(() => turn.sent.length === 2, 'the next message'); expect(turn.sent[1]).toContain('the person kept the current model'); expect(turn.references[1]).toEqual(NOW.reference);
});

/** One connection, with `/model` queued before its follow-up turn: the person picks `id` there. */
const pick = async (id: string, turn: ReturnType<typeof connecting>) => { await turn.say('connect one'); await until(() => turn.view.stdout.frame.includes('Connect one now?'), 'the window');
  turn.view.stdin.write('\u000f'); await settle(40); turn.view.stdin.write('/model'); await settle(30); turn.view.stdin.write('\r'); await settle(60); turn.view.stdin.write('\u000f'); await settle(40);
  await turn.connect('one'); await until(() => /Models[\s\S]*models: 2/u.test(turn.view.stdout.frame), 'the model list'); await settle(80);
  // The provider's group, then its model, then "this session".
  for (const keys of [id, id, '']) { if (keys) { turn.view.stdin.write(keys); await settle(80); } turn.view.stdin.write('\r'); await settle(200); } };

it('a model the person chose while the follow-up waited stays: no turn on the connected one, no default question', async () => {
  const other = connecting(at => at === 1 ? { steps: ['one'] } : {}, { alsoReady: OTHER }); await pick('other-plan', other);
  await until(() => other.text().includes('you chose other-plan meanwhile'), 'the line'); await settle(400);
  expect(other.sent).toHaveLength(1); expect(other.text()).not.toContain('for new sessions too?');
  await other.say('next'); await until(() => other.sent.length === 2, 'the next message'); expect(other.references[1]).toEqual(OTHER.reference);
  expect(other.sent[1]).toContain('provider.connect one: connected'); expect(other.sent[1]).not.toContain('already runs on');
});

it('a model chosen in a later step of the same answer ends the turn and the way back that belonged to the connection', async () => {
  const turn = connecting(at => at === 1 ? { steps: ['one'], use: OTHER } : at === 2 ? { finish: 'error' } : {}, { alsoReady: OTHER });
  await turn.say('connect one, then use other-plan'); await turn.connect('one'); await until(() => turn.text().includes('This session uses other-plan'), 'the second choice'); await settle(500);
  expect(turn.sent).toHaveLength(1); expect(turn.text()).toContain('you chose other-plan meanwhile'); expect(turn.text()).not.toContain('for new sessions too?');
  for (const at of [2, 3]) { await turn.say('next'); await until(() => turn.sent.length === at, 'the next message'); await settle(200); expect(turn.references[at - 1]).toEqual(OTHER.reference); }
});

it('a server added beside a connection keeps its trust notice when the follow-up turn is cancelled', async () => {
  for (const asked of [false, true]) {
    const turn = connecting(at => at === 1 ? { steps: ['one'], mcp: 'fx' } : at === 2 && asked ? { trust: 'fx' } : {}, { alsoReady: OTHER, defaultSet: true });
    await pick('other-plan', turn); await until(() => turn.text().includes('you chose other-plan meanwhile'), 'the cancelled turn'); expect(turn.sent).toHaveLength(1);
    await turn.say('next'); await until(() => turn.text().includes('ANSWER-2'), 'the next answer'); await settle(200);
    expect(turn.text().includes('The trust question for fx did not open')).toBe(!asked);
  }
});

it('a model the person chose again themselves is their choice too: no turn starts by itself and nothing returns to the earlier one', async () => {
  const same = connecting(at => at === 1 ? { steps: ['one'] } : at === 2 ? { finish: 'error' } : {}, { alsoReady: OTHER, defaultSet: true }); await pick('one-model', same);
  await until(() => same.text().includes('you chose one-model meanwhile'), 'the line'); await settle(400); expect(same.sent).toHaveLength(1);
  await same.say('next'); await until(() => same.sent.length === 2, 'the next message'); await settle(200); await same.say('again'); await until(() => same.sent.length === 3, 'the message after a failed turn'); expect(same.references[2]).toMatchObject({ modelId: 'one-model' });
});

it('a connection result belongs to the conversation that asked: after /clear no turn starts by itself and nothing of it is told there', async () => {
  const turn = connecting(at => at === 1 ? { steps: ['one'] } : {});
  await turn.say('connect one'); await until(() => turn.view.stdout.frame.includes('Connect one now?'), 'the window');
  turn.view.stdin.write('\u000f'); await settle(40); turn.view.stdin.write('/clear'); await settle(30); turn.view.stdin.write('\r'); await settle(60); turn.view.stdin.write('\u000f'); await settle(40);
  await turn.connect('one'); await settle(500);
  expect(turn.sent).toHaveLength(1);
  await turn.say('hello'); await until(() => turn.sent.length === 2, 'the new conversation'); expect(turn.sent[1]).toBe('hello');
});

it('everything one message connected is told in one follow-up turn, and a failed one returns to the first model', async () => {
  const turn = connecting(at => at === 1 ? { steps: ['one', 'two'], mcp: 'fx' } : at === 2 ? { trust: 'fx', finish: 'error' } : {});
  await turn.say('connect one, two and fx'); await turn.connect('one'); await turn.connect('two');
  await until(() => turn.sent.length === 2, 'the follow-up'); await settle(400); expect(turn.sent).toHaveLength(2);
  for (const said of ['provider.connect one: connected', 'provider.connect two: connected', 'MCP server']) expect(turn.sent[1]).toContain(said);
  expect(turn.references[1]).toMatchObject({ modelId: 'two-model' });
  await turn.say('next'); await until(() => turn.sent.length === 3, 'the next message'); expect(turn.references[2]).toEqual(NOW.reference);
});

it('stopping the follow-up turn also returns to the earlier model', async () => {
  const turn = connecting(at => at === 1 ? { steps: ['one'] } : at === 2 ? { hang: true } : {});
  await turn.say('connect one'); await turn.connect('one'); await until(() => turn.sent.length === 2, 'the follow-up'); await settle(80); turn.view.stdin.write('\u0003');
  await until(() => turn.text().includes('was stopped; this chat is back on plan-model'), 'the return'); expect(turn.defaults).toEqual([]);
  await turn.say('next'); await until(() => turn.sent.length === 3, 'the next message'); expect(turn.references[2]).toEqual(NOW.reference);
});

it('only a model of the provider that was connected is used, not one that became ready elsewhere meanwhile', async () => {
  const turn = connecting(at => at === 1 ? { steps: ['one'] } : {}, { silent: true, alsoReady: { ...row('elsewhere', 'subscription'), reference: { ...NOW.reference, providerId: 'other', modelId: 'elsewhere' } } });
  await turn.say('connect one'); await turn.connect('one');
  // This window could not ask, so the question comes after it: never a silent switch.
  await until(() => turn.view.stdout.frame.includes('Switch this chat to one-model'), 'the question'); expect(turn.sent).toHaveLength(1); await settle(80); turn.view.stdin.write('y'); await until(() => turn.sent.length === 2, 'the follow-up'); expect(turn.references[1]).toMatchObject({ modelId: 'one-model' });
});

it('with no default chosen, the new model is offered once for new sessions after it answered; a chosen default is never touched', async () => {
  for (const [key, saved] of [['y', ['one-model']], ['\r', []]] as const) {
    const turn = connecting(at => at === 1 ? { steps: ['one'] } : {});
    await turn.say('connect one'); await turn.connect('one'); await until(() => turn.view.stdout.frame.includes('Use one-model for new sessions too?'), 'the question');
    expect(turn.text()).toContain('ANSWER-2'); await settle(80); turn.view.stdin.write(key); await until(() => !turn.view.stdout.frame.includes('for new sessions too?'), 'closed'); await settle(60);
    expect(turn.defaults).toEqual(saved); if (key === 'y') expect(turn.text()).toContain('DEFAULT-SAVED');
  }
  const chosen = connecting(at => at === 1 ? { steps: ['one'] } : {}, { defaultSet: true });
  await chosen.say('connect one'); await chosen.connect('one'); await until(() => chosen.text().includes('ANSWER-2'), 'the follow-up'); await settle(300);
  expect(chosen.text()).not.toContain('for new sessions too?'); expect(chosen.defaults).toEqual([]);
});

it('an approved MCP server continues by itself in one new turn, and the screen says so when its trust question never opened', async () => {
  for (const asked of [true, false]) {
    const turn = connecting(at => at === 1 ? { mcp: 'fx' } : at === 2 && asked ? { trust: 'fx' } : {});
    await turn.say('add the fx server'); await until(() => turn.text().includes('ANSWER-2'), 'the follow-up'); await settle(200);
    // The turn holds no words of the person and never claims that a question was asked.
    expect(turn.sent[1]).toMatch(/^\s*--- deckent session note[\s\S]*The MCP server fx the person approved was added/u); expect(turn.sent[1]).not.toContain('was just asked');
    expect(turn.sent).toHaveLength(2); expect(turn.text().includes('The trust question for fx did not open')).toBe(!asked);
    if (!asked) { await turn.say('next'); await until(() => turn.sent.length === 3, 'the next message'); expect(turn.sent[2]).toContain('trust question for fx did not open'); }
  }
  const declined = mountWorkline({ labels: { ...WORKLINE_TEST_LABELS, windows: SLASH_WINDOW_TEST_LABELS }, async *streamTurn() {
    turns++; yield { kind: 'tool', phase: 'finished', callId: 'c', name: 'propose_mcp_server', target: '.', status: 'denied', ms: 1 }; yield { kind: 'text', text: 'DECLINED' }; yield { kind: 'done', finish: 'stop' };
  } } as Partial<WorklineProps>); let turns = 0;
  open.push(declined); await settle(60); declined.stdin.write('add fx'); await settle(30); declined.stdin.write('\r'); await until(() => declined.stdout.text.includes('DECLINED'), 'the answer'); await settle(300); expect(turns).toBe(1);
});

it('opens a read-only delivery from chat without asking, restoring or stopping a ticket before a separate key', async () => {
  const job = awaiting(), aside = { ...job, tasks: job.tasks.map(row => ({ ...row, resultBrief: { ...row.resultBrief!, setAside: true as const } })) };
  let current = job;
  const recorded = recordingPort({ dismissable: true }), ask = vi.fn(recorded.port.ask), dismiss = vi.fn(recorded.port.dismiss);
  const view = mountWorkline({ labels: { ...WORKLINE_TEST_LABELS, windows: SLASH_WINDOW_TEST_LABELS, work: workSurfaceLabels('en'), delivery: deliveryWindowLabels('en') },
    delivery: { port: { ...recorded.port, ask, dismiss }, confirmTimeoutMs: 60_000 },
    ledger: { scopeId: 's', listRunIds: async () => ['r'], inspectRun: async () => current, listWorkers: async () => ({ schemaVersion: 1, scopeId: 's', sources: [] }) } as unknown as WorklineLedgerPorts,
    async *streamTurn(_messages, _signal, input) {
      expect(input?.cardWindows?.deliveries).toBe(true);
      yield { kind: 'person-step', callId: 'd', named: true, step: { operation: 'deliveries.open', scopeId: 's', targets: [{ id: 'r', revision: 3 }, { id: 'gone', revision: 1 }], unavailable: 1 } };
      yield { kind: 'text', text: 'ANSWER' }; yield { kind: 'done', finish: 'stop' };
    }, decisionArmMs: 0 }, 160, { rows: 48 });
  open.push(view);
  const show = async () => {
    await settle(60); view.stdin.write('deliver it'); await settle(); view.stdin.write('\r');
    await until(() => view.stdout.frame.includes('ORDER-TASK') && view.stdout.frame.includes('Read-only'), 'read-only delivery');
    await settle(80);
  };
  current = aside; await show();
  expect(view.stdout.text).toContain('Unavailable items: 2');
  expect(ask).not.toHaveBeenCalled(); expect(dismiss).not.toHaveBeenCalled();
  view.stdin.write('\r'); await until(() => !view.stdout.frame.includes('Read-only'), 'closed on Enter');
  view.stdin.write('\r'); await settle(80); expect(ask).not.toHaveBeenCalled(); expect(dismiss).not.toHaveBeenCalled();
  current = job; await show(); expect(ask).not.toHaveBeenCalled();
  view.stdin.write('y'); await until(() => ask.mock.calls.length === 1, 'separate key').catch(error => { throw new Error(String(error) + view.stdout.frame); });
  expect(ask.mock.calls[0]![1]).toBe('person'); expect(dismiss).not.toHaveBeenCalled();
});

const words = 'işleri teslim al', question = 'Deliver the jobs?';
async function orderInput() {
  const sent: string[] = [];
  const view = mountWorkline({ labels: { ...WORKLINE_TEST_LABELS, windows: SLASH_WINDOW_TEST_LABELS, work: workSurfaceLabels('en'), delivery: deliveryWindowLabels('en') },
    decisionArmMs: 300, delivery: { port: recordingPort({ dismissable: true }).port, confirmTimeoutMs: 60_000 },
    ledger: { scopeId: 's', listRunIds: async () => [], listWorkers: async () => ({ schemaVersion: 1, scopeId: 's', sources: [] }) } as unknown as WorklineLedgerPorts,
    async *streamTurn(messages, _signal, input) {
      sent.push(input?.cardWindows?.typedDelivery ? String(messages.at(-1)?.content) : 'ordinary input');
      yield { kind: 'text', text: 'ANSWER' }; yield { kind: 'done', finish: 'stop' };
    } }, 160, { rows: 48, letterMs: 1000 });
  open.push(view);
  const press = async (key: string, ms = 60) => { view.stdin.write(key); await settle(ms); };
  const ask = async (line: string) => {
    await press(line); await press('\r');
    expect(sent).toEqual([]);
    expect(view.stdout.frame).toContain(question);
    expect(view.stdout.frame).toContain(words);
    await until(() => view.stdout.frame.includes('y yes'), 'armed question');
    await settle(200);
  };
  await settle(60);
  return { ...view, sent, press, ask };
}

it('sends a direct delivery order only for the freshly typed turn', async () => {
  const card = await orderInput();
  for (const character of words) await card.press(character, 12);
  await card.press('\r', 180);
  expect(card.sent).toEqual([words]);
  expect(card.stdout.text).not.toContain(question);
});

it('asks once for a coalesced delivery order and sends the same order once after yes', async () => {
  const card = await orderInput();
  await card.ask(words);
  await card.press('y', 150);
  expect(card.sent).toEqual([]);
  await card.press('\r'); await card.press('\r', 1100);
  expect(card.sent).toEqual([words]);
});

it('waits for a lone yes on a pasted delivery order and ignores later repeats', async () => {
  const card = await orderInput();
  await card.ask('\x1b[200~' + words + '\x1b[201~');
  await card.press('y', 700);
  expect(card.sent).toEqual([]);
  await until(() => card.sent.length === 1, 'confirmed order');
  for (let repeat = 0; repeat < 4; repeat++) await card.press('y', 35);
  expect(card.sent).toEqual([words]);
});

it('never sends a declined, recalled or pasted delivery order to chat', async () => {
  const card = await orderInput();
  for (const [line, key] of [[words, 'n'], [words, '\x1b'], ['\x1b[A', '\x1b'], ['\x1b[200~' + words + '\x1b[201~', 'n']] as const) {
    await card.ask(line);
    await card.press(key);
    await until(() => !card.stdout.frame.includes(question), 'declined question');
    expect(card.sent).toEqual([]);
  }
});

it('guards a delivery question against a sentence, a held yes and a pasted answer', async () => {
  const card = await orderInput();
  await card.ask(words);
  for (const letter of 'yarın bakarız') await card.press(letter, 30);
  await returnToCard(card, 'yarın bakarız');
  await settle(520);
  for (let repeat = 0; repeat < 8; repeat++) await card.press('y', 35);
  await settle(1200);
  await card.press('\x1b[200~y\x1b[201~', 1200);
  expect(card.stdout.frame).toContain(question);
  expect(card.sent).toEqual([]);
});

it('shows one guarded delivery card, reads the same details by key and chat, and only answers a fresh yes', async () => {
  const answer = vi.fn(async () => ({ delivered: ['job'], stopped: ['other'], queued: [], unknown: [], changed: false }));
  const port = recordingPort().port;
  port.sensitiveDelivery = vi.fn(async () => ({ answer, view: { digest: 'a'.repeat(64), expiresAt: Date.now() + 60_000, target: 'refs/heads/test',
    items: [{ runId: 'job', taskId: 'one', title: 'Release', reasons: ['packages'], paths: ['package.json'], added: 3, removed: 2, report: 'Version updated', verification: 'pending' as const }] } }));
  let turns = 0;
  const view = mountWorkline({ labels: { ...WORKLINE_TEST_LABELS, windows: SLASH_WINDOW_TEST_LABELS, work: workSurfaceLabels('en'), delivery: deliveryWindowLabels('en') },
    decisionArmMs: 300, delivery: { port, confirmTimeoutMs: 60_000 },
    ledger: { scopeId: 's', listRunIds: async () => [], listWorkers: async () => ({ schemaVersion: 1, scopeId: 's', sources: [] }) } as unknown as WorklineLedgerPorts,
    async *streamTurn() { turns++; yield { kind: 'text', text: 'ANSWER' }; yield { kind: 'done', finish: 'stop' }; } }, 145, { rows: 42 });
  open.push(view);
  const type = async (text: string) => { await settle(80); for (const key of text) { view.stdin.write(key); await settle(12); } view.stdin.write('\r'); };
  const see = async (text: string) => { await until(() => view.stdout.frame.includes(text), text); await settle(560); };
  await type('işleri teslim al');
  await until(() => view.stdout.frame.includes('Sensitive changes'), 'one automatic card');
  for (let repeat = 0; repeat < 12; repeat++) { view.stdin.write('y'); await settle(35); }
  await settle(800); expect(answer).not.toHaveBeenCalled();
  view.stdin.write('\x1b[B'); await settle(400);
  expect(view.stdout.frame).toContain('Release');
  view.stdin.write('d'); await see('package.json');
  expect(view.stdout.frame).toContain('+3'); expect(view.stdout.frame).toContain('Version updated');
  view.stdin.write('y'); await settle(80); expect(answer).not.toHaveBeenCalled();
  view.stdin.write('\x1b'); await see('Sensitive changes');
  view.stdin.write('\x1b'); await settle(130);
  await type('detaylandır'); await see('package.json');
  expect(turns).toBe(1);
  view.stdin.write('d'); await see('Sensitive changes');
  view.stdin.write('\x1b[200~y\x1b[201~'); await settle(120);
  view.stdin.write('yy'); await settle(700); expect(answer).not.toHaveBeenCalled();
  view.stdin.write('\x1b[B'); await settle(560); view.stdin.write('y');
  await until(() => answer.mock.calls.length === 1, 'single fresh answer');
  expect(answer).toHaveBeenCalledWith('yes');
  expect(port.sensitiveDelivery).toHaveBeenCalledOnce();
  await until(() => view.stdout.text.includes('Delivered job.') && view.stdout.text.includes('other'), 'mixed result');
});

for (const locale of ['tr', 'en'] as const) for (const columns of [80, 120, 140]) {
  it(`covers automatic live work and a passive offer, then restores unanswered work in ${locale} at ${columns}`, async () => {
    const tr = locale === 'tr', title = tr ? 'Hassas değişiklikler' : 'Sensitive changes';
    const { port } = recordingPort(), pending = pendingBrainFixture(), answer = vi.fn(async () => ({ delivered: [tr ? 'job-0' : 'r'], stopped: [], queued: [], unknown: [], changed: false }));
    port.sensitiveDelivery = async () => ({ answer, view: { expiresAt: Date.now() + 60_000, digest: 'b'.repeat(64), target: 'test',
      items: Array.from({ length: 36 }, (_, i) => ({ runId: i || tr ? 'job-' + i : 'r', taskId: 'task', title: 'Patch-' + i, paths: ['package.json'],
        reasons: ['packages'], added: 1, removed: 0, report: null, verification: 'pending' as const })) } });
    let current = run(RUNNING, 'active');
    const work = workSurfaceLabels(locale), windowTitle = (tr ? 'Teslim' : 'Delivery') + ' · ORDER-TASK';
    const view = mountWorkline({ labels: { ...WORKLINE_TEST_LABELS, windows: SLASH_WINDOW_TEST_LABELS, work, delivery: deliveryWindowLabels(locale),
      focus: { composer: 'INPUT-FOCUS', window: 'WINDOW-FOCUS', decide: 'DECIDE-HINT' } },
      ledger: { scopeId: 's', workerHeartbeatMs: 60_000, listRunIds: async () => ['r'], inspectRun: async () => current,
        listWorkers: async () => ({ schemaVersion: 1, scopeId: 's', sources: [] }), listApprovalPage: async () => ({ items: [], nextAfter: null }) } as unknown as WorklineLedgerPorts,
      pollMs: 25, maxTrackedRuns: 4, delivery: { port, confirmTimeoutMs: 60_000 },
      async *streamTurn() { yield { kind: 'text', text: 'ANSWER' }; yield { kind: 'done', finish: 'stop' }; },
      doPlan: { planning: 'PLANNING', cancelHint: 'CANCEL', requestHint: 'REQUEST', lines: () => ['WORK-STARTED', 'PLAN-RESULT'],
        plan: async () => ({ ...pending, run: current, proposal: { ...pending.proposal, status: 'accepted', approval: null } }) },
    }, columns, { rows: 36, letterMs: columns === 120 ? 100 : 10 });
    open.push(view);
    const press = async (keys: string, ms = 70) => { view.stdin.write(keys); await settle(ms); };
    await settle(80); await press('/do process order\r');
    await until(() => view.stdout.frame.includes('PLAN-RESULT'), 'plan'); await press('\u000f'); await press('\x1b');
    await until(() => view.stdout.frame.includes(work.live!.tasksTitle), 'automatic live window');
    current = awaiting();
    await until(() => view.stdout.frame.includes(windowTitle) && view.stdout.frame.includes('DECIDE-HINT'), 'passive preview');
    const type = async (text: string) => { for (const letter of text) await press(letter, 12); await press('\r'); };
    if (columns === 120) {
      if (tr) {
        await press('\x0f');
        await press('iş'); await type('leri teslim al');
        await until(() => view.stdout.frame.includes('İşleri teslim edeyim mi?'), 'coalesced prefix');
        await press('\x1b', 200);
        expect(answer).not.toHaveBeenCalled();
      }
      await press('\x0f');
      expect(view.stdout.frame).toContain('WINDOW-FOCUS');
    }
    await type(tr ? 'işleri teslim al' : 'deliver the jobs');
    await until(() => view.stdout.frame.includes(title), 'one order card');
    expect(view.stdout.frame).not.toContain(windowTitle);
    expect(view.stdout.frame).not.toContain(work.live!.tasksTitle);
    await press('\x1b', 250);
    expect(view.stdout.frame).toContain(windowTitle);
    expect(answer).not.toHaveBeenCalled();
    await type(tr ? 'detaylandır' : 'details');
    await until(() => view.stdout.frame.includes('package.json'), 'details over automatic windows');
    await press('\x1b');
    expect(view.stdout.frame).not.toContain('Patch-35');
    await settle(100); await press('y', 200);
    for (let page = 0; page < 10 && !view.stdout.frame.includes('Patch-35'); page++) await press('y', 200);
    expect(view.stdout.frame).toContain('Patch-35');
    expect(answer).not.toHaveBeenCalled();
    const decline = columns === 140;
    if (decline) answer.mockRejectedValueOnce({ code: 'DELIVERY_CONFIRMATION_DECLINED' });
    await press(decline ? 'n' : 'y', 200);
    expect(answer).toHaveBeenCalledExactlyOnceWith(decline ? 'no' : 'yes');
    if (!tr) expect(view.stdout.frame).not.toContain(windowTitle);
    if (tr) {
      expect(view.stdout.frame).toContain(windowTitle);
      await press('\x0f'); await press('\x1b');
    }
    await until(() => view.stdout.frame.includes(work.live!.tasksTitle), 'restored automatic live window');
  });
}

function batchTerminal(locale: 'tr' | 'en' = 'tr', timeout = 60_000, columns = 150, letterMs = 10) {
  const { port } = recordingPort(), sent: string[] = [];
  const result = { delivered: ['job'], stopped: [], queued: [], unknown: [], changed: false };
  const answer = vi.fn(async () => result);
  let reads = 0;
  const read = vi.fn(async () => ({ answer, view: { digest: (++reads).toString().repeat(64), expiresAt: Date.now() + timeout, target: 'test',
    items: [{ runId: 'job', taskId: 'one', title: 'Patch-' + reads, reasons: ['packages'], paths: ['package.json'], added: 1, removed: 0, report: null, verification: 'pending' as const }] } }));
  port.sensitiveDelivery = read;
  const view = mountWorkline({ labels: { ...WORKLINE_TEST_LABELS, decisionArm: decisionArmLabels(locale), focus: { composer: 'INPUT', window: 'CARD', decide: 'Ctrl+O' }, windows: SLASH_WINDOW_TEST_LABELS, work: workSurfaceLabels(locale), delivery: deliveryWindowLabels(locale) },
    decisionArmMs: 300, delivery: { port, confirmTimeoutMs: timeout },
    ledger: { scopeId: 's', workerHeartbeatMs: 60_000, listRunIds: async () => [], listWorkers: async () => ({ schemaVersion: 1, scopeId: 's', sources: [] }) } as unknown as WorklineLedgerPorts,
    async *streamTurn(messages) { sent.push(String(messages.at(-1)?.content)); yield { kind: 'text', text: 'ANSWER' }; yield { kind: 'done', finish: 'stop' }; } }, columns, { rows: 42, letterMs });
  open.push(view);
  const press = async (key: string, ms = 80) => { view.stdin.write(key); await settle(ms); };
  const type = async (line = 'işleri teslim al') => { await settle(80); for (const key of line) await press(key, 12); await press('\r'); };
  const start = async () => { await type(); await until(() => view.stdout.frame.includes('Patch-1'), 'first card'); await settle(520); };
  return { ...view, sent, start, press, type, answer, read, result };
}

for (const locale of ['tr', 'en'] as const) {
  for (const pace of [80, 250, 600]) {
    it(`keeps every letter at ${pace} ms in ${locale} across a submit and explicit focus`, async () => {
      const card = batchTerminal(locale, 120_000, 150, 1000);
      await card.start();
      for (const sentence of ['yarın bakarız', 'yes but wait', 'nasıl', 'nedir bu', 'evet', 'hayır']) {
        for (const letter of sentence) await card.press(letter, pace);
        expect(card.answer).not.toHaveBeenCalled();
        expect(card.stdout.frame).toContain(sentence);
        expect(card.stdout.frame).toContain('Patch-1');
        expect(card.stdout.frame).toContain('Ctrl+O');
        await card.press('\x15');
        await card.press('\x0f', 400);
      }
      await card.type('hello');
      await card.type('yarın bakarız');
      expect(card.stdout.frame).toContain('QUEUED');
      expect(card.stdout.frame).toContain('yarın bakarız');
      expect(card.answer).not.toHaveBeenCalled();
      await card.press('\x0f', 400); await card.press('\x1b', 350);
      await until(() => card.sent.length === 3, 'messages released');
      expect(card.sent.slice(1)).toEqual(['hello', 'yarın bakarız']);
    }, 60_000);
  }

  it('selects, cancels and sends only a deliberate single letter in ' + locale, async () => {
    for (const [key, submit] of [['y', ''], ['n', ''], ['y', '\r']] as const) {
      const card = batchTerminal(locale, 60_000, 150, 1000);
      await card.start();
      await card.press('y'); await card.press('\x1b', 1100);
      expect(card.answer).not.toHaveBeenCalled();
      expect(card.stdout.frame).toContain('Patch-1');
      await card.press(key, 120);
      expect(card.stdout.frame).toContain(key === 'y' ? locale === 'tr' ? 'Evet seçildi' : 'Yes selected' : locale === 'tr' ? 'Hayır seçildi' : 'No selected');
      expect(card.answer).not.toHaveBeenCalled();
      if (submit) await card.press(submit);
      else await settle(1050);
      expect(card.answer).toHaveBeenCalledExactlyOnceWith(key === 'y' ? 'yes' : 'no');
    }
  });
}

it('cancels a pending shortcut on paste, blur, focus transfer, resize or expiry', async () => {
  const card = batchTerminal('tr', 60_000, 150, 250);
  await card.start();
  for (const event of ['paste', 'blur', 'resize', 'focus']) {
    await card.press('y');
    expect(card.stdout.frame).toContain('Evet seçildi');
    if (event === 'paste') await card.press('\x1b[200~y\x1b[201~');
    if (event === 'blur') card.stdin.emit('blur');
    if (event === 'resize') card.stdout.emit('resize');
    if (event === 'focus') await card.press('\x0f');
    await settle(420);
    expect(card.answer).not.toHaveBeenCalled();
    if (event === 'paste') await card.press('\x1b[B');
  }
  const expired = batchTerminal('en', 1000, 150, 1000);
  await expired.start(); await expired.press('n');
  expect(expired.stdout.frame).toContain('No selected');
  await settle(1100);
  expect(expired.answer).not.toHaveBeenCalled();
});

it('distinguishes permanent refusal from leaving a batch unanswered', async () => {
  const card = batchTerminal(); await card.start();
  expect(card.stdout.frame).toContain('n hiçbiri (kalıcı)');
  expect(card.stdout.frame).toContain('Esc yanıtsız');
});

for (const locale of ['tr', 'en'] as const) {
  it('reports an unread card without claiming an uncertain delivery in ' + locale, async () => {
    const card = batchTerminal(locale);
    card.read.mockRejectedValueOnce({ code: 'LOCAL_RUNTIME_UNAVAILABLE' });
    await card.type(); await until(() => card.read.mock.calls.length > 0, 'read'); await settle(100);
    expect(card.stdout.text).toContain(locale === 'tr' ? 'Yanıt gönderilmedi' : 'No answer was sent');
    expect(card.stdout.text).not.toMatch(/belirsiz|uncertain/u);
    expect(card.answer).not.toHaveBeenCalled();
  });

  it('reopens a rejected yes and distinguishes a lost reply in ' + locale, async () => {
    const card = batchTerminal(locale);
    card.answer.mockRejectedValueOnce({ code: 'QUEUE_CONFIRMATION_REQUIRED' }).mockRejectedValueOnce({ code: 'LOCAL_RUNTIME_TRANSPORT' });
    await card.start(); await card.press('y', 800);
    expect(card.stdout.text).toContain(locale === 'tr' ? 'Bu Evet sayılmadı' : 'This yes does not count');
    expect(card.stdout.text).not.toMatch(/belirsiz|uncertain/u);
    expect(card.stdout.frame).toContain('Patch-2');
    expect(card.answer).toHaveBeenCalledOnce();
    await card.press('\x1b[B'); await card.press('y', 300);
    expect(card.stdout.text).toContain(locale === 'tr' ? 'sonuç belirsiz' : 'result is uncertain');
    expect(card.read).toHaveBeenCalledTimes(2);
  });
}

it('keeps held input out of the draft and asks afresh for the changed part', async () => {
  const card = batchTerminal('tr', 60_000, 150, 1000);
  card.answer.mockImplementationOnce(async () => { await settle(310); return { ...card.result, stopped: ['job', 'other'], delivered: [], changed: true }; });
  await card.start();
  for (let i = 0; i < 18; i++) await card.press('y', 45);
  expect(card.stdout.frame).not.toContain('Patch-2');
  await settle(1100);
  expect(card.answer).not.toHaveBeenCalled();
  await card.press('\x1b[B'); await card.press('y', 1700);
  expect.soft(card.stdout.text).not.toMatch(/job(?:, other)? için teslim durdu/u);
  expect.soft(card.stdout.text).toContain('yeni kart');
  expect.soft(card.stdout.text).not.toContain('yyy');
  expect(card.stdout.frame).toContain('Patch-2');
  expect(card.stdout.text).toContain('other için teslim durdu');
  expect(card.answer).toHaveBeenCalledOnce();
  await card.press('y', 1250);
  expect(card.answer).toHaveBeenCalledTimes(2);
});

it('opens details on the first chat request while the question is still open', async () => {
  const card = batchTerminal(); await card.start(); await card.press('\u000f'); await card.type('detaylandır');
  await settle(450); expect(card.stdout.frame).toContain('package.json');
  expect(card.sent).toHaveLength(1); expect(card.read).toHaveBeenCalledOnce(); expect(card.answer).not.toHaveBeenCalled();
  await card.press('\x1b'); expect(card.stdout.frame).not.toContain('package.json');
});

it('sends the first details message after an unanswered card expires to chat', async () => {
  const card = batchTerminal('tr', 1100); await card.start(); await card.press('\x1b');
  await until(() => card.stdout.text.includes('Yanıt verilmedi'), 'left unanswered'); await settle(650);
  await card.type('details'); await settle(150);
  expect(card.sent).toEqual(['işleri teslim al', 'details']); expect(card.answer).not.toHaveBeenCalled();
});

const uncertain = { tr: 'Bu işler için sonuç belirsiz. /deliver ile kontrol edin.', en: 'The delivery result is uncertain. Check /deliver.' };

it('queues every letter during a five-second answer, excluding only the held yes', async () => {
  const card = batchTerminal();
  card.answer.mockImplementationOnce(async () => { await settle(5000); return card.result; });
  await card.start(); await card.press('y', 500);
  for (let i = 0; i < 5; i++) await card.press('y', 40);
  await card.type('merhaba');
  expect(card.stdout.frame).toContain('Yanıt kontrol ediliyor');
  expect(card.stdout.frame).toContain('QUEUED');
  expect(card.sent).toHaveLength(1);
  await until(() => card.sent.length === 2, 'queue drains after the answer');
  expect(card.sent[1]).toBe('merhaba');
  expect(card.answer).toHaveBeenCalledOnce();
});

it('Esc leaves a hanging yes, advances the queue and ignores a late changed result', async () => {
  const card = batchTerminal(), late = Promise.withResolvers<typeof card.result>();
  card.answer.mockReturnValueOnce(late.promise);
  await card.start(); await card.press('y'); await card.type('yeni'); await card.press('\x1b', 250);
  expect(card.sent[1]).toBe('yeni');
  late.resolve({ ...card.result, changed: true }); await settle(300);
  expect(card.read).toHaveBeenCalledOnce();
  expect(card.stdout.frame.split(uncertain.tr)).toHaveLength(2);
  expect(card.stdout.text).not.toMatch(/iptal edildi|gönderilmedi|yeni kart/iu);
});

it('Ctrl+C releases a hung first read without reporting a sent answer or opening a late card', async () => {
  const card = batchTerminal(), gate = Promise.withResolvers<void>(), read = card.read.getMockImplementation()!;
  card.read.mockImplementationOnce(async () => { await gate.promise; return read(); });
  await card.type(); await card.type('devam'); await card.press('\x03', 200);
  expect(card.sent[1]).toBe('devam');
  gate.resolve(); await settle(300);
  expect(card.stdout.text).not.toMatch(/belirsiz|Patch-1/u);
});

it('Ctrl+O then Ctrl+C releases a hung replacement read and ignores the late card', async () => {
  const card = batchTerminal(), gate = Promise.withResolvers<void>(), read = card.read.getMockImplementation()!;
  card.answer.mockResolvedValueOnce({ ...card.result, changed: true });
  await card.start(); card.read.mockImplementationOnce(async () => { await gate.promise; return read(); });
  await card.press('y'); await until(() => card.read.mock.calls.length === 2, 'replacement read');
  await card.press('\x0f'); await card.type('devam'); await card.press('\x03', 200);
  expect(card.sent[1]).toBe('devam');
  gate.resolve(); await settle(400);
  expect(card.stdout.frame.split(uncertain.tr)).toHaveLength(2);
  expect(card.stdout.text).not.toMatch(/Patch-2|yeni kart|gönderilmedi/u);
});

for (const locale of ['tr', 'en'] as const) {
  it('bounds the ' + (locale === 'tr' ? 'answer' : 'replacement read') + ' and reports uncertainty in ' + locale, async () => {
    const card = batchTerminal(locale, 1500);
    await card.start();
    if (locale === 'tr') card.answer.mockReturnValueOnce(new Promise(() => {}));
    else {
      card.answer.mockResolvedValueOnce({ ...card.result, changed: true });
      card.read.mockReturnValueOnce(new Promise(() => {}));
    }
    await card.press('y'); await card.type('next'); await settle(1600);
    expect(card.stdout.text).toContain(uncertain[locale]);
    expect(card.sent[1]).toBe('next');
  });

  it('reports only the missing card after a rejected yes in ' + locale, async () => {
    const card = batchTerminal(locale);
    card.answer.mockRejectedValueOnce({ code: 'QUEUE_CONFIRMATION_REQUIRED' });
    await card.start(); card.read.mockRejectedValueOnce(new Error('unavailable')); await card.press('y', 450);
    expect(card.stdout.text).toContain(locale === 'tr' ? 'Güncel kart bulunamadı' : 'No current card was found');
    expect(card.stdout.text).not.toMatch(/Güncel kart açılıyor|Opening the current card/u);
  });
}

for (const locale of ['tr', 'en'] as const) {
  const tr = locale === 'tr';
  it('waits for a person-opened tasks window, shows details and resumes once in ' + locale, async () => {
    const card = batchTerminal(locale, 60_000, tr ? 120 : 80);
    await card.type('/tasks'); await card.press('\x0f'); await card.type();
    await until(() => card.stdout.text.includes(tr ? 'Pencereyi kapatınca' : 'Close this window'), 'why it waits');
    expect(card.stdout.frame).not.toContain('Patch-1');
    await card.type(tr ? 'detaylandır' : 'details');
    await until(() => card.stdout.text.includes('package.json'), 'inline details');
    expect(card.stdout.text).toMatch(/package\.json[^\n]*\n[^\n]*\+1/u);
    await card.press('\x0f'); await card.press('\x1b');
    await until(() => card.stdout.frame.includes(tr ? 'Teslim ayrıntıları' : 'Delivery details'), 'automatic details');
    await card.press('\x1b'); await card.press('\x1b', 350);
    expect(card.stdout.frame).not.toContain(tr ? 'Hassas değişiklikler' : 'Sensitive changes');
    expect(card.read).toHaveBeenCalledOnce(); expect(card.answer).not.toHaveBeenCalled();
    expect(card.sent).toHaveLength(1);
  });

  it('preserves an intervening draft until cleared and never reopens on Esc in ' + locale, async () => {
    const card = batchTerminal(locale, 60_000, tr ? 80 : 120);
    const gate = Promise.withResolvers<void>(), read = card.read.getMockImplementation()!;
    card.read.mockImplementationOnce(async () => { await gate.promise; return read(); });
    await card.type(); await card.press('my draft'); gate.resolve();
    await until(() => card.stdout.text.includes(tr ? 'Taslağı' : 'clear your draft'), 'draft reason');
    expect(card.stdout.frame).toContain('my draft'); expect(card.stdout.frame).not.toContain('Patch-1');
    await card.press('\x15'); await until(() => card.stdout.frame.includes('Patch-1'), 'after clear');
    await settle(420); await card.press('\x1b', 350);
    expect(card.stdout.frame).not.toContain('Patch-1');
    expect(card.read).toHaveBeenCalledOnce(); expect(card.answer).not.toHaveBeenCalled();
  });
}

for (const locale of ['tr', 'en'] as const) for (const columns of [80, 120]) {
  it(`keeps the verification result, explains the queue and closes an adopted card once in ${locale} at ${columns}`, async () => {
    const tr = locale === 'tr', { port } = recordingPort(), original = port.preview;
    const summary = deliverySummaryFixture(), runId = '12345678'.repeat(8), branch = 'refs/heads/integration';
    const verification = { state: 'available' as const, runId: 'queue-verify-' + runId, phase: 'accepted' as const, evidence: summary.acceptance.evidence };
    port.preview = async target => ({ ...await original(target), queueTarget: branch, summary: { ...summary, tests: { ...summary.tests, verification } } });
    port.queue = { reattempt: async () => false, prepareCurrent: async (target, id) => targetQueueViewSchema.parse({
      schemaVersion: 1, commandId: id, identity: { scopeId: 's', runId: target.runId, taskId: 'task', attemptId: 'a', generation: 1, layoutRevision: 'l' },
      operation: 'delivery', target: { kind: 'git-ref', id: branch }, display: { schemaVersion: 1, labelKey: 'queue.git.target', basisKey: 'queue.git.basis',
        versionKey: 'queue.git.version', prepareActionKey: 'queue.git.prepare' }, state: 'queued', outcome: null, revision: 0, observedAt: Date.now(),
      freshness: 'last-known', position: 2, nextAction: 'wait-service', responsibility: 'service', basis: null, verification: null, evidenceRefs: [],
      ...(target.runId === 'first' ? { position: 1, state: 'awaiting-confirmation', nextAction: 'confirm-batch' } : {}) }),
      inspect: async () => null, confirm: async () => { throw new Error('unexpected confirmation'); } };
    const base = awaiting(runId, 'Manifest');
    const known = columns === 80;
    let current = known ? awaiting('first', 'Earlier') : base, notify!: (text: string) => void;
    const shown = mountWorkline({ labels: { ...WORKLINE_TEST_LABELS, windows: SLASH_WINDOW_TEST_LABELS, work: workSurfaceLabels(locale), delivery: deliveryWindowLabels(locale) },
      delivery: { port, confirmTimeoutMs: 60_000 }, ledger: { scopeId: 's', workerHeartbeatMs: 60_000, listRunIds: async () => [current.runId], inspectRun: async () => current,
        listWorkers: async () => ({ schemaVersion: 1, scopeId: 's', sources: [] }) } as unknown as WorklineLedgerPorts,
      permitDelivered(listener) { notify = listener; return () => {}; } }, columns, { rows: 48 });
    open.push(shown);
    if (known) {
      await settle(90); shown.stdin.write('/deliver\r');
      await until(() => shown.stdout.frame.includes('note.txt'), 'first preview');
      await settle(120); shown.stdin.write('y');
      await until(() => shown.stdout.frame.includes(tr ? 'Tam partiyi onayla' : 'Confirm exact batch'), 'earlier card');
      shown.stdin.write('\x1b'); await settle(120);
      current = base;
    }
    await settle(90); shown.stdin.write('/deliver\r');
    await until(() => shown.stdout.frame.includes(tr ? 'teslim kuyruğu' : 'delivery queue'), 'system check');
    expect(shown.stdout.frame).not.toContain('queue-verify-');
    await settle(120); shown.stdin.write('y');
    const squeeze = (text: string) => text.replace(/[│┃\s]+/gu, '');
    await until(() => squeeze(shown.stdout.text).includes(squeeze(tr ? 'işleri teslim al' : 'deliver the jobs')), 'queue guidance');
    if (known) expect(squeeze(shown.stdout.text)).toContain(squeeze(tr ? 'önceki kartın yanıtını bekliyor' : 'is waiting for an earlier card'));
    await settle(100); shown.stdin.write('/deliver\r');
    await until(() => shown.stdout.frame.includes(tr ? 'Teslim · Manifest' : 'Delivery · Manifest'), 'reopened');
    current = { ...base, tasks: [{ ...base.tasks[0]!, resultBrief: { ...base.tasks[0]!.resultBrief,
      runDelivery: { state: 'adopted', commandId: 'receipt', commit: COMMIT } } }] } as unknown as RunView;
    notify(tr ? 'Teslim edildi: ' + runId + '.' : 'Delivered ' + runId + '.');
    await settle(200);
    expect(shown.stdout.frame).not.toMatch(/(?:Teslim|Delivery) · Manifest/u);
    expect(shown.stdout.frame).not.toContain(runId);
    expect(shown.stdout.frame.match(/(?:Teslim edildi|Delivered): Manifest/gu)).toHaveLength(1);
  });
}

it('keeps a chosen delivery in front and does not renew the deadline while waiting', async () => {
  const { port } = recordingPort(), answer = vi.fn(), read = vi.fn(async () => ({ answer, view: {
    expiresAt: Date.now() + 900, digest: 'e'.repeat(64), target: 'test', items: [{ runId: 'r', taskId: 'task', title: 'Expired patch',
      reasons: ['packages'], paths: ['package.json'], added: 1, removed: 0, report: null, verification: 'pending' as const }] } }));
  port.sensitiveDelivery = read;
  const view = mountWorkline({ labels: { ...WORKLINE_TEST_LABELS, windows: SLASH_WINDOW_TEST_LABELS, work: workSurfaceLabels('en'), delivery: deliveryWindowLabels('en') },
    ledger: { scopeId: 's', workerHeartbeatMs: 60_000, listRunIds: async () => ['r'], inspectRun: async () => awaiting(),
      listWorkers: async () => ({ schemaVersion: 1, scopeId: 's', sources: [] }) } as unknown as WorklineLedgerPorts,
    delivery: { port, confirmTimeoutMs: 60_000 }, async *streamTurn() { yield { kind: 'text', text: 'ANSWER' }; yield { kind: 'done', finish: 'stop' }; } }, 120, { rows: 40 });
  open.push(view);
  const press = async (line: string) => { view.stdin.write(line); await settle(75); };
  await settle(90); await press('/deliver\r'); await until(() => view.stdout.frame.includes('note.txt'), 'chosen preview');
  await press('\x0f');
  for (const key of 'deliver the jobs') { view.stdin.write(key); await settle(15); }
  await press('\r'); await until(() => view.stdout.text.includes('Close this window'), 'held for /deliver');
  expect(view.stdout.frame).toContain('note.txt');
  await settle(950); await press('\x0f'); await press('\x1b');
  await until(() => view.stdout.text.includes('Time ran out'), 'original deadline');
  expect(view.stdout.text).not.toContain('Expired patch');
  expect(answer).not.toHaveBeenCalled(); expect(read).toHaveBeenCalledOnce();
});

it('checks a conflicting selection against the fresh receipt before dropping a stale preview', async () => {
  const { port } = recordingPort(), controls = Promise.withResolvers<void>(), base = awaiting();
  let current = base;
  port.preview = async () => { await controls.promise; throw Object.assign(new Error('SELECTION-CONFLICT'), { code: 'RUN_STORE_CONFLICT' }); };
  const view = mountWorkline({ labels: { ...WORKLINE_TEST_LABELS, windows: SLASH_WINDOW_TEST_LABELS, work: workSurfaceLabels('en'), delivery: deliveryWindowLabels('en') },
    ledger: { scopeId: 's', workerHeartbeatMs: 60_000, listRunIds: async () => ['r'], inspectRun: async () => current,
      listWorkers: async () => ({ schemaVersion: 1, scopeId: 's', sources: [] }) } as unknown as WorklineLedgerPorts,
    delivery: { port, confirmTimeoutMs: 60_000 } }, 80, { rows: 42 });
  open.push(view);
  await settle(80); view.stdin.write('/deliver\r'); await until(() => view.stdout.frame.includes('Delivery · ORDER-TASK'), 'loading');
  current = { ...base, tasks: [{ ...base.tasks[0]!, resultBrief: { ...base.tasks[0]!.resultBrief,
    runDelivery: { state: 'adopted', commandId: 'receipt', commit: COMMIT } } }] } as unknown as RunView;
  controls.resolve();
  await until(() => view.stdout.frame.includes('Delivered: ORDER-TASK'), 'confirmed delivery');
  expect(view.stdout.text).not.toContain('SELECTION-CONFLICT');
});

it('preserves order during a zero or one millisecond handoff to the composer', async () => {
  const card = batchTerminal('tr', 60_000, 150, 1000);
  await card.start();
  for (const delay of [0, 1]) {
    for (const ch of 'yarın nasıl') {
      card.stdin.write(ch);
      if (delay) await settle(delay); else await new Promise<void>(resolve => setImmediate(resolve));
    }
    await settle(150);
    expect(card.answer).not.toHaveBeenCalled();
    expect(card.stdout.frame).toContain('yarın nasıl');
    await card.press('\x15'); await card.press('\x0f', 400);
  }
});
