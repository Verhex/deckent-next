import { composeCore } from '#composition/core/root/index.js';
import { ConfigApplication, ConfigApplicationError, ConfigChangeApprovalBroker, assertAuthorityWitness, assertConfigPersonWitness, evaluateConfigWrite, type AuthorityWitness, type ConfigApprovalPort, type ConfigChangeSubject,
  type ConfigDocumentPort, type ConfigSnapshot } from '#engine/index.js';
import type { ModelReference, VerifiedPrincipal } from '#domain/index.js';
import { attestLocalInteractiveTerminal, createConfigFileDocuments, createConfigFileAuthority, localPrincipalChannel, localPrincipalPeer, openLocalIntegrityAuthority, openSqliteApprovalStore,
  resolveTerminalModel, type TerminalModelChoice } from '#adapters/index.js';
import { assertConfigLayout, configIdentityOf, isAgentEnvironmentIndex, isCodedError, resolveLocale, SystemTrustedClock, t, type ConfigLoadOptions, type Locale } from '#platform/index.js';
import { loadConfiguredScopeContext, withScopeAudit } from '#composition/core/scoped-request/index.js';
import { configuredMemoryRolloutPrecondition } from '#composition/core/memory-rollout/index.js';
export async function resolveConfiguredConfigPrincipal(projectRoot: string, scopeId: string, options: ConfigLoadOptions = {}): Promise<VerifiedPrincipal> {
  return (await loadConfiguredScopeContext(projectRoot, scopeId, options, 'write')).principal;
}
/** Layer documents and the layer digest from one read per file (the value and its digest always come from the same bytes). */
export function snapshotConfiguredConfig(projectRoot: string, options: ConfigLoadOptions = {}, layer: 'project' | 'global' = 'project') {
  composeCore(); return createConfigFileDocuments(projectRoot, options).snapshot(layer);
}
/** The layer a config write addressed to `layer` really writes (one proven shared file: `global` for the project address; unproven: a read hold). */
export const configuredWriteLayer = async (projectRoot: string, options: ConfigLoadOptions, layer: 'project' | 'global') =>
  await createConfigFileDocuments(projectRoot, options).writeLayer?.(layer) ?? layer;
/**
 * alpha.55.1: the person's terminal witness of a protected config write — the same as every person-only command (`memory`, `agents`, `models
 * roles set`): the MCP actor (or a runtime peer) is refused, any other caller needs `witness` (Core: this process's controlling terminal).
 */
export function configPersonWitness(witness: AuthorityWitness = { attest: () => attestLocalInteractiveTerminal() }) {
  return (operation: string) => assertAuthorityWitness(operation, localPrincipalChannel() ?? (localPrincipalPeer() ? 'mcp' : undefined), witness);
}
/** A composition writer of a person's choice (`deckent init`'s profile and execution stages): the same rule and witness as `submit`. */
export function assertConfiguredConfigWitness(action: 'set' | 'unset', keyPath: string, witness?: AuthorityWitness): Promise<void> {
  return assertConfigPersonWitness(action, keyPath, configPersonWitness(witness));
}
/** `guard` runs on the snapshot taken under the layer's write lock, immediately before the change is planned: it may refuse the write (throw) when
 * something outside the written layer changed what the write was derived from. */
export function createConfiguredConfigApplication(projectRoot: string, options: ConfigLoadOptions = {}, guard?: (snapshot: ConfigSnapshot) => void,
  witness?: AuthorityWitness) {
  composeCore();
  const documents = createConfigFileDocuments(projectRoot, options);
  const guarded: ConfigDocumentPort = guard ? { snapshot: layer => documents.snapshot(layer), ...(documents.writeLayer ? { writeLayer: documents.writeLayer } : {}), publish: (input, planner) => documents.publish(input, async snapshot => { guard(snapshot); return planner(snapshot); }) } : documents;
  const load = (scopeId: string) => loadConfiguredScopeContext(projectRoot, scopeId, { ...options, force: true, heal: false }, 'write');
  // S4B-7: the protected memory live switches are written only when their measured rollout criteria hold (every write path builds this app).
  return new ConfigApplication(guarded, { ...createConfigFileAuthority(load), approvals: configuredConfigApprovals(load, options),
    // The decided layout on the context the event is recorded with, before it is (as the approval port's own check).
    async audit(event, bound) { const context = await load(event.scopeId); assertConfigLayout(configIdentityOf(context.config), bound); await withScopeAudit(context, audit => { audit.record(event); }); },
    precondition: configuredMemoryRolloutPrecondition(projectRoot, options), witness: configPersonWitness(witness) });
}

