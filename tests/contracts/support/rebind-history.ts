import { main as cliMain } from '#composition/core/cli/index.js';
import { executeConfiguredProjectAttachment, relocateConfiguredProjectAttachment } from '#composition/core/installation/index.js';
import { loadComposedConfig } from '#composition/core/root/index.js';
import { createHash } from 'node:crypto';
import { readdir, readFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, vi } from 'vitest';
import { AuditApplication } from '#engine/index.js';
import { registerLedgerScopes, openLocalIntegrityAuthority, openReadOnlyAuditStore } from '#adapters/index.js';
import { productResourcePath, type ResolvedConfig } from '#platform/index.js';

export async function prepareRebindHistory(config: ResolvedConfig) {
  const ledger = productResourcePath(config.productLayout, 'ledger');
  registerLedgerScopes(ledger, config.storage.sqlite, config.company.id, ['source', 'second']);
  registerLedgerScopes(ledger, config.storage.sqlite, 'other-company', ['outside']);
  const integrity = await openLocalIntegrityAuthority(config.productLayout, config.approvals.keyFile, true);
  const history = async (scope: string) => {
    const store = await openReadOnlyAuditStore(ledger, config.storage.sqlite);
    try {
      return new AuditApplication(store, integrity).listKind(scope, 'installation-rebind', 0, 20).map(row => row.event.subject);
    } finally { store.close(); }
  };
  return history;
}

export async function checkPartial(history: Awaited<ReturnType<typeof prepareRebindHistory>>, operationId: string | false, canonicalRoot: string) {
  const partial = await history('source'), other = await history('second');
  expect(partial).toMatchObject(['intent', 'uncertain'].map(phase => ({ phase, part: 'source', operationId })));
  expect(other).toMatchObject(partial.map(subject => subject.kind === 'installation-rebind' && { operationId: subject.operationId }));
  expect(other[0]).not.toMatchObject({ binding: partial[0]?.kind === 'installation-rebind' && partial[0].binding });
  expect(await history('outside')).toEqual([]);
  expect(JSON.stringify(partial)).not.toContain(canonicalRoot);
}

export async function snapshotBytes(root: string, prefix = ''): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  for (const entry of await readdir(join(root, prefix), { withFileTypes: true })) {
    const path = join(prefix, entry.name);
    if (entry.isDirectory()) Object.assign(result, await snapshotBytes(root, path));
    else if (entry.isFile()) result[path] = createHash('sha256').update(await readFile(join(root, path))).digest('hex');
  }
  return result;
}

type History = Awaited<ReturnType<typeof prepareRebindHistory>>;
export async function checkReconciled(history: History, target: History, operationId: string, projectId: string) {
  const sourceRows = ['intent', 'succeeded'].map(phase => ({ part: 'source', phase, operationId, attachments: { waiting: 1 } }));
  const targetRows = ['intent', 'succeeded'].map(phase => ({ part: 'target', phase, operationId, projectId, previousBinding: null,
    binding: null, changedFields: ['attachment.location'] }));
  expect(await history('source')).toMatchObject([...sourceRows, ...targetRows]);
  expect(await target('target')).toMatchObject(targetRows);
}

/** A3-K2: the real CLI in `root` (in-process, as ATTACH F3) at a person's terminal: exit code and everything printed. */
export async function cliIn(root: string, args: readonly string[], env: Record<string, string>) {
  for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
  for (const key of [...(await loadComposedConfig(root, { env })).cli.agentEnvironment, 'CI']) vi.stubEnv(key, undefined);
  const cwd = vi.spyOn(process, 'cwd').mockReturnValue(root), writes = [vi.spyOn(process.stdout, 'write'), vi.spyOn(process.stderr, 'write')]; let output = '';
  writes.forEach(write => write.mockImplementation(((text: string) => { output += text; return true; }) as typeof process.stdout.write));
  try { return { exit: await cliMain([...args]), output }; } finally { writes.forEach(write => write.mockRestore()); cwd.mockRestore(); vi.unstubAllEnvs(); }
}

type Options = { env: Record<string, string> };
export async function checkCurrentTarget(root: string, options: Options, registrationPath: string, projectId: string) {
  const registered = await readFile(registrationPath), local = await snapshotBytes(root);
  const relocate = (scopeId: string) => executeConfiguredProjectAttachment(root, { action: 'relocate', scopeId }, options);
  const preview = (path: string) => executeConfiguredProjectAttachment(path, { action: 'preview', scopeId: 'target' }, options);
  await expect(preview(root)).resolves.toMatchObject({ existing: 'active' });
  await expect(relocate('source')).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_DENIED', params: { reason: 'scope' } });
  const moved = root + '-moved';
  await rename(root, moved);
  for (const read of [() => preview(moved), () => relocateConfiguredProjectAttachment(moved, 'target', options)]) {
    await expect(read()).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_TARGET_MOVED' });
  }
  await rename(moved, root);
  await expect(relocate('target')).resolves.toMatchObject({ status: 'current', projectId });
  expect(await readFile(registrationPath)).toEqual(registered);
  expect(await snapshotBytes(root)).toEqual(local);
}

export async function checkWitnessedTarget(moved: {
  f: { a: string; b: string; options: Options }; ref: { projectId: string };
  source(): Promise<unknown>; bytes(): Promise<{ registry: string }>;
}, personEffectWitness: { allowed: boolean }) {
  const sourceHistory = await prepareRebindHistory(await loadComposedConfig(moved.f.a, moved.f.options));
  const targetHistory = await prepareRebindHistory(await loadComposedConfig(moved.f.b, moved.f.options));
  await moved.source();
  for (const lang of ['en', 'tr']) {
    const list = await cliIn(moved.f.a, ['audit', 'list', '--scope', 'source', '--lang', lang], moved.f.options.env);
    expect(list.exit, list.output).toBe(0);
    const waiting = lang === 'en' ? 'Projects waiting: 1.' : 'Bekleyen projeler: 1.';
    expect(list.output).toContain(waiting);
    const shown = await cliIn(moved.f.a, ['audit', 'show', '3', '--scope', 'source', '--lang', lang], moved.f.options.env);
    expect(shown.exit, shown.output).toBe(0);
    expect(shown.output).toContain(waiting);
  }
  const config = await loadComposedConfig(moved.f.b, moved.f.options);
  for (const key of [...config.cli.agentEnvironment, 'CI']) vi.stubEnv(key, undefined);
  personEffectWitness.allowed = true;
  const reconcile = () => relocateConfiguredProjectAttachment(moved.f.b, 'target', moved.f.options);
  await expect(reconcile()).resolves.toMatchObject({ status: 'relocated' });
  await expect(reconcile()).resolves.toMatchObject({ status: 'current' });
  await checkReconciled(sourceHistory, targetHistory, JSON.parse((await moved.bytes()).registry).lineage.headIntentId, moved.ref.projectId);
}
