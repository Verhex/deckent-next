import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { ed25519Signer, generateEd25519Pair, type Ed25519Signer } from '#platform/index.js';
import { BuiltinPackageApplication, builtinAgentPackageSchema, type BuiltinAgentPackage, type BuiltinPackageDependencies } from '#engine/core/hub-client/index.js';
import { signPackage } from '../../scripts/agent-package.mjs';
import { fixture } from './hub-client.js';

/** A key that lives only in this process, made again for every run. */
export function throwawaySigner(): Ed25519Signer { const pair = generateEd25519Pair(); try { return ed25519Signer(pair.pkcs8); } finally { pair.pkcs8.fill(0); } }
const member = (kind: 'agent' | 'skill', id: string, purpose = id, availability = 'ready') => ({ kind, id, version: 1, purposeKey: `agents.package.purpose.${purpose}`, availability });
/** The product record before the first signature. Written out here: the real one gets a publisher, a later version and a history, and these tests do not follow it. */
export const keylessProduct: BuiltinAgentPackage = builtinAgentPackageSchema.parse({ schemaVersion: 1, packageId: 'deckent/first-agents', version: '1.0.0', manifestDigest: null, publisher: null, released: [], revoked: { keyIds: [], packages: [] }, firstKindHint: 'feature',
  members: [member('skill', 'bounded-work'), member('skill', 'independent-review'), member('skill', 'outcome-walk'), member('agent', 'deckent-author', 'author'), member('agent', 'deckent-reviewer', 'reviewer', 'waits-reviewer-step'), member('agent', 'deckent-walker', 'walker', 'waits-walker-step')] });
/** A source tree of its own for that record: the real texts, as version 1.0.0 and never signed. */
export const firstAgentsRoot = mkdtempSync(join(tmpdir(), 'dn-first-agents-base-'));
process.once('exit', () => { rmSync(firstAgentsRoot, { recursive: true, force: true }); });
const SOURCES = 'assets/agent-catalog/first-agents', RECORD = join(firstAgentsRoot, 'src/engine/core/hub-client/internal/first-agents.json');
cpSync(SOURCES, join(firstAgentsRoot, SOURCES), { recursive: true }); mkdirSync(dirname(RECORD), { recursive: true }); writeFileSync(RECORD, JSON.stringify(keylessProduct));
writeFileSync(join(firstAgentsRoot, SOURCES, 'source.json'), JSON.stringify({ ...JSON.parse(readFileSync(join(SOURCES, 'source.json'), 'utf8')) as object, version: '1.0.0' }));
/** The real package sources signed with a throwaway key, and the product record that accepts exactly that. */
export async function signedFirstAgents(signer = throwawaySigner(), root = firstAgentsRoot) {
  const signed = await signPackage({ root, signer, name: 'Test publisher', atMs: 100 }) as { bytes: Uint8Array; values: Pick<BuiltinAgentPackage, 'manifestDigest' | 'publisher'>; keyId: string };
  return { ...signed, signer, product: builtinAgentPackageSchema.parse({ ...keylessProduct, ...signed.values }) };
}
export async function firstAgents(extra: Partial<BuiltinPackageDependencies> = {}) {
  const f = await fixture(), signed = await signedFirstAgents(), catalog = { ...f.catalog, workClassIds: async () => ['feature', 'small'] };
  const deps: BuiltinPackageDependencies = { catalog, openStore: f.deps.openStore, artifacts: f.deps.artifacts, product: signed.product, readPackage: async () => signed.bytes, firstWorkClass: async () => 'feature', ...extra };
  const at = (more: Partial<BuiltinPackageDependencies> = {}) => new BuiltinPackageApplication({ ...deps, ...more }), app = at();
  const command = async (commandId: string, previewDigest?: string) => ({ scopeId: 's', commandId, previewDigest: previewDigest ?? (await app.inspect('s')).previewDigest ?? '0'.repeat(64) });
  return { ...f, catalog, deps, signed, at, app, command, trust: async () => app.trust(await command('trust')) };
}
