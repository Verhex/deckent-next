import { createHash } from 'node:crypto';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, it } from 'vitest';
import { openSqliteAttemptStore, openSqliteModelActivationStore, openSqliteModelInvocationStore } from '#adapters/index.js';
import { openSqliteLedger } from '#adapters/core/sqlite-ledger/index.js';
import { admitRunAttempts } from '../support/admission.js';
import { custodyProfiles } from '../support/custody.js';
import { LOST_TIMING } from '../support/lost-task.js';
import { encodeModelBindingDefinition, parseProviderCatalog, resolveModelBindingDefinition } from '#domain/index.js';
import { createModelInvocationResponseEvidence, createProviderSpendCheckpoint, modelInvocationResponseContentDescriptor, providerSpendQuoteDigest, type ProviderSpendReportedMeasurement, providerSpendEvidenceDigest, modelInvocationProfileDigest, modelInvocationRequestDigest } from '#engine/index.js';

const roots: string[] = [];
afterEach(async () => Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))));
const options = { journalMode: 'delete' as const, durability: 'full' as const, busyTimeoutMs: 2_000 };
const reference = { providerId: 'provider', providerVersion: 1, modelId: 'model', modelVersion: 1 };
const definition = resolveModelBindingDefinition(parseProviderCatalog({ schemaVersion: 1, revision: 'catalog', providers: [
  { id: 'provider', version: 1, models: [{ id: 'model', version: 1, nativeId: 'native/model',
    protocols: [{ family: 'openai-chat-completions', version: 'v1', capabilities: [] }] }] },
] }), reference)!;
const binding = { encodingVersion: 1 as const, algorithm: 'sha256' as const,
  digest: createHash('sha256').update(encodeModelBindingDefinition(definition)).digest('hex') };
const actor = { id: 'actor', issuer: 'host', subject: '1000', assurance: 'os-user' } as const;
const authorization = { revision: 'policy', ruleId: 'invoke' };

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'deckent-model-spend-')); roots.push(root); const path = join(root, 'ledger.db');
  const activations = await openSqliteModelActivationStore(path, options);
  const activation = await activations.admit({ command: { schemaVersion: 1, action: 'activate', commandId: 'activate', scopeId: 'scope',
    reference, expectedRevision: 0, catalogRevision: 'catalog', expectedBinding: binding }, actor,
  authorization: { revision: 'policy', ruleId: 'activate' }, admittedAtMs: 1, definition });
  activations.close();
  return { path, activation: activation.receipt.record };
}
function admission(base: Awaited<ReturnType<typeof fixture>>, commandId: string, invocationId: string,
  allocationId = 'allocation-a', maximum = 6) {
  const command = { schemaVersion: 1 as const, commandId, scopeId: 'scope', reference, catalogRevision: 'catalog', expectedBinding: binding,
    nativeRequest: { model: 'native/model', messages: [{ role: 'user', content: commandId }] } };
  const profile = { schemaVersion: 1 as const, id: `profile-${allocationId}`, version: 1, scopeId: 'scope', reference,
    bindingDigest: binding.digest, protocol: { family: 'openai-chat-completions', version: 'v1' },
    adapter: { id: 'fixture', version: 1, definition: { endpoint: 'https://openrouter.ai/api/v1/chat/completions' } }, allocation: { id: allocationId, maxCalls: 10, maxInFlight: 10 },
    limits: { requestMaxBytes: 4096, responseMaxBytes: 4096, timeoutMs: 1000 } };
  const requestDigest = modelInvocationRequestDigest(command), profileDigest = modelInvocationProfileDigest(profile);
  return { command, requestDigest, actor, authorization, definition, activation: base.activation, profile, profileDigest, invocationId, claimedAtMs: 10,
    spending: { budget: { schemaVersion: 1 as const, scopeId: 'scope', budgetId: 'scope-budget', revision: 1, currency: 'USD', limitMinorUnits: 10 },
      quote: { schemaVersion: 1 as const, scopeId: 'scope', requestDigest, profileDigest,
        pricing: { id: 'price', version: 1, digest: '291f395a66cb728f57612b09b06f9512815b982e9a5d65e3fafec28256ff0aa9', definition: { schemaVersion: 1, kind: 'synthetic-price' } }, meter: { id: 'meter', version: 1, evidenceDigest: '446658cc1c39184b672f423a7f970bffab0e8f38e851c5b5dacd3f38eb85051f', evidence: { schemaVersion: 1, kind: 'synthetic-meter' } },
        currency: 'USD', maxChargeMinorUnits: maximum } } };
}
function snapshot(path: string) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const account = db.prepare('SELECT record FROM provider_spend_accounts WHERE scope_id=?').get('scope') as { record: string } | undefined;
    const reservations = [...db.prepare('SELECT invocation_id,record FROM model_invocation_spend_reservations ORDER BY invocation_id').iterate()]
      .map(row => ({ invocationId: row.invocation_id, record: JSON.parse(String(row.record)) }));
    return { account: account ? JSON.parse(account.record) : null, reservations,
      invocations: db.prepare('SELECT count(*) AS count FROM model_invocations').get()?.count,
      controls: db.prepare('SELECT count(*) AS count FROM model_invocation_controls').get()?.count,
      allocations: [...db.prepare('SELECT allocation_id,lifetime_calls,in_flight FROM model_invocation_allocations ORDER BY allocation_id').iterate()] };
  } finally { db.close(); }
}
// Handoff files are published by rename: the parent polls them, and a plain writeFile is visible empty between its open and its write (CI run
// 38503250233 read '' for a claimant that had committed and exited 0). The claim itself, and what each process reports, are unchanged.
const claimant = String.raw`
import { readFile, rename, writeFile } from 'node:fs/promises';
import { openSqliteModelInvocationStore } from './dist/adapters/index.js';
const [path,inputPath] = process.argv.slice(1);
const store = await openSqliteModelInvocationStore(path,{journalMode:'delete',durability:'full',busyTimeoutMs:2000},'forbid');
const publish = async (suffix, text) => { await writeFile(inputPath + suffix + '.tmp', text); await rename(inputPath + suffix + '.tmp', inputPath + suffix); };
await publish('.ready', 'READY');
const deadline = Date.now() + 10000;
for (;;) {
  try { await readFile(inputPath + '.go'); break; } catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (Date.now() > deadline) throw new Error('CLAIMANT_GATE_TIMEOUT');
  await new Promise(resolve => setTimeout(resolve, 5));
}
try {
  let outcome;
  try { await store.claim(JSON.parse(await readFile(inputPath,'utf8'))); outcome = 'COMMITTED'; }
  catch (error) { outcome = String(error?.code ?? error?.message); }
  await publish('.result', outcome);
} finally { store.close(); }
`;
async function competingClaim(path: string, inputPath: string) {
  const child = spawn(process.execPath, ['--input-type=module', '-e', claimant, path, inputPath],
    { cwd: process.cwd(), stdio: ['pipe', 'pipe', 'pipe'] });
  let errors = ''; child.stderr.on('data', chunk => { errors += String(chunk); });
  const untilFile = async (suffix: string) => {
    const deadline = Date.now() + 5_000;
    for (;;) {
      try { return await readFile(inputPath + suffix, 'utf8'); }
      catch (error) { if ((error as { code: string }).code !== 'ENOENT') throw error; }
      if (Date.now() > deadline || child.exitCode !== null) throw new Error(`CLAIMANT${suffix}:${errors}`);
      await new Promise(resolve => setTimeout(resolve, 5));
    }
  };
  await untilFile('.ready');
  return { child, release: () => writeFile(inputPath + '.go', 'GO'), result: async () => {
    const result = await untilFile('.result');
    if (child.exitCode === null) await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('CLAIMANT_EXIT')); }, 5_000);
      child.once('exit', code => { clearTimeout(timer); if (code === 0) resolve(); else reject(new Error(`CLAIMANT_CODE:${code}:${errors}`)); });
    });
    return result;
  } };
}

