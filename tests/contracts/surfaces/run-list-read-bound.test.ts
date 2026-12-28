import { expect, it } from 'vitest';
import { ErrorRegistry } from '#platform/index.js';
import { readScopeRunPage, wholeRunReads } from '#surfaces/core/cli-run/index.js';
import { loadDeliveryRunViews, loadLiveRunViews, loadUnfinishedRunViews, type WorklineLedgerPorts } from '#surfaces/core/terminal-ledger/index.js';
import { withSurfaceSnapshot } from '#surfaces/core/terminal-admin/index.js';

// Each inspection is a full authorized read of the ledger: a list may ask only for the Runs it shows.
const ids = Array.from({ length: 300 }, (_, index) => `run-${index}`), waiting = ['run-250', 'run-7'], open = ['run-0', 'run-250', 'run-7'];
const view = (runId: string) => ({ runId, scopeId: 's', tasks: [], state: waiting.includes(runId) ? { kind: 'parked', reason: 'needs-input' } : open.includes(runId) ? { kind: 'running' } : { kind: 'terminal' } });

it('inspects only the shown Runs of a 300-Run scope: waiting ones first, then the newest, with the full count', async () => {
  const inspected: string[] = [], hidden = 'run-1';
  const context = { root: '/x', env: {}, inspectSurfaceRunIds: async (_r: string, _s: string, _o: unknown, _b: unknown, select?: string) => select === 'waiting' ? waiting : ids,
    inspectRun: async (_r: string, query: { runId: string }) => { inspected.push(query.runId); return { run: query.runId === hidden ? null : view(query.runId) }; } } as unknown as Parameters<typeof readScopeRunPage>[0];
  const page = await readScopeRunPage(context, 's', 20);
  expect(page.runs.map(run => run.runId)).toEqual(['run-7', 'run-250', 'run-0', ...ids.slice(2, 7), ...ids.slice(8, 20)]);
  expect(page.ids).toHaveLength(299); // the Run that could not be read is not counted
  expect(inspected).toHaveLength(21); expect(new Set(inspected).size).toBe(21);
});

it('run list reads the finished Runs of its page in one call and asks the service only for open ones and the first', async () => {
  const inspected: string[] = [], asked: string[][] = [];
  const context = { root: '/x', env: {}, inspectSurfaceRunIds: async (_r: string, _s: string, _o: unknown, _b: unknown, select?: string) => select === 'waiting' ? waiting : select === 'unfinished' ? open : ids,
    inspectRun: async (_r: string, query: { runId: string }) => { inspected.push(query.runId); return { run: view(query.runId) }; },
    // `run-3` was reopened after the ids were read: it is inspected after all.
    readDeliveryRuns: async (_r: string, _s: string, runIds: readonly string[]) => { asked.push([...runIds]); return runIds.map(runId => runId === 'run-3' ? { ...view(runId), state: { kind: 'running' } } : view(runId)); } } as unknown as Parameters<typeof readScopeRunPage>[0];
  const page = await readScopeRunPage(context, 's', 20), shown = page.runs.map(run => run.runId);
  expect(shown).toEqual(['run-7', 'run-250', 'run-0', ...ids.slice(1, 7), ...ids.slice(8, 19)]); expect(inspected.sort()).toEqual([...open, 'run-3'].sort()); expect(asked).toHaveLength(1);
  // Nothing open: the service is still asked once, so a stopped one is met.
  inspected.length = asked.length = 0; const none = { ...context, inspectSurfaceRunIds: async (_r: string, _s: string, _o: unknown, _b: unknown, select?: string) => select ? [] : ids.slice(100) } as typeof context;
  await readScopeRunPage(none, 's', 20); expect(inspected).toEqual(['run-100']); expect(asked).toEqual([ids.slice(101, 120)]);
  // `--json` prints whole inspections (the recorded read has no cost report), so every Run is inspected.
  inspected.length = asked.length = 0; await readScopeRunPage(wholeRunReads(none, true), 's', 20); expect(inspected).toHaveLength(20); expect(asked).toEqual([]); expect(wholeRunReads(none, false)).toBe(none);
  // A damaged record in the page's one read: each Run is read on its own, the damaged one is named and the page is still full.
  const damagedPage = { ...none, readDeliveryRuns: async () => { throw ErrorRegistry.createError('RUN_STORE_CORRUPT'); },
    inspectRun: async (_r: string, query: { runId: string }) => { if (query.runId === 'run-105') throw ErrorRegistry.createError('RUN_STORE_CORRUPT'); return { run: view(query.runId) }; } } as unknown as typeof context;
  const damagedRead = await readScopeRunPage(damagedPage, 's', 20); expect(damagedRead.damaged).toEqual(['run-105']); expect(damagedRead.runs).toHaveLength(20);
  const stopped = { ...none, inspectRun: async () => { throw ErrorRegistry.createError('LOCAL_RUNTIME_UNAVAILABLE'); } } as unknown as typeof context; await expect(readScopeRunPage(stopped, 's', 20)).rejects.toMatchObject({ code: 'LOCAL_RUNTIME_UNAVAILABLE' });
});

