import { type ConfigLockGuard, optionalField, sha256 as digestOf } from '#platform/index.js';
import { governedPolicyDigest, policyTemplateUpgradeKey, type AuthorityDocumentStore, type AuthorityRevision } from '#engine/core/policy/index.js';
import { delegationWithin, resolvePolicyBindings } from '#domain/index.js';
import { bindSystemPolicyRows, planSystemPolicyRows, systemPolicyRowsPublicationEvent } from '#engine/core/system-policy-rows/index.js';
import { firstRunPolicyTemplate, firstRunServiceId, firstRunTemplateAdditions, FIRST_RUN_CURRENT_UPGRADE_RULE_IDS, FIRST_RUN_CURRENT_UPGRADE_VERSION, FIRST_RUN_POLICY_TEMPLATE_ID, FIRST_RUN_POLICY_TEMPLATE_VERSION, RECOVERY_ROLLOUT, identitySchema, immutableJsonObjectSchema, matchFirstRunPolicyTemplate,
  namedPersonPolicyAdditions, policyFileSchema, policyNamedPeople, proposalCoverageGrants, upgradeFirstRunPolicy, type FirstRunPolicyTemplateInput } from '#domain/index.js';
import type { BootstrapJournalPayload, BootstrapObservation } from '#platform/index.js';
import { InstallationPublicationError } from './publish.js';
import { uninstallOperationDescriptors } from '#engine/core/uninstall/index.js';
import environmentRegistry from './execution-environments.json' with { type: 'json' };
import { NERVOUS_RULES_SEED, loadNervousRules } from '#engine/core/nervous/index.js';
import { installerAuthorityChangeEvent } from './authority-audit.js';
import type { AuditEvent, Policy } from '#domain/index.js';

// Tool names + operation ids as data (engine may not import the adapters defining them); pinned against the real tool specs and
// Core operation descriptors by tests/contracts/installation/first-run-template-catalog.test.ts. Product-fixed template content,
// not an adapter choice, so it lives here rather than composition.
export const FIRST_RUN_READ_TOOL_NAMES = Object.freeze(['read_file', 'list_dir', 'grep', 'glob']);
/** v5 (owner 2026-10-07): the model's MCP proposal tool (read class: it writes nothing; a yes in its human window adds the server untrusted). */
export const FIRST_RUN_PROPOSE_MCP_TOOL_NAME = 'propose_mcp_server';
export const FIRST_RUN_MCP_CALL_OPERATION_ID = 'mcp.tool.call';
/** v5 (owner 2026-10-07, K1 option A): the governed policy change operation the installing owner may run (each change still asks and is audited). */
export const FIRST_RUN_POLICY_ADMINISTER_OPERATION_ID = 'policy.administer';
export const FIRST_RUN_SCRATCH_TOOL_NAMES = Object.freeze(['scratch_write', 'scratch_read', 'scratch_list']);
export const FIRST_RUN_EDIT_SHELL_TOOL_NAMES = Object.freeze(['edit_file', 'write_file', 'run_shell']);
export const FIRST_RUN_SCRATCH_WRITE_OPERATION_ID = 'workspace.scratch.write';
export const FIRST_RUN_WRITE_OPERATION_ID = 'workspace.file.write';
export const FIRST_RUN_SHELL_OPERATION_ID = 'host.shell.run';
/** v17: catalog identity only; the descriptor stays local to the coding onboarding adapter. */
export const FIRST_RUN_FIRST_COMMIT_OPERATION_ID = 'coding.first-commit';
/** v13 (owner A48-D3a, INIT D2): the execution environments the installing person may install — the execution-environment registry seed
 * (`execution-environments.json`, one entry today), which I-D2's adapter registry pins by test. A new entry changes the template's install rule,
 * so it comes with a template bump, never with a wider (`all`) grant. */
export const FIRST_RUN_EXECUTION_ENVIRONMENT_IDS: readonly string[] = Object.freeze(environmentRegistry.environments.map(entry => identitySchema.parse(entry.id)));
/** v16 (alpha.56 D1): the measured lost-worker rules at their Core seed version, the promotion cells the template names (a new rule version comes with
 * a template bump: the promotion is of an exact version, re-measured). */
export const FIRST_RUN_RECOVERY_RULES: readonly Readonly<{ id: string; version: number }>[] = Object.freeze(loadNervousRules(NERVOUS_RULES_SEED).rules
  .filter(rule => RECOVERY_ROLLOUT.rules.includes(rule.id)).map(rule => Object.freeze({ id: rule.id, version: rule.version })));
/** The concrete Core tool/operation template contract, shared by installer composition and external catalog pin tests. */
export const FIRST_RUN_TOOL_NAMES: FirstRunToolNames = Object.freeze({ readToolNames: FIRST_RUN_READ_TOOL_NAMES, scratchToolNames: FIRST_RUN_SCRATCH_TOOL_NAMES,
  scratchWriteOperationId: FIRST_RUN_SCRATCH_WRITE_OPERATION_ID, editShellToolNames: FIRST_RUN_EDIT_SHELL_TOOL_NAMES, writeOperationId: FIRST_RUN_WRITE_OPERATION_ID,
  shellOperationId: FIRST_RUN_SHELL_OPERATION_ID, proposeMcpToolName: FIRST_RUN_PROPOSE_MCP_TOOL_NAME, mcpCallOperationId: FIRST_RUN_MCP_CALL_OPERATION_ID,
  policyAdministerOperationId: FIRST_RUN_POLICY_ADMINISTER_OPERATION_ID, executionEnvironmentIds: FIRST_RUN_EXECUTION_ENVIRONMENT_IDS, recoveryRules: FIRST_RUN_RECOVERY_RULES, firstCommitOperationId: FIRST_RUN_FIRST_COMMIT_OPERATION_ID, uninstallOperationIds: uninstallOperationDescriptors().map(item => item.operation.id) });
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export interface PolicyTemplateSource { load(): Promise<unknown> }
/** Doctor's read-soft recognition: the application service the domain decision (`matchFirstRunPolicyTemplate`) is
 * invoked through (composition-purity), never called from composition directly. `source.load()` is the raw
 * policy.json document (`policyFileSchema`: v1 or v2 as written, never the bindings-resolved merge — its own
 * `revision` is exactly what the template writes). An unreadable/unsafe/missing policy, or one that is not
 * exactly this template, is null — never the trusted authorization path. */
export async function inspectFirstRunPolicyTemplate(source: PolicyTemplateSource): Promise<{ readonly id: string; readonly version: number } | null> {
  try { return matchFirstRunPolicyTemplate(policyFileSchema.parse(await source.load()).revision); } catch { return null; }
}

type ServiceIdentity = Readonly<{ scopeId: string; serviceId: string }>;
/** v12 (owner 2026-10-16): the service a first-run template's shutdown rule names — this scope's configured `service.identity`, else the deterministic,
 * non-secret default derived from the scope. One rule for the fresh install and the exact upgrade. */