it('enforces one scoped budget across distinct profile allocations', async () => {
  const base = await fixture(), store = await openSqliteModelInvocationStore(base.path, options, 'forbid');
  await store.claim(admission(base, 'one', 'invocation-one', 'allocation-a', 6));
  await expect(store.claim(admission(base, 'two', 'invocation-two', 'allocation-b', 5))).rejects.toThrow('PROVIDER_SPEND_EXHAUSTED');
  store.close();
  expect(snapshot(base.path)).toMatchObject({ account: { reservedMinorUnits: 6, settledMinorUnits: 0 }, invocations: 1, controls: 1,
    allocations: [{ allocation_id: 'allocation-a', lifetime_calls: 1, in_flight: 1 }] });
});

it('replays one reservation exactly once without current spending evidence and rejects supplied substitution', async () => {
  const base = await fixture(), store = await openSqliteModelInvocationStore(base.path, options, 'forbid');
  const input = admission(base, 'one', 'invocation-one'), first = await store.claim(input);
  expect((await store.claim({ ...input, invocationId: 'ignored' })).replayed).toBe(true);
  const beforeHistorical = snapshot(base.path);
  const { spending: _omitted, ...withoutSpending } = input;
  void _omitted;
  expect(await store.claim(withoutSpending)).toEqual({ replayed: true, record: first.record });
  expect(snapshot(base.path)).toEqual(beforeHistorical);
  await expect(store.claim({ ...input, spending: { ...input.spending,
    quote: { ...input.spending.quote, maxChargeMinorUnits: 5 } } })).rejects.toThrow('PROVIDER_SPEND_CONFLICT');
  store.close();
  expect(first.replayed).toBe(false); expect(snapshot(base.path)).toMatchObject({ account: { reservedMinorUnits: 6 },
    reservations: [{ invocationId: 'invocation-one', record: { disposition: { state: 'reserved' } } }] });
});

it('rolls invocation, control, allocation, and account back when reservation insertion fails', async () => {
  const base = await fixture(), db = new DatabaseSync(base.path);
  db.exec(`CREATE TRIGGER reject_spend BEFORE INSERT ON model_invocation_spend_reservations
    BEGIN SELECT RAISE(ABORT,'fixture spend failure'); END;`); db.close();
  const store = await openSqliteModelInvocationStore(base.path, options, 'forbid');
  await expect(store.claim(admission(base, 'one', 'invocation-one'))).rejects.toThrow('MODEL_INVOCATION_UNAVAILABLE'); store.close();
  expect(snapshot(base.path)).toEqual({ account: null, reservations: [], invocations: 0, controls: 0, allocations: [] });
});

