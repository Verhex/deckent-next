import type { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import { parseRun, type ProviderSpendRunAttempt, type ProviderSpendRunSource } from '#domain/index.js';
import { assertRunSpendCapacity, createProviderSpendAccount, initializeProviderSpendPeriod, reserveProviderSpend, settleProviderSpend, providerSpendQuoteDigest, operatorTariffLocalSettlement,
  providerSpendReservationDigest, parseProviderSpendMeasurement, ProviderSpendError, certifyProviderSpendNoCharge,
  type ModelInvocationAdmission, type ModelInvocationRecord, type ProviderSpendMeasurement } from '#engine/index.js';
import { readRunReservations, readSpendCheckpoint, writeSpendCheckpoint, decodeSpendReservation, spendOutcomeDigest } from './spend-checkpoint.js';
function requiredTransaction(db: DatabaseSync) {
  if (!db.isTransaction) throw new ProviderSpendError('PROVIDER_SPEND_CONFLICT');
}
/** The job of a paid call, read from its own ledger row under the caller's writer lock: the attempt must be one this Run opened, and the approved
 * proposal and ceiling are the ledger's, never the caller's. */
function spendingRun(db: DatabaseSync, attempt: ProviderSpendRunAttempt) {
  const row = db.prepare('SELECT snapshot FROM runs WHERE scope_id=? AND run_id=?').get(attempt.scopeId, attempt.runId), run = typeof row?.snapshot === 'string' ? parseRun(JSON.parse(row.snapshot)) : null;
  if (!run || ![...run.bindings, ...run.previousBindings ?? []].some(({ identity }) => identity.scopeId === attempt.scopeId && identity.runId === attempt.runId
    && identity.taskId === attempt.taskId && identity.attemptId === attempt.attemptId && identity.generation === attempt.generation)) throw new ProviderSpendError('PROVIDER_SPEND_CONFLICT');
  return { run, source: { ...attempt, proposalDigest: run.proposal?.digest ?? null } satisfies ProviderSpendRunSource };
}
export function reserveInvocationSpend(db: DatabaseSync, admission: ModelInvocationAdmission): void {
  requiredTransaction(db);
  // A budget-less (local zero-tariff) claim reserves nothing, but an integrity freeze of the scope account blocks every new call.
  if (admission.profile.schemaVersion !== 1 && admission.profile.billingAxis === 'subscription') {
    if (admission.spending) throw new ProviderSpendError('PROVIDER_SPEND_CONFLICT');
    return;
  }
  if (!admission.spending) { if (readSpendCheckpoint(db, admission.command.scopeId)?.account.frozen) throw new ProviderSpendError('PROVIDER_SPEND_FROZEN'); return; }
  const { budget, quote } = admission.spending;
  const current = readSpendCheckpoint(db, admission.command.scopeId), account = current?.account ?? initializeProviderSpendPeriod(createProviderSpendAccount(budget), admission.claimedAtMs, budget.schemaVersion === 1);
  const job = admission.run && spendingRun(db, admission.run);
  const next = reserveProviderSpend(account, budget, { ...(job ? { schemaVersion: 2, source: job.source } : { schemaVersion: 1 }), scopeId: admission.command.scopeId,
    invocationId: admission.invocationId, budgetId: budget.budgetId, budgetRevision: budget.revision, currency: budget.currency,
    quoteDigest: providerSpendQuoteDigest(quote), quote }, admission.claimedAtMs);
  if (job) assertRunSpendCapacity(job.run, readRunReservations(db, budget.scopeId, job.source.runId), quote);
  writeSpendCheckpoint(db, current, next.account, true);
  db.prepare('INSERT INTO model_invocation_spend_reservations(scope_id,invocation_id,record,digest) VALUES(?,?,?,?)')
    .run(budget.scopeId, admission.invocationId, JSON.stringify(next.reservation), providerSpendReservationDigest(next.reservation));
}
/** Just before a send: since this call was admitted an earlier one may have cost more than it reserved, which can pass the job's ceiling and freezes
 * the account for every paid call. The call's own reservation is left out of the job's sums and asked for again as the new amount.
 * Returns the refusal, so that the caller can close the call in the same transaction. */
export function invocationSendSpendRefusal(db: DatabaseSync, record: ModelInvocationRecord): ProviderSpendError | null {
  requiredTransaction(db);
  const row = reservationRow(db, record);
  if (!row) return null;
  const checkpoint = readSpendCheckpoint(db, record.receipt.claim.scopeId);
  if (!checkpoint) throw new ProviderSpendError('PROVIDER_SPEND_INVALID');
  const { descriptor } = decodeSpendReservation(row, record.receipt, checkpoint, db);
  const frozen = checkpoint.account.frozen ? new ProviderSpendError('PROVIDER_SPEND_FROZEN') : null;
  if (!('source' in descriptor)) return frozen;
  const others = readRunReservations(db, descriptor.scopeId, descriptor.source.runId).filter(item => item.descriptor.invocationId !== descriptor.invocationId);
  try { assertRunSpendCapacity(spendingRun(db, descriptor.source).run, others, descriptor.quote); return frozen; }
  catch (error) { if (error instanceof ProviderSpendError && error.code === 'PROVIDER_SPEND_RUN_CEILING') return error; throw error; }
}
/** Replay validates its exact reservation and checkpoint without scanning unrelated history. */
export function verifyInvocationSpendReplay(db: DatabaseSync, admission: ModelInvocationAdmission, record: ModelInvocationRecord): void {
  requiredTransaction(db);
  const row = db.prepare('SELECT record,digest FROM model_invocation_spend_reservations WHERE scope_id=? AND invocation_id=?')
    .get(record.receipt.claim.scopeId, record.receipt.claim.invocationId);
  if (!row) { if (admission.spending) throw new ProviderSpendError('PROVIDER_SPEND_CONFLICT'); return; }
  const checkpoint = readSpendCheckpoint(db, record.receipt.claim.scopeId);
  if (!checkpoint) throw new ProviderSpendError('PROVIDER_SPEND_INVALID');
  const reservation = decodeSpendReservation(row, record.receipt, checkpoint, db);
  const source = 'source' in reservation.descriptor ? reservation.descriptor.source : undefined;
  if (admission.spending && (!isDeepStrictEqual(source && { ...source, proposalDigest: undefined }, admission.run && { ...admission.run, proposalDigest: undefined })
    || !isDeepStrictEqual(reservation.descriptor.quote, admission.spending.quote)
    || !isDeepStrictEqual(checkpoint.account.budget, admission.spending.budget))) throw new ProviderSpendError('PROVIDER_SPEND_CONFLICT');
}
const reservationRow = (db: DatabaseSync, next: ModelInvocationRecord) => db.prepare(
  'SELECT record,digest FROM model_invocation_spend_reservations WHERE scope_id=? AND invocation_id=?').get(next.receipt.claim.scopeId, next.receipt.claim.invocationId);
function checkedMeasurement(next: ModelInvocationRecord, input: ProviderSpendMeasurement | null | undefined) {
  if (input == null) return null;
  const measurement = parseProviderSpendMeasurement(input);
  if ((next.receipt.outcome?.state !== 'responded' && next.receipt.outcome?.state !== 'unknown') || next.content === null
    || measurement.responseContentDigest !== next.content.descriptor.digest) throw new ProviderSpendError('PROVIDER_SPEND_CONFLICT');
  return measurement;
}
/** Validate a terminal replay against its persisted money evidence without changing either checkpoint. */
export function verifyInvocationSpendSettlementReplay(db: DatabaseSync, next: ModelInvocationRecord,
  input: ProviderSpendMeasurement | null | undefined): void {
  requiredTransaction(db);
  const measurement = checkedMeasurement(next, input), row = reservationRow(db, next);
  if (!row) { if (measurement) throw new ProviderSpendError('PROVIDER_SPEND_CONFLICT'); return; }
  if (!measurement) return;
  const checkpoint = readSpendCheckpoint(db, next.receipt.claim.scopeId);
  if (!checkpoint) throw new ProviderSpendError('PROVIDER_SPEND_INVALID');
  const persisted = decodeSpendReservation(row, next.receipt, checkpoint, db);
  if (!isDeepStrictEqual(persisted.measurement, measurement)) throw new ProviderSpendError('PROVIDER_SPEND_CONFLICT');
}
/** The response, allocation and monetary transition share the caller's single transaction. */
export function settleInvocationSpend(db: DatabaseSync, next: ModelInvocationRecord,
  input: ProviderSpendMeasurement | null | undefined = null): void {
  requiredTransaction(db);
  const measurement = checkedMeasurement(next, input);
  const claim = next.receipt.claim, outcome = next.receipt.outcome;
  const row = reservationRow(db, next);
  if (!row) { if (measurement) throw new ProviderSpendError('PROVIDER_SPEND_CONFLICT'); return; }
  if (!outcome) throw new ProviderSpendError('PROVIDER_SPEND_INVALID');
  const checkpoint = readSpendCheckpoint(db, claim.scopeId);
  if (!checkpoint) throw new ProviderSpendError('PROVIDER_SPEND_INVALID');
  const current = decodeSpendReservation(row, { ...next.receipt, outcome: null }, checkpoint, db);
  const evidenceDigest = spendOutcomeDigest(next.receipt);
  const local = measurement ? null : operatorTariffLocalSettlement(current.descriptor.quote, outcome.state);
  const result = settleProviderSpend(checkpoint.account, current, measurement
    ? { kind: measurement.basis, measurement, evidenceDigest }
    : local !== null
    ? { kind: 'measured-local', amountMinorUnits: local, evidenceDigest }
    : certifyProviderSpendNoCharge(next.receipt) !== null
    ? { kind: 'rejected-no-charge', evidenceDigest }
    : outcome.state === 'not-sent'
    ? { kind: 'not-sent', evidenceDigest }
    : { kind: 'hold', reason: outcome.state === 'unknown' || outcome.state === 'rejected' ? 'unknown' : 'missing-usage', evidenceDigest }, outcome.observedAtMs);
  writeSpendCheckpoint(db, checkpoint, result.account, false);
  const updated = db.prepare(`UPDATE model_invocation_spend_reservations SET record=?,digest=?
    WHERE scope_id=? AND invocation_id=? AND digest=?`).run(JSON.stringify(result.reservation), providerSpendReservationDigest(result.reservation),
      claim.scopeId, claim.invocationId, row.digest as string);
  if (updated.changes !== 1) throw new ProviderSpendError('PROVIDER_SPEND_CONFLICT');
}