export function firstRunServiceIdentity(scopeId: string, configured: ServiceIdentity | null): ServiceIdentity {
  return Object.freeze({ scopeId, serviceId: configured?.scopeId === scopeId ? configured.serviceId : firstRunServiceId(scopeId) });
}
/** H (owner 2026-10-29): a supplied profile's policy stays inside the unwitnessed first-run template (U4E) when each allow/require-approval rule, per named
 * principal, lies inside that principal's template authority by the I2 delegation bound; deny/restrictions only narrow; `all`, v2 or unboundable is outside. */
export function suppliedPolicyWithinTemplate(preview: { readonly scopeId: string; readonly principal: Person; readonly policy: Policy; readonly shutdown: { readonly serviceIdentity: ServiceIdentity | null } }): boolean {
  const template = firstRunPolicyTemplate({ scopeId: preview.scopeId, principal: preview.principal, ...FIRST_RUN_TOOL_NAMES, serviceId: firstRunServiceIdentity(preview.scopeId, preview.shutdown.serviceIdentity).serviceId });
  const baseline = resolvePolicyBindings(template.policy, template.bindings), within = (rule: Policy['grants'][number], principal: Person) => { try { return delegationWithin(baseline, principal, [rule]).ok; } catch { return false; } };
  return preview.policy.schemaVersion === 1 && preview.policy.grants.every(rule => rule.effect === 'deny' || (rule.principals !== 'all' && rule.principals.every(principal => within(rule, principal))));
}
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). What the first-run installer did with `service.identity`: `written` (the audited config write, or the journaled first config), `planned` (preview),
 * `kept` (already configured for this scope), `other-scope` (configured for another scope: kept, never overwritten), `skipped` (the upgrade was
 * refused or conflicted: nothing written) or `not-set` (a typed refusal; the policy result stands). */
export type FirstRunServiceIdentityResult = Readonly<{ status: 'written' | 'planned' | 'kept' | 'other-scope' | 'skipped' | 'changed' | 'not-set'; identity: ServiceIdentity | null; code?: string }>;
/** The configuration seam: the effective identity and the project layer's digest from one read; the write goes through the one config write contract.
 * `hold` runs `work` while every configuration layer's write lock is held (the one lock each configuration write takes): no configuration write
 * lands between a read inside it and the end of `work` (POLICY-V12, Astra 2598). */
export interface FirstRunServiceIdentityPort {
  read(): Promise<{ readonly identity: ServiceIdentity | null; readonly digest: string | null }>;
  write(identity: ServiceIdentity, expect: string | null): Promise<unknown>;
  hold<T>(work: (guard: ConfigLockGuard) => Promise<T>): Promise<T>;
}
const sameIdentity = (a: ServiceIdentity | null, b: ServiceIdentity | null) => a === b || (!!a && !!b && a.scopeId === b.scopeId && a.serviceId === b.serviceId);
/** Writes `target` only when no identity is configured (on exactly the digest read); an existing one is never replaced. `write: false` reads only.
 * `seen` (POLICY-V12 Astra 2596): the identity the plan was chosen from; another one now is `changed` (nothing written, the caller re-previews). */
export async function settleFirstRunServiceIdentity(port: FirstRunServiceIdentityPort, target: ServiceIdentity, write: boolean, seen?: ServiceIdentity | null): Promise<FirstRunServiceIdentityResult> {
  try {
    const { identity, digest } = await port.read();
    if (seen !== undefined && !sameIdentity(identity, seen)) return Object.freeze({ status: 'changed', identity: identity ? Object.freeze({ scopeId: identity.scopeId, serviceId: identity.serviceId }) : null });
    if (identity) return Object.freeze({ status: identity.scopeId === target.scopeId ? 'kept' : 'other-scope', identity: Object.freeze({ scopeId: identity.scopeId, serviceId: identity.serviceId }) });
    if (!write) return Object.freeze({ status: 'planned', identity: target });
    await port.write(target, digest);
    return Object.freeze({ status: 'written', identity: target });
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    return Object.freeze({ status: 'not-set', identity: null, ...(typeof code === 'string' ? { code } : {}) });
  }
}
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export const SKIPPED_SERVICE_IDENTITY: FirstRunServiceIdentityResult = Object.freeze({ status: 'skipped', identity: null });

/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). `gitignore` (G2-1, analysis 2026-10-18): the new data root's ignore file, so `git add -A` never commits the product state; first-session material. */
export type PolicyTemplateResource = 'policy' | 'bindings' | 'config' | 'ledger' | 'gitignore' | 'projectAttachment';
export interface PolicyTemplatePublishTarget { readonly resource: PolicyTemplateResource; readonly path: string; readonly content: string; readonly digest: string }
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export interface PolicyTemplatePreview {
  readonly schemaVersion: 1; readonly status: 'preview';
  readonly scopeId: string; readonly principal: { readonly issuer: string; readonly subject: string };
  /** Scopes used by the fresh-install producer, for the execution notice only. */ readonly executionScopes?: readonly string[];
  readonly template: { readonly id: string; readonly version: number };
  readonly planDigest: string; readonly transactionId: string;
  readonly paths: { readonly policy: string; readonly bindings: string };
  readonly policy: unknown; readonly bindings: unknown;
  readonly systemRows?: { readonly key: string; readonly packageDigest: string; readonly before: import('#domain/index.js').Policy; readonly after: import('#domain/index.js').Policy };
}
export interface PreparedPolicyTemplateInstallation { readonly resolvedPolicy: Policy; readonly preview: PolicyTemplatePreview; readonly targets: readonly PolicyTemplatePublishTarget[] }
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export interface PolicyTemplateInstallationPorts {
  readonly journal: { observe(): Promise<BootstrapObservation>; write(expected: BootstrapObservation, next: BootstrapJournalPayload): Promise<BootstrapObservation> };
  inspectPreimage(target: PolicyTemplatePublishTarget): Promise<string | null>;
  publish(target: PolicyTemplatePublishTarget, transactionId: string): Promise<void>;
  verify(target: PolicyTemplatePublishTarget, transactionId: string): Promise<void>;
  now(): number;
  /** KC-R5: binds (pending, before commit) or verifies (committed replay) the installation's project from this transaction's record; throws to refuse. */
  bindProject?(record: NonNullable<BootstrapObservation['record']>, replayed: boolean): Promise<void>;
  /** RESUME-REGISTER: the installation identity when this transaction opened, recorded once in its pending record (recovery v3). Absent, it
   * carries the identifier this transaction reserves: the identity it publishes has exactly that one, at that source path. */
  installationIdentityAtOpen?(): Promise<PolicyTemplateIdentityAtOpen>;
}
export type PolicyTemplateIdentityAtOpen = Readonly<{ state: 'absent'; installationId: string; source: string; targetDigest: string; targetInode?: string }>
  | Readonly<{ state: 'present'; targetDigest: string; targetInode?: string }>;
