import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { main } from '#surfaces/core/cli/index.js';
import { permitCarriesText, permitHeldText } from '#surfaces/core/effect-confirmation/index.js';
import { permitTerminal, permitDeliveryWatch, waitingDeliveriesNotice } from '#surfaces/core/cli-terminal/index.js';
import { workPermitTargetRef } from '#composition/core/runs/index.js';
import { deliveryAskClient, queueExecuteSchema, runtimeTargetQueueTerminal, targetQueueViewSchema, WORK_PERMIT_HOLD_REASONS } from '#engine/index.js';
import { DECISION_ARM_DEFAULT, DECISION_REPEAT_MS } from '#surfaces/core/terminal-window/index.js';
import { changeDismissal, awaitingDeliveryTargets, consentMatches, type DeliveryAnswer, type DeliveryConsent } from '#surfaces/core/delivery-port/index.js';
import { deliveryWindowLabels, workSurfaceLabels } from '#surfaces/core/work-labels/index.js';
import { clearConfigCache, CORE_SCHEMA, ErrorRegistry } from '#platform/index.js';
import { homeEnv } from '../support/host-platform.js';
import { awaiting, run, RUNNING } from '../support/delivery-window-runs.js';
import { recordingPort } from '../support/recording-delivery-port.js';
import { SLASH_WINDOW_TEST_LABELS } from '../support/slash-window-labels.js';
import { mountWorkline, settle, until, WORKLINE_TEST_LABELS } from '../support/workline-harness.js';

