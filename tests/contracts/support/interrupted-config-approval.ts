import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, vi } from 'vitest';
import { readLocalOsIdentity } from '#adapters/index.js';
import { configuredApproval } from '#composition/core/approvals/index.js';
import { loadConfiguredScopeContext, withScopeAudit } from '#composition/core/scoped-request/index.js';
import { approvalSubject, type ApprovalRecord } from '#domain/index.js';
import { AuditApplication } from '#engine/index.js';
import { clearConfigCache, type ConfigLoadOptions } from '#platform/index.js';
import { terminalApproval } from './terminal-runtime-client.js';

/** Stop a real configured writer after its sealed intent, before file replacement. */
export async function interruptedConfigApproval(root: string, options: ConfigLoadOptions, scopeId: string, keyPath: string,
  submit: () => Promise<unknown>, pending: () => Promise<void>, resumeAfterExpiry = false) {
  const path = join(root, '.deckent/policy.json'), policy = JSON.parse(await readFile(path, 'utf8')) as { grants: unknown[] };
  const { issuer, subject } = readLocalOsIdentity();
  policy.grants.push({ id: 'company-setting', effect: 'require-approval', actions: ['write'], scopes: [scopeId],
    principals: [{ issuer, subject }], resource: { kind: 'config', ids: [`project:${keyPath}`] } });
  await writeFile(path, JSON.stringify(policy)); clearConfigCache();
  const file = join(root, '.deckent/config.json'), before = await readFile(file);
  const requests = async () => {
    const rows = await configuredApproval(root, 'list', { schemaVersion: 1, scopeId, afterId: null, limit: 50 }, options) as ApprovalRecord[];
    return rows.flatMap(({ request }) => {
      const change = approvalSubject(request);
      return change.kind === 'config-change' && change.keyPath === keyPath ? [{ approvalId: request.approvalId, commandId: change.commandId }] : [];
    });
  };
  const allow = (approvalId: string) => terminalApproval(root, 'decide', { schemaVersion: 1, scopeId, approvalId, commandId: `allow-${approvalId}`,
    expectedRevision: 0, decision: 'allow', reason: 'Reviewed', channel: 'local-terminal-card' }, options);
  await pending();
  const first = (await requests())[0]!;
  await allow(first.approvalId);
  const record = AuditApplication.prototype.record;
  const cut = vi.spyOn(AuditApplication.prototype, 'record').mockImplementation(function (this: AuditApplication, event) {
    const saved = record.call(this, event);
    if (saved.event.subject.kind === 'config-change' && saved.event.subject.approvalId === first.approvalId) throw Error('after seal');
    return saved;
  });
  try { await expect(submit()).rejects.toThrow('after seal'); } finally { cut.mockRestore(); }
  expect(await readFile(file)).toEqual(before);
  if (resumeAfterExpiry) vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 30 * 86_400_000);
  await pending();
  await pending();
  const rows = await requests(), second = rows.find(row => row.approvalId !== first.approvalId)!;
  expect(rows).toHaveLength(2);
  expect(second.commandId).not.toBe(first.commandId);
  expect(await readFile(file)).toEqual(before);
  await allow(second.approvalId);
  const result = await submit(), context = await loadConfiguredScopeContext(root, scopeId, options, 'read');
  const uses = await withScopeAudit(context, audit => audit.listKind(scopeId, 'config-change', 0, 50)
    .map(row => row.event.subject).filter(change => change.kind === 'config-change' && change.keyPath === keyPath), false, 'read');
  expect(uses).toMatchObject([first, second]);
  return result;
}
