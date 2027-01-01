import { createHash } from 'node:crypto';
import { CodedError } from '#platform/index.js';
import type { AttemptIdentity, AttemptSnapshot, VerifiedPrincipal } from '#domain/index.js';

export interface AttemptReceipt {
  readonly commandId: string;
  readonly command: string;
  readonly snapshot: AttemptSnapshot;
}
export interface AttemptCommit extends AttemptReceipt {
  readonly expectedRevision: number | null;
  /** Present only for an authenticated cancellation command. Persistence uses it to attribute an
   * existing exact dispatch in the same transaction as the Attempt and receipt writes. */
  readonly cancellationActor?: VerifiedPrincipal;
}
/** Each commit atomically compares the revision, writes the snapshot and records the command receipt.
 * Receipt identity is scope + commandId; a conflicting payload is never an idempotent success.
 */
export interface AttemptStore {
  load(scopeId: string, attemptId: string): Promise<AttemptSnapshot | null>;
  receipt(scopeId: string, commandId: string): Promise<AttemptReceipt | null>;
  commit(input: AttemptCommit): Promise<AttemptReceipt>;
}
export class AttemptStoreError extends CodedError {
  constructor(override readonly code: 'ATTEMPT_STORE_CONFLICT' | 'ATTEMPT_COMMAND_CONFLICT' | 'ATTEMPT_STORE_VERSION' | 'LEDGER_RESET_REQUIRED' | 'LEDGER_MIGRATION_EVIDENCE_REQUIRED' | 'ATTEMPT_STORE_CORRUPT' | 'ATTEMPT_STORE_BUSY' | 'ATTEMPT_STORE_OPTIONS' | 'ATTEMPT_STORE_OUTCOME_UNKNOWN' | 'ATTEMPT_STORE_READ_UNAVAILABLE' | 'ATTEMPT_STORE_SQLITE_UNSUPPORTED') {
    super(code); this.name = 'AttemptStoreError';
  }
}
/** The one receipt id of a typed pre-launch refusal of this attempt. */
export const attemptClosureCommandId = (kind: 'handoff-refused' | 'launch-refused', identity: AttemptIdentity) => kind + '-' + createHash('sha256').update(JSON.stringify(identity)).digest('hex');
/** The recorded code of a start refused because a skill's kept copy could not be read, or null. No worker ran, so no event log tells it. */
export async function readSkillCopyRefusal(store: Pick<AttemptStore, 'receipt'>, identity: AttemptIdentity): Promise<string | null> {
  const result = (await store.receipt(identity.scopeId, attemptClosureCommandId('launch-refused', identity)))?.snapshot.lastObservation?.result;
  return result?.kind === 'launch-refused' && result.code.startsWith('HUB_SKILL_COPY_') ? result.code : null;
}
