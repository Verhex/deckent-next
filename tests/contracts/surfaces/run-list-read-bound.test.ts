import { expect, it } from 'vitest';
import { readScopeRunPage } from '#surfaces/core/cli-run/index.js';
import { loadUnfinishedRunViews, type WorklineLedgerPorts } from '#surfaces/core/terminal-ledger/index.js';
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