/** Owner C (2026-12-19): the final steps of a fresh policy-template installation, after its commit. */
export type PolicyTemplateFinalStep = 'secretStore' | 'registration';
/** `pending` until the run that completes the step records its outcome: any other value is that outcome, recorded once, never retried
 * (`witness-required` and `not-set` are attempts, `unproven` skipped an unverified registration source or target). */
export type PolicyTemplateFinalSteps = Readonly<Partial<Record<PolicyTemplateFinalStep, string>>>;
export interface PolicyTemplateRecovery {
  /** The identifier this transaction reserved for the installation identity it publishes, and where; null when one existed at open. */
  readonly reservation: Readonly<{ installationId: string; source: string }> | null;
  /** Owner 355: the digest of the global folder this setup writes to (a person's approval replaces it); empty when never recorded. */
  readonly globalTarget: string;
  readonly steps: PolicyTemplateFinalSteps;
}
const STEPS: readonly PolicyTemplateFinalStep[] = ['secretStore', 'registration'];
// Sizes are bounded by the journal codec (BOOTSTRAP_JOURNAL_MAX_BYTES); a step state, identifier or path is a non-empty string.
const text = (value: unknown): value is string => typeof value === 'string' && value.length > 0;
/** Attached folders also have v1 journals. Only a standalone first installation can be a source. */
export function isLegacyStandaloneInstallation(record: BootstrapJournalPayload): boolean {
  const template = record.recovery['template'];
  return record.recovery['schemaVersion'] === 1 && typeof template === 'object' && template !== null
    && 'id' in template && template.id === FIRST_RUN_POLICY_TEMPLATE_ID
    && record.resources.some(resource => resource.resource === 'policy' && resource.preimageDigest === null)
    && !record.resources.some(resource => resource.resource === 'projectAttachment');
}
/** A first setup an older release left pending recorded no folder digest: the recovery its resuming run writes, marked unprovable. The read of
 * the global folder applies this same rule, so it is known before anything is applied; `null` for every other record. */
export function olderPendingRecovery(record: BootstrapJournalPayload): BootstrapJournalPayload['recovery'] | null {
  const template = record.recovery['template'];
  return record.phase === 'pending' && !policyTemplateRecovery(record.recovery) && typeof template === 'object' && template !== null
    && 'id' in template && template.id === FIRST_RUN_POLICY_TEMPLATE_ID && !record.resources.some(resource => resource.resource === 'projectAttachment')
    ? { ...record.recovery, globalFolder: 'unproven' } : null;
}
const approved = (recovery: unknown) => {
  const digest = (recovery as { globalFolderApproval?: { targetDigest?: unknown } }).globalFolderApproval?.targetDigest;
  return text(digest) ? digest : null;
};
/** RESUME-REGISTER REVISE-1: the reservation and final steps of a policy-template record (recovery v3). An older record (v1, or v2 that held only
 * an absence) is null: it has no step states and no proof that this transaction published the identity, so nothing registers automatically. */
export function policyTemplateRecovery(recovery: unknown): PolicyTemplateRecovery | null {
  const value = recovery as { schemaVersion?: unknown; installationIdentity?: { state?: unknown; installationId?: unknown; source?: unknown; targetDigest?: unknown }; steps?: Record<string, unknown> } | null | undefined;
  const identity = value?.installationIdentity, steps = value?.steps;
  if (value?.schemaVersion !== 3 || !identity || !steps || typeof steps !== 'object' || Array.isArray(steps)) return null;
  if (identity.state !== 'present' && (identity.state !== 'absent' || !text(identity.installationId) || !text(identity.source))) return null;
  const known = Object.fromEntries(STEPS.flatMap(step => text(steps[step]) ? [[step, steps[step]]] : []));
  return Object.freeze({ reservation: identity.state === 'absent' ? Object.freeze({ installationId: identity.installationId as string, source: identity.source as string }) : null,
    globalTarget: approved(recovery) ?? (text(identity.targetDigest) ? identity.targetDigest : ''), steps: Object.freeze(known) });
}
/** Owner 355: what a first-setup record knows about its global folder. `target` and `inode` are digests, `''` when never recorded; a person's
 * approval replaces both. `skipped` names what the setup left undone because the folder was unproven: only those may run again. */
/** `approving`: the cause of a person's approval whose steps have not all finished (the run was lost); the same command completes it. */
export type PolicyTemplateGlobalFolder = Readonly<{ target: string; inode: string; skipped: readonly string[]; approving: 'device' | 'unrecorded' | null }>;
/** `null`: nothing to prove (no first setup of this kind, or an older uninterrupted one). */
export function policyTemplateGlobalFolder(recovery: unknown): PolicyTemplateGlobalFolder | null {
  const value = recovery as { schemaVersion?: unknown; globalFolder?: unknown; globalFolderSkipped?: unknown; installationIdentity?: { targetDigest?: unknown; targetInode?: unknown };
    globalFolderApproval?: { targetDigest?: unknown; targetInode?: unknown; cause?: unknown; done?: unknown } } | null | undefined;
  if (!policyTemplateRecovery(recovery) && value?.globalFolder !== 'unproven') return null;
  const recorded = value!.globalFolderApproval ?? value!.installationIdentity, read = (digest: unknown) => text(digest) ? digest : '';
  const skipped = Array.isArray(value!.globalFolderSkipped) ? value!.globalFolderSkipped.filter(text) : [];
  const approval = value!.globalFolderApproval, approving = !approval || approval.done === true ? null : approval.cause === 'device' ? 'device' : 'unrecorded';
  return Object.freeze({ target: read(recorded?.targetDigest), inode: read(recorded?.targetInode), skipped: Object.freeze(skipped), approving });
}
/** The recovery with one pending step's outcome recorded; null when the step is not pending (another run recorded it first). */
export function recordPolicyTemplateStep(recovery: unknown, step: PolicyTemplateFinalStep, outcome: string): Readonly<Record<string, unknown>> | null {
  const read = policyTemplateRecovery(recovery);
  if (read?.steps[step] !== 'pending' || !text(outcome) || outcome === 'pending') return null;
  const current = recovery as Record<string, unknown>;
  return { ...current, steps: { ...(current['steps'] as Record<string, unknown>), [step]: outcome } };
}

function canonical(input: unknown): string {
  const parsed = immutableJsonObjectSchema.safeParse(input);
  if (!parsed.success) throw new InstallationPublicationError('INSTALLATION_PUBLICATION_INVALID');
  return JSON.stringify(parsed.data);
}


