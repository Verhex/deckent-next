import { workerImageBudget } from '#engine/index.js';
import limits from './limits.json' with { type: 'json' };
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { copyFile, lstat, mkdir, open, readFile, realpath } from 'node:fs/promises';
import { stripVTControlCharacters } from 'node:util';
import { PRIVATE_PERMISSION_MASK, DeckentError, ErrorRegistry, makePrivateDirectory, redactSensitive } from '#platform/index.js';
import { isAbsolute, join } from 'node:path';
import { dockerClientEnvironment } from '#adapters/core/docker-supervisor/index.js';
import { runNodeProcess, type ProcessCommand, type ProcessEvidence } from '#adapters/core/process-runner/index.js';

/** Only known builder reasons are promoted from stderr; arbitrary process output never becomes an error code. */
const BUILDER_REASONS = [
  'WORKER_VERSION_COUNTER_TAKEN', 'WORKER_VERSION_TAKEN', 'WORKER_IMAGE_COMMAND_FAILED',
  'WORKER_DAEMON_CHANGED', 'WORKER_IMAGE_ID_INVALID', 'WORKER_IMAGE_ID_MISMATCH',
  'WORKER_LABEL_MISMATCH', 'WORKER_TAG_MISMATCH', 'WORKER_RECEIPT_INVALID',
  'WORKER_RECEIPT_DIRECTORY_UNAVAILABLE', 'WORKER_HISTORY_COUNTER', 'WORKER_HISTORY_EMPTY',
  'WORKER_HISTORY_IDS', 'WORKER_HISTORY_LINE', 'WORKER_HISTORY_MISMATCH',
  'WORKER_HISTORY_ORDER', 'WORKER_RECIPE_INVALID', 'WORKER_RECIPE_PREVIOUS',
  'WORKER_RECIPE_REPOSITORY', 'WORKER_RECIPE_VERSION', 'WORKER_CLI_INCOMPATIBLE',
  'WORKER_VERSION_INVALID', 'WORKER_PLAN_INVALID', 'WORKER_IMAGE_VERSIONS_UNRESOLVABLE', 'WORKER_IMAGE_INSTALLER_CHANGED',
  'WORKER_IMAGE_SOURCE_CREDENTIALS_REFUSED', 'WORKER_IMAGE_SOURCE_INSECURE', 'WORKER_LINEAGE_INVALID', 'WORKER_IMAGE_BUILDKIT_REQUIRED',
] as const;
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export type WorkerImageBuildErrorCode = typeof BUILDER_REASONS[number] | 'WORKER_IMAGE_VERSION_CHECK_FAILED' | 'WORKER_IMAGE_VERSION_CHECK_TIMEOUT' | 'WORKER_IMAGE_SOURCE_INVALID' | 'WORKER_IMAGE_CONTEXT_EXISTS' | 'WORKER_IMAGE_CONTEXT_UNSAFE'
  | 'WORKER_IMAGE_BUILD_FAILED' | 'WORKER_IMAGE_BUILD_TIMEOUT' | 'WORKER_IMAGE_RECEIPT_MISSING';
