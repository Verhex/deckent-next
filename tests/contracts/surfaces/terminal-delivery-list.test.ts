import { snapshotKnownSecrets } from '#platform/index.js';
import { afterEach, expect, it } from 'vitest';
import type { RunView } from '#engine/index.js';
import type { WorklineLedgerPorts } from '#surfaces/core/terminal-ledger/index.js';
import { awaitingDeliveryTargets, foldDeliveries, type DeliveryTarget } from '#surfaces/core/terminal-delivery/index.js';
import { deliveryWindowLabels, workSurfaceLabels } from '#surfaces/core/work-labels/index.js';
import { awaiting } from '../support/delivery-window-runs.js';
import { recordingPort } from '../support/recording-delivery-port.js';
import { SLASH_WINDOW_TEST_LABELS } from '../support/slash-window-labels.js';
import { mountWorkline, settle, until, WORKLINE_TEST_LABELS } from '../support/workline-harness.js';

// Owner 2026-12-28: /deliver showed nothing until every listed Run was read, and old results filled its list.
const WORDS = deliveryWindowLabels('en'), ESC = '\u001b';
const mounted: Array<{ unmount(): void }> = [];
afterEach(() => { for (const view of mounted.splice(0)) view.unmount(); });
function harness(scopeRuns: readonly RunView[], value?: string) {
  const recorded = recordingPort({}), ledger = { inspectRun: async (id: string): Promise<RunView | null> => scopeRuns.find(item => item.runId === id) ?? null };
  const ports = Object.assign(ledger, { scopeId: 's', workerHeartbeatMs: 60_000, listRunIds: async () => scopeRuns.map(item => item.runId),
    listWorkers: async () => ({ schemaVersion: 1, scopeId: 's', sources: [] }), listApprovalPage: async () => ({ items: [], nextAfter: null }) }) as unknown as WorklineLedgerPorts;
  const view = mountWorkline({ ...(value && { knownSecrets: snapshotKnownSecrets([{ name: 'EXAMPLE', value }]) }), labels: { ...WORKLINE_TEST_LABELS, windows: SLASH_WINDOW_TEST_LABELS, work: workSurfaceLabels('en'), delivery: WORDS }, ledger: ports, pollMs: 25, maxTrackedRuns: 4,
    delivery: { port: recorded.port, confirmTimeoutMs: 60_000 }, decisionArmMs: 0 }, 160, { rows: 48 });
  mounted.push(view.instance); return { view, ledger, calls: recorded.calls };
}
type Harness = ReturnType<typeof harness>;
const frame = (h: Harness) => h.view.stdout.frame;
const press = async (h: Harness, keys: string, ms = 60) => { h.view.stdin.write(keys); await settle(ms); };
const type = async (h: Harness, keys: string, done: () => boolean, label: string) => { h.view.stdin.write(keys); await until(done, label); };

it('shows the full file rollback command in /deliver while a rollback is unfinished', async () => {
  const source = awaiting(), task = source.tasks[0]!;
  const h = harness([{ ...source, tasks: [{ ...task, resultBrief: { ...task.resultBrief!, runDelivery: {
    schemaVersion: 2, application: 'working-tree', state: 'rolling-back', commit: null, commandId: 'd' } } }] }]);
  await until(() => frame(h).includes('READY'), 'workline ready');
  await type(h, '/deliver\r', () => frame(h).includes('Rollback could not be verified'), 'unfinished rollback');
  expect(frame(h)).toContain('deckent task integration-rollback --scope s --run r --task task');
  expect(h.calls).not.toContain('prepare');
});

