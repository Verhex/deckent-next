import type { ConfigSchemaNode } from './schema-node.js';
import { DeckentError, ErrorRegistry, type Params } from '#platform/index.js';
import type { ApprovalSubject, AuditEvent, VerifiedPrincipal } from '#domain/index.js';
import type { DeckentConfig } from '#platform/index.js';
import type { Environment } from '#platform/index.js';
export type ConfigLayer = 'project' | 'global';
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export type ConfigSource = 'default' | ConfigLayer | 'env';
export interface ConfigFieldView {
  readonly key: string; readonly value: unknown; readonly defaultValue: unknown; readonly source: ConfigSource;
  readonly descriptionKey: string; readonly description: string; readonly schema: unknown;
  readonly binding: { readonly state: 'bound'; readonly consumers: readonly string[] } | { readonly state: 'declared-only'; readonly reason: string };
  readonly apply: 'live' | 'restart'; readonly redacted: boolean;
}
export interface ConfigSnapshot {
  readonly document: Record<string, unknown>; readonly global: Record<string, unknown>; readonly project: Record<string, unknown>;
  readonly effective: DeckentConfig; readonly digest: string | null; readonly layer: ConfigLayer; readonly env: Environment;
  /** The project and installation layers are one file, which the config loader reads once, as the installation layer (absent: two files). */
  readonly oneFile?: true;
}
export interface ConfigWriteInput {
  readonly keyPath: string; readonly value?: unknown; readonly layer?: ConfigLayer; readonly expect?: string | null;
  readonly principal: VerifiedPrincipal; readonly scopeId: string; readonly commandId: string;
  /** CLI without a command id: return an identical pending request, never consume a previous decision. */
  readonly reusePending?: true;
  /** The digest of the work class review the person said yes to; a write that moves a task kind to another class is refused without it. */ readonly classReview?: string;
}
export interface ConfigWriteResult {
  readonly keyPath: string; readonly layer: ConfigLayer; readonly beforeDigest: string | null; readonly afterDigest: string;
  readonly backupPath: string | null; readonly overridden: boolean;
}
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export interface ConfigPlan {
  readonly document: Record<string, unknown>;
  /** Null means an already audited, byte-identical replay. Return the current result without replacing the file. */
  readonly event: AuditEvent | null;
}
export interface ConfigDocumentPort {
  snapshot(layer: ConfigLayer): Promise<ConfigSnapshot>;
  publish(input: ConfigWriteInput, plan: (snapshot: ConfigSnapshot, assertHeld?: () => Promise<void>) => Promise<ConfigPlan>): Promise<ConfigWriteResult>;
}
export interface ConfigAuthorityPort {
  /** Allow-only authorization (`require-approval` is `POLICY_APPROVAL_UNSUPPORTED`): `set`/`unset` and every caller without approvals. */
  authorize(input: ConfigWriteInput): Promise<string>;
  audit(event: AuditEvent): Promise<void>;
  /** T3 L2: the approval-aware write path of `submit`; absent, `submit` behaves as `set`/`unset`. */
  readonly approvals?: ConfigApprovalPort;
  /** S4B-7: a check of the effective configuration before and after one change (a protected switch whose measured preconditions must hold);
   * it throws to refuse. Run by preview, before an approval is opened, and again under the layer lock before the write. Absent: no check. */
  readonly precondition?: (input: ConfigWriteInput, before: DeckentConfig, after: DeckentConfig) => Promise<void>;
  /** alpha.55.1: the person's terminal witness (the composition's, as for every person-only command). `submit` asks it, before anything is read,
   * planned, approved or written, for a write that changes a protected root (`protectedConfigKey`); it throws `AUTHORITY_WITNESS_REQUIRED` to
   * refuse. Absent: a protected write through `submit` is refused (fail closed). `operation` names the change, e.g. `config set <key>`. */
  readonly witness?: (operation: string, layer?: ConfigLayer) => Promise<void>;
}
/** The policy decision of one config write (`deny` is thrown, never returned); `ruleId` names the rule that decided. */
export interface ConfigAuthorization { readonly decision: 'allow' | 'require-approval'; readonly revision: string; readonly ruleId: string | null }
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). A decision read for display (T3 L4 `/config` locks): `deny` included; writes nothing and grants nothing — `submit` decides again. */
export type ConfigPermissionDecision = Readonly<{ decision: 'allow' | 'require-approval' | 'deny'; ruleId: string | null }>;
/** One key on one layer as the `/config` panel shows it: what policy says now, or `refused` (a section no write reaches, e.g. `secrets`). */
export type ConfigWritePermission = Readonly<{ keyPath: string; layer: ConfigLayer; decision: ConfigPermissionDecision['decision'] | 'refused'; ruleId: string | null }>;
export type ConfigChangeSubject = Extract<ApprovalSubject, { kind: 'config-change' }>;
export interface ConfigEntryDisplay { readonly inLayer: boolean; readonly dropped: readonly string[] | null; readonly oneFile: boolean }
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export type ConfigApprovalAdmission =
  | { readonly commandId?: string; readonly pending: { readonly approvalId: string; readonly revision: number; readonly expiresAt: number; readonly summary: string } }
  | { readonly approved: { readonly approvalId: string; readonly actionDigest: string; used(): Promise<boolean> } };
/**
 * T3 L2 CONFIG-APPROVAL (Jev 9181d2be): the policy decision under the current policy and the approval broker of exactly one change. Trusted
 * composition binds the principal's policy, the approval store and the card's words (the requester's language); no surface or model supplies them.
 */
export interface ConfigApprovalPort {
  evaluate(input: ConfigWriteInput): Promise<ConfigAuthorization>;
  /** T3 L4: the same decision for many writes of one scope under one policy read (display only: `deny` is returned, not thrown). */
  evaluateMany?(inputs: readonly ConfigWriteInput[]): Promise<readonly ConfigPermissionDecision[]>;
  /** `entry` (display only, never stored or bound; absent: not known): whether the written layer itself holds a value at the key path; when the
   * planned document leaves that layer's own list empty (else null), the marker names that then leave the effective `cli.agentEnvironment` with the
   * other layer as read now; and whether both layers are one file (then the approval's digest binds that other layer too). */
  admit(input: ConfigWriteInput, subject: ConfigChangeSubject, authorization: ConfigAuthorization, personDecision?: boolean, entry?: ConfigEntryDisplay): Promise<ConfigApprovalAdmission>;
}
/** What `submit` did: applied (with the approval it consumed, if one was needed) or nothing written and an approval pending. */
export type ConfigChangeOutcome =
  | { readonly status: 'applied'; readonly result: ConfigWriteResult; readonly approvalId: string | null }
  | { readonly status: 'approval-pending'; readonly commandId: string; readonly expect: string | null; readonly keyPath: string; readonly layer: ConfigLayer;
    readonly approval: { readonly approvalId: string; readonly revision: number; readonly expiresAt: number; readonly summary: string } };
export class ConfigApplicationError extends DeckentError {
  constructor(code: string, params?: Params) {
    const error = ErrorRegistry.createError(code, params ? { params } : {});
    super(code, error.message, error.suggestion, error.docLink, error.whatHappened, error.why, error.howToFix, error.category, undefined, error.localize, error.params);
    this.name = 'ConfigApplicationError';
  }
}
export interface ConfigDefinition { readonly derivedFrom?: Readonly<Record<string, string>>; readonly schema: ConfigSchemaNode; readonly descriptionKey: string;
  readonly binding: ConfigFieldView['binding']; readonly apply: ConfigFieldView['apply'] }
