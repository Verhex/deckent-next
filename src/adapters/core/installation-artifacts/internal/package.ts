import { CodedError } from '#platform/index.js';
import type { BigIntStats } from 'node:fs';
import { resolve } from 'node:path';
import { Worker } from 'node:worker_threads';

export interface PackageMeasurementLimits { readonly maxFiles: number; readonly maxFileBytes: number; readonly maxTotalBytes: number; readonly maxDepth: number }
export interface MeasuredPackageFile { readonly path: string; readonly size: number; readonly sha256: string; readonly mode: number; readonly executable: boolean }
export interface InstalledPackageMeasurement {
  readonly schemaVersion: 1; readonly packageName: string; readonly packageVersion: string;
  readonly files: readonly MeasuredPackageFile[]; readonly declaredMissing: readonly string[];
  readonly dependencyCoverage: 'excluded'; readonly origin: 'installed-bytes'; readonly measurementDigest: string;
}
type InstallationArtifactErrorCode = 'INSTALLATION_ARTIFACT_INVALID' | 'INSTALLATION_ARTIFACT_UNSAFE'
  | 'INSTALLATION_ARTIFACT_LIMIT' | 'INSTALLATION_ARTIFACT_CHANGED' | 'INSTALLATION_ARTIFACT_UNAVAILABLE';
export class InstallationArtifactError extends CodedError {
  constructor(override readonly code: InstallationArtifactErrorCode) { super(code); this.name = 'InstallationArtifactError'; }
}

interface Entry { readonly path: string; readonly absolute: string; readonly stat: BigIntStats }
function limits(input: PackageMeasurementLimits) {
  if (!input || ![input.maxFiles, input.maxFileBytes, input.maxTotalBytes, input.maxDepth]
    .every(value => Number.isSafeInteger(value) && value > 0)) throw new InstallationArtifactError('INSTALLATION_ARTIFACT_INVALID');
  return input;
}
/** The measurement itself: serial synchronous file calls (as libuv round trips they cost ~2.3 s per measurement of a ~5,000-file
 * package, direct calls ~0.2 s). It runs in a worker thread, so a slow file system never holds the caller's event loop. Its source is
 * the worker's eval input: it must reference nothing outside its own body and reach node built-ins through process.getBuiltinModule. */
