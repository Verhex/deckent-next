import { assertWorkerConsentChange } from './worker-consent.js';
import { capabilityProfileChange, assertCatalogProfileBindings } from './model-profiles.js';
import { clientCommandIdSchema } from '#domain/index.js';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { AUDIT_EVENT_SCHEMA_VERSION, CONFIG_CHANGE_DISPLAY_MAX, encodeCommandProjection, identitySchema, isAiPrincipal, protectedConfigKey, verifiedPrincipalSchema, type AuditEvent } from '#domain/index.js';
import { AGENT_ENVIRONMENT_KEY, agentEnvironmentFloor, configIdentityOf, isAgentEnvironmentIndex, isCodedError, digestText, serializeJsonDocument, sha256, ErrorRegistry } from '#platform/index.js';
import { ConfigApplicationError, type ConfigApprovalPort, type ConfigAuthorityPort, type ConfigChangeOutcome, type ConfigChangeSubject, type ConfigDocumentPort, type ConfigEntryDisplay,
  type ConfigSnapshot, type ConfigWriteInput, type ConfigWritePermission } from './contract.js';
import { allConfigKeys, isDerivedConfigPath, atConfigPath, configDisplayText, configFieldView, configPath, definitionFor } from './registry.js';
import { configLayersOf, planConfigChange, validateConfigLayers } from './planner.js';
/** One configuration application contract shared by every surface; no filesystem or policy document ownership here. */
export class ConfigApplication {
  constructor(private readonly documents: ConfigDocumentPort, private readonly authority: ConfigAuthorityPort) {}
  async inspect(input: { readonly keyPath?: string; readonly layer?: 'project' | 'global'; readonly include?: readonly string[] } = {}) {
    const snapshot = await this.documents.snapshot(input.layer ?? 'project');
    const keys = input.keyPath === undefined ? allConfigKeys(snapshot) : [input.keyPath];
    const fields = keys.map(key => configFieldView(snapshot, key));
    for (const key of input.include ?? []) {
      if (fields.some(field => field.key === key)) continue;
      try { fields.push(configFieldView(snapshot, key)); } catch { /* Uninstalled optional section. */ }
    }
    return { schemaVersion: 1 as const, digest: snapshot.digest, layer: snapshot.layer, fields };
  }
  async explain(input: { readonly keyPath: string }) { return (await this.explainMany({ keys: [input.keyPath] }))[0]!; }
  async explainMany(input: { readonly keys: readonly string[] }) {
    const snapshot = await this.documents.snapshot('project');
    return input.keys.map(key => configFieldView(snapshot, key));
  }
  /** Authored value and its CAS digest from one snapshot; used by record editors, never a write. */
  async inspectValue(input: { readonly keyPath: string; readonly layer: 'project' | 'global' }) {
    definitionFor(input.keyPath);
    const snapshot = await this.documents.snapshot(input.layer), path = configPath(input.keyPath);
    if (path[0] === 'secrets' || configFieldView(snapshot, input.keyPath).redacted) throw new ConfigApplicationError('CONFIG_SECRET_SECTION_REFUSED');
    const value = atConfigPath(snapshot.document, path), effective = atConfigPath(snapshot.effective, path);
    if (JSON.stringify(value ?? null) !== configDisplayText(snapshot, input.keyPath, value, Number.MAX_SAFE_INTEGER)
      || JSON.stringify(effective ?? null) !== configDisplayText(snapshot, input.keyPath, effective, Number.MAX_SAFE_INTEGER)) throw new ConfigApplicationError('CONFIG_SECRET_SECTION_REFUSED');
    return { digest: snapshot.digest, value: structuredClone(value), effective: structuredClone(effective) };
  }
  /** Read-only governed preview. Uses the same planner, layer validation and policy as submit; grants no write authority. */
  async preview(action: 'set' | 'unset', asked: ConfigWriteInput) {
    this.admitInput(asked); const input = (await this.addressed([asked])).inputs[0]!;
    if (this.authority.approvals) await this.authority.approvals.evaluate(input); else await this.authority.authorize(input);
    const snapshot = await this.documents.snapshot(input.layer ?? 'project');
    if (input.expect !== undefined && input.expect !== snapshot.digest) throw new ConfigApplicationError('CONFIG_CONCURRENT_REVISION_HOLD');
    const document = planConfigChange(snapshot.document, input.keyPath, input.value, action === 'unset');
    await this.check(input, snapshot, document);
    return { digest: snapshot.digest, before: configDisplayText(snapshot, input.keyPath, atConfigPath(snapshot.document, configPath(input.keyPath)), Number.MAX_SAFE_INTEGER),
      after: configDisplayText(snapshot, input.keyPath, atConfigPath(document, configPath(input.keyPath)), Number.MAX_SAFE_INTEGER) };
  }
  async validate() { validateConfigLayers(await this.documents.snapshot('project')); return { valid: true as const }; }
  /**
   * T3 L4 `/config` locks: what the principal's current policy says of a write of each key on each layer — one policy read for all of them
   * when the approval port can batch. A display read only: nothing is written, planned or admitted, and every `submit` decides again.
   * `secrets.*` is `refused` (no write reaches it); without an approval port there is no decision to read (null).
   */
  async permissions(input: { readonly principal: ConfigWriteInput['principal']; readonly scopeId: string; readonly keys: readonly string[];
    readonly layers: readonly ('project' | 'global')[] }): Promise<readonly ConfigWritePermission[] | null> {
    const approvals = this.authority.approvals;
    if (!approvals) return null;
    const pairs = input.keys.flatMap(keyPath => input.layers.map(layer => ({ keyPath, layer })));
    const asked = pairs.filter(pair => configPath(pair.keyPath)[0] !== 'secrets' && !isDerivedConfigPath(pair.keyPath));
    // One shared file (measured only when the project layer is asked): a project write is decided as an installation write, and an AI actor's is
    // refused there, as `submit` refuses it.
    const shared = input.layers.includes('project') && await this.documents.writeLayer?.('project') === 'global', denied = shared && isAiPrincipal(input.principal);
    const evaluated = asked.filter(pair => !(denied && pair.layer === 'project'));
    const writes = evaluated.map(pair => ({ keyPath: pair.keyPath, layer: shared && pair.layer === 'project' ? 'global' as const : pair.layer, principal: input.principal, scopeId: input.scopeId, commandId: randomUUID() }));
    const decided = approvals.evaluateMany ? await approvals.evaluateMany(writes) : await Promise.all(writes.map(write => approvals.evaluate(write)
      .then(value => ({ decision: value.decision, ruleId: value.ruleId }), (error: unknown) => {
        if (isCodedError(error, 'POLICY_DENIED')) return { decision: 'deny' as const, ruleId: null };
        throw error;
      })));
    const byPair = new Map([...asked.map(pair => [`${pair.layer}:${pair.keyPath}`, { decision: 'deny' as const, ruleId: null }] as const),
      ...evaluated.map((pair, index) => [`${pair.layer}:${pair.keyPath}`, decided[index]!] as const)]);
    return pairs.map(pair => {
      const found = byPair.get(`${pair.layer}:${pair.keyPath}`);
      return Object.freeze({ keyPath: pair.keyPath, layer: pair.layer, decision: found?.decision ?? 'refused', ruleId: found?.ruleId ?? null });
    });
  }
  /** Allow-only write (unchanged contract): a policy `require-approval` is `POLICY_APPROVAL_UNSUPPORTED`. */
  async set(input: ConfigWriteInput) { return this.change(input, false); }
  async unset(input: ConfigWriteInput) { return this.change(input, true); }
  /**
   * The approval-aware write of every human surface (T3 L2 CONFIG-APPROVAL, Jev 9181d2be). `allow`: the same write as `set`/`unset`.
   * `require-approval`: the value is planned and validated, then a `config-change` approval for exactly this command, layer, key, value and
   * previewed layer digest is opened (or found) and reported pending — nothing is written. The same command submitted again after an `allow`
   * applies once, under the layer lock, only if the layer digest is still the previewed one (else `CONFIG_APPROVAL_STALE`: preview again) and
   * the current policy still permits it; the write is audited like every config write. Deny and expiry are the broker's typed refusals.
   * A protected root first needs the person's terminal witness (`authority.witness`). `set`/`unset` stay the installer's and the toolchain
   * refresh's derived writes (no person-chosen key or value); a composition writer of a person's choice asks the same witness itself.
   */
  async submit(action: 'set' | 'unset', input: ConfigWriteInput): Promise<ConfigChangeOutcome> { return this.submitChanges(action, [input]); }
  /** A proposal always needs the person's exact config-change decision, even under an existing allow (owner S5/S6). */
  async propose(input: ConfigWriteInput): Promise<ConfigChangeOutcome> { return this.submitChanges('set', [input], true); }
  /** Trusted connect composition only: a capability-only declaration and its exact scoped profile share one governed publish. */
  async submitCatalogCapabilities(asked: ConfigWriteInput, target: Parameters<typeof capabilityProfileChange>[2]): Promise<ConfigChangeOutcome> {
    this.admitInput(asked); const decided = await this.addressed([asked]), input = decided.inputs[0]!;
    if (this.authority.approvals) await this.authority.approvals.evaluate(input); else await this.authority.authorize(input);
    const snapshot = await this.documents.snapshot(input.layer ?? 'project');
    if (input.expect !== undefined && input.expect !== snapshot.digest) throw new ConfigApplicationError('CONFIG_CONCURRENT_REVISION_HOLD');
    // Both fields carry this one layer decision into the write (checked again under its lock), never a second observation.
    return this.submitChanges('set', [{ ...input, expect: snapshot.digest }, ...capabilityProfileChange(snapshot, input, target)], false, decided.shared);
  }
  private async submitChanges(action: 'set' | 'unset', asked: readonly ConfigWriteInput[], proposal = false, decidedShared?: boolean): Promise<ConfigChangeOutcome> {
    const unset = action === 'unset', approvals = this.authority.approvals;
    for (const item of asked) { this.admitInput(item); await assertConfigPersonWitness(action, item.keyPath, this.authority.witness); }
    const { inputs, shared } = decidedShared === undefined ? await this.addressed(asked, proposal) : { inputs: asked, shared: decidedShared }, input = inputs[0]!;
    if (!approvals) {
      if (proposal) throw new ConfigApplicationError('CONFIG_APPROVAL_REQUIRED');
      for (const item of inputs) await this.authority.authorize(item);
      return { status: 'applied', result: await this.write(inputs, unset, null, [], false, shared), approvalId: null };
    }
    const decisions = await Promise.all(inputs.map(item => approvals.evaluate(item)));
    if (!proposal && decisions.every(row => row.decision === 'allow')) return { status: 'applied', result: await this.write(inputs, unset, approvals, [], false, shared), approvalId: null };
    const preview = await this.documents.snapshot(input.layer ?? 'project');
    if (movedLayout(input, preview, shared)) throw new ConfigApplicationError('CONFIG_CONCURRENT_REVISION_HOLD'); // before any card is admitted
    for (const item of inputs) if (item.expect !== undefined && item.expect !== preview.digest) throw new ConfigApplicationError('CONFIG_APPROVAL_STALE');
    const document = inputs.reduce((doc, item) => planConfigChange(doc, item.keyPath, item.value, unset), preview.document);
    for (const item of inputs) await this.check(item, preview, document);
    const subjects: (ConfigChangeSubject | null)[] = []; let approvalId: string | null = null;
    for (const item of inputs) {
      const authorization = await approvals.evaluate(item);
      if (!proposal && authorization.decision === 'allow') { subjects.push(null); continue; }
      const subject = configChangeSubject(preview, item, unset, authorization.ruleId ?? 'policy');
      const admission = await approvals.admit(item, subject, authorization, proposal, writtenEntry(preview, item.keyPath, document), decidedLayout(item, shared));
      if ('pending' in admission) return { status: 'approval-pending', commandId: item.commandId, expect: preview.digest, keyPath: item.keyPath, layer: preview.layer, approval: admission.pending };
      subjects.push(subject); approvalId = admission.approved.approvalId;
    }
    return { status: 'applied', result: await this.write(inputs, unset, approvals, subjects, proposal, shared), approvalId };
  }
  /** Layer validation, the person-only subscription profiles and the precondition port, in that order, over one planned document. */
  private async check(input: ConfigWriteInput, snapshot: ConfigSnapshot, document: Record<string, unknown>) {
    const checked = validateConfigLayers(snapshot, document); assertSubscriptionProfilesByPerson(input, snapshot.document, document);
    // One shared file holds the managed package rows as stored: only the package consent writer changes them (the merged view drops them).
    if (snapshot.oneFile && !isDeepStrictEqual(packageRows(snapshot.document), packageRows(document))) throw ErrorRegistry.createError('NATIVE_WORKER_DEPENDENCIES_REFUSED');
    if (configPath(input.keyPath)[0] === 'provider_catalog') assertCatalogProfileBindings(snapshot, document, checked.config);
    await assertWorkerConsentChange(input, snapshot.effective, checked.config, this.authority.witness);
    await this.authority.precondition?.(input, snapshot.effective, checked.config);
  }
  /** Owner decision 2026-11-29: with one proven file for both layers (unproven: a read hold), a project-addressed write is an installation write: decided on
   * the installation resource, validated, approved and audited as `global` (the layer it really writes), never by project-layer rules. One
   * observation decides every field of one atomic write; `shared`: some field was re-addressed. An AI actor's or a proposal's re-addressed write
   * is refused before any card (`POLICY_DENIED`): every caller (preview, set/unset, submit, proposal, catalog) passes here. */
  private async addressed(asked: readonly ConfigWriteInput[], proposal = false): Promise<{ inputs: readonly ConfigWriteInput[]; shared: boolean }> {
    const project = (item: ConfigWriteInput) => (item.layer ?? 'project') === 'project';
    const shared = asked.some(project) && await this.documents.writeLayer?.('project') === 'global';
    if (shared && (proposal || asked.some(item => isAiPrincipal(item.principal)))) throw new ConfigApplicationError('POLICY_DENIED');
    return { inputs: shared ? asked.map(item => project(item) ? { ...item, layer: 'global' as const } : item) : asked, shared };
  }
  private admitInput(input: ConfigWriteInput) {
    clientCommandIdSchema.parse(input.commandId); identitySchema.parse(input.scopeId); verifiedPrincipalSchema.parse(input.principal);
    if (input.layer !== undefined && input.layer !== 'project' && input.layer !== 'global') throw new ConfigApplicationError('CONFIG_LAYER_INVALID');
    if (input.expect !== undefined && input.expect !== null && !/^[a-f0-9]{64}$/.test(input.expect)) throw new ConfigApplicationError('CONFIG_DIGEST_INVALID');
    // Pure admission checks happen before authority/IO; never inspect or log secret values.
    if (configPath(input.keyPath)[0] === 'secrets') throw new ConfigApplicationError('CONFIG_SECRET_SECTION_REFUSED');
    definitionFor(input.keyPath);
  }
  private async change(asked: ConfigWriteInput, unset: boolean) {
    this.admitInput(asked); const { inputs, shared } = await this.addressed([asked]), input = inputs[0]!;
    await this.authority.authorize(input);
    return this.write([input], unset, null, [], false, shared);
  }
  /**
   * The one write under the layer lock. `approved` (a config-change subject whose approval was found allowed): the layer must still be at its
   * previewed digest, and the current policy must still permit the write — an `allow`, or a `require-approval` whose stored allow of this exact
   * change is still within its admission window. Without an approval port the allow-only authorization decides, as before.
   */
  private write(inputs: readonly ConfigWriteInput[], unset: boolean, approvals: ConfigApprovalPort | null, subjects: readonly (ConfigChangeSubject | null)[], proposal = false, shared = false) {
    const input = inputs[0]!;
    return this.documents.publish(input, async snapshot => {
      if (movedLayout(input, snapshot, shared)) throw new ConfigApplicationError('CONFIG_CONCURRENT_REVISION_HOLD');
      if (subjects.some(subject => subject && snapshot.digest !== subject.expectDigest)) throw new ConfigApplicationError('CONFIG_APPROVAL_STALE');
      if (inputs.some(item => item.expect !== undefined && item.expect !== snapshot.digest)) throw new ConfigApplicationError('CONFIG_CONCURRENT_REVISION_HOLD');
      const document = inputs.reduce((doc, item) => planConfigChange(doc, item.keyPath, item.value, unset), snapshot.document);
      for (const item of inputs) await this.check(item, snapshot, document);
      const events: AuditEvent[] = [];
      for (const [index, input] of inputs.entries()) {
        const approved = subjects[index];
        let revision: string, approvalId: string | null = null;
        if (!approvals) revision = await this.authority.authorize(input);
        else {
          const current = await approvals.evaluate(input);
          if (proposal || current.decision === 'require-approval') {
            if (!approved) throw new ConfigApplicationError('CONFIG_APPROVAL_REQUIRED');
            const admission = await approvals.admit(input, approved, current, proposal, writtenEntry(snapshot, input.keyPath, document));
            if (!('approved' in admission)) throw new ConfigApplicationError('CONFIG_APPROVAL_REQUIRED');
            approvalId = admission.approved.approvalId;
          }
          revision = current.revision;
        }
        const event: AuditEvent = { schemaVersion: AUDIT_EVENT_SCHEMA_VERSION, eventId: randomUUID(), scopeId: input.scopeId,
          principal: { issuer: input.principal.issuer, subject: input.principal.subject }, policyRevision: revision, atMs: Date.now(),
          subject: { kind: 'config-change' as const, action: unset ? 'unset' as const : 'set' as const, layer: snapshot.layer,
            keyPath: input.keyPath, commandId: input.commandId, beforeDigest: snapshot.digest, afterDigest: digestText(serializeJsonDocument(document)),
            ...(approvalId === null ? {} : { approvalId }) } };
        events.push(event);
      }
      for (const event of events) await this.authority.audit(event);
      return { document, event: events[0]! };
    });
  }
}
/** The address decided before the lock must still hold on a later read: a project write may not meet one shared file, nor a re-addressed write two
 * files (the authority was decided for the other layer). */
