import { randomUUID } from 'node:crypto';
import { projectIdentitySchema, type ProjectIdentity } from '#domain/index.js';
import { ProjectIdentityError, type ProjectIdentityStore, type IdentityRead } from '#engine/index.js';
import { resolveProductLayout, type ProductLayout } from '#platform/index.js';
import { IdentityFile } from './identity-file.js';
import { publishCatalogUnprovenFlag, readCatalogProjectGuard } from './catalog-project.js';

/** KC-R4: a first publication that may be implicit (service start, scoped write) states its installation layout and provenance. Under a positive
 * catalog guard a missing project is refused before any directory exists (never re-created); outside a verified fresh installation the new
 * directory carries the unproven flag before its UUID becomes visible. Without this option (attachment, tests) nothing changes. */
export interface ProjectIdentityCatalog { readonly installationLayout: ProductLayout; readonly provenance: 'install' | 'incidental' }
/** The fixed anchor travels with the project, independently of its execution data root. */
export class FileProjectIdentityStore implements ProjectIdentityStore {
  constructor(private readonly projectRoot: string, private readonly lockTimeoutMs?: number, private readonly initialProjectId?: string,
    private readonly catalog?: ProjectIdentityCatalog) {}
  async read(): Promise<IdentityRead<ProjectIdentity>> {
    // The storage custody contract is POSIX-only; an optional metadata read must not block commands.
    if (process.platform === 'win32') return { status: 'unavailable', reason: 'unsupported' };
    const value = await this.load(false);
    return value ? { status: 'available', value } : { status: 'unavailable', reason: 'not-created' };
  }
  async loadOrCreate() { return (await this.load(true))!; }
  /** `IdentityFile.completeInterrupted` for the project this installation transaction reserved in its catalog guard. */
  async completeInterrupted(): Promise<void> { await this.run(file => file.completeInterrupted()); }
  private load(create: boolean) { return this.run(file => create ? file.loadOrCreate() : file.load()); }
  private async run<R>(work: (file: IdentityFile<ProjectIdentity, void>) => Promise<R>): Promise<R> {
    try {
      const file = new IdentityFile(resolveProductLayout({ projectRoot: this.projectRoot }), 'projectIdentity', {
        parse: value => projectIdentitySchema.parse(value),
        create: () => projectIdentitySchema.parse({ schemaVersion: 1, projectId: this.initialProjectId ?? randomUUID() }),
        ...(this.catalog ? { prepare: async () => { // KC-R5: only the installation that reserved exactly this project under its guard creates it
          const pinned = (await readCatalogProjectGuard(this.catalog!.installationLayout).catch(() => ({ projectId: 'unreadable' })))?.projectId;
          if (pinned && !(this.catalog!.provenance === 'install' && pinned === this.initialProjectId)) throw new ProjectIdentityError('PROJECT_IDENTITY_UNAVAILABLE'); },
          beforePublish: async (directory: string) => { if (this.catalog!.provenance !== 'install') await publishCatalogUnprovenFlag(directory); } } : {}),
        isError: (error: unknown) => error instanceof ProjectIdentityError,
        error: reason => new ProjectIdentityError(({ INVALID: 'PROJECT_IDENTITY_INVALID', INCOMPLETE: 'PROJECT_IDENTITY_INCOMPLETE', UNAVAILABLE: 'PROJECT_IDENTITY_UNAVAILABLE',
          LOCKED: 'PROJECT_IDENTITY_LOCKED', UNSUPPORTED: 'PROJECT_IDENTITY_UNAVAILABLE', MASKED: 'PROJECT_IDENTITY_MASKED' } as const)[reason]),
      }, this.lockTimeoutMs);
      return await work(file);
    } catch (error) {
      if (error instanceof ProjectIdentityError) throw error;
      throw new ProjectIdentityError('PROJECT_IDENTITY_UNAVAILABLE');
    }
  }
}
