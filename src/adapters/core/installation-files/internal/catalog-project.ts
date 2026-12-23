import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { z } from 'zod';
import { projectIdSchema, projectIdentitySchema } from '#domain/index.js';
import { HOST_LIMITS_REGISTRY, prepareProductCompanionPath, productResourcePath, resolveProductLayout, withConfigWriteLock, type ProductLayout } from '#platform/index.js';
import { publishInstallationFile, readPrivateInstallationBytes, settleInstallationFile } from './publication.js';

/**
 * KC-R4 (KC-R4-DESIGN Revision 2, P2): which project a plain installation's configured catalog writes belong to. The guard lives under the
 * installation identity directory (outside the project directory that can disappear) and records only `{schemaVersion:1, projectId:P}` or
 * `projectId:null` (a restore that could not prove its project). The flag lives in a project identity directory published outside a verified
 * fresh installation. Neither supplies an identity, a grant or any hash input; they only refuse a missing, unproven or substituted project.
 */
export const CATALOG_PROJECT_GUARD = 'catalog-project.v1.json', CATALOG_UNPROVEN_FLAG = 'catalog-unproven.v1.json';
const guardSchema = z.strictObject({ schemaVersion: z.literal(1), projectId: projectIdSchema.nullable() });
const flagSchema = z.strictObject({ schemaVersion: z.literal(1) });
export type CatalogProjectGuard = Readonly<{ projectId: string | null }>;
const json = (bytes: Buffer): unknown => JSON.parse(bytes.toString('utf8'));
/** Strict parses (throw on anything else); restore uses them on authenticated archive bytes. */
export const parseCatalogProjectGuard = (bytes: Buffer): CatalogProjectGuard => ({ projectId: guardSchema.parse(json(bytes)).projectId });
export const parseCatalogUnprovenFlag = (bytes: Buffer) => { flagSchema.parse(json(bytes)); };
export const parseProjectIdentityRecord = (bytes: Buffer): string => projectIdentitySchema.parse(json(bytes)).projectId;
export const catalogProjectGuardBytes = (guard: CatalogProjectGuard) => JSON.stringify({ schemaVersion: 1, projectId: guard.projectId }) + '\n';
const request = (directory: string, name: string) => ({ root: directory, path: join(directory, name), maxBytes: HOST_LIMITS_REGISTRY.jsonDocumentReadBytes });
const guardDirectory = (layout: ProductLayout) => productResourcePath(layout, 'installationIdentity');
const projectDirectory = (projectRoot: string) => productResourcePath(resolveProductLayout({ projectRoot }), 'projectIdentity');

/** The guard of this installation layout: null when none was written; a malformed or unsafe guard throws. Bounded, non-mutating. */
export async function readCatalogProjectGuard(layout: ProductLayout): Promise<CatalogProjectGuard | null> {
  const bytes = await readPrivateInstallationBytes(request(guardDirectory(layout), CATALOG_PROJECT_GUARD));
  return bytes && parseCatalogProjectGuard(bytes);
}
/** Whether this project identity directory carries the unproven flag (a malformed flag counts as present). */
export async function hasCatalogUnprovenFlag(directory: string): Promise<boolean> {
  try {
    const bytes = await readPrivateInstallationBytes(request(directory, CATALOG_UNPROVEN_FLAG));
    if (bytes) parseCatalogUnprovenFlag(bytes);
    return bytes !== null;
  } catch { return true; }
}
/** Written into a new project identity directory before its record becomes visible, outside a verified fresh installation. */
export async function publishCatalogUnprovenFlag(directory: string) {
  await publishInstallationFile({ ...request(directory, CATALOG_UNPROVEN_FLAG), transactionId: CATALOG_UNPROVEN_FLAG }, JSON.stringify({ schemaVersion: 1 }) + '\n', true);
}
/**
 * Catalog eligibility of a plain project for configured writes, without mutation: `pinned` (the guard names exactly P), `enrollable` (no guard,
 * no flag: an established pre-upgrade pair) or `refused` (null guard, another project, flag, or unreadable metadata).
 */
export async function catalogProjectEligibility(layout: ProductLayout, projectRoot: string, projectId: string): Promise<'pinned' | 'enrollable' | 'refused'> {
  try {
    const guard = await readCatalogProjectGuard(layout);
    if (guard) return guard.projectId === projectId ? 'pinned' : 'refused';
    return await hasCatalogUnprovenFlag(projectDirectory(projectRoot)) ? 'refused' : 'enrollable';
  } catch { return 'refused'; }
}
/**
 * One-time pin under the installation identity writer lock: both records are checked again under custody and only an identical concurrent
 * enrollment succeeds (exact no-overwrite publication). `expected` is the guard value; a fresh installation pins its verified project with it.
 */