it('rolls outcome, allocation, account, and reservation back together on spend settlement failure', async () => {
  const base = await fixture(), seed = await openSqliteModelInvocationStore(base.path, options, 'forbid');
  const claimed = await seed.claim(admission(base, 'one', 'invocation-one')); await seed.permitSend(claimed.record.receipt.claim, 'owner', 11); seed.close();
  const db = new DatabaseSync(base.path); db.exec(`CREATE TRIGGER reject_spend_settlement BEFORE UPDATE ON model_invocation_spend_reservations
    BEGIN SELECT RAISE(ABORT,'fixture settlement failure'); END;`); db.close();
  const store = await openSqliteModelInvocationStore(base.path, options, 'forbid');
  await expect(store.recordUnknown(claimed.record.receipt.claim, 'transport-error', 12)).rejects.toThrow('MODEL_INVOCATION_UNAVAILABLE'); store.close();
  const check = new DatabaseSync(base.path, { readOnly: true });
  expect(JSON.parse(String((check.prepare('SELECT record FROM model_invocations').get() as { record: string }).record)).outcome).toBeNull(); check.close();
  expect(snapshot(base.path)).toMatchObject({ account: { reservedMinorUnits: 6 },
    reservations: [{ record: { disposition: { state: 'reserved' } } }], allocations: [{ in_flight: 1 }] });
});

it('holds unknown spend and releases a cancellation prevented before permission', async () => {
  const unknownBase = await fixture(), unknownStore = await openSqliteModelInvocationStore(unknownBase.path, options, 'forbid');
  const unknown = await unknownStore.claim(admission(unknownBase, 'unknown', 'unknown-id'));
  await unknownStore.permitSend(unknown.record.receipt.claim, 'owner', 11);
  await unknownStore.recordUnknown(unknown.record.receipt.claim, 'transport-error', 12); unknownStore.close();
  expect(snapshot(unknownBase.path)).toMatchObject({ account: { reservedMinorUnits: 6, settledMinorUnits: 0 },
    reservations: [{ record: { disposition: { state: 'held', reason: 'unknown' } } }] });

  const cancelledBase = await fixture(), cancelledStore = await openSqliteModelInvocationStore(cancelledBase.path, options, 'forbid');
  const cancelledInput = admission(cancelledBase, 'cancelled', 'cancelled-id'); await cancelledStore.claim(cancelledInput);
  await cancelledStore.cancelInvocation({ command: { schemaVersion: 1, commandId: 'cancel', scopeId: 'scope', targetCommandId: 'cancelled', reference,
    expectedRequestDigest: cancelledInput.requestDigest }, actor, authorization, requestedAtMs: 12 }); cancelledStore.close();
  expect(snapshot(cancelledBase.path)).toMatchObject({ account: { reservedMinorUnits: 0, settledMinorUnits: 0 },
    reservations: [{ record: { disposition: { state: 'released-not-sent' } } }], allocations: [{ in_flight: 0 }] });
});

it.each([
  ['responded', 'missing-usage'],
  ['rejected', 'unknown'],
] as const)('holds spend for a complete %s outcome without trusted pricing settlement authority', async (kind, reason) => {
  const base = await fixture(), store = await openSqliteModelInvocationStore(base.path, options, 'forbid');
  const claimed = await store.claim(admission(base, kind, `${kind}-id`)); await store.permitSend(claimed.record.receipt.claim, 'owner', 11);
  if (kind === 'responded') await store.recordResponse(claimed.record.receipt.claim,
    { schemaVersion: 1, native: { id: 'response' }, usage: { total_tokens: 1 } }, 12);
  else await store.recordRejected(claimed.record.receipt.claim,
    createModelInvocationResponseEvidence({ id: 'fixture', version: 1 }, 'http-status', 500, Buffer.from('{"error":"failed"}'), true), 12);
  store.close();
  expect(snapshot(base.path)).toMatchObject({ account: { reservedMinorUnits: 6, settledMinorUnits: 0 },
    reservations: [{ record: { disposition: { state: 'held', reason } } }], allocations: [{ in_flight: 0 }] });
});

it('atomically admits only one of two processes competing for one scoped budget', async () => {
  const base = await fixture(), root = join(base.path, '..'), firstPath = join(root, 'first.json'), secondPath = join(root, 'second.json');
  await Promise.all([writeFile(firstPath, JSON.stringify(admission(base, 'first', 'first-id', 'allocation-a', 6))),
    writeFile(secondPath, JSON.stringify(admission(base, 'second', 'second-id', 'allocation-b', 6)))]);
  const children: ChildProcessWithoutNullStreams[] = [];
  try {
    const first = await competingClaim(base.path, firstPath), second = await competingClaim(base.path, secondPath);
    children.push(first.child, second.child); await Promise.all([first.release(), second.release()]);
    expect([await first.result(), await second.result()].sort()).toEqual(['COMMITTED', 'PROVIDER_SPEND_EXHAUSTED']);
  } finally {
    for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  }
  expect(snapshot(base.path)).toMatchObject({ account: { reservedMinorUnits: 6, settledMinorUnits: 0 }, invocations: 1, controls: 1,
    reservations: [{ record: { disposition: { state: 'reserved' } } }] });
  expect(snapshot(base.path).allocations).toHaveLength(1);
});


