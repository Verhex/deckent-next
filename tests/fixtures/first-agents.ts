import { ed25519Signer, generateEd25519Pair, type Ed25519Signer } from '#platform/index.js';
import { BuiltinPackageApplication, FIRST_AGENT_PACKAGE, builtinAgentPackageSchema, type BuiltinAgentPackage, type BuiltinPackageDependencies } from '#engine/core/hub-client/index.js';
import { signPackage } from '../../scripts/agent-package.mjs';
import { fixture } from './hub-client.js';

/** A key that lives only in this process, made again for every run. */
export function throwawaySigner(): Ed25519Signer { const pair = generateEd25519Pair(); try { return ed25519Signer(pair.pkcs8); } finally { pair.pkcs8.fill(0); } }
/** A build that carries no publisher key, whatever the real record says today. */
export const keylessProduct: BuiltinAgentPackage = builtinAgentPackageSchema.parse({ ...FIRST_AGENT_PACKAGE, publisher: null, manifestDigest: null });
/** The real package sources signed with a throwaway key, and the product record that accepts exactly that. */
export async function signedFirstAgents(signer = throwawaySigner(), root?: string) {
  const signed = await signPackage({ ...(root ? { root } : {}), signer, name: 'Test publisher', atMs: 100 }) as { bytes: Uint8Array; values: Pick<BuiltinAgentPackage, 'manifestDigest' | 'publisher'>; keyId: string };
  return { ...signed, signer, product: builtinAgentPackageSchema.parse({ ...FIRST_AGENT_PACKAGE, ...signed.values }) };
}
export async function firstAgents(extra: Partial<BuiltinPackageDependencies> = {}) {
  const f = await fixture(), signed = await signedFirstAgents(), catalog = { ...f.catalog, workClassIds: async () => ['feature', 'small'] };
  const deps: BuiltinPackageDependencies = { catalog, openStore: f.deps.openStore, artifacts: f.deps.artifacts, product: signed.product, readPackage: async () => signed.bytes, firstWorkClass: async () => 'feature', ...extra };
  const at = (more: Partial<BuiltinPackageDependencies> = {}) => new BuiltinPackageApplication({ ...deps, ...more }), app = at();
  const command = async (commandId: string, previewDigest?: string) => ({ scopeId: 's', commandId, previewDigest: previewDigest ?? (await app.inspect('s')).previewDigest ?? '0'.repeat(64) });
  return { ...f, catalog, deps, signed, at, app, command, trust: async () => app.trust(await command('trust')) };
}