/** Raw process evidence is retained for custody; the surface receives only a bounded redacted detail. */
export class WorkerImageBuildError extends DeckentError {
  readonly detail: string;
  constructor(override readonly code: WorkerImageBuildErrorCode, readonly evidence?: ProcessEvidence) {
    const detail = evidence ? failureDetail(evidence) : '';
    const localized = ErrorRegistry.createError(code, { params: { detail } });
    super(code, localized.message, localized.suggestion, localized.docLink, localized.whatHappened, localized.why,
      localized.howToFix, localized.category, undefined, localized.localize, localized.params);
    this.name = 'WorkerImageBuildError'; this.detail = detail;
  }
}
function errorLine(evidence: ProcessEvidence): string | undefined {
  return Buffer.from(evidence.stderrBase64, 'base64').toString('utf8').split('\n').find(line => /^Error: WORKER_[A-Z_]+(?::|$)/.test(line));
}
function failureDetail(evidence: ProcessEvidence): string {
  // Select the actual thrown reason rather than the echoed source line or stack. Redact before truncation.
  const text = errorLine(evidence) ?? Buffer.from(evidence.stderrBase64 || evidence.stdoutBase64, 'base64').toString('utf8').split('\n')[0] ?? '';
  const safe = redactSensitive(stripVTControlCharacters(text)).replace(/\p{Cc}/gu, ' ');
  return Buffer.from(safe).subarray(0, 512).toString('utf8').replace(/\uFFFD$/, '');
}
function assertBuilderExited(evidence: ProcessEvidence, timeout: WorkerImageBuildErrorCode, fallback: WorkerImageBuildErrorCode): void { // timeout keeps precedence
  if (evidence.reason === 'timeout') throw new WorkerImageBuildError(timeout, evidence);
  if (evidence.reason === 'exit' && evidence.exitCode === 0) return;
  const reason = /^Error: (WORKER_[A-Z_]+)(?::|$)/.exec(errorLine(evidence) ?? '')?.[1];
  throw new WorkerImageBuildError(BUILDER_REASONS.find(code => code === reason) ?? fallback, evidence);
}
/** Highest daemon-held counter, read-only; malformed answers refuse. */
export async function readWorkerImageHeldVersion(input: Readonly<{ packageRoot: string; home?: string; timeoutMs: number; outputBytes: number; env?: Readonly<Record<string, string>>; signal?: AbortSignal }>,
  runner: WorkerImageBuildRunner = runNodeProcess): Promise<string | null> {
  if (!isAbsolute(input.packageRoot)) throw new WorkerImageBuildError('WORKER_IMAGE_SOURCE_INVALID');
  const directory = join(input.packageRoot, WORKER_IMAGE_ASSET_DIRECTORY);
  const evidence = await runner({ schemaVersion: 1, requestId: randomUUID(), executable: process.execPath, args: [join(directory, 'build.mjs'), '--held-version', ...(input.home ? [input.home, String(limits.receiptScan), String(limits.receiptBytes)] : [])], cwd: directory,
    env: dockerClientEnvironment(input.env ?? process.env), timeoutMs: input.timeoutMs, outputBytes: input.outputBytes }, input.signal); // a stopping service ends the daemon check too
  assertBuilderExited(evidence, 'WORKER_IMAGE_VERSION_CHECK_TIMEOUT', 'WORKER_IMAGE_VERSION_CHECK_FAILED');
  const answer = /^\{"heldVersion":(null|"r[1-9][0-9]*-\d{8}")\}\n?$/.exec(Buffer.from(evidence.stdoutBase64, 'base64').toString('utf8')); // a truncated answer never matches
  if (!answer) throw new WorkerImageBuildError('WORKER_IMAGE_VERSION_CHECK_FAILED', evidence);
  return JSON.parse(answer[1]!) as string | null;
}
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). The builder reads its inputs from its own directory, so a build context is a private copy of exactly these files. */
export const WORKER_IMAGE_BUILDER_FILES = Object.freeze(['build.mjs', 'history.mjs', 'receipts.mjs', 'recover.mjs', 'layers.mjs', 'install.mjs', 'inspect.mjs', 'lineage.json', 'lineage.lock.json'] as const);
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export const WORKER_IMAGE_ASSET_DIRECTORY = 'assets/worker-image';