/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export interface PreparePolicyTemplateInput {
  readonly scopeId: string; readonly principal: { readonly issuer: string; readonly subject: string };
  readonly paths: { readonly policy: string; readonly bindings: string };
  readonly toolNames: FirstRunToolNames;
  /** v12: the runtime service id the template's shutdown rule names (the configured `service.identity` of this scope, else the default). */
  readonly serviceId?: string;
  /** Optional installer-owned first-session targets; retained in the same recovery journal. */
  readonly firstSessionTargets?: readonly PolicyTemplatePublishTarget[];
  readonly systemRows?: import('#engine/core/system-policy-rows/index.js').SystemPolicyRows;
}
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export type FirstRunToolNames = Pick<FirstRunPolicyTemplateInput, 'readToolNames' | 'scratchToolNames' | 'scratchWriteOperationId' | 'editShellToolNames' | 'writeOperationId'
  | 'shellOperationId' | 'proposeMcpToolName' | 'mcpCallOperationId' | 'policyAdministerOperationId' | 'executionEnvironmentIds' | 'recoveryRules' | 'firstCommitOperationId' | 'uninstallOperationIds'>;
/**
 * Pure preparation (SCR-B, owner 2026-09-28 option B): no I/O, deterministic in `(scopeId, principal)`, so
 * `init policy --preview` and a later `init policy --apply` for the same scope always agree on exactly what
 * gets written, and `--apply` run twice for the unchanged plan is always the same transaction (its identity
 * IS its plan digest — no random consent id, unlike the Docker-gated heavy install, which needs one because
 * its content depends on external, possibly-drifting evidence).
 */
export function preparePolicyTemplateInstallation(input: PreparePolicyTemplateInput): PreparedPolicyTemplateInstallation {
  const scopeId = identitySchema.parse(input.scopeId);
  const principal = { issuer: identitySchema.parse(input.principal.issuer), subject: identitySchema.parse(input.principal.subject) };
  const template = firstRunPolicyTemplate({ scopeId, principal, ...input.toolNames, ...(input.serviceId === undefined ? {} : { serviceId: input.serviceId }) });
  const rows = input.systemRows && planSystemPolicyRows({ data: input.systemRows, target: { scopeId, person: principal },
    snapshot: template, history: [], action: 'apply' });
  if (rows && (rows.status !== 'preview' || !rows.next)) throw new InstallationPublicationError('INSTALLATION_PUBLICATION_INVALID');
  const documents = rows?.next ?? template;
  const policyContent = `${canonical(documents.policy)}\n`, bindingsContent = `${canonical(documents.bindings)}\n`;
  const targets: readonly PolicyTemplatePublishTarget[] = Object.freeze([
    Object.freeze({ resource: 'policy' as const, path: input.paths.policy, content: policyContent, digest: digestOf(policyContent) }),
    Object.freeze({ resource: 'bindings' as const, path: input.paths.bindings, content: bindingsContent, digest: digestOf(bindingsContent) }),
    ...(input.firstSessionTargets ?? []),
  ]);
  const planDigest = digestOf(`deckent.policy-template-plan.v1\n${canonical({ id: template.id, version: template.version, scopeId, principal,
    targets: targets.map(target => ({ resource: target.resource, path: target.path, digest: target.digest })), ...(rows ? { systemRows: { key: rows.key, packageDigest: rows.packageDigest } } : {}) })}`);
  const transactionId = digestOf(`deckent.policy-template-transaction.v1\n${planDigest}`);
  const preview: PolicyTemplatePreview = Object.freeze({ schemaVersion: 1, status: 'preview', scopeId, principal, executionScopes: Object.freeze([scopeId]),
    template: { id: template.id, version: template.version }, planDigest, transactionId, paths: { ...input.paths },
    policy: documents.policy, bindings: documents.bindings, ...(rows ? { systemRows: { key: rows.key, packageDigest: rows.packageDigest, before: resolvePolicyBindings(template.policy, template.bindings), after: resolvePolicyBindings(documents.policy, documents.bindings) } } : {}) });
  return Object.freeze({ preview, targets, resolvedPolicy: resolvePolicyBindings(preview.policy, preview.bindings) });
}

/**
 * Fresh installation and exact retry (a crashed `--apply` run again) share this sequence: a complete pending
 * journal entry precedes every target effect (same custody as the heavy install's `InstallationPublicationApplication`,
 * same `INSTALLATION_PUBLICATION_*` vocabulary, deliberately not the same class — that one is tied to Docker/pool
 * evidence this flow never has). An existing `policy.json`/`bindings.json` whose bytes differ from the template is
 * never overwritten: refused before the journal's pending entry is even written.
 * Journal time is record-local monotonic (I40): an update never carries an earlier `updatedAtMs` than the record already holds,
 * because the host wall clock steps backwards (WSL2, NTP, VM resume) and a retry may run in a process whose clock is behind the
 * persisted `createdAtMs`. The journal's TIME_ORDER rule stays exact; this orders the record only and extends nothing.
 */
export class PolicyTemplateInstallationApplication {
  constructor(private readonly ports: PolicyTemplateInstallationPorts) {}
  async apply(prepared: PreparedPolicyTemplateInstallation) {
    const { preview, targets } = prepared;
    let observed = await this.ports.journal.observe();
    if (observed.record) {
      if (observed.record.transactionId !== preview.transactionId || observed.record.planDigest !== preview.planDigest) {
        throw new InstallationPublicationError('INSTALLATION_PUBLICATION_CONFLICT');
      }
      if (observed.record.resources.length !== targets.length || targets.some(target => !observed.record!.resources.some(resource =>
        resource.resource === target.resource && resource.path === target.path && resource.targetDigest === target.digest))) throw new InstallationPublicationError('INSTALLATION_PUBLICATION_CONFLICT');
    } else {
      const preimages = new Map<PolicyTemplateResource, string | null>();
      for (const target of targets) {
        const preimage = await this.ports.inspectPreimage(target);
        if (preimage !== null && preimage !== target.digest) throw new InstallationPublicationError('INSTALLATION_PUBLICATION_CONFLICT');
        preimages.set(target.resource, preimage);
      }
      const now = this.ports.now(), identityAtOpen = await this.ports.installationIdentityAtOpen?.();
      const payload: BootstrapJournalPayload = { schemaVersion: 2, transactionId: preview.transactionId, planDigest: preview.planDigest,
        // No separate "profile" concept here (unlike the heavy flow): one deterministic plan, so both journal digests are the same value.
        profileDigest: preview.planDigest, phase: 'pending', createdAtMs: now, updatedAtMs: now, blockers: ['POLICY_TEMPLATE_NOT_APPLIED'],
        resources: targets.map(target => ({ resource: target.resource, path: target.path, preimageDigest: preimages.get(target.resource)!,
          targetDigest: target.digest, state: 'pending' as const })),
        // Owner C: a fresh installation (no policy before) records its final steps as pending; registration only with a reserved identity.
        recovery: immutableJsonObjectSchema.parse({ ...(identityAtOpen ? { schemaVersion: 3, installationIdentity: identityAtOpen, steps: preimages.get('policy') === null
          ? { secretStore: 'pending', ...(identityAtOpen.state === 'absent' ? { registration: 'pending' } : {}) } : {} } : { schemaVersion: 1 }), scopeId: preview.scopeId, principal: preview.principal, template: preview.template, ...(preview.systemRows ? { systemRows: preview.systemRows } : {}), ...(targets.length > 2 ? { firstSessionTargets: targets.filter(target => target.resource !== 'policy' && target.resource !== 'bindings') } : {}) }) };
      observed = await this.ports.journal.write(observed, payload);
    }
    if (!observed.record) throw new InstallationPublicationError('INSTALLATION_PUBLICATION_CHANGED');
    if (observed.record.phase === 'committed') {
      for (const target of targets) await this.ports.verify(target, preview.transactionId);
      await this.ports.bindProject?.(observed.record, true);
      return this.result(preview, 'replayed');
    }
    for (const target of targets) {
      await this.ports.publish(target, preview.transactionId);
      await this.ports.verify(target, preview.transactionId);
      const { checksum: ignored, ...current } = observed.record!; void ignored;
      observed = await this.ports.journal.write(observed, { ...current, updatedAtMs: Math.max(current.updatedAtMs, this.ports.now()),
        resources: current.resources.map(resource => resource.resource === target.resource ? { ...resource, state: 'published' as const } : resource) });
    }
    // A second, whole-set re-verify right before commit (same as the heavy install's publication path): the
    // per-target verify above only confirms that one target immediately after its own publish, not that it is
    // still correct once every target has finished.
    for (const target of targets) await this.ports.verify(target, preview.transactionId);
    await this.ports.bindProject?.(observed.record!, false); // committed means the project binding is durable
    const { checksum: ignored, ...current } = observed.record!; void ignored;
    await this.ports.journal.write(observed, { ...current, phase: 'committed', blockers: [], updatedAtMs: Math.max(current.updatedAtMs, this.ports.now()) });
    return this.result(preview, 'installed');
  }
  private result(preview: PolicyTemplatePreview, status: 'installed' | 'replayed') {
    return Object.freeze({ schemaVersion: 1 as const, status, transactionId: preview.transactionId, planDigest: preview.planDigest,
      template: preview.template, scopeId: preview.scopeId, paths: preview.paths });
  }
}

