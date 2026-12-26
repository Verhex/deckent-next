import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { BEAT, closeJobs, job, SCOPE, stateModelEvidence, until } from '../support/work-permit-job.js';

// BeUser permit walk round 2 (2026-12-26): a part built on another one, and a job that did not finish. Same fixture and stand-ins as work-permit-terminal-e2e.
vi.mock('#adapters/index.js', async original => (await import('../support/container-coding-worker.js')).withContainerCodingWorker(original as () => Promise<object>));
beforeAll(stateModelEvidence); afterEach(closeJobs, 60_000);

describe.skipIf(process.platform !== 'linux' || !process.env['DECKENT_TEST_DOCKER_IMAGE'])('a whole job with a permit', { timeout: 240_000 }, () => {
  it('a part that starts from another part does not hold the queue once that one arrived; its card says to ask for the work again', async () => {
    const f = await job(['one.txt', 'two.txt', 'three.txt'], 2000, ['u'], 0); await f.start(); const tty = await f.terminal(BEAT); await tty.type('/do ship it\r');
    await f.arrive('one.txt', 'three.txt'); await tty.shows('ask for this work again with /do'); await tty.shows('PATCH_BASE_ADVANCED');
    expect(await f.files()).not.toContain('two.txt'); expect((await f.audit('work-permit-decision')).map(row => (row as { taskId: string }).taskId)).not.toContain('u');
  });
  it('R2: when another part failed, the accepted part that asks opens its card, /deliver opens it again and its yes delivers it', async () => {
    const f = await job(['package.json', 'fails.txt']); await f.start(); await f.ready('t'); const tty = await f.terminal(BEAT);
    await until(async () => (await f.run()).state.kind, kind => kind === 'parked', 'the job stops', f.notes);
    await tty.type('/do ship it\r'); await tty.shows('it touches a place that always asks'); await tty.close(); await f.ready('t');
    const later = await f.terminal(BEAT); await later.type('/deliver\r'); await later.shows('Awaiting human confirmation'); await later.close(); await f.ready('t'); // the only waiting part: its card opens at once
    const closed = f.command('run', 'close', '--scope', SCOPE, '--id', 'r1'); await closed.shows('r1'); void closed;
    const cli = f.command('task', 'deliver', '--scope', SCOPE, '--run', 'r1', '--task', 't'); await cli.shows('Write refs/heads/dogfood/adopted?'); await cli.type('y'); await cli.shows('Move refs/heads/dogfood/adopted'); await cli.type('y');
    await f.arrive('package.json');
  });
});
