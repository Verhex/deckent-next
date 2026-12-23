import { counterSchema, persistedString, identitySchema } from '#domain/index.js';
import { ErrorRegistry } from '#platform/index.js';
import { z } from 'zod';
import { SECRET_NAME_PATTERN, SECRET_STORE_ID_PATTERN, SECRET_VALUE_MAX_BYTES, isSecretName, isSecretValue } from './port.js';

/**
 * Runtime service wire shapes of a secret change (SECRET-WRITE, protocol v18 `setSecret` / `deleteSecret`). No actor field: the socket peer
 * is the principal. The value is bounded by length only here (a UTF-8 value of at most 64 KiB has at most that many UTF-16 units); the byte
 * bound and emptiness are the application's typed `SECRET_VALUE_INVALID`. A schema failure never echoes the value (the protocol collapses it).
 */
const name = z.string().regex(SECRET_NAME_PATTERN);
export const secretSetCommandSchema = z.strictObject({ schemaVersion: z.literal(1), scopeId: identitySchema, name,
  value: persistedString(z.string().min(1).max(SECRET_VALUE_MAX_BYTES)) }).readonly();
export const secretDeleteCommandSchema = z.strictObject({ schemaVersion: z.literal(1), scopeId: identitySchema, name }).readonly();
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). The answer: which backend changed; `removed` is whether a delete found the secret (null for a set). Never a value. */
export const secretChangeResultSchema = z.strictObject({ schemaVersion: z.literal(1), scopeId: identitySchema, name, action: z.enum(['set', 'delete']),
  backend: persistedString(z.string().min(1).max(128)), removed: z.boolean().nullable() }).readonly();
export type SecretSetCommand = z.infer<typeof secretSetCommandSchema>;
export type SecretDeleteCommand = z.infer<typeof secretDeleteCommandSchema>;
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export type SecretChangeResult = z.infer<typeof secretChangeResultSchema>;

/** The client's check before anything is sent: typed name/value refusals that never echo the argument (`CLI_USAGE` for any other shape). */
export function prepareSecretChange(operation: 'setSecret' | 'deleteSecret', input: SecretSetCommand | SecretDeleteCommand): SecretSetCommand | SecretDeleteCommand {
  if (!isSecretName(input.name)) throw ErrorRegistry.createError('SECRET_NAME_INVALID');
  if (operation === 'setSecret' && !isSecretValue((input as SecretSetCommand).value)) throw ErrorRegistry.createError('SECRET_VALUE_INVALID');
  const parsed = (operation === 'setSecret' ? secretSetCommandSchema : secretDeleteCommandSchema).safeParse(input);
  if (!parsed.success) throw ErrorRegistry.createError('CLI_USAGE');
  return parsed.data;
}
/** An answer is trusted only for the change that was asked (same scope, name and action); anything else is null (a transport fault). */
export function acceptSecretChangeResult(operation: 'setSecret' | 'deleteSecret', command: SecretDeleteCommand, answer: unknown): SecretChangeResult | null {
  const result = secretChangeResultSchema.safeParse(answer);
  return result.success && result.data.scopeId === command.scopeId && result.data.name === command.name
    && result.data.action === (operation === 'setSecret' ? 'set' : 'delete') ? result.data : null;
}

/** Failures after which a sent change may already be in the store: the replacement was not confirmed, or its answer was lost. Never worded as "not stored". */
const UNKNOWN_CHANGE: ReadonlySet<string> = new Set(['EFFECT_OUTCOME_UNKNOWN', 'LOCAL_RUNTIME_TRANSPORT', 'RUNTIME_SERVICE_TRANSPORT', 'RUNTIME_SERVICE_RESPONSE_LIMIT',
  'RUNTIME_SERVICE_CORRELATION', 'QUERY_UNEXPECTED_FAILURE']);
export const isUnknownSecretChange = (code: unknown): boolean => typeof code === 'string' && UNKNOWN_CHANGE.has(code);

/** SECRET-STORE-SWITCH (owner 2026-10-08; runtime protocol v24): move every secret into another registered store
 * and select it; no actor field. */
const storeId = persistedString(z.string().max(128)).regex(SECRET_STORE_ID_PATTERN);
export const secretStoreSwitchCommandSchema = z.strictObject({ schemaVersion: z.literal(1), scopeId: identitySchema, to: storeId,
  confirmDowngrade: z.boolean(), confirmEnvMissing: z.boolean().optional() }).readonly();
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). The answer names stores and counts only: never a secret name or value. */
export const secretStoreSwitchResultSchema = z.strictObject({ schemaVersion: z.literal(1), scopeId: identitySchema, status: z.enum(['switched', 'current']),
  from: storeId, to: storeId, entries: counterSchema, downgrade: z.boolean(), cleaned: z.boolean() }).readonly();
export type SecretStoreSwitchCommand = z.infer<typeof secretStoreSwitchCommandSchema>;
/** An answer is trusted only for the switch that was asked (same scope and target); anything else is null (a transport fault). */
export function acceptSecretStoreSwitchResult(command: SecretStoreSwitchCommand, answer: unknown) {
  const result = secretStoreSwitchResultSchema.safeParse(answer);
  return result.success && result.data.scopeId === command.scopeId && result.data.to === command.to ? result.data : null;
}
