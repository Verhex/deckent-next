import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { main } from '#surfaces/core/cli/index.js';
import { permitDeliveryWatch } from '#surfaces/core/cli-terminal/index.js';
import { workPermitTargetRef } from '#composition/core/runs/index.js';
import { queueExecuteSchema } from '#engine/index.js';
import { clearConfigCache, CORE_SCHEMA, ErrorRegistry } from '#platform/index.js';
import { homeEnv } from '../support/host-platform.js';

// Owner 373, slice 1: the person's surfaces of a job's delivery permit (the decision itself: tests/contracts/engine/work-permit.test.ts).
const roots: string[] = [];
afterEach(() => { clearConfigCache(); for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const row = (commandId: string, over: object = {}) => ({ commandId, revision: 4, state: 'awaiting-confirmation', operation: 'delivery', delegation: { runId: 'r' }, identity: { runId: 'r', taskId: commandId }, target: { kind: 'git-ref', id: 'refs/heads/x' }, ...over });
function watch(rows: ReturnType<typeof row>[], deliver: (id: string) => Promise<unknown>, armed = true) {
  const list = vi.fn(async () => ({ schemaVersion: 1, records: rows })), enabled = vi.fn(async () => true), said: string[] = [];
  const value = permitDeliveryWatch({ scopeId: 's', pageSize: 50, armed, enabled, failed: error => `failed ${(error as { code: string }).code}`, list: list as never, deliver: (query => deliver(query.commandId)) as never, delivered: item => `delivered ${item.commandId}` });
  value.subscribe(text => { if (text !== null) said.push(text); }); return { ...value, list, enabled, said };
}

it('the open terminal asks only for waiting service tickets, says each delivery once, and tries a held one again after a growing pause', async () => {
  const rows = [row('held'), row('mine', { delegation: undefined }), row('undo', { operation: 'rollback' }), row('queued', { state: 'queued' }), row('ok')], asked: string[] = [];
  const f = watch(rows, async id => { asked.push(id); if (id === 'held') throw ErrorRegistry.createError('WORK_PERMIT_HOLD', { params: { reason: 'rule' } }); return { settledPrefix: 1, items: [{ commandId: id, published: true, state: 'settled' }] }; });
  await f.tick(); expect(asked).toEqual(['held', 'ok']); expect(f.said).toEqual(['delivered ok']);
  rows.splice(4, 1); await f.tick(); expect(asked).toEqual(['held', 'ok']); // its card asks; the next beat pauses
  await f.tick(); expect(asked).toHaveLength(3); for (let beat = 0; beat < 3; beat++) await f.tick(); expect(asked).toHaveLength(4); expect(f.said).toHaveLength(1);
  let onHold = true; const resumed = watch([row('ok')], async id => { if (onHold) throw ErrorRegistry.createError('WORK_PERMIT_HOLD', { params: { reason: 'job-stopped' } }); return { settledPrefix: 1, items: [{ commandId: id, published: true, state: 'settled' }] }; });
  await resumed.tick(); onHold = false; await resumed.tick(); await resumed.tick(); expect(resumed.said).toEqual(['delivered ok']); // P2-1: a job held and resumed goes on in the open terminal
  const off = watch([row('ok')], async () => { throw new Error('must not ask'); }, false); await off.tick(); expect(off.enabled).not.toHaveBeenCalled(); expect(off.list).not.toHaveBeenCalled(); // setting off, no permit seen: not even the setting is read
  off.enabled.mockResolvedValue(false); off.arm(); await off.tick(); expect(off.enabled).toHaveBeenCalledOnce(); expect(off.list).not.toHaveBeenCalled();
  let calls = 0; const busy = watch([row('ok')], async () => { calls++; throw ErrorRegistry.createError('LOCAL_RUNTIME_UNAVAILABLE'); }); await busy.tick(); await busy.tick(); expect(calls).toBe(2); expect(busy.said).toEqual(['failed LOCAL_RUNTIME_UNAVAILABLE']); // said once, tried on every beat
  busy.list.mockRejectedValue(ErrorRegistry.createError('QUEUE_CAPACITY')); await busy.tick(); await busy.tick(); expect(busy.said).toHaveLength(2); expect(busy.said[1]).toBe('failed QUEUE_CAPACITY');
  busy.list.mockResolvedValue({ schemaVersion: 1, records: [] }); await busy.tick(); busy.list.mockRejectedValue(ErrorRegistry.createError('QUEUE_CAPACITY')); await busy.tick(); expect(busy.said).toHaveLength(3); // worked in between: said again
  const turn = watch([row('ok')], async () => { throw ErrorRegistry.createError('QUEUE_TARGET_BUSY'); }); await turn.tick(); expect(turn.said).toEqual([]); // another ticket's turn is no failure
});

it.each([['en', 'every further delivery of job run-1 asks you'], ['tr', 'run-1 işinin bundan sonraki her teslimi size sorulur']] as const)('deckent permit withdraw takes one job\'s permit back at a terminal only (%s)', async (lang, text) => {
  const root = mkdtempSync(join(tmpdir(), 'deckent-permit-cli-')); roots.push(root); mkdirSync(join(root, '.deckent')); writeFileSync(join(root, '.deckent', 'config.json'), '{}');
  const withdrawWorkPermit = vi.fn(async () => {}); let out = '', err = '';
  let id = 'run-1'; const full = '4cbecf98-b9e1-42ae-a73c-a17e392ef803', run = (tty: boolean, ...extra: string[]) => main(['permit', 'withdraw', '--run', id, '--scope', 's', '--lang', lang, ...extra], { root, env: { ...homeEnv(join(root, 'home')), TERM: 'xterm-256color' }, withdrawWorkPermit, inspectSurfaceRunIds: async () => [full], stdin: { isTTY: tty, setRawMode() {}, on() {}, off() {} },
    stdout: { write: (value: string) => { out += value; }, isTTY: tty }, stderr: { write: (value: string) => { err += value; } } } as never);
  expect(await run(false)).not.toBe(0); expect(withdrawWorkPermit).not.toHaveBeenCalled(); expect(err).not.toBe('');
  expect(await run(true)).toBe(0); expect(withdrawWorkPermit).toHaveBeenCalledWith(root, { scopeId: 's', runId: 'run-1' }, expect.anything()); expect(out).toContain(text);
  // The documented --json works for a person at a terminal, and only there; the card's short id is completed, and an unknown one is refused, not "withdrawn".
  out = ''; expect(await run(true, '--json')).toBe(0); expect(JSON.parse(out)).toMatchObject({ runId: 'run-1', permit: 'withdrawn' }); expect(await run(false, '--json')).not.toBe(0); expect(withdrawWorkPermit).toHaveBeenCalledTimes(2);
  id = '4cbecf98'; expect(await run(true)).toBe(0); expect(withdrawWorkPermit).toHaveBeenLastCalledWith(root, { scopeId: 's', runId: full }, expect.anything());
  id = 'deadbeef'; expect(await run(true)).not.toBe(0); expect(withdrawWorkPermit).toHaveBeenCalledTimes(3);
});

it('the setting is off unless written, versioned and bounded; the permit request carries no consent', () => {
  const execution = (workPermit?: unknown) => CORE_SCHEMA.shape.execution.parse({ docker: { executable: '/usr/bin/docker', imageId: 'sha256:' + 'a'.repeat(64), memoryBytes: 1, pids: 1, cpus: 1, logMaxSizeKiB: 1, logMaxFiles: 1, tmpBytes: 1,
    deadlineMs: 1, controlTimeoutMs: 1, outputBytes: 1 }, git: { gitExecutable: 'git', timeoutMs: 1 }, adoption: { targets: [], ...(workPermit === undefined ? {} : { workPermit }) } })?.adoption;
  expect(execution()).not.toHaveProperty('workPermit');
  const value = { schemaVersion: 1, enabled: true, validityMs: 3_600_000 }; expect(execution(value)?.workPermit).toEqual(value); expect(execution({ ...value, coveredClasses: 'small-and-feature' })?.workPermit).toMatchObject({ coveredClasses: 'small-and-feature' });
  expect(execution({ ...value, alwaysAskPaths: ['pricing/**'] })?.workPermit).toMatchObject({ alwaysAskPaths: ['pricing/**'] });
  for (const bad of ['', '/etc/**', 'a\u200bb']) expect(() => execution({ ...value, alwaysAskPaths: [bad] })).toThrow();
  for (const bad of [{ ...value, schemaVersion: 2 }, { ...value, validityMs: 1 }, { ...value, validityMs: 86_400_001 }, { ...value, target: 'refs/heads/main' }, ...['design', 'architecture', 'security-critical', 'test', 'feature'].map(coveredClasses => ({ ...value, coveredClasses }))]) expect(() => execution(bad)).toThrow();
  const query = { schemaVersion: 1, scopeId: 's', commandId: 'c' };
  expect(queueExecuteSchema.safeParse({ ...query, permit: true }).success).toBe(true);
  for (const bad of [{ ...query, permit: false }, query, { ...query, permit: true, grantedBy: 'me' }]) expect(queueExecuteSchema.safeParse(bad).success).toBe(false);
});

it('a permit can only name the registered, listed and unprotected delivery branch', () => {
  const ref = 'refs/heads/dogfood/adopted', at = (baseRef: string, targets: string[], protectedTargets: string[] = []) => workPermitTargetRef({ workTargets: { targets: [{ baseRef }] }, adoption: { targets, protectedTargets } } as never);
  expect(at(ref, [ref])).toBe(ref); expect(workPermitTargetRef(undefined as never)).toBeNull();
  expect([at(ref, []), at(ref, [ref], [ref]), at('refs/heads/main', ['refs/heads/main'])]).toEqual([null, null, null]);
});
