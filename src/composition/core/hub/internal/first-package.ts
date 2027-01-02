import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { BuiltinPackageApplication, FIRST_AGENT_PACKAGE, hubSkillContentOf, verifyBuiltinPackage, HubClientError, assertAuthorityWitness, firstWorkClassId, type AuthorityWitness, type BuiltinAgentPackage, type FirstPackageState } from '#engine/index.js';
import { HubError } from '#domain/index.js';
import { HubArtifactCache, attestLocalInteractiveTerminal, localPrincipalChannel, localPrincipalPeer } from '#adapters/index.js';
import { ErrorRegistry, inspectProductDirectory, type ConfigLoadOptions } from '#platform/index.js';
import { catalogDependencies } from '#composition/core/agent-catalog/index.js';
import { loadConfiguredScopeContext } from '#composition/core/scoped-request/index.js';
import { queryFailure } from '#composition/core/query-errors/index.js';
import { hubStorage } from './application.js';

const ASSETS = new URL('../../../../../assets/agent-catalog/', import.meta.url);
/** This build's package, or an earlier `version` it ships only to put a kept copy back. */
const shippedPackage = (version?: string) => readFile(fileURLToPath(new URL(version === undefined ? 'first-agents.bundle.json' : `first-agents-earlier/${version}.bundle.json`, ASSETS))).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return null; throw error; });
/** Code-level seam for contract tests only: the host passes nothing, and no option, setting, flag or environment value reaches it. */
export interface FirstPackagePorts { readonly product?: BuiltinAgentPackage; readonly readPackage?: (version?: string) => Promise<Uint8Array | null> }
export interface FirstPackageCommand { readonly scopeId: string; readonly commandId: string; readonly previewDigest: string }

const personAtTerminal: AuthorityWitness = { attest: () => attestLocalInteractiveTerminal() };
async function run<T>(root: string, scopeId: string, options: ConfigLoadOptions, ports: FirstPackagePorts, access: 'read' | 'write', work: (app: BuiltinPackageApplication) => Promise<T>): Promise<T> {
  const context = await loadConfiguredScopeContext(root, scopeId, { ...options, heal: false }, access);
  return work(new BuiltinPackageApplication({ catalog: catalogDependencies(context), ...hubStorage(context), product: ports.product ?? FIRST_AGENT_PACKAGE, copyFix: async () => HubArtifactCache.permissionFix(HubArtifactCache.path(await inspectProductDirectory(context.layout, 'artifacts'))),
    readPackage: ports.readPackage ?? shippedPackage, firstWorkClass: async () => firstWorkClassId(context.config.admission?.registry) }));
}
function failure(error: unknown) {
  return error instanceof HubError || error instanceof HubClientError ? ErrorRegistry.createError(error.code) : queryFailure(error);
}
/** A person's decision only: no model, MCP channel, pipe or JSON caller passes the terminal witness, which is asked before any read. */
async function decide(operation: 'trust' | 'install', root: string, command: FirstPackageCommand, options: ConfigLoadOptions, witness: AuthorityWitness, ports: FirstPackagePorts): Promise<FirstPackageState> {
  try {
    await assertAuthorityWitness(`agents.package.${operation}`, localPrincipalChannel() ?? (localPrincipalPeer() ? 'mcp' : undefined), witness);
    return await run(root, command.scopeId, options, ports, 'write', app => app[operation](command));
  } catch (error) { throw failure(error); }
}
/** Read only: what this build ships, what stands in the way and what a card would decide. */
export async function inspectFirstPackage(root: string, scopeId: string, options: ConfigLoadOptions = {}, ports: FirstPackagePorts = {}): Promise<FirstPackageState> {
  try { return await run(root, scopeId, options, ports, 'read', app => app.inspect(scopeId)); } catch (error) { throw failure(error); }
}
export const trustFirstPackagePublisher = (root: string, command: FirstPackageCommand, options: ConfigLoadOptions = {}, witness: AuthorityWitness = personAtTerminal, ports: FirstPackagePorts = {}) =>
  decide('trust', root, command, options, witness, ports);
export const installFirstPackage = (root: string, command: FirstPackageCommand, options: ConfigLoadOptions = {}, witness: AuthorityWitness = personAtTerminal, ports: FirstPackagePorts = {}) =>
  decide('install', root, command, options, witness, ports);
/** `agents setup --verbose`: the signed persona and skill texts a person may read before the cards. Read from the verified package only. */
export async function readFirstPackageText(root: string, scopeId: string, options: ConfigLoadOptions = {}, ports: FirstPackagePorts = {}): Promise<readonly { readonly kind: 'agent' | 'skill'; readonly id: string; readonly text: string }[]> {
  const { state } = await inspectFirstPackage(root, scopeId, options, ports);
  if (state !== 'untrusted' && state !== 'ready' && state !== 'upgrade') return [];
  try {
    const bundle = verifyBuiltinPackage(ports.product ?? FIRST_AGENT_PACKAGE, await (ports.readPackage ?? shippedPackage)() ?? new Uint8Array());
    return bundle.manifest.items.map(item => item.kind === 'agent' ? { kind: item.kind, id: item.agentId, text: item.persona } : { kind: item.kind, id: item.skillId, text: hubSkillContentOf(bundle, item).text });
  } catch (error) { throw failure(error); }
}
