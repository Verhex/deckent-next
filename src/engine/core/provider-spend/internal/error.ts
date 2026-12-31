import { CodedError } from '#platform/index.js';
import type { ModelReference } from '#domain/index.js';
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export type ProviderSpendErrorCode = 'PROVIDER_SPEND_INVALID' | 'PROVIDER_SPEND_CONFLICT'
  | 'PROVIDER_SPEND_DATA_POLICY_REFUSED' | 'PROVIDER_SPEND_TARIFF_UNCACHED'
  | 'PROVIDER_SPEND_TARIFF_UNAVAILABLE' | 'PROVIDER_SPEND_TARIFF_INVALID'
  | 'PROVIDER_SPEND_EXHAUSTED' | 'PROVIDER_SPEND_FROZEN' | 'PROVIDER_SPEND_TARIFF_UNVERIFIED' | 'PROVIDER_SPEND_UNAVAILABLE' | 'PROVIDER_SPEND_RESULT_LIMIT'
  | 'PROVIDER_SPEND_BUDGET_EXISTS' | 'PROVIDER_SPEND_RUN_CEILING';

/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export type ProviderSpendNextAction = 'models.revise-budget' | 'models.reconcile-spending' | 'config.write-tariff';
export class ProviderSpendError extends CodedError {
  readonly nextAction: ProviderSpendNextAction | null;
  constructor(override readonly code: ProviderSpendErrorCode, readonly amounts?: Readonly<{ settled: string; held: number; requested: number; limit: number; currency: string }>,
    readonly tariffReference?: ModelReference) { super(code); this.name = 'ProviderSpendError';
    this.nextAction = code === 'PROVIDER_SPEND_FROZEN' ? 'models.reconcile-spending' : code === 'PROVIDER_SPEND_EXHAUSTED' || code === 'PROVIDER_SPEND_BUDGET_EXISTS' ? 'models.revise-budget'
      : code === 'PROVIDER_SPEND_TARIFF_UNVERIFIED' ? 'config.write-tariff' : null; }
}