/** A committed system-row write anchors the installer lineage; every later edge must be contiguous.
 * Return the exact serialization digests the authority writer published. This never applies a grant.
 * Callers verify these bytes while holding the authority writer's lock, against its current snapshot. */


/** The single conditional writer of policy.json/bindings.json (structurally the policy unit's `AuthorityDocumentStore`; archived, keyed). */
export type PolicyTemplateDocumentWriter = Pick<AuthorityDocumentStore, 'updateAuthority'>;
type Person = { readonly issuer: string; readonly subject: string };
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export interface PolicyTemplateUpgradeResult {
  readonly schemaVersion: 1;
  /** `preview`: would add `rules`; `upgraded`: written now; `current`: nothing to add; `unavailable`: not upgradable here (`reason`);
   * `conflict`: the policy moved since the previewed revision (`expect`). */
  readonly status: 'preview' | 'upgraded' | 'current' | 'unavailable' | 'conflict';
  /** `not-first-run`: no template read rule (a hand-built policy: name its person with `person`); `not-this-person`: the template's read rule does
   * not name the person; `person-not-named`: the named person is on no explicit allow rule of this scope; `invalid`: unreadable policy or person. */
  readonly reason: 'not-first-run' | 'not-this-person' | 'person-not-named' | 'not-owner' | 'invalid' | 'revision-changed' | 'service-identity-changed' | 'service-identity-unbound' | null;
  readonly template: { readonly id: string; readonly to: number };
  /** The person the added rules name (the OS identity, or the explicitly named `person`). */
  readonly scopeId: string; readonly principal: Person;
  /** The explicitly named person (`--person`), repeated in the next command; null when the OS identity was used. */
  readonly person: Person | null;
  /** Which plan applies: the first-run template's read rule (`first-run`) or a hand-built policy's named person (`named-person`); null when refused early. */
  readonly basis: 'first-run' | 'named-person' | null;
  /** Whether the policy read is exactly an older or the current first-run template of this scope and person (the only path to v12's owner rules). */
  readonly exact: boolean;
  /** On a `not-first-run`/`person-not-named` refusal: the people this policy already names on an allow rule of the scope (a display hint, capped). */
  readonly people: readonly Person[];
  /** The policy revision read (preview: pass it back as `--expect`); after an upgrade, the new one. */
  readonly revision: string | null;
  /** The current template rules this upgrade adds (nothing is replaced or removed). */
  readonly rules: readonly unknown[];
  /** Effective grants for describing a partial execution upgrade, never additional changes. */
  readonly executionContext?: readonly unknown[];
  /** Validated scopes from the template planner, never copied from candidate rules. */ readonly executionScopes?: readonly string[];
  /** Rule ids the upgrade would add that already exist with other content: kept as they are, shown for the person to review. */
  readonly conflicts: readonly string[]; readonly covered?: readonly import('#domain/index.js').FirstRunProposalCover[];
  /** Hand-added `agent-tool` rules naming MCP wire names (`mcp__…`): kept, but since T3 an MCP call is decided on `mcp-server`, not on them. */
  readonly wireRules: readonly string[];
  readonly systemRows?: import('#engine/core/system-policy-rows/index.js').SystemPolicyRowsPlan;
  /** Transient publication progress; never persisted as policy or provenance. */
  readonly publications?: readonly number[]; readonly publicationsAtomic?: false; readonly baselineRevision?: string;
  readonly executionStatus?: 'added' | 'not-added' | 'unknown'; readonly publicationStatus?: 'unknown'; readonly publicationKey?: string;
}
const revisionOf = (value: unknown) => typeof (value as { revision?: unknown } | null)?.revision === 'string' ? (value as { revision: string }).revision : null;
/** The add-only plan's names (the `--upgrade` path below and setup's anchored read share one construction). */
const additionNames = (person: Person, scopeId: string, toolNames: FirstRunToolNames, serviceId?: string) => ({ person, scopeId, ...toolNames, ...optionalField('serviceId', serviceId) });
/** Setup's read of an installed first-run policy whose revision a governed edit rewrote (the U4E carrier's PRE-9 full-auto grant): the
 * `first-run-read-tools` anchor naming this person keeps it installed, and the same add-only plan `--upgrade` applies decides current vs
 * upgradable. Read-only and grants nothing; no anchor, another person or an unreadable document is `null` (setup: hand-built). */
