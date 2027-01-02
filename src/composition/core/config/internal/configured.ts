import { composeCore } from '#composition/core/root/index.js';
import { ConfigApplication, ConfigApplicationError, ConfigChangeApprovalBroker, configChangeApprovalActionDigest, verifyApproval, assertAuthorityWitness, assertConfigPersonWitness, evaluateConfigWrite, decidedRefusal, newestConfigChange, type AuthorityWitness, type ConfigApprovalPort, type ConfigChangeSubject,
  type ConfigDocumentPort, type ConfigSnapshot } from '#engine/index.js';
import type { ModelReference, VerifiedPrincipal } from '#domain/index.js';
import { checkWorkTargetPath, attestLocalInteractiveTerminal, configLayersShareFile, createConfigFileDocuments, createConfigFileAuthority, localPrincipalChannel, localPrincipalPeer, localIntegrityKeyAbsent, openLocalIntegrityAuthority, openSqliteApprovalStore, openReadOnlyApprovalStore,
  resolveTerminalModel, type TerminalModelChoice } from '#adapters/index.js';
import { assertGlobalConfigEnvironment, globalConfigOptions, readGlobalFolder, ErrorRegistry, isAgentEnvironmentIndex, isCodedError, resolveLocale, SystemTrustedClock, t, type ConfigLoadOptions, type GlobalFolder, type Locale } from '#platform/index.js';
import { loadConfiguredScopeAuthority, loadConfiguredScopeContext, personWitness, withScopeAudit } from '#composition/core/scoped-request/index.js';
import { configuredMemoryRolloutPrecondition } from '#composition/core/memory-rollout/index.js';
export async function resolveConfiguredConfigPrincipal(projectRoot: string, scopeId: string, options: ConfigLoadOptions = {}): Promise<VerifiedPrincipal> {
  // No write context here; repair and first-use registration happen only in the write the person's checks admit.
  return (await loadConfiguredScopeAuthority(projectRoot, scopeId, options)).principal;
}
/** Layer documents and the layer digest from one read per file (the value and its digest always come from the same bytes). */
export function snapshotConfiguredConfig(projectRoot: string, options: ConfigLoadOptions = {}, layer: 'project' | 'global' = 'project') {
  composeCore(); return createConfigFileDocuments(projectRoot, options).snapshot(layer);
}
/** Whether the project and installation settings are one file (the config reader then reads it once). */
export const configuredLayersShareFile = (projectRoot: string, options: ConfigLoadOptions = {}) => configLayersShareFile(projectRoot, options);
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
 * something outside the written layer changed what the write was derived from. `locale`: the calling session's language for the approval's stored
 * summary (default: this process's environment, then the configured language). */
export function createConfiguredConfigApplication(projectRoot: string, options: ConfigLoadOptions = {}, guard?: (snapshot: ConfigSnapshot) => void | Promise<void>,
  witness?: AuthorityWitness, locale?: Locale, firstUse?: 'existing') {
  composeCore();
  // A direct application caller can reach policy before publication. Share one selection, including concurrent checks.
  let global: ReturnType<typeof globalConfigOptions<ConfigLoadOptions>> | undefined;
  const selected = async (layer?: ConfigSnapshot['layer']) => {
    if (layer !== 'global') return options;
    const current = await (global ??= globalConfigOptions(options));
    await assertGlobalConfigEnvironment(current.env);
    return current;
  };
  const documents = async (layer?: ConfigSnapshot['layer']) => createConfigFileDocuments(projectRoot, await selected(layer));
  const guarded: ConfigDocumentPort = {
    snapshot: async layer => (await documents(layer)).snapshot(layer),
    publish: async (input, planner) => (await documents(input.layer)).publish(input, async (snapshot, assertHeld) => { await guard?.(snapshot); return planner(snapshot, assertHeld); }),
  };
  const load = async (scopeId: string, layer?: ConfigSnapshot['layer']) =>
    loadConfiguredScopeContext(projectRoot, scopeId, { ...await selected(layer), force: true, heal: false }, 'write', undefined, undefined, firstUse);
  // S4B-7: the protected memory live switches are written only when their measured rollout criteria hold (every write path builds this app).
  return new ConfigApplication(guarded, { ...createConfigFileAuthority(load), approvals: configuredConfigApprovals(load, selected, locale),
    async audit(event) { await withScopeAudit(await load(event.scopeId, event.subject.kind === 'config-change' ? event.subject.layer : undefined), audit => { audit.record(event); }); },
    // Answer 205: a protected key's witness is the unmarked person (fresh K3 floor) unless a composition caller supplies its own.
    async precondition(input, before, after) {
      // Removing a layer's value is the repair: it must pass even while the other layer still names the project.
      if (input.value !== undefined && (input.keyPath === 'execution' || input.keyPath.startsWith('execution.workTargets'))) await checkWorkTargetPath(projectRoot, after.execution);
      await configuredMemoryRolloutPrecondition(projectRoot, await selected(input.layer))(input, before, after);
    },
    async witness(operation, layer) {
      const current = await selected(layer);
      await configPersonWitness(witness ?? personWitness(projectRoot, current))(operation);
    } });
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
function configuredConfigApprovals(load: (scopeId: string, layer?: ConfigSnapshot['layer']) => ReturnType<typeof loadConfiguredScopeContext>,
  selected: (layer?: ConfigSnapshot['layer']) => Promise<ConfigLoadOptions>, shown?: Locale): ConfigApprovalPort {
  // One submission asks twice, before and under the write lock, and that lock creates a folder that did not exist yet: both ask with the identity the card has.
  // An exchange in between is refused by the pinned environment, not here.
  const cardFolders = new WeakMap<ConfigChangeSubject, GlobalFolder>();
  return {
    async evaluate(input) { const context = await load(input.scopeId, input.layer); return evaluateConfigWrite(context.document, context.principal, input); },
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
    async admit(input, subject, authorization, personDecision, entry) {
      const context = await load(input.scopeId, input.layer), { config, layout, principal } = context;
      // A producer of approvals (like Run reservation and the agent turn): the integrity key is created on first use.
      const integrity = await openLocalIntegrityAuthority(layout, config.approvals.keyFile, true);
      const journal = openSqliteApprovalStore(await context.path(), config.storage.sqlite);
      try {
        const options = await selected(input.layer), folder = input.layer === 'global' ? cardFolders.get(subject) ?? await readGlobalFolder(options.env, options.platform) : null;
        if (input.layer === 'global' && !folder) throw ErrorRegistry.createError('INSTALLATION_IDENTITY_UNAVAILABLE');
        if (folder) cardFolders.set(subject, folder);
        const locale = shown ?? resolveLocale(undefined, options.env ?? process.env, config.language);
        const clock = new SystemTrustedClock(), requester = { id: principal.id, issuer: principal.issuer, subject: principal.subject };
        const broker = new ConfigChangeApprovalBroker(journal.store, integrity, clock, { requestTtlMs: config.approvals.requestTtlMs, admitWithinMs: config.approvals.requestTtlMs });
        const request = { scopeId: input.scopeId, ...(folder ? { globalTarget: folder } : {}), requester, subject, policy: context.document,
          policyRevision: authorization.revision, summary: configChangeSummary(subject, locale, entry), ...(personDecision ? { personDecision } : {}) };
        if (input.reusePending) {
          // Two simultaneous CLI calls must reach the same broker digest. Bind the exact action without exposing a hash of the value in the command id.
          const digest = (commandId: string) => configChangeApprovalActionDigest(input.scopeId, { ...subject, commandId }, requester, folder ?? undefined);
          const basis = digest('cli');
          const next = (previous?: string) => 'config-' + integrity.sign(JSON.stringify(['cli-pending', basis, authorization.revision, subject.ruleId, previous]));
          // Follow only this change's closed cards by indexed digest. A denial, expiry or allow never carries to the next request.
          let commandId = next();
          for (;;) {
            const found = journal.store.findConfigChange(input.scopeId, digest(commandId));
            if (!found) break;
            const record = verifyApproval(found, integrity);
            if (record.status === 'pending' && clock.sample().wallMs < record.request.expiresAt) break;
            commandId = next(record.request.approvalId);
          }
          const admission = broker.admit({ ...request, subject: { ...subject, commandId } });
          // A decision between lookup and admission still requires the original continuation.
          if (!('pending' in admission)) throw new ConfigApplicationError('CONFIG_APPROVAL_STALE');
          return { ...admission, commandId };
        }
        const admission = broker.admit(request);
        if ('pending' in admission) return admission;
        const { approved } = admission;
        return { approved: { ...approved, used: () => approvalUsed(context, input.scopeId, approved.approvalId) } };
      } finally { journal.close(); }
    },
  };
}

/** The command id of the caller's newest stored `config-change` request for `keyPath` that starts with `prefix`, or null (sealed records, read only).
 * A writer whose value holds a time keeps that time in its command id, so the same command asks for exactly the same change again. */
export async function ownConfigChangeCommand(context: Awaited<ReturnType<typeof loadConfiguredScopeContext>>, scopeId: string, keyPath: string, prefix: string): Promise<string | null> {
  const { config, layout, principal } = context;
  if (await localIntegrityKeyAbsent(layout, config.approvals.keyFile)) return null; // nothing was sealed here yet
  const integrity = await openLocalIntegrityAuthority(layout, config.approvals.keyFile), journal = openSqliteApprovalStore(await context.path(), config.storage.sqlite);
  try { return newestConfigChange(journal.store, integrity, { scopeId, requester: principal, keyPath, prefix })?.commandId ?? null; } finally { journal.close(); }
}

/** T4-B D1: the terminal's model by the one precedence (`resolveTerminalModel`), read from the two authored layer documents, never the merged config. */
export async function configuredTerminalModel(projectRoot: string, options: ConfigLoadOptions = {}, pin?: ModelReference | null, skipDefault = false): Promise<TerminalModelChoice | null> {
  if (pin) return resolveTerminalModel({ global: {}, project: {} }, pin);
  const snapshot = await snapshotConfiguredConfig(projectRoot, options);
  return resolveTerminalModel({ global: snapshot.global, project: snapshot.project }, null, skipDefault);
}

/** What the same command would meet now: `pending` and `allowed` go on with it, `refused` and `expired` are final for it. */
function requestState(record: Parameters<typeof decidedRefusal>[0], now: number, window: number): 'pending' | 'allowed' | 'refused' | 'expired' {
  if (record.status === 'pending') return now < record.request.expiresAt ? 'pending' : 'expired';
  const refusal = decidedRefusal(record, { now, window });
  return refusal === null ? 'allowed' : refusal === 'APPROVAL_EXPIRED' ? 'expired' : 'refused';
}
/** Whether the sealed audit trail holds a write under this approval. The write is recorded before its file is published, so one that then failed counts too. */
const approvalUsed = (context: Parameters<typeof withScopeAudit>[0], scopeId: string, approvalId: string) => withScopeAudit(context, audit => {
  for (let after = 0; ;) {
    const page = audit.listKind(scopeId, 'config-change', after, 1_000);
    if (page.some(({ event: { subject } }) => subject.kind === 'config-change' && subject.approvalId === approvalId)) return true;
    if (page.length < 1_000) return false;
    after = page.at(-1)!.sequence;
  }
}, false, 'read');
/** The caller's newest stored request for `keyPath` under `prefix` and where it stands now, or null; `used`: an allow a write was already made under.
 * Opens the ledger read-only: no key, migration or write. */
export async function ownConfigChangeRequest(context: Pick<Awaited<ReturnType<typeof loadConfiguredScopeContext>>, 'config' | 'layout' | 'principal' | 'path'>, scopeId: string, keyPath: string, prefix: string) {
  const { config, layout, principal } = context;
  if (await localIntegrityKeyAbsent(layout, config.approvals.keyFile)) return null;
  const integrity = await openLocalIntegrityAuthority(layout, config.approvals.keyFile), journal = openReadOnlyApprovalStore(await context.path(), config.storage.sqlite);
  try {
    const found = newestConfigChange(journal.store, integrity, { scopeId, requester: principal, keyPath, prefix });
    if (!found) return null;
    const { approvalId } = found.record.request, state = requestState(found.record, new SystemTrustedClock().sample().wallMs, config.approvals.requestTtlMs);
    // An interruption can outlast the window. Expiry never substitutes for a readable audit.
    const used = (state === 'allowed' || state === 'expired') && await approvalUsed(context, scopeId, approvalId);
    return { commandId: found.commandId, approvalId, state: used ? 'used' as const : state };
  } finally { journal.close(); }
}

/** A setup or lease keeps its command until use or expiry. A refusal stays with the same command. */
export async function projectSettingCommand(context: Parameters<typeof ownConfigChangeRequest>[0] & { readonly document: unknown },
  scopeId: string, keyPath: string, base: string) {
  const { principal } = context;
  if (evaluateConfigWrite(context.document, principal, { principal, scopeId, keyPath, layer: 'project', commandId: base }).decision === 'allow') return base;
  const request = await ownConfigChangeRequest(context, scopeId, keyPath, base);
  if (!request) return base;
  // Concurrent callers seeing the same previous card must submit the same new command to the broker.
  return request.state === 'used' || request.state === 'expired' ? `${base}:${request.approvalId}` : request.commandId;
}
