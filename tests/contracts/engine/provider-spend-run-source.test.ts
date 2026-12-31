import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { createProviderSpendAccount, reconcileProviderSpend, runSpending, settleProviderSpend, type ProviderSpendAccount, type ProviderSpendReservation, parseProviderSpendReservation, providerSpendEvidenceDigest, providerSpendQuoteDigest, providerSpendReservationDigest, reserveProviderSpend } from '#engine/index.js';

const sha = (value: string) => createHash('sha256').update(value).digest('hex');
const definition = { schemaVersion: 1, rate: 1 }, evidence = { schemaVersion: 1, tokens: 7 };
const quote = { schemaVersion: 1, scopeId: 'scope', requestDigest: 'a'.repeat(64), profileDigest: 'b'.repeat(64),
  pricing: { id: 'tariff', version: 1, digest: providerSpendEvidenceDigest(definition), definition },
  meter: { id: 'meter', version: 1, evidenceDigest: providerSpendEvidenceDigest(evidence), evidence }, currency: 'USD', maxChargeMinorUnits: 40 };
const descriptor = { schemaVersion: 1, scopeId: 'scope', invocationId: 'call', budgetId: 'budget', budgetRevision: 1, currency: 'USD', quoteDigest: providerSpendQuoteDigest(quote), quote };
const source = { scopeId: 'scope', runId: 'run', taskId: 'task', attemptId: 'attempt', generation: 0, proposalDigest: 'c'.repeat(64) };
const account = createProviderSpendAccount({ schemaVersion: 1, scopeId: 'scope', budgetId: 'budget', revision: 1, currency: 'USD', limitMinorUnits: 1000 });

it('reads every reservation version written before the job source with the bytes and digest it was sealed with', () => {
  // Digests taken with the code of ledger 81 (b9db049a8). A v5 record wraps one of these and checks its digest itself.
  const golden: Record<number, readonly [string, string]> = {};
  for (const schemaVersion of [2, 3, 4]) {
    const reservation = parseProviderSpendReservation(JSON.parse(JSON.stringify({ schemaVersion, descriptor,
      disposition: { state: 'settled-local', amountMinorUnits: 3, evidenceDigest: 'd'.repeat(64) }, measurement: null })));
    golden[schemaVersion] = [sha(JSON.stringify(reservation)), providerSpendReservationDigest(reservation)];
    expect(reservation.descriptor).not.toHaveProperty('source');
  }
  expect(golden).toEqual({
    2: ['b4326fc406e5c9dead1c4d82bede6a17fa933433e9e24ff096ebf4fb2c5c0d0f', 'f9e642ce62388f1da1d4b001521402b8b72a6da14f4940b8471bf7a8931da965'],
    3: ['e19d7453a7eee0d0d4dc90deb03a21ed48dc07b6ae5911c49e5a9ae2e402e1e7', '76664a0ea047cbf2ba11d71e1c4d7924d35178e0056419ef5dae843bdd63f329'],
    4: ['2b7e872373015769d43c79e9cbdaca4b3eab63504e0b07af52fffa0e4560cdd9', '561a38d88d5d7068f01761b36df2fcfb6fa109bdc1d0f401e9035868ab9b7c1c'],
  });
});
it('binds a paid call to its exact attempt and approved proposal, in the same scope only', () => {
  const { reservation } = reserveProviderSpend(account, account.budget, { ...descriptor, schemaVersion: 2, source }, 1000);
  expect(reservation.descriptor).toMatchObject({ schemaVersion: 2, source });
  expect(parseProviderSpendReservation(JSON.parse(JSON.stringify(reservation)))).toEqual(reservation);
  for (const wrong of [{ ...descriptor, source }, { ...descriptor, schemaVersion: 2 }, { ...descriptor, schemaVersion: 2, source: { ...source, scopeId: 'other' } },
    { ...descriptor, schemaVersion: 2, source: { ...source, proposalDigest: undefined } }, { ...descriptor, schemaVersion: 2, source: { ...source, ceiling: 10 } }])
    expect(() => reserveProviderSpend(account, account.budget, JSON.parse(JSON.stringify(wrong)), 1000)).toThrow();
});
it('the job total and the scope account move together through settlement, refund, hold and correction', () => {
  let current: ProviderSpendAccount = account; const rows: ProviderSpendReservation[] = [];
  const admission = { registryRevision: 'r', registryDigest: 'a'.repeat(64), standingAdmission: true, budgetSemantics: 'run-ceiling' as const,
    budget: { budgetId: 'budget', budgetRevision: 1, checkpointDigest: 'a'.repeat(64), remainingMinorUnits: 1000, checkedAt: 1 } };
  const run = { proposal: { schemaVersion: 1 as const, proposalId: 'p', digest: 'c'.repeat(64), budgetCeiling: { currency: 'USD', limitMinorUnits: 200 }, requiredPermissions: [], admission } };
  const same = () => { const seen = runSpending(run, rows)!;
    expect([seen.settledExactMinorUnits, seen.heldMinorUnits]).toEqual([current.settledExactMinorUnits, current.reservedMinorUnits]);
    expect(seen.remainingMinorUnits).toBe(200 - seen.heldMinorUnits - seen.settledMinorUnits); };
  const evidenceDigest = 'd'.repeat(64);
  for (const [index, settlement] of [{ kind: 'measured-local', amountMinorUnits: 7, evidenceDigest }, { kind: 'not-sent', evidenceDigest }, { kind: 'rejected-no-charge', evidenceDigest },
    { kind: 'hold', reason: 'unknown', evidenceDigest }].entries()) {
    const reserved = reserveProviderSpend(current, account.budget, { ...descriptor, invocationId: `call-${index}`, schemaVersion: 2, source }, 1000);
    current = reserved.account; rows.push(reserved.reservation); same();
    const settled = settleProviderSpend(current, reserved.reservation, settlement, 1000); current = settled.account; rows[index] = settled.reservation; same();
  }
  const corrected = reconcileProviderSpend(current, rows[3], { schemaVersion: 1, kind: 'reconcile', scopeId: 'scope', commandId: 'fix', budgetId: 'budget', budgetRevision: 1, expectedCheckpointDigest: evidenceDigest,
    invocationId: 'call-3', resolution: 'settle', exactMinorUnits: '2.5', evidence: { kind: 'provider-usage', digest: evidenceDigest } }, evidenceDigest, 1000);
  current = corrected.account; rows[3] = corrected.reservation; same();
  expect(runSpending(run, rows)).toEqual({ enforced: true, currency: 'USD', limitMinorUnits: 200, settledExactMinorUnits: '9.5', settledMinorUnits: 10, heldMinorUnits: 0, remainingMinorUnits: 190 });
  // An older card, a not-metered job and a Run without a proposal approved no such limit: what was paid is shown, never a limit.
  for (const other of [{}, { proposal: { ...run.proposal, admission: { ...admission, budgetSemantics: 'admission-check-only' as const } } }]) {
    expect(runSpending(other, rows)).toMatchObject({ enforced: false, limitMinorUnits: null, remainingMinorUnits: null }); expect(runSpending(other, [])).toBeNull();
  }
});
