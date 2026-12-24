import { randomUUID } from 'node:crypto';
import { AUDIT_EVENT_SCHEMA_VERSION, type AuditEvent } from '#domain/index.js';
import { assertAuthorityWitness, ENCRYPTED_FILE_SECRET_STORE_ID as backend, PersonalCustodyError, policySecretStoreSwitchAuthorization } from '#engine/index.js';
import { createInstallationSecretCustody, createInstallationSecretStoreSelection, installationSecretRoot, localPrincipalChannel, localPrincipalPeer } from '#adapters/index.js';
import { claimStoreUse, consumeStoreUse, custodyReason, decisionEvidence, formerStore, loadComposedConfig, readStoreUse, storeMachine, storeReviewReason, storeSite } from '#composition/core/root/index.js';
import { configuredLedgerIsCurrent, loadConfiguredScopeContext, loadMovedInstallation, loadScopeContextBeforeUpgrade, personWitness, withScopeAudit } from '#composition/core/scoped-request/index.js';
import { createConfiguredRuntimeClient } from '#composition/core/runtime-service/index.js';
import { DeckentError, ErrorRegistry, globalConfigOptions, isCodedError, type ConfigLoadOptions } from '#platform/index.js';

/** `upgrade`: an existing store is adopted; `empty`: no store file was ever written here and it starts empty; neither: the reserved store's first
 * write. `resuming`: a signed decision was interrupted and only the same store can finish it.
 * `setAside`: no proof opens the store any more; it is left behind unopened and an empty one starts.
 * `join`: a signed record proves the store current and other installations may use it; this one becomes one more user of the same keys.
 * `others`: the folders of those installations.
 * `replaces`: the list is full and this one takes the place of an installation whose folder no longer exists.
 * `weak`: deckent does not recognize a disk under the store, its trust record or this installation; the person allows that with the same card.
 * `weakened`: the store is this installation's own and its record was signed for a recognized disk (a `join` of the same place).
 * `move`: the record was signed on another computer, disk or global folder and the files are still complete; the store is bound to this place.
 * `identity`: the installation itself moved as well, and the same confirmation keeps its identity, as `init identity --keep` does.
 * `former`: where the installation (`identity`) and the store (`move`) were recorded before, as far as their records name it; `place` is the digest the audit log keeps.
 * `unproven`: no signed record is left to set aside, so audit records that waited in it are lost to the ledger. */
type Former = { installation: { folder: string; computer: 'same' | 'other' | null } | null; store: { path: string | null; place: string } | null };
type Review = { join: boolean; move: boolean; identity: boolean; former: Former; others: readonly string[]; replaces: string | null; weak: boolean; weakened: boolean; unproven: boolean; installation: string; company: string; scope: string; path: string; upgrade: boolean; empty: boolean; resuming: boolean; setAside: boolean };
/** A local person decision, separate from the subsequent service mutation. Never hold custody across a prompt. `intent`: `switch`
 * reviews the encrypted store the person is about to select; `default` also reviews it when nothing is selected yet, as the first key selects it;
 * `start-empty` leaves a store behind that no other decision can open. */