export async function inspectAnchoredFirstRunPolicy(source: PolicyTemplateSource, input: { readonly scopeId: string; readonly person: Person;
  readonly toolNames: FirstRunToolNames }): Promise<'current' | 'upgradable' | null> {
  try {
    const additions = firstRunTemplateAdditions(await source.load(), additionNames({ issuer: identitySchema.parse(input.person.issuer),
      subject: identitySchema.parse(input.person.subject) }, identitySchema.parse(input.scopeId), input.toolNames));
    if (additions.status === 'plan' && additions.rules.every(rule => (FIRST_RUN_CURRENT_UPGRADE_RULE_IDS as readonly string[]).includes(rule.id))) return 'current';
    return additions.status === 'current' ? 'current' : additions.status === 'plan' ? 'upgradable' : null;
  } catch { return null; }
}
/**
 * The first-run older-template → current migration (owner 2026-10-07; `deckent init policy --scope <id> --upgrade --preview|--apply [--expect <revision>]
 * [--person <issuer>/<subject>]`), under the template installation's authority: the local person the first-run rules name, who could install the
 * current template on a fresh installation today. An untouched v4–v12 template becomes exactly the current one (v12 adds the owner's scope inspect and
 * service shutdown, owner 2026-10-16; v13 the seven A48-D3 rules); edited and hand-built policies take the add-only plan below, which (owner 2026-10-16 option A) includes the two v12 rules for the named person. It adds every current template rule that person does not hold yet (`firstRunTemplateAdditions`: MCP server authority, the MCP
 * call operation, the proposal tool, the `policy.administer` operation and approval decisions — K1 option A) and keeps everything else:
 * hand-added rules, edited first-run rules, modes and bindings; a rule id that exists with other content is kept and named as a conflict. An
 * untouched v4–v10 template becomes exactly the v11 template. A hand-built policy (no template read rule; POLICY-UPGRADE-HANDBUILT, lead 2026-10-08)
 * takes the same additions only for a person the file owner names explicitly (`person`), who must already be named on an allow rule of this
 * scope (`namedPersonPolicyAdditions`); without `person` the refusal lists the people the policy names. On a template policy `person` replaces
 * the OS identity and the template's read rule must name it. The write goes through the authority documents' one conditional, archived writer
 * (the archive holds the documents before and after: the backup and the way back) on exactly the revision read; a second run is `current`.
 * `apply: false` reads only.
 */
