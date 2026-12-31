import { persistedString } from '#platform/index.js';
import { z } from 'zod';
import type { AuditEvent, VerifiedPrincipal } from '#domain/index.js';
import type { IntegrityAuthority } from '#platform/index.js';
const path = persistedString(z.string().min(1).max(4096)).refine(value => Array.from(value).every(char => char.charCodeAt(0) > 31));
const common = { schemaVersion: z.literal(1), scopeId: persistedString(z.string().min(1).max(256)), set: path };
/** Passphrases are a separate credential argument, never part of a command, decision, receipt or audit event. */
export const backupCommandSchema = z.discriminatedUnion('action', [
  z.strictObject({ ...common, action: z.literal('create') }),
  z.strictObject({ ...common, action: z.literal('verify') }),
  z.strictObject({ ...common, action: z.literal('restore'), target: path, confirmTarget: path.optional() }),
]);
export type BackupCommand = z.infer<typeof backupCommandSchema>;
export interface BackupResult {
  readonly schemaVersion: 1; readonly action: BackupCommand['action']; readonly set: string;
  readonly ledgerDigest: string; readonly files: number; readonly createdAt: string;
  readonly relocation: { readonly required: boolean; readonly target: string; readonly changedPaths: readonly string[] } | null;
  /** Restore only (S1 D1): the per-user global layer. `added` = archived sections written there (it lacked them); `kept` = archived sections
   * the present global layer already holds with another value (the present one stays: the layer is shared by this user's installations). */
  readonly globalConfig: { readonly path: string; readonly added: readonly string[]; readonly kept: readonly string[] } | null;
  readonly preserved: readonly string[];
}
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export interface BackupDecision { readonly policyRevision: string; readonly effect: 'allow' | 'deny' | 'require-approval'; readonly ruleId: string | null }
/** One installation-wide recovery authority, verified by the composition before use; never accepted from a request body. */
export interface BackupAuthority { readonly principal: VerifiedPrincipal; readonly installationId: string; readonly integrity: IntegrityAuthority }
export interface BackupStoragePort {
  execute(command: BackupCommand, passphrase: string): Promise<BackupResult>;
  /** Without the passphrase: refuses a set that is missing, unreadable or no set with its own typed code before any decryption. */
  locate?(set: string): Promise<void>;
}
export type BackupAuthorization = (command: BackupCommand, authority: BackupAuthority) => Promise<BackupDecision>;
/** No persisted intent, no storage effect. Outcome errors are typed and leave an intent that must be reconciled. */
export type BackupAudit = (event: AuditEvent, authority: IntegrityAuthority) => Promise<void>;

/** A before-upgrade `failed` names the verified set that stands in for the missing one (`set`, `ageMs`). `retained`: the new set was made, but the older ones past retention could not be removed (`code`). `skipped`: an older scheduled set did not verify (`code`, `set` = its name); it is kept and the new set is still made. */
export interface BackupScheduleEvent { readonly trigger: 'daily' | 'before-upgrade'; readonly status: 'created' | 'failed' | 'skipped' | 'retained'; readonly code: string | null; readonly set?: string; readonly ageMs?: number; readonly reason?: string; readonly scope?: string }
export interface BackupScheduleObserver { onBackup?(event: BackupScheduleEvent): void | Promise<void> }