const movedLayout = (input: ConfigWriteInput, snapshot: ConfigSnapshot, shared: boolean) => { const decided = decidedLayout(input, shared); return !!decided && (snapshot.oneFile ?? 'different') !== decided; };
/** The layout a write's address was decided on: one shared file for a re-addressed write, two for a project write, none bound for an installation one. */
const decidedLayout = (input: ConfigWriteInput, shared: boolean) => shared ? 'same' as const : (input.layer ?? 'project') === 'project' ? 'different' as const : undefined;
/** The approval port's check on the context it opens a card with, before its key or store: that context's loader observation shows the layout the
 * card was decided on (`decided`, from `admit`; none bound: no check). Unproven: a read hold; another layout: the revision hold, no card. */
export function assertDecidedConfigLayout(config: object, decided: 'same' | 'different' | undefined) {
  if (!decided) return;
  const seen = configIdentityOf(config);
  if (seen !== 'same' && seen !== 'different') throw new ConfigApplicationError('CONFIG_READ_IO_HOLD');
  if (seen !== decided) throw new ConfigApplicationError('CONFIG_CONCURRENT_REVISION_HOLD');
}
const packageRows = (document: Record<string, unknown>) => (document['toolchains'] as { packageAllowances?: unknown } | undefined)?.packageAllowances;
/** alpha.55.1: whether a write of `keyPath` changes a protected root (the AI floor's config roots, ancestors included) — a person's act at a terminal. */
export const isProtectedConfigWrite = (keyPath: string): boolean => protectedConfigKey(keyPath);
/** The witness's name for one config write (`config set <key>`), shared by the surfaces' refusal and the engine's. */
export const configWriteOperation = (action: 'set' | 'unset', keyPath: string): string => `config ${action} ${keyPath}`;
/**
 * alpha.55.1: the one rule of every human config write path — a write that changes a protected root needs the person's terminal witness
 * (the composition's, as for every person-only command); without one it is refused (fail closed). Other keys pass without asking.
 */
