import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { stripVTControlCharacters } from 'node:util';
import { onboardingSteps, settleOnboardingReady, loadOnboardingScreens, deferredOnboardingNotice, guideQuestion, FirstTaskRegistry, firstTaskIntent, firstSignedInHost, createOnboardingSession, type OnboardingPort, type OnboardingSnapshot } from '#surfaces/core/terminal-onboarding/index.js';
import { planSetup, SetupStageRegistry, WORK_SETUP_FAMILY, type SetupStage } from '#engine/index.js';
import { t } from '#platform/index.js';
import { DECISION_REPEAT_MS } from '#surfaces/core/terminal-window/index.js';
import { personEnv, unsetRunnerMarkers } from '../support/person-env.js';
import { until, settle, WORKLINE_TEST_LABELS } from '../support/workline-harness.js';
// M1: in-process person journeys: the runner's own markers are not this person's.
beforeEach(unsetRunnerMarkers); afterEach(() => { vi.unstubAllEnvs(); });
/** Selection starts only after the visible card's registry-defined input guard. */
async function waitForCard(frame: () => string, text: string) {
  const { default: presentation } = await import('../../../src/surfaces/core/terminal-onboarding/internal/presentation.json', { with: { type: 'json' } });
  await until(() => frame().includes(text), text);
  await settle(Math.max(presentation.cardInputGuardMs, DECISION_REPEAT_MS) + 30); // also a separate press after the previous card's Enter
}
it('requires the edited onboarding text to earn its own drawn frame before submission', async () => {
  const { askOnboardingQuestion } = await import('../../../src/surfaces/core/terminal-onboarding/internal/question.js');
  const { PassThrough, Writable } = await import('node:stream');
  let frame = '';
  const stdout = Object.assign(new Writable({ write(chunk, _encoding, next) { frame += String(chunk); next(); } }), { isTTY: true, columns: 80, rows: 24 });
  const stdin = Object.assign(new PassThrough(), { isTTY: true, setRawMode() { return stdin; }, ref() { return stdin; }, unref() { return stdin; } });
  const controller = new AbortController(), sent: string[] = [];
  const answer = askOnboardingQuestion({ title: 'Task', body: [], choices: [], step: 1, total: 1, text: true },
    { locale: 'en', agentEnvironment: undefined, env: personEnv({ TERM: 'xterm-256color' }), stdin: stdin as never, stdout: stdout as never, signal: controller.signal },
    async value => { sent.push(value.text!); });
  try {
    await waitForCard(() => frame, 'Task');
    stdin.write('one'); await settle(220);
    stdin.write('\u001b[200~two\u001b[201~\r'); await settle(50);
    expect(sent).toEqual([]);
    await until(() => frame.includes('onetwo'), 'changed text');
    stdin.write('\r'); await settle(50); expect(sent).toEqual([]);
    await settle(160); stdin.write('\r');
    expect(await answer).toEqual({ id: 'submit', text: 'onetwo' });
    expect(sent).toEqual(['onetwo']);
  } finally { controller.abort(); await answer; stdin.destroy(); stdout.destroy(); }
});

const observation = { schemaVersion: 2 as const, environment: { platform: 'linux' as const, node: 'supported' as const },
  language: { configured: 'en' as const, requested: null, system: null }, folder: { installation: 'present' as const, homeRoot: false, configuredScope: 's', suggestedScope: null },
  profile: { available: [], selected: null }, policy: { state: 'current' as const }, sandbox: { realm: 'bubblewrap' as const, selfTest: 'ok' as const, usernsRestricted: false },
  model: { connections: 1 }, check: { state: 'ok' as const } };
const snapshot: OnboardingSnapshot = { configBasis: { projectDigest: 'a'.repeat(64), globalDigest: 'b'.repeat(64) }, observation, plan: planSetup(observation, undefined, new SetupStageRegistry(), { phase: 'onboarding' }), answers: {}, deferred: [], modelUsable: true,
  folder: 'orders', folderFacts: { kind: 'documents', entries: ['orders.pdf'] }, scopeId: 's',
  hosts: [{ id: 'first', cli: 'absent', login: 'found' }, { id: 'second', cli: 'found', login: 'found' }],
  budget: { needed: true, presetUsd: 10, presetsUsd: [5, 10, 25], currentUsd: 0 }, permissions: { state: 'applied', reason: '' }, pending: [] };
it('U4-4: bounded registry selection supplies three applicable choices, sealed extension and explicit submission only', () => {
  const registry = new FirstTaskRegistry(); registry.register([{ id: 'business', order: 1, kinds: ['documents'], requires: [], labelKey: 'onboarding.firstTask.topics.label', intentKey: 'onboarding.firstTask.topics.intent', effectKey: 'onboarding.firstTask.readOnly' }]);
  expect(registry.select(snapshot.folderFacts).map(row => row.id)).toEqual(['business', 'folder-summary', 'topics']);
  expect(() => registry.register([])).toThrow();
  for (const kind of ['unknown', 'documents'] as const) expect(new FirstTaskRegistry().select({ kind, entries: [] }).map(row => row.id)).toEqual(['folder-summary', 'topics', 'questions']);
  // OB3: the three follow the folder's own facts (registry patterns over its visible names), never one generic list.
  const pick = (kind: 'coding' | 'empty', entries: readonly string[]) => new FirstTaskRegistry().select({ kind, entries }).map(row => row.id);
  expect(pick('coding', ['README.md', 'tests', 'src'])).toEqual(['project-summary', 'readme', 'tests']);
  expect(pick('coding', ['package.json', 'src'])).toEqual(['project-summary', 'build-run', 'readme-write']);
  expect(pick('coding', [])).toEqual(['new-project', 'readme-write', 'plan']);
  expect(pick('empty', [])).toEqual(['new-project', 'plan', 'draft']);
  const input = { text: 'Inspect orders', scopeId: 's', folder: 'orders', commandId: 'one' };
  expect(firstTaskIntent({ ...input, action: 'highlight' })).toBeNull(); expect(firstTaskIntent({ ...input, action: 'later' })).toBeNull();
  expect(firstTaskIntent({ ...input, action: 'submit' })).toEqual({ intent: 'Inspect orders', scopeId: 's', folder: 'orders', commandId: 'one' });
});
it('U4-1/U4-2/U4-3: observed first signed-in default, dynamic progress, defer/reopen and metered preset without implicit apply', async () => {
  const deferred: string[] = [], port = { observe: async () => snapshot, assertPerson: async () => {}, defer: async (id: string) => { deferred.push(id); } } as OnboardingPort;
  expect(firstSignedInHost(snapshot)).toBe('second');
  const session = createOnboardingSession(port, snapshot), first = session.model().steps[0]!;
  expect(first.kind).toBe('budget');
  const unknown = { ...session.model(), snapshot: { ...snapshot, budget: { ...snapshot.budget, currentUsd: null, reason: 'POLICY_DENIED' } } };
  expect(guideQuestion(unknown, 'budget', 'tr').choices).toEqual([]);
  expect(guideQuestion(session.model(), 'budget', 'tr').initial).toBe('10');
  await session.defer(first); expect(deferred).toEqual(['onboarding:budget']);
  const notice = deferredOnboardingNotice({ ...snapshot, deferred }, 'tr');
  expect(notice).toContain('/setup'); expect(notice).not.toContain('onboarding:budget'); expect(session.model().completed).toBe(1);
  expect(session.model().steps).toEqual([]);
  const reopened = createOnboardingSession(port, { ...snapshot, deferred }, true);
  expect(reopened.model().steps.map(row => row.kind)).toEqual(['stage', 'budget']);
  expect(reopened.model().steps[0]?.id).toBe('core:model');
  // Owner 2026-10-30: Esc · Later on the model card holds also while no model is usable (was İ-2); the deferral stays named; /setup and the model focus reopen it.
  const unconnected = { ...observation, model: { connections: 0 } };
  const chatOnly = { ...snapshot, observation: unconnected, plan: planSetup(unconnected, undefined, new SetupStageRegistry(), { phase: 'onboarding' }), deferred: ['core:model'], modelUsable: false };
  expect(onboardingSteps(chatOnly).some(row => row.id === 'core:model')).toBe(false);
  expect(deferredOnboardingNotice(chatOnly, 'en')).toMatch(/model.*\/setup/isu);
  expect(onboardingSteps(chatOnly, true).some(row => row.id === 'core:model')).toBe(true);
  expect(createOnboardingSession(port, chatOnly, true, 'model').model().steps.map(row => row.id)).toEqual(['core:model']);
  let attestations = 0;
  const stopped = { assertPerson: async () => { attestations++; throw new Error('must not open'); } } as OnboardingPort;
  const { runOnboardingSession } = await loadOnboardingScreens();
  expect(await runOnboardingSession(stopped, {} as never, { locale: 'tr', signal: AbortSignal.abort() })).toBeNull();
  expect(attestations).toBe(0);
  // R3d: a model-less opening shows no welcome, so it records no welcome marker (it stays offered once a model is usable).
  const noModel = { ...snapshot, modelUsable: false, budget: { ...snapshot.budget, needed: false }, plan: { ...snapshot.plan, stages: [] } }, marks: string[] = [];
  expect(await runOnboardingSession({ ...port, observe: async () => noModel, defer: async (id: string) => { marks.push(id); } },
    { locale: 'en' } as never, { locale: 'en' })).toBeNull();
  expect(marks).toEqual([]);

  // P2: one observation per open; settling writes first and that settled snapshot is shared only when no step was shown.
  let observes = 0; const settledIds: string[] = [], shared: OnboardingSnapshot[] = [];
  let current: OnboardingSnapshot = { ...snapshot, deferred: ['onboarding:budget', 'onboarding:first-task:done', 'permissions:start-mode'] };
  const counting = { ...port, observe: async () => { observes++; return current; }, reconcile: async (intent: never) => intent,
    settle: async (ids: readonly string[]) => { settledIds.push(...ids); } } as OnboardingPort;
  expect(await runOnboardingSession(counting, { observed: (row: OnboardingSnapshot) => shared.push(row) } as never, { locale: 'en' } as never)).toBeNull();
  expect(observes).toBe(1); expect(settledIds).toEqual(['permissions:start-mode']); expect(shared.map(row => row.deferred)).toEqual([['onboarding:budget', 'onboarding:first-task:done']]);
  // After a person's answer (Esc · Later on the budget card) nothing is shared: the opener observes again.
  const { PassThrough, Writable } = await import('node:stream');
  let frame = ''; current = { ...snapshot, deferred: ['onboarding:first-task:done'] }; deferred.length = 0;
  const stdout = Object.assign(new Writable({ write(chunk, _encoding, done) { frame += String(chunk); done(); } }), { isTTY: true, columns: 120, rows: 40 });
  const stdin = Object.assign(new PassThrough(), { isTTY: true, isRaw: false, setRawMode() { return stdin; }, ref() { return stdin; }, unref() { return stdin; } });
  const answered = runOnboardingSession(counting, { observed: (row: OnboardingSnapshot) => shared.push(row) } as never, { locale: 'en', env: { TERM: 'xterm-256color' }, stdin: stdin as never, stdout: stdout as never });
  try { await until(() => frame.includes('Later'), 'budget card'); stdin.write('\u001b'); expect(await answered).toBeNull(); } finally { stdin.destroy(); stdout.destroy(); }
  expect(deferred).toEqual(['onboarding:budget']); expect(observes).toBe(2); expect(shared).toHaveLength(1);
  // F8: Later in the provider picker persists the model deferral too; it is not a completed connection.
  frame = ''; current = chatOnly; deferred.length = 0; let providers = 0;
  const secondOut = Object.assign(new Writable({ write(chunk, _encoding, done) { frame += String(chunk); done(); } }), { isTTY: true, columns: 120, rows: 40 });
  const secondIn = Object.assign(new PassThrough(), { isTTY: true, isRaw: false, setRawMode() { return secondIn; }, ref() { return secondIn; }, unref() { return secondIn; } });
  const choosing = runOnboardingSession(counting, { locale: 'en', provider: async () => { providers++; } } as never,
    { locale: 'en', env: { TERM: 'xterm-256color' }, stdin: secondIn as never, stdout: secondOut as never }, true, 'model');
  try { await waitForCard(() => frame, 'Enter · Continue'); secondIn.write('\r'); expect(await choosing).toBeNull(); }
  finally { secondIn.destroy(); secondOut.destroy(); }
  expect(providers).toBe(1); expect(deferred).toEqual(['core:model']);
  // Acceptance walk B 20-21: a model connected but not chosen. Continue leads to the /model chooser (handed to the Workline), never the provider list.
  const connectedOnly = { ...observation, model: { connections: 9, selection: null } };
  frame = ''; deferred.length = 0; current = { ...snapshot, observation: connectedOnly, plan: planSetup(connectedOnly, undefined, new SetupStageRegistry(), { phase: 'onboarding' }), modelUsable: false };
  const thirdOut = Object.assign(new Writable({ write(chunk, _encoding, done) { frame += String(chunk); done(); } }), { isTTY: true, columns: 120, rows: 40 });
  const thirdIn = Object.assign(new PassThrough(), { isTTY: true, isRaw: false, setRawMode() { return thirdIn; }, ref() { return thirdIn; }, unref() { return thirdIn; } });
  const toModel = runOnboardingSession(counting, { locale: 'en', provider: async () => { providers++; } } as never,
    { locale: 'en', env: { TERM: 'xterm-256color' }, stdin: thirdIn as never, stdout: thirdOut as never }, true, 'model');
  try { await waitForCard(() => frame, 'No chat model is selected yet.'); thirdIn.write('\r'); expect(await toModel).toMatchObject({ intent: '/model', destination: 'command' }); }
  finally { thirdIn.destroy(); thirdOut.destroy(); }
  expect(providers).toBe(1); expect(deferred).toEqual(['core:model']);
  { // Owner 251: /setup on a finished install is one screen (no per-step walk); it keeps the uncommitted-instruction commit line (walk A5 #10).
    // Review of the done model card continues to the /model chooser (round 7), never the provider list; Esc on the screen closes, deferring nothing.
    // Walk A6 A1.5: the old cards on the visible screen are erased first; Esc on a reviewed card goes back to the screen (observed again), writing nothing.
    const chosen = { ...observation, model: { connections: 9, selection: 'codex/gpt-6-luna' } }, kept = current, chosenPlan = planSetup(chosen, undefined, new SetupStageRegistry(), { phase: 'onboarding' });
    const firstCommit: SetupStage = { id: 'coding:first-commit', namespace: 'coding', title: 'setup.coding.firstCommit.title', phase: 'onboarding', state: 'done',
      reason: { code: 'setup.coding.firstCommit.done', params: {} }, operation: null, question: null, default: null, cli: null, autoEligible: false };
    (counting as { uncommittedInstructions?: () => Promise<string | null> }).uncommittedInstructions = async () => 'AGENTS.md';
    current = { ...snapshot, observation: chosen, plan: { ...chosenPlan, stages: [...chosenPlan.stages, firstCommit] }, modelUsable: true, budget: { ...snapshot.budget, needed: false } };
    for (const keys of [['\r', '\r'], ['\r', '\u001b', '\u001b']]) {
      frame = ''; deferred.length = 0;
      const doneOut = Object.assign(new Writable({ write(chunk, _encoding, done) { frame += String(chunk); done(); } }), { isTTY: true, columns: 120, rows: 40 });
      const doneIn = Object.assign(new PassThrough(), { isTTY: true, isRaw: false, setRawMode() { return doneIn; }, ref() { return doneIn; }, unref() { return doneIn; } });
      const reopened = runOnboardingSession(counting, { locale: 'en', provider: async () => { providers++; } } as never,
        { locale: 'en', env: { TERM: 'xterm-256color' }, stdin: doneIn as never, stdout: doneOut as never }, true);
      try {
        await waitForCard(() => frame, 'Everything is set up');
        for (const row of ['Review: Model connection', 'Review: First Git commit', 'AGENTS.md is not committed yet', 'git add AGENTS.md && git commit -m']) expect(frame).toContain(row);
        expect(frame).not.toMatch(/Step \d\/\d/u); doneIn.write(keys[0]!);
        expect(frame.startsWith('\u001b[?1049h\u001b[H\u001b[2J')).toBe(true); // walk A7 E7-3: its own alternate screen, so no first-open card is seen
        await waitForCard(() => frame, 'Chat model selected'); expect(frame).toMatch(/Step 1\/1/u); const reviewed = frame.length; doneIn.write(keys[1]!);
        if (keys[2]) { await waitForCard(() => frame.slice(reviewed), 'Everything is set up'); doneIn.write(keys[2]); }
        expect(await reopened).toEqual(keys[2] ? null : expect.objectContaining({ intent: '/model', destination: 'command' }));
        expect(frame.endsWith('\u001b[?1049l')).toBe(true); // and left on every return
      } finally { doneIn.destroy(); doneOut.destroy(); }
      expect(deferred).toEqual([]);
    }
    expect(providers).toBe(1); current = kept; delete (counting as { uncommittedInstructions?: unknown }).uncommittedInstructions;
  }
  // Acceptance walk A3 (E10): the first-open path connects a model in the provider list without choosing one; the same flow then opens /model.
  const connectedAfter = current; frame = ''; deferred.length = 0; current = chatOnly;
  const fourthOut = Object.assign(new Writable({ write(chunk, _encoding, done) { frame += String(chunk); done(); } }), { isTTY: true, columns: 120, rows: 40 });
  const fourthIn = Object.assign(new PassThrough(), { isTTY: true, isRaw: false, setRawMode() { return fourthIn; }, ref() { return fourthIn; }, unref() { return fourthIn; } });
  const connecting = runOnboardingSession(counting, { locale: 'en', provider: async () => { providers++; current = connectedAfter; } } as never,
    { locale: 'en', env: { TERM: 'xterm-256color' }, stdin: fourthIn as never, stdout: fourthOut as never }, true, 'model');
  try { await waitForCard(() => frame, 'Enter · Continue'); fourthIn.write('\r'); expect(await connecting).toMatchObject({ intent: '/model', destination: 'command' }); }
  finally { fourthIn.destroy(); fourthOut.destroy(); }
  expect(providers).toBe(2); expect(deferred).toEqual(['core:model']);
  // The first-open path: the model observation still counts no connection while the subscription list holds it; /model still opens when the cards end.
  frame = ''; deferred.length = 0; current = chatOnly;
  const fifthOut = Object.assign(new Writable({ write(chunk, _encoding, done) { frame += String(chunk); done(); } }), { isTTY: true, columns: 120, rows: 40 });
  const fifthIn = Object.assign(new PassThrough(), { isTTY: true, isRaw: false, setRawMode() { return fifthIn; }, ref() { return fifthIn; }, unref() { return fifthIn; } });
  const usableAfter = runOnboardingSession(counting, { locale: 'en', provider: async () => { current = { ...chatOnly, connections: [{ id: 'codex-subscription', provider: 'codex' }], modelUsable: true }; } } as never,
    { locale: 'en', env: { TERM: 'xterm-256color' }, stdin: fifthIn as never, stdout: fifthOut as never }, true, 'model');
  try { await waitForCard(() => frame, 'Enter · Continue'); fifthIn.write('\r'); expect(await usableAfter).toMatchObject({ intent: '/model', destination: 'command' }); }
  finally { fifthIn.destroy(); fifthOut.destroy(); }
  // Walk A6 6 (E-4): one connection whose models can chat: its first chat row is offered on a card that continues the model step (never applied by
  // itself). "Use" saves it through /model's writer, "Choose another" opens /model; each answer says one result line. "Later" only records the
  // choice: the workline's own notice is the one place that names the next step.
  for (const [keys, intent, line, uses] of [[['\r'], null, 'Chat model: GPT (Codex), saved as your default.', 1],
    [['\u001b[B', '\r'], '/model', '/model opens when these steps end; choose the chat model there.', 0],
    [['\u001b[B', '\u001b[B', '\r'], null, 'Chat model: none chosen for now.', 0]] as const) {
    frame = ''; current = chatOnly; const said: string[] = []; let used = 0;
    const offerOut = Object.assign(new Writable({ write(chunk, _encoding, done) { frame += String(chunk); done(); } }), { isTTY: true, columns: 120, rows: 40 });
    const offerIn = Object.assign(new PassThrough(), { isTTY: true, isRaw: false, setRawMode() { return offerIn; }, ref() { return offerIn; }, unref() { return offerIn; } });
    const offered = runOnboardingSession(counting, { locale: 'en', said: (text: string) => said.push(text), provider: async () => { current = { ...chatOnly, connections: [{ id: 'codex-subscription', provider: 'codex' }], modelUsable: true }; },
      chatOffer: async () => ({ model: 'GPT (Codex)', use: async () => { used++; return { used: true, text: 'Chat model: GPT (Codex), saved as your default.' }; } }) } as never,
    { locale: 'en', env: { TERM: 'xterm-256color' }, stdin: offerIn as never, stdout: offerOut as never }, true, 'model');
    try {
      await waitForCard(() => frame, 'Enter · Continue'); offerIn.write('\r'); await waitForCard(() => frame, 'Use GPT (Codex) for chat (your default)'); expect(used).toBe(0);
      expect(frame.slice(frame.lastIndexOf('Chat model') - 120)).not.toMatch(/Step \d\/\d/u); // walk A7 E7-2: it continues the model card unnumbered
      for (const key of keys) { offerIn.write(key); await settle(200); }
      expect(await offered).toEqual(intent ? expect.objectContaining({ intent, destination: 'command' }) : null);
    } finally { offerIn.destroy(); offerOut.destroy(); }
    expect([said, used]).toEqual([[line], uses]);
  }
});