function measureSerially(rootInput: string, cap: PackageMeasurementLimits): InstalledPackageMeasurement {
  const { createHash } = process.getBuiltinModule('node:crypto');
  const { closeSync, constants, fstatSync, lstatSync, opendirSync, openSync, readSync } = process.getBuiltinModule('node:fs');
  const { relative, resolve, sep } = process.getBuiltinModule('node:path');
  class Refusal extends Error { constructor(readonly artifactCode: InstallationArtifactErrorCode) { super(artifactCode); } }
  const digest = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
  function safeDeclaration(value: unknown): string {
    if (typeof value !== 'string' || !value || value.includes('\\') || /[*?[\]{}]/.test(value)
      || [...value].some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)) throw new Refusal('INSTALLATION_ARTIFACT_INVALID');
    const parts = value.split('/');
    if (parts.some(part => !part || part === '.' || part === '..') || parts[0] === 'node_modules' || parts[0]?.startsWith('.')) {
      throw new Refusal('INSTALLATION_ARTIFACT_UNSAFE');
    }
    return parts.join('/');
  }
  function generation(stat: BigIntStats) {
    return `${stat.dev}:${stat.ino}:${stat.mode}:${stat.nlink}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
  }
  function assertRegular(stat: BigIntStats) {
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1n) throw new Refusal('INSTALLATION_ARTIFACT_UNSAFE');
  }
  function statOrMissing(path: string) {
    try { return lstatSync(path, { bigint: true }); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw new Refusal('INSTALLATION_ARTIFACT_UNAVAILABLE');
    }
  }
  function tree(root: string, declarations: readonly string[], cap: PackageMeasurementLimits) {
    const entries = new Map<string, Entry>(), observed = new Map<string, string>(), missing: string[] = [];
    const observe = (path: string, stat: BigIntStats) => {
      if (!observed.has(path) && observed.size >= cap.maxFiles) throw new Refusal('INSTALLATION_ARTIFACT_LIMIT');
      observed.set(path, generation(stat));
    };
    const add = (path: string, absolute: string, stat: BigIntStats) => {
      if (entries.has(path)) return;
      entries.set(path, { path, absolute, stat });
    };
    const walk = (absolute: string, path: string, depth: number, known?: BigIntStats): void => {
      if (depth > cap.maxDepth) throw new Refusal('INSTALLATION_ARTIFACT_LIMIT');
      const stat = known ?? statOrMissing(absolute);
      if (!stat) throw new Refusal('INSTALLATION_ARTIFACT_CHANGED');
      if (stat.isSymbolicLink()) throw new Refusal('INSTALLATION_ARTIFACT_UNSAFE');
      observe(path, stat);
      if (stat.isFile()) { assertRegular(stat); add(path, absolute, stat); return; }
      if (!stat.isDirectory()) throw new Refusal('INSTALLATION_ARTIFACT_UNSAFE');
      const names: string[] = [];
      try { const directory = opendirSync(absolute); try { for (let child = directory.readSync(); child; child = directory.readSync()) {
        if (names.length + observed.size >= cap.maxFiles) throw new Refusal('INSTALLATION_ARTIFACT_LIMIT'); names.push(child.name);
      } } finally { try { directory.closeSync(); } catch { /* the listing is already complete or already refused */ } } }
      catch (error) { if (error instanceof Refusal) throw error; throw new Refusal('INSTALLATION_ARTIFACT_UNAVAILABLE'); }
      names.sort();
      for (const name of names) {
        if (!name || name === '.' || name === '..' || name.includes('/') || name.includes('\\')
          || [...name].some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)) throw new Refusal('INSTALLATION_ARTIFACT_UNSAFE');
        walk(resolve(absolute, name), `${path}/${name}`, depth + 1);
      }
    };
    const rootStat = statOrMissing(root);
    if (!rootStat || !rootStat.isDirectory() || rootStat.isSymbolicLink()) throw new Refusal(rootStat ? 'INSTALLATION_ARTIFACT_UNSAFE' : 'INSTALLATION_ARTIFACT_UNAVAILABLE');
    observe('', rootStat);
    const packageStat = statOrMissing(resolve(root, 'package.json'));
    if (!packageStat) throw new Refusal('INSTALLATION_ARTIFACT_UNAVAILABLE');
    assertRegular(packageStat); observe('package.json', packageStat); add('package.json', resolve(root, 'package.json'), packageStat);
    for (const declaration of declarations) {
      let absolute = root, stat: BigIntStats | null = null, missingPath = false;
      const parts = declaration.split('/');
      for (let index = 0; index < parts.length; index++) {
        absolute = resolve(absolute, parts[index]!); stat = statOrMissing(absolute);
        if (!stat) { missingPath = true; break; }
        if (stat.isSymbolicLink() || (index < parts.length - 1 && !stat.isDirectory())) throw new Refusal('INSTALLATION_ARTIFACT_UNSAFE');
        observe(parts.slice(0, index + 1).join('/'), stat);
      }
      const within = relative(root, absolute);
      if (!within || within === '..' || within.startsWith(`..${sep}`)) throw new Refusal('INSTALLATION_ARTIFACT_UNSAFE');
      if (missingPath || !stat) { missing.push(declaration); continue; }
      walk(absolute, declaration, 1, stat);
    }
    return { entries: [...entries.values()].sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0), missing: [...new Set(missing)].sort(),
      observed: [...observed].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0) };
  }
  function stableRead(entry: Entry, cap: PackageMeasurementLimits, remaining = cap.maxTotalBytes): { readonly measurement: MeasuredPackageFile; readonly bytes: Buffer } {
    assertRegular(entry.stat);
    if (entry.stat.size > BigInt(cap.maxFileBytes) || entry.stat.size > BigInt(remaining)) throw new Refusal('INSTALLATION_ARTIFACT_LIMIT');
    let descriptor: number | undefined;
    try {
      descriptor = openSync(entry.absolute, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)); const opened = fstatSync(descriptor, { bigint: true });
      assertRegular(opened);
      if (generation(opened) !== generation(entry.stat)) throw new Refusal('INSTALLATION_ARTIFACT_CHANGED');
      if (opened.size > BigInt(cap.maxFileBytes) || opened.size > BigInt(remaining)) throw new Refusal('INSTALLATION_ARTIFACT_LIMIT');
      const bytes = Buffer.alloc(Number(opened.size)); let offset = 0;
      while (offset < bytes.length) { const bytesRead = readSync(descriptor, bytes, offset, bytes.length - offset, offset); if (!bytesRead) break; offset += bytesRead; }
      const after = fstatSync(descriptor, { bigint: true }), named = lstatSync(entry.absolute, { bigint: true }); assertRegular(after); assertRegular(named);
      if (offset !== bytes.length || generation(after) !== generation(opened) || generation(named) !== generation(opened)) {
        throw new Refusal('INSTALLATION_ARTIFACT_CHANGED');
      }
      const mode = Number(opened.mode & 0o777n);
      return { measurement: Object.freeze({ path: entry.path, size: bytes.length, sha256: digest(bytes), mode, executable: (mode & 0o111) !== 0 }), bytes };
    } catch (error) {
      if (error instanceof Refusal) throw error;
      const code = (error as NodeJS.ErrnoException).code;
      throw new Refusal(code === 'ELOOP' ? 'INSTALLATION_ARTIFACT_UNSAFE' : code === 'ENOENT' ? 'INSTALLATION_ARTIFACT_CHANGED' : 'INSTALLATION_ARTIFACT_UNAVAILABLE');
    } finally { if (descriptor !== undefined) closeSync(descriptor); }
  }

  // Order, byte budgets and the reported failure (the first failing file in path order) are the serial read's: a file's budget comes
  // from the walked sizes of the files before it.
  function readEntries(entries: readonly Entry[], packageStat: BigIntStats, packageFile: MeasuredPackageFile, cap: PackageMeasurementLimits) {
    const files: MeasuredPackageFile[] = [];
    let total = packageFile.size;
    for (const entry of entries) {
      if (entry.path === 'package.json') {
        if (generation(entry.stat) !== generation(packageStat)) throw new Refusal('INSTALLATION_ARTIFACT_CHANGED');
        files.push(packageFile); continue;
      }
      files.push(stableRead(entry, cap, cap.maxTotalBytes - total).measurement); total += Number(entry.stat.size);
    }
    return files;
  }

  /** Staged distribution v1 adds a complete unpacked inventory and its release record. Both records are themselves measured,
   * never exempted from the mounted distribution. package.files is npm's inclusion list; this inventory pins actual files. */
  function stagedInventory(root: string, cap: PackageMeasurementLimits, packageVersion: string) {
    const metadata = ['manifest.json', 'release.json'];
    const stats = metadata.map(path => statOrMissing(resolve(root, path)));
    if (stats.every(stat => stat === null)) return null;
    if (stats.some(stat => stat === null)) throw new Refusal('INSTALLATION_ARTIFACT_INVALID');
    let remaining = cap.maxTotalBytes;
    const records = [];
    for (const [index, path] of metadata.entries()) {
      const read = stableRead({ path, absolute: resolve(root, path), stat: stats[index]! }, cap, remaining);
      remaining -= read.measurement.size; records.push(read);
    }
    const parse = (bytes: Buffer): Record<string, unknown> => {
      try {
        const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
        if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
      } catch { /* A malformed release inventory is never an ordinary package fallback. */ }
      throw new Refusal('INSTALLATION_ARTIFACT_INVALID');
    };
    const manifest = parse(records[0]!.bytes), release = parse(records[1]!.bytes);
    if (release['schemaVersion'] !== 1 || release['packageVersion'] !== packageVersion || release['manifestSha256'] !== records[0]!.measurement.sha256
      || !Object.hasOwn(manifest, 'package.json')) throw new Refusal('INSTALLATION_ARTIFACT_INVALID');
    const expected = new Map<string, string>();
    for (const [path, hashMode] of Object.entries(manifest)) {
      safeDeclaration(path);
      if (metadata.includes(path) || typeof hashMode !== 'string' || !/^[a-f0-9]{64}:[0-7]{1,3}$/.test(hashMode)) {
        throw new Refusal('INSTALLATION_ARTIFACT_INVALID');
      }
      expected.set(path, hashMode);
      if (expected.size + metadata.length > cap.maxFiles) throw new Refusal('INSTALLATION_ARTIFACT_LIMIT');
    }
    // Walk each inventory root once, keeping the bounded sibling I/O instead of repeating every ancestor per file.
    return { declarations: [...new Set([...expected.keys()].map(path => path.split('/')[0]!)), ...metadata], expected, metadata: records.map(record => record.measurement) };
  }
  const root = resolve(rootInput);
  const rootStat = statOrMissing(root);
  if (!rootStat || !rootStat.isDirectory() || rootStat.isSymbolicLink()) throw new Refusal(rootStat ? 'INSTALLATION_ARTIFACT_UNSAFE' : 'INSTALLATION_ARTIFACT_UNAVAILABLE');
  const packageStat = statOrMissing(resolve(root, 'package.json'));
  if (!packageStat) throw new Refusal('INSTALLATION_ARTIFACT_UNAVAILABLE');
  const initialPackage = stableRead({ path: 'package.json', absolute: resolve(root, 'package.json'), stat: packageStat }, cap);
  let raw: unknown;
  try { raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(initialPackage.bytes)); }
  catch { throw new Refusal('INSTALLATION_ARTIFACT_INVALID'); }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Refusal('INSTALLATION_ARTIFACT_INVALID');
  const record = raw as Record<string, unknown>;
  if (typeof record['name'] !== 'string' || !record['name'] || typeof record['version'] !== 'string' || !record['version']
    || !Array.isArray(record['files']) || !record['files'].length) throw new Refusal('INSTALLATION_ARTIFACT_INVALID');
  const declarations = record['files'].map(safeDeclaration);
  if (new Set(declarations).size !== declarations.length) throw new Refusal('INSTALLATION_ARTIFACT_INVALID');
  const staged = stagedInventory(root, cap, record['version']);
  const measuredDeclarations = staged?.declarations ?? declarations;
  const before = tree(root, measuredDeclarations, cap);
  const files = readEntries(before.entries, packageStat, initialPackage.measurement, cap);
  if (staged) for (const file of files) {
    const expected = staged.expected.get(file.path), metadata = staged.metadata.find(entry => entry.path === file.path);
    if (expected !== undefined ? expected !== `${file.sha256}:${file.mode.toString(8)}` : !metadata || metadata.sha256 !== file.sha256 || metadata.mode !== file.mode) {
      throw new Refusal('INSTALLATION_ARTIFACT_CHANGED');
    }
  }
  const after = tree(root, measuredDeclarations, cap);
  if (JSON.stringify(before.observed) !== JSON.stringify(after.observed) || JSON.stringify(before.missing) !== JSON.stringify(after.missing)
    || files.find(file => file.path === 'package.json')?.sha256 !== initialPackage.measurement.sha256) throw new Refusal('INSTALLATION_ARTIFACT_CHANGED');
  const present = new Set(files.map(file => file.path));
  const missing = staged ? [...staged.expected.keys(), ...staged.metadata.map(file => file.path)].filter(path => !present.has(path)).sort() : before.missing;
  const evidence = { schemaVersion: 1 as const, packageName: record['name'], packageVersion: record['version'], files: Object.freeze(files),
    declaredMissing: Object.freeze(missing), dependencyCoverage: 'excluded' as const, origin: 'installed-bytes' as const };
  const measurementDigest = digest(`deckent.installed-package.v1\n${JSON.stringify(evidence)}`);
  return Object.freeze({ ...evidence, measurementDigest });
}

// One worker per measurement, the regex runner's pattern: the eval source needs no shipped file and runs whether the host parses eval
// input as CommonJS or as ESM. A refusal comes back as its code; the worker is terminated once the measurement settles either way.
const WORKER_SOURCE = `
const { parentPort, workerData } = process.getBuiltinModule('node:worker_threads');
const measure = ${measureSerially.toString()};
let reply;
try { reply = { measurement: measure(workerData.root, workerData.limits) }; }
catch (error) { reply = typeof error?.artifactCode === 'string' ? { code: error.artifactCode } : { failure: String(error?.message ?? error) }; }
parentPort.postMessage(reply);`;
type WorkerReply = { readonly measurement: InstalledPackageMeasurement } | { readonly code: InstallationArtifactErrorCode } | { readonly failure: string };

export async function measureInstalledPackage(rootInput: string, inputLimits: PackageMeasurementLimits): Promise<InstalledPackageMeasurement> {
  if (typeof rootInput !== 'string' || !rootInput) throw new InstallationArtifactError('INSTALLATION_ARTIFACT_INVALID');
  const cap = limits(inputLimits), worker = new Worker(WORKER_SOURCE, { eval: true, workerData: { root: resolve(rootInput), limits: { ...cap } } });
  try {
    const reply = await new Promise<WorkerReply>((resolveReply, reject) => {
      worker.once('message', resolveReply); worker.once('error', reject);
      worker.once('exit', () => reject(new InstallationArtifactError('INSTALLATION_ARTIFACT_UNAVAILABLE'))); // exited without a reply
    });
    if ('code' in reply) throw new InstallationArtifactError(reply.code);
    if ('failure' in reply) throw new Error(reply.failure);
    const measured = reply.measurement; // overriding keys keep their positions, so the object serializes as the worker built it
    return Object.freeze({ ...measured, files: Object.freeze(measured.files.map(file => Object.freeze(file))), declaredMissing: Object.freeze(measured.declaredMissing) });
  } finally { await worker.terminate(); }
}
