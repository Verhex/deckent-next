import { lstat } from 'node:fs/promises';
import { setupInitCommand } from '#platform/core/errors/index.js';
import { productResourcePath, type ProductLayout, type ProductResource } from './resolve.js';

/** Shared read-only inspection; resolving a location does not create or verify that resource. */
export function inspectProductLayout(layout: ProductLayout) {
  const resources = Object.fromEntries((Object.keys(layout.resources) as ProductResource[])
    .map(resource => [resource, productResourcePath(layout, resource)])) as Record<ProductResource, string>;
  return Object.freeze({ schemaVersion: layout.schemaVersion, layoutRevision: layout.revision,
    root: layout.root, bootstrapConfigPath: layout.bootstrapConfigPath, resources: Object.freeze(resources) });
}
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export type ProductPathInspection = ReturnType<typeof inspectProductLayout>;
/** The setup step a refusal names. The first-run policy command writes the config and the policy only into a project that has neither file
 * (an existing config is never rewritten), so it is named only for a known scope there; otherwise the guided `deckent init`. Read-only. */
export async function setupInitStep(layout: ProductLayout, scopeId: string | null | undefined): Promise<string> {
  const present = (resource: ProductResource) => lstat(productResourcePath(layout, resource)).then(() => true, (error: NodeJS.ErrnoException) => error.code !== 'ENOENT');
  return setupInitCommand(scopeId && !await present('config') && !await present('policy') ? scopeId : null);
}
