import { z } from 'zod';
import limits from './inspection-limits.json' with { type: 'json' };
import periods from './periods.json' with { type: 'json' };
export const PROVIDER_SPEND_PERIOD_REGISTRY = Object.freeze(periods);
import { counterSchema, identitySchema, immutableJsonObjectSchema } from '#domain/core/primitives/index.js';
export const providerSpendPeriodSchema = identitySchema;
export const PROVIDER_SPEND_HOLD_PAGE_MAX = limits.maxHoldsPerPage;

const digestSchema = z.string().regex(/^[a-f0-9]{64}$/);
const currencySchema = z.string().regex(/^[A-Z]{3}$/);
// Adapter-owned data, never a credential or user prompt. The enclosing immutable JSON envelope
// bounds the complete quote, including both evidence documents; hashes alone cannot recover a tariff.
const versionedPricingSchema = z.strictObject({ id: identitySchema, version: counterSchema.positive(), digest: digestSchema,
  definition: immutableJsonObjectSchema }).readonly();

export const providerSpendBudgetSchema = z.strictObject({ schemaVersion: z.union([z.literal(1), z.literal(2)]), scopeId: identitySchema,
  budgetId: identitySchema, revision: counterSchema.positive(), currency: currencySchema, limitMinorUnits: counterSchema,
  period: providerSpendPeriodSchema.optional() }).refine(value => (value.schemaVersion === 2) === (value.period !== undefined)).readonly();

/** Stage 1: the budget id a governed `budget-create` gets from the CLI and the terminal (one shared limit per scope across every API provider). */
export const PROVIDER_SPEND_SCOPE_BUDGET_ID = 'scope-budget' as const;
/** An exact account revision, or (stage 1) `current: true`: the scope's account whatever budget id and revision it holds — when none exists, the
 * result names `PROVIDER_SPEND_SCOPE_BUDGET_ID` revision 1 with no checkpoint (what a create would write). */
const holds = z.strictObject({ afterInvocationId: identitySchema.nullable(), limit: counterSchema.positive().max(PROVIDER_SPEND_HOLD_PAGE_MAX) }).readonly();
const queryVersion = z.union([z.literal(1), z.literal(2)]);
export const providerSpendExactAccountQuerySchema = z.strictObject({ schemaVersion: queryVersion, scopeId: identitySchema,
  budgetId: identitySchema, budgetRevision: counterSchema.positive(), holds: holds.optional() })
  .refine(query => (query.schemaVersion === 2) === (query.holds !== undefined)).readonly();
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export const providerSpendAccountQuerySchema = z.union([providerSpendExactAccountQuerySchema,
  z.strictObject({ schemaVersion: queryVersion, scopeId: identitySchema, current: z.literal(true), holds: holds.optional() }).readonly()])
  .refine(query => (query.schemaVersion === 2) === (query.holds !== undefined));

export const providerSpendQuoteSchema = z.strictObject({ schemaVersion: z.literal(1), scopeId: identitySchema,
  requestDigest: digestSchema, profileDigest: digestSchema, pricing: versionedPricingSchema,
  meter: z.strictObject({ id: identitySchema, version: counterSchema.positive(), evidenceDigest: digestSchema,
    evidence: immutableJsonObjectSchema }).readonly(),
  currency: currencySchema, maxChargeMinorUnits: counterSchema }).readonly();

/** The attempt a paid call is made for, named by the trusted execution composition only, never by a client or a model. */
export const providerSpendRunAttemptSchema = z.strictObject({ scopeId: identitySchema, runId: identitySchema, taskId: identitySchema, attemptId: identitySchema,
  generation: counterSchema }).readonly();
/** The job a paid call belongs to. The ledger adds the approved proposal whose ceiling binds it; null: that Run was created without one. */
const providerSpendRunSourceSchema = z.strictObject({ ...providerSpendRunAttemptSchema.unwrap().shape, proposalDigest: digestSchema.nullable() }).readonly();
const reservationDescriptorShape = { scopeId: identitySchema,
  invocationId: identitySchema, budgetId: identitySchema, budgetRevision: counterSchema.positive(), currency: currencySchema,
  quoteDigest: digestSchema, quote: providerSpendQuoteSchema };
/** v1: a call outside a job, and every reservation sealed before v2 (read as written; no job is ever guessed for it). v2: a call of a job. */
export const providerSpendReservationDescriptorSchema = z.discriminatedUnion('schemaVersion', [
  z.strictObject({ schemaVersion: z.literal(1), ...reservationDescriptorShape }),
  z.strictObject({ schemaVersion: z.literal(2), ...reservationDescriptorShape, source: providerSpendRunSourceSchema }),
]).superRefine((value, context) => {
  if (value.schemaVersion === 2 && value.source.scopeId !== value.scopeId) context.addIssue({ code: z.ZodIssueCode.custom, path: ['source', 'scopeId'], message: 'PROVIDER_SPEND_SCOPE_MISMATCH' });
  if (value.scopeId !== value.quote.scopeId) context.addIssue({ code: z.ZodIssueCode.custom, path: ['quote', 'scopeId'], message: 'PROVIDER_SPEND_SCOPE_MISMATCH' });
  if (value.currency !== value.quote.currency) context.addIssue({ code: z.ZodIssueCode.custom, path: ['quote', 'currency'], message: 'PROVIDER_SPEND_CURRENCY_MISMATCH' });
}).readonly();

const budgetInputSchema = immutableJsonObjectSchema.pipe(providerSpendBudgetSchema);
export const providerSpendAccountQueryInputSchema = immutableJsonObjectSchema.pipe(providerSpendAccountQuerySchema);
const quoteInputSchema = immutableJsonObjectSchema.pipe(providerSpendQuoteSchema);
const reservationInputSchema = immutableJsonObjectSchema.pipe(providerSpendReservationDescriptorSchema);

export function parseProviderSpendBudget(input: unknown): ProviderSpendBudget { return budgetInputSchema.parse(input); }
export function parseProviderSpendAccountQuery(input: unknown): ProviderSpendAccountQuery { return providerSpendAccountQueryInputSchema.parse(input); }
export function parseProviderSpendQuote(input: unknown): ProviderSpendQuote { return quoteInputSchema.parse(input); }
export function parseProviderSpendReservationDescriptor(input: unknown): ProviderSpendReservationDescriptor {
  return reservationInputSchema.parse(input);
}

export type ProviderSpendBudget = z.infer<typeof providerSpendBudgetSchema>;
export type ProviderSpendAccountQuery = z.infer<typeof providerSpendAccountQuerySchema>;
export type ProviderSpendExactAccountQuery = Extract<ProviderSpendAccountQuery, { budgetId: string }>;
export type ProviderSpendRunAttempt = z.infer<typeof providerSpendRunAttemptSchema>;
export type ProviderSpendRunSource = z.infer<typeof providerSpendRunSourceSchema>;
export type ProviderSpendQuote = z.infer<typeof providerSpendQuoteSchema>;
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export type ProviderSpendReservationDescriptor = z.infer<typeof providerSpendReservationDescriptorSchema>;