export async function privateDirectory(path: string) {
  const stat = await lstat(path);
  if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== process.getuid!() || (stat.mode & PRIVATE_PERMISSION_MASK) || await realpath(path) !== path) throw new WorkerImageBuildError('WORKER_IMAGE_CONTEXT_UNSAFE');
}
async function writeExclusive(path: string, text: string) {
  const handle = await open(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try { await handle.writeFile(text); await handle.sync(); } finally { await handle.close(); }
}
/** Reads the shipped recipe and Dockerfile of the installed package without modifying them. */
export async function readWorkerImageSources(packageRoot: string) {
  if (!isAbsolute(packageRoot)) throw new WorkerImageBuildError('WORKER_IMAGE_SOURCE_INVALID');
  const directory = join(packageRoot, WORKER_IMAGE_ASSET_DIRECTORY);
  try {
    const recipe: unknown = JSON.parse(await readFile(join(directory, 'recipe.json'), 'utf8'));
    return Object.freeze({ directory, recipe, dockerfile: await readFile(join(directory, 'history.log'), 'utf8') });
  } catch { throw new WorkerImageBuildError('WORKER_IMAGE_SOURCE_INVALID'); }
}
/** Creates `<parent>/<imageVersion>` exclusively, copies the builder files and writes the edited Dockerfile/recipe. Package bytes stay untouched. */
export async function prepareWorkerImageBuildContext(input: Readonly<{ packageRoot: string; parent: string; imageVersion: string; dockerfile: string; recipe: unknown; plan?: unknown }>) {
  if (!isAbsolute(input.parent) || !/^r[1-9][0-9]*-\d{8}$/.test(input.imageVersion)) throw new WorkerImageBuildError('WORKER_IMAGE_SOURCE_INVALID');
  const sources = await readWorkerImageSources(input.packageRoot);
  await makePrivateDirectory(input.parent); await privateDirectory(input.parent);
  const context = join(input.parent, input.imageVersion);
  try { await mkdir(context, { mode: 0o700 }); } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'EEXIST') throw new WorkerImageBuildError('WORKER_IMAGE_CONTEXT_EXISTS');
    throw error;
  }
  await privateDirectory(context);
  for (const name of WORKER_IMAGE_BUILDER_FILES) await copyFile(join(sources.directory, name), join(context, name), constants.COPYFILE_EXCL);
  await writeExclusive(join(context, 'history.log'), input.dockerfile);
  if (input.plan) {
    const plan = input.plan as { buildTimeoutMs: number; images?: unknown[] };
    await writeExclusive(join(context, 'plan.json'), JSON.stringify({ ...input.plan as object, totalBudgetMs: plan.images ? workerImageBudget(plan.buildTimeoutMs, plan.images.length) : plan.buildTimeoutMs, probeOwner: randomUUID(), receiptLimits: { files: limits.receiptScan, bytes: limits.receiptBytes } }, null, 2) + '\n');
  }
  await writeExclusive(join(context, 'recipe.json'), JSON.stringify(input.recipe, null, 2) + '\n');
  return Object.freeze({ context, files: [...WORKER_IMAGE_BUILDER_FILES, 'history.log', 'recipe.json', ...(input.plan ? ['plan.json'] : [])] });
}
export type WorkerImageBuildRunner = (command: ProcessCommand, signal?: AbortSignal) => Promise<ProcessEvidence>;
/** Bounded builder run; only its retained receipt proves completion. */
export async function runWorkerImageBuild(input: Readonly<{ context: string; receiptPath: string; timeoutMs: number; outputBytes: number; env?: Readonly<Record<string, string>>; signal?: AbortSignal; imageId?: string; npmrcSecret?: string }>,
  runner: WorkerImageBuildRunner = runNodeProcess) {
  if (!isAbsolute(input.context) || !isAbsolute(input.receiptPath)) throw new WorkerImageBuildError('WORKER_IMAGE_SOURCE_INVALID');
  await privateDirectory(input.context);
  const env = dockerClientEnvironment(input.env ?? process.env);
  const command: ProcessCommand = { schemaVersion: 1, requestId: randomUUID(), executable: process.execPath, args: [join(input.context, 'build.mjs'), input.receiptPath, ...(input.imageId ? ['--image-id', input.imageId] : []), ...(input.npmrcSecret ? ['--npmrc-secret', input.npmrcSecret] : [])],
    cwd: input.context, env, timeoutMs: input.timeoutMs, outputBytes: input.outputBytes };
  // An aborted signal ends the builder process through the runner's own termination (reason `cancelled`); it is a failed build, never a receipt.
  const evidence = await runner(command, input.signal);
  assertBuilderExited(evidence, 'WORKER_IMAGE_BUILD_TIMEOUT', 'WORKER_IMAGE_BUILD_FAILED');
  let receipt: unknown;
  try { receipt = JSON.parse(await readFile(input.receiptPath, 'utf8')); } catch { throw new WorkerImageBuildError('WORKER_IMAGE_RECEIPT_MISSING', evidence); }
  return Object.freeze({ receipt, evidence });
}
