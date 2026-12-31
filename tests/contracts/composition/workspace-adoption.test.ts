import { unpermittedAsk } from '../support/delivery-ask.js';
import { configuredDeliveryCarries, configuredRunCarriesPermit, interactiveDeliveryHandlers, recordDirectDeliveryAsked } from '#composition/core/workspace-patch/index.js';
import { confirmedDelivery, confirmedAdoption, confirmedRollback } from '../support/delivery-terminal.js';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { evaluateTask, prepareConfiguredWorkspaceIntegration,
  rollbackConfiguredWorkspaceIntegration } from '../../../src/index.js';
import { adoptionFenceRef, deliveryAskClient, type EffectAnswer } from '#engine/index.js';
import { inspectConfiguredRun } from '#composition/core/runs/index.js';
import { deliveredTargets, recoveryTargets } from '#surfaces/core/delivery-port/index.js';
import { GitIntegrationAdoption, listSurfaceRunIds, openSqliteLedger } from '#adapters/index.js';
import { clearConfigCache, ErrorRegistry, loadConfig, productResourcePath } from '#platform/index.js';
import { readyDeliveryFixture, type FixtureTracker } from '../support/workspace-patch-fixture.js';

const track: FixtureTracker = { roots: [], cleanup: [] };
afterEach(async () => {
  vi.restoreAllMocks();
  for (const close of track.cleanup.splice(0).reverse()) await close();
  clearConfigCache(); for (const root of track.roots.splice(0)) await rm(root, { recursive: true, force: true });
});
const target = 'refs/heads/adopted';
const actions = ['read-output', 'prepare-integration', 'deliver-integration', 'evaluate', 'adopt-integration', 'rollback-integration'];

/** Delivered (reference-only) attempt, not yet evaluated, with a not-checked-out adoption branch at the delivery base. */
async function delivered() {
  const f = await readyDeliveryFixture(track, { adoptionTargets: [target] }); await f.policy(actions);
  await prepareConfiguredWorkspaceIntegration(f.project, f.command, f.options);
  const delivery = await confirmedDelivery(f.project,
    { schemaVersion: 1, commandId: 'delivery', identity: f.identity, integrationCommandId: 'candidate' }, f.options);
  const evaluate = async () => {
    const run = (await f.runtime.store.loadRun(f.identity.scopeId, f.identity.runId))!;
    const result = await evaluateTask(f.project, { schemaVersion: 1, commandId: 'evaluation', identity: f.identity, expectedRevision: run.revision }, f.options);
    expect(result.evaluation.run.tasks[0]!.phase).toBe('accepted');
  };
  const adopt = (commandId: string, extra: Record<string, unknown> = {}) => confirmedAdoption(f.project,
    { schemaVersion: 2, commandId, identity: f.identity, deliveryCommandId: 'delivery', targetRef: target, ...extra } as never, f.options);
  const rollback = (commandId: string, adoptionCommandId: string) => confirmedRollback(f.project,
    { schemaVersion: 1, commandId, identity: f.identity, adoptionCommandId }, f.options);
  /** The public SDK producer: no human answer capability. */
  const rollbackSdk = (commandId: string, adoptionCommandId: string) => rollbackConfiguredWorkspaceIntegration(f.project,
    { schemaVersion: 1, commandId, identity: f.identity, adoptionCommandId }, f.options);
  const tip = () => f.git('rev-parse', target);
  const ledger = (commandId: string) => {
    const db = new DatabaseSync(productResourcePath(f.runtime.layout, 'ledger'), { readOnly: true });
    try { return db.prepare('SELECT sequence,settled FROM workspace_adoptions WHERE command_id=?').get(commandId); } finally { db.close(); }
  };
  return { ...f, plan: delivery.plan, evaluate, adopt, rollback, rollbackSdk, tip, ledger };
}