export async function assertConfigPersonWitness(action: 'set' | 'unset', keyPath: string, witness: ((operation: string) => Promise<void>) | undefined): Promise<void> {
  if (!protectedConfigKey(keyPath)) return;
  const operation = configWriteOperation(action, keyPath);
  if (!witness) throw ErrorRegistry.createError('AUTHORITY_WITNESS_REQUIRED', { params: { operation } });
  await witness(operation);
}
/**
 * Owner Q-H3 / SIWC3: a subscription invocation profile (the person's own login, its uid floor and its delegated-use consent) is created, changed or
 * removed only by a person; an AI or MCP actor's write that would touch one is refused on every surface (`config set`, MCP `connect_model`).
 */
function assertSubscriptionProfilesByPerson(input: ConfigWriteInput, before: unknown, after: unknown) {
  const held = (document: unknown) => JSON.stringify(((document as { provider_invocation_profiles?: { profiles?: unknown } } | null)?.provider_invocation_profiles?.profiles as unknown[] | undefined ?? [])
    .filter(profile => (profile as { billingAxis?: unknown } | null)?.billingAxis === 'subscription'));
  if (isAiPrincipal(input.principal) && held(before) !== held(after)) throw ErrorRegistry.createError('HEADLESS_PERSON_REQUIRED');
}
/** K3, the card's words only: whether the written layer's own document holds a value at `keyPath` (an existing JSON `null` list element counts)
 * and, when the planned `document` leaves that layer's marker list empty (else null), the names the one floor rule then no longer applies with the
 * other layer as read now (masked like `before`); `oneFile`: no separate other layer can change before the write. */
