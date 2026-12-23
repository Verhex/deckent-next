import type { ApprovalRecord, ApprovalSubject } from '#domain/index.js';
export type ApprovalSubjectKind = ApprovalSubject['kind'];
export interface ApprovalReceipt { readonly operation?: 'decide' | 'renew'; readonly scopeId: string; readonly commandId: string; readonly fingerprint: string; readonly record: ApprovalRecord }
/** Producer metadata from the atomic record/receipt/outbox transaction, never inferred from a preflight receipt read. */
export interface ApprovalSettlement { readonly record: ApprovalRecord; readonly commit: 'fresh' | 'replay' }
/** All mutations atomically persist record, command receipt (when present) and outbox event. */
export interface ApprovalStore {
  findRunCreate(scopeId: string, commandId: string): ApprovalRecord | null;
  hasRunProposal(scopeId: string, commandId: string, runId: string): boolean;
  load(scopeId: string, approvalId: string): ApprovalRecord | null;
  find(scopeId: string, runId: string, taskId: string, actionDigest: string): ApprovalRecord | null;
  /** The current approval of one agent tool call (C12): its action digest binds the exact call. */
  findToolCall(scopeId: string, actionDigest: string): ApprovalRecord | null;
  /** The current approval of one catalog operation command (C12 G1): its action digest binds scope, requester and the exact subject. */
  findOperation(scopeId: string, actionDigest: string): ApprovalRecord | null;
  /** The current approval of one config change (T3 L2): its action digest binds scope, requester, command, layer, key, value and previewed digest. */
  findConfigChange(scopeId: string, actionDigest: string): ApprovalRecord | null;
  /** One page after `afterId`; `excludeSubjects` keeps the page selection itself to visible subject kinds (a released client's page never
   * comes back empty because of a record it could not parse, and its cursor always names a record it received). */
  list(scopeId: string, afterId: string | null, limit: number, excludeSubjects?: readonly ApprovalSubjectKind[]): readonly ApprovalRecord[];
  /** Keys of pending agent tool-call approvals across scopes, ordered by (scope, id) after `after` (service-start reconciliation). */
  pendingToolCalls(after: { readonly scopeId: string; readonly approvalId: string } | null, limit: number): readonly { readonly scopeId: string; readonly approvalId: string }[];
  create(record: ApprovalRecord, members?: readonly string[]): ApprovalRecord;
  receipt(scopeId: string, commandId: string): ApprovalReceipt | null;
  renew(previous: ApprovalRecord, next: ApprovalRecord, receipt: ApprovalReceipt): ApprovalRecord;
  supersedeRunCreate(previous: ApprovalRecord, next: ApprovalRecord, members?: readonly string[]): ApprovalRecord; // L1c: an unused (expired or allowed) Run-create card whose basis changed → its pending successor, one transaction
  transition(previous: ApprovalRecord, next: ApprovalRecord, receipt?: ApprovalReceipt): ApprovalRecord;
  transitionWithSettlement(previous: ApprovalRecord, next: ApprovalRecord, receipt?: ApprovalReceipt): ApprovalSettlement;
}
