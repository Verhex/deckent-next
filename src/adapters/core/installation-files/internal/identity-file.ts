import { lstat, mkdir, readdir, rm, stat, statfs } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { CodedError, HOST_LIMITS_REGISTRY, ManagedFileError, getConfigFieldDefault, inspectProductDirectory, prepareProductCompanionPath, productResourcePath, readJsonFile,
  serializeJsonDocument, withConfigWriteLock, writeJsonAtomic, writeTextAtomic, type ProductLayout } from '#platform/index.js';
import { InstallationFileError, publishInstallationFile, readPrivateInstallationBytes } from './publication.js';

type IdentityResource = 'projectIdentity' | 'installationIdentity';
/** The poll step keeps a concurrent first publication cheap to observe; the bound is the writer-lock timeout. */
const PUBLICATION_POLL_MS = 10;
/** INCOMPLETE: the record directory exists without its record — an interrupted first publication or a lost record (KAPANIS-KIMLIK-YARISI). */
type Failure = 'INVALID' | 'INCOMPLETE' | 'UNAVAILABLE' | 'LOCKED' | 'UNSUPPORTED' | 'MASKED';
/** Linux `TMPFS_MAGIC` (statfs(2)). */
const TMPFS_MAGIC = 0x01021994;
/**
 * B5 (owner terminal test 2026-10-07): inside a Deckent shell sandbox the product state is hidden by mounting an empty tmpfs over each of its
 * directories, so a command run there (`deckent doctor`) finds the identity directory present but empty — which read as retained loss
 * ("restore from backup"). A record directory that is its own tmpfs mount (another device than its parent) is that mask: Deckent never
 * mounts anything on it. Observed only; any doubt (no statfs, another platform) keeps the loss reading.
 */
async function maskedDirectory(directory: string): Promise<boolean> {
  try {
    const [own, parent, fs] = await Promise.all([stat(directory), stat(dirname(directory)), statfs(directory)]);
    return Number(fs.type) === TMPFS_MAGIC && own.dev !== parent.dev;
  } catch { return false; }
}
/** The entries of a record directory holding nothing but the atomic writer's own leftovers (its record was never published), else null. */
const unpublished = async (directory: string) => {
  const names = await readdir(directory);
  return names.every(name => /^\.identity\.json\.[0-9a-f-]+\.tmp$/u.test(name)) && !await maskedDirectory(directory) ? names : null;
};
class IdentityFileError extends CodedError { constructor(readonly reason: Failure) { super(reason); } }
/** `prepare` runs under the writer lock before the record directory is created, so its refusal leaves no retained (lost-looking) directory. */
/** `beforePublish` runs in a fresh record directory before the record is written: its failure publishes no record (KC-R4 unproven flag). */
interface IdentityCodec<T, P = undefined> { parse(value: unknown): T; prepare?(): Promise<P>; create(prepared: P | undefined): T | Promise<T>; error(reason: Failure): Error; isError?(error: unknown): boolean;
  beforePublish?(directory: string): Promise<void> }
export const IDENTITY_FIRST_COPY = 'identity.pre-v3.json';
interface IdentityPreimage<T> { readonly record: T; readonly bytes: Buffer }
interface IdentityEdit<T> {
  readonly current: IdentityPreimage<T>;
  companion(): Promise<IdentityPreimage<T> | null>;
  verify(): Promise<void>;
  retain(): Promise<void>;
  replace(next: T | Buffer, beforeReplace?: () => Promise<void>): Promise<void>;
}

/** Shared first-publication mechanism. A retained directory with a missing record means lost or
 * interrupted publication (INCOMPLETE, its own recoverable reason), never a fresh identity. The bounded config lock serializes writers;
 * established identities are read without a lock. Failure deliberately retains the directory.
 */
export class IdentityFile<T, P = undefined> {
  constructor(private readonly layout: ProductLayout, private readonly resource: IdentityResource,
    private readonly codec: IdentityCodec<T, P>, private readonly lockTimeoutMs?: number) {}

