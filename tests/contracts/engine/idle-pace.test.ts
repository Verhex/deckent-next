import { afterEach, expect, it, vi } from 'vitest';
import { CancellationRuntimeLoop, createPacedWait, IDLE_PACE, RunLifecycleRuntimeLoop, type ServiceActivity } from '#engine/index.js';

afterEach(() => vi.useRealTimers());
const sleep = (ms: number, signal: AbortSignal) => new Promise<void>(resolve => { const timer = setTimeout(resolve, ms); signal.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true }); });
/** Times at which the passes of one loop began, on a fake clock. */
async function passes(activity: () => ServiceActivity | null, run: (at: number[], wait: ReturnType<typeof createPacedWait>, signal: AbortSignal) => Promise<unknown>, ms: number, during: () => Promise<void> = async () => {}) {
  vi.useFakeTimers(); const start = Date.now(), at: number[] = [], stop = new AbortController(), push = at.push.bind(at);
  at.push = () => push(Date.now() - start);
  const work = run(at, createPacedWait(activity, sleep), stop.signal); await during(); await vi.advanceTimersByTimeAsync(ms); stop.abort(); await vi.advanceTimersByTimeAsync(0); await work; return [...at];
}
const loop = (interval = 1000, pending = false) => async (at: number[], wait: ReturnType<typeof createPacedWait>, signal: AbortSignal) => { while (!signal.aborted) { at.push(0); await wait(interval, signal, pending); } };

it('with nothing open and nothing changed a loop waits up to the registry bound; the bound is 5 s at most', async () => {
  expect(IDLE_PACE.maxIdleMs).toBeLessThanOrEqual(5000);
  expect(await passes(() => ({ mark: 'a', open: () => false }), loop(), 16_000)).toEqual([0, 1000, 6000, 11_000, 16_000]);
  expect(await passes(() => ({ mark: 'a', open: () => false }), loop(1500), 12_000)).toEqual([0, 1500, 6500, 11_500]); // never beyond the bound
  expect(await passes(() => ({ mark: 'a', open: () => false }), loop(9000), 27_000)).toEqual([0, 9000, 18_000, 27_000]); // a longer configured interval stays
});

it.each([['an open record', () => ({ mark: 'a', open: () => true }), false], ['an unreadable activity', () => null, false], ['a loop that is not done', () => ({ mark: 'a', open: () => false }), true]] as const)('%s keeps the configured interval', async (_name, activity, pending) => {
  expect(await passes(activity, loop(1000, pending), 4000)).toEqual([0, 1000, 2000, 3000, 4000]);
});

it('a change is met at the next interval, as before, and a pass that wrote is followed by one more', async () => {
  let mark = 0; const at = await passes(() => ({ mark: String(mark), open: () => false }), loop(), 10_000, async () => { await vi.advanceTimersByTimeAsync(2500); mark++; });
  expect(at.slice(0, 4)).toEqual([0, 1000, 3000, 8000]);
  let writes = 0; mark = 0;
  expect((await passes(() => ({ mark: String(mark), open: () => false }), async (times, wait, signal) => { while (!signal.aborted) { times.push(0); if (writes++ < 3) mark++; await wait(1000, signal); } }, 5000)).slice(0, 4)).toEqual([0, 1000, 2000, 3000]);
});

it('a scoped loop with a page left or a failed scope, and a Run loop with a turn open, keep their interval', async () => {
  const idle = () => ({ mark: 'a', open: () => false }), options = { scopeIds: ['s'], pollIntervalMs: 1000, failureBackoffMs: 3000 }, clock = { now: () => Date.now() }, observer = { async onPage() {}, async onError() {} };
  const scoped = (drain: () => Promise<{ nextAfterAttemptId: string | null }>) => (at: number[], wait: ReturnType<typeof createPacedWait>, signal: AbortSignal) =>
    new CancellationRuntimeLoop(async () => { at.push(0); return drain(); }, wait, clock, observer, options).run(signal);
  expect(await passes(idle, scoped(async () => ({ nextAfterAttemptId: null })), 7000)).toEqual([0, 1000, 6000]);
  expect(await passes(idle, scoped(async () => ({ nextAfterAttemptId: 'next' })), 3000)).toEqual([0, 1000, 2000, 3000]);
  expect(await passes(idle, scoped(async () => { throw new Error('DOWN'); }), 6000)).toEqual([0, 3000, 6000]);
  const empty = { items: [], next: null }, runs = (turn: boolean) => async (at: number[], wait: ReturnType<typeof createPacedWait>, signal: AbortSignal) => {
    let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; }); signal.addEventListener('abort', () => release(), { once: true });
    await new RunLifecycleRuntimeLoop({ async discover() { at.push(0); return { page: turn && at.length === 1 ? { items: [{ scopeId: 's', runId: 'r' }], next: null } : empty, due: empty }; },
      async advance() { await gate; return { attempted: 1, stopped: false } as never; }, async expire() {} }, {}, { pollIntervalMs: 1000, failureBackoffMs: 3000 }, undefined, wait).run(signal); };
  expect(await passes(idle, runs(false), 12_000)).toEqual([1000, 2000, 7000, 12_000]);
  expect(await passes(idle, runs(true), 5000)).toEqual([1000, 2000, 3000, 4000, 5000]);
});
