import { unlink, readdir, lstat, open } from 'node:fs/promises';
import { dirname, basename, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { assertConfigTarget, inspectConfigTarget, readConfigTarget, changed, openConfigParent, type ConfigTarget } from './target.js';
import { getConfigFieldDefault } from '#platform/core/config-fields/index.js';
import { ErrorRegistry, isCodedError } from '#platform/core/errors/index.js';
import { digestText, isRecord, readJsonFile, writeTextAtomic, serializeJsonDocument, type JsonRecord } from '#platform/core/utils/index.js';

export async function assertConfigPreimage(path: string, expected: string | null): Promise<void> {
  const current = await readJsonFile(path);
  if (current.kind === 'io') throw ErrorRegistry.createError('CONFIG_READ_IO_HOLD', { cause: current.error });
  const digest = current.kind === 'absent' ? null : current.digest;
  if (digest !== expected) throw ErrorRegistry.createError('CONFIG_CONCURRENT_REVISION_HOLD');
}
export async function backupConfig(path: string, text: string): Promise<string> {
  const target = `${path}.bak.${new Date().toISOString().replace(/:/g, '-')}.${randomUUID()}`;
  await writeTextAtomic(target, text);
  return target;
}
async function backupNames(path: string) {
  const prefix = `${basename(path)}.bak.`;
  return (await readdir(dirname(path))).filter(name => name.startsWith(prefix) && /^\d{4}-\d{2}-\d{2}T[\dT.Z-]+\.[a-f0-9-]{36}$/.test(name.slice(prefix.length))).sort().reverse();
}
/** Use retention order and the config reader's file checks. Older versions could leave a truncated file under a final name. */
export async function latestConfigBackup(target: ConfigTarget): Promise<string | undefined> {
  const parent = await openConfigParent(target.path);
  try {
    if (parent.identity !== target.identity) return;
    for (const name of await backupNames(parent.bound)) {
      const path = join(dirname(target.path), name);
      const backup = await inspectConfigTarget(path).catch(() => undefined);
      if (!backup || backup.stamp === 'absent') continue;
      await assertConfigTarget(target);
      const contents = await readConfigTarget(backup).catch(() => undefined);
      if (contents?.kind !== 'ready' || !isRecord(contents.value)) continue;
      await assertConfigTarget(target);
      return path;
    }
  } finally { await parent.handle.close(); }
}
export async function pruneConfigBackups(path: string, keep = getConfigFieldDefault('configFile').backupKeep, protectedBackup?: string, beforeDelete?: () => Promise<void>): Promise<void> {
  if (!Number.isSafeInteger(keep) || keep < 1) throw ErrorRegistry.createError('CLI_USAGE');
  const regular: string[] = [];
  for (const name of await backupNames(path)) if ((await lstat(join(dirname(path), name))).isFile()) regular.push(name);
  const protectedName = protectedBackup === undefined ? undefined : basename(protectedBackup);
  if (protectedBackup !== undefined && (resolve(dirname(protectedBackup)) !== resolve(dirname(path)) || !regular.includes(protectedName!))) {
    throw ErrorRegistry.createError('CLI_USAGE');
  }
  // Preserve this healing receipt even after clock rollback or same-millisecond UUID ties.
  // Prior backups keep filename ordering; that ordering is not a causal clock.
  const prior = regular.filter(name => name !== protectedName);
  for (const name of prior.slice(keep - (protectedName === undefined ? 0 : 1))) {
    await beforeDelete?.();
    await unlink(join(dirname(path), name));
  }
}

export interface ConfigPublication {
  readonly expected?: string | null;
  readonly document: JsonRecord;
  /** Healing explicitly admits a corrupt preimage, never a failed read. */
  readonly heal?: boolean;
  readonly keep?: number;
}
/** A document whose format its owner keeps, replaced only while it is still the one `stamp` names. */
export interface TextPublication { readonly text: string; readonly stamp: string }
/** One new private file in the held directory; an existing one is kept. */
export async function createAt(path: string, bytes: Uint8Array): Promise<void> {
  let handle;
  try { handle = await open(path, 'wx', 0o600); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'EEXIST') return; throw error; }
  try { await handle.writeFile(bytes); await handle.sync(); } finally { await handle.close(); }
  if (process.platform === 'win32') return;
  const directory = await open(dirname(path), 'r');
  try { await directory.sync(); } finally { await directory.close(); }
}
/** `beforeRename`: the owner's own record of the staged file, made only while the folder and the document are proven and judged once more after it. */
export async function publishTextAt(path: string, { text, stamp }: TextPublication, assertHeld: () => Promise<void>, beforeRename?: (temp: string) => Promise<void>): Promise<null> {
  const unchanged = async () => { if ((await inspectConfigTarget(path)).stamp !== stamp) changed(); await assertHeld(); };
  let replacing = false;
  try {
    await writeTextAtomic(path, text, async temp => {
      await unchanged();
      if (beforeRename) { await beforeRename(temp); await unchanged(); }
      replacing = true;
    });
  } catch (cause) {
    if (!replacing) throw cause;
    throw ErrorRegistry.createError('EFFECT_OUTCOME_UNKNOWN', { cause });
  }
  return null;
}

/** Both names in the atomic rename and all cleanup are relative to one held directory. */
export async function publishAt(path: string, input: ConfigPublication | TextPublication, signal: AbortSignal, assertHeld: () => Promise<void>): Promise<string | null> {
  signal.throwIfAborted();
  if ('text' in input) return publishTextAt(path, input, assertHeld);
  const initial = await inspectConfigTarget(path);
  const current = await readJsonFile(path);
  if (current.kind === 'io' || (current.kind === 'corrupt' && !input.heal && input.keep !== undefined)) throw ErrorRegistry.createError('CONFIG_READ_IO_HOLD');
  const expected = current.kind === 'absent' ? null : current.digest;
  if (input.expected !== undefined && input.expected !== expected) changed();
  const check = async () => {
    const next = await inspectConfigTarget(path);
    if (initial.identity !== next.identity || initial.stamp !== next.stamp) changed();
    await assertConfigPreimage(path, expected);
    await assertHeld();
    signal.throwIfAborted();
  };
  await check();
  const backup = input.keep !== undefined && current.kind !== 'absent' ? await backupConfig(path, current.text) : null;
  const text = serializeJsonDocument(input.document);
  const stillHeld = async () => {
    try { await assertHeld(); signal.throwIfAborted(); }
    catch (cause) { throw ErrorRegistry.createError('EFFECT_OUTCOME_UNKNOWN', { cause }); }
  };
  let replacing = false;
  try {
    await writeTextAtomic(path, text, async () => { await check(); replacing = true; });
    await assertConfigPreimage(path, digestText(text));
  } catch (cause) {
    if (!replacing) throw cause;
    throw ErrorRegistry.createError('EFFECT_OUTCOME_UNKNOWN', { cause });
  }
  await stillHeld();
  if (backup !== null) {
    try { await pruneConfigBackups(path, input.keep, backup, stillHeld); }
    catch (cause) {
      if (isCodedError(cause, 'EFFECT_OUTCOME_UNKNOWN')) throw cause;
      await stillHeld();
      throw ErrorRegistry.createError('CONFIG_BACKUP_PRUNE_FAILED', { cause });
    }
    await stillHeld();
  }
  return backup === null ? null : basename(backup);
}
