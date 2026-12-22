import { existsSync, lstatSync } from 'node:fs';
import { lstat, readlink, realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { DOCS_DIR, agentGlobalStateRoots as installationStateRoots, globalStateRoot, PRODUCT_LAYOUT_REGISTRY, productResourcePath, linuxMountAliases, physicalAncestors, pathWithin, relativeInside, resolveProductLayout, type ProductLayout, type ProductResource } from '#platform/index.js';
import { createGlobMatcher, createWorkspaceScope, CREDENTIAL_WORKSPACE_DENY, DEFAULT_WORKSPACE_READ_DENY, MAX_WALK_DEPTH, type WorkspaceScope } from '#adapters/core/workspace-read/index.js';
import { isDirectoryWriteApprovalFloored, isWriteApprovalFloored, isSelfSourceWriteFloored, writablePath } from '#adapters/core/workspace-write/index.js';
import type { SandboxWriteCell, ShellSandboxLayout } from '#adapters/core/host-shell/index.js';
import { type mcpTurnTools, MCP_PROJECT_REGISTRY_PATH } from '#adapters/core/mcp-client/index.js';
import { nativeCliLoginEntries } from '#adapters/core/native-cli-registry/index.js';
import { inspectShellRealmSelection, shippedShellSandboxes, type ShellRealmReport } from '#adapters/core/shell-sandbox-bwrap/index.js';
import { DECK_FILE } from '#engine/index.js';
import { agentTurnWriteFloor, isSelfSourceProject } from './self-source.js';

/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). The only product resources the agent tools may read (TERM-FEEDBACK-1): the installation's configuration, which the model is told about and which names credentials only by reference (the keys live under `approvals`). Details: agent-turn-engine module note. */
export const AGENT_READABLE_PRODUCT_RESOURCES: readonly ProductResource[] = Object.freeze(['config']);
/** The Core read floor plus every product resource of this layout inside the project except the readable ones (TL-C D4, TERM-FEEDBACK-1): the resource, anything under it, its sidecars (`ledger.db-wal`, `terminal-history.jsonl.<pid>.tmp`) and a writer's hidden temporary beside it (`.policy.json.<id>.tmp`). Details: agent-turn-engine module note. */
export function agentWorkspaceDeny(projectRoot: string, layout: ProductLayout, fullAccess = false, env?: Environment): readonly string[] {
  // MODES-3: a full-access turn opens only the repository internals (`.git`: commit, branch, push); credentials and product state stay closed.
  const base = fullAccess ? CREDENTIAL_WORKSPACE_DENY : DEFAULT_WORKSPACE_READ_DENY;
  // MCP-CLIENT: the project's MCP registry widens authority; the agent never reads or writes it (nor a writer's temporary beside it).
  // PRE-8 v2: humans edit `.deck` (vault selection); agents never open it, and its value-free references do not refuse a worker tree.
  return Object.freeze([...base, ...agentProductStateDeny(projectRoot, layout, env), DECK_FILE.fileName, `${DECK_FILE.fileName}.*`, `${MCP_PROJECT_REGISTRY_PATH}*`,
    MCP_PROJECT_REGISTRY_PATH.replace(/[^/]+$/u, name => `.${name}*`)]);
}
/** MODES-3 `edit-authority`: the installation's configuration file inside the project (it decides where policy, bindings and approvals live, the realm and the network), its sidecars and a writer's temporary — never written without the owner's card, full access included. Details: agent-turn-engine module note. */
export function agentAuthorityPaths(projectRoot: string, layout: ProductLayout): (rel: string) => boolean {
  const rel = relativeInside(projectRoot, productResourcePath(layout, 'config'))?.split(sep).join('/');
  if (!rel) return () => false;
  const slash = rel.lastIndexOf('/'), matchers = [`${rel}*`, `${rel.slice(0, slash + 1)}.${rel.slice(slash + 1)}*`].map(createGlobMatcher);
  return path => matchers.some(match => match(path));
}
// Resolve only the named roots, retaining absent suffixes. Never treat a dangling link as an absent directory.
async function stateAddress(root: string): Promise<string> {
  let parent = root;
  for (let depth = 0; depth <= MAX_WALK_DEPTH; depth++) {
    try { return join(await realpath(parent), relative(parent, root)); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || dirname(parent) === parent) throw error;
      const entry = await lstat(parent).catch((failure: NodeJS.ErrnoException) => {
        if (failure.code !== 'ENOENT') throw failure;
        return null;
      });
      if (!entry) { parent = dirname(parent); continue; }
      if (!entry.isSymbolicLink()) throw error;
      const link = await readlink(parent);
      // Preserve kernel traversal of existing links. A dangling chain with unresolved '..' is ambiguous.
      if (link.split(sep).includes('..')) throw error;
      root = resolve(await realpath(dirname(parent)), link, relative(parent, root));
      parent = root;
    }
  }
  throw new RangeError();
}