async function checkoutDuringWitness(f: Awaited<ReturnType<typeof delivered>>, operation: 'adopt' | 'rollback') {
  const worktree = join(f.root, 'other-checkout');
  const refs = () => f.git('for-each-ref', '--format=%(refname) %(objectname)', target, adoptionFenceRef(target));
  const before = await refs();
  for (const state of ['new', 'resumed']) {
    // After yes: the witness checks the answer, then guards the claim (new only) and finally the move.
    let remaining = -1;
    const terminal = interactiveDeliveryHandlers(async () => { remaining = state === 'new' ? 3 : 2; return 'yes'; }, {
      async attest() {
        if (--remaining === 0) await f.git('worktree', 'add', worktree, 'adopted');
        return true;
      },
    }, unpermittedAsk);
    const input = { commandId: operation, identity: f.identity };
    const result = operation === 'adopt'
      ? terminal.adopt(f.project, { ...input, schemaVersion: 2, deliveryCommandId: 'delivery', targetRef: target }, f.options)
      : terminal.rollback(f.project, { ...input, schemaVersion: 1, adoptionCommandId: 'adopt' }, f.options);
    await expect(result, state).rejects.toMatchObject({ code: 'ADOPTION_TARGET_CHECKED_OUT' });
    expect(remaining).toBe(0);
    expect(await refs()).toBe(before);
    expect(f.ledger(operation)).toMatchObject({ settled: 0 });
    await f.git('worktree', 'remove', worktree);
  }
}

