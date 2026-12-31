import type { AttemptIdentity, AgentShellPosture, AgentToolCardCall, ApprovalPreviewCutFacts } from '#domain/index.js';
import type { SessionStandingResult } from '#engine/index.js';
import type { StandingScope } from '#surfaces/core/terminal-kit/index.js';

/** Terminal projection of an approval record returned by the runtime approval application (display fields only). */
export interface WorklineApproval {
  readonly packageReview?: boolean;
  /** B5 F4: a Run plan card: `true` from a chat proposal, 'do' from /do (F-W2: its title names which). */ readonly plan?: true | 'do';
  readonly approvalId: string;
  readonly runId: string;
  readonly taskId: string;
  readonly summary: string;
  /** Display copy of the sealed worker origin and subject; legacy cards retain summary decoding. */
  readonly worker?: Readonly<{ identity: AttemptIdentity; tool: string; resource: string; argsDigest: string }>;
  readonly requester: string;
  readonly revision: number;
  readonly status: 'pending' | 'decided' | 'expired';
  readonly decision: 'allow' | 'deny' | null;
  readonly deciderLabel?: string;
  readonly expiresAt: number;
  /** Set when the decision asked for a standing scope: what the service answered (never assumed by the view). */
  readonly standing?: SessionStandingResult | { readonly scope: StandingScope; readonly saved: boolean; readonly reason?: string };
  /** B1 single card: risk and undo words (null: not declared), required assurance, and only on the running turn's card the capability its y forwards. */
  readonly risk?: string | null; readonly undo?: string | null; readonly requiredAssurance?: string; readonly decisionCapability?: string;
  /** T-APPROVAL-WINDOW display copies: a tool call's tool name and target (subject or the call's `tool.started`), and when it was asked. */
  readonly tool?: string; readonly target?: string | null; readonly createdAt?: number;
  /** v21 (T2-FOLLOWUP POSTURE): a shell call's structured sandbox posture, from the running turn's card only. */
  readonly posture?: AgentShellPosture;
  /** v21 (Astra 2431): the running turn's card fields as data and its preview cut's facts. */
  readonly call?: AgentToolCardCall; readonly previewCut?: ApprovalPreviewCutFacts; readonly preview?: string;
  /** T3 L4: a `config-change` approval's own facts (display copies from the stored subject): the window speaks of a setting, not a tool call. */
  readonly config?: Readonly<{ action: 'set' | 'unset'; layer: 'project' | 'global'; keyPath: string; ruleId: string }>;
  /** v32: the policy rule that asked for a running turn's card (absent: not known here). */
  readonly rule?: string;
  /** The call already ran; the answer only decides whether the model sees its result. */ readonly purpose?: 'show-result';
}

/** One page of the scope's approval records (every status; the store orders by id, not by time or state). */
export interface WorklineApprovalPage {
  readonly items: readonly WorklineApproval[];
  /** Cursor for the next page, null when this page was the last. */
  readonly nextAfter: string | null;
}

export type ListApprovalPage = (afterId: string | null) => Promise<WorklineApprovalPage>;

/** `/approvals` reads at most this many pages; more records are reported as not scanned, never silently dropped. */
export const APPROVAL_SCAN_MAX_PAGES = 10;

export function isPendingApproval(item: WorklineApproval, nowMs: number): boolean {
  return item.status === 'pending' && item.expiresAt > nowMs;
}

/** Bounded full scan for an explicit `/approvals`: pending, unexpired items, oldest request first. */
export async function scanPendingApprovals(list: ListApprovalPage, nowMs: number, maxPages = APPROVAL_SCAN_MAX_PAGES):
  Promise<{ readonly pending: readonly WorklineApproval[]; readonly truncated: boolean }> {
  const pending: WorklineApproval[] = [];
  let after: string | null = null;
  for (let page = 0; page < maxPages; page++) {
    const result = await list(after);
    for (const item of result.items) if (isPendingApproval(item, nowMs)) pending.push(item);
    if (result.nextAfter === null) return { pending: sortPending(pending), truncated: false };
    after = result.nextAfter;
  }
  return { pending: sortPending(pending), truncated: true };
}

function sortPending(items: WorklineApproval[]): readonly WorklineApproval[] {
  return Object.freeze([...items].sort((left, right) => left.expiresAt - right.expiresAt || left.approvalId.localeCompare(right.approvalId)));
}