// Owner 373, slice 1: the person's surfaces of a job's delivery permit (the decision itself: tests/contracts/engine/work-permit.test.ts).
const roots: string[] = [];
afterEach(() => { clearConfigCache(); for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const row = (commandId: string, over: object = {}) => ({ commandId, revision: 4, state: 'awaiting-confirmation', operation: 'delivery', delegation: { runId: 'r' }, identity: { runId: 'r', taskId: commandId }, target: { kind: 'git-ref', id: 'refs/heads/x' }, ...over });
function watch(rows: ReturnType<typeof row>[], deliver: (id: string) => Promise<unknown>, armed = true) {
  const list = vi.fn(async () => ({ schemaVersion: 1, records: rows })), enabled = vi.fn(async () => true), said: string[] = [];
  const value = permitDeliveryWatch({ scopeId: 's', pageSize: 50, armed, enabled, failed: error => `failed ${(error as { code: string }).code}`, list: list as never, deliver: (query => deliver(query.commandId)) as never, delivered: item => `delivered ${item.commandId}`, waiting: item => `waits ${item.commandId}` });
  const waits: unknown[] = []; value.subscribe((text, part, ticket) => { if (ticket) waits.push([text, part, ticket]); else if (text !== null) said.push(text); }); return { ...value, list, enabled, said, waits };
}

it('the open terminal asks only for waiting service tickets, says each delivery once, and tries a held one again after a growing pause', async () => {
  const rows = [row('held'), row('mine', { delegation: undefined }), row('undo', { operation: 'rollback' }), row('queued', { state: 'queued' }), row('ok')], asked: string[] = [];
  const f = watch(rows, async id => { asked.push(id); if (id === 'held') throw ErrorRegistry.createError('WORK_PERMIT_HOLD', { params: { reason: 'rule' } }); return { settledPrefix: 1, items: [{ commandId: id, published: true, state: 'settled' }] }; });
  await f.tick(); expect(asked).toEqual(['held', 'ok']); expect(f.said).toEqual(['delivered ok']);
  rows.splice(4, 1); await f.tick(); expect(asked).toEqual(['held', 'ok']); // its card asks; the next beat pauses
  await f.tick(); expect(asked).toHaveLength(3); for (let beat = 0; beat < 3; beat++) await f.tick(); expect(asked).toHaveLength(4); expect(f.said).toHaveLength(1);
  let onHold = true; const resumed = watch([row('ok')], async id => { if (onHold) throw ErrorRegistry.createError('WORK_PERMIT_HOLD', { params: { reason: 'job-stopped' } }); return { settledPrefix: 1, items: [{ commandId: id, published: true, state: 'settled' }] }; });
  await resumed.tick(); onHold = false; await resumed.tick(); await resumed.tick(); expect(resumed.said).toEqual(['delivered ok']); // P2-1: a job held and resumed goes on in the open terminal
  const off = watch([row('ok')], async () => { throw new Error('must not ask'); }, false); await off.tick(); expect(off.enabled).not.toHaveBeenCalled(); expect(off.list).not.toHaveBeenCalled(); // setting off, no permit seen: not even the setting is read
  off.enabled.mockResolvedValue(false); off.arm(); await off.tick(); expect(off.enabled).toHaveBeenCalledOnce(); expect(off.list).not.toHaveBeenCalled();
  let calls = 0; const busy = watch([row('ok')], async () => { calls++; throw ErrorRegistry.createError('LOCAL_RUNTIME_UNAVAILABLE'); }); await busy.tick(); await busy.tick(); expect(calls).toBe(2); expect(busy.said).toEqual(['failed LOCAL_RUNTIME_UNAVAILABLE']); // said once, tried on every beat
  busy.list.mockRejectedValue(ErrorRegistry.createError('QUEUE_CAPACITY')); await busy.tick(); await busy.tick(); expect(busy.said).toHaveLength(2); expect(busy.said[1]).toBe('failed QUEUE_CAPACITY');
  busy.list.mockResolvedValue({ schemaVersion: 1, records: [] }); await busy.tick(); busy.list.mockRejectedValue(ErrorRegistry.createError('QUEUE_CAPACITY')); await busy.tick(); expect(busy.said).toHaveLength(3); // worked in between: said again
  const turn = watch([row('ok')], async () => { throw ErrorRegistry.createError('QUEUE_TARGET_BUSY'); }); await turn.tick(); expect(turn.said).toEqual([]); // another ticket's turn is no failure
});

it('a held ticket is named from the beat after the first refusal, and only when its reason proves whose question it is and that it lasts', async () => {
  const reasons: Record<string, string | undefined> = { mine: 'refused', other: 'grant-invalid', none: 'no-permit', off: 'off', unread: 'unreadable', stopped: 'job-stopped', later: 'a-reason-of-tomorrow', missing: undefined };
  const f = watch(Object.keys(reasons).map(id => row(id)), async id => { const reason = reasons[id]; throw ErrorRegistry.createError('WORK_PERMIT_HOLD', reason === undefined ? {} : { params: { reason } }); });
  await f.tick(); expect(f.waits).toEqual([]); await f.tick(); expect(f.waits).toEqual([['waits mine', { runId: 'r', taskId: 'mine' }, 'mine']]);
  // Every reason the service knows is decided here, so a new one is named only on purpose.
  const all = watch(WORK_PERMIT_HOLD_REASONS.map(id => row(id)), async reason => { throw ErrorRegistry.createError('WORK_PERMIT_HOLD', { params: { reason } }); }), silent = ['no-permit', 'limit', 'grant-invalid', 'off', 'target', 'policy', 'job-stopped', 'ended', 'rule-changed', 'rule', 'merge-verification', 'unreadable'];
  await all.tick(); await all.tick(); expect(all.waits.map(said => (said as string[])[2])).toEqual(WORK_PERMIT_HOLD_REASONS.filter(reason => !silent.includes(reason)));
});
it('summarizes completed orders on open and announces each later result once', async () => {
  const said: (string | null)[] = [], item = (commandId: string, reason: string | null) => ({ scopeId: 's', runId: 'r', taskId: commandId, commandId, reason });
  const rows = [item('a', 'order-done'), item('b', 'order-done'), item('c', null)];
  const tick = waitingDeliveriesNotice({ queued: async () => true, read: async () => rows, text: part => part.reason ?? 'waiting',
    many: String, summary: count => 'completed ' + count }, text => said.push(text));
  await tick(); await tick(); expect(said).toEqual(['completed 2', 'waiting']);
  rows.splice(2, 1, item('c', 'order-done'), item('d', 'order-failed'));
  await tick(); await tick(); expect(said.slice(2)).toEqual(['order-done', 'order-failed']);
});
it('names the elapsed check setting and distinguishes acceptance from delivery', async () => {
  const terminal = permitTerminal({ deliveryQueue: { listTargetQueue: vi.fn() }, permitDeliveryQueue: vi.fn(),
    unseenOrders: async (scope, keys) => scope === 's' ? keys.filter(key => !key.includes('order-failed')) : [],
    waitingDeliveries: async () => ['order-timeout', 'order-expired', 'order-failed'].map(reason => ({ scopeId: 's', taskId: 't', runId: 'r', commandId: reason, reason })) },
  undefined, { scopeId: 's', pageSize: 4, armed: false, enabled: async () => false, queued: async () => true, locale: 'tr', errorText: String, beatMs: 10 });
  const lines: string[] = [];
  terminal.subscribe!(line => { if (line) lines.push(line); });
  try {
    await until(() => lines.length >= 2, 'timeout and expiry');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain('targetQueue.verificationTimeoutMs');
    for (const line of lines) expect(line).toContain('kabul edildi, teslim edilmedi');
  } finally { terminal.stop(); }
});
it.each(['en', 'tr'] as const)('%s a waiting notice shows a short job number and the part title without a command', async locale => {
  const runId = '0123456789abcdef'.repeat(4), part = { scopeId: 's', runId, taskId: 'task', commandId: 'ticket', reason: null };
  const watch = permitTerminal({ permitDeliveryQueue: async () => { throw new Error('unused'); }, deliveryQueue: { listTargetQueue: async () => ({ schemaVersion: 1, records: [] }) },
    waitingDeliveries: async () => [part, { ...part, runId: '01234567' + 'f'.repeat(56), commandId: null, reason: 'limit' }] }, undefined, { scopeId: 's', pageSize: 8, armed: true, enabled: async () => true, queued: async () => true, locale, errorText: String, beatMs: 25 });
  const shown = mountWorkline({ labels: { ...WORKLINE_TEST_LABELS, work: workSurfaceLabels(locale), delivery: deliveryWindowLabels(locale) },
    ledger: { scopeId: 's', inspectRun: async (id: string) => awaiting(id, id === runId ? 'Invoice report' : 'Another invoice') }, permitDelivered: watch.subscribe } as never, 160, { rows: 48 });
  try {
    await until(() => shown.stdout.frame.includes(locale === 'en' ? 'waits for your answer' : 'yanıtınızı bekliyor'), 'notice');
    expect(shown.stdout.frame).not.toMatch(/0123456789abcdef|deckent task|\/deliver/u);
    expect(shown.stdout.frame).toContain('012345678'); expect(shown.stdout.frame).toContain('01234567f');
    expect(shown.stdout.frame).toContain(locale === 'en' ? 'awaits your approval' : 'onayınızı bekliyor');
    expect(shown.stdout.frame).toContain('Another invoice'); expect(shown.stdout.frame).toContain('Invoice report');
  } finally { watch.stop(); shown.instance.unmount(); }
});
it('names the part ahead and the delivered part by title even after delivery', async () => {
  const runId = 'abcdef0123456789'.repeat(4), part = { scopeId: 's', runId, taskId: 'task' };
  const { port } = recordingPort({ targets: [] });
  port.ask = async () => ({ state: 'delivering', after: part });
  let ready = false;
  const watch = permitTerminal({ permitDeliveryQueue: async () => ({ settledPrefix: 1, items: [{ commandId: 'done', state: 'settled', published: true }] }),
    deliveryQueue: { listTargetQueue: async () => ({ schemaVersion: 1, records: ready ? [row('done', { identity: part })] : [] }) as never } }, port,
  { scopeId: 's', pageSize: 8, armed: true, enabled: async () => true, queued: async () => true, locale: 'en', errorText: String, beatMs: 25 });
  const labels = { ...WORKLINE_TEST_LABELS, windows: SLASH_WINDOW_TEST_LABELS, work: workSurfaceLabels('en'), delivery: deliveryWindowLabels('en') };
  const ledger = { scopeId: 's', listRunIds: async () => ['r'], inspectRun: async (id: string) => id === 'r' ? awaiting() : run({ kind: 'terminal', outcome: 'completed', reason: 'completed' }, 'accepted', 'none', id, 'First part') };
  const shown = mountWorkline({ labels, ledger, permitDelivered: watch.subscribe, delivery: { port: watch.port, confirmTimeoutMs: 60_000 } } as never, 160, { rows: 48 });
  try {
    shown.stdin.write('/deliver\r'); await settle(220);
    expect(shown.stdout.frame).toContain('First part (job abcdef01)');
    ready = true; await settle(150);
    expect(shown.stdout.frame).toContain('Delivered under your permit: First part (job abcdef01)');
    expect(shown.stdout.frame).not.toMatch(/deckent task|\/deliver|abcdef0123456789/u);
  } finally { watch.stop(); shown.instance.unmount(); }
});
it('what waits for the person is said once per state, several new ones as one line, and a service that is away or a job without a queue says nothing', async () => {
  const said: unknown[] = [], part = (taskId: string, commandId: string | null) => ({ scopeId: 's', runId: 'r', taskId, commandId, reason: commandId ? null : 'limit' }); let rows = [part('a', null), part('b', 'ticket')], queued = true, away = false;
  const read = vi.fn(async () => { if (away) throw ErrorRegistry.createError('LOCAL_RUNTIME_UNAVAILABLE'); return rows; }), tick = waitingDeliveriesNotice({ queued: async () => queued, read, text: item => `line ${item.taskId}`, many: count => `${count} wait` }, (text, about, ticket) => { said.push([text, about?.taskId, ticket]); });
  await tick(); await tick(); expect(said).toEqual([['line a', 'a', null], ['line b', 'b', 'ticket']]);
  away = true; await tick(); away = false; rows = [part('a', 'ticket-a')]; await tick(); expect(said.slice(2)).toEqual([['line a', 'a', 'ticket-a']]); // its state changed
  rows = ['c', 'd', 'e', 'f'].map(id => part(id, null)); await tick(); await tick(); expect(said.slice(3)).toEqual([['4 wait', undefined, undefined]]);
  queued = false; read.mockClear(); await tick(); expect(read).not.toHaveBeenCalled();
});
it('a job without a permit asks the service only for its open ticket and only where a queue is used; without an answer the card opens as before', async () => {
  const part = { scopeId: 's', runId: 'r', taskId: 't' }, never = async () => { throw new Error('must not run'); }, client = (queued: boolean, call: () => Promise<unknown>, carries: () => Promise<unknown> = async () => null) => deliveryAskClient({ carriesPermit: async () => false, queued: async () => queued, interactive: async () => {}, direct: never, carries: carries as never, call });
  const askDelivery = client(true, async () => ({ state: 'asked', reason: null, commandId: null }));
  expect(await changeDismissal({ askDelivery, changeDeliveryDismissal: async () => {} }, '.', { ...part, attemptId: 'a' }, 'dismiss', {})).toBe('none');
  expect(await client(true, async () => ({ state: 'delivering' })).decline(part)).toBe('started');
  const plain = { state: 'asked', asked: { ...part, reason: null, commandId: null, permit: false } };
  expect(await client(true, async () => ({ state: 'asked', reason: null, commandId: 'open-ticket' }))(part, 'person')).toMatchObject({ asked: { commandId: 'open-ticket', permit: false } });
  expect(await client(true, async () => { throw ErrorRegistry.createError('LOCAL_RUNTIME_UNAVAILABLE'); })(part, 'offer')).toMatchObject(plain); expect(await client(false, never)(part, 'person')).toMatchObject(plain);
  // Owner 387: also without a permit, a queue or an answering service the card says that an old change comes back, or that this could not be read.
  const back = [{ taskId: 'later', how: 'undone' }], offline = async () => { throw ErrorRegistry.createError('LOCAL_RUNTIME_UNAVAILABLE'); };
  for (const asking of [client(false, never, async () => back), client(true, offline, async () => back), client(true, async () => ({ state: 'asked', reason: null, commandId: null }), async () => back)])
    expect(await asking(part, 'person')).toMatchObject({ asked: { carries: back } });
  expect(await client(false, never, offline)(part, 'person')).toMatchObject({ asked: { carries: 'unknown' } });
  expect((['en', 'tr'] as const).map(locale => permitCarriesText(back as never, locale).join())).toEqual([expect.stringContaining('old change comes back: later'), expect.stringContaining('Eski değişiklik geri gelir: bu parçaya dayanan later')]);
});
it.each([['en', 'every further delivery of job run-1 asks you'], ['tr', 'run-1 işinin bundan sonraki her teslimi size sorulur']] as const)('deckent permit withdraw takes one job\'s permit back at a terminal only (%s)', async (lang, text) => {
  const root = mkdtempSync(join(tmpdir(), 'deckent-permit-cli-')); roots.push(root); mkdirSync(join(root, '.deckent')); writeFileSync(join(root, '.deckent', 'config.json'), '{}');
  const withdrawWorkPermit = vi.fn(async () => {}); let out = '', err = '';
  let id = 'run-1'; const full = '4cbecf98-b9e1-42ae-a73c-a17e392ef803', run = (tty: boolean, ...extra: string[]) => main(['permit', 'withdraw', '--run', id, '--scope', 's', '--lang', lang, ...extra], { root, env: { ...homeEnv(join(root, 'home')), TERM: 'xterm-256color' }, withdrawWorkPermit, inspectSurfaceRunIds: async () => [full], stdin: { isTTY: tty, setRawMode() {}, on() {}, off() {} },
    stdout: { write: (value: string) => { out += value; }, isTTY: tty }, stderr: { write: (value: string) => { err += value; } } } as never);
  expect(await run(false)).not.toBe(0); expect(withdrawWorkPermit).not.toHaveBeenCalled(); expect(err).not.toBe('');
  expect(await run(true)).toBe(0); expect(withdrawWorkPermit).toHaveBeenCalledWith(root, { scopeId: 's', runId: 'run-1' }, expect.anything()); expect(out).toContain(text);
  // The documented --json works for a person at a terminal, and only there; the card's short id is completed, and an unknown one is refused, not "withdrawn".
  out = ''; expect(await run(true, '--json')).toBe(0); expect(JSON.parse(out)).toMatchObject({ runId: 'run-1', permit: 'withdrawn' }); expect(await run(false, '--json')).not.toBe(0); expect(withdrawWorkPermit).toHaveBeenCalledTimes(2);
  id = '4cbecf98'; expect(await run(true)).toBe(0); expect(withdrawWorkPermit).toHaveBeenLastCalledWith(root, { scopeId: 's', runId: full }, expect.anything());
  id = 'deadbeef'; expect(await run(true)).not.toBe(0); expect(withdrawWorkPermit).toHaveBeenCalledTimes(3);
});
it('F5: a withdrawal whose scope question is closed or runs out says that the permit stays, and is not a success', async () => {
  const root = mkdtempSync(join(tmpdir(), 'deckent-permit-cli-')); roots.push(root); const { permitCommand } = await import('#surfaces/core/cli-run/index.js'), human = await import('../../../src/surfaces/core/cli-run/internal/run-human.js');
  for (const [wait, text] of [[0, 'The permit was not taken back'], [25, 'No answer in']] as const) {
    let out = ''; const withdrawWorkPermit = vi.fn(async () => {});
    const io = vi.spyOn(human, 'runHumanIo').mockResolvedValue({ locale: 'en', root, options: {}, answerMs: 20, print() {}, ask: () => new Promise(resolve => { setTimeout(resolve, wait, null); }) }), scope = vi.spyOn(human, 'familyScope').mockImplementation(async (_context, input) => { await input.ask?.({} as never); return null; });
    try { expect(await permitCommand(['permit', 'withdraw', '--run', 'run-1', '--lang', 'en'], { root, env: { TERM: 'xterm-256color' }, withdrawWorkPermit, stdin: { isTTY: true }, stdout: { write: (value: string) => { out += value; }, isTTY: true } } as never)).toBe(1); } finally { io.mockRestore(); scope.mockRestore(); }
    expect(out).toContain(text); expect(withdrawWorkPermit).not.toHaveBeenCalled();
  }
});
it('F5: the start limit says the same when its scope question is closed: nothing changed, and not a success', async () => {
  const root = mkdtempSync(join(tmpdir(), 'deckent-permit-cli-')); roots.push(root); const { permitCommand } = await import('#surfaces/core/cli-run/index.js'), human = await import('../../../src/surfaces/core/cli-run/internal/run-human.js');
  const said: string[] = [], startPermit = { preview: vi.fn(), draw: vi.fn(), status: vi.fn(), withdraw: vi.fn() }, io = vi.spyOn(human, 'runHumanIo').mockResolvedValue({ locale: 'en', root, options: {}, answerMs: 20, print: text => { said.push(text); }, ask: async () => null }), scope = vi.spyOn(human, 'familyScope').mockResolvedValue(null);
  try { expect(await permitCommand(['permit', 'withdraw', '--lang', 'en'], { root, env: { TERM: 'xterm-256color' }, startPermit, stdin: { isTTY: true }, stdout: { write() {}, isTTY: true } } as never)).toBe(1); } finally { io.mockRestore(); scope.mockRestore(); }
  expect(said).toEqual(['Nothing was changed.']); for (const port of Object.values(startPermit)) expect(port).not.toHaveBeenCalled();
});
it.each([['en', ['at most 4 files', 'only while your terminal is open', 'Re-attempts on a conflict: at most 2', 'These still ask: packages', 'patterns: 3', '- src/ui\n- tests/ui', 'outside the folders above asks you', 'on a copy of its changes: quick (version 2): node lint.mjs']], ['tr', ['en çok 4 dosya', 'yalnız terminaliniz açıkken', 'yeniden deneme: en çok 2', 'Şunlar yine sorulur: paket', '3 kalıp', '- src/ui\n- tests/ui', 'klasörlerin dışında dosya değiştiren parça size sorulur', 'kopyasında koşabileceği denetim: quick (sürüm 2): node lint.mjs']]] as const)('the card of a start limit states every delivery term that is sealed, and taking back names exactly the limit on its card (%s)', async (lang, words) => {
  const root = mkdtempSync(join(tmpdir(), 'deckent-permit-cli-')); roots.push(root); const { permitCommand } = await import('#surfaces/core/cli-run/index.js'), human = await import('../../../src/surfaces/core/cli-run/internal/run-human.js');
  const terms = { workClasses: ['small'], maxJobs: 9, maxJobsPerDay: 4, maxJobsAtOnce: 3, tasksPerJob: 2, epoch: 'e', folders: { matcher: 1, paths: ['src/ui', 'tests/ui'] }, timeZone: 'UTC', endsAt: 1_800_000_000_000, registryDigest: 'r', check: { id: 'quick', version: 2, digest: 'd', command: 'node lint.mjs' }, delivery: { target: 'refs/heads/x', workClasses: ['small'], maxFiles: 4, maxLines: 5, maxBytes: 6, reattempts: 2, addedPlaces: 3, ruleDigest: 'd' } };
  const permit = { ...terms, permitId: 'shown-id', digest: 'shown-digest', grantedBy: { id: 'owner', issuer: 'i', subject: 's' } }, cards: string[] = [], ends: boolean[] = [], stopped: string[] = [], said: string[] = [];
  const startPermit = { preview: vi.fn(async () => terms), draw: vi.fn(async () => {}), status: vi.fn(async (): Promise<object> => ({ enabled: true, status: { permit, state: 'active', started: 1, today: 1, open: ['run-7'] } })), withdraw: vi.fn(async (): Promise<string[]> => ['run-7', 'run-8']) };
  const io = vi.spyOn(human, 'runHumanIo').mockResolvedValue({ locale: lang, root, options: {}, answerMs: 20, print: text => { said.push(text); }, ask: async request => { cards.push((request.body ?? []).join('\n')); ends.push(request.reviewToEnd === true); return 'yes'; } }), scope = vi.spyOn(human, 'familyScope').mockResolvedValue({ scopeId: 's' } as never);
  const run = (...argv: string[]) => permitCommand(['permit', ...argv, '--lang', lang], { root, env: { TERM: 'xterm-256color' }, startPermit, stdin: { isTTY: true }, stdout: { write() {}, isTTY: true }, inspectRun: async () => ({ run: { revision: 1, state: { kind: 'active' } } }), deliverRunCancellation: async (_root: string, command: { runId: string }) => { stopped.push(command.runId); if (command.runId === 'run-8') throw ErrorRegistry.createError('RUN_NOT_FOUND', { params: { run: 'run-8' } }); } } as never);
  try {
    await run('draw', '--class', 'small', '--total', '9', '--day', '4', '--at-once', '3', '--tasks', '2', '--path', 'src/ui', '--path', 'tests/ui', '--until', '2027-01-10', '--delivery'); await run('withdraw'); for (const card of cards) for (const word of words) expect(card).toContain(word); expect(cards).toHaveLength(2); expect(ends[0]).toBe(true); // no yes before the last line was on the screen
    expect(startPermit.preview).toHaveBeenCalledWith(root, { scopeId: 's', ask: expect.objectContaining({ paths: ['src/ui', 'tests/ui'] }) }, expect.anything());
    expect(startPermit.withdraw).toHaveBeenCalledWith(root, { scopeId: 's', shown: { permitId: 'shown-id', digest: 'shown-digest' } }, expect.anything()); expect(stopped).toEqual(['run-7', 'run-8']); expect(said.join('\n')).toContain('`deckent run cancel --scope s --id run-8`');
    startPermit.withdraw.mockRejectedValueOnce(ErrorRegistry.createError('APPROVAL_STALE')); await expect(run('withdraw')).rejects.toMatchObject({ code: 'APPROVAL_STALE' }); expect(stopped).toHaveLength(2); expect(said.at(-1)).toMatch(/Nothing was taken back|Hiçbir şey geri alınmadı/u);
    startPermit.status.mockResolvedValueOnce({ enabled: true, status: null }); await expect(run('withdraw')).rejects.toMatchObject({ code: 'START_PERMIT_REFUSED' }); expect(cards).toHaveLength(3);
  } finally { io.mockRestore(); scope.mockRestore(); }
});
it.each([['merge-verification', /no check is configured/u], ['size', /over the size limit/u], ['scope', /outside/u], ['ask-each', /asked at each delivery/u], ['limit', /start limit, and that limit does not include this delivery/u], ['restored', /restored from a backup, moved or copied, or by an older version/u]])('F2/F4: a card names why the permit did not deliver the part (%s)', (reason, text) => {
  expect(permitHeldText(reason, 'en')).toMatch(text); expect(permitHeldText(reason, 'tr')).not.toBe(permitHeldText('unreadable', 'tr')); expect(permitHeldText(reason, 'en')).not.toContain('took the permit back');
});

it.each([['en', 'Used: 2 of 9 in all, 1 of 4 today, 1 of 3 open now', 'active, drawn by owner'], ['tr', 'toplam 9 işten 2, bugün 4 işten 1, şu an açık 3 işten 1', 'etkin, çizen owner']] as const)('deckent permit draw, status and withdraw: only status answers without a person at a terminal (%s)', async (lang, used, active) => {
  const root = mkdtempSync(join(tmpdir(), 'deckent-start-permit-cli-')); roots.push(root); mkdirSync(join(root, '.deckent')); writeFileSync(join(root, '.deckent', 'config.json'), '{}');
  const permit = { workClasses: ['small'], maxJobs: 9, maxJobsPerDay: 4, maxJobsAtOnce: 3, tasksPerJob: 2, folders: { matcher: 1, paths: ['src/ui', 'tests/ui'] }, timeZone: 'UTC', endsAt: 1_800_000_000_000, grantedBy: { id: 'owner', issuer: 'i', subject: 's' } };
  let build = 'same', view: object = { enabled: true, status: { permit, state: 'active', started: 2, today: 1, open: ['run-7'] } }, out = '', err = '';
  const startPermit = { status: vi.fn(async () => view), serviceBuild: vi.fn(async () => build), preview: vi.fn(), draw: vi.fn(), withdraw: vi.fn() };
  const run = async (tty: boolean, ...argv: string[]) => { out = ''; err = ''; return main(['permit', ...argv, '--scope', 's', '--lang', lang], { root, env: { ...homeEnv(join(root, 'home')), TERM: 'xterm-256color' }, startPermit, agentEnvironment: [], stdin: { isTTY: tty },
    stdout: { write: (value: string) => { out += value; }, isTTY: tty }, stderr: { write: (value: string) => { err += value; } } } as never); };
  const draw = ['draw', '--class', 'small', '--total', '9', '--day', '4', '--at-once', '3', '--tasks', '2', '--path', 'src/ui', '--path', 'tests/ui', '--until', '2027-01-10'];
  for (const argv of [draw, ['withdraw'], ['withdraw', '--keep', 'run-7']]) { expect(await run(false, ...argv)).not.toBe(0); expect(err).not.toBe(''); }
  for (const argv of [draw.slice(0, -2), draw.filter(word => !['--path', 'src/ui', 'tests/ui'].includes(word)), [...draw.slice(0, 4), '0', ...draw.slice(5)], [...draw, '--json'], ['withdraw', '--keep', 'other']]) expect(await run(true, ...argv)).not.toBe(0);
  expect(await run(true, ...draw.filter(word => !['--path', 'src/ui', 'tests/ui'].includes(word)))).toBe(2); expect(err).toMatch(/(Example|Örnek): deckent permit draw --path src\/ui --class /u); // no folder named: the refusal shows how
  expect([startPermit.preview, startPermit.draw, startPermit.withdraw].map(port => port.mock.calls.length)).toEqual([0, 0, 0]);
  expect(await run(false, 'status')).toBe(0); expect(out).toContain(used); expect(out).toContain(active); expect(out).toContain('- src/ui\n- tests/ui\n'); expect(out).not.toMatch(/Changed since|Çizildikten sonra/u); expect(await run(false, 'status', '--json')).toBe(0); expect(JSON.parse(out)).toMatchObject({ scopeId: 's', enabled: true, status: { started: 2, open: ['run-7'] } });
  for (const [state, text] of [['restored', /restored from a backup|Yedekten dönüldü/u], ['no-folders', /older version|Eski bir sürümle/u]] as const) { view = { enabled: true, status: { permit, state, started: 0, today: 0, open: [] } }; expect(await run(false, 'status')).toBe(0); expect(out).toMatch(text); expect(out).not.toContain(active); }
  // An active limit the installation has moved away from says what asks now; an unchanged one says nothing of it.
  view = { enabled: true, status: { permit, state: 'active', changed: ['delivery'], started: 0, today: 0, open: [] } };
  expect(await run(false, 'status')).toBe(0); expect(out).toContain(active); expect(out).toMatch(/every delivery asks you|her teslim size sorulur/u); expect(out).not.toMatch(/list of work classes|iş sınıfları listesi/u);
  view = { enabled: true, status: { permit, state: 'active', asking: ['feature'], started: 0, today: 0, open: [] } };
  expect(await run(false, 'status')).toBe(0); expect(out).toMatch(/no longer covers these work classes: feature|artık kapsamıyor: feature/u); expect(out).not.toMatch(/every delivery asks you|her teslim size sorulur/u);
  view = { enabled: false, status: null }; expect(await run(false)).toBe(0); expect(out).toContain('approvals.startPermit');
  // Another build runs, or it cannot be told which: what is written here does not bind it. A stopped service and this build's own say nothing.
  for (const [state, may] of [['other', true], ['unknown', true], ['same', false], ['stopped', false]] as const) { build = state;
    expect(await run(false, 'status')).toBe(0); expect(out.includes('deckent runtime restart')).toBe(may); expect(await run(false, 'status', '--json')).toBe(0); expect(JSON.parse(out)).toMatchObject({ service: { build: state, mayUseEarlierPermits: may } }); }
});

it('the setting is off unless written, versioned and bounded; the permit request carries no consent', () => {
  const execution = (workPermit?: unknown) => CORE_SCHEMA.shape.execution.parse({ docker: { executable: '/usr/bin/docker', imageId: 'sha256:' + 'a'.repeat(64), memoryBytes: 1, pids: 1, cpus: 1, logMaxSizeKiB: 1, logMaxFiles: 1, tmpBytes: 1,
    deadlineMs: 1, controlTimeoutMs: 1, outputBytes: 1 }, git: { gitExecutable: 'git', timeoutMs: 1 }, adoption: { targets: [], ...(workPermit === undefined ? {} : { workPermit }) } })?.adoption;
  expect(execution()).not.toHaveProperty('workPermit');
  const value = { schemaVersion: 1, enabled: true, validityMs: 3_600_000 }; expect(execution(value)?.workPermit).toEqual(value); expect(execution({ ...value, coveredClasses: 'small-and-feature' })?.workPermit).toMatchObject({ coveredClasses: 'small-and-feature' });
  expect(execution({ ...value, alwaysAskPaths: ['pricing/**'] })?.workPermit).toMatchObject({ alwaysAskPaths: ['pricing/**'] });
  for (const bad of ['', '/etc/**', 'a\u200bb']) expect(() => execution({ ...value, alwaysAskPaths: [bad] })).toThrow();
  for (const bad of [{ ...value, schemaVersion: 2 }, { ...value, validityMs: 1 }, { ...value, validityMs: 86_400_001 }, { ...value, target: 'refs/heads/main' }, ...['design', 'architecture', 'security-critical', 'test', 'feature'].map(coveredClasses => ({ ...value, coveredClasses }))]) expect(() => execution(bad)).toThrow();
  const query = { schemaVersion: 1, scopeId: 's', commandId: 'c' };
  expect(queueExecuteSchema.safeParse({ ...query, permit: true }).success).toBe(true);
  for (const bad of [{ ...query, permit: false }, query, { ...query, permit: true, grantedBy: 'me' }]) expect(queueExecuteSchema.safeParse(bad).success).toBe(false);
});

it('a permit can only name the registered, listed and unprotected delivery branch', () => {
  const ref = 'refs/heads/dogfood/adopted', at = (baseRef: string, targets: string[], protectedTargets: string[] = []) => workPermitTargetRef({ workTargets: { targets: [{ baseRef }] }, adoption: { targets, protectedTargets } } as never);
  expect(at(ref, [ref])).toBe(ref); expect(workPermitTargetRef(undefined as never)).toBeNull();
  expect([at(ref, []), at(ref, [ref], [ref]), at('refs/heads/main', ['refs/heads/main'])]).toEqual([null, null, null]);
});

// Review REV-322 (2026-12-26).
it('the window\'s own yes answers the port\'s card only while both say the same about the refused parts', () => {
  const consent = { operation: 'adopt-integration', scopeId: 's', runId: 'r', taskId: 't', commandId: 'c' } as const, view = { ...consent, files: [] }, no = [{ taskId: 'a', how: 'declined' }] as const;
  const same = (shown: unknown, asked: unknown) => consentMatches({ ...consent, ...(shown ? { carries: shown } : {}) } as DeliveryConsent, { ...view, ...(asked ? { carries: asked } : {}) } as never);
  expect([same(undefined, undefined), same(no, no), same('unknown', 'unknown')]).toEqual([true, true, true]);
  expect([same(undefined, no), same(no, undefined), same('unknown', no), same(undefined, 'unknown'), same(no, [{ taskId: 'a', how: 'set-aside' }])]).toEqual([false, false, false, false, false]);
});

const title = 'Delivery · ORDER-TASK';
const waitingTicket = () => targetQueueViewSchema.parse({ schemaVersion: 1, commandId: 'ticket', identity: { scopeId: 's', runId: 'r', taskId: 'task', attemptId: 'a', generation: 1, layoutRevision: 'l' }, operation: 'delivery', target: { kind: 'git-ref', id: 'refs/heads/x' }, display: { schemaVersion: 1, labelKey: 'queue.git.target', basisKey: 'queue.git.basis', versionKey: 'queue.git.version', prepareActionKey: 'queue.git.prepare' },
    state: 'awaiting-confirmation', outcome: null, revision: 0, observedAt: 0, freshness: 'last-known', position: 1, nextAction: 'confirm-batch', responsibility: 'service', basis: null, verification: null, evidenceRefs: [] });

it('the automatic /do card opens once when u passes during the first read of t', async () => {
  const { port } = recordingPort({ targets: [] }), labels = { ...WORKLINE_TEST_LABELS, work: workSurfaceLabels('en'), delivery: deliveryWindowLabels('en') };
  const job = awaiting(), tasks = ['t', 'u'].map(id => ({ ...awaiting('r', 'Part ' + id).tasks[0]!, id })), current = { ...job, tasks };
  const waiting = waitingTicket(), t = { ...waiting, identity: { ...waiting.identity, taskId: 't' } };
  const pass = Promise.withResolvers<void>(), confirm = vi.fn(async () => { throw new Error('unexpected confirmation'); });
  let delivered = false;
  port.ask = deliveryAskClient({ carriesPermit: async () => true, queued: async () => true, interactive: async () => {}, direct: async () => null,
    call: async (_, input) => {
      if ((input as { taskId: string }).taskId === 'u') { await pass.promise; return { state: 'delivering' }; }
      return { state: 'asked', commandId: t.commandId, reason: 'rule' };
    } });
  port.queue = { reattempt: async () => false, prepareCurrent: async () => { throw new Error('unexpected enqueue'); }, confirm,
    inspect: async () => { await pass.promise; return delivered ? t : { ...t, state: 'queued', nextAction: 'wait-service' }; } };
  const ledger = { scopeId: 's', workerHeartbeatMs: 25, listRunIds: async () => ['r'], inspectRun: async () => current,
    listWorkers: async () => ({ schemaVersion: 1, scopeId: 's', sources: [] }), listApprovalPage: async () => ({ items: [], nextAfter: null }) };
  const shown = mountWorkline({ labels, ledger, pollMs: 25, maxTrackedRuns: 4, delivery: { port, confirmTimeoutMs: 60_000 }, decisionArmMs: DECISION_ARM_DEFAULT,
    doPlan: { planning: 'PLANNING', cancelHint: 'CANCEL', requestHint: 'REQUEST', lines: () => ['PLAN-RESULT'],
      plan: async () => ({ schemaVersion: 1, run: current, proposal: { status: 'accepted', approval: null } }) } } as never, 160, { rows: 48 });
  const sees = (text: string) => until(() => shown.stdout.frame.includes(text), text);
  try {
    shown.stdin.write('/do ship it\r'); await sees(labels.delivery.loading);
    pass.resolve(); await sees('under your permit: Part u'); await sees('Part t · Queued'); expect(shown.stdout.frame).not.toContain('Delivery · Part t');
    shown.stdin.write('y'); await sees('> y'); delivered = true;
    await sees('Awaiting human confirmation'); expect(shown.stdout.frame).toContain('Delivery · Part t');
    shown.stdin.write('y'); await sees('> yy'); expect(confirm).not.toHaveBeenCalled();
    shown.stdin.write('\u000f'); await settle(DECISION_ARM_DEFAULT + 60); shown.stdin.write('\u001b');
    await sees('waits for your answer'); await settle(120); expect(shown.stdout.frame).not.toContain('Delivery · Part t');
  } finally { pass.resolve(); shown.instance.unmount(); }
});
// One failed read of the terminal's own beat must not end the permit for a part: only the person's own opening asks as the person.
it.each([['passes', false], ['stays', true]] as const)('a part the permit delivers is never asked about as its person\'s choice when the terminal\'s own read fails and the failure %s', async (_name, stays) => {
  const { port } = recordingPort({ targets: [] }), labels = { ...WORKLINE_TEST_LABELS, work: workSurfaceLabels('en'), delivery: deliveryWindowLabels('en') }, sent: string[] = [];
  let failing = false, failed = 0, beat: (text: string | null) => void = () => {};
  port.ask = deliveryAskClient({ carriesPermit: async () => { if (failing) { failing = stays; failed++; throw ErrorRegistry.createError('RUN_STORE_CONFLICT'); } return true; }, queued: async () => true, interactive: async () => {}, direct: async () => null, carries: async () => null,
    call: async (_, input) => { const { ask } = input as { ask: string }; sent.push(ask); return ask === 'offer' ? { state: 'delivering' } : { state: 'asked', reason: null, commandId: null }; } });
  const ledger = { scopeId: 's', workerHeartbeatMs: 25, listRunIds: async () => ['r'], inspectRun: async () => awaiting(), listWorkers: async () => ({ schemaVersion: 1, scopeId: 's', sources: [] }), listApprovalPage: async () => ({ items: [], nextAfter: null }) };
  const shown = mountWorkline({ labels, ledger, pollMs: 25, maxTrackedRuns: 4, delivery: { port, confirmTimeoutMs: 60_000 }, permitDelivered: (listener: typeof beat) => { beat = listener; return () => {}; },
    doPlan: { planning: 'PLANNING', cancelHint: 'CANCEL', requestHint: 'REQUEST', lines: () => ['PLAN-RESULT'], plan: async () => ({ schemaVersion: 1, run: awaiting(), proposal: { status: 'accepted', approval: null } }) } } as never, 160, { rows: 48 });
  try {
    shown.stdin.write('/do ship it\r'); await until(() => shown.stdout.frame.includes('under your permit: ORDER-TASK'), 'the permit carries it');
    failing = true; beat(null); await until(() => failed > 0, 'the failed read');
    if (stays) await until(() => shown.stdout.frame.includes(title), 'the refusal in its window'); // the person still learns of it
    else { await until(() => sent.length > 1, 'the next question'); await settle(60); expect(shown.stdout.frame).not.toContain(title); beat(null); await until(() => sent.length > 2, 'the next beat'); }
    await settle(60); expect(new Set(sent)).toEqual(new Set(['offer']));
  } finally { shown.instance.unmount(); }
});
it('a failed question about a permitted part wakes the watch, so the terminal asks again on its beat', async () => {
  const beats = vi.fn(), { port } = recordingPort({ targets: [] }); port.ask = async () => { throw ErrorRegistry.createError('QUEUE_ASK_NOT_RECORDED'); };
  const terminal = permitTerminal({ permitDeliveryQueue: vi.fn(), deliveryQueue: { listTargetQueue: async () => ({ schemaVersion: 1, records: [] }) } as never }, port, { scopeId: 's', pageSize: 4, armed: false, enabled: async () => true, queued: async () => true, locale: 'en', errorText: String, beatMs: 5 });
  terminal.subscribe!(beats);
  try {
    await settle(40); expect(beats).not.toHaveBeenCalled();
    await expect(terminal.port!.ask({ key: 'k', scopeId: 's', runId: 'r', taskId: 't', title: 'T' } as never, 'offer')).rejects.toMatchObject({ code: 'QUEUE_ASK_NOT_RECORDED' }); await until(() => beats.mock.calls.length > 0, 'a beat');
  } finally { terminal.stop(); }
});
it.each([['passes', false], ['stays', true], ['the person opens', 'opened']] as const)('a part whose permit could not be read opens no card and is said once beside another part\'s answers; a failure that %s', async (_name, stays) => {
  const { port } = recordingPort({ targets: [] }), labels = { ...WORKLINE_TEST_LABELS, work: workSurfaceLabels('en'), delivery: deliveryWindowLabels('en') }, sent: string[] = [];
  const job = awaiting(), current = { ...job, tasks: ['t', 'u'].map(id => ({ ...awaiting('r', 'Part ' + id).tasks[0]!, id })) };
  let blind = true, beat: (text: string | null) => void = () => {};
  port.ask = deliveryAskClient({ carriesPermit: async () => true, queued: async () => true, interactive: async () => {}, direct: async () => null, carries: async () => null,
    call: async (_, input) => { const { ask, taskId } = input as { ask: string; taskId: string }; sent.push(`${taskId}:${ask}`); if (taskId === 't' && blind) throw ErrorRegistry.createError('WORK_PERMIT_HOLD', { params: { reason: 'unreadable' } }); return { state: 'delivering' }; } });
  const ledger = { scopeId: 's', workerHeartbeatMs: 25, listRunIds: async () => ['r'], inspectRun: async () => current, listWorkers: async () => ({ schemaVersion: 1, scopeId: 's', sources: [] }), listApprovalPage: async () => ({ items: [], nextAfter: null }) };
  const shown = mountWorkline({ labels, ledger, pollMs: 25, maxTrackedRuns: 4, delivery: { port, confirmTimeoutMs: 60_000 }, permitDelivered: (listener: typeof beat) => { beat = listener; return () => {}; }, errorText: (error: unknown) => `SAID-${(error as { code?: string }).code}`,
    doPlan: { planning: 'PLANNING', cancelHint: 'CANCEL', requestHint: 'REQUEST', lines: () => ['PLAN-RESULT'], plan: async () => ({ schemaVersion: 1, run: current, proposal: { status: 'accepted', approval: null } }) } } as never, 160, { rows: 48 });
  const asked = (id: string) => sent.filter(one => one === `${id}:offer`).length;
  try {
    shown.stdin.write('/do ship it\r'); await until(() => asked('t') > 0 && shown.stdout.frame.includes('under your permit: Part u'), 'the first answers');
    for (let n = 2; n < 5; n++) { await settle(30); beat(null); await until(() => asked('t') >= n && asked('u') >= n, `beat ${n}`); }
    await settle(60); expect(shown.stdout.frame).not.toContain('Delivery · Part t'); expect(shown.stdout.frame.split('QUEUE_ASK_NOT_RECORDED')).toHaveLength(2);
    if (stays === 'opened') { // the person's own window says the failure from now on; the beat asks no more
      shown.stdin.write('/deliver\r'); await until(() => shown.stdout.frame.includes('> Part t'), 'the list'); shown.stdin.write('\r'); await until(() => shown.stdout.frame.includes('Delivery · Part t'), 'its window'); await settle(60);
      const now = asked('t'); for (let n = 0; n < 3; n++) { beat(null); await settle(30); } expect(asked('t')).toBe(now); return;
    }
    if (stays) { // after the last beat its window opens with the error, and the beat asks no more; nothing was asked as the person's own choice
      for (let n = asked('t'); n < 16; n++) { beat(null); await until(() => asked('t') > n, `beat ${n}`); await settle(5); }
      await until(() => shown.stdout.frame.includes('Delivery · Part t'), 'its window'); await settle(60); const now = asked('t'); for (let n = 0; n < 3; n++) { beat(null); await settle(30); }
      expect(asked('t')).toBe(now); expect(sent.every(one => one.endsWith(':offer'))).toBe(true); return;
    }
    blind = false; beat(null); await until(() => shown.stdout.frame.includes('under your permit: Part t'), 'the permit carries it'); expect(sent.every(one => one.endsWith(':offer'))).toBe(true);
  } finally { shown.instance.unmount(); }
});
/** The real terminal with one finished part of a job with a permit; its card opens with /deliver, on the part's ticket when it has one. */
async function openCard(ticket: boolean, decline: () => Promise<'dropped' | 'none' | 'started' | 'delivered' | 'published'>, change: (recorded: ReturnType<typeof recordingPort>) => void = () => {}, asked: object = {}, step = ticket ? 'Awaiting human confirmation' : 'note.txt', decisionArmMs = 0, confirmTimeoutMs = 60_000, locale: 'en' | 'tr' = 'en') {
  const recorded = recordingPort({ targets: ['refs/heads/x'] }), { port } = recorded, labels = { ...WORKLINE_TEST_LABELS, windows: SLASH_WINDOW_TEST_LABELS, work: workSurfaceLabels('en'), delivery: deliveryWindowLabels(locale) };
  port.ask = async ({ scopeId, runId, taskId }) => ({ state: 'asked', asked: { scopeId, runId, taskId, reason: null, commandId: ticket ? 'ticket' : null, permit: true, ...asked } }) as never;
  port.decline = decline;
  const view = waitingTicket();
  port.queue = { reattempt: async () => false, prepareCurrent: async () => view, inspect: async () => view, confirm: async () => { throw new Error('unused'); } } as never; if (!ticket) delete port.queue; change(recorded);
  const ledger = { scopeId: 's', workerHeartbeatMs: 25, listRunIds: async () => ['r'], inspectRun: async () => awaiting(), listWorkers: async () => ({ schemaVersion: 1, scopeId: 's', sources: [] }), listApprovalPage: async () => ({ items: [], nextAfter: null }) };
  let beat: (text: string, part: object, ticket: string | null) => void = () => {};
  const shown = mountWorkline({ labels, ledger, pollMs: 25, maxTrackedRuns: 4, delivery: { port, confirmTimeoutMs }, decisionArmMs, permitDelivered: (listener: typeof beat) => { beat = listener; return () => {}; } } as never, 160, { rows: 48 });
  shown.stdin.write('/deliver\r'); if (step !== 'Verifying candidate') await until(() => shown.stdout.frame.includes(locale === 'tr' ? 'Teslim · ORDER-TASK' : title) && !shown.stdout.frame.includes(labels.delivery.loading), 'card'); await until(() => shown.stdout.frame.includes(step), 'its step');
  return { ...shown, view, /** What the watch says when this ticket of the card's part waits. */ waits: (id: string | null = 'ticket', taskId = 'task', text = 'WAITS-LINE') => beat(text, { scopeId: 's', runId: 'r', taskId }, id) };
}
it.each([['its ticket', true], ['its preview', false]] as const)('closing the terminal while a part\'s card stands on %s is no answer: no No is sent', async (_step, ticket) => {
  let sent = 0; const shown = await openCard(ticket, async () => { sent++; return 'dropped'; });
  shown.instance.unmount(); await settle(80); expect(sent).toBe(0);
});
it.each(['en', 'tr'] as const)('shows a delivery that finished before No in %s', async locale => {
  const shown = await openCard(true, async () => 'delivered', undefined, { permit: false }, locale === 'tr' ? 'İnsan onayı bekliyor' : undefined, 0, undefined, locale);
  try {
    await settle(40); shown.stdin.write('n');
    await until(() => !shown.stdout.frame.includes('ORDER-TASK') || /Delivered:|Teslim edildi:|No was recorded|Hayır kaydedildi/u.test(shown.stdout.text), 'the answer');
    expect(shown.stdout.text).toContain(locale === 'en' ? 'Delivered: ORDER-TASK' : 'Teslim edildi: ORDER-TASK');
    expect(shown.stdout.text).not.toMatch(/No was recorded|Hayır kaydedildi|Nothing was delivered|Hiçbir şey teslim edilmedi/iu);
  } finally { shown.instance.unmount(); }
});
it.each([['dropped', 'It left the delivery queue'], ['none', 'No ticket of it was waiting']] as const)('a no says what became of the ticket (%s)', async (left, text) => {
  const shown = await openCard(true, async () => left); try { await settle(40); shown.stdin.write('n');
    await until(() => shown.stdout.text.replace(/[│┃\s]+/gu, '').includes(text.replace(/\s+/gu, '')), 'what the no did'); } finally { shown.instance.unmount(); }
});
/** The part's exact cards over the real queue client and a service that records what reaches it. */
function serviceCards(f: ReturnType<typeof recordingPort>, expiresIn = 60_000, changes = ['note.txt'], refusal = 'DELIVERY_CONFIRMATION_DECLINED', executing?: Promise<void>, outcome?: object) {
  const sent: string[] = [], queue = f.port.queue as unknown as { inspect(): Promise<object>; confirm: unknown }; let step = 'publish';
  const confirm = runtimeTargetQueueTerminal((async (operation: string, input: { answer?: string; operation?: string }) => {
    if (operation === 'inspectTargetQueue') return { schemaVersion: 1, record: await queue.inspect() };
    if (operation === 'challengeTargetQueue') return { ...consentOf(undefined, changes), digest: (step = input.operation!) === 'publish' ? 'd'.repeat(64) : 'e'.repeat(64), operation: step, expiresAt: Date.now() + expiresIn, capability: 'C'.repeat(43) };
    sent.push(input.answer ? `${input.answer}:${step}` : 'execute'); if (input.answer === 'decline') throw ErrorRegistry.createError(refusal);
    if (!input.answer) await executing;
    return input.answer ? { schemaVersion: 1, digest: (input as { digest?: string }).digest, allowed: true } : outcome ?? { settledPrefix: 1, items: [{ commandId: 'ticket', published: true, state: 'settled' }] };
  }) as never, async () => {});
  queue.confirm = (scopeId: string, commandId: string, ask: (view: unknown, summaries: unknown[]) => Promise<never>) => confirm({ schemaVersion: 1, scopeId, commandId }, view => ask(view, []));
  return sent;
}
it('a successful queue answer releases the input and leaves one delivery line even if the last read still asks', async () => {
  let release!: () => void, sent: string[] = []; const executing = new Promise<void>(resolve => { release = resolve; });
  const shown = await openCard(true, async () => 'none', f => { sent = serviceCards(f, undefined, undefined, undefined, executing); });
  try {
    for (const next of [CARDS.publish, CARDS.adopt]) {
      await settle(50); shown.stdin.write('y'); await until(() => shown.stdout.frame.includes(next), next);
    }
    await settle(50); shown.stdin.write('y'); await until(() => sent.includes('execute'), 'execution');
    shown.stdin.write('draft'); await until(() => shown.stdout.frame.includes('> draft'), 'input while executing');
    expect(shown.stdout.frame).toContain('Delivering…');
    release(); await until(() => shown.stdout.frame.includes('Delivered: ORDER-TASK'), 'receipt');
    expect(shown.stdout.frame).not.toMatch(/refresh queue|Delivery · ORDER-TASK/u);
    expect(shown.stdout.frame).not.toContain('Delivering…');
    expect(shown.stdout.frame).toContain('Delivered: ORDER-TASK');
    expect(shown.stdout.frame).toContain('> draft');
    expect(shown.stdout.frame.split('Delivered: ORDER-TASK')).toHaveLength(2);
  } finally { release(); shown.instance.unmount(); }
});
it.each(['unknown', 'offline', 'disconnected', 'reason', 'partial', 'error'])('the last yes never takes the draft back when execution returns %s', async how => {
  const settled = { commandId: 'ticket', state: 'settled', published: true };
  const uncertain = how === 'unknown' || how === 'offline';
  const outcome = uncertain ? { settledPrefix: 0, items: [{ ...settled, state: 'unknown' }] }
    : { settledPrefix: 1, items: how === 'partial' ? [settled, { commandId: 'other', state: 'refused', published: false, reason: 'QUEUE_CONFLICT' }] : [{ ...settled, reason: 'QUEUE_RECOVERY_REQUIRED' }] };
  let release!: () => void, sent: string[] = [], done = false, delivered = !uncertain, offline = how === 'offline' || how === 'disconnected';
  const gate = new Promise<void>(resolve => { release = resolve; }).then(() => { done = true; if (how === 'disconnected') throw ErrorRegistry.createError('LOCAL_RUNTIME_UNAVAILABLE'); if (how === 'error') throw ErrorRegistry.createError('QUEUE_CONFLICT'); });
  const shown = await openCard(true, async () => 'none', f => {
    sent = serviceCards(f, undefined, undefined, undefined, gate, outcome);
    const queue = f.port.queue as unknown as { inspect(): Promise<object> }, { inspect } = queue;
    queue.inspect = async () => {
      if (done && offline) throw ErrorRegistry.createError('LOCAL_RUNTIME_UNAVAILABLE');
      const before = await inspect();
      if (!done) return before;
      return delivered ? { ...before, state: 'settled', outcome: 'adopted', nextAction: 'inspect-receipt' }
        : { ...before, state: 'reconciling', responsibility: 'reconciler', nextAction: 'watch-reconciliation' };
    };
  });
  try {
    for (const next of [CARDS.publish, CARDS.adopt]) { await settle(50); shown.stdin.write('y'); await until(() => shown.stdout.frame.includes(next), next); }
    await settle(50); shown.stdin.write('y'); await until(() => sent.includes('execute') && !shown.stdout.frame.includes(CARDS.adopt), 'the answered card to leave the screen');
    shown.stdin.write('draft '); await settle(60); release(); await settle(150);
    for (const key of 'nyr') { shown.stdin.write(key); await settle(45); }
    expect(shown.stdout.frame).toContain('> draft nyr');
    expect(shown.stdout.frame).not.toMatch(/refresh queue|Delivery · ORDER-TASK|Delivering…/u);
    if (how === 'error') { expect(shown.stdout.frame).toContain('This yes does not count'); return; }
    if (how === 'unknown') {
      expect(shown.stdout.frame).toContain('Reconciling');
      expect(shown.stdout.frame).not.toContain('Watch reconciliation');
    }
    if (offline) expect(shown.stdout.frame).not.toContain('Delivered: ORDER-TASK');
    offline = false; delivered = true;
    await until(() => shown.stdout.frame.includes('Delivered: ORDER-TASK'), 'settlement');
    if (how === 'reason') expect(shown.stdout.frame).not.toContain('Reconcile it before continuing');
    expect(shown.stdout.frame).not.toContain('ORDER-TASK · awaiting delivery');
    if (how === 'partial') expect(shown.stdout.frame).toContain('other: refused');
    shown.stdin.write('\u001b'); await settle(100);
    expect(shown.stdout.frame.split('Delivered: ORDER-TASK')).toHaveLength(2);
    expect(shown.stdout.frame.split('Delivered: ORDER-TASK').at(-1)).not.toMatch(/outcome not known|refresh queue/u);
  } finally { release(); shown.instance.unmount(); }
});
const TIME_UP = 'Time is up', LEFT = 'ORDER-TASK (job r) waits for your answer', CARDS = { publish: 'Publish delivery references', adopt: 'Adopt the verified prefix' } as const;
it.each((['publish', 'adopt'] as const).flatMap(step => ([['its time runs out', ''], ['Esc', '\u001b'], ['Enter', '\r'], ['Ctrl+C', '\u0003'], ['the terminal closes', null], ['n', 'n']] as const).map(([how, key]) => [step, how, key] as const)))('the %s card when %s: only n is a No; anything else sends none, moves nothing and leaves the part to a later yes', async (step, how, key) => {
  let sent: string[] = [], noes = 0; const timeout = key === '' ? 1200 : 60_000, open = (ms: number) => openCard(true, async () => { noes++; return 'dropped'; }, f => { sent = serviceCards(f); }, {}, undefined, 0, ms), shown = await open(timeout);
  const has = (text: string) => bare(shown.stdout.frame).includes(bare(text)), yes = async (from: typeof shown, card: string) => { await settle(40); from.stdin.write('y'); await until(() => bare(from.stdout.frame).includes(bare(card)), card); };
  try {
    await yes(shown, CARDS.publish); if (step === 'adopt') await yes(shown, CARDS.adopt); expect(has('Time left to answer')).toBe(true); await settle(40);
    if (key === null) shown.instance.unmount(); else if (key) shown.stdin.write(key);
    const allowed = step === 'adopt' ? ['allow:publish'] : [];
    if (key === 'n') { await until(() => noes === 1, 'the no'); expect(sent).toEqual([...allowed, `decline:${step}`]); return; }
    if (key === '') { await until(() => has(TIME_UP), 'the time is up'); expect(has('c'.repeat(20))).toBe(true); for (const late of ['y', 'n']) { shown.stdin.write(late); await settle(60); } shown.stdin.write('r'); }
    await settle(80); expect(sent).toEqual(allowed); expect(noes).toBe(0);
    const next = key === null ? await open(60_000) : shown; if (key === null) sent.length = 0;
    if (key !== null) await until(() => has('Awaiting human confirmation') && !has(CARDS[step]), 'the ticket again');
    await yes(next, CARDS.publish); await yes(next, CARDS.adopt); await settle(40); next.stdin.write('y'); await until(() => sent.at(-1) === 'execute', 'the delivery');
    expect(sent.slice(key === null ? 0 : allowed.length)).toEqual(['allow:publish', 'allow:adopt', 'execute']); expect(noes).toBe(0); if (key === null) next.instance.unmount();
  } finally { if (key !== null) shown.instance.unmount(); }
});
// K1: without a permit the ticket stays (known-limits), and the screen says what the no did only when the service says that it recorded it.
const NO_KEPT = 'Your No was recorded. Nothing was delivered. The ticket is still waiting', NOT_TAKEN = 'The queue did not take this card';
it.each([['n', 'DELIVERY_CONFIRMATION_DECLINED', NO_KEPT], ['n', 'QUEUE_CONFIRMATION_REQUIRED', NOT_TAKEN], ['n', 'LOCAL_RUNTIME_TRANSPORT', null], ['\u001b', '', null], ['', '', TIME_UP]] as const)('a job without a permit, %j on the exact card (the service: %s)', async (key, refusal, text) => {
  for (const step of ['publish', 'adopt'] as const) {
    let sent: string[] = [], noes = 0; const shown = await openCard(true, async () => { noes++; return 'dropped'; }, f => { sent = serviceCards(f, undefined, undefined, refusal); }, { permit: false }, undefined, 0, key === '' ? 1200 : 60_000);
    const said = (words: string) => bare(shown.stdout.text).includes(bare(words)), yes = async (card: string) => { await settle(40); shown.stdin.write('y'); await until(() => bare(shown.stdout.frame).includes(bare(card)), card); };
    try {
      await yes(CARDS.publish); if (step === 'adopt') await yes(CARDS.adopt); await settle(40); if (key) shown.stdin.write(key);
      if (text) await until(() => said(text), text); await settle(80);
      expect(sent.filter(value => value.startsWith('decline'))).toEqual(key === 'n' ? [`decline:${step}`] : []); expect(sent).not.toContain('execute'); expect(noes).toBe(0);
      expect(said(NO_KEPT)).toBe(text === NO_KEPT); expect(said(NOT_TAKEN)).toBe(text === NOT_TAKEN);
      if (text === NO_KEPT) { expect(shown.stdout.frame).not.toContain(title); shown.stdin.write('/deliver\r'); await until(() => shown.stdout.frame.includes('Awaiting human confirmation'), 'the waiting ticket again'); }
    } finally { shown.instance.unmount(); }
  }
});
// REV-356: the target can move while the card is open: the no is recorded, but its ticket may have stopped, and its state may be unreadable or never come.
it.each([['stopped', 'The ticket no longer waits for an answer', 'Next:'], ['unreadable', 'could not be read', ''], ['silent', 'could not be read', '']] as const)('a recorded no without a permit whose ticket is %s never says that it waits', async (how, text, next) => {
  let sent: string[] = []; const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation(ms => { expect(ms).toBeLessThanOrEqual(5000); return AbortSignal.abort(new Error('bound')); });
  const shown = await openCard(true, async () => 'dropped', f => { sent = serviceCards(f); const queue = f.port.queue as unknown as { inspect(scope?: string, id?: string, signal?: AbortSignal): Promise<object> }, { inspect } = queue;
    queue.inspect = async (_scope, _id, signal) => { if (!sent.includes('decline:publish')) return inspect(); if (how === 'stopped') return { ...await inspect(), state: 'parked', position: null, responsibility: 'human', nextAction: 'prepare-current' };
      if (how === 'silent') { if (!signal) return new Promise(() => {}); signal.throwIfAborted(); } throw ErrorRegistry.createError('LOCAL_RUNTIME_UNAVAILABLE'); }; }, { permit: false });
  try {
    await settle(40); shown.stdin.write('y'); await until(() => bare(shown.stdout.frame).includes(bare(CARDS.publish)), 'the card'); await settle(40); shown.stdin.write('n');
    await until(() => bare(shown.stdout.text).includes(bare(text)), text); const said = bare(shown.stdout.text);
    expect(said).toContain(bare('Your No was recorded.')); expect(said).toContain(bare(next)); expect(said).not.toContain(bare('still waiting')); expect(said).not.toContain(bare(NOT_TAKEN)); expect(shown.stdout.frame).not.toContain(title);
  } finally { shown.instance.unmount(); timeout.mockRestore(); }
});
it.each([0, 1, 2, 3])('one y as soon as an exact card is on the screen counts: starting its clock changes nothing the person answers (%i)', async turns => {
  let sent: string[] = [], pressed = ''; const shown = await openCard(true, async () => 'dropped', f => { sent = serviceCards(f); }), write = shown.stdout.write.bind(shown.stdout);
  const press = (left: number) => { if (left) setImmediate(press, left - 1); else shown.stdin.write('y'); };
  shown.stdout.write = ((...input: Parameters<typeof write>) => { const done = write(...input), card = Object.values(CARDS).find(text => bare(shown.stdout.frame).includes(bare(text))); if (card && card !== pressed) { pressed = card; press(turns); } return done; }) as typeof write;
  try { await settle(40); shown.stdin.write('y'); await until(() => sent.at(-1) === 'execute', 'both answers', 150); expect(sent).toEqual(['allow:publish', 'allow:adopt', 'execute']); } finally { shown.instance.unmount(); }
});
it('the service\'s earlier end of a card counts, and the card names it', async () => {
  let sent: string[] = []; const shown = await openCard(true, async () => 'dropped', f => { sent = serviceCards(f, 400); });
  try { await settle(40); shown.stdin.write('y'); await until(() => shown.stdout.frame.includes(TIME_UP), 'the service\'s time is up', 5_000); expect(sent).toEqual([]); } finally { shown.instance.unmount(); }
});
// Review REV-352, P1: the time runs out while the first page of a long card is read; what the card offers there works there.
it.each(['r', '\u001b'] as const)('a long card whose time ran out on its first page: r opens the current card, which delivers, and Esc closes it; y and n decide nothing (%j)', async key => {
  let sent: string[] = [], noes = 0; const files = Array.from({ length: 90 }, (_, index) => `file-${String(index).padStart(2, '0')}.txt`), last = 'already adopted items remain adopted';
  const shown = await openCard(true, async () => { noes++; return 'dropped'; }, f => { sent = serviceCards(f, 60_000, files); }, {}, undefined, 0, 1500), has = (text: string) => bare(shown.stdout.frame).includes(bare(text));
  const press = async (text: string) => { await settle(60); shown.stdin.write(text); }, down = async () => { for (let page = 0; page < 12 && !has(last); page++) { await press('\u001b[6~'); await settle(30); } expect(has(last)).toBe(true); };
  try {
    await press('y'); await until(() => has(CARDS.publish), 'the first page'); await until(() => has(TIME_UP), 'the time is up'); expect(has(last)).toBe(false);
    for (const late of ['y', 'n']) await press(late); await settle(60); expect(has(TIME_UP)).toBe(true); expect(sent).toEqual([]);
    await press(key); if (key !== 'r') { await until(() => !has(TIME_UP), 'closed'); expect([sent, noes]).toEqual([[], 0]); return; }
    await until(() => has('Awaiting human confirmation') && !has(TIME_UP), 'the current ticket');
    for (const card of [CARDS.publish, CARDS.adopt]) { await press('y'); await until(() => has(card), card); await down(); }
    await press('y'); await until(() => sent.at(-1) === 'execute', 'the delivery'); expect(sent).toEqual(['allow:publish', 'allow:adopt', 'execute']); expect(noes).toBe(0);
  } finally { shown.instance.unmount(); }
});
it.each([['waits', 1, async () => false, LEFT, 'Independent parts'], ['has others behind it', 1, async () => true, 'Independent parts covered by your permit may go ahead', 'the parts behind it wait'], ['cannot be read', 0, async () => false, 'Its state could not be read', LEFT]] as const)('Esc on a part\'s ticket sends no No and says how it stands: it %s', async (_how, readable, behind, text, never) => {
  let noes = 0, away = false; const shown = await openCard(true, async () => { noes++; return 'dropped'; }, f => { const queue = f.port.queue as unknown as { inspect(): Promise<object>; behind: unknown }, { inspect } = queue; queue.behind = behind; queue.inspect = async () => { if (away) throw ErrorRegistry.createError('LOCAL_RUNTIME_UNAVAILABLE'); return inspect(); }; });
  try { away = !readable; await settle(40); shown.stdin.write('\u001b'); await until(() => !shown.stdout.frame.includes(title) && bare(shown.stdout.text).includes(bare(text)), 'how it stands'); expect(noes).toBe(0); if (never) expect(bare(shown.stdout.text)).not.toContain(bare(never)); } finally { shown.instance.unmount(); }
});
it('Esc on a ticket that stopped meanwhile, its permit over (#349), names its next step and never says that it waits for an answer', async () => {
  let stopped = false; const shown = await openCard(true, async () => 'dropped', f => { const queue = f.port.queue as unknown as { inspect(): Promise<object> }, { inspect } = queue; queue.inspect = async () => ({ ...await inspect(), ...(stopped ? { state: 'parked', position: null, responsibility: 'human', nextAction: 'prepare-current' } : {}) }); });
  try { stopped = true; await settle(40); shown.stdin.write('\u001b'); await until(() => /Next: (Re-)?prepare/iu.test(shown.stdout.text), 'its next step'); expect(bare(shown.stdout.text)).not.toContain(bare('waits for your answer')); } finally { shown.instance.unmount(); }
});
// Walk f936cfc, finding 1: the window stayed bound to a parked ticket it had made itself, also after a newer one existed.
/** The window's own ticket, made with y; `stop` is what the service then says of it, `current` the ticket it names when asked again. */
async function ownTicket(change: { asks?: string[]; current?: () => string | null; conflict?: () => boolean } = {}) {
  let stopped: object = {}; const made: string[] = [], other: string[] = [], asks = change.asks ?? [], lost = { next: false };
  const shown = await openCard(true, async () => { other.push('decline'); return 'none'; }, f => {
    const { port } = f, queue = port.queue as unknown as Record<string, unknown>, first = queue['inspect'] as () => Promise<object>, preview = port.preview, ask = port.ask;
    port.preview = async target => { if (change.conflict?.()) throw ErrorRegistry.createError('PATCH_BASE_ADVANCED'); return { ...await preview(target), queueTarget: 'refs/heads/x' }; };
    port.ask = async (part, how) => { asks.push(how); const answer = await ask(part, how) as { asked: object }; return { ...answer, asked: { ...answer.asked, commandId: change.current?.() ?? null } } as never; };
    const view = async (id: string) => ({ ...await first(), commandId: id, ...(id === made[0] ? { state: 'queued', nextAction: 'wait-service', ...stopped } : {}) });
    queue['inspect'] = async (_scope: string, id: string) => view(id);
    queue['prepareCurrent'] = async (_target: unknown, id: string, send?: { request?: object; sent?(request: object): void }) => { send?.sent?.(send.request ?? { identity: { scopeId: 's', runId: 'r', taskId: 'task', attemptId: 'a', generation: 1, layoutRevision: 'l' }, target: 'refs/heads/x', reattempt: false }); made.push(id); if (lost.next) throw ErrorRegistry.createError('LOCAL_RUNTIME_UNAVAILABLE'); return view(id); };
    queue['confirm'] = async () => { other.push('confirm'); throw new Error('unused'); };
    for (const name of ['deliver', 'adopt'] as const) port[name] = (async () => { other.push(name); throw new Error('unused'); }) as never;
  }, {}, 'note.txt');
  const has = (text: string) => bare(shown.stdout.frame).includes(bare(text)), press = async (key: string) => { await settle(40); shown.stdin.write(key); };
  await press('y'); await until(() => has('Queued'), 'its own ticket'); expect(has(title)).toBe(false); asks.length = 0;
  return { ...shown, has, press, made, other, asks, lost, stop: (fields: object) => { stopped = { position: null, ...fields }; } };
}
const PARKED = { state: 'parked', nextAction: 'prepare-current', responsibility: 'human', reason: 'QUEUE_AHEAD_REMOVED' }, REASK = 'r: ask again on the current base', PREPARE = 'y prepare a queue ticket';
it.each(['r', 'a reopen'] as const)('%s leaves a parked ticket of the person and asks again; it writes nothing before their new yes', async how => {
  const shown = await ownTicket(); try {
    shown.stop(PARKED); if (how === 'r') {
      shown.stop({ ...PARKED, nextAction: 'new-attempt' }); await shown.press('/deliver\r'); await until(() => shown.has('r: refresh queue'), 'inspection');
      shown.stop(PARKED); await shown.press('r');
    } else await shown.press('/deliver\r');
    await until(() => shown.has('note.txt') && shown.has(PREPARE), 'a new question'); expect(shown.asks).toEqual(['person']);
    expect(bare(shown.stdout.text)).toContain(bare('The part ahead of this one left the queue')); // the old ticket's end is said once
    await settle(80); expect([shown.made.length, shown.other]).toEqual([1, []]);
    await shown.press('y'); await until(() => shown.made.length === 2, 'the new ticket'); expect(shown.made[1]).not.toBe(shown.made[0]); expect(shown.other).toEqual([]);
  } finally { shown.instance.unmount(); }
});
// Review REV-360, P1: the target moved under the same file meanwhile, so the new preview is refused; that is a question too.
it.each(['r', 'a reopen'] as const)('%s on a parked ticket whose new preview is refused prepares nothing without a yes: r only reads again, n closes, y prepares one', async how => {
  let conflict = false; const shown = await ownTicket({ conflict: () => conflict }), ASK = 'Prepare a new queue ticket on the current base?', asked = () => until(() => shown.has(ASK), 'the question'); try {
    conflict = true; shown.stop(PARKED); if (how === 'r') {
      shown.stop({ ...PARKED, nextAction: 'new-attempt' }); await shown.press('/deliver\r'); await until(() => shown.has('r: refresh queue'), 'inspection');
      shown.stop(PARKED); await shown.press('r');
    } else await shown.press('/deliver\r');
    await asked(); for (const reads of [2, 3]) { await shown.press('r'); await settle(80); expect(shown.made).toHaveLength(1); await until(() => shown.asks.length === reads, 'read again'); await asked(); } await settle(80); expect([shown.made.length, shown.other]).toEqual([1, []]);
    await shown.press('n'); await until(() => !shown.stdout.frame.includes(title), 'n closes'); expect([shown.made.length, shown.other]).toEqual([1, []]);
    await shown.press('/deliver\r'); await asked(); await shown.press('y'); await until(() => shown.made.length === 2, 'the new ticket'); expect(shown.made[1]).not.toBe(shown.made[0]); expect(shown.other).toEqual([]);
  } finally { shown.instance.unmount(); }
});
// Second review of #360: on 40x10 End showed only the last rows of that question, and a y there prepared a ticket.
it.each(['en', 'tr'] as const)('on a small terminal a y prepares a ticket only while the whole question is on the screen (%s)', async locale => {
  const { port } = recordingPort({ targets: ['refs/heads/x'] }), words = deliveryWindowLabels(locale), question = bare(words.queue!.reprepareAsk), made: string[] = [];
  port.ask = async ({ scopeId, runId, taskId }) => ({ state: 'asked', asked: { scopeId, runId, taskId, reason: null, commandId: null, permit: true } }) as never; port.preview = async () => { throw ErrorRegistry.createError('PATCH_BASE_ADVANCED', { locale }); };
  port.queue = { reattempt: async () => false, prepareCurrent: async (_target: unknown, id: string) => { made.push(id); throw new Error('PREPARED'); }, inspect: async () => null, confirm: async () => { throw new Error('unused'); } } as never;
  const ledger = { scopeId: 's', workerHeartbeatMs: 25, listRunIds: async () => ['r'], inspectRun: async () => awaiting(), listWorkers: async () => ({ schemaVersion: 1, scopeId: 's', sources: [] }), listApprovalPage: async () => ({ items: [], nextAfter: null }) };
  const shown = mountWorkline({ labels: { ...WORKLINE_TEST_LABELS, windows: SLASH_WINDOW_TEST_LABELS, work: workSurfaceLabels(locale), delivery: words }, ledger, pollMs: 25, maxTrackedRuns: 4, fullscreen: true, delivery: { port, confirmTimeoutMs: 60_000 }, decisionArmMs: 0 } as never, 160, { rows: 48 });
  const whole = () => bare(shown.stdout.frame).includes(question), size = async (columns: number, rows: number) => { Object.assign(shown.stdout, { columns, rows }); shown.stdout.emit('resize'); await settle(120); }, press = async (key: string) => { shown.stdin.write(key); await settle(80); };
  try {
    await settle(80); await press('/deliver\r'); await until(whole, 'the question');
    await size(24, 10); await press('\u001b[F'); expect(whole()).toBe(false); await press('y'); expect(made).toEqual([]); expect(bare(shown.stdout.frame)).toContain(bare(words.cramped!.split('{total}')[0]!)); // it does not fit: enlarge
    await size(40, 10); await press('\u001b[H'); expect(whole()).toBe(false); await press('y'); expect(made).toEqual([]);
    await press('\u001b[F'); expect(whole()).toBe(true); await press('y'); await until(() => made.length === 1, 'prepared');
  } finally { shown.instance.unmount(); }
});
it('reopening a parked ticket opens the newer one the service names, without making another', async () => {
  let current: string | null = null; const shown = await ownTicket({ current: () => current }); try {
    current = 'made-by-the-cli'; shown.stop(PARKED); await shown.press('/deliver\r'); await until(() => shown.has('made-by-the-cli') && shown.has('Awaiting human confirmation'), 'the current ticket'); expect([shown.made.length, shown.other]).toEqual([1, []]);
  } finally { shown.instance.unmount(); }
});
it('a parked ticket whose effect may have started, and one the service prepares again, stay on the screen', async () => {
  const shown = await ownTicket(); try {
    for (const kept of [{ ...PARKED, responsibility: 'service', reason: null }, { ...PARKED, nextAction: 'new-attempt' }, { ...PARKED, delegation: { grantedBy: { id: 'h', issuer: 'os', subject: '1' }, runId: 'r', requeues: 0 } }]) {
      shown.stop(kept); await shown.press(shown.has(title) ? 'r' : '/deliver\r'); await until(() => shown.has('Parked'), 'the ticket'); await settle(80); expect(shown.has(REASK)).toBe(false); }
    expect([shown.asks, shown.made.length, shown.other]).toEqual([[], 1, []]);
  } finally { shown.instance.unmount(); }
});
it('a send whose outcome is not known keeps its id: neither r nor a reopen asks again', async () => {
  const shown = await ownTicket(); try {
    shown.stop(PARKED); await shown.press('/deliver\r'); await until(() => shown.has(PREPARE), 'a new question'); shown.lost.next = true; await shown.press('y'); await until(() => shown.made.length === 2 && shown.has('not known yet'), 'the lost send'); shown.asks.length = 0;
    await shown.press('r');
    // On a slow machine one Esc got lost behind the r (CI 2027-01-01, not reproduced); closing is not what this test is about.
    for (let n = 0; n < 5 && shown.stdout.frame.includes(title); n++) { await shown.press('\u001b'); await settle(300); }
    await until(() => !shown.stdout.frame.includes(title), 'closed'); await shown.press('/deliver\r'); await until(() => shown.has('not known yet'), 'still held');
    shown.lost.next = false; await shown.press('y'); await until(() => shown.made.length === 3, 'the same send'); expect(shown.made[2]).toBe(shown.made[1]); expect([shown.asks, shown.other]).toEqual([[], []]);
  } finally { shown.instance.unmount(); }
});
// Review REV-362, P1: a card that does not fit shows no question, so its n is not the person's No: neither when the ticket became ready by itself just now nor later.
it.each([['just as the question comes', 0], ['once its quiet period is over', DECISION_ARM_DEFAULT + 100]] as const)('on a terminal too small for the card an n %s only closes it; on a whole card it is a No', async (_when, wait) => {
  let noes = 0, state: object = { state: 'verifying', nextAction: 'wait-service' }, reads = 0; const shown = await openCard(true, async () => { noes++; return 'dropped'; }, f => { const queue = f.port.queue as unknown as { inspect(): Promise<object> }, { inspect } = queue; queue.inspect = async () => { reads++; return { ...await inspect(), ...state }; }; }, {}, 'Verifying candidate', DECISION_ARM_DEFAULT);
  const size = async (rows: number) => { Object.assign(shown.stdout, { rows }); shown.stdout.emit('resize'); await settle(120); }, ready = async () => { state = {}; const from = reads; await until(() => reads > from, 'the ticket read as ready'); await settle(60); };
  try {
    await ready(); shown.stdin.write('/deliver\r'); await until(() => shown.stdout.frame.includes(title), 'fresh card'); await size(5); await settle(DECISION_ARM_DEFAULT + 100); await settle(wait); expect(shown.stdout.frame).not.toContain('r: refresh queue'); shown.stdin.write('n'); await settle(150); expect(noes).toBe(0);
    await size(48); await until(() => bare(shown.stdout.text).includes(bare(LEFT)), 'left waiting'); expect(shown.stdout.frame).not.toContain(title);
    shown.stdin.write('/deliver\r'); await until(() => shown.stdout.frame.includes('Awaiting human confirmation'), 'the card'); await settle(DECISION_ARM_DEFAULT + 100); shown.stdin.write('n'); await until(() => noes === 1, 'the no');
  } finally { shown.instance.unmount(); }
});
it('a ticket found parked on opening says what r does', async () => {
  const shown = await openCard(true, async () => 'none', f => { const queue = f.port.queue as unknown as { inspect(): Promise<object> }, { inspect } = queue; queue.inspect = async () => ({ ...await inspect(), ...PARKED, position: null }); }, {}, 'Parked');
  try { const text = bare(shown.stdout.frame); for (const said of [REASK, 'The part ahead of this one left the queue', 'Responsible: Human']) expect(text).toContain(bare(said)); } finally { shown.instance.unmount(); }
});
// Second round: the person reads the current card, never what an earlier read of the part said.
const refused = [{ taskId: 'part-a', how: 'declined' }] as const, bare = (text: string) => text.replace(/[│┃\s]+/gu, ''), warning = bare('contains the change of part-a, which you said No to');
it.each(['deliver', 'adopt'] as const)('%s: a no given after the first yes shows the refused part\'s name on the card that asks again', async operation => {
  let calls: readonly string[] = [], again = false; const effect = operation === 'deliver' ? 'publish' : 'adopt:refs/heads/x';
  const shown = await openCard(false, async () => 'none', f => { calls = f.calls; const { deliver, adopt } = f.port;
    const twice = (answer: DeliveryAnswer): DeliveryAnswer => async view => { const first = await answer(view); if (first !== 'yes') return first; expect(bare(shown.stdout.text)).not.toContain(warning); again = true; return answer({ ...view, carries: refused }); };
    if (operation === 'deliver') f.port.deliver = (preview, ids, answer, ...rest) => deliver(preview, ids, twice(answer), ...rest); else f.port.adopt = (preview, done, to, id, answer, ...rest) => adopt(preview, done, to, id, twice(answer), ...rest); });
  try {
    await settle(40); shown.stdin.write('y'); if (operation === 'adopt') { await until(() => shown.stdout.frame.includes('refs/heads/x'), 'the branch step'); await settle(40); shown.stdin.write('y'); }
    await until(() => again && bare(shown.stdout.frame).includes(warning), 'the name on the current card'); expect(calls).not.toContain(effect);
    await settle(40); shown.stdin.write('y'); await until(() => calls.includes(effect), 'the yes to the current card');
  } finally { shown.instance.unmount(); }
});
const consentOf = (carries?: unknown, changes = ['note.txt']) => ({ schemaVersion: 1, digest: 'd'.repeat(64), operation: 'publish', expiresAt: Date.now() + 60_000, target: { kind: 'git-ref', id: 'refs/heads/x' }, display: { schemaVersion: 1, labelKey: 'queue.git.target', basisKey: 'queue.git.basis', versionKey: 'queue.git.version', prepareActionKey: 'queue.git.prepare' },
    items: [{ commandId: 'ticket', from: 'a'.repeat(40), to: 'b'.repeat(40), candidateDigest: 'c'.repeat(64), verificationReceipt: 'e'.repeat(64), changes, ...(carries ? { carries } : {}) }] });
it('the card of a ticket says it from the service\'s current answer, and a part brought back is no longer named', async () => {
  const answers: string[] = [];
  const shown = await openCard(true, async () => 'none', f => { (f.port.queue as { confirm: unknown }).confirm = async (_scope: string, _id: string, ask: (view: unknown, summaries: unknown[]) => Promise<string>) => { for (const carries of [undefined, refused, undefined]) answers.push(await ask(consentOf(carries), [])); return { settledPrefix: 0, items: [] }; }; }, { carries: refused });
  const card = (named: boolean) => until(() => shown.stdout.frame.includes('c'.repeat(20)) && bare(shown.stdout.frame).includes(warning) === named, `card, named: ${named}`);
  try { expect(bare(shown.stdout.frame)).toContain(warning); await settle(40); shown.stdin.write('y'); // BeUser R3 finding 6: the first card says it too
    for (const named of [false, true, false]) { await card(named); await settle(40); shown.stdin.write('y'); } await until(() => answers.length === 3, 'three answers'); expect(answers).toEqual(['yes', 'yes', 'yes']); } finally { shown.instance.unmount(); }
});
// BeUser R3 (2026-12-26): a question nobody can see, and a card that cannot be answered.
const lines = (shown: Awaited<ReturnType<typeof openCard>>) => shown.stdout.frame.split(/WAITS-LINE|ORDER-TASK \(job r\) waits for your answer/u).length - 1;
it('a part that waits without a card in this terminal is said once; one whose card stands here is not', async () => {
  const shown = await openCard(true, async () => 'dropped');
  try { shown.waits('ticket', 'task', 'CARD-HERE'); shown.waits('other-ticket', 'other'); await until(() => lines(shown) > 0, 'the line'); shown.waits('other-ticket', 'other', 'SAID-AGAIN'); await settle(80);
    expect(shown.stdout.text).not.toMatch(/CARD-HERE|SAID-AGAIN/u); expect(shown.stdout.frame).toContain(title); } finally { shown.instance.unmount(); }
});
const NOW = 'This part now waits for your answer: press r';
/** A card opened on an earlier step of its part: while its ticket was still being checked, or on its preview before it had one. `ready()`: the ticket now waits, and the watch says so. */
async function earlier(step: 'checked' | 'preview', decline: () => void) {
  let done = false; const shown = await openCard(true, async () => { decline(); return 'dropped'; }, f => { const { port } = f, { ask } = port, queue = port.queue as unknown as { inspect(): Promise<object> }, { inspect } = queue; queue.inspect = async () => ({ ...await inspect(), ...(done ? {} : { state: 'verifying', nextAction: 'wait-service' }) });
    if (step === 'preview') port.ask = async (...args) => { const answer = await ask(...args) as { asked: object }; return { ...answer, asked: { ...answer.asked, commandId: done ? 'ticket' : null } } as never; }; }, {}, step === 'checked' ? 'Verifying candidate' : 'note.txt', DECISION_ARM_DEFAULT);
  return { ...shown, ready: async () => { done = true; shown.waits(); if (step === 'checked') { await until(() => lines(shown) === 1, 'one notice'); shown.stdin.write('/deliver\r'); } await until(() => bare(shown.stdout.frame).includes(bare(step === 'checked' ? 'Awaiting human confirmation' : NOW)), 'what the open card says'); } };
}
it.each([['Esc', '\u001b'], ['closing the terminal', '']] as const)('a card open on its preview when a ticket of the part became ready stays as it is and says so; %s there is no answer to that ticket', async (_how, key) => {
  let noes = 0; const shown = await earlier('preview', () => { noes++; });
  try {
    await shown.ready(); shown.waits(); await settle(DECISION_ARM_DEFAULT + 100); expect(shown.stdout.frame).toContain('note.txt'); expect(shown.stdout.frame).not.toContain('Awaiting human confirmation'); expect(lines(shown)).toBe(0);
    if (key) { shown.stdin.write(key); await until(() => !shown.stdout.frame.includes('note.txt'), 'closed'); shown.waits(); await until(() => lines(shown) > 0, 'the part still waits'); } else shown.instance.unmount();
    await settle(80); expect(noes).toBe(0);
  } finally { shown.instance.unmount(); }
});
it('r there opens the current card with the usual quiet time, and a no on it is recorded', async () => {
  let noes = 0; const shown = await earlier('preview', () => { noes++; });
  try {
    await shown.ready(); await settle(DECISION_ARM_DEFAULT + 100); shown.stdin.write('r'); await until(() => shown.stdout.frame.includes('Awaiting human confirmation'), 'the current card'); expect(bare(shown.stdout.frame)).not.toContain(bare(NOW));
    shown.stdin.write('n'); await settle(80); expect(noes).toBe(0); expect(shown.stdout.frame).toContain('Awaiting human confirmation'); // too soon: swallowed
    await settle(DECISION_ARM_DEFAULT + 100); shown.stdin.write('n'); await until(() => noes === 1, 'the no');
  } finally { shown.instance.unmount(); }
});
it.each([['Esc', '\u001b'], ['n', 'n'], ['closing the terminal', '']] as const)('a ticket ready in the background reopens on request with the usual quiet time; %s: only an n after that is a no', async (_how, key) => {
  let noes = 0; const shown = await earlier('checked', () => { noes++; });
  try {
    await shown.ready(); expect(bare(shown.stdout.frame)).not.toContain(bare(NOW)); expect(lines(shown)).toBe(1);
    shown.stdin.write('n'); await settle(80); expect(noes).toBe(0); expect(shown.stdout.frame).toContain('Awaiting human confirmation'); // too soon: swallowed
    await settle(DECISION_ARM_DEFAULT + 100); if (key) shown.stdin.write(key); else shown.instance.unmount();
    if (key === 'n') await until(() => noes === 1, 'the no'); else { await settle(80); expect(noes).toBe(0); }
  } finally { shown.instance.unmount(); }
});
it('a ready part without a ticket is said where no card of it stands; the open card stays the current one', async () => {
  const shown = await openCard(false, async () => 'dropped');
  try { shown.waits(null); shown.waits(null, 'other', 'OTHER-LINE'); await until(() => shown.stdout.text.includes('OTHER-LINE'), 'the other part'); await settle(80); expect(lines(shown)).toBe(0); expect(bare(shown.stdout.frame)).not.toContain(bare(NOW)); } finally { shown.instance.unmount(); }
});
it.each([['QUEUE_CONFLICT', true, true], ['QUEUE_TARGET_BUSY', false, true], ['QUEUE_CONFIRMATION_REQUIRED', true, false], ['QUEUE_CONFLICT', true, true, 'tr']] as const)('refreshes one refused card without replaying input (%s, exact yes: %j, permit: %j)', async (code, yes, permit, locale = 'en') => {
  let confirms = 0, reads = 0, noes = 0;
  const shown = await openCard(true, async () => { noes++; return 'dropped'; }, f => {
    const queue = f.port.queue!, { inspect } = queue;
    queue.inspect = async (...args) => {
      if (confirms && ++reads === 1 && !yes) throw ErrorRegistry.createError('QUEUE_TARGET_BUSY');
      return { ...(await inspect(...args))!, basis: { observed: 'base', effective: confirms ? 'later' : 'base', candidate: 'next' } };
    };
    queue.confirm = async (_scope, _id, ask) => {
      confirms++;
      if (yes) expect(await ask(consentOf() as never, [])).toBe('yes');
      throw ErrorRegistry.createError(code);
    };
  }, { permit }, locale === 'tr' ? 'İnsan onayı bekliyor' : undefined, DECISION_ARM_DEFAULT, undefined, locale);
  try {
    const press = async () => { await settle(DECISION_REPEAT_MS + 150); shown.stdin.write('y'); };
    await press();
    if (yes) { await until(() => shown.stdout.frame.includes('c'.repeat(20)), 'the exact card'); await press(); }
    await until(() => shown.stdout.frame.includes(locale === 'tr' ? 'Başka bir iş' : 'another job'), 'the current card');
    expect(shown.stdout.frame).toContain(locale === 'tr' ? 'Başka bir iş teslim edildiği için kart yenilendi ve bu Evet sayılmadı.'
      : yes ? 'The card was refreshed after another job was delivered, so this yes does not count.' : 'Card refreshed because another job was delivered.');
    for (let i = 0; i < 8; i++) { shown.stdin.write('y'); await settle(70); }
    expect(shown.stdout.frame).toContain(locale === 'tr' ? 'İnsan onayı bekliyor' : 'Awaiting human confirmation');
    expect(shown.stdout.frame).not.toContain('y write this');
    expect(shown.stdout.text).not.toContain('r: refresh queue · n: close');
    expect(confirms).toBe(1); expect(reads).toBe(yes ? 1 : 2);
    await settle(400); shown.stdin.write('\u001b'); await until(() => !shown.stdout.frame.includes(locale === 'tr' ? 'Teslim · ORDER-TASK' : title), 'closed');
    expect(noes).toBe(0);
  } finally { shown.instance.unmount(); }
});
it.each([true, false])('reopens once after a rejected adoption yes, ticket remains: %j', async remains => {
  let confirms = 0, asks = 0;
  const shown = await openCard(true, async () => 'none', ({ port }) => {
    const { ask } = port;
    port.ask = async (...args) => {
      asks++;
      const answer = await ask(...args);
      return !remains && confirms && answer.state === 'asked' ? { ...answer, asked: { ...answer.asked, commandId: null } } : answer;
    };
    port.queue!.confirm = async (_scope, _id, ask) => {
      confirms++;
      for (const operation of ['publish', 'adopt']) expect(await ask({ ...consentOf(), operation } as never, [])).toBe('yes');
      throw ErrorRegistry.createError('QUEUE_CONFIRMATION_REQUIRED');
    };
  }, {}, undefined, DECISION_ARM_DEFAULT);
  try {
    for (const text of [CARDS.publish, CARDS.adopt, 'This yes does not count.']) {
      await settle(DECISION_REPEAT_MS + 150); shown.stdin.write('y'); await until(() => shown.stdout.frame.includes(text), text);
    }
    expect(shown.stdout.frame).toContain(remains ? 'Awaiting human confirmation' : 'note.txt');
    for (let i = 0; i < 8; i++) { shown.stdin.write('y'); await settle(70); }
    expect(confirms).toBe(1); expect(asks).toBe(2);
  } finally { shown.instance.unmount(); }
});
it('uses the replacement ticket after a conflict and leaves it answerable on Esc', async () => {
  let current = 'ticket';
  const shown = await openCard(true, async () => 'dropped', ({ port }) => {
    const { ask } = port, queue = port.queue!, { inspect } = queue;
    port.ask = async (...args) => {
      const answer = await ask(...args);
      return answer.state === 'asked' ? { ...answer, asked: { ...answer.asked, commandId: current } } : answer;
    };
    queue.inspect = async (scope, id) => ({ ...(await inspect(scope, id))!, commandId: id });
    queue.confirm = async () => { current = 'ticket-2'; throw ErrorRegistry.createError('QUEUE_CONFLICT'); };
  });
  try {
    await settle(40); shown.stdin.write('y');
    await until(() => shown.stdout.frame.includes('ticket-2'), 'the replacement');
    expect(shown.stdout.frame).toContain('Awaiting human confirmation');
    expect(shown.stdout.frame).not.toContain('This yes does not count');
    shown.stdin.write('\u001b'); await until(() => !shown.stdout.frame.includes(title), 'closed');
    shown.waits('ticket-2'); await until(() => lines(shown) > 0, 'the waiting part');
  } finally { shown.instance.unmount(); }
});
it('a service that takes the closing terminal\'s no and never answers does not hold the terminal', async () => {
  let bound: AbortSignal | undefined; const client = deliveryAskClient({ carriesPermit: async () => true, interactive: async () => {}, direct: async () => null, call: async (_operation, _input, _delivery, signal) => {
    bound = signal; if (!signal) return { state: 'declined', dropped: true }; signal.throwIfAborted(); return new Promise((_resolve, reject) => { signal.addEventListener('abort', () => reject(signal.reason as Error)); }); } });
  const part = { scopeId: 's', runId: 'r', taskId: 't' }; await client(part, 'person').catch(() => undefined); expect(bound).toBeUndefined(); // a question waits as before
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation(ms => { expect(ms).toBeLessThanOrEqual(5000); return AbortSignal.abort(new Error('bound')); });
  try { await expect(client.decline(part)).rejects.toThrow('bound'); } finally { timeout.mockRestore(); }
});

it('BeUser permit R2: an accepted part of a job with a permit is listed before its Run ends, any other one only after', () => {
  const early = run(RUNNING, 'accepted', 'awaiting-delivery', 'early'), part = early.tasks[0]!, before = { ...early, tasks: [{ ...part, resultBrief: { ...part.resultBrief!, beforeEnd: true as const } }] };
  expect(awaitingDeliveryTargets([early], 'x')).toEqual([]); expect(awaitingDeliveryTargets([before], 'x')).toEqual([expect.objectContaining({ runId: 'early' })]);
});
