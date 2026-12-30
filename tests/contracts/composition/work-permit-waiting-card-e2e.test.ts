import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { clearConfigCache } from '#platform/index.js';
import { git, TARGET } from '../support/delivery-queue-fixture.js';
import { BEAT, CARD, closeJobs, CTRL_O, job, LIST, stateModelEvidence, until } from '../support/work-permit-job.js';

// BeUser R3 (2026-12-26), findings 1 to 3 and 8: a question that waits is seen, whatever happened to the terminal or the card that asked it. Same fixture and stand-ins as work-permit-terminal-e2e.
vi.mock('#platform/index.js', async original => (await import('../support/service-build.js')).withServiceBuild(original as () => Promise<object>));
vi.mock('#adapters/index.js', async original => (await import('../support/container-coding-worker.js')).withContainerCodingWorker(original as () => Promise<object>));
beforeAll(stateModelEvidence); afterEach(closeJobs, 60_000);
const WAITS = 'Part t (job r1) waits for your answer';

describe.skipIf(process.platform !== 'linux' || !process.env['DECKENT_TEST_DOCKER_IMAGE'])('a waiting question of a job with a permit', { timeout: 240_000 }, () => {
  it('is named in an open and in a new terminal after the one that asked was killed; after the no it is not, and the part behind it arrives', async () => {
    const f = await job(['package.json', 'later.txt']); await f.start(); await f.ready('t'); const open = await f.terminal(BEAT), asking = await f.terminal(BEAT);
    await asking.type('/do ship it\r'); await asking.shows('it touches a place that always asks', 90_000); await asking.close(); // killed
    await open.shows(WAITS); const fresh = await f.terminal(BEAT); await fresh.shows(WAITS); await sleep(BEAT * 6); expect(fresh.output().split(WAITS)).toHaveLength(2);
    await fresh.type('/deliver\r'); await fresh.shows(LIST); await fresh.type('\r'); await fresh.shows('Awaiting human confirmation'); await fresh.type('n'); await fresh.shows('It left the delivery queue');
    const after = await f.terminal(BEAT); await f.arrive('later.txt'); await sleep(BEAT * 5); expect(after.output()).not.toContain('waits for your answer'); expect(await f.files()).not.toContain('package.json');
    expect([open, fresh, after].map(tty => tty.output()).join('').replace(/[│┃\s]+/gu, '')).not.toContain('permitwithdraw--scopes--runr1');
  });
  it('a yes that came too late moves nothing and says how to go on; closing it is no answer, and the current card delivers', async () => {
    const f = await job(['package.json']); await f.start(); await f.ready('t'); const tty = await f.terminal(BEAT); await tty.type('/do ship it\r'); await tty.shows('it touches a place that always asks', 90_000); await tty.shows('Awaiting human confirmation');
    await tty.type(CTRL_O); await tty.shows('WINDOW-FOCUS'); await tty.type('y'); await tty.shows('y write this'); const moved = await git(f.target, 'commit-tree', `${f.base}^{tree}`, '-p', f.base, '-m', 'moved'); await git(f.target, 'update-ref', TARGET, moved, f.base);
    await tty.type('y'); await tty.shows('Adopt the verified'); await tty.type('y'); await tty.shows('This yes does not count'); expect(await f.head()).toBe(moved);
    await tty.type('\u001b'); await f.standing('t'); await tty.shows('Ship the part (job r1) waits for your answer'); expect((await f.audit('work-permit-refused')).map(row => (row as { cause: string }).cause)).toEqual(['asked']);
    await tty.type('/deliver\r'); await tty.shows(CARD); await tty.shows('Awaiting human confirmation'); await tty.type('y'); await tty.shows('y write this'); await tty.type('y'); await tty.shows('Adopt the verified'); await tty.type('y');
    await until(f.files, rows => rows.includes('package.json'), 'the part arrives', f.notes);
  });
  it('a card nobody answers in time is no No: the ticket and the branch stay, the parts behind wait, and /deliver asks again and delivers', async () => {
    const f = await job(['package.json', 'later.txt']); await f.start(); await f.ready('t'); await until(f.tickets, rows => rows.length === 2, 'the part behind it', f.notes); const before = (await f.standing('t')).commandId, tty = await f.terminal(BEAT, 'on', '6000');
    await tty.type('/do ship it\r'); await tty.shows('it touches a place that always asks', 90_000); await tty.shows('Awaiting human confirmation'); await tty.type(CTRL_O); await tty.shows('WINDOW-FOCUS');
    const causes = async () => (await f.audit('work-permit-refused')).map(row => (row as { cause: string }).cause), kept = async () => { expect(await causes()).toEqual(['asked']); expect((await f.standing('t')).commandId).toBe(before); expect(await f.head()).toBe(f.base); };
    await tty.type('y'); await tty.shows('y write this'); await tty.shows('Time is up'); await kept(); // the publication card
    await tty.type('r'); await tty.shows('Awaiting human confirmation'); await tty.type('y'); await tty.shows('y write this'); await tty.type('y'); await tty.shows('Adopt the verified'); await tty.shows('Time is up'); await kept(); // the adoption card
    await tty.type('\u001b'); await tty.shows(WAITS); await kept();
    await tty.type('/deliver\r'); await tty.shows(LIST); await tty.type('\r'); await tty.shows('Awaiting human confirmation'); await tty.type('y'); await tty.shows('y write this'); await tty.type('y'); await tty.shows('Adopt the verified'); await tty.type('y');
    await f.arrive('package.json', 'later.txt'); expect(await causes()).toEqual(['asked']);
  });
  it('with the setting off, a new terminal still names the ticket that holds the others, once and without a record; its card left open comes back in the next terminal on the same ticket', async () => {
    const f = await job(['package.json', 'later.txt']); await f.start(); await f.ready('t'); await until(f.tickets, rows => rows.length === 2, 'the part behind it', f.notes); const file = join(f.project, '.deckent/config.json'), config = JSON.parse(await readFile(file, 'utf8')); config.execution.adoption.workPermit.enabled = false; await writeFile(file, JSON.stringify(config)); clearConfigCache();
    const ids = async () => (await f.tickets()).map(row => row.commandId).sort(), before = await ids(), first = await f.terminal(BEAT, 'off'); await first.shows(WAITS); await sleep(BEAT * 6); expect(first.output().split(WAITS)).toHaveLength(2);
    expect(await f.audit('work-permit-refused')).toEqual([]); expect(await f.audit('work-permit-decision')).toEqual([]);
    await first.type('/deliver\r'); await first.shows(LIST); await first.type('\r'); await first.shows('Awaiting human confirmation'); await first.close(); // killed with the card open
    const next = await f.terminal(BEAT, 'off'); await next.shows(WAITS); await next.type('/deliver\r'); await next.shows(LIST); await next.type('\r'); await next.shows('Awaiting human confirmation'); expect(await ids()).toEqual(before);
  });
});
