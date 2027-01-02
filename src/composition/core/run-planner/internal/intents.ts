import { workSecretContext } from '#composition/core/secrets/index.js';
import { assertWorkText } from '#capabilities/index.js';
import type { BrainPlanCommand } from '#domain/index.js';
import { verifiedPrincipal, RunIntentApplication, RunPolicyAuthorization, type RunIntentRecord } from '#engine/index.js';
import { SystemTrustedClock, getConfigKnownSecrets, type ConfigLoadOptions } from '#platform/index.js';
import { attestLocalInteractiveTerminal, openSqliteRunProposalStore } from '#adapters/index.js';
import { loadConfiguredScopeContext } from '#composition/core/scoped-request/index.js';
import { contextPolicySource } from '#composition/core/policy/index.js';
import { configuredWorkerSetupFact } from './intent-facts.js';
import { assertAuthorityWitness } from '#engine/index.js';
import { localPrincipalChannel } from '#adapters/index.js';
async function withIntentOwner<T>(root: string, command: BrainPlanCommand, options: ConfigLoadOptions,
  run: (owner: RunIntentApplication) => Promise<T>, preflight = false) {
  const context = await loadConfiguredScopeContext(root, command.scopeId, options, 'write', undefined, undefined, 'create',
    config => { if (preflight) assertWorkText(command.intent, 'intent', getConfigKnownSecrets(config)); });
  const known = getConfigKnownSecrets(preflight ? (await workSecretContext(context, options)).config : context.config);
  if (preflight) assertWorkText(command.intent, 'intent', known);
  const store = await openSqliteRunProposalStore(await context.path(), context.config.storage.sqlite);
  try { return await run(new RunIntentApplication(store, verifiedPrincipal(context.principal),
    new RunPolicyAuthorization(contextPolicySource(context)), new SystemTrustedClock(),
    () => configuredWorkerSetupFact(root, command.scopeId, options), action => assertAuthorityWitness(`runIntent.${action}`, localPrincipalChannel(), { attest: () => attestLocalInteractiveTerminal() }), known)); }
  finally { store.close(); }
}
export const preflightConfiguredRunIntent = (root: string, command: BrainPlanCommand, options: ConfigLoadOptions) =>
  withIntentOwner(root, command, options, owner => owner.preflight(command), true);
export const transitionConfiguredRunIntent = (root: string, intent: RunIntentRecord, action: 'release' | 'cancel' | 'start' | 'fact', commandId: string, options: ConfigLoadOptions) =>
  withIntentOwner(root, intent.command, options, owner => owner.transition({ command: intent.command, expectedRevision: intent.revision, action, commandId }));
