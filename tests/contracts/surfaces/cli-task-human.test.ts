import { unpermittedAsk } from '../support/delivery-ask.js';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { main } from '../../../src/surfaces/index.js';
import { unifiedDiff } from '../../../src/adapters/core/workspace-write/index.js';
import { registerProviderConfig } from '#adapters/index.js';
import { deliveryAskClient, projectResultBrief, queueTicketCommandIds, targetQueueViewSchema } from '#engine/index.js';
import { sha256, ErrorRegistry, clearConfigCache } from '#platform/index.js';
import { CLI_CATALOG } from '#surfaces/core/cli-kit/index.js';
import { deliverTask, queueConsentCard, TASK_ACTION_GROUPS, pickTaskTarget, taskActions, taskCommand, taskMenu } from '#surfaces/core/cli-task/index.js';
import { deliverySummaryFixture } from '../support/delivery-summary-fixture.js';

/**
 * C-TASK (alpha.48, CLI review §task): the `task` family for a person — config language, the control-character marker (J1b D1),
 * `task inspect` in run-inspect order, short run ids, the grouped bare refusal and the TTY menu with its delivery chain.
 */
const ESC = '\u001b', CR = '\r';
const roots: string[] = [];
afterEach(async () => { clearConfigCache(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
async function project(config: Record<string, unknown> = {}) {
  const root = await mkdtemp(join(tmpdir(), 'dn-cli-task-human-')); roots.push(root);
  await mkdir(join(root, '.deckent'), { recursive: true });
  await writeFile(join(root, '.deckent/config.json'), JSON.stringify({ layout: { root: join(root, 'd') }, ...config }));
  return root;
}
async function run(argv: string[], handlers: Record<string, unknown>, root: string, env: Record<string, string> = {}) {
  const out: string[] = [], err: string[] = [];
  const stdout = handlers['stdout'] as { isTTY?: boolean; write?(value: string): unknown } | undefined;
  const code = await main(argv, { root, env: { HOME: join(root, 'h'), USERPROFILE: join(root, 'h'), NO_COLOR: '1', ...env }, initialize() {},
    stderr: { write(value: string) { err.push(value); } }, ...handlers,
    stdout: { ...stdout, write(value: string) { out.push(value); return stdout?.write?.(value); } } } as never);
  return { code, text: out.join(''), err: err.join('') };
}

const file = (text: string) => ({ mode: '100644', text, digest: 'a'.repeat(64) });
const patchResult = (after: string, before = 'ok();\nold();\n') => ({ schemaVersion: 1, receipt: {}, application: 'not-applied',
  scope: { schemaVersion: 1, matcher: 1, mode: 'warn', status: 'unscoped' }, patch: { changes: [{ path: 'src/a.ts', before: file(before), after: file(after) }] } });
const patchArgs = ['task', 'patch-preview', '--scope', 's', '--run', 'r', '--task', 't', '--attempt', 'a', '--generation', '1', '--layout-revision', 'l'];
const marker = '\\ control characters in the line above were neutralised (shown, not executed)';

it('J1b D1: a diff line whose control characters were neutralised is marked with a unified-diff meta line (EN and TR)', async () => {
  const root = await project();
  // The F1 payload: a backdoor line hidden by CR + erase-line, and SGR 8 (concealed text).
  const hostile = `ok();\nbackdoor();${CR}${ESC}[2K+// formatting only\nsecret()${ESC}[8mhidden${ESC}[0m\n`;
  const handlers = { async previewWorkspacePatch() { return patchResult(hostile); }, renderUnifiedDiff: unifiedDiff };
  const { code, text } = await run([...patchArgs, '--diff'], handlers, root);
  expect(code).toBe(0);
  expect(text.includes(ESC)).toBe(false);
  // The hidden line stays readable with its marker, and the marker follows each neutralised line (never a ' ', '+' or '-' line).
  expect(text).toContain(`+backdoor();\n++// formatting only\n${marker}`);
  expect(text).toContain(`+secret()hidden\n${marker}`);
  expect(text.split('\n').filter(line => line === marker)).toHaveLength(2);
  const tr = await run([...patchArgs, '--diff', '--lang', 'tr'], handlers, root);
  expect(tr.text).toContain('+secret()hidden\n\\ üstteki satırdaki kontrol karakterleri etkisizleştirildi (gösterildi, çalıştırılmadı)');
});

it('J1b D1: no marker for a clean diff, a CRLF file, --stat or --json', async () => {
  const root = await project();
  for (const after of ['ok();\nnew();\n', 'ok();\r\nnew();\r\n']) {
    const before = after.includes('\r') ? 'ok();\r\nold();\r\n' : 'ok();\nold();\n';
    const handlers = { async previewWorkspacePatch() { return patchResult(after, before); }, renderUnifiedDiff: unifiedDiff };
    const { code, text } = await run(patchArgs, handlers, root);
    expect(code).toBe(0); expect(text).toContain('+new();'); expect(text).not.toContain('neutralised');
  }
  const hostile = { async previewWorkspacePatch() { return patchResult(`x${ESC}[2Ky\n`); }, renderUnifiedDiff: unifiedDiff };
  expect((await run([...patchArgs, '--stat'], hostile, root)).text).not.toContain('neutralised');
  expect(JSON.parse((await run([...patchArgs, '--json'], hostile, root)).text)).toEqual(patchResult(`x${ESC}[2Ky\n`));
});

it('transcript and patch-preview follow the host-resolved language (config language), format unchanged; --lang still wins', async () => {
  const root = await project();
  const handlers = { async previewWorkspacePatch() { return patchResult('ok();\nnew();\n'); }, renderUnifiedDiff: unifiedDiff, locale: 'tr' };
  const tr = await run([...patchArgs, '--stat'], handlers, root);
  expect(tr.code).toBe(0);
  expect(tr.text).toContain('src/a.ts | +1 -1');
  expect(tr.text).toContain('Kapsam:');
  expect(tr.text).not.toContain('Scope:');
  expect((await run([...patchArgs, '--stat', '--lang', 'en'], handlers, root)).text).toContain('Scope:');
  const transcript = { locale: 'tr', async inspectWorkerTranscript() { return { schemaVersion: 1, sealed: false, summary: null }; } };
  const args = ['task', 'transcript', '--scope', 's', '--run', 'r', '--task', 't', '--attempt', 'a', '--generation', '1', '--layout-revision', 'l'];
  expect((await run(args, transcript, root)).text).toContain('Bu deneme için mühürlenmiş işçi olayı yok.');
  expect((await run([...args, '--lang', 'en'], transcript, root)).text).toContain('No sealed worker events for this attempt.');
});

const LONG = 'a'.repeat(64), OTHER = 'b'.repeat(64);
const view = (tasks: readonly Record<string, unknown>[], extra: Record<string, unknown> = {}) => ({ schemaVersion: 3, state: { kind: 'terminal', outcome: 'succeeded' }, runId: LONG,
  scopeId: 's', layoutRevision: 'l', registryRevision: 'reg', revision: 7, cancellationRequested: false,
  criteria: [{ id: 'exit', version: 1, description: 'exits 0', evaluator: { id: 'process-exit', version: 1 }, fingerprint: 'c'.repeat(64) }],
  tasks: tasks.map(task => ({ id: 't', kind: 'coding', dependencies: [], acceptanceCriteria: ['exit'], profile: { id: 'coding', version: 1 }, phase: 'accepted',
    unresolvedEffects: false, ...task })), ...extra });
const acceptance = { workClass: null, policyRevision: null, profileVersion: null, evaluationId: null, criteria: [], outcome: 'accepted', score: null, ceilingReasons: [] };
const exclusions = (count: number) => ({ count, entries: Array.from({ length: count }, (_, index) => ({ path: index === 0 ? '.npmrc' : `pkg/file-${index}.js`,
  rule: index === 0 ? '.npmrc' : 'node_modules/**', by: index === 0 ? 'acknowledgedDenyPaths:.npmrc' : 'dependencyTree:node_modules' })) });

it('task inspect: request → result → what the acceptance rests on → delivery; metadata and a long secret-gate list only with --verbose', async () => {
  const root = await project();
  const task = { acceptance, configExclusions: exclusions(64), taskBrief: { schemaVersion: 1, task: 'Add the file', scopePaths: null, acceptance: null, criteria: [], profile: null,
    model: null, effort: null, contextRefs: [] }, resultBrief: { schemaVersion: 1, attemptId: 'att', claimLabel: 'CLAIM', report: null, evaluation: { verdict: 'accepted' },
    runDelivery: null, openIssues: null, deliveryOutlook: 'awaiting-delivery' } };
  const result = { schemaVersion: 1, layout: {}, run: view([task]), models: [] };
  let asked = '';
  const inspectRun = async (_root: string, query: { runId: string }) => { asked = query.runId; return result; };
  const args = ['task', 'inspect', '--scope', 's', '--run', LONG, '--task', 't'];
  const reason = { code: 'waiting-resource-slot', stopped: false, loginCommand: '' };
  const pending = { inspectRun: async () => ({ ...result, run: { ...view([{ phase: 'pending' }]), pool: { waiting: [{ taskId: 't', reason }] } } }) };
  expect((await run(args, pending, root)).text).toContain('waiting for a resource slot');
  reason.stopped = true;
  reason.loginCommand = "deckent models login --connection codex --config-dir '/some login'";
  expect((await run(args, pending, root)).text).toContain(reason.loginCommand);
  expect(JSON.parse((await run([...args, '--json'], pending, root)).text).waiting).toBe('waiting-resource-slot');
  const plain = await run(args, { inspectRun }, root);
  expect(plain.code).toBe(0);
  const lines = plain.text.split('\n');
  const at = (part: string) => lines.findIndex(line => line.includes(part));
  expect(at('Add the file')).toBeGreaterThan(0);
  expect(at('accepted on: exit code · content not independently verified')).toBeGreaterThan(at('Add the file'));
  expect(at('awaiting delivery')).toBeGreaterThan(at('accepted on:'));
  expect(plain.text).toContain('Secret gate: 64 path(s) passed by an exception, 1 of them from the deny list: .npmrc (every path: --verbose).');
  expect(plain.text).not.toContain('pkg/file-1.js');
  expect(plain.text).not.toMatch(/class unknown|criteria unknown/i);
  const verbose = await run([...args, '--verbose'], { inspectRun }, root);
  expect(verbose.text).toContain('pkg/file-63.js'); expect(verbose.text).toMatch(/unknown/);
  expect(asked).toBe(LONG);
  expect(JSON.parse((await run([...args, '--json'], { inspectRun }, root)).text)).toEqual({ schemaVersion: 1, runId: LONG, task: result.run.tasks[0], models: [] });
  // --verbose belongs to inspect only.
  expect((await run([...patchArgs, '--verbose'], { inspectRun }, root)).code).toBe(2);
});

it('short run ids: a unique prefix resolves (git-like), an ambiguous one refuses before any read, a full or unknown id passes unchanged', async () => {
  const root = await project();
  const ids = [LONG, `${'a'.repeat(4)}f${'0'.repeat(59)}`, OTHER];
  const seen: string[] = [];
  const handlers = { async inspectSurfaceRunIds() { return ids; }, async inspectRun(_root: string, query: { runId: string }) { seen.push(query.runId); return { schemaVersion: 1, layout: {}, run: view([{}]) }; } };
  expect((await run(['task', 'inspect', '--scope', 's', '--run', 'bbbb', '--task', 't'], handlers, root)).code).toBe(0);
  expect(seen).toEqual([OTHER]);
  const ambiguous = await run(['task', 'inspect', '--scope', 's', '--run', 'aaaa', '--task', 't', '--json'], handlers, root);
  expect(ambiguous.code).toBe(2); expect(JSON.parse(ambiguous.err)).toMatchObject({ code: 'CLI_ID_AMBIGUOUS' }); expect(seen).toEqual([OTHER]);
  // The AI path's full id, and an older Run outside the listed page, reach the application exactly as typed.
  const older = 'c'.repeat(64);
  expect((await run(['task', 'inspect', '--scope', 's', '--run', LONG, '--task', 't'], handlers, root)).code).toBe(0);
  expect((await run(['task', 'inspect', '--scope', 's', '--run', older, '--task', 't'], handlers, root)).code).toBe(0);
  expect(seen).toEqual([OTHER, LONG, older]);
  // On a person's terminal, a typed prefix without --task resolves before the pick: the pick and the view read the full id.
  seen.length = 0;
  const tty = { stdin: { isTTY: true, setRawMode() {} }, stdout: { isTTY: true, write() {} } };
  expect((await run(['task', 'inspect', '--scope', 's', '--run', 'bbbb'], { ...handlers, ...tty }, root)).code).toBe(0);
  expect(seen).toEqual([OTHER, OTHER]);
});

it('the TTY pick: read scope rule (configured default named), Run card from the /runs ids with short ids, single task taken, cancel reads nothing more', async () => {
  registerProviderConfig(); // the host registers the `terminal` section at ingress (composeCore) before any config read
  const root = await project({ terminal: { scopeId: 's' } });
  const reads: string[] = [], printed: string[] = [];
  const context = { async inspectSurfaceRunIds(_r: string, scopeId: string) { reads.push(`ids:${scopeId}`); return [LONG, OTHER]; },
    async inspectRun(_r: string, query: { runId: string }) { reads.push(`run:${query.runId.slice(0, 4)}`); return { schemaVersion: 1, layout: {}, run: view([{ taskBrief: { schemaVersion: 1,
      task: `Do ${query.runId.slice(0, 1)}`, scopePaths: null, acceptance: null, criteria: [], profile: null, model: null, effort: null, contextRefs: [] } }], { runId: query.runId }) }; } };
  const picked = scripted([OTHER]);
  expect(await pickTaskTarget(context as never, ioFor(picked.ask, printed, { root, options: { env: { HOME: join(root, 'h') } } }) as never, {}))
    .toEqual({ scopeId: 's', runId: OTHER, taskId: 't' });
  expect(printed.join('\n')).toMatch(/s.*default/i);
  expect(picked.cards).toHaveLength(1);
  expect(picked.cards[0]!.options.map(option => option.label)).toEqual(['aaaaaaaa · 1/1 tasks accepted · Do a', 'bbbbbbbb · 1/1 tasks accepted · Do b']);
  expect(reads).toEqual(['ids:s', 'run:aaaa', 'run:bbbb']);
  reads.length = 0;
  const cancelled = scripted([null]);
  expect(await pickTaskTarget(context as never, ioFor(cancelled.ask, printed, { root, options: { env: { HOME: join(root, 'h') } } }) as never, {})).toBeNull();
  expect(reads).toEqual(['ids:s', 'run:aaaa', 'run:bbbb']);
});

it('the Run card says when it leaves older Runs out and how to open one, and says nothing about a whole list', async () => {
  registerProviderConfig();
  const root = await project({ terminal: { scopeId: 's' }, inspection: { workers: { maxEntries: 30 } } });
  const print = async (count: number, locale: 'en' | 'tr') => {
    const printed: string[] = [], context = { inspectSurfaceRunIds: async () => Array.from({ length: count }, (_, index) => `job-${index}`),
      inspectRun: async (_r: string, query: { runId: string }) => ({ schemaVersion: 1, layout: {}, run: view([{}], { runId: query.runId }) }) };
    await pickTaskTarget(context as never, { ...ioFor(scripted([null]).ask, printed, { root, options: { env: { HOME: join(root, 'h') } } }), locale } as never, {});
    return printed.join('\n');
  };
  expect(await print(21, 'en')).toContain('Only the newest 20 Runs are listed. Open an older one by its id: deckent task --scope s --run <id>');
  expect(await print(21, 'tr')).toContain('Yalnız en yeni 20 iş listelenir. Daha eskisini kimliğiyle açın: deckent task --scope s --run <kimlik>');
  expect(await print(20, 'en')).not.toContain('Only the newest');
});

it('bare `deckent task` off a person terminal (pipe, agent, --json) is never asked: the four groups and the missing argument, exit-2 code', async () => {
  const root = await project();
  const delivery = ['task', 'deliver', '--run', LONG];
  const forbidden = vi.fn();
  const handlers = { inspectRun: forbidden, prepareWorkspaceIntegration: forbidden };
  expect.soft(JSON.parse((await run([...delivery, '--json'], handlers, root)).err)).toMatchObject({ code: 'DELIVERY_INTERACTIVE_REQUIRED' });
  for (const args of [['task', 'deliver'], [...delivery, '--yes'], [...delivery, '--run', OTHER], [...delivery, '--no-color', '--no-color']]) {
    expect.soft((await run(args, handlers, root)).code).toBe(2);
  }
  expect(forbidden).not.toHaveBeenCalled();
  const tty = { isTTY: true, setRawMode() {}, on() {}, off() {} };
  const contexts = [{ env: { NO_COLOR: '1' } }, { env: { NO_COLOR: '1', CLAUDECODE: '1' }, stdin: tty, stdout: { isTTY: true, write() {} } }];
  for (const [index, context] of contexts.entries()) {
    const error = await taskCommand(index ? ['task'] : ['task', '--json'], context as never).then(() => null, (value: unknown) => value as { code: string; message: string });
    expect(error?.code).toBe('CLI_ARGUMENT_MISSING');
    expect(error?.message).toContain('Missing argument: <action>.');
    expect(error?.message).toContain('Inspect: inspect | transcript | patch-preview | integration-inspect');
    expect(error?.message).toContain('Queue: integration-queue-enqueue');
  }
  const tr = await taskCommand(['task', '--lang', 'tr'], { env: {} } as never).then(() => null, (value: unknown) => value as { message: string });
  expect(tr?.message).toContain('Yürüt ve değerlendir: execute | evaluate | accept | reject');
  // Help = behaviour: the groups name exactly the catalog's task actions.
  const spec = CLI_CATALOG.find(command => command.name === 'task')!;
  expect(Object.values(TASK_ACTION_GROUPS).flat().sort()).toEqual((spec.children ?? []).filter(child => !('planned' in child)).map(child => child.name).sort());
});

type Card = { title: string; body?: readonly string[]; options: readonly { id: string; label: string }[] };
function scripted(answers: readonly (string | null)[]) {
  const cards: Card[] = [];
  return { cards, ask: async (card: Card) => { cards.push(card); if (cards.length > answers.length) throw new Error(`unexpected card ${card.title}`); return answers[cards.length - 1]!; } };
}
const brief = (outlook: string) => ({ schemaVersion: 1, attemptId: 'att', claimLabel: 'CLAIM', report: null, evaluation: { verdict: 'accepted' }, runDelivery: null, openIssues: null, deliveryOutlook: outlook });
const ioFor = (ask: (card: Card) => Promise<string | null>, printed: string[], extra: Record<string, unknown> = {}) => ({ locale: 'en' as const, ask: ask as never,
  print: (text: string) => { printed.push(text); }, root: '/fixture', options: { env: {} }, show: async () => undefined, ...extra });

it('the menu offers only the actions valid for the task state', () => {
  const decision = { reason: 'evaluation-uncertain', deadline: 1, since: 0 };
  const cases: [Record<string, unknown>, Record<string, unknown>, string[]][] = [
    [{ phase: 'pending' }, {}, ['inspect']],
    [{ phase: 'active', resultBrief: brief('none') }, { state: { kind: 'running' } }, ['inspect', 'transcript']],
    [{ phase: 'awaiting-decision', decision, resultBrief: brief('none') }, { state: { kind: 'running' } }, ['inspect', 'transcript', 'diff', 'accept', 'reject']],
    [{ phase: 'awaiting-decision', decision: { ...decision, reason: 'needs-input' }, resultBrief: brief('none') }, { state: { kind: 'running' } }, ['inspect', 'transcript', 'diff', 'reject']],
    [{ phase: 'awaiting-decision', decision, unresolvedEffects: true, resultBrief: brief('none') }, { state: { kind: 'running' } }, ['inspect', 'transcript', 'diff']],
    [{ phase: 'accepted', resultBrief: brief('awaiting-delivery') }, {}, ['inspect', 'transcript', 'diff', 'deliver']],
    [{ phase: 'accepted', resultBrief: brief('none') }, {}, ['inspect', 'transcript', 'diff']],
    [{ phase: 'skipped' }, {}, ['inspect']],
  ];
  for (const [task, run, expected] of cases) {
    const runView = view([task], run) as never;
    expect(taskActions(runView, (runView as { tasks: never[] }).tasks[0]!, true)).toEqual(expected);
  }
  // Without the delivery port (no verified-terminal composition) delivery is not offered.
  const accepted = view([{ phase: 'accepted', resultBrief: brief('awaiting-delivery') }]) as never;
  expect(taskActions(accepted, (accepted as { tasks: never[] }).tasks[0]!, false)).not.toContain('deliver');
});

it('accept: the revision is read before the card; declining writes nothing; a stale revision is refused, read again and asked again', async () => {
  const decision = { reason: 'evaluation-uncertain', deadline: 1, since: 0 };
  let revision = 7; const writes: { expectedRevision: number; action: string; commandId: string }[] = [];
  const context = { async inspectRun() { return { schemaVersion: 1, layout: {}, run: view([{ phase: 'awaiting-decision', decision, resultBrief: brief('none') }], { state: { kind: 'running' }, revision }) }; },
    async applyRunLifecycle(_root: string, command: { expectedRevision: number; action: string; commandId: string }) {
      writes.push(command);
      if (writes.length === 1) { revision = 8; throw Object.assign(new Error('stale'), { code: 'RUN_STORE_CONFLICT' }); }
      return { schemaVersion: 1, layout: {}, lifecycle: { schemaVersion: 1, commandId: command.commandId, run: view([{ phase: 'accepted', acceptedEvidence: 'model-unverified' }]) } };
    } };
  const target = { scopeId: 's', runId: LONG, taskId: 't' };
  // Declined: no write.
  const declined = scripted(['accept', 'no', 'exit']), printed: string[] = [];
  expect.soft(await taskMenu(context as never, ioFor(declined.ask, printed) as never, target)).toBe(1);
  expect(writes).toEqual([]); expect(printed).toContain('Nothing was changed.');
  // Stale, then re-read and confirmed again on the current revision.
  const accepted = scripted(['accept', 'yes', 'yes', 'exit']);
  expect((await taskMenu(context as never, ioFor(accepted.ask, printed) as never, target)) ?? 0).toBe(0);
  expect(writes.map(write => [write.action, write.expectedRevision])).toEqual([['accept', 7], ['accept', 8]]);
  expect(writes[0]!.commandId).not.toBe(writes[1]!.commandId);
  expect(accepted.cards[2]!.body).toContain('The Run changed meanwhile; this card shows its current state.');
  expect(printed.some(line => /not independently verified|unverified/i.test(line))).toBe(true);
  const human = await import('#surfaces/core/cli-human/index.js');
  const ask = vi.spyOn(human, 'askCliCard').mockResolvedValueOnce('reject').mockResolvedValueOnce('no').mockResolvedValueOnce('exit');
  try {
    const root = await project(), result = await run(['task', '--scope', 's', '--run', LONG, '--task', 't'], {
      ...context, stdin: { isTTY: true }, stdout: { isTTY: true, write() { return true; } },
    }, root);
    expect(writes).toHaveLength(2);
    expect(result.code).toBe(1);
  } finally { ask.mockRestore(); }
  // Owner 266 (rows 3, 10): an unconfirmed worker check. The menu shows the retained patch before every question, names why it waits and who
  // alone can accept, and binds the attempt it showed; the result says the person accepted, the check stayed unconfirmed, and the model evidence.
  const unknown = { reason: 'worker-check-unknown', deadline: 1, since: 0 }, shown: string[] = [], bound: { attemptId?: string }[] = [], publicCalls: object[] = [];
  const unchecked = { async inspectRun() { return { schemaVersion: 1, layout: {}, run: view([{ phase: 'awaiting-decision', decision: unknown, resultBrief: brief('none') }], { state: { kind: 'running' }, revision: 9 }) }; },
    async applyPersonRunLifecycle(_root: string, command: { attemptId?: string; commandId: string }, _options: object, seen: object) { bound.push({ ...command, seen });
      return { schemaVersion: 1, layout: {}, lifecycle: { schemaVersion: 1, commandId: command.commandId, run: view([{ phase: 'accepted', acceptedEvidence: 'verified', acceptedCause: 'worker-check-unknown' }]) } }; },
    // Lead 4065-1: the public entry, like the service, refuses the accept of an unconfirmed check; only the shown-and-answered branch takes the person entry.
    async applyRunLifecycle(_root: string, command: { commandId: string }) { publicCalls.push(command); throw ErrorRegistry.createError('TASK_ACCEPT_PERSON_REQUIRED'); } };
  const person = scripted(['accept', 'yes', 'exit']), said: string[] = [];
  // Lead 4069-1: the accept carries what the patch view showed (target binding, patch digest, its attempt); a view that showed none sends nothing.
  const view266 = (seen?: object) => async (action: string) => { shown.push(`${action}@${person.cards.length}`); return seen; };
  await taskMenu(unchecked as never, ioFor(person.ask, said, { show: view266({ binding: 'target', patch: 'digest', attemptId: 'att' }) }) as never, target);
  expect(shown).toEqual(['patch-preview@1']); expect(bound).toMatchObject([{ attemptId: 'att', action: 'accept', expectedRevision: 9, seen: { binding: 'target', patch: 'digest' } }]);
  // L204: a reject counts against the task's agent, so its card says so and names the way out when the environment stopped the check.
  for (const [locale, counts, close] of [['en', 'counts against the agent auditor', 'close the Run instead'], ['tr', 'auditor ajanının', 'işi kapatın']] as const) for (const parked of [true, false]) {
    const card = scripted(['reject', 'no', 'exit']), agent = { agentId: 'auditor', revision: 1, workClass: 'business', standing: 'candidate', skills: [] };
    await taskMenu({ ...unchecked, async inspectRun() { return { schemaVersion: 1, layout: {}, run: view([{ phase: 'awaiting-decision', decision: unknown, resultBrief: brief('none'), agent }], { state: { kind: parked ? 'parked' : 'running' }, revision: 9 }) }; } } as never, { ...ioFor(card.ask, []), locale } as never, target);
    const text = card.cards[1]!.body!.join('\n'); expect(text).toContain(counts);
    if (parked) { expect(text).toContain(close); expect(text).toContain(`deckent run close --scope s --id ${LONG}`); } else expect(text).not.toContain('deckent run close');
  }
  const unseen = scripted(['accept', 'yes', 'exit']);
  await expect(taskMenu(unchecked as never, ioFor(unseen.ask, [], { show: view266() }) as never, target)).rejects.toMatchObject({ code: 'TASK_ACCEPT_PERSON_REQUIRED' }); expect(bound).toHaveLength(1);
  expect(person.cards[1]!.body).toEqual(expect.arrayContaining(['The worker could not confirm its acceptance check. Above is the retained patch of attempt att; accept only if it is the work you asked for.',
    'Only you can accept this, at this terminal: no AI, script, policy or card can. If you reject it or let it expire, the task fails and nothing is retried.']));
  expect(said).toContain('Accepted by you; the worker could not confirm its check; model evidence verified · your accept: declared, not verified');
  // With no retained patch to show (the same authorized read answers PATCH_UNAVAILABLE) the menu does not offer accept: it says why and names the
  // next steps, reject here or closing the Run (EN/TR). Lead 4065-4: any other read failure withholds accept too, with its own reason; the other
  // actions stay.
  const attempt = { scopeId: 's', runId: LONG, taskId: 't', attemptId: 'att', layoutRevision: 'l', generation: 1 };
  const gone = (code: string) => ({ ...unchecked, async inspectInventory() { return { page: { entries: [{ identity: attempt }], nextAfter: null } }; },
    async previewWorkspacePatch() { throw Object.assign(new Error(code), { code }); } });
  for (const [locale, line] of [['en', `The worker could not confirm its check, and there is no retained patch of attempt att to show, so this task cannot be accepted. Next: reject it here, or close the Run with \`deckent run close --scope s --id ${LONG}\`.`],
    ['tr', `İşçi kontrolünü doğrulayamadı ve att denemesinin gösterilecek saklı yaması yok, bu yüzden bu görev kabul edilemez. Sonraki adım: burada reddedin ya da işi \`deckent run close --scope s --id ${LONG}\` ile kapatın.`]] as const) {
    const left = scripted(['exit']);
    await taskMenu(gone('PATCH_UNAVAILABLE') as never, ioFor(left.ask, [], { locale }) as never, target);
    expect(left.cards[0]!.options.map(option => option.id)).toEqual(['inspect', 'transcript', 'diff', 'reject', 'exit']); expect(left.cards[0]!.body).toContain(line);
  }
  for (const code of ['PATCH_CORRUPT', 'POLICY_DENIED']) {
    const left = scripted(['exit']), broken = { ...gone(code), async previewWorkspacePatch() { throw ErrorRegistry.createError(code); } };
    await taskMenu(broken as never, ioFor(left.ask, []) as never, target);
    expect(left.cards[0]!.options.map(option => option.id)).toEqual(['inspect', 'transcript', 'diff', 'reject', 'exit']);
    expect(left.cards[0]!.body).toContain(`The retained patch of attempt att could not be read (${code}: ${ErrorRegistry.get(code, 'en', {})!.message}), so this task cannot be accepted. Next: reject it here, or close the Run with \`deckent run close --scope s --id ${LONG}\`.`);
  }
  // `deckent task accept`: a pipe or agent is refused before any write; at a terminal the bound attempt's patch is printed in the same command, then
  // the person is asked; a different --attempt is stale before anything is shown; declining writes nothing.
  const root = await project(), identity = { scopeId: 's', runId: LONG, taskId: 't', attemptId: 'att', layoutRevision: 'l', generation: 1 };
  const read = patchResult('ok();\nnew();\n'), shownRead = { ...read, receipt: { digest: 'd'.repeat(64) }, binding: 'target', patch: { ...read.patch, identity } };
  const cli = { ...unchecked, async inspectInventory() { return { page: { entries: [{ identity }], nextAfter: null } }; }, async previewWorkspacePatch() { return shownRead; }, renderUnifiedDiff: unifiedDiff };
  const accept = ['task', 'accept', '--scope', 's', '--run', LONG, '--task', 't', '--command-id', 'c', '--expected-revision', '9'];
  const piped = await run([...accept, '--json'], cli, root);
  expect(JSON.parse(piped.err)).toMatchObject({ code: 'TASK_ACCEPT_PERSON_REQUIRED' }); expect(bound).toHaveLength(1);
  const tty = { stdin: { isTTY: true }, stdout: { isTTY: true, write(value: string) { out.push(value); return true; } } }, out: string[] = [];
  const confirm = vi.spyOn(human, 'askCliCard').mockResolvedValueOnce('no').mockResolvedValueOnce('yes');
  try {
    expect((await run([...accept, '--attempt', 'older'], { ...cli, ...tty }, root)).err).toContain('RUN_DECISION_ATTEMPT_STALE'); expect(out).toEqual([]);
    // Lead 4061-3: an --expected-revision other than the Run just read stops before anything is shown; the write binds the revision shown.
    expect((await run([...accept.slice(0, -1), '8'], { ...cli, ...tty }, root)).err).toContain('RUN_STORE_CONFLICT'); expect(out).toEqual([]); expect(bound).toHaveLength(1);
    expect((await run(accept, { ...cli, ...tty }, root)).code).toBe(1); expect(bound).toHaveLength(1);
    expect(out.join('')).toContain('src/a.ts | +1 -1'); expect(confirm.mock.calls[0]![0]).toMatchObject({ body: expect.arrayContaining([expect.stringContaining('attempt att')]) });
    out.length = 0; expect((await run([...accept, '--patch', '--lang', 'tr'], { ...cli, ...tty }, root)).code).toBe(0);
    expect(out.join('')).toContain('+new();'); expect(bound.at(-1)).toMatchObject({ attemptId: 'att', commandId: 'c', expectedRevision: 9, seen: { binding: 'target', patch: 'd'.repeat(64) } });
    expect(out.join('')).toContain('Sizin kabulünüz; işçi kontrolünü doğrulayamadı; model kanıtı doğrulandı · kabulünüz: beyan, doğrulanmadı');
    // Lead 4081: the same arguments repeated once the decision is gone take the public entry with no attempt (the ledger returns the first
    // receipt for it); an explicit other --attempt is sent as given (and conflicts there). Nothing is shown or asked.
    const replays: object[] = [], done = { ...cli, async inspectRun() { return { schemaVersion: 1, layout: {}, run: view([{ phase: 'accepted', acceptedEvidence: 'verified', acceptedCause: 'worker-check-unknown' }], { revision: 10 }) }; },
      async applyRunLifecycle(_root: string, command: { commandId: string }) { replays.push(command); return { schemaVersion: 1, layout: {}, lifecycle: { schemaVersion: 1, commandId: command.commandId, run: view([{ phase: 'accepted', acceptedEvidence: 'verified', acceptedCause: 'worker-check-unknown' }], { revision: 10 }) } }; } };
    out.length = 0; const before = confirm.mock.calls.length;
    expect((await run([...accept, '--patch', '--lang', 'tr'], { ...done, ...tty }, root)).code).toBe(0); await run([...accept, '--attempt', 'other'], { ...done, ...tty }, root);
    expect(replays).toEqual([expect.not.objectContaining({ attemptId: expect.anything() }), expect.objectContaining({ attemptId: 'other' })]);
    expect(replays[0]).toMatchObject({ commandId: 'c', action: 'accept', expectedRevision: 9 }); expect(bound).toHaveLength(2); expect(confirm.mock.calls.length).toBe(before); expect(out.join('')).not.toContain('+new();');
    // Lead 4065-1: a first read that showed an ordinary decision takes the public entry; an unconfirmed check that appeared before the write is
    // refused there, nothing shown, nothing asked, nothing written by the person entry.
    const ordinary = { ...cli, async inspectRun() { return { schemaVersion: 1, layout: {}, run: view([{ phase: 'awaiting-decision', decision: { ...unknown, reason: 'evaluation-unknown' }, resultBrief: brief('none') }], { state: { kind: 'running' }, revision: 9 }) }; } };
    out.length = 0; const asked = confirm.mock.calls.length;
    expect((await run(accept, { ...ordinary, ...tty }, root)).err).toContain('TASK_ACCEPT_PERSON_REQUIRED');
    expect(publicCalls).toHaveLength(1); expect(bound).toHaveLength(2); expect(out).toEqual([]); expect(confirm.mock.calls.length).toBe(asked);
  } finally { confirm.mockRestore(); }
});

function fakePort(log: string[], options: { queue?: { state?: string; outcome?: string; item?: 'settled' | 'refused' | 'unknown' }; targets?: string[]; permissionTarget?: string;
  verification?: { required: boolean; kind: string }; needsApproval?: true; verificationRuns?: { runId: string; taskId: string }[]; capped?: number; summary?: boolean; workingTree?: boolean; drift?: boolean; lastReadFails?: boolean } = {}) {
  const deliverView = { operation: 'deliver-integration', scopeId: 's', runId: LONG, taskId: 't', commandId: 'd', title: 'Add the file', resource: 'refs/deckent/delivery/x',
    from: 'base', to: 'cand', files: ['src/a.ts'], added: 1, removed: 0 };
  const preview = { target: { key: 'k', scopeId: 's', runId: LONG, taskId: 't', title: 'Add the file' }, identity: { scopeId: 's', runId: LONG, taskId: 't', attemptId: 'att', generation: 1, layoutRevision: 'l' }, diffs: [{ path: 'src/a.ts', lines: ['+first preview'], hidden: 0, unavailable: null }], files: [{ path: 'src/a.ts', added: 1, removed: 0 }], added: 1, removed: 0,
    source: 'src', base: 'base', proposal: 'p', outOfScope: [], permissionTarget: options.permissionTarget, adoptionTargets: options.targets ?? [], verification: options.verification ?? null, ...(options.queue ? { queueTarget: 'refs/heads/main' } : {}),
    ...(options.summary ? { summary: deliverySummaryFixture() } : {}), ...(options.workingTree ? { workingTree: true as const } : {}) };
  const refuse = (said: string) => Object.assign(new Error(said), { code: said === 'no' ? 'DELIVERY_CONFIRMATION_DECLINED' : 'DELIVERY_CONFIRMATION_UNANSWERED' });
  return {
    async assertAvailable() {},
    async preview() { log.push('preview'); return preview; },
    ...(options.permissionTarget ? {
      async allowTarget(ref: string, scope: string, ask: (changesDefault: boolean) => Promise<boolean>) {
        if (!await ask(true)) return { status: 'declined' };
        log.push('allowed:' + scope + ':' + ref); return { status: 'allowed' };
      },
      async previewDelivered() { return { ...preview, adoptionTargets: [options.permissionTarget] }; },
    } : {}),
    ask: unpermittedAsk,
    async deliver(p: unknown, ids: { delivery: string }, answer: (view: unknown) => Promise<string>) {
      expect(p).toMatchObject(preview);
      const said = await answer({ ...deliverView, commandId: ids.delivery, from: options.drift ? 'new-base' : 'base' }); if (said !== 'yes') throw refuse(said);
      log.push('delivered'); return { ref: deliverView.resource, commit: 'c0ffee'.repeat(7).slice(0, 40), commandId: 'cli-delivery' };
    },
    async adopt(_p: unknown, _d: unknown, targetRef: string, commandId: string, answer: (view: unknown) => Promise<string>, _run?: string, send?: { kind?: string }) {
      if (send) log.push(`adopt-kind:${send.kind}`);
      const said = await answer({ ...deliverView, operation: 'adopt-integration', resource: targetRef }); if (said !== 'yes') throw refuse(said);
      log.push(`adopted:${targetRef}`); return { targetRef, fromCommit: 'a'.repeat(40), toCommit: 'b'.repeat(40), commandId, verifiedBy: null };
    },
    async verificationRuns() { log.push('verification-runs'); return { kind: options.verification?.kind ?? 'verify', runs: options.verificationRuns ?? [], ...(options.needsApproval ? { templateInput: 'missing' } : {}), ...(options.capped ? { capped: options.capped } : {}) }; },
    ...(options.queue ? { queue: {
      async prepareCurrent(_t: unknown, commandId: string) { log.push('enqueued'); return { commandId, state: options.queue?.state ?? 'awaiting-confirmation', target: { kind: 'git-ref', id: 'refs/heads/main' },
        display: { labelKey: 'queue.git.target', basisKey: 'queue.git.basis', versionKey: 'queue.git.version', prepareActionKey: 'queue.next.prepare-current' }, basis: null,
        position: 1, outcome: options.queue?.outcome ?? null, reason: null, responsibility: 'human', nextAction: 'confirm-batch' }; },
      async reattempt() { return false; }, async inspect() { if (options.lastReadFails) throw Object.assign(new Error('offline'), { code: 'RUNTIME_SERVICE_TRANSPORT' }); return null; },
      async confirm(_s: string, commandId: string, ask: (view: unknown, summaries: readonly unknown[]) => Promise<string>) { const said = await ask({ operation: 'publish', target: { kind: 'git-ref', id: 'refs/heads/main' }, display: { labelKey: 'queue.git.target' }, digest: 'd'.repeat(64),
        expiresAt: 0, items: [] }, options.summary ? [deliverySummaryFixture()] : []); if (said !== 'yes') throw refuse(said); log.push('confirmed');
        const state = options.queue?.item;
        return { settledPrefix: state === 'settled' ? 1 : 0, items: state ? [{ commandId, state, published: state === 'settled' }] : [] }; },
      ...(options.summary ? { async summary() { return deliverySummaryFixture(); } } : {}),
    } } : {}),
  };
}

it('deliver: a no to a part of a job with a permit takes its ticket out and says so; behind an unanswered part it names that part', async () => {
  const target = { key: 'k', scopeId: 's', runId: LONG, taskId: 't', title: 'Add the file' }, after = { scopeId: 's', runId: LONG, taskId: 'first' };
  const run = async (answers: (string | null)[], reply: (ask: string) => object, options: Parameters<typeof fakePort>[1] = { queue: {} }, locale: 'en' | 'tr' = 'en') => {
    const printed: string[] = [], asked: string[] = [], ask = deliveryAskClient({ carriesPermit: async () => true, queued: async () => true, interactive: async () => {}, direct: async () => null, call: async (_operation, input) => { const how = (input as { ask: string }).ask; asked.push(how); return reply(how); } });
    const decline = (_part: unknown, card: Awaited<ReturnType<ReturnType<typeof fakePort>['preview']>> | { commandId: string }) =>
      ask.decline(target, 'commandId' in card ? { commandId: card.commandId } : { identity: card.identity, target: card.queueTarget!, targetKey: 'a'.repeat(64), outputDigest: 'b'.repeat(64) });
    const status = await deliverTask({ ...fakePort([], options), ask, decline } as never, target as never, { locale, ask: scripted(answers).ask, print: text => { printed.push(text); } });
    return { status, asked, text: printed.join('\n') };
  };
  const question = { state: 'asked', reason: 'sensitive', commandId: null, after }, no = (state: object) => (how: string) => how === 'no' ? state : question;
  for (const [dropped, said] of [[true, 'It left the delivery queue'], [false, 'No ticket of it was waiting']] as const) expect(await run(['yes', 'no'], no({ state: 'declined', dropped }))).toMatchObject({ status: 1, asked: ['person', 'no'], text: expect.stringContaining(`Not delivered: Add the file. ${said}`) });
  expect((await run(['yes', 'no'], no({ state: 'delivering' }))).text).toContain('had already started, so it was not stopped');
  expect((await run(['no'], no({ state: 'declined', dropped: false }))).text).toContain('Your No was recorded.');
  for (const locale of ['tr', 'en'] as const) {
    const { text } = await run(['no'], no({ state: 'delivered' }), undefined, locale);
    expect(text).toContain(locale === 'en' ? 'Delivered: Add the file' : 'Teslim edildi: Add the file');
    const published = await run(['no'], no({ state: 'published' }), undefined, locale);
    expect(published.text).toContain(locale === 'en' ? 'Add the file was published' : 'Add the file yayımlandı');
    expect(text).not.toMatch(/No was recorded|Hayır kaydedildi|Nothing was delivered|Hiçbir şey teslim edilmedi/iu);
  }
  // Owner decision 12: what the part carries stands on every card of it, first in the body.
  const carries = [{ taskId: 'first', how: 'declined' }], cards = scripted(['yes', 'no']), note = 'This part also contains the change of first, which you said No to';
  await deliverTask({ ...fakePort([], { queue: {} }), ask: async () => ({ state: 'asked', asked: { scopeId: 's', runId: LONG, taskId: 't', reason: null, commandId: null, permit: true, carries } }), decline: async () => 'none' } as never, target as never, { locale: 'en', ask: cards.ask, print: () => {} });
  expect(cards.cards[0]!.body![0]).toContain(note);
  expect(queueConsentCard({ schemaVersion: 1, digest: 'd', operation: 'adopt', expiresAt: 0, target: { kind: 'git-ref', id: 'refs/heads/x' }, display: { labelKey: 'queue.git.target' }, items: [{ commandId: 'c', from: 'a', to: 'b', candidateDigest: 'e', verificationReceipt: 'f', changes: [], carries }] } as never, 'en').body![0]).toContain(note);
  // Review REV-322: a no given while the first cards were answered is named on the card that asks again; the first yes does not cover it.
  const late = scripted(['yes', 'no']), plain = fakePort([]), deliver = plain.deliver; let asks = 0;
  await expect(deliverTask({ ...plain, deliver: (preview: unknown, ids: { delivery: string }, answer: (view: unknown) => Promise<string>) => deliver(preview, ids, async view => { asks++; const first = await answer(view); return first !== 'yes' ? first : (asks++, await answer({ ...(view as object), carries })); }),
    ask: async () => ({ state: 'asked', asked: { scopeId: 's', runId: LONG, taskId: 't', reason: null, commandId: null, permit: true } }), decline: async () => 'none' } as never, target as never, { locale: 'en', ask: late.ask, print: () => {} })).rejects.toMatchObject({ code: 'DELIVERY_CONFIRMATION_DECLINED' });
  expect(asks).toBe(2); expect(late.cards.map(card => JSON.stringify(card.body).includes(note))).toEqual([false, true]);
  // A direct card without an answer ends as unanswered, never as a No, and writes nothing.
  const quiet = scripted(['yes', null]), wrote: string[] = [], direct = fakePort(wrote); let noes = 0;
  await expect(deliverTask({ ...direct, deliver: (preview: unknown, ids: { delivery: string }, answer: (view: unknown) => Promise<string>) => direct.deliver(preview, ids, async view => answer({ ...(view as object), carries })),
    ask: async () => ({ state: 'asked', asked: { scopeId: 's', runId: LONG, taskId: 't', reason: null, commandId: null, permit: true } }), decline: async () => { noes++; return 'none'; } } as never, target as never, { locale: 'en', ask: quiet.ask, print: () => {} })).rejects.toMatchObject({ code: 'DELIVERY_CONFIRMATION_UNANSWERED' });
  expect([noes, quiet.cards.length, wrote.includes('delivered')]).toEqual([0, 2, false]);
  const behind = await run([], () => ({ state: 'delivering', after })); expect(behind).toMatchObject({ status: 1, asked: ['person'] }); expect(behind.text).toContain(`First your answer is needed for part first (job ${LONG})`);
  // A refused card says how to go on; "does not count" only after a yes was given.
  for (const [yes, code, permit] of [[true, 'QUEUE_CONFLICT', true], [false, 'QUEUE_CONFLICT', true], [true, 'QUEUE_TARGET_BUSY', true], [true, 'QUEUE_CONFIRMATION_REQUIRED', false]] as const) { const said: string[] = [], view = { schemaVersion: 1, digest: 'd', operation: 'adopt', expiresAt: 0, target: { kind: 'git-ref', id: 'refs/heads/x' }, display: { labelKey: 'queue.git.target' }, items: [{ commandId: 'c', from: 'a', to: 'b', candidateDigest: 'e', verificationReceipt: 'f', changes: [] }] };
    const ticket = targetQueueViewSchema.parse({ schemaVersion: 1, commandId: 'c', identity: { scopeId: 's', runId: LONG, taskId: 't', attemptId: 'a', generation: 1, layoutRevision: 'l' }, operation: 'delivery', target: { kind: 'git-ref', id: 'refs/heads/x' }, display: { schemaVersion: 1, labelKey: 'queue.git.target', basisKey: 'queue.git.basis', versionKey: 'queue.git.version', prepareActionKey: 'queue.git.prepare' },
      state: 'awaiting-confirmation', outcome: null, revision: 0, observedAt: 0, freshness: 'last-known', position: 1, nextAction: 'confirm-batch', responsibility: 'service', basis: null, verification: null, evidenceRefs: [] });
    const queue = { inspect: async () => ticket, confirm: async (_scope: string, _id: string, ask: (card: unknown, summaries: unknown[]) => Promise<string>) => { if (yes) await ask(view, []); throw ErrorRegistry.createError(code); } };
    await expect(deliverTask({ ...fakePort([]), queue, ask: async () => ({ state: 'asked', asked: { scopeId: 's', runId: LONG, taskId: 't', reason: null, commandId: 'c', permit } }), decline: async () => 'none' } as never, target as never, { locale: 'en', ask: scripted(['yes']).ask, print: text => { said.push(text); } })).rejects.toMatchObject({ code });
    expect(said.join('\n')).toContain('Run the same command again for the current card.'); expect(said.join('\n').includes('This yes does not count')).toBe(yes); }
  // K1: a recorded no in a job without a permit is one plain line and exit 1; one the service did not record claims nothing.
  for (const [recorded, left] of [[true, 'waits'], [true, 'stopped'], [true, 'unread'], [false, 'waits']] as const) { let reads = 0; const said: string[] = [], noTicket = targetQueueViewSchema.parse({ schemaVersion: 1, commandId: 'c', identity: { scopeId: 's', runId: LONG, taskId: 't', attemptId: 'a', generation: 1, layoutRevision: 'l' }, operation: 'delivery', target: { kind: 'git-ref', id: 'refs/heads/x' }, display: { schemaVersion: 1, labelKey: 'queue.git.target', basisKey: 'queue.git.basis', versionKey: 'queue.git.version', prepareActionKey: 'queue.git.prepare' },
      state: 'awaiting-confirmation', outcome: null, revision: 0, observedAt: 0, freshness: 'last-known', position: 1, nextAction: 'confirm-batch', responsibility: 'service', basis: null, verification: null, evidenceRefs: [] });
    const queue = { inspect: async () => { if (!reads++ || left === 'waits') return noTicket; if (left === 'unread') throw new Error('away'); return { ...noTicket, state: 'parked', position: null, responsibility: 'human', nextAction: 'prepare-current' }; }, confirm: async (_scope: string, _id: string, ask: (card: unknown, summaries: unknown[]) => Promise<string>) => { expect(await ask({ schemaVersion: 1, digest: 'd', operation: 'publish', expiresAt: 0, target: noTicket.target, display: { labelKey: 'queue.git.target' }, items: [] }, [])).toBe('no'); throw ErrorRegistry.createError(recorded ? 'DELIVERY_CONFIRMATION_DECLINED' : 'LOCAL_RUNTIME_TRANSPORT'); } };
    const done = deliverTask({ ...fakePort([]), queue, ask: async () => ({ state: 'asked', asked: { scopeId: 's', runId: LONG, taskId: 't', reason: null, commandId: 'c', permit: false } }), decline: async () => { throw new Error('no part refusal'); } } as never, target as never, { locale: 'en', ask: scripted(['no']).ask, print: text => { said.push(text); } });
    if (recorded && left !== 'waits') { expect(await done).toBe(1); const text = said.slice(-2).join('\n'); expect(text).toContain('Your No was recorded.'); expect(text).toContain(left === 'unread' ? 'could not be read' : 'The ticket no longer waits for an answer'); if (left === 'stopped') expect(said.at(-1)).toMatch(/Next/u); expect(said.join('\n')).not.toContain('still waiting'); }
    else if (recorded) { expect(await done).toBe(1); expect(said.at(-1)).toBe(`Your No was recorded. Nothing was delivered. The ticket is still waiting; to reconsider: deckent task deliver --scope s --run ${LONG} --task t`); }
    else { await expect(done).rejects.toMatchObject({ code: 'LOCAL_RUNTIME_TRANSPORT' }); expect(said.join('\n')).not.toContain('No was recorded'); } }
  // What is still being prepared may open a card: nothing said before that promises there is none (walk round 2, F3).
  expect(behind.text).not.toContain('after it this part is delivered under your permit'); expect((await run([], () => ({ state: 'delivering' }))).text).not.toContain('No answer is needed');
  // Owner decision 2026-12-27: silence, Esc and Enter (null) are no No: on the preview, the publication and the adoption card nothing is declined, and the line says how the part stands.
  const ticket = targetQueueViewSchema.parse({ schemaVersion: 1, commandId: 'c', identity: { scopeId: 's', runId: LONG, taskId: 't', attemptId: 'a', generation: 1, layoutRevision: 'l' }, operation: 'delivery', target: { kind: 'git-ref', id: 'refs/heads/x' }, display: { schemaVersion: 1, labelKey: 'queue.git.target', basisKey: 'queue.git.basis', versionKey: 'queue.git.version', prepareActionKey: 'queue.git.prepare' },
    state: 'awaiting-confirmation', outcome: null, revision: 0, observedAt: 0, freshness: 'last-known', position: 1, nextAction: 'confirm-batch', responsibility: 'service', basis: null, verification: null, evidenceRefs: [] });
  for (const [answers, stands, text] of [[[null], 'waits', 'waits for your answer'], [['yes', null], 'holds', 'Independent parts covered by your permit may go ahead'], [['yes', null], 'unread', 'could not be read now'], [['no'], 'waits', 'It left the delivery queue']] as const) {
    const said: string[] = [], given: string[] = [], sent: string[] = []; let reads = 0; const cards = scripted([...answers]);
    const queue = { behind: async () => stands === 'holds', inspect: async () => { if (reads++ && stands === 'unread') throw new Error('away'); return ticket; }, confirm: async (_scope: string, _id: string, ask: (card: unknown, summaries: unknown[]) => Promise<string>) => {
      for (const operation of ['publish', 'adopt']) { given.push(await ask({ schemaVersion: 1, digest: 'd', operation, expiresAt: 0, target: ticket.target, display: { labelKey: 'queue.git.target' }, items: [] }, [])); if (given.at(-1) !== 'yes') throw ErrorRegistry.createError('DELIVERY_CONFIRMATION_UNANSWERED'); } } };
    expect(await deliverTask({ ...fakePort([]), queue, ask: async () => ({ state: 'asked', asked: { scopeId: 's', runId: LONG, taskId: 't', reason: null, commandId: 'c', permit: true } }), decline: async () => { sent.push('no'); return 'dropped'; } } as never, target as never, { locale: 'en', ask: cards.ask, print: line => { said.push(line); } })).toBe(1);
    expect(given).toEqual(answers.map(value => value ?? 'closed')); expect(sent).toEqual(answers.at(-1) === 'no' ? ['no'] : []); expect(said.at(-1)).toContain(text); if (stands === 'unread') expect(said.at(-1)).not.toContain('waits');
  }
  const left: string[] = []; expect(await run([null], how => { left.push(how); return question; })).toMatchObject({ status: 1, text: expect.stringContaining('Delivery left waiting.') }); expect(left).toEqual(['person']);
  // F5: a card that closes because its time ran out says so; a job without a permit prints what it did before.
  for (const permit of [true, false]) { const said: string[] = [];
    await deliverTask({ ...fakePort([], { queue: {} }), ask: async () => ({ state: 'asked', asked: { scopeId: 's', runId: LONG, taskId: 't', reason: null, commandId: null, permit } }), decline: async () => 'none' } as never, target as never,
      { locale: 'en', decisionTtlMs: 20, ask: () => new Promise(resolve => { setTimeout(resolve, 25, null); }), print: text => { said.push(text); } }); expect(said.join('\n').includes('No answer in')).toBe(permit); }
});

it('task deliver without a permit records a fresh preview No only, and never claims a failed write', async () => {
  const target = { key: 'k', scopeId: 's', runId: LONG, taskId: 't', title: 'Add the file' };
  const decline = vi.fn(async () => 'none'), port = { ...fakePort([], { queue: {} }), decline,
    ask: async () => ({ state: 'asked', asked: { ...target, reason: null, commandId: null, permit: false } }) };
  const reply = async (choice: string | null, decisionTtlMs = 60_000) => {
    const said: string[] = [], cards = scripted([choice]);
    expect(await deliverTask(port as never, target as never, { locale: 'tr', decisionTtlMs, ask: cards.ask, print: line => { said.push(line); } })).toBe(1);
    return said.join(' ');
  };
  await reply(null); await reply('no', 0); expect(decline).not.toHaveBeenCalled();
  expect(await reply('no')).toContain('Hayır kaydedildi');
  expect(decline).toHaveBeenCalledWith(target, expect.objectContaining({ queueTarget: 'refs/heads/main' }));
  decline.mockRejectedValueOnce(new Error('disk full'));
  const failure = await reply('no'); expect(failure).toContain('Hayır kaydı doğrulanamadı'); expect(failure).not.toContain('Hayır kaydedildi');
});

it('deliver: the same /deliver port; every write waits for its own exact card; a declined delivery or adoption writes nothing', async () => {
  const delivering = { async inspectRun() { return { schemaVersion: 1, layout: {}, run: view([{ phase: 'accepted', resultBrief: brief('awaiting-delivery'),
    taskBrief: { schemaVersion: 1, task: 'Add the file', scopePaths: null, acceptance: null, criteria: [], profile: null, model: null, effort: null, contextRefs: [] } }]) }; } };
  const target = { scopeId: 's', runId: LONG, taskId: 't' };
  const run = async (answers: (string | null)[], options: Parameters<typeof fakePort>[1] = {}) => {
    const log: string[] = [], printed: string[] = [], script = scripted(answers);
    const status = await taskMenu(delivering as never, ioFor(script.ask, printed, { deliveryPort: fakePort(log, options) }) as never, target)
      .catch((error: { code?: string }) => { log.push(`error:${error.code}`); });
    return { status: status ?? 0, log, printed, cards: script.cards };
  };
  // A confirmed send can still lose its reply when the output filter prevents printing the exact command.
  const printed: string[] = [], port = fakePort([]);
  const uncertain = { ...port, async deliver(...args: Parameters<typeof port.deliver>) {
    await port.deliver(...args);
    throw ErrorRegistry.createError('ATTEMPT_STORE_READ_UNAVAILABLE');
  } };
  await expect(taskMenu(delivering as never, ioFor(scripted(['deliver', 'yes']).ask, printed,
    { deliveryPort: uncertain, canPrintExactCommand: () => false }) as never, target)).rejects.toMatchObject({ code: 'ATTEMPT_STORE_READ_UNAVAILABLE' });
  expect(printed.join(' ')).toContain('original candidate (C)');
  expect(printed.join(' ')).not.toMatch(/deckent task deliver|integration-deliver|command below/u);
  expect((await run(['deliver', 'yes', 'exit'])).printed.join(' ')).toContain('deckent config allow-target refs/heads/review');
  const permissionTarget = 'refs/heads/review';
  for (const answer of ['no', 'yes']) {
    const permission = await run(['deliver', 'yes', answer, ...(answer === 'yes' ? ['ref:' + permissionTarget, 'yes'] : []), 'exit'], { permissionTarget });
    expect(permission.cards[2]).toMatchObject({ explicitDecision: true, title: 'Allow refs/heads/review for adoption?' });
    expect(permission.log).toEqual(['preview', 'delivered', ...(answer === 'yes' ? ['allowed:s:refs/heads/review', 'adopted:refs/heads/review'] : [])]);
  }
  // Preview card declined: nothing prepared.
  expect.soft(await run(['deliver', 'no', 'exit'])).toMatchObject({ status: 1, log: ['preview'] });
  expect(await run(['deliver', 'yes', 'no', 'exit'], { targets: ['refs/heads/main'] }))
    .toMatchObject({ status: 0, log: ['preview', 'delivered'] });
  const required = { targets: ['refs/heads/main'], verification: { required: true, kind: 'review' } };
  const pending = await run(['deliver', 'yes', 'ref:refs/heads/main', 'exit'], { ...required, needsApproval: true });
  expect(pending.printed.at(-1)).toContain('deckent coding template --approve-verification');
  expect(pending.printed.join(' ')).not.toContain('--verify-delivery');
  const missing = await run(['deliver', 'yes', 'ref:refs/heads/main', 'exit'], required);
  expect.soft(missing.status).toBe(1);
  expect(missing.log).toEqual(['preview', 'delivered', 'verification-runs']);
  expect(missing.cards).toHaveLength(3);
  expect(missing.printed.slice(1)).toEqual([
    'Delivered commit c0ffeec0ffeec0ffeec0ffeec0ffeec0ffeec0ff at refs/deckent/delivery/x. Source HEAD, index and working files are unchanged.',
    'Delivery receipt cli-delivery.',
    'Adoption needs an accepted review Run on this commit; none exists yet. Delivered, not adopted (--delivery-command-id cli-delivery).',
    `Run deckent run create --scope s --verify-delivery cli-delivery and after acceptance return with deckent task deliver --scope s --run ${LONG} --task t.`,
  ]);
  // A capped search never says that none exists; with candidates the card says the search stopped at its limit; the chosen Run's adoption carries the listed kind.
  const cappedNone = await run(['deliver', 'yes', 'ref:refs/heads/main', 'exit'], { ...required, capped: 200 });
  expect(cappedNone.printed[3]).toBe('Adoption needs an accepted review Run on this commit; none was found before the search stopped at its limit of 200 Runs started on it, and one may still exist (name it with --verification-run). Delivered, not adopted (--delivery-command-id cli-delivery).');
  const cappedPick = await run(['deliver', 'yes', 'ref:refs/heads/main', 'run:review-run', 'yes', 'exit'],
    { ...required, capped: 200, verificationRuns: [{ runId: 'review-run', taskId: 'review-task' }] });
  expect(cappedPick.cards[3]!.body).toEqual(['The search stopped at its limit of 200 Runs started on the delivered commit; more accepted Runs of kind review may exist on it and are not listed here.']);
  expect(cappedPick.cards[4]!.body).toContain('Run review-run · task review-task');
  expect(cappedPick.log).toEqual(['preview', 'delivered', 'verification-runs', 'adopt-kind:review', 'adopted:refs/heads/main']);
  const unselected = await run(['deliver', 'yes', 'ref:refs/heads/main', null, null],
    { ...required, verificationRuns: [{ runId: 'review-run', taskId: 'review-task' }] });
  expect(unselected.cards[3]).toMatchObject({ title: 'Which accepted review Run verifies this commit?',
    options: [{ id: 'run:review-run', label: 'Run review-run · task review-task' }] });
  expect(unselected.log).toEqual(['preview', 'delivered', 'verification-runs']);
  expect(unselected.printed.slice(1)).toEqual([missing.printed[1], missing.printed[2],
    'Delivered, not adopted. Adopt later in /deliver (it lists delivered results), or: deckent task integration-adopt --scope <scope> --run <run> --target refs/heads/<branch>']);
  expect.soft(unselected.status).toBe(1);
  // The menu exits after a delivery, even when the Run projection has not caught up yet.
  const repeatedChoice = await run(['deliver', 'yes', 'deliver', 'yes']);
  expect(repeatedChoice.log).toEqual(['preview', 'delivered']);
  expect(repeatedChoice.cards).toHaveLength(2);
  expect(repeatedChoice.cards[1]).toMatchObject({ explicitDecision: true, diffBody: ['src/a.ts', '+first preview'] });
  expect(await run(['deliver', null])).toMatchObject({ status: 1, log: ['preview'] });
  // Delivery confirmation card (the port's exact card) declined: the port refuses, nothing delivered.
  const declined = await run(['deliver', 'yes', 'no'], { drift: true });
  expect(declined.log).toEqual(['preview', 'error:DELIVERY_CONFIRMATION_DECLINED']);
  expect(declined.cards[2]!.body).toContain('Write refs/deckent/delivery/x?');
  // Delivered; the adoption card is declined: the branch does not move.
  const adoptDeclined = await run(['deliver', 'yes', 'ref:refs/heads/main', 'no'], { targets: ['refs/heads/main'] });
  expect(adoptDeclined.log).toEqual(['preview', 'delivered', 'error:DELIVERY_CONFIRMATION_DECLINED']);
  expect(adoptDeclined.cards[3]!.body).toContain('Move refs/heads/main to this commit?');
  // Delivered and adopted, each after its own yes.
  const adopted = await run(['deliver', 'yes', 'ref:refs/heads/main', 'yes', 'exit'], { targets: ['refs/heads/main'] });
  expect(adopted.log).toEqual(['preview', 'delivered', 'adopted:refs/heads/main']);
  expect(adopted.printed.join('\n')).toContain('Delivered commit');
  const files = await run(['deliver', 'yes', 'exit'], { workingTree: true, targets: ['refs/heads/main'] });
  expect(files.log).toEqual(['preview', 'delivered']); expect(files.printed.join('\n')).toContain('Written into your files. No commit was made; index and branches are unchanged.');
  expect(files.cards.some(card => card.title.startsWith('Adopt'))).toBe(false);
  // A queue target: enqueue, then the exact batch card; declining it publishes nothing.
  const queued = await run(['deliver', 'yes', 'no'], { queue: {} });
  for (const [state, outcome, status] of [
    ['queued', undefined, 1], ['reconciling', undefined, 1], ['settled', 'verification-failed', 1],
    ['settled', 'adopted', 0], ['settled', 're-prepared+adopted', 0],
  ] as const) {
    expect.soft(await run(['deliver', 'yes', 'exit'], { queue: { state, ...(outcome ? { outcome } : {}) } }), `${state}/${outcome}`).toMatchObject({ status, log: ['preview', 'enqueued'] });
  }
  for (const item of ['settled', 'refused', 'unknown'] as const) {
    expect.soft(await run(['deliver', 'yes', 'yes'], { queue: { item } }), item).toMatchObject({ status: 1, log: ['preview', 'enqueued', 'confirmed'] });
  }
  const disconnected = await run(['deliver', 'yes', 'yes'], { queue: { item: 'settled' }, lastReadFails: true });
  expect(disconnected.log).toEqual(['preview', 'enqueued', 'confirmed', 'error:RUNTIME_SERVICE_TRANSPORT']);
  expect(disconnected.printed.join('\n')).toContain('settled (published)');
  expect(queued.log).toEqual(['preview', 'enqueued', 'error:DELIVERY_CONFIRMATION_DECLINED']);
  expect(queued.printed.join('\n')).toContain('Awaiting human confirmation');
  expect(queued.cards[2]!.body).toContain('Write refs/heads/main?');
  // alpha.53 A3: the same flow with summaries: the preview card names claim/acceptance/risk (files stay its own), the status carries the ticket summary,
  // and the exact batch card keeps its title with the summary block first in its body (no shadow line).
  const summarized = await run(['deliver', 'yes', 'no'], { queue: {}, summary: true });
  const previewBody = summarized.cards[1]!.body.join('\n');
  expect(previewBody).toContain("Worker's own report (a claim, not checked): Banner fixed."); expect(previewBody).not.toContain('Work: Login banner fix');
  expect(summarized.printed.join('\n')).toMatch(/Work: Login banner fix[\s\S]*Awaiting human confirmation/u);
  expect(summarized.cards[2]!.title).toBe(queued.cards[2]!.title);
  expect(summarized.cards[2]!.body.slice(0, 2)).toEqual(['Summary (your yes approves the exact card below, nothing else):', 'Work: Login banner fix']);
  expect(summarized.cards[2]!.body.slice(-queued.cards[2]!.body.length)).toEqual(queued.cards[2]!.body);
  expect(summarized.cards[2]!.body.join('\n')).not.toMatch(/Rule off|would have/u);
});

it('alpha.53 D1: a task read without --scope uses the configured scope and says so; without one it is CLI_SCOPE_REQUIRED (exit 2), a change never defaults', async () => {
  registerProviderConfig();
  const root = await project({ terminal: { scopeId: 's' } });
  const seen: string[] = [];
  const handlers = { async previewWorkspacePatch(_root: string, identity: { scopeId: string }) { seen.push(identity.scopeId); return patchResult('ok();\nnew();\n'); }, renderUnifiedDiff: unifiedDiff };
  const noScope = patchArgs.filter((_, index) => index !== 2 && index !== 3);
  const { code, text } = await run(noScope, handlers, root);
  expect(code).toBe(0); expect(text).toMatch(/^scope: s \(default\)\n/); expect(seen).toEqual(['s']);
  const json = await run([...noScope, '--json'], handlers, root);
  expect(json.code).toBe(0); expect(json.text).not.toContain('scope: s');
  const bare = await project();
  const refused = await run(noScope, handlers, bare);
  expect(refused.code).toBe(2); expect(refused.err).toContain('--scope');
  expect(seen).toEqual(['s', 's']);
});

it('D4: task changes without --scope name the valid scopes (CLI_SCOPE_REQUIRED), and a missing --command-id is named by accept/reject, not the last flag', async () => {
  const root = await project(), calls: string[] = [];
  const context = { applyRunLifecycle: async () => { calls.push('write'); return null; }, configChoiceSources: () => ({ async list() { return [{ value: 's' }]; } }) };
  const noScope = await run(['task', 'accept', '--run', 'r', '--task', 't', '--command-id', 'c', '--expected-revision', '1', '--json'], context, root);
  expect(noScope.code).toBe(2); expect(JSON.parse(noScope.err)).toMatchObject({ code: 'CLI_SCOPE_REQUIRED', params: { scopes: 's' } });
  const noCommand = await run(['task', 'reject', '--scope', 's', '--run', 'r', '--task', 't', '--expected-revision', '1', '--json'], context, root);
  expect(noCommand.code).toBe(2); expect(JSON.parse(noCommand.err)).toMatchObject({ code: 'CLI_ARGUMENT_MISSING' }); expect(noCommand.err).toContain('--command-id');
  expect(calls).toEqual([]);
  const args = (taskId: string) => ['--scope', 's', '--run', 'r', '--task', taskId, '--command-id', 'c', '--expected-revision', '7'];
  for (const action of ['accept', 'reject']) {
    const phase = action === 'accept' ? 'accepted' : 'rejected';
    const receipt = { schemaVersion: 1, lifecycle: { run: view([{ phase }]) } };
    const handlers = { applyRunLifecycle: vi.fn().mockResolvedValue(receipt) };
    const missing = await run(['task', action, ...args('selected'), '--json', '--lang', 'tr'], handlers, root);
    expect.soft(missing.code).toBe(1);
    expect(JSON.parse(missing.text)).toEqual(receipt);
    expect(handlers.applyRunLifecycle.mock.calls[0]![1]).toMatchObject({ taskId: 'selected', action, expectedRevision: 7 });
    for (const [locale, line] of [['en', 'Task selected: -.'], ['tr', 'selected görevi: -.']] as const) {
      const human = await run(['task', action, ...args('selected'), '--lang', locale], handlers, root);
      expect.soft(human.code, `${action}/${locale}`).toBe(1);
      expect.soft(human.text, `${action}/${locale}`).toBe(`${line}\n`);
    }
    const matching = await run(['task', action, ...args('t')], handlers, root);
    expect(matching.code).toBe(0);
    expect(matching.text.trim()).toBe(phase);
  }
});

it('BeUser M-25/DR2-07: `task integration-adopt --scope --run --target` finds the delivered task, its attempt and delivery command; no delivered task is refused', async () => {
  const root = await project(), identity = { scopeId: 's', runId: 'r', taskId: 't', attemptId: 'a2', layoutRevision: 'l', generation: 2 };
  const runView = (state: string) => ({ schemaVersion: 1, layout: {}, run: { schemaVersion: 3, scopeId: 's', runId: 'r', revision: 4, state: { kind: 'terminal' },
    tasks: [{ id: 't', phase: 'accepted', resultBrief: { runDelivery: { state, commit: 'c'.repeat(40), commandId: 'delivery-1' } } }] } });
  const calls: unknown[] = [], handlers = (state: string) => ({ async inspectRun() { return runView(state); },
    async inspectInventory() { return { page: { entries: [{ identity: { ...identity, attemptId: 'a1', generation: 1 } }, { identity }], nextAfter: null } }; },
    async adoptWorkspaceIntegration(_root: string, command: unknown) { calls.push(command); return { status: 'adopted', targetRef: 'refs/heads/team', fromCommit: 'f'.repeat(40), toCommit: 'c'.repeat(40), sequence: 1, verification: { status: 'none' } }; } });
  const args = ['task', 'integration-adopt', '--scope', 's', '--run', 'r', '--target', 'refs/heads/team', '--json'];
  expect((await run(args, handlers('delivered'), root)).code).toBe(0);
  expect(calls).toEqual([expect.objectContaining({ identity, deliveryCommandId: 'delivery-1', targetRef: 'refs/heads/team', commandId: expect.stringMatching(/^cli-adopt-/) })]);
  const refused = await run(args, handlers('adopted'), root);
  expect(refused.code).not.toBe(0); expect(refused.err).toContain('ADOPTION_NOT_DELIVERED'); expect(calls).toHaveLength(1);
});

it('BeUser M-33: setting a result aside or bringing it back is the person\'s terminal act; a pipe or agent is refused before anything is recorded', async () => {
  const root = await project(), identity = { scopeId: 's', runId: 'r', taskId: 't', attemptId: 'a1', layoutRevision: 'l', generation: 1 }, calls: unknown[] = [];
  const handlers = { async inspectInventory() { return { page: { entries: [{ identity }], nextAfter: null } }; }, async changeDeliveryDismissal(_root: string, input: unknown) { calls.push(input); } };
  for (const action of ['integration-dismiss', 'integration-restore']) {
    const refused = await run(['task', action, '--scope', 's', '--run', 'r', '--task', 't', '--json'], handlers, root);
    expect(refused.code).not.toBe(0); expect(refused.err).toContain('AUTHORITY_WITNESS_REQUIRED');
  }
  expect(calls).toEqual([]);
});

it('shows the same receipt-backed correction on task inspect and refused delivery, never a claim alone', async () => {
  const root = await project(), digest = 'a'.repeat(64), reason = 'Only order 12 may be voided';
  const review = { verdict: 'revise', reason, outputDigest: digest };
  const report = { schemaVersion: 1, kind: 'native-worker-report', status: 'reported',
    report: { schemaVersion: 1, summary: 'See review', changedFiles: [], checks: [], openIssues: [], review } };
  const resultBrief = { ...brief('none'), evaluation: { verdict: 'unknown' }, report };
  const taskBrief = { task: 'Review the candidate independently', criteria: [{ id: 'judge', description: 'Report a verdict',
    evaluator: { id: 'independent-review', version: 1 } }], contextRefs: [] };
  const results = [{ criterionId: 'judge', verdict: 'unknown', evidenceIds: ['dispatch-output'],
    evidenceReferences: [{ id: 'revision-reason', digest: sha256(reason) }, { id: 'reviewed-output', digest }] }];
  const reviewer = { id: 'check', phase: 'awaiting-decision', decision: { reason: 'evaluation-unknown' }, taskBrief, resultBrief,
    acceptance: { ...acceptance, outcome: 'awaiting-decision', evaluationId: 'e', review: { authorId: 't' }, results } };
  const forbidden = vi.fn(() => { throw new Error('unexpected delivery'); });
  const host = { stdin: { isTTY: true, setRawMode() {} }, stdout: { isTTY: true, write() {} },
    inspectInventory: forbidden, previewWorkspacePatch: forbidden, checkWorkspaceIntegration: forbidden, prepareWorkspaceIntegration: forbidden,
    inspectSurfaceRunIds: async () => [LONG], askDelivery: unpermittedAsk, renderUnifiedDiff: unifiedDiff,
    inspectRun: async () => ({ run: view([{}, reviewer, { id: 'other' }], { state: { kind: 'parked', reason: 'awaiting-decision' } }) }),
    interactiveDelivery: () => ({ async assertAvailable() {}, async deliver() { throw new Error('unexpected delivery'); } }) };
  const read = (action: string, task: string, lang: string) => run(['task', action, '--scope', 's', '--run', LONG, '--task', task, '--lang', lang], host, root);
  for (const lang of ['tr', 'en']) {
    const shown = await read('inspect', 'check', lang), refused = await read('deliver', 't', lang);
    expect(shown.code).toBe(0);
    expect(refused.code).toBe(1);
    expect(refused.err).toBe('');
    for (const text of [refused.text, shown.text]) {
      expect(text).toContain(lang === 'tr' ? 'Düzeltme istendi' : 'Revision requested');
      expect.soft(text).toContain(reason);
      expect.soft(text).toMatch(lang === 'tr' ? /kapat.*yeni iş/u : /close.*new job/iu);
      expect.soft(text).not.toMatch(/Değerlendirme: belirsiz|Evaluation: unknown/u);
    }
    expect((await read('deliver', 'other', lang)).text).not.toContain(reason);
  }
  expect(forbidden).not.toHaveBeenCalled();
  results.length = 0;
  expect((await read('inspect', 'check', 'tr')).text).toContain('Değerlendirme: belirsiz');
  expect((await read('deliver', 't', 'en')).text).not.toContain(reason);
});

it('D1 CLI prints each delivery kind truthfully and a denied adoption of delivered files stays exit 78', async () => {
  const directRoot = await project(), identity = { scopeId: 's', runId: LONG, taskId: 't', attemptId: 'att', generation: 1, layoutRevision: 'l' };
  const task = { phase: 'accepted', resultBrief: brief('awaiting-delivery'), taskBrief: { task: 'Ship one file' } };
  const prepare = vi.fn<(root: string, command: { commandId: string }) => Promise<object>>(async () => ({}));
  const askedScopes: string[] = [], deliveries: unknown[] = [];
  let scopes = ['s'], tasks = [task], runIds = [LONG], settled: Record<string, unknown> | undefined;
  let witness = true, failAfterYes = false;
  const human = await import('#surfaces/core/cli-human/index.js');
  const tty = { stdin: { isTTY: true, setRawMode() {} }, stdout: { isTTY: true, write() {} } };
  const host = { ...tty, configChoiceSources: () => ({ list: async () => scopes.map(value => ({ value })) }),
    inspectSurfaceRunIds: async (_root: string, scope: string) => { askedScopes.push(scope); return runIds; },
    inspectRun: async () => ({ run: view(settled ? [settled] : tasks) }),
    inspectInventory: async () => ({ page: { entries: [{ identity }], nextAfter: null } }),
    previewWorkspacePatch: async () => patchResult('after\n'),
    checkWorkspaceIntegration: async () => ({ scope: { status: 'unscoped' }, observation: { head: 'base', source: 'source' }, proposal: 'p' }),
    prepareWorkspaceIntegration: prepare, renderUnifiedDiff: unifiedDiff, askDelivery: unpermittedAsk,
    interactiveDelivery: (answer: (view: unknown) => Promise<string>) => ({
      async assertAvailable() { if (!witness) throw ErrorRegistry.createError('DELIVERY_INTERACTIVE_REQUIRED'); },
      async deliver(_root: string, command: { identity: unknown; commandId: string; integrationCommandId: string }) {
        if (await answer({ operation: 'deliver-integration', scopeId: 's', runId: LONG, taskId: 't', from: 'base', files: ['src/a.ts'], commandId: command.commandId }) !== 'yes') {
          throw ErrorRegistry.createError('DELIVERY_CONFIRMATION_DECLINED');
        }
        if (failAfterYes) throw ErrorRegistry.createError('ATTEMPT_STORE_READ_UNAVAILABLE');
        deliveries.push(command);
        settled = { ...task, resultBrief: { ...task.resultBrief, runDelivery: { state: 'delivered', application: 'reference-only', commandId: command.commandId, commit: 'c', targetRef: 'ref' } } };
        return { plan: { ref: 'ref', commit: 'c' } };
      },
    }) };
  const direct = ['task', 'deliver', '--run', LONG.slice(0, 8)];
  const ask = vi.spyOn(human, 'askCliCard').mockResolvedValue(null);
  try {
    for (const env of [{ AI_AGENT: '1' }, { CI: 'true' }, { TERM: 'dumb' }]) {
      expect((await run(direct, host, directRoot, env)).err).toContain('DELIVERY_INTERACTIVE_REQUIRED');
    }
    expect(ask).not.toHaveBeenCalled();
    expect(prepare).not.toHaveBeenCalled();
    tasks = [task, { ...task, id: 'other' } as typeof task];
    scopes = ['s', 'other-scope'];
    ask.mockResolvedValueOnce('s').mockResolvedValueOnce(null);
    expect((await run(direct, host, directRoot)).code).toBe(1);
    expect(ask.mock.calls[1]![0].options.map(option => option.id)).toEqual(['t', 'other']);
    expect(new Set(askedScopes)).toEqual(new Set(['s']));
    expect(prepare).not.toHaveBeenCalled();
    runIds = [LONG, `${LONG.slice(0, 8)}-${OTHER}`];
    const ambiguous = await run([...direct, '--scope', 's'], host, directRoot);
    expect(ambiguous.code).toBe(2);
    expect(ambiguous.err).toContain('CLI_ID_AMBIGUOUS');
    expect(ask).toHaveBeenCalledTimes(2);
    expect(prepare).not.toHaveBeenCalled();
    runIds = [LONG];
    expect((await run([...direct, '--scope', 's', '--task', 'wrong'], host, directRoot)).err).toContain('ATTEMPT_NOT_FOUND');
    scopes = ['s']; tasks = [task];
    ask.mockClear().mockResolvedValueOnce('yes');
    expect((await run(direct, host, directRoot)).code).toBe(0);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(ask.mock.calls[0]![0]).toMatchObject({ explicitDecision: true, body: expect.arrayContaining([expect.stringContaining(`Scope s · Run ${LONG} · task t · attempt att`)]), diffBody: expect.arrayContaining(['+after']) });
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(deliveries).toEqual([expect.objectContaining({ identity, integrationCommandId: expect.stringMatching(/^cli-candidate-/) })]);
    ask.mockClear();
    expect((await run(direct, host, directRoot)).code).toBe(0);
    expect(ask).not.toHaveBeenCalled();
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(deliveries).toHaveLength(1);
    settled = { ...task, resultBrief: projectResultBrief('att', { verdict: 'accepted' }, null, {
      state: 'delivering', commit: null, commandId: 'open-d', receipts: [{ state: 'integrated', commit: null, commandId: 'ready-c' }],
    }, { deliveryOutlook: 'awaiting-delivery' }) };
    for (const lang of ['en', 'tr']) {
      const pending = await run([...direct, '--lang', lang], host, directRoot);
      expect(pending.code).toBe(1);
      expect.soft(pending.text).not.toContain('deckent task integration-deliver');
      expect.soft(pending.text).toContain(lang === 'en' ? 'cannot verify who started this delivery' : 'bu teslimi kimin başlattığı doğrulanamıyor');
    }
    // Only the journal can supply the candidate and the complete Attempt on restart.
    for (const [state, en, tr] of [
      ['missing', 'missing or inconsistent', 'eksik ya da kayıtlar tutarsız'],
      ['actor', 'Only the original caller', 'yalnızca başlatan kişi'],
      ['unknown', 'still unknown', 'hâlâ belirsiz'],
      ['unpublished', 'Publication never started', 'yayın hiç başlamadı'],
      ['completed', 'Delivery receipt open-d', 'open-d'],
    ] as const) for (const lang of ['en', 'tr']) {
      const expected = { ref: `refs/deckent/deliveries/${OTHER}`, commit: 'c'.repeat(40), repo: "/work/team's repo" };
      const reconcileDelivery = vi.fn(async () => ({ state, expected, ref: 'ref', commit: 'c', commandId: 'open-d', application: 'reference-only' }));
      const recovery = { ...host, interactiveDelivery: (answer: (view: unknown) => Promise<string>) => ({ ...host.interactiveDelivery(answer), reconcileDelivery }) };
      const retry = `deckent task deliver --scope s --run ${LONG} --task t --lang ${lang}`;
      if (state === 'unknown') {
        ask.mockResolvedValueOnce('no');
        const declined = await run([...direct, '--lang', lang], recovery, directRoot);
        expect(declined.code).toBe(1);
        expect.soft(declined.text).toContain(lang === 'en' ? 'remains open' : 'açık kaldı');
        expect.soft(declined.text).toContain(retry);
        const scopeId = "ops' team";
        ask.mockResolvedValueOnce('no');
        const spaced = await run([...direct, '--scope', scopeId, '--lang', lang],
          { ...recovery, inspectRun: async () => ({ run: view([settled!], { scopeId }) }) }, directRoot);
        expect(spaced.text).toContain(`deckent task deliver --scope 'ops'\\'' team' --run ${LONG} --task t --lang ${lang}`);
        expect(reconcileDelivery).not.toHaveBeenCalled();
      }
      ask.mockResolvedValueOnce('yes');
      const result = await run([...direct, '--lang', lang], recovery, directRoot);
      expect(result.text).toContain(lang === 'en' ? en : tr);
      expect(result.code).toBe(state === 'completed' ? 0 : 1);
      if (state === 'unpublished') expect(result.text).toContain('/deliver');
      if (state === 'unknown') {
        for (const part of [lang === 'en' ? 'target could not be verified' : 'hedef doğrulanamadı', expected.commit, `git -C '/work/team'\\''s repo' rev-parse --verify ${expected.ref}`, `deckent run inspect --scope s --id ${LONG}`, retry, lang === 'en' ? 'answer y' : 'y tuşuna'])
          expect.soft(result.text).toContain(part);
      } else expect(result.text).not.toContain('git -C');
      expect(reconcileDelivery).toHaveBeenCalledExactlyOnceWith(directRoot,
        { scopeId: 's', runId: LONG, taskId: 't', attemptId: 'att', commandId: 'open-d' }, expect.anything());
    }
    const pendingCount = ask.mock.calls.length;
    settled = { ...task, resultBrief: projectResultBrief('att', { verdict: 'accepted' }, null, {
      state: 'integrated', commandId: 'ready-c', commit: null, receipts: [{ state: 'delivering', commandId: 'pending-d', commit: null }],
    }, { deliveryOutlook: 'awaiting-delivery' }) };
    const hidden = await run(direct, host, directRoot);
    expect.soft(hidden.text).toContain('Delivery pending-d');
    expect.soft(ask).toHaveBeenCalledTimes(pendingCount);
    settled = undefined;
    ask.mockImplementationOnce(async () => {
      settled = { ...task, resultBrief: projectResultBrief('att', { verdict: 'accepted' }, null, {
        state: 'delivering', commandId: 'concurrent-d', commit: null,
      }, { deliveryOutlook: 'awaiting-delivery' }) };
      return 'yes';
    });
    const changed = await run(direct, host, directRoot);
    ask.mockClear();
    expect.soft(changed.code).not.toBe(0);
    expect.soft(changed.text).not.toContain('cli-delivery-');
    expect.soft(prepare).toHaveBeenCalledTimes(1);
    settled = { ...task, resultBrief: { ...task.resultBrief, runDelivery: { state: 'delivering', commandId: 'open-d',
      receipts: [{ state: 'integrated', commandId: 'ready-c' }, { state: 'integrated', commandId: 'other-c' }] } } };
    const multipleCandidates = await run(direct, host, directRoot);
    expect(multipleCandidates.code).toBe(1);
    expect.soft(multipleCandidates.text).not.toContain('deckent task integration-deliver');
    for (const commandId of [null, '[REDACTED]', 'token=fixture-synthetic-value', 'open-\u0085d', ' open-d']) {
      settled = { ...task, resultBrief: projectResultBrief('att', { verdict: 'accepted' }, null, {
        state: 'delivering', commit: null, commandId, receipts: [{ state: 'integrated', commit: null, commandId: 'ready-c' }],
      }, { deliveryOutlook: 'awaiting-delivery' }) };
      for (const lang of ['en', 'tr']) {
        const unavailableCommand = await run([...direct, '--lang', lang], host, directRoot);
        expect.soft(unavailableCommand.code).toBe(1);
        expect.soft(unavailableCommand.text).not.toContain('deckent task integration-deliver');
        expect.soft(unavailableCommand.text).not.toContain('fixture-synthetic-value');
        expect.soft(unavailableCommand.text).not.toMatch(/angle brackets|< > ile gösterilen/u);
        expect.soft(unavailableCommand.text).not.toContain('deckent task deliver');
        expect.soft(unavailableCommand.text).toContain(lang === 'en' ? 'original candidate (C)' : 'özgün aday (C)');
        expect.soft(unavailableCommand.text).toContain('deckent queue');
      }
    }
    const queued = queueTicketCommandIds('s', 'ticket');
    expect(queued.delivery).toMatch(/^queue-delivery-[0-9a-f]{64}$/u);
    for (const [commandId, queueFormat] of [[queued.delivery, true], ['queue-delivery-manual', false],
      [queued.delivery + 'a', false], [queued.delivery.replace(/.$/u, 'A'), false]] as const) {
      settled = { ...task, resultBrief: projectResultBrief('att', { verdict: 'accepted' }, null, {
        state: 'delivering', commit: null, commandId, receipts: [{ state: 'integrated', commit: null, commandId: 'ready-c' }],
      }, { deliveryOutlook: 'awaiting-delivery' }) };
      for (const lang of ['en', 'tr']) {
        const result = await run([...direct, '--lang', lang], host, directRoot);
        expect.soft(result.code).toBe(1);
        expect.soft(result.text).toContain(lang === 'en' ? 'cannot verify who started this delivery' : 'bu teslimi kimin başlattığı doğrulanamıyor');
        expect.soft(result.text.includes('inspect_delivery_queue')).toBe(queueFormat);
        expect.soft(result.text).not.toContain('deckent task integration-deliver');
      }
    }
    expect(ask).not.toHaveBeenCalled();
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(deliveries).toHaveLength(1);
    settled = undefined;
    const interrupted = new AbortController();
    ask.mockImplementationOnce(async () => { interrupted.abort(); return 'yes'; });
    expect((await run(direct, { ...host, signal: interrupted.signal }, directRoot)).code).toBe(1);
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(deliveries).toHaveLength(1);

    const now = performance.now();
    const clock = vi.spyOn(performance, 'now');
    try {
      ask.mockImplementationOnce(async () => { clock.mockReturnValue(now + 86_400_000); return 'yes'; });
      expect((await run(direct, host, directRoot)).code).toBe(1);
    } finally { clock.mockRestore(); }
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(deliveries).toHaveLength(1);

    ask.mockImplementationOnce(async () => { witness = false; return 'yes'; });
    expect((await run(direct, host, directRoot)).err).toContain('DELIVERY_INTERACTIVE_REQUIRED');
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(deliveries).toHaveLength(1);
    witness = true;

    ask.mockClear();
    const stale = await run(direct, { ...host, async checkWorkspaceIntegration() {
      witness = false;
      throw ErrorRegistry.createError('PATCH_BASE_ADVANCED');
    } }, directRoot);
    expect.soft(stale.err).toContain('PATCH_BASE_ADVANCED');
    expect(ask).not.toHaveBeenCalled();
    expect(prepare).toHaveBeenCalledTimes(1);
    witness = true;

    failAfterYes = true;
    ask.mockResolvedValueOnce('yes');
    const uncertain = await run(direct, host, directRoot);
    expect(uncertain.err).toContain('ATTEMPT_STORE_READ_UNAVAILABLE');
    expect.soft(uncertain.text).toMatch(/Candidate cli-candidate-[a-f0-9-]+\b.*command below/u);
    expect.soft(uncertain.text).toMatch(new RegExp(`deckent task integration-deliver --scope s --run ${LONG} --task t --attempt att --generation 1 --layout-revision l --command-id cli-delivery-[a-f0-9-]+ --candidate-command-id cli-candidate-[a-f0-9-]+`, 'u'));
    expect(deliveries).toHaveLength(1);

    ask.mockClear();
    for (const state of ['integrated', 'integrating', 'delivered'] as const) {
      const completed = { state: 'integrated', commandId: 'open-\u0085c', commit: null } as const;
      settled = { ...task, resultBrief: projectResultBrief('att', { verdict: 'accepted' }, null, {
        state, commandId: state === 'integrating' ? 'unfinished-c' : state === 'delivered' ? 'open-\u0085d' : completed.commandId,
        commit: state === 'delivered' ? 'c' : null, receipts: [completed],
      }, { deliveryOutlook: 'awaiting-delivery' }) };
      const blocked = await run(direct, host, directRoot);
      expect.soft(blocked.code).toBe(1);
      expect.soft(blocked.text).toContain('original');
      expect.soft(blocked.text).not.toContain('[REDACTED]');
    }
    expect.soft(ask).not.toHaveBeenCalled();
    settled = { ...task, resultBrief: { ...task.resultBrief, runDelivery: { state: 'integrated', commandId: 'token=fixture-synthetic-value' } } };
    const maskedUncertain = await run(direct, host, directRoot);
    expect.soft(ask).not.toHaveBeenCalled();
    expect.soft(maskedUncertain.code).toBe(1);
    expect.soft(maskedUncertain.text).not.toMatch(/task deliver|integration-deliver|fixture-synthetic-value|angle brackets|command below/u);
    expect(prepare).toHaveBeenCalledTimes(2);
    expect(deliveries).toHaveLength(1);

    failAfterYes = false;
    settled = { ...task, resultBrief: { ...task.resultBrief, runDelivery: { state: 'integrating', commandId: 'unfinished-c',
      receipts: [{ state: 'integrated', commandId: 'completed-c' }] } } };
    ask.mockClear().mockResolvedValueOnce('exit');
    expect((await run(['task', '--scope', 's', '--run', LONG, '--task', 't'], host, directRoot)).code).toBe(0);
    expect.soft(ask.mock.calls[0]?.[0].options.map(option => option.id)).toContain('deliver');
    ask.mockResolvedValueOnce('yes');
    expect.soft((await run(direct, host, directRoot)).code).toBe(0);
    expect.soft(prepare).toHaveBeenCalledTimes(2);
    expect.soft(deliveries.at(-1)).toMatchObject({ integrationCommandId: 'completed-c' });

    settled = { ...task, resultBrief: projectResultBrief('att', { verdict: 'accepted' }, null, {
      state: 'integrated', commandId: 'ready-c', commit: null,
    }, { deliveryOutlook: 'awaiting-delivery' }) };
    ask.mockResolvedValueOnce('yes');
    expect.soft((await run(direct, host, directRoot)).code).toBe(0);
    expect.soft(deliveries.at(-1)).toMatchObject({ integrationCommandId: 'ready-c' });

    settled = { ...task, resultBrief: { ...task.resultBrief, runDelivery: { state: 'integrating', commandId: 'unfinished-c1', receipts: [] } } };
    ask.mockClear().mockResolvedValueOnce('yes');
    expect.soft((await run(direct, host, directRoot)).code).toBe(0);
    const newCandidate = prepare.mock.lastCall?.[1];
    expect.soft(prepare).toHaveBeenCalledTimes(3);
    expect.soft(newCandidate?.commandId).toMatch(/^cli-candidate-/u);
    expect.soft(deliveries).toHaveLength(4);
    expect.soft(deliveries.at(-1)).toMatchObject({ integrationCommandId: newCandidate?.commandId });
  } finally { ask.mockRestore(); }
  const root = await project(), args = ['task', 'integration-deliver', ...patchArgs.slice(2), '--command-id', 'd', '--candidate-command-id', 'c'];
  let attempts = 0;
  for (const [commandId, lang] of [['queue-delivery-manual', 'en'], ['queue-delivery-' + 'a'.repeat(64), 'tr']]) {
    const reserved = ['task', 'integration-deliver', ...patchArgs.slice(2), '--command-id', commandId!, '--candidate-command-id', 'c', '--lang', lang!, '--json'];
    const refused = await run(reserved, {
      async deliverWorkspaceIntegration() { throw ErrorRegistry.createError('CLI_TASK_DELIVERY_COMMAND_ID_RESERVED'); },
    }, root);
    expect.soft(refused.code).toBe(2);
    expect.soft(refused.err).toContain('CLI_TASK_DELIVERY_COMMAND_ID_RESERVED');
    expect.soft(refused.err).toContain(lang === 'en' ? 'reserved for the queue' : 'kuyruk için ayrılmıştır');
    expect.soft(refused.err).toContain(lang === 'en' ? 'only for a new personal delivery that has never been submitted' : 'yalnızca henüz gönderilmemiş yeni bir kişisel teslim için');
    expect.soft(refused.err).toContain(lang === 'en' ? 'stop and keep the original candidate and delivery IDs' : 'durun ve özgün aday ve teslim kimliklerini koruyun');
    const reconcile = vi.fn(async () => ({ status: 'reference-delivered', plan: { ref: 'ref', commit: 'c' } }));
    const replay = await run(reserved, { deliverWorkspaceIntegration: reconcile }, root);
    expect.soft(replay.code).toBe(0);
    expect.soft(reconcile).toHaveBeenCalledExactlyOnceWith(root, { schemaVersion: 1, commandId, integrationCommandId: 'c',
      identity: { scopeId: 's', runId: 'r', taskId: 't', attemptId: 'a', generation: 1, layoutRevision: 'l' } }, expect.anything());
  }
  for (const command of ["chmod go-w -- '/project/.git'", '']) {
    const warning = { path: '/project/.git', command, before: '0775', after: '0755' };
    for (const env of [{}, { AI_AGENT: '1' }]) {
      const refused = await run([...args, '--json'], { gitDeliveryPermission: async () => warning, deliverWorkspaceIntegration: async () => { attempts++; } }, root, env);
      expect(refused.code).toBe(1); expect(JSON.parse(refused.err)).toMatchObject({ code: 'PATCH_UNSAFE' }); expect(refused.err).toContain(command || 'no command is offered');
      if (!command) expect(refused.err).not.toContain('chmod');
    }
  }
  expect(attempts).toBe(0);
  for (const lang of ['en', 'tr']) {
    const files = await run([...args, '--lang', lang], { async deliverWorkspaceIntegration() { return { status: 'working-tree-delivered', plan: { ref: 'ref', commit: 'c' } }; } }, root);
    expect(files.code).toBe(0); expect(files.text).toContain(lang === 'en' ? 'Written into your files. No commit was made; index and branches are unchanged.' : 'Dosyalarınıza yazıldı. Commit atılmadı; index ve dallar değişmedi.');
    const refs = await run([...args, '--lang', lang], { async deliverWorkspaceIntegration() { return { status: 'reference-delivered', plan: { ref: 'ref', commit: 'c' } }; } }, root);
    expect(refs.text).toContain(lang === 'en' ? 'Delivered commit c at ref.' : 'Commit c, ref referansına teslim edildi.');
    const denied = await run(['task', 'integration-adopt', ...patchArgs.slice(2), '--command-id', 'adopt', '--delivery-command-id', 'd', '--target', 'refs/heads/denied', '--lang', lang], {
      async adoptWorkspaceIntegration() { throw ErrorRegistry.createError('ADOPTION_TARGET_DENIED'); },
      async inspectRun() { return { run: view([{ resultBrief: { attemptId: 'a', runDelivery: { schemaVersion: 2, application: 'working-tree', state: 'delivered', commandId: 'd' } } }]) }; },
    }, root);
    expect(denied.code).toBe(78); expect(denied.err).toContain(lang === 'en' ? 'Your files were delivered without a commit.' : 'Dosyalarınız teslim edildi, commit atılmadı.');
    // F7-7 (A7): a person's No on the rollback card is no error: one plain line and exit 1, as every declined card.
    const kept = await run(['task', 'integration-rollback', ...patchArgs.slice(2), '--command-id', 'back', '--delivery-command-id', 'd', '--lang', lang],
      { async rollbackWorkingTreeDelivery() { throw ErrorRegistry.createError('DELIVERY_CONFIRMATION_DECLINED'); } }, root);
    expect(kept.code).toBe(1); expect(`${kept.text}${kept.err}`).toContain(lang === 'en' ? 'Nothing was rolled back.' : 'Hiçbir şey geri alınmadı.');
    expect(`${kept.text}${kept.err}`).not.toMatch(/Error|Hata|DELIVERY_CONFIRMATION_DECLINED/u);
  }
});