describe.skipIf(process.platform !== 'linux' || !process.env.DECKENT_TEST_DOCKER_IMAGE)('verified-delivery branch adoption and rollback', () => {
  it('owner 373: before a card outside the queue opens for a part of a job with a permit, the record that ends the permit for that part is kept; without it there is no card', async () => {
    const f = await delivered(); await f.evaluate(); await f.git('branch', 'adopted', f.base);
    const input = (commandId: string) => ({ schemaVersion: 2 as const, commandId, identity: f.identity, deliveryCommandId: 'delivery', targetRef: target });
    const sql = <T>(use: (db: ReturnType<typeof openSqliteLedger>) => T) => { const db = openSqliteLedger(productResourcePath(f.runtime.layout, 'ledger'), { busyTimeoutMs: 5000, journalMode: 'wal', durability: 'full' }, 'forbid'); try { return use(db); } finally { db.close(); } };
    const kept = () => sql(db => db.prepare("SELECT record FROM audit_events WHERE kind='work-permit-refused'").all().map(row => (JSON.parse(String(row.record)).event as { subject: object }).subject));
    // Without a work target the service has no queue to ask, so this side keeps the record itself.
    const ask = deliveryAskClient({ carriesPermit: part => configuredRunCarriesPermit(f.project, part, f.options), carries: part => configuredDeliveryCarries(f.project, part, f.options), queued: async () => false, interactive: async () => {}, direct: (part, ask) => recordDirectDeliveryAsked(f.project, part, f.options, ask),
      call: async () => { throw ErrorRegistry.createError('QUEUE_WORK_TARGET_REQUIRED'); } });
    let said: EffectAnswer = 'no'; const seen: object[][] = [], terminal = interactiveDeliveryHandlers(async () => { seen.push(kept()); return said; }, { attest: async () => true }, ask);
    await expect(terminal.adopt(f.project, input('plain'), f.options)).rejects.toMatchObject({ code: 'DELIVERY_CONFIRMATION_DECLINED' }); expect(seen).toEqual([[]]); // no permit: no record
    const permit = { schemaVersion: 1, kind: 'target-queue', target: { kind: 'git-ref', id: target }, tasks: [f.identity.taskId], workClasses: ['small'], requiredClasses: ['small'], maxFiles: 10, maxLines: 300, maxBytes: 65_536, reattempts: 1, rule: { id: 'autonomy', version: 1, digest: 'a'.repeat(64) }, expiresAt: 9e12 };
    sql(db => { db.prepare("UPDATE runs SET list_v1=NULL,revision=revision+1,snapshot=json_set(snapshot,'$.proposal',json(?),'$.revision',revision+1) WHERE run_id=?").run(JSON.stringify({ schemaVersion: 1, proposalId: 'plan', digest: 'a'.repeat(64), budgetCeiling: { currency: 'USD', limitMinorUnits: 0 }, requiredPermissions: [], admission: null, permit }), f.identity.runId);
      db.exec("CREATE TRIGGER no_ask BEFORE INSERT ON audit_events WHEN NEW.kind='work-permit-refused' BEGIN SELECT RAISE(ABORT,'full'); END"); });
    await expect(terminal.adopt(f.project, input('lost'), f.options)).rejects.toMatchObject({ code: 'QUEUE_ASK_NOT_RECORDED' }); expect(seen).toHaveLength(1);
    sql(db => db.exec('DROP TRIGGER no_ask'));
    for (said of ['expired', 'closed'] as const) { await expect(terminal.adopt(f.project, input(said), f.options)).rejects.toMatchObject({ code: 'DELIVERY_CONFIRMATION_UNANSWERED' }); expect(kept()).toMatchObject([{ cause: 'asked' }]); expect(await f.tip()).toBe(f.base); } // no answer is no No
    seen.length = 1; said = 'no'; await expect(terminal.adopt(f.project, input('asked'), f.options)).rejects.toMatchObject({ code: 'DELIVERY_CONFIRMATION_DECLINED' });
    expect(seen[1]).toEqual([{ kind: 'work-permit-refused', runId: f.identity.runId, taskId: f.identity.taskId, cause: 'asked' }]); expect(await f.tip()).toBe(f.base);
    expect(kept()).toMatchObject([{ cause: 'asked' }, { cause: 'declined', taskId: f.identity.taskId }]); // the no itself is kept, for the parts built on this one
  });
  it('review REV-322 P1: a yes on a delivery or adoption card outside the queue does not cover a no given after the card was drawn; the current card asks again and nothing moved', async () => {
    const f = await readyDeliveryFixture(track, { adoptionTargets: [target] }); await f.policy(actions); await prepareConfiguredWorkspaceIntegration(f.project, f.command, f.options); await f.git('branch', 'adopted', f.base);
    let carries: unknown, late: 'yes' | 'guard' | 'target' = 'yes', left = -1, reads = -1; const no = [{ taskId: 'first', how: 'declined' }], cards: unknown[] = [];
    const refs = () => f.git('for-each-ref', '--format=%(refname) %(objectname)'), ask = Object.assign(async (part: object) => { const now = carries; if (--reads === 0) carries = no; return { state: 'asked', asked: { ...part, reason: null, commandId: null, permit: true, ...(now ? { carries: now } : {}) } }; }, { decline: async () => 'none' }) as never;
    let before = await refs();
    const terminal = interactiveDeliveryHandlers(async view => { cards.push(view.carries); expect(await refs()).toBe(before); if (cards.length === 1) { if (late === 'yes') carries = no; else if (late === 'guard') left = 2; else reads = 2; } // 'target': after the guard's own last read, while the target is checked
 return 'yes'; },
      { attest: async () => { if (--left === 0) carries = no; return true; } }, ask);
    const fresh = async (how: typeof late) => { carries = undefined; late = how; cards.length = 0; before = await refs(); };
    await fresh('yes'); await terminal.deliver(f.project, { schemaVersion: 1, commandId: 'delivery', identity: f.identity, integrationCommandId: 'candidate' }, f.options); expect(cards).toEqual([undefined, no]);
    const run = (await f.runtime.store.loadRun(f.identity.scopeId, f.identity.runId))!; await evaluateTask(f.project, { schemaVersion: 1, commandId: 'evaluation', identity: f.identity, expectedRevision: run.revision }, f.options);
    for (const how of ['yes', 'guard', 'target'] as const) {
      await fresh(how); const adopted = await terminal.adopt(f.project, { schemaVersion: 2, commandId: `adopt-${how}`, identity: f.identity, deliveryCommandId: 'delivery', targetRef: target }, f.options);
      expect(cards, how).toEqual([undefined, no]); expect(await f.git('rev-parse', target)).toBe(adopted.toCommit); await confirmedRollback(f.project, { schemaVersion: 1, commandId: `rollback-${how}`, identity: f.identity, adoptionCommandId: `adopt-${how}` }, f.options);
    }
  });
  it('approves adoption onto a not-checked-out branch, replays through CLI, rolls back once, and never touches the live checkout', async () => {
    const f = await delivered(); await f.evaluate();
    await f.git('branch', 'adopted', f.base);
    const head = await f.git('rev-parse', 'HEAD'), index = await readFile(join(f.project, '.git/index')), status = await f.git('--no-optional-locks', 'status', '--porcelain');
    await checkoutDuringWitness(f, 'adopt');
    const sdk = await f.adopt('adopt');
    const cli = await f.cli('integration-adopt', ['--command-id', 'adopt', '--delivery-command-id', 'delivery', '--target', target]) as unknown as Awaited<ReturnType<typeof f.adopt>>;
    expect(cli).toEqual(sdk);
    expect(sdk).toMatchObject({ schemaVersion: 2, status: 'adopted', targetRef: target, fromCommit: f.base, toCommit: f.plan.commit, sequence: 1,
      basis: 'task-acceptance', verification: { status: 'not-verified' }, application: 'branch-reference' });
    expect(await f.tip()).toBe(f.plan.commit);
    expect(await f.git('rev-parse', 'HEAD')).toBe(head); expect(await readFile(join(f.project, '.git/index'))).toEqual(index);
    expect(await f.git('--no-optional-locks', 'status', '--porcelain')).toBe(status); expect(await readFile(join(f.project, 'note.txt'), 'utf8')).toBe('before\n');
    expect(await f.adopt('adopt')).toEqual(sdk);

    // TESLIM-GUVENLIK: moving the branch back needs the human answer too; the SDK call is refused before any journal claim.
    await expect(f.rollbackSdk('rollback-sdk', 'adopt')).rejects.toMatchObject({ code: 'DELIVERY_INTERACTIVE_REQUIRED' });
    expect(await f.tip()).toBe(f.plan.commit); expect(f.ledger('rollback-sdk')).toBeUndefined();
    const rolled = await f.rollback('rollback', 'adopt');
    expect(rolled).toMatchObject({ status: 'rolled-back', fromCommit: f.plan.commit, toCommit: f.base, sequence: 2 });
    expect(await f.tip()).toBe(f.base); expect(await f.rollback('rollback', 'adopt')).toEqual(rolled);
    await expect(f.rollback('rollback-again', 'adopt')).rejects.toMatchObject({ code: 'ADOPTION_TARGET_MOVED' });
    // Re-adopting the same delivery is a new command; the older adoption is then superseded and can no longer be undone.
    expect(await f.adopt('adopt-2')).toMatchObject({ status: 'adopted', sequence: 3 });
    await expect(f.rollback('rollback-old', 'adopt')).rejects.toMatchObject({ code: 'ADOPTION_SUPERSEDED' });
    expect(await f.tip()).toBe(f.plan.commit);
    expect(await f.git('rev-parse', 'HEAD')).toBe(head); expect(await readFile(join(f.project, '.git/index'))).toEqual(index);

    await f.policy(actions.filter(action => action !== 'rollback-integration'));
    await expect(f.rollback('rollback-2', 'adopt-2')).rejects.toMatchObject({ code: 'POLICY_DENIED' });
    await f.policy(actions.filter(action => action !== 'adopt-integration'));
    await expect(f.adopt('adopt-3')).rejects.toMatchObject({ code: 'POLICY_DENIED' });
    expect(await f.tip()).toBe(f.plan.commit);
  });

  it('keeps a Run among the unfinished ones exactly while /deliver would offer one of its results', async () => {
    const f = await delivered(); await f.git('branch', 'adopted', f.base);
    const config = await loadConfig(f.project, f.options), read = { ledger: productResourcePath(f.runtime.layout, 'ledger'), scopeId: 's', kinds: ['run' as const], config, binding: '' };
    const check = async (offered: boolean) => {
      const { run } = await inspectConfiguredRun(f.project, { schemaVersion: 1, scopeId: 's', runId: 'r' }, f.options);
      expect([...deliveredTargets([run!], 'T'), ...recoveryTargets([run!], 'T')].length > 0).toBe(offered);
      return listSurfaceRunIds(read, 'unfinished');
    };
    expect(listSurfaceRunIds(read, 'unfinished')).toEqual(['r']); await f.evaluate();
    expect(await check(true)).toEqual(['r']); // delivered, adopted nowhere
    await f.adopt('adopt'); expect(await check(false)).toEqual([]);
    await f.rollback('rollback', 'adopt'); expect(await check(false)).toEqual(['r']); // taken back: kept, it may be adopted again
  });

  it('refuses unaccepted, undelivered, unlisted, missing, checked-out and moved targets without changing any reference', async () => {
    const f = await delivered();
    await f.git('branch', 'adopted', f.base);
    await expect(f.adopt('early')).rejects.toMatchObject({ code: 'ADOPTION_NOT_ACCEPTED' });
    await f.evaluate();
    await expect(f.adopt('unknown', { deliveryCommandId: 'missing' })).rejects.toMatchObject({ code: 'ADOPTION_NOT_DELIVERED' });
    await expect(f.adopt('unlisted', { targetRef: 'refs/heads/other' })).rejects.toMatchObject({ code: 'ADOPTION_TARGET_DENIED' });
    await f.git('branch', '-D', 'adopted');
    await expect(f.adopt('missing')).rejects.toMatchObject({ code: 'ADOPTION_TARGET_MISSING' });
    await f.git('branch', 'adopted', f.base);
    const worktree = join(f.root, 'adopted-worktree'); await f.git('worktree', 'add', worktree, 'adopted');
    await expect(f.adopt('checked-out')).rejects.toMatchObject({ code: 'ADOPTION_TARGET_CHECKED_OUT' });
    await f.git('worktree', 'remove', '--force', worktree);
    const moved = await f.git('commit-tree', `${f.base}^{tree}`, '-p', f.base, '-m', 'owner moves the target');
    await f.git('branch', '-f', 'adopted', moved);
    await expect(f.adopt('moved')).rejects.toMatchObject({ code: 'ADOPTION_BASE_CHANGED' });
    expect(await f.tip()).toBe(moved);
    for (const command of ['early', 'unknown', 'unlisted', 'missing', 'checked-out', 'moved']) expect(f.ledger(command)).toBeUndefined();
    await f.git('branch', '-f', 'adopted', f.base);
    await f.adopt('adopt');
    await f.git('branch', '-f', 'adopted', moved);
    await expect(f.rollback('rollback', 'adopt')).rejects.toMatchObject({ code: 'ADOPTION_TARGET_MOVED' });
    expect(await f.tip()).toBe(moved);
    await f.git('branch', '-f', 'adopted', f.plan.commit);
    await checkoutDuringWitness(f, 'rollback');
  });

  it('settles an interrupted adoption from the observed tip: moves when unmoved, finishes without a second move, blocks the target meanwhile', async () => {
    const f = await delivered(); await f.evaluate();
    await f.git('branch', 'adopted', f.base);
    const commit = GitIntegrationAdoption.prototype.move;
    const move = vi.spyOn(GitIntegrationAdoption.prototype, 'move');
    const { binding } = await f.preview();
    const { readDelivery } = interactiveDeliveryHandlers(async () => 'closed', { attest: async () => false }, unpermittedAsk);
    const command = { schemaVersion: 2 as const, identity: f.identity, commandId: 'adopt', deliveryCommandId: 'delivery', targetRef: target };
    const read = (fields: Partial<typeof command> & { verificationKind?: string; verificationRunId?: string } = {}) =>
      readDelivery(f.project, f.identity, f.options, binding, { ...command, ...fields });
    await expect(read()).resolves.toEqual({ state: 'absent' });
    // Crash after the ledger claim, before the Git effect.
    move.mockImplementationOnce(async () => { throw new Error('crash before move'); });
    await expect(f.adopt('adopt')).rejects.toBeDefined();
    expect(f.ledger('adopt')).toEqual({ sequence: 1, settled: 0 }); expect(await f.tip()).toBe(f.base);
    await expect(read()).resolves.toEqual({ state: 'started' });
    await expect(read({ targetRef: 'refs/heads/another' })).rejects.toMatchObject({ code: 'PATCH_CONFLICT' });
    await expect(read({ deliveryCommandId: 'other-delivery' })).rejects.toMatchObject({ code: 'PATCH_CONFLICT' });
    await expect(read({ verificationKind: 'verify', verificationRunId: 'another-run' })).rejects.toMatchObject({ code: 'PATCH_CONFLICT' });
    await expect(f.adopt('other')).rejects.toMatchObject({ code: 'ADOPTION_TARGET_BUSY' });
    const config = await readFile(f.configPath, 'utf8'), denied = JSON.parse(config);
    denied.execution.adoption.targets = [];
    const revoke = () => writeFile(f.configPath, JSON.stringify(denied));
    const terminal = interactiveDeliveryHandlers(async () => 'yes', { attest: async () => true }, unpermittedAsk);
    // Resume has no new claim. Revoke during the final observation after the fresh answer.
    const observe = GitIntegrationAdoption.prototype.observe;
    const observation = vi.spyOn(GitIntegrationAdoption.prototype, 'observe').mockImplementationOnce(observe)
      .mockImplementationOnce(async function (this: GitIntegrationAdoption, ref) {
        const result = await observe.call(this, ref); await revoke(); return result;
      });
    await expect(terminal.adopt(f.project, command, f.options)).rejects.toMatchObject({ code: 'ADOPTION_TARGET_DENIED' });
    observation.mockRestore();
    expect(move).toHaveBeenCalledTimes(1); expect(await f.tip()).toBe(f.base);
    await writeFile(f.configPath, config); clearConfigCache();
    // With permission restored the move commits, then the process dies. Revoke again before settlement.
    move.mockImplementationOnce(async function (this: GitIntegrationAdoption, ...args) {
      await commit.apply(this, args); throw new Error('crash before settle');
    });
    await expect(f.adopt('adopt')).rejects.toBeDefined();
    expect(f.ledger('adopt')).toEqual({ sequence: 1, settled: 0 }); expect(await f.tip()).toBe(f.plan.commit);
    await revoke(); clearConfigCache();
    const resumed = await f.adopt('adopt');
    await writeFile(f.configPath, config); clearConfigCache();
    expect(resumed).toMatchObject({ status: 'adopted', sequence: 1 }); expect(await f.tip()).toBe(f.plan.commit);
    expect(move).toHaveBeenCalledTimes(2); expect(f.ledger('adopt')).toEqual({ sequence: 1, settled: 1 });
    await expect(read()).resolves.toEqual({ state: 'completed', ref: target, commit: f.plan.commit });

    // Crash after the Git effect, before ledger settlement: the real CAS runs, then the process dies.
    move.mockRestore();
    const real = GitIntegrationAdoption.prototype.move;
    const effect = vi.spyOn(GitIntegrationAdoption.prototype, 'move').mockImplementationOnce(async function(this: GitIntegrationAdoption, ...args) {
      await real.apply(this, args); throw new Error('crash before settle');
    });
    await expect(f.rollback('rollback', 'adopt')).rejects.toBeDefined();
    expect(await f.tip()).toBe(f.base); expect(f.ledger('rollback')).toEqual({ sequence: 2, settled: 0 });
    expect(await f.rollback('rollback', 'adopt')).toMatchObject({ status: 'rolled-back', sequence: 2 });
    expect(effect).toHaveBeenCalledTimes(1); // settled from the observed tip, no second Git move
    expect(f.ledger('rollback')).toEqual({ sequence: 2, settled: 1 });

    // An unsettled intent whose tip is neither side is a conflict, not a guess.
    effect.mockImplementationOnce(async () => { throw new Error('crash before move'); });
    await expect(f.adopt('adopt-2')).rejects.toBeDefined();
    const foreign = await f.git('commit-tree', `${f.base}^{tree}`, '-p', f.base, '-m', 'foreign writer');
    await f.git('branch', '-f', 'adopted', foreign);
    await expect(f.adopt('adopt-2')).rejects.toMatchObject({ code: 'ADOPTION_CONFLICT' });
    expect(await f.tip()).toBe(foreign);
    // A foreign writer that places exactly the intended commit is not this command's effect: still a conflict.
    await f.git('branch', '-f', 'adopted', f.plan.commit);
    await expect(f.adopt('adopt-2')).rejects.toMatchObject({ code: 'ADOPTION_CONFLICT' });
    expect(f.ledger('adopt-2')).toEqual({ sequence: 3, settled: 0 });
  });

  it('fences its own paused duplicate after a newer rollback and re-checks the allow-list before a resumed effect', async () => {
    const f = await delivered(); await f.evaluate();
    await f.git('branch', 'adopted', f.base);
    const real = GitIntegrationAdoption.prototype.move;
    let entered!: () => void, release!: () => void, first = true;
    const paused = new Promise<void>(resolve => { entered = resolve; }), gate = new Promise<void>(resolve => { release = resolve; });
    const move = vi.spyOn(GitIntegrationAdoption.prototype, 'move').mockImplementation(async function(this: GitIntegrationAdoption, ...args) {
      if (first) { first = false; entered(); await gate; }
      return real.apply(this, args);
    });
    // A1 claims and observes, then pauses right before its Git transaction.
    const stale = f.adopt('adopt'); await paused;
    expect(await f.adopt('adopt')).toMatchObject({ status: 'adopted', sequence: 1 });
    expect(await f.rollback('rollback', 'adopt')).toMatchObject({ status: 'rolled-back', sequence: 2 });
    expect(await f.tip()).toBe(f.base);
    release();
    await expect(stale).rejects.toMatchObject({ code: 'ADOPTION_CONFLICT' });
    expect(await f.tip()).toBe(f.base); expect(f.ledger('rollback')).toEqual({ sequence: 2, settled: 1 });

    // A rollback interrupted before its effect must not move a target that is no longer allow-listed.
    expect(await f.adopt('adopt-2')).toMatchObject({ status: 'adopted', sequence: 3 });
    move.mockImplementationOnce(async () => { throw new Error('crash before move'); });
    await expect(f.rollback('rollback-2', 'adopt-2')).rejects.toBeDefined();
    expect(f.ledger('rollback-2')).toEqual({ sequence: 4, settled: 0 });
    const config = JSON.parse(await readFile(f.configPath, 'utf8'));
    await writeFile(f.configPath, JSON.stringify({ ...config, execution: { ...config.execution, adoption: { targets: [] } } })); clearConfigCache();
    await expect(f.rollback('rollback-2', 'adopt-2')).rejects.toMatchObject({ code: 'ADOPTION_TARGET_DENIED' });
    expect(await f.tip()).toBe(f.plan.commit);
    await writeFile(f.configPath, JSON.stringify(config)); clearConfigCache();
    expect(await f.rollback('rollback-2', 'adopt-2')).toMatchObject({ status: 'rolled-back', sequence: 4 });
    expect(await f.tip()).toBe(f.base);
  });
});
