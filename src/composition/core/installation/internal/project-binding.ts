import { resolve } from 'node:path';
import { FileProjectIdentityStore, reserveCatalogProject, verifyCatalogProjectBinding } from '#adapters/index.js';
import { ErrorRegistry, type BootstrapObservation, type ProductLayout } from '#platform/index.js';

type JournalRecord = NonNullable<BootstrapObservation['record']>;
/** `write`: the binding could not be written or read (retry resumes); `unproven`: an existing or missing project this transaction cannot prove. */
const unavailable = (reason: 'write' | 'unproven', cause?: unknown) => ErrorRegistry.createError('PROJECT_IDENTITY_UNAVAILABLE',
  { params: { binding: 'install', reason }, ...(cause === undefined ? {} : { cause }) });
/** The transaction's origin, from its own first journal entry: it published the first ledger (recorded absent pre-image). Never current files. */
export const createsFirstLedger = (record: JournalRecord) => record.resources.some(resource => resource.resource === 'ledger' && resource.preimageDigest === null);

/**
 * KC-R5: the plain installation's project binding, run by the engine before the journal commits (`replayed` false) and on a committed replay
 * (`replayed` true). Any replay only reads the installation identity (KC-R8); the project binding runs only for a transaction that created
 * the first ledger (`fresh` records that it ran). It reserves P in the installation's
 * catalog guard first (KC-R6: an existing unflagged project, such as a cloned folder, is adopted; the new ledger holds no effects), then
 * creates exactly that project, and commits only when guard, record and the absent flag agree; an interrupted run resumes the same P. A replay only verifies: a lost or substituted project fails, never a new UUID; a committed pre-guard pair (a project and
 * no guard) stays as before. Every unverifiable state fails with `PROJECT_IDENTITY_UNAVAILABLE` (binding: install). Any other transaction
 * keeps the caller's incidental project identity.
 */
export function installationProjectBinding(projectRoot: string, layout: ProductLayout,
  installation: { loadOrCreate(): Promise<unknown>; read(): Promise<{ readonly status: 'available' } | { readonly status: 'unavailable'; readonly reason: string }> }, timeoutMs: number) {
  const binding = { fresh: false, replayed: false, async bindProject(record: JournalRecord, replayed: boolean): Promise<void> {
    // KC-R7/R8: every committed replay (first ledger or not) only reads the installation identity; a lost one stops typed and is never
    // re-created, here or by the caller afterwards (`replayed`). KC-R7b: a missing identity names the restore; an unreadable one keeps the access text.
    if (replayed) {
      binding.replayed = true;
      const read = await installation.read();
      if (read.status !== 'available') throw ErrorRegistry.createError('INSTALLATION_IDENTITY_UNAVAILABLE',
        read.reason === 'not-created' ? { params: { state: 'missing', root: resolve(projectRoot), data: layout.root } } : {});
    }
    if (!createsFirstLedger(record)) return;
    binding.fresh = true;
    if (!replayed) await installation.loadOrCreate();
    let reserved: string | null = null, state: Awaited<ReturnType<typeof verifyCatalogProjectBinding>>;
    try {
      if (!replayed) reserved = await reserveCatalogProject(layout, projectRoot, timeoutMs);
      if (reserved !== null) await new FileProjectIdentityStore(projectRoot, timeoutMs, reserved, { installationLayout: layout, provenance: 'install' }).loadOrCreate();
      state = await verifyCatalogProjectBinding(layout, projectRoot);
    } catch (error) { throw unavailable('write', error); }
    if (replayed ? state !== 'bound' && state !== 'legacy' : reserved === null || state !== 'bound') throw unavailable('unproven');
  },
  /** KC-R9: a committed replay that bound no project (its ledger predates the installation) only reads the project identity too; a lost one
   * fails as unproven and is never re-created. A platform without the storage contract keeps the caller's incidental identity. */
  async readReplayedProject(project: { read(): Promise<{ readonly status: 'available' } | { readonly status: 'unavailable'; readonly reason: string }>; loadOrCreate(): Promise<unknown> }) {
    const read = await project.read();
    if (read.status === 'available') return;
    if (read.reason === 'not-created') throw unavailable('unproven');
    await project.loadOrCreate();
  } };
  return binding;
}