it.each([400, 401, 402, 403, 404, 413, 422, 429])('releases a complete HTTP %s rejection once and preserves the rejected receipt', async status => {
  const base = await fixture(), store = await openSqliteModelInvocationStore(base.path, options, 'forbid');
  const claimed = await store.claim(admission(base, 'rejected', 'rejected-id'));
  await store.permitSend(claimed.record.receipt.claim, 'owner', 11);
  const evidence = createModelInvocationResponseEvidence({ id: 'fixture', version: 1 }, 'http-status', status, Buffer.from('{"error":"rejected"}'), true);
  const record = await store.recordRejected(claimed.record.receipt.claim, evidence, 12);
  expect(await store.recordRejected(claimed.record.receipt.claim, evidence, 12)).toEqual(record);
  store.close();
  expect(record.receipt.outcome).toMatchObject({ state: 'rejected', evidence: { httpStatus: status } });
  expect(snapshot(base.path)).toMatchObject({ account: { reservedMinorUnits: 0, settledExactMinorUnits: '0' },
    reservations: [{ record: { schemaVersion: 4, disposition: { state: 'released-no-charge' } } }], allocations: [{ in_flight: 0 }] });
});

it.each([408, 409, 499, 500, 503])('keeps uncertain HTTP %s spending held', async status => {
  const base = await fixture(), store = await openSqliteModelInvocationStore(base.path, options, 'forbid');
  const claimed = await store.claim(admission(base, 'uncertain', 'uncertain-id'));
  await store.permitSend(claimed.record.receipt.claim, 'owner', 11);
  await store.recordRejected(claimed.record.receipt.claim,
    createModelInvocationResponseEvidence({ id: 'fixture', version: 1 }, 'http-status', status, Buffer.from('{}'), true), 12);
  store.close(); expect(snapshot(base.path)).toMatchObject({ account: { reservedMinorUnits: 6, settledExactMinorUnits: '0' },
    reservations: [{ record: { disposition: { state: 'held' } } }], allocations: [{ in_flight: 0 }] });
});

it('releases a transport-certified pre-POST refusal and keeps a cut 400 response held', async () => {
  const before = await fixture(), store = await openSqliteModelInvocationStore(before.path, options, 'forbid');
  const claimed = await store.claim(admission(before, 'not-sent', 'not-sent-id'));
  await store.permitSend(claimed.record.receipt.claim, 'owner', 11);
  await store.recordRejected(claimed.record.receipt.claim,
    createModelInvocationResponseEvidence({ id: 'fixture', version: 1 }, 'not-sent', null, Buffer.alloc(0), true), 12);
  store.close(); expect(snapshot(before.path)).toMatchObject({ account: { reservedMinorUnits: 0 },
    reservations: [{ record: { disposition: { state: 'released-no-charge' } } }] });
  const cut = await fixture(), reader = await openSqliteModelInvocationStore(cut.path, options, 'forbid');
  const second = await reader.claim(admission(cut, 'cut', 'cut-id'));
  await reader.permitSend(second.record.receipt.claim, 'owner', 11);
  await reader.recordUnknown(second.record.receipt.claim, 'transport-error', 12,
    createModelInvocationResponseEvidence({ id: 'fixture', version: 1 }, 'interrupted', 400, Buffer.from('{'), false));
  reader.close(); expect(snapshot(cut.path)).toMatchObject({ account: { reservedMinorUnits: 6 }, reservations: [{ record: { disposition: { state: 'held' } } }] });
});

it('cancellation after permission keeps spending held after the local send closes', async () => {
  const base = await fixture(), input = admission(base, 'cancel-after', 'cancel-after-id'), store = await openSqliteModelInvocationStore(base.path, options, 'forbid');
  const claimed = await store.claim(input); await store.permitSend(claimed.record.receipt.claim, 'owner', 11);
  await store.cancelInvocation({ command: { schemaVersion: 1, commandId: 'cancel', scopeId: 'scope', targetCommandId: input.command.commandId,
    reference, expectedRequestDigest: input.requestDigest }, actor, authorization, requestedAtMs: 12 });
  expect(snapshot(base.path).allocations).toMatchObject([{ in_flight: 1 }]);
  await store.recordUnknown(claimed.record.receipt.claim, 'transport-error', 13); store.close();
  expect(snapshot(base.path)).toMatchObject({ account: { reservedMinorUnits: 6 }, reservations: [{ record: { disposition: { state: 'held' } } }], allocations: [{ in_flight: 0 }] });
});

it('restart only recovers the ended send owner; another endpoint and unpermitted claims remain protected', async () => {
  const base = await fixture(), store = await openSqliteModelInvocationStore(base.path, options, 'forbid');
  for (const [suffix, owner] of [['dead', 'dead-owner'], ['foreign', 'other-endpoint'], ['unpermitted', null]] as const) {
    const claimed = await store.claim(admission(base, suffix, suffix, `allocation-${suffix}`, 2));
    if (owner) await store.permitSend(claimed.record.receipt.claim, owner, 11);
  }
  store.close(); const restarted = await openSqliteModelInvocationStore(base.path, options, 'forbid');
  expect(await restarted.releaseSettledSlots({ atMs: 20, endedOwner: owner => owner === 'dead-owner' })).toMatchObject({ settled: 1, inconsistent: [] });
  expect(await restarted.releaseSettledSlots({ atMs: 21, endedOwner: owner => owner === 'dead-owner' })).toMatchObject({ settled: 0, inconsistent: [] });
  restarted.close(); expect(snapshot(base.path)).toMatchObject({ account: { reservedMinorUnits: 6 }, reservations: [
    { invocationId: 'dead', record: { disposition: { state: 'held', reason: 'unknown' } } },
    { invocationId: 'foreign', record: { disposition: { state: 'reserved' } } },
    { invocationId: 'unpermitted', record: { disposition: { state: 'reserved' } } }] });
});

