import { z } from 'zod';
import { counterSchema } from '#domain/core/primitives/index.js';

export const rateLimitFactSchema = z.strictObject({ kind: z.enum(['allowed', 'overage', 'quota', 'credits-required', 'unknown']),
  status: z.string().regex(/^(\?|[A-Za-z0-9_.:-]{1,16})$/u), window: z.string().regex(/^(\?|[A-Za-z0-9_.:-]{1,24})$/u),
  resetsAtMs: counterSchema.nullable() }).readonly();
export type RateLimitFact = z.infer<typeof rateLimitFactSchema>;
export const pluginNamesSchema = z.strictObject({ names: z.array(z.string().min(1).max(256).refine(value => [...value].every(char => char.charCodeAt(0) > 31 && char.charCodeAt(0) !== 127))).max(32).readonly(),
  omitted: counterSchema }).refine(value => new Set(value.names).size === value.names.length
    && value.names.length + value.omitted >= 1 && value.omitted <= Number.MAX_SAFE_INTEGER - value.names.length).readonly();
export type PluginNames = z.infer<typeof pluginNamesSchema>;
export const nativeCallObservationSchema = z.strictObject({ schemaVersion: z.literal(1), cliVersion: z.string().min(1).max(64).nullable(),
  builtinPlugins: pluginNamesSchema.nullable(), paidExtraUsage: rateLimitFactSchema.nullable(),
}).refine(value => value.builtinPlugins !== null || value.paidExtraUsage !== null).readonly();
export type NativeCallObservation = z.infer<typeof nativeCallObservationSchema>;
/** The plan-usage carrier of one native call's facts, or null when it observed neither: the distinct valid names the schema admits, the rest counted. */
export function nativeCallObservation(input: { readonly cliVersion: string | null; readonly builtinPlugins: readonly string[]; readonly paidExtraUsage: Readonly<Record<string, unknown>> | null },
  redact: (text: string) => string = text => text): NativeCallObservation | null {
  // The record privacy rule: text the call's known-secret filter would change is never kept; a name is only counted, a version or fact dropped.
  const kept = (text: string) => redact(text) === text, names: string[] = []; let omitted = 0;
  for (const name of new Set(input.builtinPlugins)) {
    if (kept(name) && pluginNamesSchema.safeParse({ names: [...names, name], omitted: 0 }).success) names.push(name); else omitted++;
  }
  const paid = input.paidExtraUsage ? rateLimitFactSchema.safeParse(input.paidExtraUsage).data ?? null : null;
  const observation = { schemaVersion: 1, cliVersion: input.cliVersion !== null && kept(input.cliVersion) && input.cliVersion.length >= 1 && input.cliVersion.length <= 64 ? input.cliVersion : null,
    builtinPlugins: names.length + omitted ? { names, omitted } : null, paidExtraUsage: paid && kept(paid.status) && kept(paid.window) ? paid : null };
  const parsed = nativeCallObservationSchema.safeParse(observation);
  return parsed.success ? parsed.data : null;
}
