import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { worker } from '../support/container-coding-worker.js';
import { BEAT, closeJobs, job, LIST, SCOPE, stateModelEvidence, until } from '../support/work-permit-job.js';

// What one part's card says and does about the other parts of its job. Same fixture and stand-ins as work-permit-terminal-e2e.
vi.mock('#platform/index.js', async original => (await import('../support/service-build.js')).withServiceBuild(original as () => Promise<object>));
vi.mock('#adapters/index.js', async original => (await import('../support/container-coding-worker.js')).withContainerCodingWorker(original as () => Promise<object>));
beforeAll(stateModelEvidence); afterEach(closeJobs, 60_000);

describe.skipIf(process.platform !== 'linux' || !process.env['DECKENT_TEST_DOCKER_IMAGE'])('one part of a job with a permit and the others', { timeout: 240_000 }, () => {
  it('a part set aside does not go with the yes on another part\'s card', async () => {
    const f = await job(['package.json', 'package-lock.json'], 60_000); await f.startAfterWork(); await f.ready('t'); await f.ready('u'); const aside = f.command('task', 'integration-dismiss', '--scope', SCOPE, '--run', 'r1', '--task', 'u'); await aside.shows('Set aside:');
    const tty = await f.terminal(BEAT); await tty.type('/deliver\r'); await tty.shows(LIST); await tty.type('\r'); await tty.shows('Awaiting human confirmation'); await tty.type('y'); await tty.shows('y write this'); await tty.type('y'); await tty.shows('Adopt the verified'); await tty.type('y');
    await until(f.files, rows => rows.includes('package.json'), 'the asked part arrives', f.notes); await sleep(BEAT * 5);
    expect(await f.files()).not.toContain('package-lock.json'); expect((await f.tickets()).filter(row => row.identity.taskId === 'u').map(row => row.state)).toEqual(['cancelled']);
  });
  it('an independent part passes an unanswered card and only the fresh card delivers the waiting part', async () => {
    const f = await job(['package.json', 'later.txt']); await f.start();
    const original = await f.standing('t'); await f.standing('u');
    expect(await f.head()).toBe(f.base);
    const tty = await f.terminal(BEAT); await tty.shows('Part t (job r1) waits for your answer');
    expect(tty.output()).not.toContain('deliver --scope s --run r1 --task t');
    await f.arrive('later.txt'); expect(await f.files()).not.toContain('package.json');
    expect(await f.audit('work-permit-decision')).toMatchObject([{ taskId: 'u' }]);
    const fresh = await f.standing('t');
    expect(fresh.commandId).toBe(original.commandId); expect(fresh.basis?.effective).not.toBe(original.basis?.effective);
    const cli = f.command('task', 'deliver', '--scope', 's', '--run', 'r1', '--task', 't');
    await cli.shows('Write refs/heads/dogfood/adopted?'); await cli.type('y'); await cli.shows('Move refs/heads/dogfood/adopted'); await cli.type('y');
    await until(f.files, rows => rows.includes('package.json') && rows.includes('later.txt'), 'both parts arrive', f.notes); expect(await f.audit('work-permit-decision')).toMatchObject([{ taskId: 'u' }]);
  });
  // Owner decision 12 (2026-12-26): a part built on a declined part's patch carries that patch, so its card says so before the yes, on every card path.
  it('the card of a part that starts from a declined or set-aside part says before the yes that it carries that change', async () => {
    const f = await job(['package.json', 'next.txt'], 2000, ['u']); await f.start(); await f.ready('t');
    const no = f.command('task', 'deliver', '--scope', SCOPE, '--run', 'r1', '--task', 't'); await no.shows('Write refs/heads/dogfood/adopted?'); await no.type('n'); await no.shows('It left the delivery queue');
    const declined = 'This part also contains the change of t, which you said No to', ticket = (await f.standing('u')).commandId; // never the one prepared on t's candidate, which left with t
    const card = f.command('task', 'deliver', '--scope', SCOPE, '--run', 'r1', '--task', 'u'); await card.shows('Write refs/heads/dogfood/adopted?'); expect(card.output()).toContain(declined); await card.close();
    const batch = f.command('task', 'integration-queue-confirm', '--scope', SCOPE, '--command-id', ticket); await batch.shows('Exact batch'); expect(batch.output()).toContain(declined); await batch.close();
    const aside = f.command('task', 'integration-dismiss', '--scope', SCOPE, '--run', 'r1', '--task', 't'); await aside.shows('Set aside:'); await f.ready('u');
    const later = f.command('task', 'deliver', '--scope', SCOPE, '--run', 'r1', '--task', 'u'); await later.shows('Write refs/heads/dogfood/adopted?'); expect(later.output()).toContain('This part also contains the change of t, which you set aside');
    await later.close(); await f.ready('u'); const tty = await f.terminal(BEAT); await tty.type('/deliver\r'); await tty.shows(LIST); await tty.type('\r'); await tty.shows('Awaiting human confirmation'); await tty.type('y'); await tty.shows('This part also contains');
    expect(await f.head()).toBe(f.base);
  });
  it('owner 387: the later part took the file away and is delivered first; the first part\'s card says before the yes that its old change comes back', async () => {
    worker.removes = 'package.json'; const f = await job(['package.json', 'next.txt'], 2000, ['u']); await f.start(); await f.ready('t'); const said = 'Its old change comes back: u, built on this part, put it back and was delivered first.';
    const deliver = (taskId: string) => f.command('task', 'deliver', '--scope', SCOPE, '--run', 'r1', '--task', taskId);
    const before = deliver('t'); await before.shows('Write refs/heads/dogfood/adopted?'); expect(before.output()).not.toContain(said); await before.type('n'); await before.shows('It left the delivery queue');
    await f.standing('u'); const later = deliver('u'); await later.shows('Write refs/heads/dogfood/adopted?'); await later.type('y'); await later.shows('Move refs/heads/dogfood/adopted'); await later.type('y'); await f.arrive('next.txt');
    expect(await f.files()).not.toContain('package.json');
    const card = deliver('t'); await card.shows('y prepare a queue ticket'); expect(card.output()).toContain(said); expect(await f.files()).not.toContain('package.json');
    await card.type('y'); await card.shows('Queue ticket'); await f.ready('t'); const exact = deliver('t'); await exact.shows('Write refs/heads/dogfood/adopted?'); expect(exact.output()).toContain(said);
    await exact.type('y'); await exact.shows('Move refs/heads/dogfood/adopted'); await exact.type('y'); await f.arrive('package.json'); // the person decided
  });
});
