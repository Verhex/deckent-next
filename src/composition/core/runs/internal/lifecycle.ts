import { protectRunText } from './result-view.js';
import { workSecretContext, workTextProtection } from '#composition/core/secrets/index.js';
import { bindWorkerRestart } from './restart.js';
import { DeckentError, ErrorRegistry, getConfigKnownSecrets, automationMarker, resolveLocale, type ConfigLoadOptions, type IntegrityAuthority } from '#platform/index.js';
import { attestLocalInteractiveTerminal, localPrincipalChannel, localPrincipalPeer, openSqliteApprovalStore, openLocalIntegrityAuthority, openSqliteInventoryReader, type SqliteInventoryReader } from '#adapters/index.js';
import { verifiedPrincipal, RunDecisionApprovalBroker, AuditApplication, DispatchPolicyAuthorization, RunLifecycleApplication, runLifecycleCommandSchema, runProgressionParkCommandSchema, runSafetyHoldOnceSchema, RunPolicyAuthorization, projectRunView, runQuerySchema, type RunQuery } from '#engine/index.js';
import { openConfiguredLedger, loadConfiguredScopeContext } from '#composition/core/scoped-request/index.js';
import { withLayoutPolicyWriteLock } from '#composition/core/policy/index.js';
import { queryFailure } from '#composition/core/query-errors/index.js';
import { previewConfiguredWorkspacePatch } from '#composition/core/workspace-patch/index.js';
export const applyConfiguredRunLifecycle = (root: string, command: unknown, options: ConfigLoadOptions = {}, binding?: string) => applyLifecycle(root, command, options, false, binding);
/** Owner 266: only the person surfaces that show the retained patch and ask before the write (task accept, the bare menu, the terminal /runs card)
 * wire this entry; the public SDK and MCP keep the one above, which refuses the accept of an unconfirmed worker check. `shown` is what the person
 * saw: the target binding and the receipt digest that patch preview returned; another target or patch now refuses before anything is written. */
export const applyConfiguredPersonRunLifecycle = (root: string, command: unknown, options: ConfigLoadOptions, shown: Readonly<{ binding: string; patch: string }>) =>
  applyLifecycle(root, command, options, false, undefined, shown);
export const acceptConfiguredSentencePatch = (root: string, command: unknown, options: ConfigLoadOptions, binding: string, patch: string) =>
  applyLifecycle(root, command, options, false, undefined, { binding, patch, sentence: true });