it('a model switch cannot release a prior uncertain charge or create a duplicate reservation', async () => {
  const base = await fixture(), store = await openSqliteModelInvocationStore(base.path, options, 'forbid');
  const first = await store.claim(admission(base, 'old-model', 'old-model', 'old-allocation', 4));
  await store.permitSend(first.record.receipt.claim, 'owner', 11); await store.recordUnknown(first.record.receipt.claim, 'transport-error', 12);
  const nextReference = { ...reference, modelId: 'new-model' };
  const nextDefinition = { ...definition, model: { ...definition.model, id: 'new-model', nativeId: 'native/new-model' } };
  const nextBinding = { ...binding, digest: createHash('sha256').update(encodeModelBindingDefinition(nextDefinition)).digest('hex') };
  const activations = await openSqliteModelActivationStore(base.path, options, 'forbid');
  const activated = await activations.admit({ command: { schemaVersion: 1, action: 'activate', commandId: 'activate-next', scopeId: 'scope',
    reference: nextReference, expectedRevision: 0, catalogRevision: 'catalog', expectedBinding: nextBinding }, actor,
    authorization, admittedAtMs: 13, definition: nextDefinition });
  activations.close();
  const next = admission(base, 'new-model', 'new-model', 'new-allocation', 4);
  next.command = { ...next.command, reference: nextReference, expectedBinding: nextBinding,
    nativeRequest: { ...next.command.nativeRequest, model: 'native/new-model' } };
  next.definition = nextDefinition; next.activation = activated.receipt.record;
  next.profile = { ...next.profile, reference: nextReference, bindingDigest: nextBinding.digest };
  next.requestDigest = modelInvocationRequestDigest(next.command); next.profileDigest = modelInvocationProfileDigest(next.profile);
  next.spending.quote = { ...next.spending.quote, requestDigest: next.requestDigest, profileDigest: next.profileDigest };
  await store.claim(next); expect((await store.claim(next)).replayed).toBe(true); store.close();
  expect(snapshot(base.path)).toMatchObject({ account: { reservedMinorUnits: 8 }, reservations: [
    { record: { disposition: { state: 'reserved' } } }, { record: { disposition: { state: 'held' } } }] });
});

const free = { kind: 'operator-static', version: 1, currency: 'USD', inputMinorUnitsPerMillionTokens: 0, outputMinorUnitsPerMillionTokens: 0 };
/** A zero-tariff admission. `local` is what the engine admits for a literal-loopback zero tariff: no budget, so no `spending` at all. */
function zeroAdmission(base: Awaited<ReturnType<typeof fixture>>, commandId: string, invocationId: string, local: boolean) {
  const zero = admission(base, commandId, invocationId, 'allocation-b', 0);
  const quote = { ...zero.spending.quote, pricing: { id: 'operator-static-tariff', version: 1, definition: free, digest: providerSpendEvidenceDigest(free) } };
  if (!local) return { ...zero, spending: { ...zero.spending, quote } };
  const rest: Omit<typeof zero, 'spending'> & { spending?: unknown } = { ...zero }; delete rest.spending;
  const profile = { ...rest.profile, adapter: { ...rest.profile.adapter, definition: { endpoint: 'http://127.0.0.1:8000/v1/chat/completions' } } };
  return { ...rest, profile, profileDigest: modelInvocationProfileDigest(profile) };
}
async function frozenAccount(base: Awaited<ReturnType<typeof fixture>>, store: Awaited<ReturnType<typeof openSqliteModelInvocationStore>>) {
  const paid = await store.claim(admission(base, 'paid', 'paid-id')); await store.permitSend(paid.record.receipt.claim, 'owner', 11);
  await store.recordUnknown(paid.record.receipt.claim, 'transport-error', 12);
  const db = new DatabaseSync(base.path), row = db.prepare('SELECT record,revision,reservation_count FROM provider_spend_accounts').get()!;
  const account = { ...JSON.parse(String(row.record)), frozen: true }, checkpoint = createProviderSpendCheckpoint(account, Number(row.revision), Number(row.reservation_count));
  db.prepare('UPDATE provider_spend_accounts SET record=?,digest=?').run(JSON.stringify(account), checkpoint.digest); db.close();
  return account;
}

