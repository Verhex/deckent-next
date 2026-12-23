import { afterEach, expect, it } from 'vitest';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { protocolPanelPort } from '#surfaces/core/cli-terminal/index.js';
import { planConfiguredProfileProtocol } from '#composition/core/model-connect/index.js';
import { createConfiguredConfigApplication, resolveConfiguredConfigPrincipal } from '#composition/core/config/index.js';
import { applyPolicyTemplateInstallation } from '#composition/core/installation/index.js';
import { providerConnectKind } from '#adapters/core/provider-connect/index.js';
import { lookupOpenAiCompatibleTariff } from '#adapters/core/provider-openai-chat/index.js';
import { openSqliteLedger } from '#adapters/core/sqlite-ledger/index.js';
import { openLocalIntegrityAuthority } from '#adapters/index.js';
import { clearConfigCache, getConfigFieldDefault, prepareProductFile, productResourcePath, resolveProductLayout } from '#platform/index.js';
import { RESPONSES_MODEL, responsesFixture } from '../support/openai-responses.js';
import { TARGET_SWAPS, targetSwap } from '../support/target-swap.js';

const roots: string[] = [];
afterEach(async () => { clearConfigCache(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
async function setup() {
  const root = await mkdtemp(join(tmpdir(), 'deckent-openai-protocol-')); roots.push(root);
  const options = { env: { DECKENT_GLOBAL_HOME: join(root, 'global'), HOME: join(root, 'home') } };
  await applyPolicyTemplateInstallation(root, 'installation');
  const layout = resolveProductLayout({ projectRoot: root }), path = join(root, '.deckent/config.json');
  const ledger = await prepareProductFile(layout, 'ledger', ['-wal', '-shm', '-journal']);
  openSqliteLedger(ledger, getConfigFieldDefault('storage').sqlite).close();
  await openLocalIntegrityAuthority(layout, getConfigFieldDefault('approvals').keyFile, true);
  const principal = await resolveConfiguredConfigPrincipal(root, 'installation', options), app = createConfiguredConfigApplication(root, options);
  const command = { principal, scopeId: 'installation', layer: 'project' as const };
  const endpoint = 'https://api.openai.com/v1/chat/completions', f = responsesFixture(endpoint);
  const profile = { ...f.profile, scopeId: 'installation', version: 3, adapter: { ...f.profile.adapter, version: 5, definition: {
    ...f.profile.adapter.definition, dialect: providerConnectKind('openai-api')!.connect!.dialect,
    tariff: lookupOpenAiCompatibleTariff(endpoint, RESPONSES_MODEL)!, authentication: { type: 'bearer', credentialRef: 'DECKENT_OPENAI_KEY' } } } };
  const foreign = { ...profile, scopeId: 'foreign', id: 'foreign' };
  await app.set({ ...command, commandId: 'seed-scope', keyPath: 'terminal.scopeId', value: 'installation' });
  await app.set({ ...command, commandId: 'seed-profiles', keyPath: 'provider_invocation_profiles', value: { schemaVersion: 1, profiles: [profile, foreign] } });
  const port = protocolPanelPort(root, 'installation', { planProfileProtocol: planConfiguredProfileProtocol,
    configApplication: createConfiguredConfigApplication, resolveConfigPrincipal: resolveConfiguredConfigPrincipal }, options, 'tr');
  const audits = () => { const db = new DatabaseSync(ledger, { readOnly: true }); try {
    return db.prepare('SELECT record FROM audit_events ORDER BY rowid').all().map(row => JSON.parse(String(row['record'])) as { event: { subject: Record<string, unknown> } });
  } finally { db.close(); } };
  return { root, options, path, profile, foreign, port, app, command, audits, policyPath: productResourcePath(layout, 'policy'), principal };
}
it.skipIf(process.platform === 'win32')('[unsupported on Windows: installation policy template needs POSIX layout and OS-user identity] the /model protocol preview applies through the real governed writer once, audited, keeping key/binding/allocation and the other scope', async () => {
  const f = await setup(), before = await readFile(f.path, 'utf8'), auditCount = f.audits().length;
  const view = await f.port.inspect();
  expect(view?.lines.map(line => line.text).join('\n')).toContain('/v1/responses');
  expect(await readFile(f.path, 'utf8')).toBe(before);
  expect((await f.port.apply(view!)).status).toBe('applied');
  const profiles = JSON.parse(await readFile(f.path, 'utf8')).provider_invocation_profiles.profiles as typeof f.profile[];
  expect(profiles[0]).toMatchObject({ version: 4, bindingDigest: f.profile.bindingDigest, allocation: f.profile.allocation,
    adapter: { version: 6, definition: { endpoint: 'https://api.openai.com/v1/responses', authentication: f.profile.adapter.definition.authentication } } });
  expect(profiles[1]).toEqual(f.foreign); expect(f.audits()).toHaveLength(auditCount + 1);
  expect(f.audits().at(-1)?.event.subject).toMatchObject({ kind: 'config-change', keyPath: 'provider_invocation_profiles', layer: 'project' });
  expect(await f.port.inspect()).toBeNull();
});
it.skipIf(process.platform === 'win32')('[unsupported on Windows: installation policy template needs POSIX layout and OS-user identity] policy approval holds the same migration command and writes nothing before a decision', async () => {
  const f = await setup(), policy = JSON.parse(await readFile(f.policyPath, 'utf8')) as { grants: Record<string, unknown>[] };
  policy.grants.push({ id: 'company-protocol-approval', effect: 'require-approval', actions: ['write'], scopes: ['installation'],
    principals: [{ issuer: f.principal.issuer, subject: f.principal.subject }], resource: { kind: 'config', ids: ['project:provider_invocation_profiles'] } });
  await writeFile(f.policyPath, JSON.stringify(policy), { mode: 0o600 }); clearConfigCache();
  const view = await f.port.inspect(), before = await readFile(f.path, 'utf8'), auditCount = f.audits().length;
  const pending = await f.port.apply(view!); expect(pending.status).toBe('approval-pending'); expect(pending.approvalId).toBeTruthy();
  expect(await readFile(f.path, 'utf8')).toBe(before); expect(f.audits()).toHaveLength(auditCount);
  expect((await f.port.apply(view!)).approvalId).toBe(pending.approvalId);
});
it.skipIf(process.platform === 'win32')('[unsupported on Windows: installation policy template needs POSIX layout and OS-user identity] no preview or a changed snapshot refuses the migration before writing', async () => {
  const f = await setup(), before = await readFile(f.path, 'utf8');
  await expect(f.port.apply({ detail: '', lines: [] })).rejects.toThrow('Önizlemeden sonra'); expect(await readFile(f.path, 'utf8')).toBe(before);
  const view = await f.port.inspect();
  await f.app.set({ ...f.command, commandId: 'concurrent', keyPath: 'language', value: 'en' });
  const concurrent = await readFile(f.path, 'utf8'), auditCount = f.audits().length;
  await expect(f.port.apply(view!)).rejects.toThrow('Önizlemeden sonra');
  expect(await readFile(f.path, 'utf8')).toBe(concurrent); expect(f.audits()).toHaveLength(auditCount);
});

it.skipIf(process.platform === 'win32').each(TARGET_SWAPS)('a protocol preview never migrates an identical profile in a retargeted installation (%s)', async kind => {
  const { mkdir } = await import('node:fs/promises');
  const f = await setup(), alias = f.options.env.DECKENT_GLOBAL_HOME, a = join(f.root, 'a'), b = join(f.root, 'b');
  const project = JSON.parse(await readFile(f.path, 'utf8'));
  const document = JSON.stringify({ provider_invocation_profiles: project.provider_invocation_profiles });
  delete project.provider_invocation_profiles;
  await writeFile(f.path, JSON.stringify(project));
  for (const target of [a, b]) { await mkdir(target); await writeFile(join(target, 'config.json'), document); }
  const folders = targetSwap(kind, alias, a, b);
  const view = await f.port.inspect(); expect(view).not.toBeNull();
  const moved = folders.swap();
  await expect(f.port.apply(view!)).rejects.toMatchObject({ code: 'CONFIG_CONCURRENT_REVISION_HOLD' });
  for (const target of [moved.a, moved.b]) expect(await readFile(join(target, 'config.json'), 'utf8')).toBe(document);
});