export const parkConfiguredRunProgression = (root: string, command: unknown, options: ConfigLoadOptions = {}) => applyLifecycle(root, command, options, 'park');
export const advanceConfiguredRunLifecycle = (root: string, query: RunQuery, options: ConfigLoadOptions = {}) => applyLifecycle(root, query, options, true);
/** S6R-3: the Nervous broker's safety hold (source bound here, never by a caller; not exported to any surface). */
export const holdConfiguredRunForNervous = (root: string, command: unknown, options: ConfigLoadOptions = {}) => applyLifecycle(root, command, options, 'nervous');
// Hold/resume cannot route approval cards. Any attempt to use those ports fails closed.
const controlOnly = new Proxy({} as ConstructorParameters<typeof RunDecisionApprovalBroker>[0] & IntegrityAuthority, {
  get() { throw ErrorRegistry.createError('INVENTORY_UNAVAILABLE'); },
});
async function applyLifecycle(projectRoot: string, input: unknown, options: ConfigLoadOptions, maintain: boolean | 'park' | 'nervous', selected?: string,
  shown?: Readonly<{ binding: string; patch: string; sentence?: true }>) {
  try {
    const command = maintain === 'park' ? runProgressionParkCommandSchema.parse(input) : maintain === 'nervous' ? runSafetyHoldOnceSchema.parse(input) : maintain ? runQuerySchema.parse(input) : runLifecycleCommandSchema.parse(input);
    const control = !maintain && 'action' in command && (command.action === 'hold' || command.action === 'resume'), channel = control ? localPrincipalChannel() : undefined;
    const verifyBinding = (expected: string | undefined, actual: string) => {
      if (expected !== actual) throw ErrorRegistry.createError('RUN_CONTROL_BINDING_CHANGED');
    };
    const loadContext = async (expected?: string) => {
      // Maintenance (park, expiry, safety hold) runs from the service's loops: it creates no identity at a project path that moved away.
      const context = await loadConfiguredScopeContext(projectRoot, command.scopeId, options, control ? 'read' : 'write', undefined,
        expected === undefined || channel ? undefined : location => verifyBinding(expected.split(':')[0], location), maintain ? 'require' : 'create');
      if (expected !== undefined) verifyBinding(expected, context.runControlBinding());
      return context;
    };
    // Owner 266: the person accept binds its first context to the target its patch was shown in, as a control binds the one it read (checked before
    // any first-use identity is made); the same binding holds the patch read, the locked policy and the written ledger.
    const initial = await loadContext(control && !channel ? selected : shown?.binding), { config, layout, document, principal, path } = initial;
    const binding = control || shown ? initial.runControlBinding() : undefined, boundContext = () => loadContext(binding);
    const source = { async load() { return (await boundContext()).document; } }, verifier = verifiedPrincipal(principal), authorization = new RunPolicyAuthorization(source);
    let store: SqliteInventoryReader | undefined;
    const reader = async () => store ??= await openSqliteInventoryReader(await path(), { busyTimeoutMs: config.storage.sqlite.busyTimeoutMs });
    try {
      if (!channel) await reader();
      let integrity = maintain === true || control ? null : await openLocalIntegrityAuthority(layout, config.approvals.keyFile, true);
      const approvals = maintain || control ? null : openSqliteApprovalStore(await path(), config.storage.sqlite);
      const peer = localPrincipalPeer();
      const decisions = maintain ? undefined : new RunDecisionApprovalBroker(approvals?.store ?? controlOnly, integrity ?? controlOnly, source,
        // Owner 266: the accept of an unconfirmed worker check (its bound attempt given) needs the person entry outside agent and CI markers and the
        // live terminal, then reads that attempt's retained patch through its own authorized read in this call, again at write time; an unreadable
        // patch refuses and nothing is written.
        async (_principal, accept) => {
          const agents = config.cli.agentEnvironment, attest = () => attestLocalInteractiveTerminal(peer?.pid, peer?.uid);
          if (channel) return false;
          if (accept === undefined) return attest();
          if (!shown || localPrincipalChannel() || automationMarker(process.env, agents) || automationMarker(options.env ?? process.env, agents) || !await attest()) return false;
          if (accept === null) throw ErrorRegistry.createError('RUN_DECISION_NOT_READY');
          // Bind the same patch read for the preview or the explicit order.
          if ((await previewConfiguredWorkspacePatch(projectRoot, accept, options, binding)).receipt.digest !== shown.patch) throw ErrorRegistry.createError('RUN_CONTROL_BINDING_CHANGED');
          return true;
        }, Date.now, config.approvals.requestTtlMs, config.approvals.requestTtlMs, resolveLocale(undefined, options.env ?? process.env, config.language));
      try {
      const policy = new DispatchPolicyAuthorization(source);
      const app = new RunLifecycleApplication({ loadRun: async (scope, run) => (await reader()).loadRun(scope, run), hasTaskEvaluation: async (identity, revision) => (await reader()).hasTaskEvaluation(identity, revision),
        loadRunReceipt: async (scope, commandId) => (await reader()).loadRunReceipt(scope, commandId),
        async commitRunLifecycle(write, audit, recheck, clock) {
          const commit = async () => {
            // A control and the accept of an unconfirmed worker check (both rechecked) re-read the policy in force under its lock, in the bound context.
            const admitted = control || recheck ? await boundContext() : initial;
            if (recheck) write = await recheck(admitted.document);
            if (control) {
              await admitted.admitWrite();
              integrity = await openLocalIntegrityAuthority(admitted.layout, admitted.config.approvals.keyFile, true);
            }
            const writer = await openConfiguredLedger(admitted, { migration: 'forbid' });
            if (control && integrity) bindWorkerRestart(writer, admitted, integrity);
            // The person's accept carries the bound patch digest and its target's ledger file into the transaction, which checks both under the write lock.
            const person = shown && !shown.sentence && write.action === 'accept' ? { ...write, shownPatch: shown.patch } : write;
            try { return await writer.commitRunLifecycle(person, audit, undefined, clock, shown || control ? admitted.ledgerFile : undefined); } finally { writer.close(); }
          };
          if (!channel && !recheck && !control) return commit();
          let entered = false;
          return withLayoutPolicyWriteLock(layout, () => { entered = true; return commit(); }).catch((error: unknown) => {
            throw entered || error instanceof DeckentError ? error : ErrorRegistry.createError('CONFIG_READ_IO_HOLD', { cause: error });
          });
        } }, verifier, authorization,
        { authorize: (identity, actor) => policy.authorizeIdentity('evaluate', identity, actor) }, audit => new AuditApplication(audit, integrity!),
        Date.now, config.runRuntime.parking.timeoutMs, document.revision, decisions,
        { maxWaitMs: config.runRuntime.quotaRecovery.maxWaitMs, maxRewaits: config.runRuntime.quotaRecovery.maxRewaits }, getConfigKnownSecrets('action' in command && command.action === 'answer' ? (await workSecretContext(initial, options)).config : config));
      const receipt = maintain === 'park' ? await app.parkProgression(command) : maintain === 'nervous' ? await app.holdOnce('nervous', command) : maintain ? await app.advance(command) : await app.execute(command, undefined, channel, shown?.sentence ? shown.patch : undefined);
      if (!receipt) return null;
      const run = projectRunView(receipt.snapshot);
      return Object.freeze({ schemaVersion: 1 as const, layout, lifecycle: { schemaVersion: 1 as const, commandId: receipt.commandId, run: maintain ? run : protectRunText(run, await workTextProtection(initial, options)) } });
      } finally { approvals?.close(); }
    } finally { store?.close(); }
  } catch (error) {
    // Preserve the binding refusal through policy reads, then conceal it at the MCP boundary.
    if (error instanceof DeckentError && error.code === 'RUN_CONTROL_BINDING_CHANGED' && localPrincipalChannel())
      throw ErrorRegistry.createError('POLICY_DENIED');
    throw queryFailure(error);
  }
}
