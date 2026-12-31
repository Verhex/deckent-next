import { randomUUID } from 'node:crypto';
import { sha256, ErrorRegistry, SystemTrustedClock, type ConfigLoadOptions, type IntegrityAuthority } from '#platform/index.js';
import { verifyApproval, verifiedPrincipal, ApprovalApplication, AuditApplication, AuthorityDecisionRecords, declarationDecisionRecord, authorizeApproval, approvalCommandSchema, approvalQuerySchema, approvalListSchema, approvalRenewalSchema, RuntimeServiceProtocolError,
  resolveAuditedApprovalAssurance, assertApprovalAssuranceSelection, registerApprovalChannel, registeredApprovalChannels, parseApprovalAnswer, SessionApprovalAnswers, type RunSessionPin, type ApprovalSubjectKind, type TurnDecisionCapabilities,
  EffectApplication, OperationApprovalBroker, OperationPolicyAuthorization, assertApprovalLocation, locatedPolicySource, type EffectTarget, type ApprovalStore, type PolicySource } from '#engine/index.js';
import { attestLocalInteractiveTerminal, openReadOnlyApprovalStore, openSqliteApprovalStore, openSqliteAuditStore, SqliteAuditStore, openLocalIntegrityAuthority, readOperationsConfig, resolveOperationCatalog, LocalOsSessionAuthority, createLocalPeerSession, type LocalPeerIdentity } from '#adapters/index.js';
import { PRINCIPAL_EFFECT_PRODUCER, type AuditEvent, type EffectCommand, type OperationDescriptor } from '#domain/index.js';
import { contextPolicySource, withLayoutPolicyWriteLock } from '#composition/core/policy/index.js';
import { openConfiguredLedger, loadConfiguredScopeAuthority, loadConfiguredScopeContext, loadConfiguredPeerScopeContext, personWitness } from '#composition/core/scoped-request/index.js';
import { WorkerRestartAuthority, runProgressionSession, beginRunDecisionSession } from '#engine/index.js';
import { queryFailure } from '#composition/core/query-errors/index.js';
for (const id of ['local-terminal-card', 'local-cli', 'local-sdk', 'mcp']) registerApprovalChannel(id);
export async function configuredApproval(projectRoot: string, action: 'list' | 'inspect' | 'decide' | 'renew', input: unknown,
  options: ConfigLoadOptions = {}, peer?: LocalPeerIdentity, capacity?: number, view: { readonly excludeSubjects?: readonly ApprovalSubjectKind[] } = {}, decisions?: TurnDecisionCapabilities, answers?: SessionApprovalAnswers,
  /** Called after the commit of a fresh allow for a job an AI requester waits for, in a service session only. */ onStartAllowed?: (record: ReturnType<typeof verifyApproval>) => void) {
  try {
    const decision = action === 'decide' ? approvalCommandSchema.parse(input) : null;
    const parsed = decision ?? (action === 'list' ? approvalListSchema : action === 'inspect' ? approvalQuerySchema : approvalRenewalSchema).parse(input);
    const access = action === 'list' || action === 'inspect' ? 'read' : 'write', clock = new SystemTrustedClock(), id = 'approvalId' in parsed ? parsed.approvalId : parsed.scopeId, verb = action === 'list' ? 'inspect' : action, entry = 'standing' in parsed && parsed.standing === 'session' ? answers?.enter({ scopeId: parsed.scopeId, approvalId: id }) : undefined;
    let audit: Awaited<ReturnType<typeof openSqliteAuditStore>> | undefined, failed = false;
    // One application per context (its sessions open before its key and ledger). A writer's (decide, renew) refusals run first on R, with no repair, publication, pin, scope record, journal-mode change, key creation or row write (decide: a read-only ledger, the producer selection only); V, the full context, then runs the action's own checks in their order (decide: the producer inventory audit and factories before any engine step) and must resolve to R's location before its approval store opens writable; every engine policy read re-reads its context in full on that location (a shared answer's: read access). A shared "this session" answer observes its card and any claim on it before all of these reads, only as a hint: `answer` runs its checks after V and the live card map decides.
    let decidedUnder: Parameters<typeof declarationDecisionRecord>[1] | undefined;
    const build = async ({ config, document, principal }: Pick<Awaited<ReturnType<typeof loadConfiguredScopeAuthority>>, 'config' | 'document' | 'principal'>) => {
      const sessions = peer ? await createLocalPeerSession(peer, principal.scopeIds, config.approvals.sessionTtlMs, clock) : await LocalOsSessionAuthority.create(principal.scopeIds, config.approvals.sessionTtlMs, clock);
      if (action === 'decide' && ApprovalApplication.requiresInteractiveTerminal(principal)) sessions.requireInteractiveTerminal();
      return (policy: PolicySource, store: ApprovalStore, integrity: IntegrityAuthority, repairFreePolicy = policy) => {
        const check = (result: unknown) => { if (Buffer.byteLength(JSON.stringify(result)) > (capacity ?? config.service.responseMaxBytes)) throw new RuntimeServiceProtocolError('RUNTIME_SERVICE_RESPONSE_LIMIT'); };
        const audited = (event: AuditEvent) => { new AuditApplication(audit!, integrity).record(event); };
        const restriction = action !== 'decide' ? undefined : { catalog: resolveOperationCatalog(readOperationsConfig(config as unknown as Record<string, unknown>)), refused: audited };
        const producers = action !== 'decide' ? [] : !audit ? (assertApprovalAssuranceSelection(config.approvals.assuranceProducers), []) : resolveAuditedApprovalAssurance(config.approvals.assuranceProducers, decisions, { scopeId: parsed.scopeId, principal, policyRevision: document.revision, atMs: clock.sample().wallMs }, audited);
        return { check, app: new ApprovalApplication(store, verifiedPrincipal(principal), sessions, policy, integrity, clock,
          'local-sdk', config.approvals.pageSize, (record, checked) => { decidedUnder = checked; check('standing' in parsed ? { record, standing: { scope: 'session', status: 'unconfirmed', reason: 'result-unavailable' } } : record); }, restriction, { producers, channels: registeredApprovalChannels(), peerPid: peer?.pid ?? null, interactive: () => personWitness(projectRoot, options, peer).attest(), repairFreePolicy }) }; }; // A marked decider is not human-tty
    };
    const load = (reach: typeof access = access) => peer ? loadConfiguredPeerScopeContext(projectRoot, parsed.scopeId, options, peer, reach) : loadConfiguredScopeContext(projectRoot, parsed.scopeId, options, reach), authority = access === 'write' ? await loadConfiguredScopeAuthority(projectRoot, parsed.scopeId, options, peer) : undefined;
    const terminal = async (actor: Parameters<typeof ApprovalApplication.requiresInteractiveTerminal>[0]) => { if (action === 'decide' && ApprovalApplication.requiresInteractiveTerminal(actor) && !await attestLocalInteractiveTerminal(peer?.pid, peer?.uid)) throw ErrorRegistry.createError('APPROVAL_INTERACTIVE_REQUIRED'); }; if (authority) await terminal(authority.principal);
    if (authority) authorizeApproval(authority.document, verb, parsed.scopeId, id, authority.principal);
    const key = authority && action === 'decide' ? await openLocalIntegrityAuthority(authority.layout, authority.config.approvals.keyFile) : undefined, ledger = key && openReadOnlyApprovalStore(await authority!.path(), authority!.config.storage.sqlite);
    if (authority && key && ledger) try { await (await build(authority))(locatedPolicySource(() => loadConfiguredScopeAuthority(projectRoot, parsed.scopeId, options, peer), await authority.location()), ledger.store, key).app.assertDecidable(parsed); } finally { ledger.close(); }
    const context = await load(), { config, principal } = context; await terminal(principal); authorizeApproval(context.document, verb, parsed.scopeId, id, principal);
    const make = await build(context), integrity = await openLocalIntegrityAuthority(context.layout, config.approvals.keyFile), location = await context.location(); if (authority) await assertApprovalLocation(authority, location);
    const session = runProgressionSession(); let pin: RunSessionPin | undefined;
    const journal = openSqliteApprovalStore(await context.path(), config.storage.sqlite, 'forbid', (record, kind) => {
      if (kind !== 'transition' || !pin || record.decision?.decision !== 'allow') return;
      const allowed = verifyApproval(record, integrity); session?.decision(pin, allowed); onStartAllowed?.(allowed);
    });
    let runs: Awaited<ReturnType<typeof openConfiguredLedger>> | undefined;
    try {
      if (action === 'decide' && 'approvalId' in parsed && journal.store.load(parsed.scopeId, parsed.approvalId)?.request.schemaVersion === 4)
        runs = await openConfiguredLedger(context, { migration: 'forbid' });
      // A person's answer to a declaration card has its own audit record, stored with the answer or not at all, under the policy its last check read.
      journal.store.onDecision((db, record) => { const step = declarationDecisionRecord(record, decidedUnder ?? context.document, principal); if (step) new AuthorityDecisionRecords(new AuditApplication(new SqliteAuditStore(db), integrity)).record(step, record.decision!.decidedAt); });
      let restartPolicy = context.document;
      journal.store.onWorkerRestart((db, record) => {
        const request = record.request;
        if (request.schemaVersion !== 4) throw ErrorRegistry.createError('APPROVAL_CONFLICT');
        const authority = new WorkerRestartAuthority(integrity, { document: restartPolicy, companyId: config.company.id,
          location: [context.installationId, context.projectId, context.ledgerFile], ttl: config.approvals.requestTtlMs, timeout: config.runRuntime.parking.timeoutMs });
        if (!runs) throw ErrorRegistry.createError('APPROVAL_CONFLICT');
        runs.decideWorkerRestart(db, request.scopeId, request.subject.source.runId, (run, evidence) => authority.decide(record, run, evidence, Date.now()));
      });
      if (session && action === 'decide' && 'decision' in parsed && parsed.decision === 'allow' && 'approvalId' in parsed) {
        const loaded = journal.store.load(parsed.scopeId, parsed.approvalId);
        pin = await beginRunDecisionSession(session, loaded && verifyApproval(loaded, integrity), { ledger: sha256(await context.path()), companyId: config.company.id });
      }
      if (action === 'decide') audit = await openSqliteAuditStore(await context.path(), config.storage.sqlite, 'forbid');
      const { app, check } = make(locatedPolicySource(load, location), journal.store, integrity, locatedPolicySource(() => load('read'), location));
      const result = action === 'list'  ? await app.list(parsed, undefined, view) : action === 'inspect' ? await app.inspect(parsed) : action === 'renew' ? await app.renew(parsed, config.approvals.requestTtlMs) : (decision && 'standing' in decision ? await (answers ?? new SessionApprovalAnswers()).answer(decision, principal, peer?.pid ?? null, app, entry) : runs ? await withLayoutPolicyWriteLock(context.layout, async () => {
        restartPolicy = await contextPolicySource(context).load();
        return app.decide(parsed);
      }) : await app.decide(parsed));
      const answer = decision ? parseApprovalAnswer(decision, result) : result;
      check(answer); return answer;
    } catch (error) { failed = true; throw error; }
    finally { try { if (pin) { if (failed) await session?.finish(pin).catch(() => undefined); else await session?.finish(pin); } } finally { runs?.close(); audit?.close(); journal.close(); } }
  } catch (error) { throw queryFailure(error); }
}
/** A person's confirmed card applies its exact commands through the scope's operation broker and the shared effect contract. The card already
 * confirmed the complete preview: a pending approval is decided once (reason = the card digest; normal approval authority still applies). */
