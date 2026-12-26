import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { readFile, writeFile } from 'node:fs/promises';
import { productResourcePath } from '#platform/index.js';
import { checkConfiguredWorkspaceIntegration, describeConfiguredDeliverySummaries } from '#composition/core/workspace-patch/index.js';
import { queueSummaryRequest, readConsentSummaries } from '#surfaces/core/delivery-summary/index.js';
import { git, principals, TARGET } from '../support/delivery-queue-fixture.js';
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
/** The summary of one part's ticket as its person's card reads it, in this process. */
const ticketOf = async (f: Job, taskId: string) => (await f.tickets()).find(row => row.identity.taskId === taskId && row.operation === 'delivery')!;
const summaryOf = async (f: Job, ticket: Awaited<ReturnType<typeof ticketOf>>) => (await describeConfiguredDeliverySummaries(f.project, [queueSummaryRequest(ticket, 0)], f.options))[0]!;
const consent = (f: Job, ticket: Awaited<ReturnType<typeof ticketOf>>, operation: 'publish' | 'rollback') => readConsentSummaries({ operation, items: [{ commandId: ticket.commandId }] } as never, async () => ticket, requests => describeConfiguredDeliverySummaries(f.project, requests, f.options));
/** One right of this person taken back while the job waits. */
const deny = async (f: Job, action: string, kind: string, ids: readonly string[]) => { const path = productResourcePath(f.layout, 'policy'), policy = JSON.parse(await readFile(path, 'utf8'));
  policy.revision += '-less'; policy.grants.push({ id: `no-${action}`, effect: 'deny', actions: [action], scopes: [SCOPE], principals, resource: { kind, ids } }); await writeFile(path, JSON.stringify(policy), { mode: 0o600 }); };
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
  // Review REV-332: the cards of such a part read more than its own stored patch, so they ask for the rights to that as well.
  it('without the right to read the part before it, no card shows or asks for the change on top of it, and the permit holds', async () => {
    const f = await job(['long.txt', 'long.txt'], 2000, ['u']); await f.start(); await f.ready('t'); await yes(f, 't'); await f.arrive('long.txt'); await f.ready('u'); const head = await f.head(), u = await ticketOf(f, 'u'), t = await ticketOf(f, 't');
    expect((await summaryOf(f, u)).change).toMatchObject({ state: 'available', added: 1, removed: 301 }); await deny(f, 'read-output', 'attempt', [t.identity.attemptId]);
    expect((await summaryOf(f, u)).change).toEqual({ state: 'withheld', unread: true }); await expect(consent(f, u, 'publish')).rejects.toMatchObject({ code: 'POLICY_DENIED' });
    await expect(checkConfiguredWorkspaceIntegration(f.project, u.identity, f.options)).rejects.toMatchObject({ code: 'POLICY_DENIED' });
    const tty = await f.terminal(BEAT); await tty.type('/do ship it\r'); await tty.shows('POLICY_DENIED'); expect(await decided(f)).toEqual([]); expect(await f.head()).toBe(head);
  });
  it('without the right to use the target, the card runs no Git there and says so; a part built on no other part reads as before', async () => {
    const f = await job(['long.txt', 'long.txt'], 2000, ['u']); await f.start(); await f.ready('t'); await yes(f, 't'); await f.arrive('long.txt'); await f.ready('u'); const u = await ticketOf(f, 'u'), t = await ticketOf(f, 't');
    await deny(f, 'use', 'work-target', 'all' as never);
    expect((await summaryOf(f, u)).change).toEqual({ state: 'withheld', unread: true }); await expect(consent(f, u, 'publish')).rejects.toMatchObject({ code: 'POLICY_DENIED' });
    expect((await summaryOf(f, t)).change).toMatchObject({ state: 'available', added: 301, removed: 0 }); await expect(consent(f, t, 'publish')).resolves.toHaveLength(1);
  });
  it('the card that takes such a part back counts what its yes undoes, from the same candidate as its files', async () => {
    const f = await job(['long.txt', 'long.txt'], 2000, ['u']); await f.start(); await f.ready('t'); await yes(f, 't'); await f.arrive('long.txt'); await f.ready('u'); const before = await f.head(); await yes(f, 'u'); await until(f.head, head => head !== before, 'u arrives', f.notes); const after = await f.head();
    await until(async () => (await ticketOf(f, 'u')).state, state => state === 'settled', 'u settles', f.notes);
    const back = f.command('task', 'integration-queue-rollback', '--scope', SCOPE, '--command-id', 'back', '--source-command-id', (await ticketOf(f, 'u')).commandId); await back.shows('back');
    await until(f.tickets, rows => rows.some(row => row.commandId === 'back' && row.state === 'awaiting-confirmation'), 'the way back waits', f.notes); const ticket = (await f.tickets()).find(row => row.commandId === 'back')!;
    expect((await summaryOf(f, ticket)).change).toMatchObject({ state: 'available', files: 1, added: 301, removed: 1 });
    const cli = f.command('task', 'integration-queue-confirm', '--scope', SCOPE, '--command-id', 'back'); await cli.shows('y/N'); expect(cli.output()).toContain('Changed: 1 file, +301 −1'); expect(cli.output()).toContain('long.txt'); await cli.type('y\r');
    await until(f.head, head => head !== after, 'u is taken back', f.notes); expect(await git(f.target, 'diff', '--numstat', after, TARGET)).toBe('301\t1\tlong.txt');
  });
});
