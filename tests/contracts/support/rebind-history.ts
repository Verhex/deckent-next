import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect } from 'vitest';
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