// SECURITY-FIX (commit review of 9c8392e3): a zero tariff never passes an integrity freeze, local or remote.
it('a frozen account refuses a remote zero tariff and a local (budget-less) zero tariff before any claim is written', async () => {
  const base = await fixture(), store = await openSqliteModelInvocationStore(base.path, options, 'forbid'), account = await frozenAccount(base, store);
  await expect(store.claim(zeroAdmission(base, 'remote-zero', 'remote-zero-id', false))).rejects.toThrow('PROVIDER_SPEND_FROZEN');
  await expect(store.claim(zeroAdmission(base, 'local-zero', 'local-zero-id', true))).rejects.toThrow('PROVIDER_SPEND_FROZEN');
  await expect(store.claim(admission(base, 'another-paid', 'another-paid-id'))).rejects.toThrow('PROVIDER_SPEND_FROZEN'); store.close();
  expect(snapshot(base.path)).toMatchObject({ account, invocations: 1, controls: 1, reservations: [{ invocationId: 'paid-id' }],
    allocations: [{ allocation_id: 'allocation-a', lifetime_calls: 1, in_flight: 0 }] });
});

it('a remote zero tariff keeps its zero reservation and settlement; a local zero tariff keeps only its durable invocation record', async () => {
  const base = await fixture(), store = await openSqliteModelInvocationStore(base.path, options, 'forbid');
  const local = zeroAdmission(base, 'local-zero', 'local-zero-id', true), localClaim = await store.claim(local);
  await store.permitSend(localClaim.record.receipt.claim, 'owner', 11); await store.recordUnknown(localClaim.record.receipt.claim, 'transport-error', 12);
  expect((await store.claim(local)).replayed).toBe(true);
  expect(snapshot(base.path)).toMatchObject({ account: null, reservations: [], invocations: 1, controls: 1 });
  const remote = zeroAdmission(base, 'remote-zero', 'remote-zero-id', false), remoteClaim = await store.claim(remote);
  expect(snapshot(base.path)).toMatchObject({ account: { reservedMinorUnits: 0, frozen: false }, invocations: 2,
    reservations: [{ invocationId: 'remote-zero-id', record: { descriptor: { quote: { maxChargeMinorUnits: 0 } }, disposition: { state: 'reserved' } } }] });
  await store.permitSend(remoteClaim.record.receipt.claim, 'owner', 13); await store.recordUnknown(remoteClaim.record.receipt.claim, 'transport-error', 14);
  expect((await store.claim(remote)).replayed).toBe(true); store.close();
  // The uncertain remote call is a zero-amount hold on the ledger, never a silent exemption; nothing is frozen by it.
  expect(snapshot(base.path)).toMatchObject({ account: { reservedMinorUnits: 0, frozen: false },
    reservations: [{ invocationId: 'remote-zero-id', record: { disposition: { state: 'held', reason: 'unknown', observedMinorUnits: null } } }] });
  const db = new DatabaseSync(base.path, { readOnly: true });
  try { expect(JSON.parse(String(db.prepare('SELECT record FROM model_invocations WHERE invocation_id=?').get('local-zero-id')!.record)))
    .toMatchObject({ claim: { invocationId: 'local-zero-id' }, outcome: { state: 'unknown' } }); } finally { db.close(); }
});

/** One job in the ledger with two attempts; `ceiling` null: the Run was created without a proposal. */
async function job(base: Awaited<ReturnType<typeof fixture>>, runId: string, ceiling: number | null, semantics = 'run-ceiling') {
  const attempts = await openSqliteAttemptStore(base.path, options, LOST_TIMING, 'forbid', custodyProfiles), seeded = `seed-${runId}`;
  const run = (taskId: string) => ({ scopeId: 'scope', runId, taskId, attemptId: `${runId}-${taskId}`, generation: 1 });
  try { await admitRunAttempts(attempts, ['one', 'two'].map(taskId => ({ ...run(taskId), runId: seeded, layoutRevision: 'layout' }))); } finally { attempts.close(); }
  const db = openSqliteLedger(base.path, options, 'forbid');
  try {
    const row = db.prepare('SELECT snapshot,policy FROM runs WHERE run_id=?').get(seeded)!, snapshot = JSON.parse(String(row['snapshot']).replaceAll(seeded, runId));
    const proposal = ceiling === null ? {} : { proposal: { schemaVersion: 1, proposalId: runId, digest: 'e'.repeat(64), budgetCeiling: { currency: 'USD', limitMinorUnits: ceiling }, requiredPermissions: [],
      admission: { registryRevision: 'registry', registryDigest: 'f'.repeat(64), standingAdmission: true, budgetSemantics: semantics, spendingDigest: 'f'.repeat(64),
        budget: { budgetId: 'scope-budget', budgetRevision: 1, checkpointDigest: 'f'.repeat(64), remainingMinorUnits: 1000, checkedAt: 1 } } } };
    db.prepare('INSERT INTO runs(scope_id,run_id,revision,snapshot,policy) VALUES(?,?,?,?,?)').run('scope', runId, snapshot.revision, JSON.stringify({ ...snapshot, ...proposal }), row['policy']!);
  } finally { db.close(); }
  return { first: run('one'), second: run('two') };
}
/** A paid call of a job under a wide scope budget, so only the job's own limit can refuse it. */
const jobCall = (base: Awaited<ReturnType<typeof fixture>>, id: string, maximum: number, run: object, claimedAtMs = 10, budget: object = { limitMinorUnits: 1000 }) => {
  const input = admission(base, id, id, `allocation-${id}`, maximum);
  return { ...input, claimedAtMs, spending: { ...input.spending, budget: { ...input.spending.budget, ...budget } }, run } as typeof input & { run: object };
};