it('one damaged record is named and keeps no other Run from being read; any other failure still ends the read', async () => {
  let code = 'RUN_STORE_CORRUPT'; const broken = ['run-1', 'run-7'], read = (runId: string) => { if (broken.includes(runId)) throw ErrorRegistry.createError(code); return view(runId); };
  const context = { root: '/x', env: {}, inspectSurfaceRunIds: async (_r: string, _s: string, _o: unknown, _b: unknown, select?: string) => select === 'waiting' ? waiting : ids,
    inspectRun: async (_r: string, query: { runId: string }) => ({ run: read(query.runId) }) } as unknown as Parameters<typeof readScopeRunPage>[0];
  const page = await readScopeRunPage(context, 's', 20); expect(page.runs).toHaveLength(20); expect(page.damaged).toEqual(broken); expect(page.ids).toHaveLength(300);
  const base = { scopeId: 's', listWorkers: async () => ({}), listRunIds: async (select?: string) => select === 'unfinished' ? open : ids, inspectRun: async (runId: string) => read(runId),
    readDeliveryRuns: async (runIds: readonly string[]) => runIds.map(read) } as unknown as WorklineLedgerPorts;
  const good = (list: readonly string[]) => list.filter(id => !broken.includes(id));
  expect((await loadUnfinishedRunViews(base)).map(run => run.runId)).toEqual(good(open)); expect((await loadDeliveryRunViews(base, ['run-9'])).map(run => run.runId)).toEqual([...good(open), 'run-9']);
  expect((await loadLiveRunViews(base)).views.map(run => run.runId)).toEqual(good(ids));
  code = 'ATTEMPT_STORE_READ_UNAVAILABLE'; for (const list of [() => readScopeRunPage(context, 's', 20), () => loadUnfinishedRunViews(base), () => loadDeliveryRunViews(base), () => loadLiveRunViews(base)]) await expect(list()).rejects.toMatchObject({ code });
});

it('reads only unfinished Runs for the push and /deliver, and re-reads a shown closed Run only under another policy or person', async () => {
  let inspected: string[] = [], access = { binding: 'b', policy: 'p1', kinds: ['run'] as const };
  const base = { scopeId: 's', listWorkers: async () => ({}), listRunIds: async (select?: string) => select === 'unfinished' ? open : ids,
    inspectRun: async (runId: string) => { inspected.push(runId); return view(runId); } } as unknown as WorklineLedgerPorts;
  const ports = withSurfaceSnapshot(base, async () => access), signal = new AbortController().signal;
  const reads = async (work: () => Promise<unknown>) => { inspected = []; await work(); return inspected.length; };
  expect(await reads(() => loadUnfinishedRunViews(base, ['run-9']))).toBe(4);
  expect(await reads(() => ports.readSurfaceSnapshot!(['run'], signal, { also: ['run-9'] }))).toBe(4);
  expect((await ports.readSurfaceSnapshot!(['run'], signal)).runs).toHaveLength(300);
  expect(await reads(async () => expect((await ports.readSurfaceSnapshot!(['run'], signal)).runs).toHaveLength(300))).toBe(3);
  access = { ...access, policy: 'p2' }; expect(await reads(() => ports.readSurfaceSnapshot!(['run'], signal))).toBe(300);
  access = { ...access, binding: 'other' }; expect(await reads(() => ports.readSurfaceSnapshot!(['run'], signal))).toBe(300);
});

