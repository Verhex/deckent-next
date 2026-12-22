import { CodedError } from '#platform/index.js';
export type WorkspaceAdoptionErrorCode = 'ADOPTION_TARGET_DENIED' | 'ADOPTION_TARGET_MISSING' | 'ADOPTION_TARGET_CHECKED_OUT'
  | 'ADOPTION_BASE_CHANGED' | 'ADOPTION_NOT_DELIVERED' | 'ADOPTION_NOT_ACCEPTED' | 'ADOPTION_TARGET_BUSY' | 'ADOPTION_SUPERSEDED'
  | 'ADOPTION_TARGET_MOVED' | 'ADOPTION_CONFLICT' | 'ADOPTION_CORRUPT' | 'ADOPTION_VERIFICATION_FAILED' | 'ADOPTION_VERIFICATION_PENDING'
  | 'ADOPTION_VERIFICATION_UNSETTLED' | 'ADOPTION_VERIFICATION_CANCELLED' | 'ADOPTION_VERIFICATION_MISMATCH'
  | 'ADOPTION_NOT_VERIFIED' | 'ADOPTION_VERIFICATION_CRITERIA_WEAKER' | 'ADOPTION_FENCE_MISMATCH' | 'ADOPTION_RELEASED' | 'ADOPTION_NOT_APPLIED' | 'ADOPTION_REPOSITORY_CHANGED';
export class WorkspaceAdoptionError extends CodedError {
  constructor(override readonly code: WorkspaceAdoptionErrorCode, options?: ErrorOptions & { params?: { reason: 'profile'; scopeId: string; deliveryCommandId: string } }) { super(code, options); this.name = 'WorkspaceAdoptionError'; }
}