export async function applyConfirmedEffects(root: string, context: Awaited<ReturnType<typeof loadConfiguredScopeContext>>, descriptor: OperationDescriptor,
  target: EffectTarget, commands: readonly EffectCommand[], reason: string, options: ConfigLoadOptions) {
  const { config, layout, principal } = context;
  const clock = new SystemTrustedClock(), policy = contextPolicySource({ layout, config });
  const sessions = await LocalOsSessionAuthority.create(principal.scopeIds, config.approvals.sessionTtlMs, clock);
  const integrity = await openLocalIntegrityAuthority(layout, config.approvals.keyFile, true), path = await context.path();
  const store = await openConfiguredLedger({ config, path: async () => path }, { migration: 'forbid' });
  const approvals = openSqliteApprovalStore(path, config.storage.sqlite);
  try {
    const broker = new OperationApprovalBroker(approvals.store, integrity, policy, clock,
      { requestTtlMs: config.approvals.requestTtlMs, defaultAdmitWithinMs: config.approvals.requestTtlMs });
    const app = new EffectApplication({ resolve: async ref => ref.id === descriptor.operation.id && ref.version === descriptor.operation.version ? descriptor : null },
      { resolve: kind => kind === target.kind ? target : null }, store, broker, sessions, new OperationPolicyAuthorization(policy), clock, { producer: PRINCIPAL_EFFECT_PRODUCER });
    const outcomes = [];
    for (const command of commands) {
      let outcome = await app.submit('execute', command);
      if (outcome.status === 'approval-pending') {
        await configuredApproval(root, 'decide', { schemaVersion: 1, commandId: randomUUID(), scopeId: command.scopeId, approvalId: outcome.approval.approvalId,
          expectedRevision: outcome.approval.revision, decision: 'allow', reason, channel: 'local-terminal-card' }, options);
        outcome = await app.submit('execute', command);
      }
      outcomes.push(outcome);
    }
    return outcomes;
  } finally { approvals.close(); store.close(); }
}
