import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { vi } from 'vitest';
import * as localPrincipal from '#adapters/core/local-principal/index.js';
import { readProviderConnectSeed } from '#adapters/index.js';
import { applyConfiguredModelCatalog, inspectConfiguredModelCatalog } from '#composition/core/model-activation/index.js';
import { configuredModelProfiles } from '#composition/core/model-use/index.js';
import { loadConfiguredScopeContext } from '#composition/core/scoped-request/index.js';
import { ModelBindingApplication } from '#engine/index.js';
import { clearConfigCache } from '#platform/index.js';
import { runtime } from './chat-turn-harness.js';
import { witnessedModelActivation } from './witnessed-model-activation.js';

/** A synthetic person's terminal (this test's own install only): no agent or CI marker, and the witness says yes. */
export function personAtTerminal(config: { readonly cli: { readonly agentEnvironment: readonly string[] } }) {
  for (const key of [...config.cli.agentEnvironment, 'CI']) vi.stubEnv(key, undefined);
  vi.spyOn(localPrincipal, 'attestLocalInteractiveTerminal').mockResolvedValue(true);
}

/** The source's model for an attached target's lease: a real profile, its active chat activation and its ledger catalog row (channel and model on). */
export async function sourceModel(f: { a: string; b: string; options: { env: Record<string, string> } }) {
  // A real profile and active-set fixture: no provider execution, no credential copied.
  const model = await runtime({ noServer: true }); const sourcePath = join(f.a, '.deckent/config.json'), authored = JSON.parse(await readFile(sourcePath, 'utf8')) as Record<string, unknown>;
  const sample = JSON.parse(await readFile(join(model.project, '.deckent/config.json'), 'utf8')) as Record<string, unknown>; authored['provider_spending'] = { schemaVersion: 3, budgets: [], template: { budgetId: 'scope-budget', currency: 'USD', limitMinorUnits: 2500, period: 'calendar-month-local' } };
  authored['provider_catalog'] = sample['provider_catalog']; authored['provider_invocation_profiles'] = { schemaVersion: 1, profiles: configuredModelProfiles(sample).map(profile => ({ ...profile, scopeId: 'source' })) };
  await writeFile(sourcePath, JSON.stringify(authored), { mode: 0o600 }); clearConfigCache(); const sourceContext = await loadConfiguredScopeContext(f.a, 'source', f.options, 'write');
  const sourceProfile = configuredModelProfiles(sourceContext.config)[0]!; const binding = await new ModelBindingApplication({ read: async () => sourceContext.config['provider_catalog'] }).inspect(sourceProfile.reference); if (binding.status !== 'declared') throw new Error('fixture binding missing');
  await witnessedModelActivation('carryConfiguredModelActivation', f.a, f.options, { schemaVersion: 1, scopeId: 'source', commandId: 'source-active', action: 'activate',
    reference: sourceProfile.reference, catalogRevision: binding.catalogRevision, expectedBinding: binding.binding, expectedRevision: 0 });
  personAtTerminal(sourceContext.config);
  const channelId = sourceProfile.reference.providerId, on = async (root: string, scopeId: string, modelId: string) => { for (const [index, id] of [null, modelId].entries())
    await applyConfiguredModelCatalog(root, { schemaVersion: 1, commandId: `k5-on-${index}`, scopeId, action: 'activate', channelId, modelId: id, expectedRevision: 0 }, f.options); };
  // The fixture's model as a ledger catalog row: a shipped seed's channel and model facts under the fixture's own identities.
  const seed = await readProviderConnectSeed('openai-api'), template = seed.providers[0]!;
  await applyConfiguredModelCatalog(f.a, { schemaVersion: 1, commandId: 'k5-source', scopeId: 'source', action: 'register', catalog: { ...seed, revision: 'k5-source',
    providers: [{ ...template, id: channelId, version: sourceProfile.reference.providerVersion, models: [{ ...template.models[0]!, id: sourceProfile.reference.modelId,
      version: sourceProfile.reference.modelVersion, nativeId: 'native-chat', channelModelId: 'native-chat' }] }] } }, f.options);
  const view = (await inspectConfiguredModelCatalog(f.a, { schemaVersion: 1, scopeId: 'source', channelId }, f.options)).channels[0]!; if (view.access !== 'allowed') throw new Error('fixture catalog missing');
  const carried = view.models.find(row => row.model.id === sourceProfile.reference.modelId && row.model.version === sourceProfile.reference.modelVersion)!; await on(f.a, 'source', carried.modelId);
  const catalogAt = (root: string, scopeId: string) => (commandId: string, model: typeof carried.model) => applyConfiguredModelCatalog(root, { schemaVersion: 1, commandId, scopeId, action: 'register',
    catalog: { schemaVersion: 'client' in view.channel ? 3 : 2, revision: commandId, providers: [{ id: channelId, version: view.providerVersion, channel: view.channel, models: [model] }] } }, f.options);
  const targetCatalog = catalogAt(f.b, 'target'), sourceCatalog = catalogAt(f.a, 'source'); return { sourcePath, authored, sourceProfile, binding, on, carried, targetCatalog, sourceCatalog };
}