  private async read(directory: string): Promise<T | null> {
    const path = join(directory, 'identity.json');
    const stat = await lstat(path).catch(error => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    });
    if (!stat) return null;
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.uid !== process.getuid?.()
      || (stat.mode & 0o777) !== 0o600) throw new IdentityFileError('INVALID');
    const read = await readJsonFile(path);
    if (read.kind === 'io') throw new IdentityFileError('UNAVAILABLE');
    if (read.kind !== 'ready') throw new IdentityFileError('INVALID');
    try { return this.codec.parse(read.value); } catch { throw new IdentityFileError('INVALID'); }
  }

  /** Absence is observed without locks, directories, healing or publication. Retained loss is invalid. */
  async load(): Promise<T | null> {
    try {
      const directory = productResourcePath(this.layout, this.resource);
      try { await inspectProductDirectory(this.layout, this.resource); }
      catch (error) {
        if (error instanceof ManagedFileError && error.code === 'MANAGED_FILE_MISSING') return null;
        throw error;
      }
      const first = await this.read(directory);
      if (!first && await maskedDirectory(directory)) throw new IdentityFileError('MASKED');
      const record = first ?? await this.settled(directory);
      if (!record) throw new IdentityFileError('INCOMPLETE');
      return record;
    } catch (error) { return this.fail(error); }
  }

  /**
   * First publication creates the directory and then the record under the writer lock, so an unlocked reader can see the
   * directory before the record. Re-read without locks or writes for at most the writer-lock bound; a record that is still
   * missing afterwards is retained loss (INCOMPLETE), never a fresh identity.
   */
  private async settled(directory: string): Promise<T | null> {
    // Monotonic, so a wall-clock step neither stretches the wait nor ends it early (Astra 2359 P2).
    const deadline = performance.now() + (this.lockTimeoutMs ?? getConfigFieldDefault('configFile').writeLockTimeoutMs);
    while (performance.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, PUBLICATION_POLL_MS));
      const record = await this.read(directory);
      if (record) return record;
    }
    return null;
  }

  /** Existing-record replacement uses the same custody and atomic writer as first publication. Returning the current record unchanged writes nothing. */
  async update(change: (record: T) => Promise<T>): Promise<T> {
    return this.edit(async ({ current, replace }) => {
      const next = await change(current.record);
      if (next !== current.record) await replace(next);
      return next;
    });
  }

  async edit<R>(work: (edit: IdentityEdit<T>) => Promise<R>): Promise<R> {
    try {
      const directory = productResourcePath(this.layout, this.resource);
      await inspectProductDirectory(this.layout, this.resource);
      await prepareProductCompanionPath(this.layout, this.resource, '-lock');
      return await withConfigWriteLock(directory, async () => {
        await inspectProductDirectory(this.layout, this.resource);
        const directoryBefore = await lstat(directory, { bigint: true });
        const request = (basename: string) => ({ root: directory, path: join(directory, basename), maxBytes: HOST_LIMITS_REGISTRY.jsonDocumentReadBytes });
        const active = request('identity.json'), retained = request(IDENTITY_FIRST_COPY);
        const bytes = await readPrivateInstallationBytes(active);
        if (!bytes) throw new IdentityFileError('INCOMPLETE');
        const activeBefore = await lstat(active.path, { bigint: true });
        const parse = (raw: Buffer): IdentityPreimage<T> => {
          try { return { record: this.codec.parse(JSON.parse(raw.toString('utf8'))), bytes: raw }; }
          catch { throw new IdentityFileError('INVALID'); }
        };
        const check = async (read: typeof active, expected: Buffer, sync = false) => {
          await inspectProductDirectory(this.layout, this.resource);
          if (!(await readPrivateInstallationBytes(read, sync))?.equals(expected)) throw new IdentityFileError('INVALID');
          const namedDirectory = await lstat(directory, { bigint: true });
          if (namedDirectory.dev !== directoryBefore.dev || namedDirectory.ino !== directoryBefore.ino) throw new IdentityFileError('INVALID');
          if (read === active && expected === bytes) {
            const named = await lstat(active.path, { bigint: true });
            if (named.dev !== activeBefore.dev || named.ino !== activeBefore.ino) throw new IdentityFileError('INVALID');
          }
        };
        return work({
          current: parse(bytes),
          verify: () => check(active, bytes),
          companion: async () => {
            const raw = await readPrivateInstallationBytes(retained);
            return raw && parse(raw);
          },
          retain: async () => {
            await check(active, bytes);
            await publishInstallationFile({ ...retained, transactionId: IDENTITY_FIRST_COPY }, bytes, true);
            await check(retained, bytes);
          },
          replace: async (next, beforeReplace) => {
            const output = Buffer.isBuffer(next) ? next : Buffer.from(serializeJsonDocument(next));
            await check(active, bytes);
            await beforeReplace?.();
            try { await writeTextAtomic(active.path, output, () => check(active, bytes)); }
            catch (error) {
              // A rename followed by a sync error may already have published. Settle only the exact intended bytes.
              if (!(await readPrivateInstallationBytes(active))?.equals(output)) throw error;
              await check(active, output, true);
            }
            await check(active, output);
          },
        });
      }, this.lockTimeoutMs);
    } catch (error) { return this.fail(error); }
  }

  private fail(error: unknown): never {
    const code = (error as { code?: string }).code;
    if (this.codec.isError?.(error)) throw error;
    if (error instanceof InstallationFileError && ['INSTALLATION_FILE_CONFLICT', 'INSTALLATION_FILE_UNSAFE', 'INSTALLATION_FILE_INVALID'].includes(error.code)) throw this.codec.error('INVALID');
    throw this.codec.error(error instanceof IdentityFileError ? error.reason : code === 'CONFIG_WRITE_LOCKED'
      ? 'LOCKED' : code === 'MANAGED_FILE_UNSUPPORTED' ? 'UNSUPPORTED' : 'UNAVAILABLE');
  }

  /**
   * For the transaction whose own pending journal shows it was publishing this record: a directory it left without one gets the record. No
   * directory, a record already there or anything else in the directory is left as it is.
   */
  async completeInterrupted(): Promise<void> {
    try {
      try { await inspectProductDirectory(this.layout, this.resource); }
      catch (error) { if (error instanceof ManagedFileError && error.code === 'MANAGED_FILE_MISSING') return; throw error; }
      if (await unpublished(productResourcePath(this.layout, this.resource))) await this.loadOrCreate(true);
    } catch (error) { this.fail(error); }
  }

  async loadOrCreate(interrupted = false): Promise<T> {
    try {
      const { layout, resource } = this;
      const directory = productResourcePath(layout, resource);
      try {
        await inspectProductDirectory(layout, resource);
        const record = await this.read(directory);
        if (record) return record; // Established identities require no lock or writes.
      } catch (error) {
        if (!(error instanceof ManagedFileError && error.code === 'MANAGED_FILE_MISSING')) throw error;
      }
      await prepareProductCompanionPath(layout, resource, '-lock');
      return await withConfigWriteLock(directory, async () => {
        const prepared = await this.codec.prepare?.();
        let fresh = false;
        try { await mkdir(directory, { mode: 0o700 }); fresh = true; }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
        await inspectProductDirectory(layout, resource);
        const path = join(directory, 'identity.json');
        const left = !fresh && interrupted ? await unpublished(directory) : null;
        // Under the writer lock no writer is in flight: the lost writer's temporaries go before the record is published.
        for (const name of left ?? []) await rm(join(directory, name));
        if (fresh || left) {
          await this.codec.beforePublish?.(directory);
          const record = await this.codec.create(prepared);
          await writeJsonAtomic(path, record);
          return record;
        }
        const record = await this.read(directory);
        if (!record) throw new IdentityFileError('INCOMPLETE');
        return record;
      }, this.lockTimeoutMs);
    } catch (error) { return this.fail(error); }
  }
}
