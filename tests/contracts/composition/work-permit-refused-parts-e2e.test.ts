import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { BEAT, closeJobs, CTRL_O, job, stateModelEvidence, until } from '../support/work-permit-job.js';

// Parts of one job their person said no to or set aside, with other parts behind them. Same fixture and stand-ins as work-permit-terminal-e2e.
vi.mock('#platform/index.js', async original => (await import('../support/service-build.js')).withServiceBuild(original as () => Promise<object>));
vi.mock('#adapters/index.js', async original => (await import('../support/container-coding-worker.js')).withContainerCodingWorker(original as () => Promise<object>));
beforeAll(stateModelEvidence); afterEach(closeJobs, 60_000);

describe.skipIf(process.platform !== 'linux' || !process.env['DECKENT_TEST_DOCKER_IMAGE'])('refused parts of a job with a permit', { timeout: 240_000 }, () => {
  // Attack review r1 (2026-12-26): a no, a set-aside or no answer for one part of the job, with other parts behind it.
  it('a no to the middle part takes only that part out: the first and the last arrive under the permit', async () => {
    const f = await job(['first.txt', 'package.json', 'last.txt']); await f.start(); const tty = await f.terminal(BEAT);
    await tty.type('/do ship it\r'); await tty.shows('it touches a place that always asks', 90_000); await f.ready('u'); await tty.type(CTRL_O); await tty.shows('WINDOW-FOCUS'); await tty.type('y'); await tty.shows('y write this'); await tty.type('n'); await tty.shows('Not delivered: Part u');
    await until(f.files, rows => rows.includes('first.txt') && rows.includes('last.txt'), 'the other parts arrive', f.notes); await sleep(BEAT * 5);
    expect(await f.files()).not.toContain('package.json'); expect(await f.audit('work-permit-decision')).toMatchObject([{ taskId: 't' }, { taskId: 'v' }]);
  });
  // Attack review r2 (2026-12-26), F1: the first no parks the ticket behind it, so the second no finds none to cancel.
  it('two noes one after the other: neither part comes back by itself and the last part arrives under the permit', async () => {
    const f = await job(['package.json', 'package-lock.json', 'last.txt'], 60_000), stop = await f.startAfterWork(); await f.ready('u'); const tty = await f.terminal(BEAT);
    await tty.type('/do ship it\r'); await tty.shows('it touches a place that always asks'); await until(() => f.audit('work-permit-refused'), rows => rows.length === 2, 'both cards are asked');
    // The service answers for the two parts side by side, so either card may open first; the other one must then stand on the screen by itself (CI 2026-12-26).
    const front = async (among: string) => (await until(async () => new RegExp(`Delivery · Part ([${among}]) `, 'u').exec(tty.screen())?.[1], part => part !== undefined, `a card of ${among}`))!, first = await front('tu');
    for (const part of [first, first === 't' ? 'u' : 't']) { expect(await front(part)).toBe(part); await tty.type(CTRL_O); await tty.shows('WINDOW-FOCUS'); await tty.type('n'); await tty.shows(`Not delivered: Part ${part}`); }
    // A service stopped while the last part is being applied rightly leaves that part to its person (CI 2027-01-01: parked with its sealed batch, next step new-attempt).
    // So a ticket of it that still moves ends first; one parked behind the declined part waits for the next scan.
    await until(f.tickets, rows => !rows.some(row => row.identity.taskId === 'v' && !['parked', 'settled', 'expired', 'cancelled'].includes(row.state)), 'the last part stands still');
    await stop(); await f.start(); // its first scan is the next one: where the declined part came back
    // It timed out now and then (CI 2027-01-01): name whether the permit let go of the part or its ticket stands still.
    await until(f.files, rows => rows.includes('last.txt'), 'the last part arrives', f.notes).catch(async (error: Error) => { throw new Error(`${error.message} ${JSON.stringify({ refused: await f.audit('work-permit-refused'), tickets: await f.tickets() })}`); });
    await sleep(BEAT * 10);
    expect((await f.tickets()).filter(row => row.identity.taskId !== 'v').map(row => row.state).filter(state => state !== 'cancelled' && state !== 'parked')).toEqual([]); expect(await f.files()).not.toContain('package-lock.json');
  });
});