export async function upgradePolicyTemplate(writer: PolicyTemplateDocumentWriter & Pick<AuthorityDocumentStore, 'lookupAuthority'>, input: { readonly scopeId: string;
  readonly principal: Person; readonly toolNames: FirstRunToolNames; readonly apply: boolean; readonly expect?: string;
  /** v12: the runtime service id the exact template's shutdown rule names (the configured `service.identity` of this scope, else the default). */
  readonly serviceId?: string;
  readonly guard?: ConfigLockGuard;
  /** Setup's baseline update excludes the separate optional permission. Not a stored or CLI flag. */
  readonly baselineOnly?: boolean;
  /** Whether the caller owns the installation's authority documents (the files' owner uid is the caller's): only the owner may write here. */
  readonly owner: boolean;
  /** The explicitly named person (`--person`): required for a hand-built policy; on a template policy it must be the person the template names. */
  readonly person?: Person;
  /** At most this many named people in a refusal hint (display only; the policy may name more): the installation's inspection page size. */
  readonly systemRows?: { readonly data: import('#engine/core/system-policy-rows/index.js').SystemPolicyRows; readonly history: readonly AuthorityRevision[]; readonly lookup: AuthorityDocumentStore['lookupAuthority'] };
  readonly peopleLimit: number; readonly audit: (event: AuditEvent) => void; readonly now: () => number }): Promise<PolicyTemplateUpgradeResult> {
  const scopeId = identitySchema.parse(input.scopeId);
  const named = input.person === undefined ? null : { issuer: identitySchema.safeParse(input.person.issuer), subject: identitySchema.safeParse(input.person.subject) };
  const person = named === null ? null : named.issuer.success && named.subject.success ? { issuer: named.issuer.data, subject: named.subject.data } : undefined;
  const principal = person ?? { issuer: identitySchema.parse(input.principal.issuer), subject: identitySchema.parse(input.principal.subject) };
  const template = { scopeId, principal, ...input.toolNames, ...(input.serviceId === undefined ? {} : { serviceId: input.serviceId }) };
  const names = additionNames(principal, scopeId, input.toolNames, input.serviceId);
  const result = (status: PolicyTemplateUpgradeResult['status'], extra: Partial<PolicyTemplateUpgradeResult> = {}): PolicyTemplateUpgradeResult => Object.freeze({ schemaVersion: 1,
    status, reason: null, template: Object.freeze({ id: FIRST_RUN_POLICY_TEMPLATE_ID, to: FIRST_RUN_POLICY_TEMPLATE_VERSION }), scopeId, principal, person: person ?? null, basis: null,
    exact: false, people: [], revision: null, rules: [], conflicts: [], wireRules: [], ...extra });
  type Planned = { readonly result: PolicyTemplateUpgradeResult; readonly next: unknown | null };
  const nextWith = (current: unknown, revision: string | null, rules: readonly unknown[]) => {
    const body = { ...(current as Record<string, unknown>), grants: [...(current as { grants: readonly unknown[] }).grants, ...rules] };
    return { ...body, revision: `a-${digestOf(`policy-template-upgrade:1\0${revision ?? ''}\0${JSON.stringify({ ...body, revision: undefined })}`).slice(0, 40)}` };
  };
  const templatePlan = (current: unknown, bindings: unknown, execution = false): Planned => {
    const revision = revisionOf(current);
    if (!execution && input.expect !== undefined && input.expect !== revision) return { result: result('conflict', { reason: 'revision-changed', revision }), next: null };
    const wireRules = ((current as { grants?: { id: string; resource?: { kind?: string; ids?: unknown } }[] } | null)?.grants ?? [])
      .filter(grant => grant.resource?.kind === 'agent-tool' && Array.isArray(grant.resource.ids) && grant.resource.ids.some(id => typeof id === 'string' && id.startsWith('mcp__')))
      .map(grant => grant.id);
    // An untouched older template becomes exactly the current one (doctor names its version).
    const exact = upgradeFirstRunPolicy(current, template);
    if (!execution && exact.status === 'upgrade') {
      const rules = (exact.policy.schemaVersion === 2 ? exact.policy.grants : []).filter(rule => !((current as { grants: { id: string }[] }).grants.some(held => JSON.stringify(held) === JSON.stringify(rule))));
      return { result: result('preview', { basis: 'first-run', exact: true, revision, rules, executionScopes: [scopeId], wireRules }), next: exact.policy };
    }
    if (!execution && exact.status === 'current') return { result: result('current', { basis: 'first-run', exact: true, revision, wireRules }), next: null };
    const aiGrants = proposalCoverageGrants(current, bindings, principal), selected = (rules: readonly import('#domain/index.js').PolicyGrant[]) => execution ? rules : rules.filter(rule => !(FIRST_RUN_CURRENT_UPGRADE_RULE_IDS as readonly string[]).includes(rule.id));
    const additions = firstRunTemplateAdditions(current, { ...names, aiGrants, ...(execution ? { only: 'ai-execution' as const } : {}) }); // alpha.64: role grants too
    if (additions.status === 'unavailable' && additions.reason === 'not-first-run') {
      // A hand-built policy: only for an explicitly named person (never the OS identity implicitly); refusals carry the people it names.
      const people = policyNamedPeople(current, scopeId, input.peopleLimit);
      if (person === null) return { result: result('unavailable', { reason: 'not-first-run', revision, people }), next: null };
      const mine = namedPersonPolicyAdditions(current, { ...names, scopeId, aiGrants, ...(execution ? { only: 'ai-execution' as const } : {}) });
      if (mine.status === 'unavailable') return { result: result('unavailable', { reason: mine.reason, revision, people }), next: null };
      if (mine.status === 'current' || selected(mine.rules).length === 0) return { result: result('current', { basis: 'named-person', revision, conflicts: mine.conflicts, ...( mine.covered ? { covered: mine.covered } : {}), wireRules }), next: null };
      return { result: result('preview', { basis: 'named-person', revision, rules: selected(mine.rules), executionContext: aiGrants, executionScopes: mine.executionScopes, conflicts: mine.conflicts, ...( mine.covered ? { covered: mine.covered } : {}), wireRules }), next: nextWith(current, revision, selected(mine.rules)) };
    }
    if (additions.status === 'unavailable') return { result: result('unavailable', { reason: additions.reason, revision }), next: null };
    if (additions.status === 'current' || selected(additions.rules).length === 0) return { result: result('current', { basis: 'first-run', revision, conflicts: additions.conflicts, ...( additions.covered ? { covered: additions.covered } : {}), wireRules }), next: null };
    return { result: result('preview', { basis: 'first-run', revision, rules: selected(additions.rules), executionContext: aiGrants, executionScopes: additions.executionScopes, conflicts: additions.conflicts, ...( additions.covered ? { covered: additions.covered } : {}), wireRules }), next: nextWith(current, revision, selected(additions.rules)) };
  };
  const plan = (snapshot: { policy: unknown; bindings: unknown }) => {
    const base = templatePlan(snapshot.policy, snapshot.bindings), pack = input.systemRows;
    if (!pack || !base.result.basis || !['preview', 'current'].includes(base.result.status)) return { ...base, bindings: null, dataKey: null };
    const key = bindSystemPolicyRows(pack.data, { scopeId, person: principal }).key;
    if (pack.history.some(entry => entry.key === key)) return { ...base, bindings: null, dataKey: null };
    const rows = planSystemPolicyRows({ data: pack.data, target: { scopeId, person: principal },
      snapshot: { policy: base.next ?? snapshot.policy, bindings: snapshot.bindings }, history: pack.history, action: 'apply' });
    if (!['preview', 'current'].includes(rows.status)) return { result: { ...base.result, status: rows.status === 'conflict' ? 'conflict' as const : 'unavailable' as const,
      reason: 'invalid' as const, systemRows: rows }, next: null, bindings: null, dataKey: null };
    const next = rows.next ?? { policy: base.next ?? snapshot.policy, bindings: snapshot.bindings };
    // Even a data-only revision with no new grants gets its own archived, audited publication key.
    const policy = rows.next ? next.policy : { ...policyFileSchema.parse(next.policy), revision: `a-${digestOf(`${key}\0${canonical(next.policy)}`).slice(0, 40)}` };
    return { result: { ...base.result, status: 'preview' as const, systemRows: rows }, next: policy, bindings: next.bindings, dataKey: key };
  };
  // Security (lead 2026-10-07): this path writes outside the governed chain, so only the installation's owner may use it; anyone else is sent to
  // `deckent policy upgrade --template current` (policy.administer@1, card, audit, I2). Fail closed before anything is read.
  if (!input.owner) return result('unavailable', { reason: 'not-owner' });
  // An unusable named person (control characters, too long) is refused as such, before anything is read.
  if (person === undefined) return result('unavailable', { reason: 'invalid' });
  // Read first (no write), then write on exactly that revision under a key of this very change (a crash is looked up, never re-applied blindly).
  const first = await writer.updateAuthority(snapshot => ({ write: null, result: { snapshot, planned: plan(snapshot), revision: revisionOf(snapshot.policy) } }));
  if (input.systemRows && first.planned.dataKey) {
    const held = await input.systemRows.lookup(first.planned.dataKey);
    if (held === null || held.status === 'applied') return result('unavailable', { reason: 'invalid' });
  }
  if (!['preview', 'current'].includes(first.planned.result.status)) return first.planned.result;
  const baseline = first.planned;
  const afterBaseline = { policy: policyFileSchema.parse(baseline.next ?? first.snapshot.policy), bindings: baseline.bindings ?? first.snapshot.bindings };
  const executionPlan = (snapshot: { policy: unknown; bindings: unknown }) => ({ ...templatePlan(snapshot.policy, snapshot.bindings, true), bindings: null, dataKey: null });
  const execution = input.baselineOnly ? null : executionPlan(afterBaseline);
  const publications = [...(baseline.next ? [FIRST_RUN_POLICY_TEMPLATE_VERSION] : []), ...(execution?.next ? [FIRST_RUN_CURRENT_UPGRADE_VERSION] : [])];
  const combined = { ...baseline.result, status: publications.length ? 'preview' as const : 'current' as const,
    rules: [...baseline.result.rules, ...(execution?.result.rules ?? [])], publications, publicationsAtomic: false as const,
    ...optionalField('executionContext', execution?.result.executionContext), ...optionalField('executionScopes', execution?.result.executionScopes),
    conflicts: [...new Set([...baseline.result.conflicts, ...(execution?.result.conflicts ?? [])])],
    ...optionalField('covered', execution?.result.covered ?? baseline.result.covered) };
  if (!input.apply || !publications.length) return combined;
  const publish = async (planned: typeof baseline, before: typeof first.snapshot, version: number) => {
    const revision = revisionOf(before.policy), nextBindings = planned.bindings ?? before.bindings;
    const key = planned.dataKey ?? policyTemplateUpgradeKey(version, digestOf(`${revision ?? ''}\0${canonical(planned.next as object)}`));
    const expected = resolvePolicyBindings(planned.next, nextBindings).revision;
    const upgraded = { ...planned.result, status: 'upgraded' as const, revision: revisionOf(planned.next), publicationKey: key };
    const unknown = { ...planned.result, status: 'unavailable' as const, reason: 'invalid' as const, publicationStatus: 'unknown' as const, publicationKey: key };
    const lookup = () => writer.lookupAuthority(key).catch(() => null);
    const reconcile = (held: Awaited<ReturnType<typeof lookup>>) => held?.status === 'applied' && held.version === expected ? upgraded : unknown;
    // Reconcile this exact identity before any resend; an uncertain record never authorises another write.
    const held = await lookup();
    if (held?.status !== 'absent') return reconcile(held);
    let outcome: PolicyTemplateUpgradeResult;
    try {
      outcome = await writer.updateAuthority(snapshot => {
        // Bind both documents, including bindings-only foreign writes; never widen by replanning between publications.
        if (canonical(snapshot) !== canonical(before)) return { write: null, result: result('conflict', { reason: 'revision-changed', revision: revisionOf(snapshot.policy) }) };
        const beforePublish = () => {
          input.audit(installerAuthorityChangeEvent({ scopeId, caller: input.principal, person: principal, basis: planned.result.basis!,
            template: { id: FIRST_RUN_POLICY_TEMPLATE_ID, version }, commandId: key, inputDigest: digestOf(canonical(planned.next as object)),
            before: revision!, after: revisionOf(planned.next)!, grantsAdded: planned.result.rules.length, atMs: input.now(),
            policyDigestBefore: governedPolicyDigest(snapshot.policy, snapshot.bindings), policyDigest: governedPolicyDigest(planned.next, nextBindings) }));
          if (planned.dataKey && input.systemRows) input.audit(systemPolicyRowsPublicationEvent(input.systemRows.data, { scopeId, person: principal }, snapshot,
            { policy: planned.next, bindings: nextBindings }, input.principal, key, input.now()));
        };
        return { write: { policy: planned.next, bindings: planned.bindings, order: 'policy-first', beforePublish, ...optionalField('assertHeld', input.guard?.assertHeld) }, result: upgraded };
      }, key);
    } catch (error) {
      const settled = await lookup();
      if (settled?.status !== 'absent') return reconcile(settled);
      if (version !== FIRST_RUN_CURRENT_UPGRADE_VERSION) throw error;
      return { ...planned.result, status: 'unavailable' as const, reason: 'invalid' as const, publicationKey: key };
    }
    // A proven refusal returned before any write stands. Writer success still needs the keyed receipt.
    return outcome.status === 'upgraded' ? reconcile(await lookup()) : outcome;
  };
  const updated = baseline.next ? await publish(baseline, first.snapshot, FIRST_RUN_POLICY_TEMPLATE_VERSION) : baseline.result;
  if (!['upgraded', 'current'].includes(updated.status)) return updated;
  if (!execution?.next) return { ...combined, status: 'upgraded', revision: updated.revision };
  const progress = updated.status === 'upgraded' ? { baselineRevision: updated.revision! } : {};
  const added = await publish(execution, afterBaseline, FIRST_RUN_CURRENT_UPGRADE_VERSION);
  return added.status === 'upgraded' ? { ...combined, ...progress, status: 'upgraded', revision: added.revision, executionStatus: 'added', ...optionalField('publicationKey', added.publicationKey) }
    : { ...added, ...progress, publications, publicationsAtomic: false, executionStatus: added.publicationStatus === 'unknown' ? 'unknown' : 'not-added' };

}