type AgentFloor = NonNullable<ShellSandboxLayout['hardFloor']> & { readonly editDenied: (workspace: string, rel: string) => Promise<boolean> };
/** OPEN-SANDBOX (owner MODES-3 checkpoint 4): the hard floor of a full-access turn's open shell view (`ShellSandboxLayout.hardFloor`). Details: agent-turn-engine module note. */
export function agentShellHardFloor(projectRoot: string, layout: ProductLayout, environments: readonly Environment[]): AgentFloor {
  const bootstrap = dirname(layout.bootstrapConfigPath), rel = relative(bootstrap, projectRoot);
  const globals = agentGlobalStateRoots(environments);
  const roots = [join(projectRoot, dirname(MCP_PROJECT_REGISTRY_PATH)), layout.root, ...(rel === '' || !rel.startsWith('..') && !isAbsolute(rel) ? [] : [bootstrap]), ...globals];
  const credentials = CREDENTIAL_WORKSPACE_DENY.map(createGlobMatcher);
  const inProject = (path: string) => relative(projectRoot, path).split(sep).join('/'), resources = Object.keys(layout.resources) as ProductResource[];
  // P5a: a global state root's own registry resources (the CLI compile cache, `state/…`) are product paths too when that root lies in the project.
  const layouts = [layout, resolveProductLayout({ projectRoot }), ...globals.map(globalLayout)];
  const products = [...layouts.flatMap(each => resources.map(resource => inProject(productResourcePath(each, resource)))),
    inProject(layout.root), inProject(layout.bootstrapConfigPath), MCP_PROJECT_REGISTRY_PATH, ...DEFAULT_WORKSPACE_READ_DENY.filter(pattern => pattern.startsWith(`${dirname(MCP_PROJECT_REGISTRY_PATH)}/`)).map(pattern => pattern.split('/*')[0]!)];
  // An approval names an edit, never a permanent exception. Reobserve at planning and at the file effect.
  const names = Object.freeze([...new Set(roots)]), observed = new Set([...names, bootstrap]), currentGlobals = () => agentGlobalStateRoots(environments);
  const owned = [...new Set([...Object.values(layout.resources), basename(layout.bootstrapConfigPath), basename(MCP_PROJECT_REGISTRY_PATH)])]
    .flatMap(entry => [entry, join(dirname(entry), '.' + basename(entry))]);
  const editDenied = async (workspace: string, rel: string) => {
    const target = join(workspace, rel), installations = new Set([...globals, ...currentGlobals()]);
    try {
      const containsTarget = await physicalAncestors(target), addresses: string[] = [];
      for (const name of new Set([...observed, ...installations])) {
        const address = await stateAddress(name), suffix = relativeInside(address, target);
        if (suffix === null) {
          if (await containsTarget(address)) return true;
          addresses.push(address);
          continue;
        }
        if (installations.has(name) && pathWithin(workspace, address)) return true;
        if (address !== resolve(name) && owned.some(entry => suffix.startsWith(entry))) return true;
      }
      // A bind of just a subtree omits the state root from the visible ancestor chain.
      for (const alias of await linuxMountAliases(addresses, target)) if (await containsTarget(alias)) return true;
      return false;
    } catch { return true; }
  };
  // A bind follows a link and cannot pin the link's own directory entry. Refuse before preparing any mount points.
  const openSafe = async () => {
    try {
      if (currentGlobals().some(root => !globals.includes(root))) return false;
      for (const name of observed) if (await stateAddress(name) !== resolve(name)) return false;
      return true;
    } catch { return false; }
  };
  return Object.freeze({ roots: names, editDenied, openSafe, homeDenied: (path: string) => credentials.some(match => match(path)), product: (path: string) =>
    products.some(product => product === path || product.startsWith(`${path}/`) || path.startsWith(`${product}/`)) });
}
/** Astra 2486 P1: a write set keeps a sealed in-project root (`.deckent`) inside the overlay, so its entries are refused here unless they lie in the owner-Y exception — the root's `docs` subtree (creatable) or another EXISTING non-product, non-link subdirectory; the root's own names and product paths never reach the host from a write set. Details: agent-turn-engine module note. */
export function sealedRootEntryRefused(projectRoot: string, hardFloor: ReturnType<typeof agentShellHardFloor>): (rel: string) => boolean {
  const inside = hardFloor.roots.flatMap(root => relativeInside(projectRoot, root)?.split(sep).join('/') || []);
  return rel => inside.some(root => {
    if (rel !== root && !rel.startsWith(`${root}/`)) return false;
    const child = rel.slice(root.length + 1).split('/')[0] ?? '', dir = `${root}/${child}`;
    if (dir === DOCS_DIR) return false;
    if (!child || rel === dir || hardFloor.product?.(dir)) return true;
    try { const info = lstatSync(join(projectRoot, dir)); return !info.isDirectory(); } catch { return true; }
  });
}
type Environment = Readonly<Record<string, string | undefined>>;
/** The global state roots of the configuration and process environments: each one's resolved root and the conventional `~/.deckent`, which is protected even before it exists (P5a, lead 2026-10-31: nothing can be planted for a later default-root CLI). Details: agent-turn-engine module note. */
export function agentGlobalStateRoots(environments: readonly Environment[]): string[] {
  return installationStateRoots(environments);
}
/** Registry-derived login identity names only; shell checks their metadata, never their contents. */
export function agentLoginIdentityPaths(roots: readonly string[]): string[] {
  const names = nativeCliLoginEntries().flatMap(({ id, names }) => names.map(name => join(PRODUCT_LAYOUT_REGISTRY.resources.headlessLogins, id, name)));
  return roots.flatMap(root => names.map(name => join(root, name)));
}
const globalLayout = (root: string) => resolveProductLayout({ projectRoot: root, root, bootstrapConfigPath: join(root, PRODUCT_LAYOUT_REGISTRY.resources.config) });
/** Project-relative POSIX paths of the product's protected resources inside the project. */
function agentProductStatePaths(projectRoot: string, layout: ProductLayout): readonly string[] {
  return Object.freeze((Object.keys(layout.resources) as ProductResource[]).filter(resource => !AGENT_READABLE_PRODUCT_RESOURCES.includes(resource)).flatMap(resource => {
    const rel = relativeInside(projectRoot, productResourcePath(layout, resource));
    return rel ? [rel.split(sep).join('/')] : [];
  }));
}
/** The deny patterns of the product's own state: each protected resource, anything under it, its sidecars and a writer's hidden temporary; a shell command naming one of these is refused outright — no approval opens product management (owner F2, Astra 2162). Details: agent-turn-engine module note. */
export function agentProductStateDeny(projectRoot: string, layout: ProductLayout, env: Environment = process.env): readonly string[] {
  const globals = agentGlobalStateRoots([env, process.env]);
  const paths = [layout, ...globals.map(globalLayout)].flatMap(each => agentProductStatePaths(projectRoot, each));
  const globalDeny = globals.flatMap(root => {
    const rel = relativeInside(projectRoot, root)?.split(sep).join('/');
    return rel === '' ? ['**'] : rel ? [rel, `${rel}/**`] : [];
  });
  return Object.freeze([...globalDeny, ...[...new Set(paths)].flatMap(path => {
    const slash = path.lastIndexOf('/');
    return [`${path}*`, `${path}/**`, `${path.slice(0, slash + 1)}.${path.slice(slash + 1)}*`];
  })]);
}