it('a job limit counts every attempt of the job, admits the exact last unit, and a refused call uses no money or call allowance', async () => {
  const base = await fixture(), { first, second } = await job(base, 'job', 10), other = await job(base, 'other', 10);
  const store = await openSqliteModelInvocationStore(base.path, options, 'forbid');
  await store.claim(jobCall(base, 'a', 6, first)); const before = snapshot(base.path);
  await expect(store.claim(jobCall(base, 'b', 5, second))).rejects.toMatchObject({ code: 'PROVIDER_SPEND_RUN_CEILING', amounts: { settled: '0', held: 6, requested: 5, limit: 10, currency: 'USD' } });
  expect(snapshot(base.path)).toEqual(before);
  await store.claim(jobCall(base, 'c', 4, second)); await store.claim(jobCall(base, 'd', 10, other.first));
  expect(snapshot(base.path)).toMatchObject({ account: { reservedMinorUnits: 20 } });
  // A replay of an admitted call is not a second spend, and it cannot be moved to another attempt.
  expect((await store.claim(jobCall(base, 'c', 4, second))).replayed).toBe(true);
  await expect(store.claim(jobCall(base, 'c', 4, first))).rejects.toThrow('PROVIDER_SPEND_CONFLICT'); store.close();
});

it('a call cannot name a job, attempt or limit the ledger does not hold, and a job call never loses its source', async () => {
  const base = await fixture(), { first } = await job(base, 'job', 10), old = await job(base, 'old', 1, 'admission-check-only'), direct = await job(base, 'direct', null);
  const store = await openSqliteModelInvocationStore(base.path, options, 'forbid');
  for (const wrong of [{ ...first, runId: 'absent' }, { ...first, attemptId: 'foreign' }, { ...first, taskId: 'two' }, { ...first, generation: 2 }, { ...first, runId: 'direct' }])
    await expect(store.claim(jobCall(base, 'wrong', 1, wrong))).rejects.toThrow('PROVIDER_SPEND_CONFLICT');
  for (const wrong of [{ ...first, scopeId: 'other' }, { ...first, proposalDigest: 'a'.repeat(64) }, { ...first, limitMinorUnits: 99 }])
    await expect(store.claim(jobCall(base, 'wrong', 1, wrong))).rejects.toThrow('MODEL_INVOCATION_CORRUPT');
  expect(snapshot(base.path)).toMatchObject({ account: null, reservations: [], invocations: 0 });
  await store.claim(jobCall(base, 'old', 5, old.first)); await store.claim(jobCall(base, 'direct', 5, direct.first)); store.close();
  expect(snapshot(base.path).reservations.map(row => row.record.descriptor.source)).toEqual([{ ...direct.first, proposalDigest: null }, { ...old.first, proposalDigest: 'e'.repeat(64) }]);
});

it('a refund gives the job its room back, an unknown outcome does not, and a new month renews the scope but not the job', async () => {
  const base = await fixture(), { first, second } = await job(base, 'job', 10), store = await openSqliteModelInvocationStore(base.path, options, 'forbid');
  const monthly = { schemaVersion: 2, period: 'calendar-month-local', limitMinorUnits: 1000 }, january = Date.UTC(2026, 0, 15), march = Date.UTC(2026, 2, 15);
  const refunded = await store.claim(jobCall(base, 'refunded', 8, first, january, monthly)); await store.permitSend(refunded.record.receipt.claim, 'owner', january + 1);
  await store.recordRejected(refunded.record.receipt.claim, createModelInvocationResponseEvidence({ id: 'fixture', version: 1 }, 'http-status', 401, Buffer.from('{}'), true), january + 2);
  const unknown = await store.claim(jobCall(base, 'unknown', 8, first, january + 3, monthly)); await store.permitSend(unknown.record.receipt.claim, 'owner', january + 4);
  await store.recordUnknown(unknown.record.receipt.claim, 'transport-error', january + 5);
  await expect(store.claim(jobCall(base, 'spring', 3, second, march, monthly))).rejects.toMatchObject({ code: 'PROVIDER_SPEND_RUN_CEILING', amounts: { held: 8, requested: 3 } });
  await store.claim(jobCall(base, 'fits', 2, second, march, monthly)); store.close();
});

/** The provider's own bill for a call, here above what was reserved for it. */
function billed(call: ReturnType<typeof jobCall>, response: { schemaVersion: 1; native: object; usage: null }, minorUnits: number): ProviderSpendReportedMeasurement {
  const { quote } = call.spending, digest = 'b'.repeat(64);
  return { schemaVersion: 1, basis: 'provider-reported', currency: 'USD', exactMinorUnits: String(minorUnits), roundedMinorUnits: minorUnits, quoteDigest: providerSpendQuoteDigest(quote),
    requestDigest: call.requestDigest, profileDigest: call.profileDigest, responseContentDigest: modelInvocationResponseContentDescriptor(response).digest,
    source: { id: 'fixture', version: 1, field: 'usage.cost', generationId: 'generation', modelId: 'native/model', numericSource: String(minorUnits / 100), minorUnitsPerCurrencyUnit: 100,
      bodyDigest: digest, responseDigest: digest, requestBodyDigest: digest, tariffDigest: quote.pricing.digest, selectedEndpointTag: 'fixture' } };
}

