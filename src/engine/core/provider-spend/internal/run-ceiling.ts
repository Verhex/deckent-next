import type { ProviderSpendQuote, RunProposalBinding } from '#domain/index.js';
import type { ProviderSpendReservation } from './account.js';
import { ProviderSpendError } from './error.js';
import { addProviderSpendExactMinorUnits, ceilProviderSpendExactMinorUnits } from './exact.js';
import { providerSpendHasZeroTariff } from './no-charge.js';

/** What one job spent on paid calls and what its card approved. `enforced: false`: the card named no limit that stops calls while the job runs. */
export type RunSpending = Readonly<{ enforced: boolean; currency: string; limitMinorUnits: number | null; settledExactMinorUnits: string;
  /** Rounded up to whole minor units, for people. */ settledMinorUnits: number; heldMinorUnits: number; remainingMinorUnits: number | null }>;
type Ceiling = Readonly<{ proposal?: RunProposalBinding | undefined }>;
/** The limit a person's card approved as a stop while the job runs; null for an older card (admission check only), a not-metered job or no proposal. */
const enforcedRunCeiling = (run: Ceiling) => run.proposal?.admission?.budgetSemantics === 'run-ceiling' ? run.proposal.budgetCeiling : null;

/** The job's whole history, read from the same reservations the scope account settles: a new period, attempt or budget never resets it, and a
 * settlement, refund, hold or correction moves both sums at once. Money whose outcome is not known counts in full. */
function runTotals(reservations: readonly ProviderSpendReservation[]) {
  let settled = '0', held = 0n;
  for (const { descriptor, disposition, measurement, reconciliation } of reservations) {
    if (reconciliation) settled = addProviderSpendExactMinorUnits(settled, reconciliation.exactMinorUnits);
    else if (disposition.state === 'reserved') held += BigInt(descriptor.quote.maxChargeMinorUnits);
    else if (disposition.state === 'held') held += BigInt(disposition.observedMinorUnits ?? descriptor.quote.maxChargeMinorUnits);
    else if ('amountMinorUnits' in disposition) settled = addProviderSpendExactMinorUnits(settled, measurement?.exactMinorUnits ?? String(disposition.amountMinorUnits));
  }
  if (held > BigInt(Number.MAX_SAFE_INTEGER)) throw new ProviderSpendError('PROVIDER_SPEND_INVALID');
  return { settled, held: Number(held) };
}
/** Refuses a paid call that could take the job past its approved limit. The caller holds the writer lock that also records the reservation. */
export function assertRunSpendCapacity(run: Ceiling, reservations: readonly ProviderSpendReservation[], quote: ProviderSpendQuote): void {
  const ceiling = enforcedRunCeiling(run);
  if (!ceiling || providerSpendHasZeroTariff(quote)) return;
  if ([quote, ...reservations.map(row => row.descriptor)].some(row => row.currency !== ceiling.currency)) throw new ProviderSpendError('PROVIDER_SPEND_CONFLICT');
  const { settled, held } = runTotals(reservations), requested = quote.maxChargeMinorUnits, limit = ceiling.limitMinorUnits;
  if (BigInt(ceilProviderSpendExactMinorUnits(settled)) + BigInt(held) + BigInt(requested) > BigInt(limit))
    throw new ProviderSpendError('PROVIDER_SPEND_RUN_CEILING', { settled, held, requested, limit, currency: ceiling.currency });
}
/** The person's view of the same sums. Null: nothing was approved as a limit and no paid call was made, so there is nothing to show. */
export function runSpending(run: Ceiling, reservations: readonly ProviderSpendReservation[]): RunSpending | null {
  const ceiling = enforcedRunCeiling(run), currency = ceiling?.currency ?? reservations[0]?.descriptor.currency;
  if (!currency || reservations.some(row => row.descriptor.currency !== currency)) return null;
  const { settled, held } = runTotals(reservations), rounded = ceilProviderSpendExactMinorUnits(settled), limit = ceiling?.limitMinorUnits ?? null;
  return Object.freeze({ enforced: ceiling !== null, currency, limitMinorUnits: limit, settledExactMinorUnits: settled, settledMinorUnits: rounded, heldMinorUnits: held,
    remainingMinorUnits: limit === null ? null : Math.max(0, limit - held - rounded) });
}