/** The `--expect` token the installer preview prints (POLICY-V12, Astra 2596): the policy revision and the runtime service identity the plan names,
 * `<revision>~<12 hex>`, so an apply on another identity is refused instead of granting a stale service id. */
const serviceToken = (identity: ServiceIdentity, rows?: import('#engine/core/system-policy-rows/index.js').SystemPolicyRows) => digestOf(`deckent.first-run-service.v1\0${identity.scopeId}\0${identity.serviceId}${rows ? `\0${canonical(rows)}` : ''}`).slice(0, 12);
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export type InstalledPolicyTemplateUpgrade = PolicyTemplateUpgradeResult & { readonly expect: string | null; readonly serviceIdentity: FirstRunServiceIdentityResult };
/**
 * `deckent init policy --upgrade` end to end (owner 2026-10-16 v12 + option A): the service identity is read once and the plan names it; the apply
 * refuses a token naming another identity (`service-identity-unbound` without one), refuses an identity that changed since that read (typed
 * `conflict` / `service-identity-changed`, re-preview), writes a missing identity before the policy (it grants nothing), and then holds every
 * configuration layer's write lock from a last identity read to the policy publication (Astra 2598): the published stop rule names the identity
 * that is configured at publication, or nothing is published.
 */
export async function upgradeInstalledPolicyTemplate(writer: PolicyTemplateDocumentWriter & Pick<AuthorityDocumentStore, 'lookupAuthority'>, port: FirstRunServiceIdentityPort, input: Omit<Parameters<typeof upgradePolicyTemplate>[1], 'serviceId' | 'audit'> & {
  readonly openAudit: () => Promise<{ record(event: AuditEvent): void; close(): void }> }): Promise<InstalledPolicyTemplateUpgrade> {
  const seen = (await port.read()).identity, target = firstRunServiceIdentity(input.scopeId, seen);
  const split = input.expect === undefined ? null : /^(.*)~([a-f0-9]{12})$/u.exec(input.expect);
  const { openAudit, expect: _expect, ...rest } = input; void _expect;
  const base = { ...rest, serviceId: target.serviceId, ...(input.expect === undefined ? {} : { expect: split ? split[1]! : input.expect }) };
  const done = (result: PolicyTemplateUpgradeResult, serviceIdentity: FirstRunServiceIdentityResult): InstalledPolicyTemplateUpgrade => Object.freeze({ ...result,
    expect: result.revision === null ? null : `${result.revision}~${serviceToken(target, input.systemRows?.data)}`, serviceIdentity });
  const preview = await upgradePolicyTemplate(writer, { ...base, apply: false, audit: () => { throw new Error('INSTALLER_PREVIEW_WRITE'); } });
  const refused = (reason: 'service-identity-changed' | 'service-identity-unbound', identity: FirstRunServiceIdentityResult) =>
    done({ ...preview, status: 'conflict', reason, rules: [], conflicts: [] }, identity);
  if (!preview.basis) return done(preview, SKIPPED_SERVICE_IDENTITY);
  if (input.apply && input.expect !== undefined && !split) return refused('service-identity-unbound', SKIPPED_SERVICE_IDENTITY);
  if (split && split[2] !== serviceToken(target, input.systemRows?.data)) return refused('service-identity-changed', SKIPPED_SERVICE_IDENTITY);
  const named = await settleFirstRunServiceIdentity(port, target, input.apply, seen);
  if (named.status === 'changed') return refused('service-identity-changed', named);
  if (!input.apply || preview.status !== 'preview') return done(preview, named);
  const settled = named.status === 'written' ? target : seen;
  return port.hold(async guard => {
    if (!sameIdentity((await port.read()).identity, settled)) return refused('service-identity-changed', named);
    await guard.assertHeld();
    const audit = await openAudit();
    try { return done(await upgradePolicyTemplate(writer, { ...base, guard, apply: true, audit: event => { guard.signal.throwIfAborted(); audit.record(event); } }), named); } finally { audit.close(); }
  });
}

/** B1 data revision is independent of template v18. Explicit init/upgrade callers share the one archived planner/writer. */
export { /** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ reconcileSystemPolicyRows as installSystemPolicyRows, /** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ reconcileSystemPolicyRows as upgradeSystemPolicyRows } from '#engine/core/system-policy-rows/index.js';
