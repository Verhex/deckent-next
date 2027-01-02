import { assertWorkerConsentChange } from './worker-consent.js';
import { assertWorkClassReviewed, workClassReview, type WorkClassReview } from './class-review.js';
import { capabilityProfileChange, assertCatalogProfileBindings } from './model-profiles.js';
import { clientCommandIdSchema } from '#domain/index.js';
import { randomUUID } from 'node:crypto';
import { AUDIT_EVENT_SCHEMA_VERSION, CONFIG_CHANGE_DISPLAY_MAX, encodeCommandProjection, identitySchema, isAiPrincipal, protectedConfigKey, verifiedPrincipalSchema, type AuditEvent } from '#domain/index.js';
import { AGENT_ENVIRONMENT_KEY, agentEnvironmentFloor, isAgentEnvironmentIndex, isCodedError, digestText, serializeJsonDocument, sha256, ErrorRegistry } from '#platform/index.js';
import { ConfigApplicationError, type ConfigApprovalPort, type ConfigAuthorityPort, type ConfigChangeOutcome, type ConfigChangeSubject, type ConfigDocumentPort, type ConfigEntryDisplay,
  type ConfigSnapshot, type ConfigWriteInput, type ConfigWritePermission } from './contract.js';
import { allConfigKeys, isDerivedConfigPath, atConfigPath, configDisplayText, configFieldView, configPath, definitionFor } from './registry.js';
import { jointConfigRefusal, planConfigChange, validateConfigLayers } from './planner.js';
/** One configuration application contract shared by every surface; no filesystem or policy document ownership here. */
/** One key of a multi-key write: the document context (layer, principal, scope, expected digest) is the call's, never the entry's. */
type ConfigWriteEntry = Pick<ConfigWriteInput, 'keyPath' | 'value' | 'commandId'>;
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
  async preview(action: 'set' | 'unset', input: ConfigWriteInput) {
    this.admitInput(input);
    if (this.authority.approvals) await this.authority.approvals.evaluate(input); else await this.authority.authorize(input);
    const snapshot = await this.documents.snapshot(input.layer ?? 'project');
    if (input.expect !== undefined && input.expect !== snapshot.digest) throw new ConfigApplicationError('CONFIG_CONCURRENT_REVISION_HOLD');
    const document = await this.plan([input], snapshot, action === 'unset');
    return { digest: snapshot.digest, before: configDisplayText(snapshot, input.keyPath, atConfigPath(snapshot.document, configPath(input.keyPath)), Number.MAX_SAFE_INTEGER),
      after: configDisplayText(snapshot, input.keyPath, atConfigPath(document, configPath(input.keyPath)), Number.MAX_SAFE_INTEGER) };
  }
  /** What the person's card says before a write that moves task kinds to another work class (null: it moves none), from one read; `classReview` of the write carries its digest. */
  async classReview(action: 'set' | 'unset', input: ConfigWriteInput): Promise<WorkClassReview | null> {
    this.admitInput(input);
    if (this.authority.approvals) await this.authority.approvals.evaluate(input); else await this.authority.authorize(input);
    const snapshot = await this.documents.snapshot(input.layer ?? 'project'), document = planConfigChange(snapshot.document, input.keyPath, input.value, action === 'unset');
    return reviewOf(snapshot, document, validateConfigLayers(snapshot, document).config);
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
    const writes = asked.map(pair => ({ keyPath: pair.keyPath, layer: pair.layer, principal: input.principal, scopeId: input.scopeId, commandId: randomUUID() }));
    const decided = approvals.evaluateMany ? await approvals.evaluateMany(writes) : await Promise.all(writes.map(write => approvals.evaluate(write)
      .then(value => ({ decision: value.decision, ruleId: value.ruleId }), (error: unknown) => {
        if (isCodedError(error, 'POLICY_DENIED')) return { decision: 'deny' as const, ruleId: null };
        throw error;
      })));
    const byPair = new Map(asked.map((pair, index) => [`${pair.layer}:${pair.keyPath}`, decided[index]!]));
    return pairs.map(pair => {
      const found = byPair.get(`${pair.layer}:${pair.keyPath}`);
      return Object.freeze({ keyPath: pair.keyPath, layer: pair.layer, decision: found?.decision ?? 'refused', ruleId: found?.ruleId ?? null });
    });
  }
  /** Allow-only write (unchanged contract): a policy `require-approval` is `POLICY_APPROVAL_UNSUPPORTED`. */
  async set(input: ConfigWriteInput) { return this.change(input, false); }
  /** Several keys of ONE document in one governed publish: one layer, principal, scope and expected digest taken once (`context`), at least one key;
   * one lock and digest check, one audit event per key. For a composition writer that must not leave half a change. */
  async setAll(context: Omit<ConfigWriteInput, 'keyPath' | 'value' | 'commandId'>,
    entries: readonly [ConfigWriteEntry, ...ConfigWriteEntry[]]) {
    if (!entries.length) throw new ConfigApplicationError('CONFIG_KEY_UNKNOWN', { key: '' });
    const inputs = entries.map(entry => ({ ...context, keyPath: entry.keyPath, value: entry.value, commandId: entry.commandId }));
    for (const input of inputs) { this.admitInput(input); await this.authority.authorize(input); }
    return this.write(inputs, false, null, []);
  }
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
  async submitCatalogCapabilities(input: ConfigWriteInput, target: Parameters<typeof capabilityProfileChange>[2]): Promise<ConfigChangeOutcome> {
    this.admitInput(input);
    if (this.authority.approvals) await this.authority.approvals.evaluate(input); else await this.authority.authorize(input);
    const snapshot = await this.documents.snapshot(input.layer ?? 'project');
    if (input.expect !== undefined && input.expect !== snapshot.digest) throw new ConfigApplicationError('CONFIG_CONCURRENT_REVISION_HOLD');
    return this.submitChanges('set', [{ ...input, expect: snapshot.digest }, ...capabilityProfileChange(snapshot, input, target)]);
  }
  /**
   * Trusted connect composition only: a consent rewrite of the invocation profiles and the work-kind bindings it moves share one governed publish on
   * one layer (every change policy-checked, witnessed and audited; all apply or none). The bindings are built (`build`, which may refuse a template
   * conflict) only when the registry write is allowed outright, and that write never opens an approval card: when it is not allowed, before or
   * under the layer lock, the consent is submitted alone exactly as without bindings.
   */
  async submitConsentBindings(input: ConfigWriteInput, build: () => ConfigWriteInput | null): Promise<ConfigChangeOutcome> {
    const approvals = this.authority.approvals, probe = { ...input, keyPath: 'admission.registry', value: undefined };
    const allowed = !approvals || await approvals.evaluate(probe).then(row => row.decision === 'allow', () => false);
    const bindings = allowed ? build() : null;
    if (!bindings) return this.submitChanges('set', [input]);
    if (input.keyPath !== 'provider_invocation_profiles' || bindings.keyPath !== 'admission.registry' || bindings.layer !== input.layer || bindings.expect !== input.expect)
      throw new ConfigApplicationError('CONFIG_LAYER_INVALID'); // a composition misuse: exactly this pair, one layer and one digest
    try { return await this.submitChanges('set', [input, bindings], false, bindings.keyPath); }
    catch (error) { if (isCodedError(error, 'CONFIG_APPROVAL_REQUIRED') || isCodedError(error, 'POLICY_DENIED')) return this.submitChanges('set', [input]); throw error; }
  }
  /** `cardless`: a key whose write may only be applied as allowed, never sent to an approval card (its refusal is CONFIG_APPROVAL_REQUIRED). */
  private async submitChanges(action: 'set' | 'unset', inputs: readonly ConfigWriteInput[], proposal = false, cardless?: string): Promise<ConfigChangeOutcome> {
    const input = inputs[0]!;
    const unset = action === 'unset', approvals = this.authority.approvals;
    for (const item of inputs) { this.admitInput(item); await assertConfigPersonWitness(action, item.keyPath, this.witnessFor(item)); }
    if (!approvals) {
      if (proposal) throw new ConfigApplicationError('CONFIG_APPROVAL_REQUIRED');
      for (const item of inputs) await this.authority.authorize(item);
      return { status: 'applied', result: await this.write(inputs, unset, null, []), approvalId: null };
    }
    const decisions = await Promise.all(inputs.map(item => approvals.evaluate(item)));
    if (inputs.some((item, index) => item.keyPath === cardless && decisions[index]!.decision !== 'allow')) throw new ConfigApplicationError('CONFIG_APPROVAL_REQUIRED');
    if (!proposal && decisions.every(row => row.decision === 'allow')) return { status: 'applied', result: await this.write(inputs, unset, approvals, []), approvalId: null };
    const preview = await this.documents.snapshot(input.layer ?? 'project');
    for (const item of inputs) if (item.expect !== undefined && item.expect !== preview.digest) throw new ConfigApplicationError('CONFIG_APPROVAL_STALE');
    const document = await this.plan(inputs, preview, unset);
    const subjects: (ConfigChangeSubject | null)[] = []; let approvalId: string | null = null;
    for (const item of inputs) {
      const authorization = await approvals.evaluate(item);
      if (!proposal && authorization.decision === 'allow') { subjects.push(null); continue; }
      if (item.keyPath === cardless) throw new ConfigApplicationError('CONFIG_APPROVAL_REQUIRED'); // decided now: a cardless key never reaches a card
      const subject = configChangeSubject(preview, item, unset, authorization.ruleId ?? 'policy');
      const admission = await approvals.admit(item, subject, authorization, proposal, writtenEntry(preview, item.keyPath, document));
      if ('pending' in admission) return { status: 'approval-pending', commandId: admission.commandId ?? item.commandId, expect: preview.digest, keyPath: item.keyPath, layer: preview.layer, approval: admission.pending };
      subjects.push(subject); approvalId = admission.approved.approvalId;
    }
    return { status: 'applied', result: await this.write(inputs, unset, approvals, subjects, proposal), approvalId };
  }
  private witnessFor(input: ConfigWriteInput) {
    const witness = this.authority.witness;
    return witness && ((operation: string) => witness(operation, input.layer));
  }
  /** The document `inputs` leave in the layer, validated; one written value that only lacks its siblings is refused with the write that holds them all. */
  private async plan(inputs: readonly ConfigWriteInput[], snapshot: ConfigSnapshot, unset: boolean) {
    try {
      const document = inputs.reduce((doc, item) => planConfigChange(doc, item.keyPath, item.value, unset), snapshot.document);
      for (const item of inputs) await this.check(item, snapshot, document);
      return document;
    } catch (error) { throw unset || inputs.length !== 1 ? error : jointConfigRefusal(error, inputs[0]!); }
  }
  /** Layer validation, the person-only subscription profiles and the precondition port, in that order, over one planned document. */
  private async check(input: ConfigWriteInput, snapshot: ConfigSnapshot, document: Record<string, unknown>) {
    const checked = validateConfigLayers(snapshot, document); assertSubscriptionProfilesByPerson(input, snapshot.document, document);
    if (configPath(input.keyPath)[0] === 'provider_catalog') assertCatalogProfileBindings(snapshot, document, checked.config);
    await assertWorkerConsentChange(input, snapshot.effective, checked.config, this.witnessFor(input));
    assertWorkClassReviewed(reviewOf(snapshot, document, checked.config), input.classReview);
    await this.authority.precondition?.(input, snapshot.effective, checked.config);
  }
  private admitInput(input: ConfigWriteInput) {
    clientCommandIdSchema.parse(input.commandId); identitySchema.parse(input.scopeId); verifiedPrincipalSchema.parse(input.principal);
    if (input.layer !== undefined && input.layer !== 'project' && input.layer !== 'global') throw new ConfigApplicationError('CONFIG_LAYER_INVALID');
    if (input.expect !== undefined && input.expect !== null && !/^[a-f0-9]{64}$/.test(input.expect)) throw new ConfigApplicationError('CONFIG_DIGEST_INVALID');
    // Pure admission checks happen before authority/IO; never inspect or log secret values.
    if (configPath(input.keyPath)[0] === 'secrets') throw new ConfigApplicationError('CONFIG_SECRET_SECTION_REFUSED');
    definitionFor(input.keyPath);
  }
  private async change(input: ConfigWriteInput, unset: boolean) {
    this.admitInput(input);
    await this.authority.authorize(input);
    return this.write([input], unset, null, []);
  }
  /**
   * The one write under the layer lock. `approved` (a config-change subject whose approval was found allowed): the layer must still be at its
   * previewed digest, and the current policy must still permit the write — an `allow`, or a `require-approval` whose stored allow of this exact
   * change is still within its admission window. Without an approval port the allow-only authorization decides, as before.
   */
  private write(inputs: readonly ConfigWriteInput[], unset: boolean, approvals: ConfigApprovalPort | null, subjects: readonly (ConfigChangeSubject | null)[], proposal = false) {
    const input = inputs[0]!;
    return this.documents.publish(input, async (snapshot, assertHeld) => {
      if (subjects.some(subject => subject && snapshot.digest !== subject.expectDigest)) throw new ConfigApplicationError('CONFIG_APPROVAL_STALE');
      if (inputs.some(item => item.expect !== undefined && item.expect !== snapshot.digest)) throw new ConfigApplicationError('CONFIG_CONCURRENT_REVISION_HOLD');
      const document = await this.plan(inputs, snapshot, unset);
      const events: AuditEvent[] = [], afterDigest = digestText(serializeJsonDocument(document));
      let replay = false;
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
            // The file may have returned to the previewed bytes. Check every approval before recording any of them.
            if (await admission.approved.used()) {
              if (snapshot.digest !== afterDigest) throw new ConfigApplicationError('CONFIG_APPROVAL_USED');
              replay = true;
            }
          }
          revision = current.revision;
        }
        const event: AuditEvent = { schemaVersion: AUDIT_EVENT_SCHEMA_VERSION, eventId: randomUUID(), scopeId: input.scopeId,
          principal: { issuer: input.principal.issuer, subject: input.principal.subject }, policyRevision: revision, atMs: Date.now(),
          subject: { kind: 'config-change' as const, action: unset ? 'unset' as const : 'set' as const, layer: snapshot.layer,
            keyPath: input.keyPath, commandId: input.commandId, beforeDigest: snapshot.digest, afterDigest,
            ...(approvalId === null ? {} : { approvalId }) } };
        events.push(event);
      }
      if (replay) return { document, event: null };
      for (const event of events) {
        await assertHeld?.();
        await this.authority.audit(event);
      }
      return { document, event: events[0]! };
    });
  }
}
const reviewOf = (snapshot: ConfigSnapshot, document: Record<string, unknown>, effective: ConfigSnapshot['effective']) =>
  workClassReview(snapshot.layer, snapshot, { effective, document });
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
  // One file for both layers: the loader reads it once, as the installation layer, so the other copy adds nothing.
  const floor = (layer: unknown) => snapshot.oneFile ? agentEnvironmentFloor(layer, {})
    : snapshot.layer === 'global' ? agentEnvironmentFloor(layer, snapshot.project) : agentEnvironmentFloor(snapshot.global, layer);
  const kept = Array.isArray(list) && !list.length ? new Set(floor(document)) : null, dropped = kept ? floor(snapshot.document).filter(name => !kept.has(name)) : [];
  return { inLayer: atConfigPath(snapshot.document, configPath(keyPath)) !== undefined, oneFile: snapshot.oneFile === true,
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
