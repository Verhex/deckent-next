import { loadConfig, type ConfigLoadOptions } from '#platform/index.js';
import { ModelInvocationStoreError, type PolicySource, type ScopeAccess } from '#engine/index.js';
import type { LocalPeerIdentity } from '#adapters/index.js';
import { loadConfiguredScopeContext, loadConfiguredPeerScopeContext, type FirstUse } from '#composition/core/scoped-request/index.js';
import { contextPolicySource } from '#composition/core/policy/index.js';
export async function loadInvocationContext(projectRoot: string, scopeId: string, options: ConfigLoadOptions, access: ScopeAccess, firstUse: FirstUse = 'create') {
  const context = await loadConfiguredScopeContext(projectRoot, scopeId, options, access, undefined, undefined, firstUse);
  return withFreshPolicy(projectRoot, options, context);
}
export async function loadPeerInvocationContext(projectRoot: string, scopeId: string, options: ConfigLoadOptions, peer: LocalPeerIdentity,
  access: ScopeAccess) {
  const context = await loadConfiguredPeerScopeContext(projectRoot, scopeId, options, peer, access);
  return withFreshPolicy(projectRoot, options, context);
}
function withFreshPolicy(projectRoot: string, options: ConfigLoadOptions, context: Awaited<ReturnType<typeof loadConfiguredScopeContext>>) {
  const layoutIdentity = JSON.stringify(context.layout);
  return Object.freeze({ ...context,
    policy: contextPolicySource(context) as PolicySource,
    async freshConfig() {
      const config = await loadConfig(projectRoot, { ...options, heal: false });
      if (JSON.stringify(config.productLayout) !== layoutIdentity) throw new ModelInvocationStoreError('MODEL_INVOCATION_UNAVAILABLE');
      return config;
    },
  });
}
