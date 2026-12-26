import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { git, TARGET } from '../support/delivery-queue-fixture.js';
import { BEAT, CARD, closeJobs, job, SCOPE, stateModelEvidence, until } from '../support/work-permit-job.js';

// A part built on another part of its job (owner 2026-12-26): the permit, the card and the delivery read one change, the one that really moves the branch. Same fixture as work-permit-terminal-e2e.
vi.mock('#adapters/index.js', async original => (await import('../support/container-coding-worker.js')).withContainerCodingWorker(original as () => Promise<object>));
beforeAll(stateModelEvidence); afterEach(closeJobs, 60_000);

type Job = Awaited<ReturnType<typeof job>>;
const card = (f: Job, taskId: string) => f.command('task', 'deliver', '--scope', SCOPE, '--run', 'r1', '--task', taskId);
const yes = async (f: Job, taskId: string) => { const cli = card(f, taskId); await cli.shows('Write refs/heads/dogfood/adopted?'); await cli.type('y'); await cli.shows('Move refs/heads/dogfood/adopted'); await cli.type('y'); return cli; };
/** The ticket still names the branch as it was; a no takes it out, and the next request shows the part, and prepares it, on the branch as it is now. */
const again = async (f: Job, stale: string, files: string, changed: string) => {
  const head = await f.head(), old = card(f, 'u'); await old.shows('Write refs/heads/dogfood/adopted?'); expect(old.output()).toContain(stale); await old.type('n');
  await until(f.tickets, rows => rows.some(row => row.identity.taskId === 'u' && row.state === 'cancelled'), 'the old ticket leaves', f.notes); await old.close();
  const next = card(f, 'u'); await next.shows('Deliver task u'); expect(next.output()).toContain(files); await next.type('y'); await next.shows('Queue ticket'); await f.ready('u');
  const exact = card(f, 'u'); await exact.shows('Write refs/heads/dogfood/adopted?'); expect(exact.output()).toContain(changed);
  expect((await f.tickets()).find(row => row.identity.taskId === 'u' && row.state === 'awaiting-confirmation')?.basis?.effective).toBe(head); return exact;
};
const decided = async (f: Job) => (await f.audit('work-permit-decision')).map(row => (row as { taskId: string }).taskId);

describe.skipIf(process.platform !== 'linux' || !process.env['DECKENT_TEST_DOCKER_IMAGE'])('a part built on another part of a job with a permit', { timeout: 240_000 }, () => {
  it('parts that start from each other arrive one after the other under the permit, with no card', async () => {
    const f = await job(['one.txt', 'two.txt', 'three.txt'], 2000, ['u', 'v']); await f.start(); const tty = await f.terminal(BEAT); await tty.type('/do ship it\r');
    await f.arrive('one.txt', 'two.txt', 'three.txt');
    expect(tty.output()).not.toContain(CARD); expect(await f.audit('work-permit-refused')).toEqual([]); expect(await decided(f)).toEqual(['t', 'u', 'v']);
  });
  it('after the yes to a part in a place that always asks, the part built on it is judged by its own change', async () => {
    const f = await job(['package.json', 'next.txt'], 2000, ['u']); await f.start(); await f.ready('t'); await yes(f, 't'); await f.arrive('package.json');
    const tty = await f.terminal(BEAT); await tty.type('/do ship it\r'); await f.arrive('next.txt'); expect(await decided(f)).toEqual(['u']);
  });
  it('when the branch was put back before the first part, the permit does not bring that part back: the card counts it and asks', async () => {
    const f = await job(['package.json', 'next.txt'], 2000, ['u']); await f.start(); await f.ready('t'); await yes(f, 't'); await f.arrive('package.json'); await f.ready('u');
    await git(f.target, 'update-ref', TARGET, f.base); const tty = await f.terminal(BEAT); await tty.type('/do ship it\r');
    await tty.shows('the part it builds on is not on the branch yet', 90_000); expect(await f.head()).toBe(f.base); expect(await decided(f)).toEqual([]); await tty.close();
    const cli = await again(f, 'Changed: 1 file, +1 −0', '2 files, +2 -0', 'Changed: 2 files, +2 −0'); await cli.close(); expect(await f.head()).toBe(f.base);
  });
  it('the card shows the lines a part removes from the part before it, its yes writes exactly that, and an old card\'s yes does not pass a moved branch', async () => {
    const f = await job(['long.txt', 'long.txt'], 2000, ['u']); await f.start(); await f.ready('t'); await yes(f, 't'); await f.arrive('long.txt'); const first = await f.head(); await f.ready('u');
    const old = card(f, 'u'); await old.shows('Write refs/heads/dogfood/adopted?'); expect(old.output()).toContain('Changed: 1 file, +1 −301');
    const moved = await git(f.target, 'commit-tree', `${first}^{tree}`, '-p', first, '-m', 'moved meanwhile'); await git(f.target, 'update-ref', TARGET, moved, first);
    await old.type('y'); await old.shows('Move refs/heads/dogfood/adopted'); await old.type('y'); await old.shows('QUEUE_CONFLICT'); expect(await f.head()).toBe(moved);
    const cli = await again(f, 'Changed: 1 file, +1 −301', '1 files, +1 -301', 'Changed: 1 file, +1 −301'); await cli.type('y'); await cli.shows('Move refs/heads/dogfood/adopted'); await cli.type('y'); await until(f.head, head => head !== moved, 'u arrives', f.notes); expect(await git(f.target, 'diff', '--numstat', moved, TARGET)).toBe('1\t301\tlong.txt');
  });
});
