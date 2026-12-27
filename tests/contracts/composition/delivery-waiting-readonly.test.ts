import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { lstat, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openLocalIntegrityAuthority, readLocalOsIdentity, SqliteTargetQueue, type LocalPeerIdentity } from '#adapters/index.js';
import { RUNTIME_SERVICE_SCHEMA_VERSION } from '#engine/index.js';
// The service's own queue host, without opening a service.
// eslint-disable-next-line no-restricted-imports
import { createTargetQueueHost } from '#composition/core/runtime-service/internal/queue-host.js';
import { clearConfigCache, productResourcePath } from '#platform/index.js';
import { queueProject, SCOPE, TARGET } from '../support/delivery-queue-fixture.js';

// Review 343 P1: a terminal repeats this question by itself, so on any installation it may only read. No service runs here: every changed file is the question's own.
const tty = vi.hoisted(() => ({ open: true }));
vi.mock('#adapters/index.js', async original => ({ ...await original<object>(), captureLocalInteractiveTerminal: async () => tty.open ? { processStart: 'start', terminal: '/dev/pts/1' } : null }));
const roots: string[] = [];
beforeEach(() => { tty.open = true; vi.stubEnv('DECKENT_TEST_DOCKER_IMAGE', `sha256:${'a'.repeat(64)}`); });
afterEach(async () => { vi.unstubAllEnvs(); clearConfigCache(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

async function installation(have: { key: boolean; scope: boolean }) {
  const f = await queueProject({ roots, prefix: 'dn-waiting-read-', workers: { verify: '0' }, revision: 'waiting-read' }), path = productResourcePath(f.layout, 'ledger');
  if (have.key) await openLocalIntegrityAuthority(f.layout, 'authority.key', true);
  const { id, issuer, subject } = readLocalOsIdentity(), db = new DatabaseSync(path), queue = new SqliteTargetQueue(db);
  try {
    const company = String(db.prepare('SELECT company_id FROM companies').get()?.company_id ?? 'default');
    db.prepare('DELETE FROM scope_registry WHERE scope_id=?').run(SCOPE);
    if (have.scope) { db.prepare('INSERT OR IGNORE INTO companies(company_id) VALUES(?)').run(company); db.prepare("INSERT INTO scope_registry(scope_id,company_id,origin) VALUES(?,?,'admission')").run(SCOPE, company); }
    for (const runId of ['front', 'behind']) queue.enqueue({ schemaVersion: 1, commandId: runId, identity: { scopeId: SCOPE, runId, taskId: 't', attemptId: `${runId}-1`, generation: 1, layoutRevision: 'l' },
      target: { schemaVersion: 1, installationId: 'i', adapter: { id: 'git', version: 1 }, resourceBinding: 'a'.repeat(64), target: { kind: 'git-ref', id: TARGET } }, actor: { id, issuer, subject }, payloadDigest: 'b'.repeat(64), policyRevision: 'waiting-read',
      outputDigest: 'c'.repeat(64), acceptedRevision: 1, submittedAt: Date.now(), deadline: Date.now() + 600_000 }, { capacity: 8, perTarget: 4, activeTargets: 2, batchSize: 2, batchWindowMs: 1, leaseMs: 1000, verificationTimeoutMs: 60_000, revalidations: 2, reattempts: 1 } as never, () => {});
    db.exec("UPDATE target_queue SET state='awaiting-confirmation',record=json_set(record,'$.state','awaiting-confirmation') WHERE command_id='front'");
  } finally { db.close(); }
  const host = await createTargetQueueHost(f.project, 'service', f.options), peer: LocalPeerIdentity = { pid: process.pid, uid: process.getuid!(), gid: process.getgid!(), assurance: 'linux-so-peercred' };
  const ask = () => host.execute({ schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'ask', operation: 'challengeTargetQueue', input: { schemaVersion: 1, scopeId: SCOPE, ask: 'waiting' }, delivery: { maxResultBytes: 1 << 16 } } as never, peer, 1 << 17);
  return { ...f, ask };
}
/** Every file and folder of the installation with its content: the ledger, a sidecar file, a key or an identity that appears is a difference. */
async function tree(root: string): Promise<Record<string, string>> {
  const found: Record<string, string> = {};
  for (const name of (await readdir(root, { recursive: true })).sort()) { const path = join(root, name), info = await lstat(path); found[name] = info.isFile() ? `${info.mode}:${createHash('sha256').update(await readFile(path)).digest('hex')}` : `${info.mode}`; }
  return found;
}

describe.skipIf(process.platform !== 'linux')('what waits for the person is read without a write', () => {
  it('names the ticket that holds others, and leaves every file and record as it was', async () => {
    const f = await installation({ key: true, scope: true }), before = await tree(f.root); expect(Object.keys(before).filter(name => name.includes('identity'))).toEqual([]); // nor is a missing identity made
    expect(await f.ask()).toMatchObject({ waiting: [{ scopeId: SCOPE, runId: 'front', taskId: 't', commandId: 'front', reason: null }] }); expect(await tree(f.root)).toEqual(before);
  });
  it.each([['the key', { key: false, scope: true }], ['the scope record', { key: true, scope: false }]])('without %s it says nothing and makes none', async (_missing, have) => {
    const f = await installation(have), before = await tree(f.root);
    expect(await f.ask()).toMatchObject({ waiting: [] }); expect(await tree(f.root)).toEqual(before);
  });
  it('without a terminal it is refused before anything of the installation is read or made', async () => {
    const f = await installation({ key: false, scope: false }); await writeFile(productResourcePath(f.layout, 'policy'), 'broken'); const before = await tree(f.root); tty.open = false;
    await expect(f.ask()).rejects.toMatchObject({ code: 'QUEUE_AUTHORITY_REQUIRED' }); expect(await tree(f.root)).toEqual(before);
  });
});
