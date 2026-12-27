import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { lstat, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { localProjectAttachmentPorts, openLocalIntegrityAuthority, readAttachmentBootstrapConfig, readLocalOsIdentity, SqliteTargetQueue, type LocalPeerIdentity } from '#adapters/index.js';
import { ProjectAttachmentApplication, RUNTIME_SERVICE_SCHEMA_VERSION } from '#engine/index.js';
import { applyPolicyTemplateInstallation } from '#composition/core/installation/index.js';
import { configuredAttachmentStore, ensureConfiguredTerminalIdentity, inspectConfiguredInstallationSource } from '#composition/core/scoped-request/index.js';
import { openConfiguredAttemptStore } from '../support/configured-open.js';
// The service's own queue host, without opening a service.
// eslint-disable-next-line no-restricted-imports
import { createTargetQueueHost } from '#composition/core/runtime-service/internal/queue-host.js';
import { clearConfigCache, productResourcePath } from '#platform/index.js';
import { git, queueProject, SCOPE, TARGET } from '../support/delivery-queue-fixture.js';

// Review 343 P1: a terminal repeats this question by itself, so on any installation it may only read. No service runs here: every changed file is the question's own.
const tty = vi.hoisted(() => ({ open: true }));
vi.mock('#adapters/index.js', async original => ({ ...await original<object>(), captureLocalInteractiveTerminal: async () => tty.open ? { processStart: 'start', terminal: '/dev/pts/1' } : null }));
const roots: string[] = [];
beforeEach(() => { tty.open = true; vi.stubEnv('DECKENT_TEST_DOCKER_IMAGE', `sha256:${'a'.repeat(64)}`); });
afterEach(async () => { vi.unstubAllEnvs(); clearConfigCache(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

async function installation(have: { key: boolean; scope: boolean; identity?: false }) {
  const f = await queueProject({ roots, prefix: 'dn-waiting-read-', workers: { verify: '0' }, revision: 'waiting-read' }), path = productResourcePath(f.layout, 'ledger');
  if (have.identity !== false) { await ensureConfiguredTerminalIdentity(f.project, SCOPE, f.options); if (!have.key) await rm(join(f.data, 'approvals/authority.key'), { force: true }); }
  if (have.key) await openLocalIntegrityAuthority(f.layout, 'authority.key', true);
  fill(path, SCOPE, have.scope); return { ...f, ask: await asking(f.project, SCOPE, f.options) };
}
/** One ticket the person made that waits for the answer, and one behind it. */
function fill(path: string, scope: string, pinned: boolean) {
  const { id, issuer, subject } = readLocalOsIdentity(), db = new DatabaseSync(path), queue = new SqliteTargetQueue(db);
  try {
    const company = String(db.prepare('SELECT company_id FROM companies').get()?.company_id ?? 'default');
    db.prepare('DELETE FROM scope_registry WHERE scope_id=?').run(scope);
    if (pinned) { db.prepare('INSERT OR IGNORE INTO companies(company_id) VALUES(?)').run(company); db.prepare("INSERT INTO scope_registry(scope_id,company_id,origin) VALUES(?,?,'admission')").run(scope, company); }
    for (const runId of ['front', 'behind']) queue.enqueue({ schemaVersion: 1, commandId: runId, identity: { scopeId: scope, runId, taskId: 't', attemptId: `${runId}-1`, generation: 1, layoutRevision: 'l' },
      target: { schemaVersion: 1, installationId: 'i', adapter: { id: 'git', version: 1 }, resourceBinding: 'a'.repeat(64), target: { kind: 'git-ref', id: TARGET } }, actor: { id, issuer, subject }, payloadDigest: 'b'.repeat(64), policyRevision: 'waiting-read',
      outputDigest: 'c'.repeat(64), acceptedRevision: 1, submittedAt: Date.now(), deadline: Date.now() + 600_000 }, { capacity: 8, perTarget: 4, activeTargets: 2, batchSize: 2, batchWindowMs: 1, leaseMs: 1000, verificationTimeoutMs: 60_000, revalidations: 2, reattempts: 1 } as never, () => {});
    db.exec("UPDATE target_queue SET state='awaiting-confirmation',record=json_set(record,'$.state','awaiting-confirmation') WHERE command_id='front'");
  } finally { db.close(); }
}
async function asking(project: string, scopeId: string, options: Parameters<typeof createTargetQueueHost>[2]) {
  const host = await createTargetQueueHost(project, 'service', options), peer: LocalPeerIdentity = { pid: process.pid, uid: process.getuid!(), gid: process.getgid!(), assurance: 'linux-so-peercred' };
  return () => host.execute({ schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'ask', operation: 'challengeTargetQueue', input: { schemaVersion: 1, scopeId, ask: 'waiting' }, delivery: { maxResultBytes: 1 << 16 } } as never, peer, 1 << 17);
}
/** A project attached to a source installation by the real application; only the person's terminal witness is stood in for. */
async function attached() {
  const f = await queueProject({ roots, prefix: 'dn-waiting-attached-', workers: { verify: '0' }, revision: 'waiting-read' }), source = join(f.root, 'source'), project = join(f.root, 'attached'), options = { env: { HOME: join(f.root, 'home'), DECKENT_GLOBAL_HOME: join(f.root, 'global') } };
  await mkdir(source, { mode: 0o700 }); await mkdir(project, { mode: 0o700 }); await applyPolicyTemplateInstallation(source, 'source', options);
  const app = async (root: string) => { const config = await readAttachmentBootstrapConfig(root, options), store = configuredAttachmentStore(config, options);
    return new ProjectAttachmentApplication({ store, ...localProjectAttachmentPorts(config, options, store), authorize: async () => {}, source: (from, scope, actor) => inspectConfiguredInstallationSource(from, scope, actor, options),
      install: (attachment, identity) => applyPolicyTemplateInstallation(root, attachment.scopeId, options, { attachment, identity }) }); };
  const owner = await app(source); await owner.register(source, 'source', (await owner.registrationPreview(source, 'source')).planDigest);
  const target = await app(project), { attachment } = await target.apply('target', (await target.preview('target')).planDigest, randomUUID());
  const file = join(project, '.deckent/config.json'), { execution, admission, targetQueue, artifacts } = JSON.parse(await readFile(join(f.project, '.deckent/config.json'), 'utf8'));
  await writeFile(file, JSON.stringify({ ...JSON.parse(await readFile(file, 'utf8')), execution, admission, targetQueue, artifacts })); clearConfigCache();
  await git(project, 'init', '-q'); const opened = await openConfiguredAttemptStore(project, options); opened.store.close();
  await openLocalIntegrityAuthority(opened.layout, 'authority.key', true); fill(opened.path, 'target', true);
  return { root: f.root, source, ask: await asking(project, 'target', options), revoke: () => owner.revoke(attachment.projectId) };
}
/** Every file and folder of the installation with its content: the ledger, a sidecar file, a key or an identity that appears is a difference. */
async function tree(root: string): Promise<Record<string, string>> {
  const found: Record<string, string> = {};
  for (const name of (await readdir(root, { recursive: true })).sort()) { const path = join(root, name), info = await lstat(path); found[name] = info.isFile() ? `${info.mode}:${createHash('sha256').update(await readFile(path)).digest('hex')}` : `${info.mode}`; }
  return found;
}

describe.skipIf(process.platform !== 'linux')('what waits for the person is read without a write', () => {
  it('names the ticket that holds others, and leaves every file and record as it was', async () => {
    const f = await installation({ key: true, scope: true }), before = await tree(f.root);
    expect(await f.ask()).toMatchObject({ waiting: [{ scopeId: SCOPE, runId: 'front', taskId: 't', commandId: 'front', reason: null }] }); expect(await tree(f.root)).toEqual(before);
  });
  it.each([['the key', { key: false, scope: true }], ['the scope record', { key: true, scope: false }], ['the identity', { key: true, scope: true, identity: false as const }]])('without %s it says nothing and makes none', async (_missing, have) => {
    const f = await installation(have), before = await tree(f.root);
    expect(await f.ask()).toMatchObject({ waiting: [] }); expect(await tree(f.root)).toEqual(before);
  });
  it('without a terminal it is refused before anything of the installation is read or made', async () => {
    const f = await installation({ key: false, scope: false }); await writeFile(productResourcePath(f.layout, 'policy'), 'broken'); const before = await tree(f.root); tty.open = false;
    await expect(f.ask()).rejects.toMatchObject({ code: 'QUEUE_AUTHORITY_REQUIRED' }); expect(await tree(f.root)).toEqual(before);
  });
  // Review 343 (second round) P1.
  it('an attached project is answered while its attachment holds; once it is taken back, or the person left the source, it says nothing', async () => {
    const f = await attached(), named = { waiting: [{ scopeId: 'target', runId: 'front', commandId: 'front' }] }; let before = await tree(f.root);
    expect(await f.ask()).toMatchObject(named); expect(await tree(f.root)).toEqual(before);
    const policy = join(f.source, '.deckent/policy.json'), bytes = await readFile(policy); await writeFile(policy, JSON.stringify({ ...JSON.parse(bytes.toString('utf8')), grants: [] })); before = await tree(f.root);
    expect(await f.ask()).toMatchObject({ waiting: [] }); expect(await tree(f.root)).toEqual(before); // the person is no member of the source any more
    await writeFile(policy, bytes); expect(await f.ask()).toMatchObject(named); await f.revoke(); before = await tree(f.root);
    expect(await f.ask()).toMatchObject({ waiting: [] }); expect(await tree(f.root)).toEqual(before);
  });
});