/** A card's value: a plain JSON string reads without its quotes ("dark", not "\"dark\""); anything else stays the bounded JSON text. */
const cardValue = (text: string) => /^"(?:[^"\\]|\\.)*"$/.test(text) ? JSON.parse(text) as string : text;
/** The card's sentence in the requester's language: "Setting will change: terminal.theme auto → dark (project)". */
function configChangeSummary(subject: ConfigChangeSubject, locale: Locale, entry?: Parameters<ConfigApprovalPort['admit']>[4]) {
  const values = { key: subject.keyPath, before: cardValue(subject.before), after: subject.after === null ? '' : cardValue(subject.after),
    layer: subject.layer === 'global' ? t('config.surface.source.global', {}, locale) : t('config.surface.source.project', {}, locale) };
  // K3: removing an index of the marker list takes that entry out of the layer's own list (no lower layer's value comes back there). Whether the
  // layer's own array has that element is the engine's read of the raw layer (an existing JSON `null` is an element, though it shows as `null`
  // like an absent one); only a positive "not in the layer" says nothing changes. A list the plan leaves empty names what stops applying: for
  // certain with one file (the approval binds its digest), else only as of this request (the other layer's file may change before the write).
  const dropped = entry?.dropped;
  return subject.action === 'set' ? t('config.approval.summary.set', values, locale) : !isAgentEnvironmentIndex(subject.keyPath) ? t('config.approval.summary.unset', values, locale)
    : entry?.inLayer === false ? t('config.approval.summary.unsetEntryAbsent', values, locale) : !dropped ? t('config.approval.summary.unsetEntry', values, locale)
    : entry.oneFile && dropped.length ? t('config.approval.summary.unsetEntryEmptied', { ...values, dropped: dropped.join(', ') }, locale)
    : t('config.approval.summary.unsetEntryEmptiedOther', { ...values, dropped: dropped.length ? dropped.join(', ') : t('cli.value.none', {}, locale) }, locale);
}
/**
 * T3 L2 CONFIG-APPROVAL: the approval port of the configured write path — the principal's current policy decides (`evaluateConfigWrite`), the
 * ledger's approval store holds the `config-change` request (the same store, seal and decision path as every approval: the terminal window and
 * `/approvals` decide it), and the request's TTL bounds both the pending request and the admission of a stored allow.
 */
function configuredConfigApprovals(load: (scopeId: string) => ReturnType<typeof loadConfiguredScopeContext>, options: ConfigLoadOptions): ConfigApprovalPort {
  return {
    async evaluate(input) { const context = await load(input.scopeId); return evaluateConfigWrite(context.document, context.principal, input); },
    // T3 L4 `/config` locks: one scope-context read for every key of the panel; a denied write is a returned `deny` here (display only).
    async evaluateMany(inputs) {
      if (!inputs.length) return [];
      if (inputs.some(input => input.scopeId !== inputs[0]!.scopeId)) throw new TypeError();
      const context = await load(inputs[0]!.scopeId);
      return inputs.map(input => {
        try { const decided = evaluateConfigWrite(context.document, context.principal, input); return { decision: decided.decision, ruleId: decided.ruleId }; }
        catch (error) { if (isCodedError(error, 'POLICY_DENIED')) return { decision: 'deny' as const, ruleId: error instanceof ConfigApplicationError && typeof error.params?.['ruleId'] === 'string' ? error.params['ruleId'] : null }; throw error; }
      });
    },
    async admit(input, subject, authorization, personDecision, entry, bound) {
      const context = await load(input.scopeId), { config, layout, principal } = context;
      assertConfigLayout(configIdentityOf(config), bound); // the card's layout on this very context, before the key or the store opens
      // A producer of approvals (like Run reservation and the agent turn): the integrity key is created on first use.
      const integrity = await openLocalIntegrityAuthority(layout, config.approvals.keyFile, true);
      const journal = openSqliteApprovalStore(await context.path(), config.storage.sqlite);
      try {
        const locale = resolveLocale(undefined, options.env ?? process.env, config.language);
        return new ConfigChangeApprovalBroker(journal.store, integrity, new SystemTrustedClock(), { requestTtlMs: config.approvals.requestTtlMs, admitWithinMs: config.approvals.requestTtlMs })
          .admit({ scopeId: input.scopeId, requester: { id: principal.id, issuer: principal.issuer, subject: principal.subject }, subject, policy: context.document,
            policyRevision: authorization.revision, summary: configChangeSummary(subject, locale, entry), ...(personDecision ? { personDecision } : {}) });
      } finally { journal.close(); }
    },
  };
}

/** T4-B D1: the terminal's model by the one precedence (`resolveTerminalModel`), read from the two authored layer documents, never the merged config. */
export async function configuredTerminalModel(projectRoot: string, options: ConfigLoadOptions = {}, pin?: ModelReference | null, skipDefault = false): Promise<TerminalModelChoice | null> {
  if (pin) return resolveTerminalModel({ global: {}, project: {} }, pin);
  const snapshot = await snapshotConfiguredConfig(projectRoot, options);
  return resolveTerminalModel({ global: snapshot.global, project: snapshot.project }, null, skipDefault);
}