export async function pinCatalogProject(layout: ProductLayout, projectRoot: string, projectId: string | null, lockTimeoutMs?: number, requireUnflagged = true): Promise<boolean> {
  const directory = guardDirectory(layout);
  await prepareProductCompanionPath(layout, 'installationIdentity', '-lock');
  return withConfigWriteLock(directory, async () => {
    try {
      const current = await readPrivateInstallationBytes(request(projectDirectory(projectRoot), 'identity.json'));
      if (projectId !== null && (!current || parseProjectIdentityRecord(current) !== projectId)) return false;
      if (requireUnflagged && projectId !== null && await hasCatalogUnprovenFlag(projectDirectory(projectRoot))) return false;
      if (!await readPrivateInstallationBytes(request(directory, 'identity.json'))) return false;
      await publishInstallationFile({ ...request(directory, CATALOG_PROJECT_GUARD), transactionId: CATALOG_PROJECT_GUARD }, catalogProjectGuardBytes({ projectId }), true);
      return (await readCatalogProjectGuard(layout))?.projectId === projectId;
    } catch { return false; }
  }, lockTimeoutMs);
}
/**
 * KC-R5: the project a fresh installation transaction binds, reserved before its identity exists (guard first, so an interrupted transaction
 * resumes with the same P). KC-R6 (lead decision): an existing unflagged project identity (for example a cloned project folder) is adopted;
 * only a caller whose new ledger holds no effects calls this. Null when it cannot be verified: no installation record, a null or malformed
 * guard, a flagged project identity, or a guard naming another project. Never overwrites a guard.
 */
export async function reserveCatalogProject(layout: ProductLayout, projectRoot: string, lockTimeoutMs?: number): Promise<string | null> {
  const directory = guardDirectory(layout);
  await prepareProductCompanionPath(layout, 'installationIdentity', '-lock');
  return withConfigWriteLock(directory, async () => {
    if (!await readPrivateInstallationBytes(request(directory, 'identity.json'))) return null;
    const guard = await readCatalogProjectGuard(layout), current = await readPrivateInstallationBytes(request(projectDirectory(projectRoot), 'identity.json'));
    if (guard) return guard.projectId !== null && (!current || parseProjectIdentityRecord(current) === guard.projectId) ? guard.projectId : null;
    if (current && await hasCatalogUnprovenFlag(projectDirectory(projectRoot))) return null;
    const projectId = current ? parseProjectIdentityRecord(current) : randomUUID();
    await publishInstallationFile({ ...request(directory, CATALOG_PROJECT_GUARD), transactionId: CATALOG_PROJECT_GUARD }, catalogProjectGuardBytes({ projectId }), true);
    return (await readCatalogProjectGuard(layout))?.projectId === projectId ? projectId : null;
  }, lockTimeoutMs);
}
/** For the transaction that reserved it: a guard publication lost before its temporary was removed. */
export async function settleCatalogProjectGuard(layout: ProductLayout, lockTimeoutMs?: number): Promise<void> {
  const directory = guardDirectory(layout);
  await prepareProductCompanionPath(layout, 'installationIdentity', '-lock');
  await withConfigWriteLock(directory, () => settleInstallationFile({ ...request(directory, CATALOG_PROJECT_GUARD), transactionId: CATALOG_PROJECT_GUARD }, true), lockTimeoutMs);
}
/** KC-R5, read-only: `bound` (guard, record and no flag agree), `legacy` (no guard, an existing unflagged project: a pre-R4 pair; KC-R7: a
 * valid or corrupt unproven flag is no such pair) or `unverifiable`. */
export async function verifyCatalogProjectBinding(layout: ProductLayout, projectRoot: string): Promise<'bound' | 'legacy' | 'unverifiable'> {
  try {
    const guard = await readCatalogProjectGuard(layout), current = await readPrivateInstallationBytes(request(projectDirectory(projectRoot), 'identity.json'));
    const projectId = current ? parseProjectIdentityRecord(current) : null;
    if (!guard) return projectId && !await hasCatalogUnprovenFlag(projectDirectory(projectRoot)) ? 'legacy' : 'unverifiable';
    return guard.projectId !== null && projectId === guard.projectId && !await hasCatalogUnprovenFlag(projectDirectory(projectRoot)) ? 'bound' : 'unverifiable';
  } catch { return 'unverifiable'; }
}