it('reads the Runs of /deliver in one call when the host offers it; every other list inspects open Runs through the service, which alone knows why a Run stands, and reads finished ones part by part', async () => {
  const asked: string[][] = [], base = { scopeId: 's', listWorkers: async () => ({}), listRunIds: async (select?: string) => select === 'unfinished' ? open : ids, inspectRunObservation: async (runId: string) => ({ ...view(runId), progression: 'service' }),
    readDeliveryRuns: async (runIds: readonly string[]) => { asked.push([...runIds]); return runIds.map(view); } } as unknown as WorklineLedgerPorts;
  expect((await loadDeliveryRunViews(base, ['run-9'])).map(run => run.runId)).toEqual([...open, 'run-9']); expect(asked).toEqual([[...open, 'run-9']]);
  const listed = (await loadLiveRunViews(base)).views; expect(listed.map(run => run.runId)).toEqual(ids);
  for (const list of [await loadUnfinishedRunViews(base), listed]) expect(list.filter(run => 'progression' in run).map(run => run.runId).sort()).toEqual([...open].sort());
  expect(asked.slice(1).flat()).toEqual(ids.filter(id => !open.includes(id))); expect(asked.length).toBeLessThanOrEqual(1 + 300 / 10);
  // A Run that was finished when listed and is open when read is inspected after all.
  const reopened = { ...base, readDeliveryRuns: async (runIds: readonly string[]) => runIds.map(runId => ({ ...view(runId), state: { kind: 'running' } })) } as unknown as WorklineLedgerPorts;
  expect((await loadLiveRunViews(reopened)).views.every(run => 'progression' in run)).toBe(true);
});

it('keeps no view of a Run that was still open when it was read, whatever the unfinished list said', async () => {
  let state = 'running', listed: string[] = [];
  const base = { scopeId: 's', listWorkers: async () => ({}), listRunIds: async (select?: string) => select === 'unfinished' ? listed : ['new'],
    inspectRun: async (runId: string) => ({ ...view(runId), state: { kind: state } }) } as unknown as WorklineLedgerPorts;
  const ports = withSurfaceSnapshot(base, async () => ({ binding: 'b', policy: 'p', kinds: ['run'] })), read = async () => (await ports.readSurfaceSnapshot!(['run'], new AbortController().signal)).runs!.map(run => run.state.kind);
  expect(await read()).toEqual(['running']); // created after the unfinished read, seen by the id read
  state = 'terminal'; listed = [];
  expect(await read()).toEqual(['terminal']);
});

it('keeps nothing of a live read during which the policy changed, and reuses no view admitted under the earlier one', async () => {
  let policy = 'a', change = false, inspected = 0;
  const base = { scopeId: 's', listWorkers: async () => ({}), listRunIds: async (select?: string) => { if (change) { change = false; policy = 'b'; } return select === 'unfinished' ? [] : ['r1', 'r2']; },
    inspectRun: async (runId: string) => { inspected++; return view(runId); } } as unknown as WorklineLedgerPorts;
  const ports = withSurfaceSnapshot(base, async () => ({ binding: 'b', policy, kinds: ['run'] })), read = async () => { inspected = 0; expect((await ports.readSurfaceSnapshot!(['run'], new AbortController().signal)).runs).toHaveLength(2); return inspected; };
  change = true; expect(await read()).toBe(2);
  policy = 'a'; expect(await read()).toBe(2); // the read that began under a ended under b: neither may reuse it
  expect(await read()).toBe(0);
  change = true; expect(await read()).toBe(2); // the held views of a are dropped, each Run is inspected under b
  expect(await read()).toBe(2); expect(await read()).toBe(0);
});
