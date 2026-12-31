import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { OTHER_BUILD, service } from '../support/service-build.js';
import { configuredWorkRunsAgain } from '#composition/core/runtime-service/index.js';
import { git, TARGET } from '../support/delivery-queue-fixture.js';
import { BEAT, CARD, closeJobs, CTRL_O, job, LIST, SCOPE, stateModelEvidence, until } from '../support/work-permit-job.js';

// Owner 373 end to end (walk finding: a card that opened by itself did not end the permit): the real service, queue, policy, approval, Git and Docker
// worker, and the built terminal on its own PTY with its production permit wiring. Two stand-ins only: the coding template compiles to a container command
// instead of a provider's CLI, and the model evidence such a command cannot give is stated.
vi.mock('#platform/index.js', async original => (await import('../support/service-build.js')).withServiceBuild(original as () => Promise<object>));
vi.mock('#adapters/index.js', async original => (await import('../support/container-coding-worker.js')).withContainerCodingWorker(original as () => Promise<object>));
beforeAll(stateModelEvidence); afterEach(closeJobs, 60_000);

describe.skipIf(process.platform !== 'linux' || !process.env['DECKENT_TEST_DOCKER_IMAGE'])('a job permit at the open terminal', { timeout: 240_000 }, () => {
  it('a part inside the permit arrives without a card and is no longer listed as waiting', async () => {
    const f = await job(['note.txt']); await f.start(); const tty = await f.terminal(BEAT);
    await tty.type('/do ship it\r'); await until(f.head, head => head !== f.base, 'the permit delivers', f.notes); await tty.shows('Delivered: Ship the part', 10_000).catch(() => tty.shows('Delivered under your permit: Ship the part (job r1)'));
    await tty.type('/deliver\r'); await tty.shows('No task awaits delivery');
    expect(tty.output()).not.toContain(CARD); expect(await f.audit('work-permit-refused')).toEqual([]); expect(await f.audit('work-permit-decision')).toHaveLength(1);
  });
  it('a service left running from another build delivers nothing by itself for this terminal, which says why; the person\'s own card still delivers there, and a renewed service delivers by itself', async () => {
    service.build = OTHER_BUILD; const f = await job(['note.txt', 'next.txt']), stop = await f.start(); await f.ready('t'); const tty = await f.terminal(BEAT);
    await sleep(BEAT * 8); expect(await f.head()).toBe(f.base); expect(await f.audit('work-permit-decision')).toEqual([]);
    await tty.shows('not the same build'); await tty.type('/deliver\r'); await tty.shows(LIST); await tty.type('\r'); await tty.shows('Awaiting human confirmation'); await tty.type('y'); await tty.shows('y write this'); await tty.type('y'); await tty.shows('Adopt the verified'); await tty.type('y');
    await f.arrive('note.txt'); const delivered = 'Delivered: Part t → dogfood/adopted'; await tty.shows(delivered);
    expect(tty.screen().split(delivered)).toHaveLength(2); expect(tty.screen()).not.toContain(CARD); expect(await f.audit('work-permit-decision')).toEqual([]);
    await f.standing('u'); await stop(); service.build = undefined; await f.start(); await f.arrive('next.txt'); expect(await f.audit('work-permit-decision')).toHaveLength(1);
  });
  it('a sensitive part opens its card after the question is recorded; no ends the permit for it across beats and a service restart, a later yes delivers', async () => {
    const f = await job(['package.json']), stop = await f.start(), tty = await f.terminal(BEAT);
    await tty.type('/do ship it\r'); await tty.shows('it touches a place that always asks'); expect(await f.audit('work-permit-refused')).toMatchObject([{ runId: 'r1', taskId: 't', cause: 'asked' }]);
    await tty.type(CTRL_O); await tty.shows('WINDOW-FOCUS'); await tty.type('n'); await tty.shows('It left the delivery queue'); await sleep(BEAT * 5);
    await stop(); await f.start(); await sleep(BEAT * 5); expect(await f.head()).toBe(f.base); expect((await f.tickets()).map(row => row.state)).toEqual(['cancelled']); // the service makes no new one
    // The ticket is gone. Both previews still seal exactly the same refusal, while Esc seals nothing.
    const decisions = () => f.audit('target-batch-decision');
    const [first] = await decisions();
    expect(first).toMatchObject({ operation: 'deliver', answer: 'decline', declinedParts: [expect.objectContaining({ outputDigest: expect.any(String) })] });
    await tty.type('/deliver\r'); await tty.shows('n decline (permanent)'); await tty.type('\u001b'); await tty.shows('Delivery left waiting');
    expect(await decisions()).toEqual([first]);
    const cli = f.command('task', 'deliver', '--scope', SCOPE, '--run', 'r1', '--task', 't');
    await cli.shows('n decline (permanent)'); await cli.type('n');
    const [, second] = await until(decisions, rows => rows.length === 2, 'CLI preview refusal', f.notes);
    expect(second).toMatchObject({ operation: 'deliver', answer: 'decline', declinedParts: (first as { declinedParts: unknown }).declinedParts });
    expect(await f.head()).toBe(f.base);
    await tty.type('/deliver\r'); await tty.shows('y prepare a queue ticket'); await tty.type('y'); await tty.shows('Awaiting human confirmation'); // its question comes without a key
    // The branch moves: the ticket is taken back, and r in the same window asks again; only the new yes makes a ticket.
    const moved = await git(f.target, 'commit-tree', `${f.base}^{tree}`, '-p', f.base, '-m', 'moved'), made = (await f.tickets()).length; await git(f.target, 'update-ref', TARGET, moved, f.base);
    await until(f.tickets, rows => rows.some(row => row.reason === 'QUEUE_BASE_MOVED'), 'the ticket is taken back', f.notes); await tty.type('r'); await tty.shows('y prepare a queue ticket'); expect(await f.tickets()).toHaveLength(made);
    await tty.type('y'); await tty.shows('Awaiting human confirmation'); expect(await f.tickets()).toHaveLength(made + 1);
    await tty.type('y'); await tty.shows('y write this'); await tty.type('y'); await tty.shows('Adopt the verified'); await tty.type('y');
    await f.arrive('package.json'); expect(await f.audit('work-permit-decision')).toEqual([]);
    expect(await configuredWorkRunsAgain(f.project, { scopeId: SCOPE, runId: 'r1', taskId: 't' }, f.options)).toBe(true); // a Docker worker without a network
  });
  it('a part inside the permit that the person opened first and declined is never delivered by the permit', async () => {
    const f = await job(['note.txt']); await f.start(); await f.waiting(); const first = await f.terminal(3_600_000);
    await first.type('/deliver\r'); await first.shows(CARD); await until(() => f.audit('work-permit-refused'), rows => rows.length === 1, 'the question is recorded'); await first.type('n'); await sleep(500); await first.close();
    const later = await f.terminal(BEAT); await later.type('/do ship it\r'); await sleep(BEAT * 8); expect(await f.head()).toBe(f.base); expect(await f.audit('work-permit-decision')).toEqual([]);
  });
});
