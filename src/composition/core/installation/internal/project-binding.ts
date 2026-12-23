import { resolve } from 'node:path';
import { FileProjectIdentityStore, readCatalogProjectGuard, reserveCatalogProject, settleCatalogProjectGuard, verifyCatalogProjectBinding, type FileInstallationIdentityStore } from '#adapters/index.js';
import { ErrorRegistry, type BootstrapObservation, type ProductLayout } from '#platform/index.js';
import { policyTemplateRecovery } from '#engine/index.js';

type JournalRecord = NonNullable<BootstrapObservation['record']>;
/** `write`: the binding could not be written or read (retry resumes); `unproven`: an existing or missing project this transaction cannot prove. */
const unavailable = (reason: 'write' | 'unproven', cause?: unknown) => ErrorRegistry.createError('PROJECT_IDENTITY_UNAVAILABLE',
  { params: { binding: 'install', reason }, ...(cause === undefined ? {} : { cause }) });
/** The transaction's origin, from its own first journal entry: it published the first ledger (recorded absent pre-image). Never current files. */
export const createsFirstLedger = (record: JournalRecord) => record.resources.some(resource => resource.resource === 'ledger' && resource.preimageDigest === null);

/**
 * REV-267-r4: this same transaction lost between creating a record's name and publishing its content. Its pending record is the proof: the
 * installation identity it reserved (recorded absent at open) and the project its catalog guard names are published; a committed record, another
 * transaction, an older record, a flagged directory or anything else found there keeps today's refusal.
 */
export async function completeInterruptedPublication(projectRoot: string, layout: ProductLayout, record: BootstrapObservation['record'], transactionId: string,
  installation: FileInstallationIdentityStore, timeoutMs: number): Promise<void> {
  const recovery = record?.phase === 'pending' && record.transactionId === transactionId ? policyTemplateRecovery(record.recovery) : null;
  if (!recovery) return;
  if (recovery.reservation) await installation.completeInterrupted(recovery.reservation.installationId);
  await settleCatalogProjectGuard(layout, timeoutMs);
  // Only a transaction that created the first ledger binds a project (as `bindProject` below does).
  const project = createsFirstLedger(record!) ? (await readCatalogProjectGuard(layout))?.projectId : null;
  if (project) await new FileProjectIdentityStore(projectRoot, timeoutMs, project, { installationLayout: layout, provenance: 'install' }).completeInterrupted();
}
/**
 * KC-R5: the plain installation's project binding, run by the engine before the journal commits (`replayed` false) and on a committed replay
 * (`replayed` true). Any replay only reads the identities (KC-R8/R9); before its commit every plain transaction publishes them (KC-R10). The
 * project binding runs only for a transaction that created the first ledger. It reserves P in the installation's
 * catalog guard first (KC-R6: an existing unflagged project, such as a cloned folder, is adopted; the new ledger holds no effects), then
 * creates exactly that project, and commits only when guard, record and the absent flag agree; an interrupted run resumes the same P. A replay only verifies: a lost or substituted project fails, never a new UUID; a committed pre-guard pair (a project and
 * no guard) stays as before. Every unverifiable state fails with `PROJECT_IDENTITY_UNAVAILABLE` (binding: install). A transaction over an
 * existing ledger publishes the caller's incidental project identity (unproven flag when it creates one; no guard, no new ownership).
 */
type IdentityStore = { loadOrCreate(reservedId?: string): Promise<unknown>;
  read(): Promise<{ readonly status: 'available' } | { readonly status: 'unavailable'; readonly reason: 'not-created' | 'unsupported' }> };
export function installationProjectBinding(projectRoot: string, layout: ProductLayout, installation: IdentityStore, project: IdentityStore, timeoutMs: number) {
  return { async bindProject(record: JournalRecord, replayed: boolean): Promise<void> {
    // RESUME-REGISTER REVISE-1: a first publication uses the identifier this transaction reserved in its record (an existing identity is kept as it is).
    const reserved = policyTemplateRecovery(record.recovery)?.reservation?.installationId;
    // KC-R7/R8: every committed replay (first ledger or not) only reads the installation identity; a lost one stops typed and is never
    // re-created. KC-R7b: a missing identity names the restore; an unreadable one keeps the access text.
    if (replayed) {
      const read = await installation.read();
      if (read.status !== 'available') throw ErrorRegistry.createError('INSTALLATION_IDENTITY_UNAVAILABLE',
        read.reason === 'not-created' ? { params: { state: 'missing', root: resolve(projectRoot), data: layout.root } } : {});
    }
    if (!createsFirstLedger(record)) {
      // KC-R10: a transaction over an existing ledger binds no project, yet publishes the installation identity and the caller's incidental
      // project identity before its commit, so an interrupted run resumes with the same command and keeps what it published. KC-R9: its
      // committed replay only reads the project identity; only a platform without the storage contract keeps the incidental creation.
      if (!replayed) { await installation.loadOrCreate(reserved); await project.loadOrCreate(); return; }
      const read = await project.read();
      if (read.status === 'available') return;
      if (read.reason === 'unsupported') { await project.loadOrCreate(); return; }
      throw unavailable('unproven');
    }
    if (!replayed) await installation.loadOrCreate(reserved);
    let reservedProject: string | null = null, state: Awaited<ReturnType<typeof verifyCatalogProjectBinding>>;
    try {
      if (!replayed) reservedProject = await reserveCatalogProject(layout, projectRoot, timeoutMs);
      if (reservedProject !== null) await new FileProjectIdentityStore(projectRoot, timeoutMs, reservedProject, { installationLayout: layout, provenance: 'install' }).loadOrCreate();
      state = await verifyCatalogProjectBinding(layout, projectRoot);
    } catch (error) { throw unavailable('write', error); }
    if (replayed ? state !== 'bound' && state !== 'legacy' : reservedProject === null || state !== 'bound') throw unavailable('unproven');
  } };
}
