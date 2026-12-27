import { CodedError } from '#platform/core/errors/index.js';
import { createHash } from 'node:crypto';
import { posix, win32 } from 'node:path';
import { hasGlobWildcard, PRODUCT_LAYOUT_REGISTRY as registry } from '#platform/core/common/index.js';

export type ProductResource = keyof typeof registry.resources;
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export interface ProductLayoutInput {
  readonly projectRoot: string;
  readonly bootstrapConfigPath?: string;
  readonly root?: string;
  readonly platform?: 'posix' | 'win32';
  readonly resources?: Partial<Record<ProductResource, string>>;
}
export interface ProductLayout {
  readonly schemaVersion: number;
  readonly revision: string;
  readonly bootstrapConfigPath: string;
  readonly root: string;
  readonly platform: 'posix' | 'win32';
  readonly resources: Readonly<Record<ProductResource, string>>;
}
export class LayoutError extends CodedError {
  /** `LAYOUT_PATH_UNEXPRESSIBLE` (Astra 2166): the project root, the data root or the bootstrap configuration path holds a `*` or `?`, which the
   * workspace deny language cannot name literally — the product state under it could not be protected, so the layout is refused (brackets and
   * braces are literal in that language and stay accepted). */
  constructor(override readonly code: 'LAYOUT_VERSION_UNSUPPORTED' | 'LAYOUT_ROOT_INVALID' | 'LAYOUT_RESOURCE_INVALID' | 'LAYOUT_RESOURCE_UNKNOWN' | 'LAYOUT_PATH_UNEXPRESSIBLE') { super(code); }
}
const hasControl = (value: string) => [...value].some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127);
/** The folder of the permit epoch, under `approvals`. No configured resource may name it: it would be overwritten there, or carried into a backup. */
export const PERMIT_EPOCH_DIRECTORY = '.permit-epoch';
const isFixedResource = (resource: string) => registry.fixedResources.includes(resource);
function relativeResource(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !value || value.includes('\\') || value.includes(':') || hasControl(value) || /[<>|?*]/.test(value)
    || value.split('/').some(segment => !segment || segment === '.' || segment === '..' || segment.toLowerCase() === PERMIT_EPOCH_DIRECTORY || /[. ]$/.test(segment)
      || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(segment))) throw new LayoutError('LAYOUT_RESOURCE_INVALID');
}
/** Pure location resolution: no mkdir, migration, environment reads or implicit cwd. */
export function resolveProductLayout(input: ProductLayoutInput): ProductLayout {
  const platform = input.platform ?? 'posix', api = platform === 'win32' ? win32 : posix;
  if (!api.isAbsolute(input.projectRoot) || hasControl(input.projectRoot)
    || (input.root !== undefined && (!api.isAbsolute(input.root) || hasControl(input.root)))) throw new LayoutError('LAYOUT_ROOT_INVALID');
  const root = api.normalize(input.root ?? api.join(input.projectRoot, registry.rootName));
  if (hasGlobWildcard(input.projectRoot) || hasGlobWildcard(root)) throw new LayoutError('LAYOUT_PATH_UNEXPRESSIBLE');
  const resources = { ...registry.resources };
  for (const [key, value] of Object.entries(input.resources ?? {})) {
    if (isFixedResource(key)) throw new LayoutError('LAYOUT_RESOURCE_INVALID');
    if (!Object.hasOwn(resources, key)) throw new LayoutError('LAYOUT_RESOURCE_UNKNOWN');
    relativeResource(value); resources[key as ProductResource] = value;
  }
  for (const value of Object.values(resources)) {
    relativeResource(value);
  }
  const bootstrapConfigPath = input.bootstrapConfigPath ?? api.join(input.projectRoot, registry.rootName,
    resources[registry.bootstrapResource as ProductResource]);
  if (!api.isAbsolute(bootstrapConfigPath) || hasControl(bootstrapConfigPath)) throw new LayoutError('LAYOUT_ROOT_INVALID');
  const normalizedBootstrapConfigPath = api.normalize(bootstrapConfigPath);
  if (hasGlobWildcard(normalizedBootstrapConfigPath)) throw new LayoutError('LAYOUT_PATH_UNEXPRESSIBLE');
  const resourcePath = (resource: ProductResource) => {
    if (resource === registry.bootstrapResource) return normalizedBootstrapConfigPath;
    const relative = isFixedResource(resource) ? registry.resources[resource] : resources[resource];
    return api.join(isFixedResource(resource) ? api.dirname(normalizedBootstrapConfigPath) : root, ...relative.split('/'));
  };
  const seen = new Set<string>();
  for (const resource of Object.keys(resources) as ProductResource[]) {
    const path = resourcePath(resource);
    const identity = platform === 'win32' ? path.toLowerCase() : path;
    if (seen.has(identity)) throw new LayoutError('LAYOUT_RESOURCE_INVALID');
    seen.add(identity);
  }
  const snapshot = { bootstrapConfigPath: normalizedBootstrapConfigPath, schemaVersion: registry.schemaVersion, root, platform, resources: Object.freeze(resources) };
  const revision = createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
  return Object.freeze({ ...snapshot, revision });
}
/**
 * G2-1 (analysis 2026-10-18, owner-approved): the data root's own ignore rule, so `git add -A` in a project never commits the approval integrity
 * key, the ledger, the policy or the sessions. Every top-level entry is product state except `docs` — the project's tracked documents (owner
 * decision Y 2026-09-30, the write floor's same exception); anchored patterns leave what lies under `docs` to the project's own rules.
 */
export const PRODUCT_DATA_ROOT_IGNORE = '/*\n!/docs/\n';
export function productDataRootIgnorePath(layout: ProductLayout): string { return (layout.platform === 'win32' ? win32 : posix).join(layout.root, '.gitignore'); }
/** Callers retain this snapshot throughout one operation; config reload produces a new snapshot. */
export function productResourcePath(layout: ProductLayout, resource: ProductResource): string {
  if (layout.schemaVersion !== registry.schemaVersion) throw new LayoutError('LAYOUT_VERSION_UNSUPPORTED');
  if (!Object.hasOwn(layout.resources, resource)) throw new LayoutError('LAYOUT_RESOURCE_UNKNOWN');
  if (resource === registry.bootstrapResource) return layout.bootstrapConfigPath;
  const relative = isFixedResource(resource) ? registry.resources[resource] : layout.resources[resource]; relativeResource(relative);
  const api = layout.platform === 'win32' ? win32 : posix;
  return api.join(isFixedResource(resource) ? api.dirname(layout.bootstrapConfigPath) : layout.root, ...relative.split('/'));
}