it('U4C: a relaunched ready card skips settled owners, refuses a refused write and reobserves before the next owner', async () => {
  const stage = (id: string, done: boolean): SetupStage => ({ id, namespace: id.split(':')[0]!, title: 'setup.work.kindTitle', phase: 'onboarding', state: done ? 'done' : 'ready',
    reason: { code: 'setup.work.kindDone', params: {} }, operation: done ? null : { id: id === 'work:kind' ? 'work.profile-add' : 'work.pool', version: 1, input: {} }, question: null, default: null, cli: null, autoEligible: false });
  let registryDone = false, poolDone = false, allowed = false;
  const calls: string[] = [];
  const refresh = async () => { const fresh = { ...snapshot, plan: { ...snapshot.plan, stages: [stage('execution:worker-settings', true), stage('work:kind', registryDone), stage('work:pool', poolDone)] } };
    return { schemaVersion: 1 as const, steps: [], completed: 0, total: 0, snapshot: fresh }; };
  const port = { previewProfile: async () => ({ digest: 'd'.repeat(64), expect: null, image: 'sha256:pin', provider: 'new', profile: 'new@1', kind: 'new-coding' }),
    apply: async (current: SetupStage) => { calls.push(current.id); expect(current.operation?.input['digest']).toBe('d'.repeat(64)); if (allowed) registryDone = true; return { status: allowed ? 'applied' : 'refused' }; } } as OnboardingPort;
  const ui = { foreground: async (current: SetupStage) => { calls.push(current.id); poolDone = true; return { status: 'applied' }; } } as never;
  expect(await settleOnboardingReady(port, ui, refresh, async () => true)).toBe(false);
  expect(calls).toEqual(['work:kind']);
  allowed = true; expect(await settleOnboardingReady(port, ui, refresh, async () => true)).toBe(true);
  expect(calls).toEqual(['work:kind', 'work:kind', 'work:pool']);
  calls.length = 0; expect(await settleOnboardingReady(port, ui, refresh, async () => true)).toBe(true); expect(calls).toEqual([]);
  const blocked = { ...snapshot, plan: { ...snapshot.plan, stages: [stage('execution:worker', true),
    { ...stage('execution:worker-settings', true), state: 'blocked' as const }, stage('work:kind', true), stage('work:pool', true)] } };
  expect(onboardingSteps(blocked).find(row => row.kind === 'ready')?.stages[0]?.state).toBe('blocked');
  // Owner 139 / REVISE 4003: a written kind (and a pool, new or existing) that waits only for its subscription models is repaired from /provider, not a
  // pending write: the real work-family evaluators decide the stages; the pool is created when new, skipped when present, and a refused pool write stops.
  const gapCli = ['deckent', 'models', 'connect', '--scope', 's', '--connection', 'codex-cli-subscription'];
  const real = (pool: boolean, code = 'WORKER_CHANNEL_NOT_ACTIVE', cli = gapCli) => planSetup({ ...observation, families: { work: { execution: true, registry: true, pool, poolMissing: !pool,
    workerReadiness: { ready: false, code, cli } } } }, undefined, new SetupStageRegistry([WORK_SETUP_FAMILY]), { phase: 'onboarding' }).stages;
  const cliGap = { model: 'preferred', version: '1.0.0', minimum: '2.0.0', update: 'fixture update' };
  const cliStage = (ready: boolean, gap: Record<string, string> = cliGap) => planSetup({ ...observation, families: { work: { execution: true, registry: true, pool: true,
    workerReadiness: { ready, code: 'WORKER_MODEL_CLI_TOO_OLD', cli: ['fixture', 'update'], cliGap: gap } } } },
    undefined, new SetupStageRegistry([WORK_SETUP_FAMILY]), { phase: 'onboarding' }).stages.find(row => row.id === 'work:kind')!;
  expect(onboardingSteps({ ...snapshot, plan: { ...snapshot.plan, stages: [cliStage(false)] } }).filter(row => row.kind === 'ready' || row.id === 'work:kind'))
    .toMatchObject([{ kind: 'stage', stages: [{ state: 'blocked', reason: { code: 'setup.work.cliGap' }, cli: ['fixture', 'update'] }] }]);
  expect(cliStage(true)).toMatchObject({ state: 'done', reason: { code: 'setup.work.cliGap', params: cliGap } });
  expect(onboardingSteps({ ...snapshot, plan: { ...snapshot.plan, stages: [cliStage(false, { ...cliGap, check: 'fixture --version' })] } }).filter(row => row.id === 'work:kind'))
    .toMatchObject([{ kind: 'stage', stages: [{ state: 'blocked', reason: { code: 'setup.work.cliGapUnchecked' } }] }]);
  const mismatch = real(true, 'WORKER_CHANNEL_MISMATCH').find(row => row.id === 'work:kind')!;
  expect(onboardingSteps({ ...snapshot, plan: { ...snapshot.plan, stages: [stage('execution:worker', true), mismatch] } })
    .filter(row => row.kind === 'ready' || row.id === 'work:kind')).toMatchObject([{ kind: 'stage', stages: [{ state: 'blocked', cli: gapCli }] }]);
  const preview = ['codex', 'update'];
  for (const code of ['NATIVE_WORKER_PLUGIN_UNEXPECTED', 'NATIVE_WORKER_TOOL_SURFACE_UNEXPECTED']) {
    const steps = onboardingSteps({ ...snapshot, plan: { ...snapshot.plan, stages: [stage('execution:worker', true), ...real(true, code, preview)] } });
    expect(steps.filter(row => row.kind === 'ready' || row.id === 'work:kind')).toMatchObject([{ kind: 'stage', stages: [{ cli: preview, state: 'blocked' }] }]);
  }
  let pooled = false, poolWrite: 'applied' | 'refused' = 'applied'; const writes: string[] = [];
  const realRefresh = async () => ({ schemaVersion: 1 as const, steps: [], completed: 0, total: 0,
    snapshot: { ...snapshot, plan: { ...snapshot.plan, stages: [stage('execution:worker-settings', true), ...real(pooled)] } } });
  const poolPort = { apply: async (current: SetupStage) => { writes.push(current.id); if (poolWrite === 'applied') pooled = true; return { status: poolWrite }; } } as OnboardingPort;
  expect(real(false).find(row => row.id === 'work:kind')).toMatchObject({ state: 'blocked', reason: { params: { code: 'WORKER_CHANNEL_NOT_ACTIVE' } }, cli: gapCli });
  // The card shows the reason in words (the walk showed the bare `{reason}` template).
  const { onboardingMessage } = await import('../../../src/surfaces/core/terminal-onboarding/internal/message.js');
  for (const locale of ['en', 'tr'] as const) expect(onboardingMessage('setup.work.workerMissing', { code: 'WORKER_CHANNEL_NOT_ACTIVE' }, locale)).toMatch(locale === 'en' ? /^The worker is not ready\. The subscription's models .*\/provider/u : /\/provider/u);
  for (const locale of ['en', 'tr'] as const) expect(onboardingMessage('setup.work.workerMissing', { code: 'NATIVE_WORKER_TOOL_SURFACE_UNEXPECTED', cli: 'codex' }, locale))
    .toContain(locale === 'en' ? 'first worker' : 'ilk işçi');
  expect(onboardingMessage('setup.work.workerMissing', { code: 'WORKER_CHANNEL_NOT_ACTIVE' }, 'en')).not.toContain('{reason}');
  expect(await settleOnboardingReady(poolPort, ui, realRefresh, async () => true, true)).toBe(true);
  expect({ writes, pooled }).toEqual({ writes: ['work:pool'], pooled: true });
  expect(real(true).find(row => row.id === 'work:pool')).toMatchObject({ state: 'blocked', reason: { params: { code: 'WORKER_CHANNEL_NOT_ACTIVE' } } });
  writes.length = 0; expect(await settleOnboardingReady(poolPort, ui, realRefresh, async () => true, true)).toBe(true); expect(writes).toEqual([]);
  pooled = false; poolWrite = 'refused'; expect(await settleOnboardingReady(poolPort, ui, realRefresh, async () => true, true)).toBe(false);
  expect({ writes, pooled }).toEqual({ writes: ['work:pool'], pooled: false });
});

it('R13/R18: the image card follows an answered work choice, the step total is known up front, and a settled deferral is forgotten', async () => {
  const stage = (id: string, state: SetupStage['state'], code = 'setup.work.kindDone'): SetupStage => ({ id, namespace: id.split(':')[0]!, title: 'setup.work.kindTitle', phase: 'onboarding', state,
    reason: { code, params: {} }, operation: null, question: null, default: null, cli: null, autoEligible: false });
  const before = { ...snapshot, budget: { ...snapshot.budget, needed: false }, folderFacts: { kind: 'coding' as const, entries: [] },
    plan: { ...snapshot.plan, stages: [stage('work:kind', 'needs-answer'), stage('coding:first-commit', 'ready'), stage('execution:worker', 'skipped', 'setup.execution.noWorkKind')] } };
  const after = { ...before, plan: { ...before.plan, stages: [stage('work:kind', 'done'), stage('coding:first-commit', 'ready'), stage('execution:worker', 'blocked', 'setup.execution.workerConsentRequired')] } };
  expect(onboardingSteps(after).map(row => row.id)).toEqual(['execution:worker', 'coding:first-commit']);
  // FIX9: a deferred image card stays in the "Deferred" note while its work choice is open again (that answer lived in the closed session).
  expect(deferredOnboardingNotice({ ...before, deferred: ['execution:worker'] }, 'en')).not.toBeNull();
  // Walk A4: the done work card names the subscription and the active models, never the 64-hex template id.
  expect((await import('../../../src/surfaces/core/terminal-onboarding/internal/message.js')).onboardingMessage('setup.work.kindSubscription', { template: `native-coding-template-${'a'.repeat(64)}`, active: 'codex-cli-subscription/gpt-6-luna' }, 'en')).not.toContain('native-coding-template');
  // Walk B2: a deferred worker-ready card is named by the title it showed ("Execution settings"), never an unseen "Confirm worker readiness".
  const readyDeferred = { ...before, deferred: ['onboarding:worker-ready'], plan: { ...before.plan, stages: [stage('execution:worker', 'done'), { ...stage('execution:worker-settings', 'ready'), title: 'setup.execution.settingsTitle' }] } };
  expect(deferredOnboardingNotice(readyDeferred, 'en')).toContain('Execution settings'); expect(deferredOnboardingNotice(readyDeferred, 'en')).not.toContain('Confirm worker readiness');
  let current: OnboardingSnapshot = before; const settled: string[][] = [];
  const port = { observe: async () => current, assertPerson: async () => {}, settle: async (ids: readonly string[]) => { settled.push([...ids]); } } as OnboardingPort;
  const session = createOnboardingSession(port, before);
  // Walk A6 5 (E-3): the image card that follows a work choice continues it (no number of its own, never counted ahead), so no path changes the total.
  expect(session.model().total).toBe(2);
  current = after; const answered = await session.finish(session.model().steps[0]!);
  expect(answered.total).toBe(2); expect(answered.steps[0]?.id).toBe('execution:worker'); expect(session.continues(answered.steps[0]!)).toBe(true);
  // Esc · Later on the work card: "Step 1/2" is followed by "Step 2/2".
  const counted = createOnboardingSession({ ...port, defer: async () => {} }, before);
  expect([counted.model().completed + 1, counted.model().total]).toEqual([1, 2]);
  const later = await counted.defer(counted.model().steps[0]!);
  expect(later.steps.map(row => row.id)).toEqual(['coding:first-commit']);
  expect([later.completed + 1, later.total]).toEqual([2, 2]);
  // Permissions applied and a usable model elsewhere: both deferrals leave the notice and the store; the open first commit stays deferred.
  current = { ...after, deferred: ['permissions:start-mode', 'core:model', 'coding:first-commit'] };
  expect(deferredOnboardingNotice(current, 'en')).not.toMatch(/model|permission/iu);
  await session.refresh(); expect(settled).toEqual([['permissions:start-mode', 'core:model']]);
  // R3a: a connected subscription is the first offer on the work card (a worker without Docker); the signed-in host CLI stays under Change.
  const { PassThrough, Writable } = await import('node:stream'); let frame = ''; const answers: unknown[] = [];
  const stdout = Object.assign(new Writable({ write(chunk, _encoding, next) { frame += String(chunk); next(); } }), { isTTY: true, columns: 140, rows: 40 });
  const stdin = Object.assign(new PassThrough(), { isTTY: true, isRaw: false, setRawMode() { return stdin; }, ref() { return stdin; }, unref() { return stdin; } });
  // R8f: that choice also confirms the worker-ready writes: the Git setting is applied with no second "confirm readiness" card in a row.
  const offered = { ...before, observation: { ...observation, profile: { available: [], selected: { id: 'core:solo', version: 1 } } },
    deferred: ['onboarding:first-task:done'], connections: [{ id: 'claude-subscription', provider: 'claude' }, { id: 'claude-subscription-sonnet', provider: 'claude' }, { id: 'codex-subscription', provider: 'codex' }] }, applied: string[] = [];
  // R8b "confirms once": the Git setting, the first kind and the pool all go through the apply port after the one choice (no kind or pool card).
  const readyPlan = () => [stage('execution:worker', 'done'), ...([['execution:worker-settings', 'config.set'], ['work:kind', 'work.registry'], ['work:pool', 'work.pool']] as const)
    .map(([id, op]) => applied.includes(id) ? stage(id, 'done') : { ...stage(id, 'ready'), operation: { id: op, version: 1, input: { connection: 'claude-subscription' } } })];
  const pick = { assertPerson: async () => {}, defer: async () => {}, apply: async (row: SetupStage) => { applied.push(row.id); return { status: 'applied', ...(row.id === 'work:kind' ? { initialRegistryDigest: 'first' } : {}) }; },
    observe: async (values: Readonly<Record<string, unknown>>) => { answers.push(values['work:kind']); return values['work:kind'] ? { ...offered, plan: { ...offered.plan, stages: readyPlan() } } : offered; } } as unknown as OnboardingPort;
  const run = (await loadOnboardingScreens()).runOnboardingSession(pick, { locale: 'en', verifyInput: async (digest: string) => { applied.push('verify:' + digest); } } as never, { locale: 'en', env: { TERM: 'xterm-256color' }, stdin: stdin as never, stdout: stdout as never });
  // F2-13: one row per subscription CLI (two Claude model profiles are one row), so each row is distinguishable; the first profile answers it.
  // eslint-disable-next-line no-control-regex
  const shown = () => frame.replace(/\u001b\[[0-9;?]*[a-zA-Z]/gu, '');
  try { await waitForCard(() => frame, 'Use my codex subscription'); expect(shown()).toContain('Step 1/2'); expect(shown()).not.toMatch(/Use my claude subscription[^\n]*\n[^\n]*Use my claude subscription/u); expect(frame).not.toContain('Use second for coding work'); stdin.write('\r'); expect(await run).toBeNull(); }
  finally { stdin.destroy(); stdout.destroy(); }
  expect(answers).toContainEqual({ connection: 'claude-subscription' }); expect(applied).toEqual(['execution:worker-settings', 'work:kind', 'verify:first', 'work:pool']); expect(frame).not.toContain('Confirm worker readiness');
  // Acceptance walk A3 (E9): no image card is counted on the subscription path (Step 1/2, not 1/3), and the one card says what it wrote.
  expect(shown()).toContain('Coding work is set up on claude: the Git setting, the work kind and the worker pool are written.');
  expect(shown().indexOf('Setting up coding work on claude')).toBeGreaterThan(-1); // walk B2: a progress line while the writes run (no blank screen)
  // Walk B6 F5: no promised duration; each part is listed as it is written.
  expect(shown()).not.toContain('half a minute'); for (const part of ['The Git setting is written.', 'The work kind is written.', 'The worker pool is written.']) expect(shown()).toContain(part);
  // Acceptance walk B2 (R1): a refused worker-ready write is not a finished setup: the session ends, and no "Let's start" welcome follows.
  frame = ''; applied.length = 0;
  const refusing = { ...pick, observe: async (values: Readonly<Record<string, unknown>>) => ({ ...(await pick.observe(values)), deferred: [], modelUsable: true }),
    apply: async (row: SetupStage) => { applied.push(row.id); return row.id === 'work:kind' ? { status: 'refused', code: 'NATIVE_AGENT_RECONNECT_REQUIRED' } : { status: 'applied' }; } } as unknown as OnboardingPort;
  const refusedOut = Object.assign(new Writable({ write(chunk, _encoding, next) { frame += String(chunk); next(); } }), { isTTY: true, columns: 140, rows: 40 });
  const refusedIn = Object.assign(new PassThrough(), { isTTY: true, isRaw: false, setRawMode() { return refusedIn; }, ref() { return refusedIn; }, unref() { return refusedIn; } });
  const opening = await (await loadOnboardingScreens()).prepareOnboardingSession(refusing);
  const refusedRun = opening.show({ locale: 'en' } as never, { locale: 'en', env: { TERM: 'xterm-256color' }, stdin: refusedIn as never, stdout: refusedOut as never });
  try {
    await waitForCard(() => frame, 'Use my codex subscription'); refusedIn.write('\r');
    let ended = false; void refusedRun.then(() => { ended = true; });
    for (let tries = 0; !ended && tries < 40; tries++) { await settle(700); if (!ended) refusedIn.write('\u001b'); } // Later on every card that is left
    expect(await refusedRun).toBeNull();
  }
  finally { refusedIn.destroy(); refusedOut.destroy(); }
  expect(applied).toContain('work:kind'); expect(frame).not.toContain("Let's start");
  // Walk A6 5 (E-3): a subscription connected in this session leaves the counter as it was (no "Step 2/5" then "Step 3/4").
  const midway = createOnboardingSession({ ...port, observe: async () => offered } as OnboardingPort, before);
  expect([midway.model().completed + 1, midway.model().total]).toEqual([1, 2]);
  const connectedNow = await midway.refresh(); expect([connectedNow.completed + 1, connectedNow.total]).toEqual([1, 2]);
  // The subscription choice keeps the ready step it confirms folded until it settles: no recount in between raises the total (no 3/4 then 5/5).
  const op = (id: string, operation: string) => ({ ...stage(id, 'ready'), operation: { id: operation, version: 1, input: {} } });
  const both = { ...offered, plan: { ...offered.plan, stages: [stage('execution:worker', 'done'), stage('work:kind', 'needs-answer'), op('execution:worker-settings', 'config.set'), op('work:pool', 'work.pool'), stage('coding:first-commit', 'ready')] } };
  let now: OnboardingSnapshot = both; const folding = createOnboardingSession({ ...port, observe: async () => now } as OnboardingPort, both);
  const start = folding.model(), work = start.steps.find(row => row.kind === 'work')!;
  expect(start.steps.map(row => row.kind)).toEqual(expect.arrayContaining(['work', 'ready']));
  now = { ...both, plan: { ...both.plan, stages: both.plan.stages.map(row => row.id === 'work:kind' ? stage('work:kind', 'done') : row) } };
  const afterWork = await folding.finish(work); expect(afterWork.total).toBe(start.total);
  now = { ...now, plan: { ...now.plan, stages: now.plan.stages.map(row => ['execution:worker-settings', 'work:pool'].includes(row.id) ? stage(row.id, 'done') : row) } };
  const afterReady = await folding.finish(afterWork.steps.find(row => row.kind === 'ready')!);
  expect([afterReady.completed + 1, afterReady.total]).toEqual([start.total, start.total]);
  // REVISE 4007/4011, the person path through the real cards: the subscription choice binds the kind while one model's activation waits for approval.
  // The notice shows that target, its approval and its own continuing command (one shell word per argument). Esc on it leaves the written kind and
  // writes no pool and completes nothing in this interaction; Ctrl+C ends the session the same way.
  const continuation = ['deckent', 'models', 'connect', '--scope', 's', '--connection', 'codex-cli-subscription', '--reference', 'codex@1/m@1', '--config-dir', '/srv/Deckent Login', '--command-id', 'bind-worker-1'];
  for (const [key, outcome] of [['\u001b', 'later'], ['\u0003', 'exit']] as const) {
    let seen = ''; const wrote: string[] = [], finished: string[] = [];
    const out = Object.assign(new Writable({ write(chunk, _encoding, next) { seen += String(chunk); next(); } }), { isTTY: true, columns: 160, rows: 40 });
    const input = Object.assign(new PassThrough(), { isTTY: true, isRaw: false, setRawMode() { return input; }, ref() { return input; }, unref() { return input; } });
    const plan = () => [stage('execution:worker', 'done'), ...([['execution:worker-settings', 'config.set'], ['work:kind', 'work.registry'], ['work:pool', 'work.pool']] as const)
      .map(([id, op]) => wrote.includes(id) ? (id === 'work:kind' ? { ...stage(id, 'blocked', 'setup.work.workerMissing'), reason: { code: 'setup.work.workerMissing', params: { code: 'WORKER_CHANNEL_NOT_ACTIVE' } } } : stage(id, 'done'))
        : { ...stage(id, 'ready'), operation: { id: op, version: 1, input: {} } })];
    const waiting = { assertPerson: async () => {}, defer: async (id: string) => { finished.push(`defer:${id}`); },
      apply: async (row: SetupStage) => { wrote.push(row.id); return row.id === 'work:kind' ? { status: 'applied', code: 'WORKER_ACTIVATION_APPROVAL_PENDING',
        workerActivation: { status: 'approval-pending', results: [{ reference: 'codex@1/m@1', status: 'approval-pending', approvalId: 'approval-9', continuation }, { reference: 'codex@1/n@1', status: 'written' }] } } : { status: 'applied' }; },
      observe: async (values: Readonly<Record<string, unknown>>) => values['work:kind'] ? { ...offered, connections: [{ id: 'codex-subscription', provider: 'codex' }], plan: { ...offered.plan, stages: plan() } }
        : { ...offered, connections: [{ id: 'codex-subscription', provider: 'codex' }] } } as unknown as OnboardingPort;
    const session = (await loadOnboardingScreens()).runOnboardingSession(waiting, { locale: 'en' } as never, { locale: 'en', env: { TERM: 'xterm-256color' }, stdin: input as never, stdout: out as never });
    // eslint-disable-next-line no-control-regex
    const plain = () => seen.replace(/\u001b\[[0-9;?]*[a-zA-Z]/gu, '').replace(/\s+/gu, ' ');
    try {
      await waitForCard(() => plain(), 'Use my codex subscription'); input.write('\r');
      await waitForCard(() => plain(), 'waits for approval approval-9');
      expect(plain()).toContain("--config-dir '/srv/Deckent Login' --command-id bind-worker-1"); expect(plain()).not.toContain('codex@1/n@1');
      input.write(key);
      if (outcome === 'exit') expect(await session).toBeNull();
      else { // the written kind stays and no pool was written: the session moves to its next card (the ready step stays open); Ctrl+C then ends it
        await waitForCard(() => plain(), 'A work kind and its admission registry'); expect(plain()).not.toMatch(/Step 2\//u); input.write('\u0003'); expect(await session).toBeNull(); } // walk B2: the ready card left open continues the choice; no number of its own, the total never grows
    } finally { input.destroy(); out.destroy(); }
    expect(wrote).toEqual(['execution:worker-settings', 'work:kind']);
  }
  // B2: an attached project's inactive leased models are one line naming the source project and the step there, never /provider here.
  const { activationLine } = await import('#platform/index.js');
  const source = activationLine({ status: 'source', results: [{ reference: 'gpt-6-luna, gpt-6.2-sol', status: 'source', source: '/home/u/p1',
    continuation: ['deckent', 'models', 'connect', '--scope', 'p1', '--connection', 'codex-cli-subscription', '--delegate', 'ai'] }, { reference: 'x', status: 'present' }] }, 'en');
  expect(source).toBe('The work kind is bound. Its models gpt-6-luna, gpt-6.2-sol come from the source project /home/u/p1 and are not on for workers there; run this in /home/u/p1, then reopen deckent here: deckent models connect --scope p1 --connection codex-cli-subscription --delegate ai');
  expect(source).not.toContain('/provider');
});

for (const locale of ['en', 'tr'] as const) for (const state of ['missing', 'unsigned', 'unknown', 'ready', 'admitted'] as const)
it(`U4E G2 + B1-WORKERCARD: permission order, CLI setup guidance without admission, and ready CLI selection (${locale} ${state})`, async () => {
  const missing = { ...snapshot, observation: { ...observation, model: { connections: 0 } }, budget: { ...snapshot.budget, needed: false },
    permissions: { state: 'needs-profile' as const, reason: 'onboarding.permissions.profileMissing' } };
  expect(onboardingSteps(missing)[0]?.kind).toBe('permissions');
  expect(onboardingSteps({ ...missing, permissions: { state: 'not-applicable', reason: '' } }).some(step => step.kind === 'permissions')).toBe(false);
  const { PassThrough, Writable } = await import('node:stream');
  const { terminalBuffers } = await import('../../fixtures/terminal-screen.js');
  const { runOnboardingSession } = await loadOnboardingScreens();
    const stage = { id: 'work:kind', namespace: 'work', title: 'setup.work.kindTitle', phase: 'onboarding', state: 'needs-answer',
      reason: { code: 'setup.work.kindMissing', params: {} }, operation: null, question: null, default: null, cli: null, autoEligible: false } as SetupStage;
    const hosts = [{ id: 'claude', cli: state === 'unknown' ? 'unknown' : state === 'unsigned' ? 'found' : 'absent', login: state === 'unknown' ? 'unknown' : 'absent' },
      { id: 'codex', cli: state === 'missing' ? 'absent' : 'found', login: state === 'ready' || state === 'admitted' ? 'found' : 'absent' },
      { id: 'cursor', cli: 'absent', login: 'found' }]; // A login record alone must never make an absent CLI ready.
    const current = { ...snapshot, hosts, admittedProviders: state === 'admitted' ? ['codex'] : [], folderFacts: { kind: 'coding' as const, entries: [] }, budget: { ...snapshot.budget, needed: false }, deferred: ['onboarding:first-task:done'],
      plan: { ...snapshot.plan, stages: [{ ...stage, state: state === 'admitted' ? 'done' as const : stage.state }] } };
    let frame = ''; const answers: unknown[] = [], deferred: string[] = [], controller = new AbortController();
    const stdout = Object.assign(new Writable({ write(chunk, _encoding, next) { frame += String(chunk); next(); } }), { isTTY: true, columns: 80, rows: 24 });
    const stdin = Object.assign(new PassThrough(), { isTTY: true, isRaw: false, setRawMode() { return stdin; }, ref() { return stdin; }, unref() { return stdin; } });
    // The screen the person sees: /setup (admitted, a revisit) draws on its own alternate screen (walk A7 E7-3).
    const main = () => { const view = terminalBuffers(frame.replace(/\n/gu, '\r\n'), 80, 24); return view.alternate ? view.text : view.main; };
    const port = { assertPerson: async () => {}, defer: async (id: string) => { deferred.push(id); },
      observe: async (values: Readonly<Record<string, unknown>>) => { if (values['work:kind']) answers.push(values['work:kind']);
        return values['work:kind'] ? { ...current, plan: { ...current.plan, stages: [] } } : current; } } as unknown as OnboardingPort;
    const run = runOnboardingSession(port, { locale } as never, { locale, env: { TERM: 'xterm-256color' }, stdin: stdin as never, stdout: stdout as never, signal: controller.signal }, state === 'admitted');
    try {
      if (state === 'ready') {
        await waitForCard(() => frame, locale === 'en' ? 'Use codex for coding work?' : 'Kodlama işlerini codex yapsın mı?');
        stdin.write('\u001b[B'); await settle(220); stdin.write('\r');
      } else if (state === 'admitted') {
        await waitForCard(() => frame, locale === 'en' ? 'Coding work is set up on codex. Keep it?' : 'Kodlama işi codex üzerinde kurulu. Böyle kalsın mı?');
        stdin.write('\u001b[B'); await settle(220); stdin.write('\r');
      }
      const title = state === 'ready' || state === 'admitted' ? (locale === 'en' ? 'Choose a signed-in coding CLI' : 'Oturum açılmış bir kodlama CLI seçin')
        : state === 'unknown' ? (locale === 'en' ? 'No coding CLI is ready' : 'Hazır bir kodlama CLI yok') : state === 'missing' ? (locale === 'en' ? 'No coding CLI is installed' : 'Kurulu bir kodlama CLI yok')
          : (locale === 'en' ? 'No coding CLI is signed in' : 'Oturum açılmış bir kodlama CLI yok');
      await waitForCard(() => frame, title);
      expect(main()).toContain('https://code.claude.com/docs/en/quickstart'); expect(main()).toContain('claude auth login');
      expect(main()).toContain(locale === 'en' ? 'terminal app' : 'terminal uygulamasıdır');
      if (state === 'unknown') expect(main()).toContain(locale === 'en' ? 'Could not check installation or sign-in' : 'Kurulum veya oturum durumu kontrol edilemedi');
      const before = frame.length; stdin.write('\r');
      await until(() => frame.slice(before).includes(locale === 'en' ? 'not ready' : 'hazır değil'), 'visible unavailable feedback');
      expect(main()).toContain('claude auth login'); expect(answers).toEqual([]); expect(deferred).toEqual([]);
      expect(main()).toContain(locale === 'en' ? 'Esc · Later' : 'Esc · Sonra');
      stdin.write('\u001b[B'); await settle(220);
      if (state === 'ready') {
        stdin.write('\r'); await settle(50); await waitForCard(() => frame.slice(before), locale === 'en' ? 'Use codex for coding work?' : 'Kodlama işlerini codex yapsın mı?');
        stdin.write('\r'); expect(await run).toBeNull(); expect(answers).toContain('codex'); expect(deferred).toEqual([]);
      } else {
        if (state !== 'admitted') {
          expect(main()).toContain('https://developers.openai.com/codex/cli/'); expect(main()).toContain('codex login');
          stdin.write('\u001b[B'); await settle(220);
        } else expect(main()).not.toContain('codex ·'); // An admitted ready CLI stays installed, but cannot be added twice.
        expect(main()).toContain('https://cursor.com/docs/cli/installation'); expect(main()).toContain('agent login');
        stdin.write('\r'); await settle(50); expect(answers).toEqual([]); // Absent CLI + found login still only explains setup.
        stdin.write('\u001b'); expect(await run).toBeNull(); expect(deferred).toEqual(['work:kind']);
      }
    } finally { controller.abort(); await run; stdin.destroy(); stdout.destroy(); }
});

it('CARD-156: the only subscription is outside the installation, in the choice and first work-kind plan (EN/TR)', async () => {
  const { PassThrough, Writable } = await import('node:stream');
  const { onboardingMessage } = await import('../../../src/surfaces/core/terminal-onboarding/internal/message.js');
  const { runOnboardingSession } = await loadOnboardingScreens();
  const connection = { id: 'outside-profile', provider: 'claude', governedUse: 'outside-installation' as const, channelId: 'claude-cli-subscription' };
  const registry = new SetupStageRegistry([WORK_SETUP_FAMILY]);
  const plan = (answers: Readonly<Record<string, unknown>>, execution: boolean) => planSetup({ ...observation,
    families: { work: { execution, registry: false, pool: false, connections: [connection], ...(answers['work:kind'] ? { connection } : {}) } } },
  { schemaVersion: 2, values: answers }, registry, { phase: 'onboarding' });
  for (const [locale, reason, next, promise] of [
    ['en', 'Governed chat and workers are not ready because the sign-in folder is outside deckent’s state.', 'From the owning person’s terminal, run deckent models login --connection claude-cli-subscription without --config-dir. Then reconnect the same model with deckent models connect, also without --config-dir.', 'Coding work can run on your connected subscription'],
    ['tr', 'Giriş klasörü deckent durum dizininin dışında olduğu için yönetilen sohbet ve işçiler hazır değil.', 'Sahibin terminalinde, --config-dir vermeden deckent models login --connection claude-cli-subscription komutunu çalıştırın. Ardından aynı modeli deckent models connect ile yine --config-dir vermeden bağlayın.', 'Kodlama işleri bağlı aboneliğinle çalışabilir'],
  ] as const) {
    for (const execution of [false, true]) {
      const stage = plan({ 'work:kind': { connection: connection.id } }, execution).stages.find(row => row.id === 'work:kind')!;
      expect.soft(stage).toMatchObject({ state: 'blocked', operation: null });
      expect.soft(onboardingMessage(stage.reason.code, stage.reason.params, locale)).toBe(`${reason} ${next}`);
    }
    let frame = ''; const answers: unknown[] = [], applied: string[] = [], controller = new AbortController();
    const stdout = Object.assign(new Writable({ write(chunk, _encoding, done) { frame += String(chunk); done(); } }), { isTTY: true, columns: 220, rows: 40 });
    const stdin = Object.assign(new PassThrough(), { isTTY: true, isRaw: false, setRawMode() { return stdin; }, ref() { return stdin; }, unref() { return stdin; } });
    const port = { assertPerson: async () => {}, defer: async () => {}, apply: async (stage: SetupStage) => { applied.push(stage.id); },
      observe: async (values: Readonly<Record<string, unknown>>) => {
        if (values['work:kind']) answers.push(values['work:kind']);
        return { ...snapshot, answers: values, hosts: [], connections: [connection], plan: plan(values, true), deferred: ['onboarding:first-task:done'],
          modelUsable: false, budget: { ...snapshot.budget, needed: false }, folderFacts: { kind: 'coding', entries: [] } };
      } } as unknown as OnboardingPort;
    const run = runOnboardingSession(port, { locale } as never, { locale, env: personEnv({ TERM: 'xterm-256color' }), stdin: stdin as never, stdout: stdout as never, signal: controller.signal });
    try {
      await waitForCard(() => frame, reason);
      expect.soft(frame).toContain(next);
      expect.soft(frame).not.toContain(promise);
      stdin.write('\r'); await settle(50);
      expect.soft(answers).toEqual([]);
      expect.soft(applied).toEqual([]);
    } finally { controller.abort(); await run; stdin.destroy(); stdout.destroy(); }
  }
});

const reopenModelCopy = {
  en: { done: 'Everything is set up', step: 'Step 1/1', title: 'Model connection', selected: 'Chat model selected:',
    reason: 'Governed chat and workers are not ready because the sign-in folder is outside deckent’s state.',
    next: (id: string) => `From the owning person’s terminal, run deckent models login --connection ${id} without --config-dir. Then reconnect the same model with deckent models connect, also without --config-dir.`,
    action: '> Enter · Continue', hints: 'Enter · Continue · Esc · Later · Ctrl+Y copy (card and options)' },
  tr: { done: 'Her şey kurulu', step: 'Adım 1/1', title: 'Model bağlantısı', selected: 'Seçilen sohbet modeli:',
    reason: 'Giriş klasörü deckent durum dizininin dışında olduğu için yönetilen sohbet ve işçiler hazır değil.',
    next: (id: string) => `Sahibin terminalinde, --config-dir vermeden deckent models login --connection ${id} komutunu çalıştırın. Ardından aynı modeli deckent models connect ile yine --config-dir vermeden bağlayın.`,
    action: '> Enter · Devam', hints: 'Enter · Devam · Esc · Sonra · Ctrl+Y kopyala (kart ve seçenekler)' },
};
it.each([
  ['en', 'outside-a/chat-model', ['outside-a', 'outside-b'], false],
  ['tr', 'outside-a/chat-model', ['outside-a', 'outside-b'], false],
  ['en', 'inside-a/chat-model', ['outside-b'], true],
  ['tr', 'inside-a/chat-model', ['outside-b'], true],
] satisfies [keyof typeof reopenModelCopy, string, string[], boolean][])('CARD-156: reopened model card in %s with %s selected', async (locale, selection, externalConnections, modelUsable) => {
  const { PassThrough, Writable } = await import('node:stream');
  const { runOnboardingSession } = await loadOnboardingScreens();
  const current = { ...observation, model: { connections: 2, selection, externalConnections } };
  const plan = planSetup(current, undefined, new SetupStageRegistry(), { phase: 'onboarding' });
  const observe = vi.fn(async () => ({ ...snapshot, observation: current, plan, modelUsable,
    deferred: ['onboarding:first-task:done'], budget: { ...snapshot.budget, needed: false } }));
  const port = { observe, assertPerson: async () => {} } as OnboardingPort;
  const controller = new AbortController(), copy = reopenModelCopy[locale];
  let frame = '';
  const stdout = Object.assign(new Writable({ write(chunk, _encoding, done) { frame += String(chunk); done(); } }), { isTTY: true, columns: 240, rows: 40 });
  const stdin = Object.assign(new PassThrough(), { isTTY: true, isRaw: false, setRawMode() { return stdin; }, ref() { return stdin; }, unref() { return stdin; } });
  const run = runOnboardingSession(port, { locale } as never,
    { locale, env: personEnv({ TERM: 'xterm-256color' }), stdin: stdin as never, stdout: stdout as never, signal: controller.signal }, true);
  try {
    // Owner 251: a finished install (a usable chosen model) opens on the one screen, which carries the outside sign-in's limit; Enter reviews the model card.
    if (modelUsable) { await waitForCard(() => frame, copy.done); expect(frame).toContain(copy.next('outside-b')); frame = ''; stdin.write('\r'); }
    await until(() => frame.includes(copy.hints), copy.title);
    const lines = stripVTControlCharacters(frame).split('\n').map(line => line.trim()).filter(Boolean);
    expect(lines).toEqual([copy.step, copy.title, `${copy.selected} ${selection}.`,
      ...externalConnections.flatMap(id => [`${id} · ${copy.reason}`, copy.next(id)]), copy.action, copy.hints]);
    expect(observe).toHaveBeenCalledTimes(1);
  } finally { controller.abort(); await run; stdin.destroy(); stdout.destroy(); }
});

it('U6-S4: image consent immediately follows work choice, offers verified adoption first (highlighted, owner 2026-10-26) and preserves missing-only repair', async () => {
  const { workerImageQuestion, workerImageProgress } = await import('#surfaces/core/terminal-onboarding/index.js');
  const { workerSetupStages } = await import('#engine/index.js');
  const id = `sha256:${'a'.repeat(64)}`, missing = `sha256:${'b'.repeat(64)}`;
  const stage = (id: string): SetupStage => ({ id, namespace: id.split(':')[0]!, title: 'setup.work.kindTitle', phase: 'onboarding', state: 'blocked',
    reason: { code: 'setup.execution.workerConsentRequired', params: {} }, operation: null, question: null, default: null, cli: null, autoEligible: false });
  const current = { ...snapshot, budget: { ...snapshot.budget, needed: false }, folderFacts: { ...snapshot.folderFacts, kind: 'coding' as const },
    plan: { ...snapshot.plan, stages: [stage('work:kind'), stage('execution:runtime'), stage('execution:worker')] } };
  expect(onboardingSteps(current).map(row => row.id)).toEqual(['work:kind', 'execution:worker', 'execution:runtime']);
  const question = workerImageQuestion({ providers: ['selected-cli'], sources: ['https://mirror.invalid/prefix'], proxy: 'http://proxy.invalid:8080', baseRef: 'base@sha256:pin',
    sizeGigabytes: 1, buildTimeoutMs: 20000, images: [{ imageId: missing, tag: 'worker:unknown', ready: false }, { imageId: id, tag: 'worker:r32-selected', ready: true }] }, 'en', missing);
  expect(question.initial).toBe(id); expect(question.choices.map(row => row.id)).toEqual([id, 'consent', 'later']); // BeUser M-05: no row Enter cannot act on
  // No ready image: the recommended answer is the background build of the shown sources (still only on Enter).
  expect(workerImageQuestion({ providers: [], sources: [], proxy: null, baseRef: 'base', sizeGigabytes: 1, buildTimeoutMs: 20000 }, 'en').initial).toBe('consent');
  expect(question.body.join('\n')).toContain('1 older deckent worker image(s) on this machine cannot be used here'); expect(question.body.join('\n')).toContain('worker:unknown');
  expect(question.body.join('\n')).toContain('https://mirror.invalid/prefix'); expect(question.body.join('\n')).toContain(missing);
  expect(question.body.join('\n')).toContain('No task starts');
  expect(workerImageQuestion({ providers: [], sources: [], proxy: null, baseRef: 'base', sizeGigabytes: 1, buildTimeoutMs: 20000, previousMs: 3000, referenceMs: 70000 }, 'en').body.join('\n')).toContain('Previous measured preparation');
  // IMGOPT: without a build on this machine the card names the recipe's measured reference build; the timeout is only an upper limit.
  const reference = workerImageQuestion({ providers: [], sources: [], proxy: null, baseRef: 'base', sizeGigabytes: 1.5, buildTimeoutMs: 1_800_000, referenceMs: 70000 }, 'tr').body.join('\n');
  expect(reference).toContain('referans makinede'); expect(reference).toContain('1,5 GB'); expect(reference).toContain('üst sınır');
  const acquisition = { schemaVersion: 1 as const, revision: 1, instanceId: 'instance', consentId: 'consent', phase: 'ready' as const, step: null, startedAt: '2026-10-26T00:00:00.000Z',
    lastProgressAt: '2026-10-26T00:00:02.000Z', expiresAt: '2026-10-26T00:01:00.000Z', daemonId: 'daemon', code: null, context: null,
    images: [{ provider: 'selected-cli', consentId: 'consent', recipeDigest: 'a'.repeat(64), daemonId: 'daemon', imageId: id, imageVersion: 'r32-20261026', tagVersion: 'r32-selected-cli', receiptPath: '/tmp/receipt' }] };
  const context = { scopeId: 's', answer: undefined, states: new Map([['work:kind', 'done'], ['execution:runtime', 'done'], ['execution:worker', 'done'], ['core:policy', 'done']] as const),
    facts: { runtimes: [], worker: { configured: missing, image: 'missing', receipt: null, git: null, provider: 'selected-cli', acquisition } } };
  const stages = workerSetupStages({ person: true, sizeGigabytes: 1 });
  expect(stages[1]!.evaluate(context)).toMatchObject({ state: 'ready', operation: { input: { keyPath: 'execution.docker.imageId', value: id } } });
  expect(stages[1]!.evaluate({ ...context, facts: { ...context.facts, worker: { ...context.facts.worker, image: 'unknown' } } })).toMatchObject({ state: 'blocked', reason: { code: 'setup.execution.workerUnknown' } });
  expect(stages[0]!.evaluate({ ...context, facts: { ...context.facts, worker: { ...context.facts.worker, configured: id } } })).toMatchObject({ state: 'blocked', reason: { code: 'setup.execution.workerMissing' } });
  const progress = workerImageProgress({ ...acquisition, phase: 'acquiring', step: 'layer:selected-cli' }, 'tr', Date.parse('2026-10-26T00:00:03.000Z'));
  expect(progress.join('\n')).toContain('selected-cli'); expect(progress.join('\n')).toContain(acquisition.lastProgressAt);
  expect(workerImageProgress({ ...acquisition, phase: 'waiting-docker' }, 'tr').join('\n')).toContain('Docker bekleniyor');
});
it('FIX9: an empty repository explains that there is nothing to commit and Enter skips the first-commit card (no dead end)', async () => {
  const { PassThrough, Writable } = await import('node:stream');
  const { firstCommitScreen } = await import('../../../src/surfaces/core/terminal-onboarding/internal/first-commit.js');
  let frame = '';
  const stdout = Object.assign(new Writable({ write(chunk, _encoding, done) { frame += String(chunk); done(); } }), { isTTY: true, columns: 100, rows: 30 });
  const stdin = Object.assign(new PassThrough(), { isTTY: true, isRaw: false, setRawMode() { return stdin; }, ref() { return stdin; }, unref() { return stdin; } });
  const port = { previewFirstCommit: async () => ({ state: 'ready', total: 0, selected: 0, more: 0, rows: [], identity: true, sign: false, digest: 'd' }),
    firstCommit: async () => { throw new Error('must not commit'); }, firstCommitRecovery: async () => ({ state: 'none' }) } as unknown as OnboardingPort;
  const result = firstCommitScreen(port, { completed: 0, total: 3 } as never, { locale: 'en', env: { TERM: 'xterm-256color' }, stdin: stdin as never, stdout: stdout as never });
  try { await waitForCard(() => frame, 'Skip for now'); stdin.write('\r'); expect(await result).toBe('later'); }
  finally { stdin.destroy(); stdout.destroy(); }
  expect(frame).toContain('no files to commit yet'); expect(frame).toContain('Skip for now'); expect(frame).not.toMatch(/0 of 0|of 0 files/u);
});
it('BeUser ZEY-02/D-04 + walk19R: the rights step follows permission mode and applies only the previewed digest; permission cards show their work and replace each other', async () => {
  const needed = { ...snapshot, permissions: { state: 'needs-confirmation' as const, reason: '' }, rights: { state: 'needed' as const, digest: 'd'.repeat(64), rules: 9 } };
  expect(onboardingSteps(needed).slice(0, 3).map(row => row.id)).toEqual(['permissions:start-mode', 'onboarding:budget', 'permissions:owner-rights']);
  expect(onboardingSteps({ ...needed, rights: { state: 'current', rules: 0 } }).some(row => row.kind === 'rights')).toBe(false);
  expect(onboardingSteps({ ...needed, deferred: ['permissions:owner-rights'] }).some(row => row.kind === 'rights')).toBe(false);
  expect(onboardingSteps({ ...needed, deferred: ['permissions:owner-rights'] }, true).some(row => row.kind === 'rights')).toBe(true);
  // Acceptance walk A3 (E12): a CLI-made install that lacks the AI execution permission gets its card; once it is held, no card.
  const withExecution = { ...needed, execution: { state: 'needed' as const, digest: 'e'.repeat(64), actors: [], scopes: ['s'], changes: ['r'], command: 'c' } };
  expect(onboardingSteps(withExecution, true).some(row => row.id === 'permissions:ai-execution' && row.kind === 'execution')).toBe(true);
  expect(onboardingSteps(withExecution).some(row => row.kind === 'execution')).toBe(false); // first open: the init window just asked
  expect(onboardingSteps({ ...withExecution, attached: true }).some(row => row.kind === 'execution')).toBe(true); // walk A4: an attached project had no init window
  expect(onboardingSteps({ ...withExecution, execution: { ...withExecution.execution, state: 'current' as const } }, true).some(row => row.kind === 'execution')).toBe(false);
  // Walks A5/B4: the card says /do workers need it, labels its undo line and shows no digest, rule id or withdrawal wording.
  const card = guideQuestion({ schemaVersion: 1, steps: [], completed: 0, total: 3, snapshot: withExecution }, 'execution', 'en').body;
  // Walk B6 F5 / A6: the consent facts stay, in plain words, one per line; the login consent card has no policy jargon.
  expect(card.filter(line => line.startsWith('• '))).toHaveLength(5); expect(card.join('\n')).not.toMatch(/Cancellation is not limited to expiry|not class-specific/u);
  for (const fact of ['not only work the AI proposed', 'not only when it expires', "only this identity's own work", 'does not restart old stuck work', 'approvals for worker tools', 'propose it again', 'does not undo what already happened', 'its own switch'])
    expect(card.join(' ')).toContain(fact);
  expect(t('tui.provider.login.configPolicy', {}, 'en')).toBe('Saving changes settings; one check of your right to do so, for all rows, when you confirm.');
  // Walk A6 8: the missing permission is named for this project's scope, never the whole installation (each scope has its own).
  expect(card[0]).toBe('No AI execution permission yet in s: each project scope has its own.');
  expect(card).toContain('Workers need this permission to carry out your requests, whether you write them in chat or with /do.'); expect(card.join('\n')).not.toContain('/do workers'); // walk B7 F4: decision 245
  expect(t('setup.aiExecution.workers', {}, 'tr')).toBe('İşçiler, sohbette ya da /do ile yazdığınız istekleri yürütmek için bu izne ihtiyaç duyar.'); expect(card.find(line => line.startsWith('To undo later: deckent policy upgrade --template current --scope'))).toBeDefined();
  expect(card.join('\n')).not.toMatch(/[0-9a-f]{40}|grant first-run|will be withdrawn/u);
  // Walk A5 #13: an attached project's UUID scope is named by its folder on the cards; only the exact undo command keeps the id.
  const uuid = '4d2a2bff-fcec-48fb-b770-1fd582aff7fd', attachedSnapshot = { ...withExecution, scopeId: uuid, folder: '', execution: { ...withExecution.execution, scopes: [uuid] },
    observation: { ...withExecution.observation, folder: { ...withExecution.observation.folder, suggestedScope: 'proje2' } } }; // the launch folder is relative ('' at the root)
  const attachedCards = (['execution', 'rights'] as const).map(kind => guideQuestion({ schemaVersion: 1, steps: [], completed: 0, total: 3, snapshot: attachedSnapshot }, kind, 'en').body.join('\n'));
  expect(attachedCards[1]).toContain('(proje2)'); expect(attachedCards[0]).toContain('in proje2'); expect(attachedCards[0]).toMatch(/^No AI execution permission yet in proje2:/u);
  for (const text of attachedCards) expect(text.replace(`--scope ${uuid}`, '')).not.toContain(uuid);
  const question = guideQuestion({ schemaVersion: 1, steps: [], completed: 0, total: 3, snapshot: needed }, 'rights', 'en');
  expect(question.body.join('\n')).toContain('pause and resume them in an emergency'); expect(question.body.join('\n')).not.toMatch(/rules|deckent init|owner-baseline/u); expect(question.choices.map(row => row.id)).toEqual(['apply']);
  // walk19R: the profile card stays up while its preview runs and says so; Enter pressed then is visibly not used and never answers the next
  // card (whose Enter would apply); the next card replaces it in one live region, and an answered card leaves no frame behind.
  const { PassThrough, Writable } = await import('node:stream'), { terminalBuffers } = await import('../../fixtures/terminal-screen.js');
  const { guideScreen } = await import('../../../src/surfaces/core/terminal-onboarding/internal/guides.js');
  let frame = '', release = () => {}, previews = 0; const applied: string[] = [], profiles = [{ id: 'core:solo', version: 1 }];
  const stdout = Object.assign(new Writable({ write(chunk, _encoding, done) { frame += String(chunk); done(); } }), { isTTY: true, columns: 100, rows: 30 });
  const stdin = Object.assign(new PassThrough(), { isTTY: true, isRaw: false, setRawMode() { return stdin; }, ref() { return stdin; }, unref() { return stdin; } });
  const port = { assertPerson: async () => {}, permissions: async (digest: string) => { applied.push(digest); },
    previewPermissions: () => { previews++; return new Promise(resolve => { release = () => resolve({ state: 'needs-confirmation', reason: 'onboarding.permissions.guided', digest: 'p'.repeat(64), selectedProfile: profiles[0] }); }); } } as unknown as OnboardingPort;
  const picking = { ...snapshot, permissions: { state: 'needs-profile' as const, reason: '', profiles } };
  const result = guideScreen({ schemaVersion: 1, steps: [], completed: 0, total: 2, snapshot: picking }, 'permissions', port, { locale: 'en', env: { TERM: 'xterm-256color' }, stdin: stdin as never, stdout: stdout as never });
  const main = () => terminalBuffers(frame.replace(/\n/gu, '\r\n'), 100, 30).main; // the TTY's ONLCR, as a real terminal receives it
  try {
    await until(() => frame.includes('Esc · Later'), 'profile card');
    stdin.write('\r'); await settle(80); expect(previews).toBe(0); expect(applied).toEqual([]); expect(main()).toContain('Choose a profile');
    await waitForCard(() => frame, 'Choose a profile'); stdin.write('\r');
    await until(() => frame.includes('Preparing…'), 'preparing'); stdin.write('\u001b[200~ignored\r\u001b[201~'); await until(() => frame.includes('keys ignored'), 'ignored paste note'); stdin.write('\r');
    expect(previews).toBe(1);
    release(); await until(() => frame.includes('> Enter · Continue'), 'permission card'); stdin.write('\r'); await settle(80);
    expect(applied).toEqual([]); expect(main().split('Step 1/2').length - 1).toBe(1); expect(main()).not.toContain('Choose a profile');
    await waitForCard(() => frame, '> Enter · Continue');
    for (const modified of ['\u001b[13;5u', '\u001b\r']) { stdin.write(modified); await settle(60); expect(applied).toEqual([]); }
    stdin.write('\r'); expect(await result).toBe('applied'); expect(applied).toEqual(['p'.repeat(64)]); expect(main()).not.toContain('Step 1/2');
  } finally { stdin.destroy(); stdout.destroy(); }
});
// The real installer principal requires POSIX custody, as in initial-registry.test.ts; synthetic input tests remain cross-platform.
it.skipIf(process.platform === 'win32')('107: ignored typing and paste cannot consent to Solo permissions or write an audit row; a fresh Enter or arrow then Enter can', async () => {
  const { PassThrough, Writable } = await import('node:stream');
  const { mkdtemp, mkdir, readFile, rm, writeFile } = await import('node:fs/promises'), { tmpdir } = await import('node:os'), { join } = await import('node:path');
  const { DatabaseSync } = await import('node:sqlite');
  const { applyPolicyTemplateInstallation } = await import('#composition/core/installation/index.js');
  const { observeSetupPermissions, applySetupPermissions } = await import('#composition/core/setup/index.js');
  const { guideScreen } = await import('../../../src/surfaces/core/terminal-onboarding/internal/guides.js');
  const { clearConfigCache, t } = await import('#platform/index.js');
  const { terminalBuffers } = await import('../../fixtures/terminal-screen.js');
  for (const locale of ['en', 'tr'] as const) {
    const root = await mkdtemp(join(tmpdir(), 'onboarding-consent-')), global = join(root, 'global'), options = { env: { DECKENT_GLOBAL_HOME: global, PATH: '', LANG: 'C.UTF-8' } };
    let frame = '', result: Promise<unknown> | undefined;
    const stop = new AbortController();
    const stdout = Object.assign(new Writable({ write(chunk, _encoding, next) { frame += String(chunk); next(); } }), { isTTY: true, columns: 200, rows: 30 });
    const stdin = Object.assign(new PassThrough(), { isTTY: true, isRaw: false, setRawMode() { return stdin; }, ref() { return stdin; }, unref() { return stdin; } });
    try {
      await applyPolicyTemplateInstallation(root, 's', options);
      await mkdir(global, { recursive: true }); await writeFile(join(global, 'config.json'), JSON.stringify({ identity: { profile: { id: 'core:solo', version: 1 } } }));
      const permissions = await observeSetupPermissions(root, 's', options);
      expect(permissions).toMatchObject({ state: 'needs-confirmation', currentMode: 'standart', mode: 'full-auto' });
      const policyPath = join(root, '.deckent/policy.json'), before = await readFile(policyPath, 'utf8');
      const auditCount = () => { const db = new DatabaseSync(join(root, '.deckent/state/ledger.db'), { readOnly: true });
        try { return Number(db.prepare('SELECT count(*) AS n FROM audit_events').get()!['n']); } finally { db.close(); } };
      const beforeAudit = auditCount(), applied: string[] = [];
      const port = { assertPerson: async () => {}, permissions: async (digest: string) => { applied.push(digest); await applySetupPermissions(root, 's', digest, options, { attest: async () => true }); } } as unknown as OnboardingPort;
      result = guideScreen({ schemaVersion: 1, completed: 0, total: 1, steps: [], snapshot: { ...snapshot, permissions } }, 'permissions', port,
        { locale, stdin: stdin as never, stdout: stdout as never, env: { TERM: 'xterm-256color' }, signal: stop.signal });
      await waitForCard(() => frame, t('onboarding.permissions.title', {}, locale));
      for (const chunks of [['/', 'h', 'e', 'l', 'p'], ['/help'], ['/help\r'], ['\u001b[200~/help\r\n\u001b[201~'], ['\u001b[200~\r\u001b[201~']]) {
        for (const chunk of chunks) { stdin.write(chunk); await settle(20); }
        const hintAt = frame.length; stdin.write('\r');
        await until(() => frame.slice(hintAt).includes(t('onboarding.session.typingIgnored', {}, locale)), 'ignored typing hint');
        const screen = terminalBuffers(frame.replace(/\n/gu, '\r\n'), 200, 30).main;
        expect(screen).toContain(t('onboarding.permissions.title', {}, locale)); expect(screen).toContain(t('onboarding.session.typingIgnored', {}, locale));
        expect(screen).not.toContain('/help');
        expect(applied).toEqual([]); expect(auditCount()).toBe(beforeAudit);
        expect(await observeSetupPermissions(root, 's', options)).toMatchObject({ currentMode: 'standart', state: 'needs-confirmation' });
        expect(await readFile(policyPath, 'utf8')).toBe(before);
      }
      // Shift+Enter is a new line, never an answer (Astra 3134): alone it applies nothing.
      stdin.write('\u001b[13;2u'); await settle(60); expect(applied).toEqual([]); expect(auditCount()).toBe(beforeAudit);
      // Both ways of making a deliberate choice: Enter again, or new typing followed by an arrow and Enter.
      if (locale === 'tr') { stdin.write('x'); await settle(20); stdin.write('\u001b[B'); await settle(20); }
      stdin.write('\r'); expect(await result).toBe('applied');
      // The first apply opens the policy grant and changes the mode: one audit row for each.
      expect(applied).toEqual([permissions.digest]); expect(auditCount()).toBe(beforeAudit + 2);
      expect(await observeSetupPermissions(root, 's', options)).toMatchObject({ state: 'applied', effectiveMode: 'full-auto' });
    } finally { stop.abort(); await result; stdin.destroy(); stdout.destroy(); clearConfigCache(); await rm(root, { recursive: true, force: true }); }
  }
});
/** CI 2026-12-28: setup became ready just as the person started to write; the management rights card took the text and its Enter. */
it('a message typed as the opening\'s card opens, or on it, goes whole and once to the chat; the card closes unanswered and nothing is deferred', async () => {
  const { PassThrough, Writable } = await import('node:stream'), { createElement } = await import('react');
  const { openTerminalHost } = await import('#surfaces/core/terminal-host/index.js'), { WorklineApp, resolveWorklinePalette } = await import('#surfaces/core/terminal/index.js');
  const { prepareOnboardingSession } = await loadOnboardingScreens(), title = t('onboarding.rights.title', {}, 'en');
  const needed = { ...snapshot, budget: { ...snapshot.budget, needed: false }, deferred: ['onboarding:first-task:done'], rights: { state: 'needed' as const, digest: 'd'.repeat(64), rules: 9 } };
  for (const fullscreen of [false, true]) for (const variant of ['gap', 'gap-enter', 'drawn', 'later', 'one-read', 'pasted', 'second-card', 'calm'] as const) {
    let output = '', prepared!: (value: unknown) => void, card = () => {}, showing = false; const asked: string[] = [], effects: string[] = [];
    const drawn = new Promise<void>(resolve => { card = resolve; }), opening = new Promise(resolve => { prepared = resolve; });
    const stdout = Object.assign(new Writable({ write(chunk, _encoding, next) { output += String(chunk); if (stripVTControlCharacters(output).includes(title)) card(); next(); } }), { isTTY: true, columns: 100, rows: 40 });
    const stdin = Object.assign(new PassThrough(), { isTTY: true, isRaw: false, setRawMode() { return stdin; }, ref() { return stdin; }, unref() { return stdin; } });
    const current = variant === 'second-card' ? { ...needed, permissions: { state: 'needs-confirmation' as const, reason: '' } } : needed;
    const port = { assertPerson: async () => {}, observe: async () => current, defer: async (id: string) => { effects.push(`defer:${id}`); },
      rights: async () => { effects.push('rights'); return { status: 'applied' }; } } as unknown as OnboardingPort;
    const host = await openTerminalHost({ palette: resolveWorklinePalette('none'), stdin: stdin as never, stdout: stdout as never, fullscreen,
      view: context => createElement(WorklineApp, { context: { installationId: 'i', projectId: 'p', scopeId: 's' }, labels: WORKLINE_TEST_LABELS, target: 'scope', systemPrompt: 'S', historyMessages: 10,
        completeTurn: async (messages: readonly { content: string }[]) => { asked.push(messages.at(-1)!.content); return 'ANSWERED'; }, errorText: String, ...(context.handover ? { handover: context.handover } : {}),
        onboarding: { opening, modelDraft: 'D', waiting: (count: number) => `SETUP WAITING ${count}`, pending: () => stdin.readableLength > 0,
          open: async (signal: AbortSignal) => (await prepareOnboardingSession(port, true)).show({ locale: 'en' } as never, { locale: 'en', agentEnvironment: undefined, env: personEnv({ TERM: 'xterm-256color' }), stdin: stdin as never, stdout: stdout as never, signal }) } } as never) });
    const write = async (text: string) => { for (const char of text) { stdin.write(char); await settle(3); } };
    try {
      await host.flushed(); await until(() => output.includes('READY'), 'first frame');
      const session = await prepareOnboardingSession(port);
      prepared({ total: session.total, notice: null, show: async (signal: AbortSignal) => {
        showing = true; if (variant === 'gap') stdin.write('K16-'); if (variant === 'gap-enter') stdin.write('\r'); // the card is about to open: nothing reads yet
        let typed = false; const io = { locale: 'en' as const, agentEnvironment: undefined, env: personEnv({ TERM: 'xterm-256color' }), stdin: stdin as never, stdout: stdout as never, signal, typed: () => { typed = true; } };
        const intent = await session.show({ locale: 'en' } as never, io); return { intent, notice: null, ...(typed ? { waiting: session.left() } : {}) };
      } });
      if (variant === 'second-card') { await until(() => stripVTControlCharacters(output).includes(t('onboarding.permissions.title', {}, 'en')), 'first card'); await settle(60); stdin.write('\u001b'); }
      if (variant === 'calm') { // nothing typed: the card opens by itself, and one Enter after its guard still answers it
        await waitForCard(() => stripVTControlCharacters(output), title); stdin.write('\r');
        await until(() => effects.length > 0, 'the calm Enter answers'); await settle(60);
        expect(effects).toEqual(['rights']); expect(asked).toEqual([]); expect(output).not.toContain('SETUP WAITING'); continue;
      }
      if (variant === 'gap') { await until(() => showing, 'the card is opening'); await write('WAIT\r'); }
      else { await drawn; if (variant === 'later') await settle(700); if (variant === 'gap-enter') await settle(80); if (variant === 'one-read') stdin.write('K16-WAIT\r');
        else if (variant === 'pasted') for (const part of ['\u001b[20', '0~K16', '-WA', 'IT\u001b[2', '01~', '\r']) { stdin.write(part); await settle(5); } else await write('K16-WAIT\r'); }
      await until(() => asked.length > 0 && output.includes('ANSWERED'), `the message (${fullscreen}/${variant})`); await settle(60);
      expect(asked, variant).toEqual(['K16-WAIT']); expect(output).toContain('SETUP WAITING 1');
      expect(effects, variant).toEqual(variant === 'second-card' ? ['defer:permissions:start-mode'] : []);
      if (variant === 'drawn') { // the closed card is not lost: /setup shows it again, and there it keeps the keys (owner 107)
        const at = output.length; await write('/setup\r'); await until(() => stripVTControlCharacters(output.slice(at)).includes(title), 'the card again');
        await settle(60); await write('/help\r'); await settle(60); expect(asked).toEqual(['K16-WAIT']); expect(effects).toEqual([]); stdin.write('\u001b');
        await until(() => effects.length > 0, 'Esc is Later'); expect(effects).toEqual(['defer:permissions:owner-rights']);
      }
    } finally { await host.close(); stdin.destroy(); stdout.destroy(); }
  }
});
it('a paste begun before the opening\'s card would open keeps the card closed and reaches the chat as one paste; its own line break never sends', async () => {
  const { PassThrough, Writable } = await import('node:stream'), { createElement } = await import('react');
  const { openTerminalHost } = await import('#surfaces/core/terminal-host/index.js'), { WorklineApp, resolveWorklinePalette } = await import('#surfaces/core/terminal/index.js');
  for (const fullscreen of [false, true]) for (const [before, after] of [['\u001b[200~K16-ONE\n', 'K16-TWO\n\u001b[201~'], ['\u001b[200', '~K16-ONE\nK16-TWO\n\u001b[201~'],
    ['\u001b[', '200~K16-ONE\nK16-TWO\n\u001b[201~']] as const) {
    let output = '', prepared!: (value: unknown) => void; const asked: string[] = [], shown: string[] = [], opening = new Promise(resolve => { prepared = resolve; });
    const stdout = Object.assign(new Writable({ write(chunk, _encoding, next) { output += String(chunk); next(); } }), { isTTY: true, columns: 100, rows: 40 });
    const stdin = Object.assign(new PassThrough(), { isTTY: true, isRaw: false, setRawMode() { return stdin; }, ref() { return stdin; }, unref() { return stdin; } });
    const { askOnboardingQuestion } = await import('../../../src/surfaces/core/terminal-onboarding/internal/question.js');
    const host = await openTerminalHost({ palette: resolveWorklinePalette('none'), stdin: stdin as never, stdout: stdout as never, fullscreen,
      view: context => createElement(WorklineApp, { context: { installationId: 'i', projectId: 'p', scopeId: 's' }, labels: WORKLINE_TEST_LABELS, target: 'scope', systemPrompt: 'S', historyMessages: 10,
        completeTurn: async (messages: readonly { content: string }[]) => { asked.push(messages.at(-1)!.content); return 'ANSWERED'; }, errorText: String, ...(context.handover ? { handover: context.handover } : {}),
        onboarding: { opening, modelDraft: 'D', waiting: (count: number) => `SETUP WAITING ${count}`, pending: () => stdin.readableLength > 0, open: async () => null } } as never) });
    try {
      await host.flushed(); await until(() => output.includes('READY'), 'first frame');
      stdin.write(before); await settle(20);
      prepared({ total: 1, notice: null, show: async (signal: AbortSignal) => { shown.push('card'); // the real card, so the source before this rule shows its half message
        await askOnboardingQuestion({ title: 'CARD', body: [], choices: [{ id: 'apply', label: 'Apply' }], step: 1, total: 1 }, { locale: 'en', agentEnvironment: undefined, env: personEnv({ TERM: 'xterm-256color' }),
          stdin: stdin as never, stdout: stdout as never, signal, typed: () => {} }); return { intent: null, notice: null, waiting: 1 }; } });
      // The end has not come and may never come: the line is said at once, nothing waits for it and nothing is sent.
      await until(() => shown.length > 0 || output.includes('SETUP WAITING 1'), 'the opening settles'); await settle(60);
      for (const part of after.match(/.{1,5}/gsu)!) { stdin.write(part); await settle(5); }
      await settle(120); expect(asked).toEqual([]); expect(shown).toEqual([]); expect(output).toContain('SETUP WAITING 1');
      stdin.write('\r'); await until(() => asked.length > 0, 'the person\'s own Enter'); await settle(60);
      expect(asked.map(text => text.trim())).toEqual(['K16-ONE\nK16-TWO']);
    } finally { await host.close(); stdin.destroy(); stdout.destroy(); }
  }
});
it('typing never appears on an opening card, and a text field of the opening keeps its own text', async () => {
  const { askOnboardingQuestion } = await import('../../../src/surfaces/core/terminal-onboarding/internal/question.js'), { PassThrough, Writable } = await import('node:stream');
  for (const text of [false, true]) {
    let frame = '', yielded = 0;
    const stdout = Object.assign(new Writable({ write(chunk, _encoding, next) { frame += String(chunk); next(); } }), { isTTY: true, columns: 80, rows: 24 });
    const stdin = Object.assign(new PassThrough(), { isTTY: true, isRaw: false, setRawMode() { return stdin; }, ref() { return stdin; }, unref() { return stdin; } });
    const stop = new AbortController(), answer = askOnboardingQuestion({ title: 'CARD', body: [], choices: text ? [] : [{ id: 'apply', label: 'Apply' }], step: 1, total: 1, ...(text ? { text } : {}) },
      { locale: 'en', agentEnvironment: undefined, env: personEnv({ TERM: 'xterm-256color' }), stdin: stdin as never, stdout: stdout as never, signal: stop.signal, typed: () => { yielded++; } });
    try {
      await waitForCard(() => frame, 'CARD'); stdin.write('private words');
      if (text) { await until(() => frame.includes('private words'), 'field text'); await settle(220); stdin.write('\r'); expect(await answer).toEqual({ id: 'submit', text: 'private words' }); expect(yielded).toBe(0); }
      else { expect(await answer).toEqual({ id: 'exit' }); expect(yielded).toBe(1); expect(frame).not.toContain('private'); expect(String(stdin.read())).toBe('private words'); }
    } finally { stop.abort(); await answer; stdin.destroy(); stdout.destroy(); }
  }
});
it('keys no reader took before an opening card closed stay for the next owner; the answer itself does not', async () => {
  const { welcomeInput } = await import('../../../src/surfaces/core/terminal-onboarding/internal/welcome-input.js'), { PassThrough } = await import('node:stream');
  const source = new PassThrough(), input = welcomeInput(source as never);
  source.write('\u001b'); await settle(5); expect(String(input.stdin.read())).toBe('\u001b');
  source.write('K16'); await settle(5); await input.close(); expect(String(source.read())).toBe('K16');
  // A paste that began in the answering read belongs to the next owner whole, so its rest is never read as keys.
  const next = welcomeInput(source as never); source.write('\r\u001b[200~K16\n'); await settle(5); expect(String(next.stdin.read())).toContain('K16');
  await next.close(); expect(String(source.read())).toBe('\u001b[200~K16\n'); source.destroy();
});
it('A62: first work is never a setup step; the separate welcome routes describe, scan and typed work to ordinary chat', async () => {
  const done = { ...snapshot, budget: { ...snapshot.budget, needed: false }, deferred: ['onboarding:first-task:done'] };
  expect(onboardingSteps(done).some(row => row.kind === 'first-task')).toBe(false);
  expect(onboardingSteps(done, true).some(row => row.kind === 'first-task')).toBe(false);
  expect(deferredOnboardingNotice(done, 'en')).toBeNull();
  expect(deferredOnboardingNotice({ ...done, deferred: [...done.deferred, 'onboarding:first-task'] }, 'en')).toBeNull(); // AYSE-R2-04: Esc on Ready! after a first task
  expect(onboardingSteps({ ...done, deferred: [] }).some(row => row.kind === 'first-task')).toBe(false);
  const { welcomeScreen } = await import('../../../src/surfaces/core/terminal-onboarding/internal/first-task.js');
  const { PassThrough, Writable } = await import('node:stream');
  const { t } = await import('#platform/index.js');
  const model = { schemaVersion: 1 as const, completed: 0, total: 0, steps: [], snapshot };
  expect(await welcomeScreen({ ...model, snapshot: { ...snapshot, modelUsable: false } }, { locale: 'tr' })).toBeNull();
  for (const choice of ['describe', 'scan', 'first', 'empty', 'typing', 'late-typing', 'burst', 'paste', 'fragmented-paste', 'kitty', 'guard'] as const) {
    let frame = '';
    const stdout = Object.assign(new Writable({ write(chunk, _encoding, next) { frame += String(chunk); next(); } }), { isTTY: true, columns: 140, rows: 40 });
    const stdin = Object.assign(new PassThrough(), { isTTY: true, isRaw: false, setRawMode() { return stdin; }, ref() { return stdin; }, unref() { return stdin; } });
    const selected = choice === 'empty' ? { ...model, snapshot: { ...snapshot, folderFacts: { kind: 'empty' as const, entries: [] } } } : model;
    const answer = welcomeScreen(selected, { locale: 'tr', env: { TERM: 'xterm-256color' }, stdin: stdin as never, stdout: stdout as never });
    try {
      await until(() => frame.includes('Başlayalım'), `separate welcome ${choice}`);
      expect(frame).not.toMatch(/Adım \d/u);
      if (['typing', 'late-typing', 'burst', 'paste', 'fragmented-paste', 'kitty'].includes(choice)) {
        if (choice === 'late-typing') await settle(600);
        const chunks = choice === 'typing' || choice === 'late-typing' ? ['/mo', 'de', '\r'] : choice === 'paste' ? ['\u001b[200~Merhaba 👋\n/mode\u001b[201~']
          : choice === 'fragmented-paste' ? ['\u001b[20', '0~Merhaba 👋', '\n/mode\u001b[20', '1~'] : choice === 'kitty' ? ['\u001b[9', '7u'] : ['/mode\r'];
        for (const chunk of chunks) { stdin.write(chunk); await settle(10); }
        expect(await answer).toBeNull();
        const replayed: string[] = []; let chunk: Buffer | string | null;
        while ((chunk = stdin.read() as Buffer | string | null) !== null) replayed.push(String(chunk));
        expect(replayed.join('')).toBe(chunks.join('')); continue;
      }
      if (choice === 'guard') {
        let answered = false; void answer.then(() => { answered = true; });
        stdin.write('\u001b[B'); stdin.write('\r'); await settle(80); expect(answered).toBe(false);
      }
      await waitForCard(() => frame, 'Başlayalım');
      if (choice === 'empty') { expect(frame).not.toContain('Projeyi tara'); stdin.write('\u001b'); expect(await answer).toBeNull(); continue; }
      for (let at = 0; at < ['describe', 'scan', 'first'].indexOf(choice); at++) { stdin.write('\u001b[B'); await settle(220); }
      stdin.write('\r');
      if (choice === 'first') { await waitForCard(() => frame, 'İlk işinizi kendiniz yazın'); stdin.write('\r'); await until(() => frame.includes('Enter’dan önce bir iş yazın'), 'empty input refused'); stdin.write('Faturaları özetle'); await until(() => frame.includes('Faturaları özetle'), 'typed first work'); stdin.write('\r'); await settle(200); stdin.write('\r'); }
      const intent = await answer;
      expect(intent).toMatchObject({ destination: 'chat', scopeId: 's', folder: 'orders', intent: choice === 'first' ? 'Faturaları özetle' : t(choice === 'scan' ? 'onboarding.welcome.scanPrompt' : 'onboarding.welcome.describePrompt', {}, 'tr') });
    } finally { stdin.destroy(); stdout.destroy(); }
  }
});

it('A62: a PTY continues to accept input when the first-task card replaces the welcome', async () => {
  // Acceptance walk A3 (E6): on a real terminal the welcome's input wrapper pauses the TTY when it closes; the free-text card that opens next
  // must still read every key (a reader attached in that same tick was never read again, and the terminal froze).
  if (process.platform === 'win32') return;
  const driver = String.raw`
import json, os, pty, select, sys, time, termios
pid, fd = pty.fork()
if pid == 0:
    termios.tcsetwinsize(1, (24, 80))
    os.execvp(sys.argv[1], sys.argv[1:])
out, steps, end = b'', [(b"Let's start", b'\x1b[B'), (b'Briefly', b'\r'), (b'Write your own first task', b'Summarize the invoices'), (b'Summarize the invoices|', b'\r')], time.monotonic() + 15
while time.monotonic() < end:
    if steps and steps[0][0] in out: time.sleep(1.5); os.write(fd, steps.pop(0)[1])
    if select.select([fd], [], [], 0.1)[0]:
        try: chunk = os.read(fd, 65536)
        except OSError: break
        if not chunk: break
        out += chunk
else: os.kill(pid, 9)
os.waitpid(pid, 0)
sys.stdout.write(out.decode('utf8', 'replace'))
`;
  const { execFile } = await import('node:child_process'), { promisify } = await import('node:util'), { resolve } = await import('node:path');
  const { stdout: screen } = await promisify(execFile)('python3', ['-c', driver, process.execPath, resolve('tests/fixtures/welcome-first-task.mjs')],
    { timeout: 20_000, env: { ...process.env, TERM: 'xterm-256color', NO_COLOR: '1' } });
  expect(screen).toContain('{"intent":{'); expect(screen).toContain('"intent":"Summarize the invoices","destination":"chat"');
});
it('A62: onboarding follows the exact scoped billingAxis; subscription/local need no budget and metered API keeps its gate', async () => {
  const { onboardingNeedsBudget } = await import('../../../src/composition/core/setup/internal/onboarding-budget.js');
  const reference = { providerId: 'fixture', providerVersion: 1, modelId: 'model', modelVersion: 1 };
  const base = { schemaVersion: 2, id: 'profile', version: 1, scopeId: 's', reference, bindingDigest: 'a'.repeat(64),
    protocol: { family: 'fixture', version: '1' }, adapter: { id: 'fixture', version: 1, definition: {} },
    allocation: { id: 'allocation', maxCalls: 1, maxInFlight: 1 }, limits: { requestMaxBytes: 100, responseMaxBytes: 200, timeoutMs: 1000 } };
  for (const billingAxis of ['subscription', 'local', 'metered']) {
    const profile = { ...base, billingAxis };
    // Deliberately misleading legacy provider label: the exact profile wins in both directions.
    expect(onboardingNeedsBudget([profile], 's', reference, billingAxis !== 'metered', null)).toBe(billingAxis === 'metered');
    expect(onboardingNeedsBudget([profile], 's', reference, billingAxis !== 'metered', 0)).toBe(billingAxis === 'metered');
    expect(onboardingNeedsBudget([profile], 's', reference, true, 10)).toBe(false);
  }
  expect(onboardingNeedsBudget([{ ...base, scopeId: 'other', billingAxis: 'subscription' }], 's', reference, true, 0)).toBe(true);
  expect(onboardingNeedsBudget([{ ...base, reference: { ...reference, modelVersion: 2 }, billingAxis: 'subscription' }], 's', reference, true, 0)).toBe(true);
  const { billingAxis: _axis, ...v1 } = { ...base, billingAxis: 'subscription', schemaVersion: 1 }; void _axis;
  expect(onboardingNeedsBudget([v1], 's', reference, true, 0)).toBe(true);
});
it('A62: separate welcome shows the conversation return, excludes the step count, and copies no secrets or typed input', async () => {
  const { PassThrough, Writable } = await import('node:stream');
  const { welcomeScreen } = await import('../../../src/surfaces/core/terminal-onboarding/internal/first-task.js');
  const { snapshotKnownSecrets, t } = await import('#platform/index.js');
  // Astra 2834 R1: a body line carrying a credential-shaped value and a known secret (as a Git file name or an error message can).
  const KNOWN = 'known-canary-7f3e9d2a', TOKEN = 'sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', TYPED = 'typed-canary-41c0';
  // eslint-disable-next-line no-control-regex -- the OSC 52 clipboard request is a control sequence.
  const copies = () => [...frame.matchAll(/\u001b\]52;c;([A-Za-z0-9+/=]*)\u0007/gu)].map(match => Buffer.from(match[1]!, 'base64').toString('utf8'));
  let frame = '';
  const stdout = Object.assign(new Writable({ write(chunk, _encoding, done) { frame += String(chunk); done(); } }), { isTTY: true, columns: 160, rows: 60 });
  const stdin = Object.assign(new PassThrough(), { isTTY: true, isRaw: false, setRawMode() { return stdin; }, ref() { return stdin; }, unref() { return stdin; } });
  const signal = new AbortController(), pool = { id: 'work:pool', state: 'ready' } as SetupStage;
  const model = { schemaVersion: 1 as const, steps: [], completed: 0, total: 1,
    snapshot: { ...snapshot, localRun: false, plan: { ...snapshot.plan, stages: [pool] } } };
  const answer = welcomeScreen(model, { locale: 'en', env: { TERM: 'xterm-256color' }, stdin: stdin as never, stdout: stdout as never, signal: signal.signal,
    known: snapshotKnownSecrets([{ name: 'ONBOARDING_FIXTURE', value: KNOWN }]) }, `Saved conversation: use /resume · ${TOKEN} · ${KNOWN}`);
  let decided = false; void answer.then(() => { decided = true; });
  try {
    await until(() => frame.includes('Saved conversation: use /resume'), 'first-task conversation notice');
    expect(frame).toContain("Let's start"); expect(frame).not.toMatch(/Step \d|Ready!/u);
    // Ctrl+Y copies the card through the record projection (no credential shape, no known value) and decides nothing.
    stdin.write('\u0019'); await until(() => copies().length === 1, 'onboarding card copy');
    expect(copies()[0]).toContain('Saved conversation: use /resume'); expect(copies()[0]).toContain('[REDACTED]');
    expect(copies()[0]).toContain(t('onboarding.welcome.describe', {}, 'en'));
    expect(copies()[0]).toContain(t('onboarding.welcome.scan', {}, 'en'));
    expect(copies()[0]).toContain(t('onboarding.welcome.first', {}, 'en'));
    expect(copies()[0]).not.toContain(TOKEN); expect(copies()[0]).not.toContain(KNOWN); expect(copies()[0]).not.toMatch(/sk-ant-|known-canary/u);
    await settle(50); expect(decided).toBe(false);
    await waitForCard(() => frame, "Let's start");
    // The free-text card: what the person types in its input never reaches the copy.
    for (let index = 0; index < 2; index++) { stdin.write('\u001b[B'); await settle(220); }
    stdin.write('\r'); await settle(400); stdin.write(TYPED); await settle(60); stdin.write('\u0019');
    await until(() => copies().length === 2, 'free-text card copy');
    expect(copies()[1]).not.toContain(TYPED); expect(copies()[1]).not.toContain(KNOWN); expect(copies()[1]).not.toContain(TOKEN);
    await settle(50); expect(decided).toBe(false);
    stdin.write('\u001b'); expect(await answer).toBeNull();
  } finally { signal.abort(); await answer; stdin.destroy(); stdout.destroy(); }
});
it('Enter on a choice before the end of a long card shows the rest and answers nothing; a separate later Enter answers', async () => {
  const { PassThrough, Writable } = await import('node:stream'), { askOnboardingQuestion } = await import('../../../src/surfaces/core/terminal-onboarding/internal/question.js');
  let frame = ''; const answers: string[] = [];
  const stdin = Object.assign(new PassThrough(), { isTTY: true, setRawMode: () => stdin, ref: () => stdin, unref: () => stdin });
  const stdout = Object.assign(new Writable({ write(chunk, _encoding, done) { frame += stripVTControlCharacters(String(chunk)); done(); } }), { isTTY: true, columns: 100, rows: 24 });
  const ask = () => askOnboardingQuestion({ title: 'Task', body: Array.from({ length: 20 }, (_, index) => `line ${index + 1}.`), choices: [{ id: 'apply', label: 'Apply' }, { id: 'later', label: 'Later' }], step: 1, total: 1 },
    { locale: 'en', stdin, stdout, env: { TERM: 'xterm' }, agentEnvironment: [] }).then(value => { answers.push(value.id); });
  const answer = ask();
  await until(() => frame.includes('Apply · approval locked'), 'locked choice'); expect(frame).not.toContain('Later · approval locked');
  await settle(700); stdin.write('\r'); // past the card's own opening guard
  await until(() => frame.includes('The rest is now shown'), 'rest shown'); expect(frame).toContain('Nothing was approved: press Enter again.'); expect(frame).toContain('line 20.'); expect(answers).toEqual([]);
  await settle(300); stdin.write('\r'); await settle(90); expect(answers).toEqual([]); stdin.write('\r'); await until(() => frame.includes('Too quick: wait a moment'), 'the early press is answered in words'); expect(answers).toEqual([]);
  await settle(900); stdin.write('\r'); await answer; expect(answers).toEqual(['apply']);
  // The same held Enter reaches the next card: its delayed first repeat and the fast ones after it answer nothing there.
  const following = askOnboardingQuestion({ title: 'Next', body: ['short.'], choices: [{ id: 'go', label: 'Go' }], step: 1, total: 1 }, { locale: 'en', stdin, stdout, env: { TERM: 'xterm' }, agentEnvironment: [] }).then(value => { answers.push(value.id); });
  await settle(560); for (let i = 0; i < 20; i++) { stdin.write('\r'); await settle(30); }
  expect(answers).toEqual(['apply']); await settle(DECISION_REPEAT_MS + 60); stdin.write('\r'); await following; expect(answers).toEqual(['apply', 'go']);
});