it('keeps the accepted title in the delivery picker', async () => {
  const title = ['sk', 'SK'].join('-') + ' ve secret=true', key = 'sk-' + 'X9'.repeat(20);
  const h = harness([awaiting('r', title), awaiting('other', 'invoice-\u001b[31mexample'), awaiting('key', key)], 'invoice-example');
  await until(() => frame(h).includes('READY'), 'workline ready');
  await type(h, '/deliver\r', () => frame(h).includes(WORDS.pickerTitle), 'delivery picker');
  const row = (id: string) => frame(h).split('\n').find(line => line.includes(' · ' + id + ' · task'));
  expect(row('r')).toContain(title);
  expect(row('other')).toContain('[REDACTED]'); expect(row('key')).toContain('[REDACTED]');
  expect(frame(h)).not.toMatch(/invoice-|X9X9/u);
});
it('/deliver opens at once while the Runs are read (Enter picks nothing, Esc leaves), then lists the newest results and counts the older ones in one row', async () => {
  const scopeRuns = Array.from({ length: 8 }, (_, index) => awaiting(`r${index}`, `PART-${index}`)), h = harness(scopeRuns);
  let release = () => {}; const inspect = h.ledger.inspectRun; let held = new Promise<void>(resolve => { release = resolve; });
  h.ledger.inspectRun = async id => { await held; return inspect(id); };
  await until(() => frame(h).includes('READY'), 'workline ready');
  await type(h, '/deliver\r', () => frame(h).includes(WORDS.reading), 'the window before the list'); await press(h, '\r'); expect(frame(h)).toContain(WORDS.reading);
  await type(h, ESC, () => !frame(h).includes(WORDS.reading), 'left while reading'); release(); await settle(80); expect(frame(h)).not.toContain(WORDS.pickerTitle);
  held = Promise.resolve();
  await type(h, '/deliver\r', () => frame(h).includes('Older and set aside: 3 · Enter lists them'), 'the list');
  expect(['PART-0', 'PART-4', 'PART-5'].map(title => frame(h).includes(title))).toEqual([true, true, false]);
  await type(h, '\u001b[A', () => /[>›] Older/u.test(frame(h)), 'last row'); await type(h, '\r', () => frame(h).includes('PART-7') && !frame(h).includes('PART-0'), 'the older ones');
  await type(h, ESC, () => frame(h).includes('PART-0'), 'back to the first list');
  await type(h, '\r', () => frame(h).includes('Delivery · PART-0'), 'the newest opens'); expect(h.calls).toEqual(['preview:r0']);
});
it('keeps a stopped ticket whose next step is the person\'s on top at any age; one the service holds, or a result without a ticket, folds by age', () => {
  const runs = Array.from({ length: 10 }, (_, index) => awaiting(`r${index}`)), ticket = (index: number, state: string, nextAction: string, responsibility: string) => {
    runs[index] = { ...runs[index]!, targetQueue: { truncated: false, records: [{ state, nextAction, responsibility, identity: { scopeId: 's', runId: `r${index}`, taskId: 'task' } }] } } as unknown as RunView; };
  ticket(7, 'cancelled', 'prepare-current', 'service'); ticket(8, 'queued', 'wait-service', 'service'); ticket(9, 'parked', 'prepare-current', 'human');
  const folded = foldDeliveries(awaitingDeliveryTargets(runs, 'T'), runs, []), ids = (list: readonly DeliveryTarget[]) => list.map(target => target.runId);
  expect(ids(folded.shown)).toEqual(['r9', 'r0', 'r1', 'r2', 'r3', 'r4']); expect(ids(folded.older)).toEqual(['r5', 'r6', 'r7', 'r8']);
});
it('a part is on top by its newest ticket: an older stopped one no longer counts once the person made another', () => {
  const stopped = ['parked', 'prepare-current', 'human'], runs = [...Array.from({ length: 5 }, (_, index) => awaiting(`r${index}`)),
    ...([['serviced', [stopped, ['verifying', 'wait-service', 'service']]], ['cancelled', [stopped, ['cancelled', 'prepare-current', 'service']]], ['stopped', [stopped]], ['again', [['cancelled', 'prepare-current', 'service'], stopped]]] as const).map(([runId, tickets]) =>
      ({ ...awaiting(runId), targetQueue: { truncated: false, records: tickets.map(([state, nextAction, responsibility]) => ({ state, nextAction, responsibility, identity: { scopeId: 's', runId, taskId: 'task' } })) } }) as unknown as RunView)];
  const folded = foldDeliveries(awaitingDeliveryTargets(runs, 'T'), runs, []), ids = (list: readonly DeliveryTarget[]) => list.map(target => target.runId);
  expect(ids(folded.shown)).toEqual(['stopped', 'again', 'r0', 'r1', 'r2', 'r3', 'r4']); expect(ids(folded.older)).toEqual(['serviced', 'cancelled']);
});
it('never counts a result that waits for the person among the older ones; set-aside ones come last', () => {
  const runs = Array.from({ length: 9 }, (_, index) => awaiting(`r${index}`)), confirm = { ...runs[8]!, targetQueue: { truncated: false, records: [{ nextAction: 'confirm-batch', responsibility: 'human', identity: { scopeId: 's', runId: 'r8', taskId: 'task' } }] } } as unknown as RunView;
  const targets = awaitingDeliveryTargets(runs, 'T').map(target => target.runId === 'r0' ? { ...target, setAside: 'T' } : target);
  const ids = (list: readonly DeliveryTarget[]) => list.map(target => target.runId), folded = foldDeliveries(targets, [...runs.slice(0, 8), confirm], [targets[7]!.key]);
  expect(ids(folded.shown)).toEqual(['r7', 'r8', 'r1', 'r2', 'r3', 'r4', 'r5']); expect(ids(folded.older)).toEqual(['r6', 'r0']);
});
it('the fresh view of a Run decides: an older view this session still tracks never takes a waiting ticket off the top', () => {
  const view = (runId: string, state: string, responsibility: string) => ({ ...awaiting(runId), targetQueue: { truncated: false, records: [{ state, nextAction: 'confirm-batch', responsibility, identity: { scopeId: 's', runId, taskId: 'task' } }] } }) as unknown as RunView;
  const runs = [...Array.from({ length: 6 }, (_, index) => awaiting(`r${index}`)), view('waits', 'awaiting-confirmation', 'human')];
  const folded = foldDeliveries(awaitingDeliveryTargets(runs, 'T'), [...runs, view('waits', 'verifying', 'service')], []);
  expect(folded.shown[0]?.runId).toBe('waits'); expect(folded.older.map(target => target.runId)).toEqual(['r5']);
});
