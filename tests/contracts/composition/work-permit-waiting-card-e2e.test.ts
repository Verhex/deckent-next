import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { TargetBatchConfirmation, TargetBatchExecutor } from '#engine/index.js';
import { clearConfigCache } from '#platform/index.js';
import { git, TARGET } from '../support/delivery-queue-fixture.js';
import { BEAT, CARD, closeJobs, CTRL_O, job, LIST, stateModelEvidence, until } from '../support/work-permit-job.js';

// BeUser R3 (2026-12-26), findings 1 to 3 and 8: a question that waits is seen, whatever happened to the terminal or the card that asked it. Same fixture and stand-ins as work-permit-terminal-e2e.
vi.mock('#platform/index.js', async original => (await import('../support/service-build.js')).withServiceBuild(original as () => Promise<object>));
vi.mock('#adapters/index.js', async original => (await import('../support/container-coding-worker.js')).withContainerCodingWorker(original as () => Promise<object>));
beforeAll(stateModelEvidence); afterEach(closeJobs, 60_000);
const WAITS = 'Part t (job r1) waits for your answer';

describe.skipIf(process.platform !== 'linux' || !process.env['DECKENT_TEST_DOCKER_IMAGE'])('a waiting question of a job with a permit', { timeout: 240_000 }, () => {
  it('is named in an open and in a new terminal after the one that asked was killed; the independent part arrives before the no, which ends the notice', async () => {
    const f = await job(['package.json', 'later.txt']); await f.start(); await f.ready('t'); const open = await f.terminal(BEAT), asking = await f.terminal(BEAT);
    await asking.type('/do ship it\r'); await asking.shows('it touches a place that always asks', 90_000); await asking.close(); // killed
    await open.shows(WAITS); const fresh = await f.terminal(BEAT); await fresh.shows(WAITS); await sleep(BEAT * 6); expect(fresh.output().split(WAITS)).toHaveLength(2);
    await f.arrive('later.txt'); await f.standing('t'); expect(await f.files()).not.toContain('package.json');
    // An attempt that stops before its effect is prepared and decided again: one row per attempt, never a second delivery.
    const decided = await f.audit('work-permit-decision'); expect(decided.length).toBeGreaterThan(0);
    expect(decided).toEqual(decided.map(() => expect.objectContaining({ taskId: 'u', verdict: 'deliver' }))); expect(await git(f.target, 'rev-list', '--count', `${f.base}..${TARGET}`)).toBe('1');
    await fresh.type('/deliver\r'); await fresh.shows(CARD + 'Part t'); await fresh.shows('Awaiting human confirmation'); await fresh.type('n'); await fresh.shows('It left the delivery queue');
    const after = await f.terminal(BEAT); await sleep(BEAT * 5); expect(after.output()).not.toContain('waits for your answer'); expect(await f.files()).not.toContain('package.json');
    expect([open, fresh, after].map(tty => tty.output()).join('').replace(/[│┃\s]+/gu, '')).not.toContain('permitwithdraw--scopes--runr1');
  });
  it('a yes that came too late moves nothing and says how to go on; closing it is no answer, and the current card delivers', async () => {
    const f = await job(['package.json']); await f.start(); await f.ready('t'); const tty = await f.terminal(BEAT); await tty.type('/do ship it\r'); await tty.shows('it touches a place that always asks', 90_000); await tty.shows('Awaiting human confirmation');
    await tty.type(CTRL_O); await tty.shows('WINDOW-FOCUS'); await tty.type('y'); await tty.shows('y write this'); const moved = await git(f.target, 'commit-tree', `${f.base}^{tree}`, '-p', f.base, '-m', 'moved'); await git(f.target, 'update-ref', TARGET, moved, f.base);
    expect((await f.standing('t')).basis?.effective).toBe(moved);
    await tty.type('y'); await tty.shows('This yes does not count'); await tty.shows('Awaiting human confirmation'); expect(tty.screen()).not.toContain('Press r here');
    expect(tty.output()).not.toContain('Adopt the verified'); expect(await f.head()).toBe(moved);
    expect(await f.audit('work-permit-decision')).toEqual([]);
    await tty.type('\u001b'); await f.standing('t'); await tty.shows('Ship the part (job r1) waits for your answer'); expect((await f.audit('work-permit-refused')).map(row => (row as { cause: string }).cause)).toEqual(['asked']);
    await tty.type('/deliver\r'); await tty.shows(CARD); await tty.shows('Awaiting human confirmation'); await tty.type('y'); await tty.shows('y write this'); await tty.type('y'); await tty.shows('Adopt the verified'); await tty.type('y');
    await until(f.files, rows => rows.includes('package.json'), 'the part arrives', f.notes);
  });
  it.each(['during', 'after'] as const)('a yes %s an independent delivery refreshes the same question without a second key', async when => {
    const f = await job(['package.json', 'later.txt']); await f.start();
    const before = await f.standing('t'); await f.standing('u');
    // Only the second terminal runs the permit watch while the first is answering.
    const tty = await f.terminal(3_600_000);
    await tty.type('/deliver\r'); await tty.shows(LIST); await tty.type('\r'); await tty.shows('Awaiting human confirmation');
    await tty.type('y'); await tty.shows('y write this');
    const execute = TargetBatchExecutor.prototype.execute, release = Promise.withResolvers<void>();
    const answer = vi.spyOn(TargetBatchConfirmation.prototype, 'answerCard');
    const gate = vi.spyOn(TargetBatchExecutor.prototype, 'execute').mockImplementationOnce(async function (this: TargetBatchExecutor, ...args) {
      await release.promise;
      return execute.apply(this, args);
    });
    try {
      await f.terminal(BEAT);
      await until(async () => gate.mock.calls.length, n => n === 1, 'the permit holds the target', f.notes);
      if (when === 'after') { release.resolve(); await f.arrive('later.txt'); await f.standing('t'); }
      await tty.type('y');
      await until(async () => answer.mock.calls.length, n => n === 1, 'the service received the answer', f.notes);
      if (when === 'during') { expect(await f.head()).toBe(f.base); release.resolve(); }
      await tty.shows('The card was refreshed after another job was delivered, so this yes does not count.');
      await tty.shows('Awaiting human confirmation');
      expect(tty.screen()).toContain(CARD + 'Part t');
      expect(tty.output()).not.toContain('r: refresh queue · n: close');
      expect(await f.files()).toContain('later.txt'); expect(await f.files()).not.toContain('package.json');
      expect(await f.standing('t')).toMatchObject({ commandId: before.commandId, basis: { effective: await f.head() } });
      expect(await f.audit('target-batch-decision')).toEqual([]);
      await tty.type('y'); await tty.shows('y write this'); await tty.type('y'); await tty.shows('Adopt the verified'); await tty.type('y');
      await f.arrive('package.json', 'later.txt');
    } finally { release.resolve(); gate.mockRestore(); answer.mockRestore(); }
  });
  it('a timeout keeps the ticket while the independent part passes, and /deliver asks again on the new base', async () => {
    const f = await job(['package.json', 'later.txt']); await f.start(); await f.ready('t'); await until(f.tickets, rows => rows.length === 2, 'the part behind it', f.notes); const before = (await f.standing('t')).commandId, tty = await f.terminal(3_600_000, 'on', '6000');
    await tty.type('/do ship it\r'); await tty.shows('it touches a place that always asks', 90_000); await tty.shows('Awaiting human confirmation'); await tty.type(CTRL_O); await tty.shows('WINDOW-FOCUS');
    await tty.type('y'); await tty.shows('y write this'); await tty.shows('Time is up'); // the publication card
    await f.terminal(BEAT); await f.arrive('later.txt'); const passed = await f.head(); expect(passed).not.toBe(f.base);
    const causes = async () => (await f.audit('work-permit-refused')).map(row => (row as { cause: string }).cause);
    const kept = async () => {
      expect(await causes()).toEqual(['asked']); expect(await f.audit('work-permit-decision')).toMatchObject([{ taskId: 'u' }]);
      expect(await f.standing('t')).toMatchObject({ commandId: before, basis: { effective: passed } });
      expect(await f.head()).toBe(passed); expect(await f.files()).not.toContain('package.json');
    };
    await kept();
    await tty.type('r'); await tty.shows('Awaiting human confirmation'); await tty.type('y'); await tty.shows('y write this'); await tty.type('y'); await tty.shows('Adopt the verified'); await tty.shows('Time is up'); await kept(); // the adoption card
    await tty.type('\u001b'); await tty.shows(WAITS); await kept();
    await tty.type('/deliver\r'); await tty.shows(CARD + 'Part t'); await tty.shows('Awaiting human confirmation'); await tty.type('y'); await tty.shows('y write this'); await tty.type('y'); await tty.shows('Adopt the verified'); await tty.type('y');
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