/** The edit path rules for one write-set path: a denied path (`writablePath`), the configuration file (`edit-authority`), the write floor (`edit-floor`), the additional self-source floor (`edit-self-source`), else `edit`. Details: agent-turn-engine module note. */
export function classifySandboxWritePath(scope: WorkspaceScope, authority: (rel: string) => boolean, rel: string,
  kind: 'write' | 'delete' | 'rmdir' | 'mkdir', selfSource = false): SandboxWriteCell | 'denied' {
  const directory = kind === 'rmdir' || kind === 'mkdir', lexical = writablePath(scope, rel);
  if (!lexical.ok || lexical.rel !== rel || (directory && scope.denied(`${rel}/`))) return 'denied';
  return authority(rel) ? 'edit-authority' : (directory ? isDirectoryWriteApprovalFloored(rel) : isWriteApprovalFloored(rel)) ? 'edit-floor' : selfSource && (isSelfSourceWriteFloored(rel) || directory && isSelfSourceWriteFloored(`${rel}/-`)) ? 'edit-self-source' : 'edit';
}

/** The configured data root as a project-relative POSIX path, or undefined when it is the project or lies outside it (`ShellSandboxLayout.dataRoot`). */
export function agentDataRootRel(projectRoot: string, layout: ProductLayout): string | undefined {
  return relativeInside(projectRoot, layout.root)?.split(sep).join('/') || undefined;
}
/** SANDBOX-SPAWN (2026-10-18): a turn's shell sandbox layout — one derivation for the turn and doctor's self-test, so doctor runs the view a call gets. */
export function agentShellSandboxLayout(projectRoot: string, layout: ProductLayout, scope: WorkspaceScope, writeFloor: (rel: string) => boolean, fullAccess: boolean, scratchDir: string | null,
  env: Readonly<Record<string, string | undefined>>): ShellSandboxLayout & { readonly hardFloor: AgentFloor } {
  const dataRoot = agentDataRootRel(projectRoot, layout);
  return { project: scope, scratchDir, writeFloor, ...(dataRoot ? { dataRoot } : {}), ...(fullAccess ? { repositoryWritable: true } : {}), hardFloor: agentShellHardFloor(projectRoot, layout, [env, process.env]) };
}
/** Doctor's realm report and sandbox self-test with a standart turn's own layout (no scratch area); it runs once every state root exists (the view creates missing ones; doctor writes nothing) — P5a: an absent conventional `~/.deckent` other than the configured root (a turn creates it 0700 to seal it) is left out of the fixed self-test's view instead. */
export async function inspectAgentShellRealm(input: { readonly mode: ShellRealmReport['mode']; readonly stateDir: string | null; readonly projectRoot: string; readonly layout: ProductLayout;
  readonly env: Readonly<Record<string, string | undefined>> }): Promise<ShellRealmReport> {
  const { projectRoot, layout, env } = input, scope = await createWorkspaceScope(projectRoot, agentWorkspaceDeny(projectRoot, layout, false, env));
  const writeFloor = agentTurnWriteFloor(agentAuthorityPaths(projectRoot, layout), false, await isSelfSourceProject(projectRoot));
  const sandbox = agentShellSandboxLayout(projectRoot, layout, scope, writeFloor, false, null, env), absent = new Set([env, process.env].map(each => each['HOME'] ? globalStateRoot({ HOME: each['HOME'] }) : null).filter(root => root && root !== globalStateRoot(env) && !existsSync(root)));
  const tested = { ...sandbox, hardFloor: { ...sandbox.hardFloor, roots: sandbox.hardFloor.roots.filter(root => !absent.has(root)) } };
  return inspectShellRealmSelection({ mode: input.mode, stateDir: input.stateDir, project: scope, sandboxes: shippedShellSandboxes(tested), ...(tested.hardFloor.roots.every(root => existsSync(root)) ? { selfTest: { environment: env } } : {}) });
}

/** Long-lived MCP launches mark projectReadOnly only in an enforcing sandbox; host, remote and fallback launches cannot attest it. */
export function agentMcpToolScope(mcp: Pick<ReturnType<typeof mcpTurnTools>, 'specs' | 'prompt' | 'entry'> | null, subscription: boolean) {
  const refused = new Set<string>(), specs = (mcp?.specs ?? []).filter(spec => {
    const entry = mcp?.entry(spec.name);
    if (!subscription || entry?.projectReadOnly === true) return true;
    refused.add(entry?.server ?? spec.name); return false;
  });
  const names = new Set(specs.map(spec => spec.name));
  return { specs, prompt: mcp?.prompt.filter(entry => names.has(entry.name)) ?? null,
    notices: [...refused].map(name => ({ kind: 'not-decided' as const, name, code: 'SUBSCRIPTION_HOST_MCP_REFUSED' })) };
}
