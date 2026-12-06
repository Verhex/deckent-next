import { isDeepStrictEqual } from 'node:util';
import { modelInvocationPlanUsageSchema, modelInvocationPlanUsageReadSchema, MODEL_INVOCATION_NATIVE_JSON_LIMITS, type JsonObject, type ModelInvocationPlanUsage, type ModelInvocationPlanUsageRead,
  type NativeCallObservation } from '#domain/index.js';
import { providerSpendEvidenceDigest, providerSpendOutcomeDigest } from '#engine/core/provider-spend/index.js';
import { ModelInvocationStoreError, type ModelInvocationRecord } from './port.js';

/** Retain provider counters only, never CLI cost estimates, text or a fabricated monetary zero. */
function counters(input: JsonObject | null, depth = 0): JsonObject | null {
  if (!input || depth > MODEL_INVOCATION_NATIVE_JSON_LIMITS.maxDepth) return null;
  const rows: [string, number | JsonObject][] = [];
  for (const [key, value] of Object.entries(input)) {
    if (/cost|price|currency|usd/iu.test(key)) continue;
    if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) rows.push([key, value]);
    else if (value && typeof value === 'object' && !Array.isArray(value)) {
      const nested = counters(value as JsonObject, depth + 1); if (nested) rows.push([key, nested]);
    }
  }
  return rows.length ? Object.freeze(Object.fromEntries(rows)) as JsonObject : null;
}
function derivedPlanUsage(record: ModelInvocationRecord): ModelInvocationPlanUsage | null {
  const { receipt, content } = record, outcome = receipt.outcome;
  if (receipt.profile.schemaVersion === 1 || receipt.profile.billingAxis !== 'subscription' || !outcome) return null;
  const reported = outcome.state === 'responded' && content?.kind === 'native-response' ? counters(content.response.usage) : null;
  return modelInvocationPlanUsageSchema.parse({ schemaVersion: 1, kind: 'plan-usage', scopeId: receipt.claim.scopeId,
    invocationId: receipt.claim.invocationId, profileDigest: receipt.profileDigest, outcomeDigest: providerSpendOutcomeDigest(receipt),
    observedAtMs: outcome.observedAtMs, source: reported ? 'provider-reported' : 'unavailable', counters: reported });
}
/** The row written once with the outcome: v2 carries the call's native facts (any ending), v1 when it observed none. */
export function createModelInvocationPlanUsage(record: ModelInvocationRecord, observation: NativeCallObservation | null = null): ModelInvocationPlanUsageRead | null {
  const usage = derivedPlanUsage(record);
  return usage && observation ? modelInvocationPlanUsageReadSchema.parse({ ...usage, schemaVersion: 2, observation }) : usage;
}
export const modelInvocationPlanUsageDigest = (usage: ModelInvocationPlanUsageRead) => providerSpendEvidenceDigest(usage);
export function verifyModelInvocationPlanUsage(input: unknown, record: ModelInvocationRecord, checkCounters = true): ModelInvocationPlanUsageRead | null {
  const expected = derivedPlanUsage(record);
  if (input === null && expected === null) return null;
  const parsed = modelInvocationPlanUsageReadSchema.safeParse(input);
  if (!expected || !parsed.success) throw new ModelInvocationStoreError('MODEL_INVOCATION_CORRUPT');
  // Validate the observation independently; every original field still has the original receipt/content checks.
  const original = { ...parsed.data, schemaVersion: 1 as const };
  Reflect.deleteProperty(original, 'observation');
  if ((record.receipt.outcome?.state !== 'responded' && original.counters !== null)
    || !isDeepStrictEqual({ ...original, counters: null, source: null }, { ...expected, counters: null, source: null })
    || (checkCounters && !record.purge && !isDeepStrictEqual(original, expected))) throw new ModelInvocationStoreError('MODEL_INVOCATION_CORRUPT');
  return parsed.data;
}