it.each([[6, 'granted'], [7, 'refused']] as const)('an earlier call billed at %i while the next one waits for its send permission: the next is %s', async (charge, expected) => {
  const base = await fixture(), { first, second } = await job(base, 'job', 10), store = await openSqliteModelInvocationStore(base.path, options, 'forbid');
  const earlier = jobCall(base, 'earlier', 6, first), a = (await store.claim(earlier)).record.receipt.claim; await store.permitSend(a, 'owner', 11);
  const b = (await store.claim(jobCall(base, 'next', 4, second))).record.receipt.claim, response = { schemaVersion: 1 as const, native: { id: 'earlier' }, usage: null };
  await store.recordResponse(a, response, 12, billed(earlier, response, charge));
  // Its own reservation is not counted twice: at exactly the limit it is sent.
  if (expected === 'granted') { expect((await store.permitSend(b, 'owner', 13)).granted).toBe(true); store.close(); return; }
  await expect(store.permitSend(b, 'owner', 13)).rejects.toMatchObject({ code: 'PROVIDER_SPEND_RUN_CEILING', amounts: { settled: '0', held: 7, requested: 4, limit: 10, currency: 'USD' } });
  // Closed as proven not sent: its money and slot are back, and neither a second permission nor a replay can send it.
  const after = snapshot(base.path);
  expect(after.account.reservedMinorUnits).toBe(6);
  expect(after.reservations.find(row => row.invocationId === 'next')!.record.disposition.state).toBe('released-no-charge');
  expect(after.allocations.find(row => row.allocation_id === 'allocation-next')).toMatchObject({ in_flight: 0 });
  expect((await store.permitSend(b, 'owner', 14)).granted).toBe(false);
  const replay = await store.claim(jobCall(base, 'next', 4, second));
  expect(replay).toMatchObject({ replayed: true, record: { receipt: { outcome: { state: 'rejected', evidence: { reason: 'not-sent', httpStatus: null } } } } });
  expect(snapshot(base.path)).toEqual(after); store.close();
});

it.each(['a job below its limit', 'no job'] as const)('an account frozen while a paid call of %s waits for its send permission: nothing is sent and its money returns', async kind => {
  const base = await fixture(), jobs = kind === 'no job' ? null : await job(base, 'job', 20), store = await openSqliteModelInvocationStore(base.path, options, 'forbid');
  const call = (id: string, amount: number, source?: Awaited<ReturnType<typeof job>>['first']) => { const { run, ...rest } = jobCall(base, id, amount, source!); return (source ? { ...rest, run } : rest) as ReturnType<typeof jobCall>; };
  const earlier = call('earlier', 6, jobs?.first), a = (await store.claim(earlier)).record.receipt.claim; await store.permitSend(a, 'owner', 11);
  const next = call('next', 4, jobs?.second), b = (await store.claim(next)).record.receipt.claim, response = { schemaVersion: 1 as const, native: { id: 'earlier' }, usage: null };
  await store.recordResponse(a, response, 12, billed(earlier, response, 7));
  await expect(store.permitSend(b, 'owner', 13)).rejects.toMatchObject({ code: 'PROVIDER_SPEND_FROZEN' });
  const after = snapshot(base.path);
  expect(after.account).toMatchObject({ frozen: true, reservedMinorUnits: 6 });
  expect(after.reservations.find(row => row.invocationId === 'next')!.record.disposition.state).toBe('released-no-charge');
  expect((await store.permitSend(b, 'owner', 14)).granted).toBe(false);
  expect(snapshot(base.path)).toEqual(after); store.close();
});

it('a zero tariff and a local model pass a job whose limit is used up', async () => {
  const base = await fixture(), { first, second } = await job(base, 'job', 5), store = await openSqliteModelInvocationStore(base.path, options, 'forbid');
  await store.claim(jobCall(base, 'full', 5, first, 10, { limitMinorUnits: 10 }));
  await store.claim({ ...zeroAdmission(base, 'zero', 'zero', false), run: second } as never);
  await store.claim({ ...zeroAdmission(base, 'local', 'local', true), run: second } as never);
  await expect(store.claim(jobCall(base, 'paid', 1, second, 10, { limitMinorUnits: 10 }))).rejects.toThrow('PROVIDER_SPEND_RUN_CEILING'); store.close();
  expect(snapshot(base.path)).toMatchObject({ invocations: 3, reservations: [{ invocationId: 'full' }, { invocationId: 'zero' }] });
});

it('two processes cannot both reserve the last money of one job', async () => {
  const base = await fixture(), { first, second } = await job(base, 'job', 10), root = join(base.path, '..'), paths = [join(root, 'job-a.json'), join(root, 'job-b.json')] as const;
  await writeFile(paths[0], JSON.stringify(jobCall(base, 'a', 6, first))); await writeFile(paths[1], JSON.stringify(jobCall(base, 'b', 6, second)));
  const children: ChildProcessWithoutNullStreams[] = [];
  try {
    const a = await competingClaim(base.path, paths[0]), b = await competingClaim(base.path, paths[1]); children.push(a.child, b.child);
    await Promise.all([a.release(), b.release()]);
    expect([await a.result(), await b.result()].sort()).toEqual(['COMMITTED', 'PROVIDER_SPEND_RUN_CEILING']);
  } finally { for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); }
  expect(snapshot(base.path)).toMatchObject({ account: { reservedMinorUnits: 6 }, invocations: 1, controls: 1 }); expect(snapshot(base.path).allocations).toHaveLength(1);
});