export async function reviewStore(project: string, scopeId: string, options: ConfigLoadOptions, ask: (review: Review) => Promise<boolean>, intent: 'selected' | 'default' | 'switch' | 'start-empty' = 'selected') {
  options = await globalConfigOptions(options); // the folder on the card is the folder written
  const env = options.env ?? process.env, platform = options.platform ?? process.platform;
  const selection = createInstallationSecretStoreSelection(env, platform), initial = await selection.read();
  const startEmpty = intent === 'start-empty';
  if (initial.store !== backend && intent !== 'switch' && !startEmpty && !(intent === 'default' && initial.store === null && platform === 'linux')) return 'other' as const;
  const root = installationSecretRoot(env, platform);
  const refuse = (error?: unknown): never => {
    throw ErrorRegistry.createError('SECRET_STORE_TRUST_REQUIRED', { params: { path: root ?? '', scope: scopeId, ...(error instanceof PersonalCustodyError ? custodyReason(error) : {}) } });
  };
  if (!root || platform !== 'linux') return refuse();
  const safe = { ...options, force: true, heal: false, secretResolver: async () => undefined };
  // Before anything is recorded: a service that runs on another global folder would leave the decision, and the installation's one receipt, on the wrong
  // store. Without a running service (a required backup may hold it) there is nothing to compare. For a key or a move, which the service makes, every other
  // answer refuses too; the adoption commands also serve a person whose service is older or does not answer.
  // Asked with every look at the store and once more right before the first write: a service may start or move while the card is open.
  const sameService = () => createConfiguredRuntimeClient(project, safe).checkGlobalFolder().catch((error: unknown) => {
    if (intent === 'default' || intent === 'switch' ? !isCodedError(error, 'LOCAL_RUNTIME_UNAVAILABLE') : isCodedError(error, 'RUNTIME_SERVICE_GLOBAL_FOLDER_MISMATCH')) throw error;
  });
  const observe = async () => {
    await sameService();
    await assertAuthorityWitness('secretSet', localPrincipalChannel() ?? (localPrincipalPeer() ? 'mcp' : undefined), personWitness(project, safe));
    // A required pre-upgrade backup may need this store, so the decision cannot wait for the ledger upgrade that the backup precedes.
    const recorded = await configuredLedgerIsCurrent(await loadComposedConfig(project, safe));
    let stopped: unknown;
    const placed = await (recorded ? loadConfiguredScopeContext(project, scopeId, safe, 'write', undefined, undefined, 'require') : loadScopeContextBeforeUpgrade(project, scopeId, safe))
      .catch((error: unknown) => { if (intent !== 'selected' || !isCodedError(error, 'INSTALLATION_IDENTITY_RELOCATED')) throw error; stopped = error; return null; });
    // The installation moved too. Both permissions are checked before the one card; without a store to take along its own refusal stays.
    const moved = placed ? null : await loadMovedInstallation(project, scopeId, safe, recorded === true), context = placed ?? moved!;
    const { config, installationId, projectId, principal } = context;
    if (!installationId || !projectId || principal.assurance !== 'os-user' || !principal.scopeIds.includes(scopeId)) return refuse();
    // The installation of the scope context, once: an attached project decides for the installation it is attached to.
    const site = await storeSite(config, safe, root, moved ? installationId : undefined);
    if (!site) throw new PersonalCustodyError('unknown-locality');
    if (site.installationId !== installationId || site.projectId !== projectId) return refuse();
    const selected = await selection.read();
    if (selected.store !== initial.store || selected.digest !== initial.digest) return refuse();
    // Any scope of the installation may take or finish the decision; the policy below decides whether this one is allowed to.
    const receipt = await readStoreUse(site, true).catch(() => undefined);
    const used = receipt === 'used', partial = receipt === 'used' || !receipt ? undefined : receipt;
    const machine = storeMachine(site, async () => false);
    const closed = (error: unknown) => { if (startEmpty && error instanceof PersonalCustodyError && ['binding-changed', 'invalid-pair', 'moved-store'].includes(error.reason)) return null; throw error; };
    const former = await formerStore(site), move = startEmpty ? null : await machine.movable(former), join = move ? null : await machine.joinable(used, true).catch(closed);
    if (moved && !move && !join) throw stopped;
    // A store that a verified record still proves is joined, never left behind. An empty one is what `start-empty` asks for: an interrupted one goes on here.
    if (join && !join.empty && startEmpty) throw new PersonalCustodyError(join.weakened ? 'weak-disk' : 'other-owner');
    if (!join && !move && receipt === undefined && !startEmpty) throw new PersonalCustodyError('binding-changed');
    const examine = async () => { const adoption = used ? null : await machine.preview(!!partial, startEmpty); return { adoption, digest: adoption ? adoption.target : await machine.emptyTarget() }; };
    // Only a store that its record, its files or its receipt keep closed for good may be left behind; an open or adoptable one never is.
    const state = join || move || receipt === undefined ? null : await examine().catch(closed);
    if (startEmpty && state?.adoption && !state.adoption.empty) throw ErrorRegistry.createError('SECRET_STORE_TRUST_REQUIRED', { params: { path: root, scope: scopeId, reason: storeReviewReason(state.adoption) } });
    const adoption = state?.adoption, lost = state || join || move ? null : await machine.lostTarget(), digest = move?.target ?? join?.target ?? lost?.target ?? state?.digest;
    if (!digest) return null;
    const actor = { issuer: principal.issuer, subject: principal.subject };
    const policy = await policySecretStoreSwitchAuthorization(context.document, principal)({ principal: actor, scopeId, to: backend, confirmDowngrade: false });
    if (policy.effect !== 'allow') throw ErrorRegistry.createError('SECRET_STORE_SWITCH_DENIED', { params: { to: backend } });
    const empty = move?.empty ?? join?.empty ?? adoption?.empty ?? false, resuming = adoption?.resuming ?? false;
    const review: Review = { join: !!join, move: !!move, identity: !!moved, former: { installation: moved?.identityMove.former ?? null, store: move ? { path: former ? null : root, place: move.from } : null }, others: move?.others ?? join?.others ?? lost?.others ?? [], replaces: join?.replaces ?? null, weak: move?.weak ?? join?.weak ?? lost?.weak ?? adoption?.weak ?? false, weakened: join?.weakened ?? false, unproven: lost?.unproven ?? false, installation: installationId, company: config.company.id, scope: scopeId, path: root, upgrade: !!adoption && !empty, empty, resuming, setAside: !!lost };
    // One rule for moving and for joining, with or without the identity: exactly the installation, project, company, scope and files on the card.
    const evidence = move || join ? async () => decisionEvidence(site, config, safe) : null;
    const { identity: ignored, former: before, ...shown } = review; void ignored; void before;
    return { shown: JSON.stringify([shown, projectId, actor]), evidence, seen: await evidence?.(), context, placed, identityMove: moved?.identityMove, move, former, recorded, actor, site, review, policy, digest, partial, adopting: !!adoption, used, claimFirst: receipt === null };
  };
  try {
    const before = await observe();
    if (!before) return 'current' as const;
    const deadline = Date.now() + before.context.config.approvals.sessionTtlMs;
    if (!await ask(before.review)) return 'cancelled' as const;
    await createInstallationSecretCustody(env, platform).exclusive(async () => {
      const again = async () => {
        const next = await observe();
        // Last, before the deadline is judged: the answer may take a while, and the next step already records.
        if (next) await sameService();
        return !next || next.digest !== before.digest || next.shown !== before.shown || next.seen?.rest !== before.seen?.rest || next.policy.policyRevision !== before.policy.policyRevision || Date.now() >= deadline ? refuse() : next;
      };
      let next = await again();
      if (next.identityMove?.digest !== before.identityMove?.digest || next.seen?.own !== before.seen?.own) return refuse();
      // The identity first: a stop after it leaves the same command with the store alone. Keeping it replaces its record and the source registration,
      // and nothing else on the card; everything is judged once more with the identity in force.
      const still = async (step: typeof next) => { const now = await step.evidence?.(); return now?.own === step.seen?.own && now?.rest === step.seen?.rest; };
      if (next.identityMove) { const shown = next; await next.identityMove.keep(() => still(shown)); next = await again(); }
      const { site, actor, policy, review, digest, recorded, placed } = next;
      if (!placed) return refuse();
      const action = review.move ? 'move' : review.join ? 'join' : review.setAside ? 'set-aside' : review.empty ? 'empty-start' : review.upgrade ? 'upgrade' : 'first-write';
      const event: AuditEvent = { schemaVersion: AUDIT_EVENT_SCHEMA_VERSION, eventId: randomUUID(), scopeId,
        principal: actor, policyRevision: policy.policyRevision, atMs: Date.now(), subject: { kind: 'store-trust', action, targetDigest: digest, ruleId: policy.ruleId, ...next.move ? { fromPlace: next.move.from, toPlace: next.move.to } : {} } };
      if (recorded) await withScopeAudit(placed, audit => audit.record(event));
      const waiting = recorded ? undefined : event;
      const decided = next, machine = storeMachine(site, async (step, observed) => step === action && observed === digest,
        async () => { if (!await still(decided)) throw new PersonalCustodyError('binding-changed'); }), later = storeMachine(site, async () => false);
      // The receipt follows the signed record: an interruption in between is finished by the same command, and no other installation notices it.
      if (review.move) await machine.move(next.former, () => claimStoreUse(site), waiting);
      else if (review.join) await machine.join(() => next.partial ? consumeStoreUse(site, next.partial) : claimStoreUse(site), next.used, waiting);
      else if (review.setAside) await machine.setAside(() => claimStoreUse(site), next.claimFirst, waiting);
      else if (next.adopting) await machine.adopt(() => consumeStoreUse(site, next.partial), review.resuming, waiting);
      else if (waiting) await machine.retain(waiting);
      // Decisions that waited for this ledger, for example since a lost receipt, move into it now. What cannot move waits for the next service start.
      if (recorded) await later.settleAudits(events => withScopeAudit(placed, audit => { for (const waited of events) audit.record(waited); })).catch(() => undefined);
      if ((next.adopting || review.join || review.move) && !review.empty) return;
      // The person's one decision for an empty start covers its first file, inside the same custody section.
      const first = next.adopting || review.join || review.move || review.setAside ? await later.emptyTarget() : digest;
      await storeMachine(site, async (step, observed) => step === 'first-write' && observed === first).initialize();
    });
    return 'accepted' as const;
  } catch (error) { if (error instanceof DeckentError) throw error; return refuse(error); }
}