function writtenEntry(snapshot: ConfigSnapshot, keyPath: string, document: Record<string, unknown>): ConfigEntryDisplay {
  const list = isAgentEnvironmentIndex(keyPath) ? atConfigPath(document, configPath(AGENT_ENVIRONMENT_KEY)) : undefined;
  const floor = (layer: Record<string, unknown>) => { const layers = configLayersOf(snapshot, layer); return agentEnvironmentFloor(layers.global, layers.project); };
  const kept = Array.isArray(list) && !list.length ? new Set(floor(document)) : null, dropped = kept ? floor(snapshot.document).filter(name => !kept.has(name)) : [];
  return { inLayer: atConfigPath(snapshot.document, configPath(keyPath)) !== undefined, oneFile: snapshot.oneFile === 'same',
    dropped: kept ? JSON.parse(configDisplayText(snapshot, AGENT_ENVIRONMENT_KEY, dropped, Number.MAX_SAFE_INTEGER)) as string[] : null };
}
/** The approval subject of one previewed change: display copies are redacted and bounded; the exact value is bound by its digest only. */
function configChangeSubject(snapshot: ConfigSnapshot, input: ConfigWriteInput, unset: boolean, ruleId: string): ConfigChangeSubject {
  const path = configPath(input.keyPath);
  return Object.freeze({ kind: 'config-change' as const, commandId: input.commandId, action: unset ? 'unset' as const : 'set' as const, layer: snapshot.layer,
    // K3: the marker list's index is the written layer's own element, so its before comes from the one field view (as `get`/`explain` show it).
    keyPath: input.keyPath, before: configDisplayText(snapshot, input.keyPath, isAgentEnvironmentIndex(input.keyPath) ? configFieldView(snapshot, input.keyPath).value
      : atConfigPath(snapshot.effective, path), CONFIG_CHANGE_DISPLAY_MAX),
    after: unset ? null : configDisplayText(snapshot, input.keyPath, input.value, CONFIG_CHANGE_DISPLAY_MAX), expectDigest: snapshot.digest,
    valueDigest: unset ? null : sha256(encodeCommandProjection('config-change-value:1', { value: input.value ?? null })), ruleId });
}
