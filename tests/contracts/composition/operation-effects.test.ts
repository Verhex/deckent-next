import { openLedgerDatabase } from '#adapters/core/sqlite-ledger/index.js';
import { createAttempt, createRun, reserveRunTasks, requestRunCancellation } from '#domain/index.js';
import { dispatchRecordSchema } from '#engine/index.js';
import { execution, graph, identity as fixtureIdentity } from '../domain/acceptance-fixture.js';
import { terminalApproval } from '../support/terminal-runtime-client.js';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { declareConfiguredOperation, inspectMaskedPeerOperation, submitPeerOperation } from '#composition/core/operations/index.js';
import { mkdtemp, mkdir, rm, writeFile, lstat, readdir, readFile, rename, unlink } from 'node:fs/promises';
import { writeFileSync } from 'node:fs';
import { tmpdir, hostname, userInfo } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, it, vi } from 'vitest';
import * as engine from '#engine/index.js';
import * as adapterNs from '#adapters/index.js';
import { resolveConfiguredInstallationIdentity } from '#composition/core/scoped-request/index.js';
import { applyPolicyTemplateInstallation } from '#composition/core/installation/index.js';
import { executeConfiguredOperation, compensateConfiguredOperation, inspectConfiguredOperation, configuredApproval } from '../../../src/index.js';
import { openConfiguredAttemptStore, publishConfiguredIdentities } from '../support/configured-open.js';
import { withOperationInventory, openServiceLedgerAnchor, openSqliteLedgerAnchor, FileInstallationIdentityStore, FileProjectIdentityStore, HttpConditionalEffectTarget, registerProviderConfig } from '#adapters/index.js';
import { createHash, randomUUID } from 'node:crypto';
import { SystemTrustedClock, loadConfig, clearConfigCache, productResourcePath, resolveProductLayout } from '#platform/index.js';
import { conditionalRecordServer } from '../support/conditional-record-server.js';

const exec = promisify(execFile);
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { vi.restoreAllMocks(); for (const close of cleanup.splice(0).reverse()) await close(); clearConfigCache(); });
const ref = (id: string) => ({ id, version: 1 });
const descriptor = (id: string, targetKind: string, extra: Record<string, unknown> = {}) => ({ schemaVersion: 1, operation: ref(id), targetKind,
  effectClass: 'write', approval: 'policy', precondition: 'record-version', compensation: null, inputMaxBytes: 4096, ...extra });

async function fixture(shared?: Awaited<ReturnType<typeof conditionalRecordServer>>) {
  const server = shared ?? await conditionalRecordServer(); if (!shared) cleanup.push(server.close);
  const root = await mkdtemp(join(tmpdir(), 'dn-effects-')); cleanup.push(() => rm(root, { recursive: true, force: true }));
  const project = join(root, 'project'); await mkdir(join(project, '.deckent'), { recursive: true, mode: 0o700 });
  const options = { env: { HOME: join(root, 'home') } };
  const target = (kind: string, idempotencyLookup: boolean) => ({ adapter: 'http-conditional', options: { kind, baseUrl: server.baseUrl, timeoutMs: 2000, responseMaxBytes: 65536, idempotencyLookup } });
  await writeFile(join(project, '.deckent/config.json'), JSON.stringify({ layout: { root: join(root, 'data') }, operations: {
    catalog: [descriptor('post-order', 'records', { compensation: ref('cancel-order') }), descriptor('cancel-order', 'records'),
      descriptor('approve-payment', 'records', { effectClass: 'irreversible', approval: 'required', precondition: 'none', admitWithinMs: 1 }),
      descriptor('post-blind', 'blind')],
    targets: [target('records', true), target('blind', false)] } }));
  registerProviderConfig(); // as every composed entry does before loading configuration
  const opened = await openConfiguredAttemptStore(project, options); opened.store.close();
  await publishConfiguredIdentities(project, options); // an initialized installation: both identities exist before any catalog write (KC-R4)
  const installationId = (await new FileInstallationIdentityStore(opened.layout, 2000).read() as { value: { installationId: string } }).value.installationId;
  const projectId = (await new FileProjectIdentityStore(project).read() as { value: { projectId: string } }).value.projectId;
  const principals = [{ issuer: hostname(), subject: String(userInfo().uid) }];
  const policy = (effect: 'allow' | 'require-approval' = 'allow', actions = ['execute', 'compensate', 'inspect'], gated = ['execute']) => writeFile(productResourcePath(opened.layout, 'policy'),
    JSON.stringify({ schemaVersion: 1, revision: `effects-${effect}`, restrictions: [], grants: [
      { id: 'operations', effect: 'allow', actions, scopes: ['s', 's2'], principals, resource: { kind: 'operation', ids: 'all' } },
      { id: 'approvals', effect: 'allow', actions: 'all', scopes: ['s', 's2'], principals, resource: { kind: 'approval', ids: 'all' } },
      ...(effect === 'require-approval' ? [{ id: 'gate', effect, actions: gated, scopes: ['s'], principals, resource: { kind: 'operation', ids: ['post-order'] } }] : []),
    ] }), { mode: 0o600 });
  await policy();
  const command = (commandId: string, extra: Record<string, unknown> = {}) => ({ schemaVersion: 1 as const, commandId, scopeId: 's', operation: ref('post-order'),
    target: { kind: 'records', id: 'PO-1' }, idempotencyKey: `key-${commandId}`, input: { amount: 10 }, expectedVersion: server.etag(server.records.get('PO-1') ?? 0), ...extra });
  const execute = (input: ReturnType<typeof command>) => executeConfiguredOperation(project, input as never, options);
  const redirect = async (baseUrl: string) => {
    const path = join(project, '.deckent/config.json');
    const config = JSON.parse(await readFile(path, 'utf8')) as { operations: { targets: { options: { kind: string; baseUrl: string } }[] } };
    for (const entry of config.operations.targets) if (entry.options.kind === 'records') entry.options.baseUrl = baseUrl;
    await writeFile(path, JSON.stringify(config)); clearConfigCache();
  };
  const ledger = productResourcePath(opened.layout, 'ledger');
  const state = (commandId: string) => {
    const db = new DatabaseSync(ledger, { readOnly: true });
    try { return db.prepare('SELECT state,sequence FROM effect_intents WHERE command_id=?').get(commandId); } finally { db.close(); }
  };
  server.records.set('PO-1', 1);
  return { path: opened.path, server, project, options, policy, command, execute, state, root, target, redirect, ledger, layout: opened.layout, installationId, projectId };
}
/** KC-R4 oracle, written out here (never the production helper): effect-key:1 and effect-key:2 over NUL-joined UTF-8 fields. */
const wire = (fields: readonly string[]) => createHash('sha256').update(fields.join('\0')).digest('hex');
const v1Key = (c: { scopeId: string; target: { kind: string; id: string }; operation: { id: string; version: number }; idempotencyKey: string }) =>
  wire(['effect-key:1', c.scopeId, c.target.kind, c.target.id, `${c.operation.id}@${c.operation.version}`, c.idempotencyKey]);
const v2Key = (f: { installationId: string; projectId: string }, c: Parameters<typeof v1Key>[0]) =>
  wire(['effect-key:2', f.installationId, f.projectId, c.scopeId, c.target.kind, c.target.id, `${c.operation.id}@${c.operation.version}`, c.idempotencyKey]);
const cliEntry = resolve('dist/composition/core/cli/internal/entry.js');

const peer = () => ({ assurance: 'linux-so-peercred' as const, pid: process.pid, uid: userInfo().uid, gid: userInfo().gid,
  connection: new AbortController().signal, isConnectionActive: () => true });
const inspect = (f: Awaited<ReturnType<typeof fixture>>, commandId: string, extra = {}, actor = peer()) =>
  inspectMaskedPeerOperation(f.project, { schemaVersion: 1, scopeId: 's', commandId, ...extra }, actor, f.options);

// Establish the latest WAL read mark before taking the baseline. Its first mmap write can change SHM timestamps.
function primeWalReadMark(writer: DatabaseSync) {
  writer.prepare('PRAGMA user_version').get();
}

// Include the membership read and sidecars. Watch the directory too: a created-then-removed journal must fail this check.
async function unchanged<T>(root: string, work: () => Promise<T>) {
  const files = async () => {
    const entries = await readdir(root, { recursive: true, withFileTypes: true });
    entries.sort((a, b) => join(a.parentPath, a.name).localeCompare(join(b.parentPath, b.name)));
    return Promise.all(entries.map(async item => {
      const file = join(item.parentPath, item.name), stat = await lstat(file, { bigint: true });
      const bytes = item.isFile() ? await readFile(file) : null;
      // SQLite reader marks and lock slots are transient. Nothing else in the index may change.
      if (file.endsWith('-shm') && bytes && bytes.length >= 128) bytes.fill(0, 100, 128);
      return [file, stat.ino, stat.mtimeNs, stat.ctimeNs, bytes ? createHash('sha256').update(bytes).digest('hex') : null];
    }));
  };
  const before = await files();
  try { return await work(); } finally { expect(await files()).toEqual(before); }
}
async function checkLease(f: Awaited<ReturnType<typeof fixture>>, sqlite: Awaited<ReturnType<typeof loadConfig>>['storage']['sqlite'],
  scenario: string, view: unknown) {
  const path = f.path, read = () => inspect(f, 'inspect-only');
  if (scenario !== 'late external writer') {
    const journalMode = scenario === 'delete lease' ? 'delete' : 'wal';
    // A retained reader must block the DELETE write or the WAL checkpoint immediately, regardless of host speed.
    const db = new DatabaseSync(path, { timeout: 0 });
    cleanup.push(() => db.close());
    expect(db.prepare('PRAGMA journal_mode=' + journalMode).get()?.journal_mode).toBe(journalMode);
    db.exec('CREATE TABLE noise(x)');
    const probe = vi.spyOn(DatabaseSync.prototype, 'prepare');
    const anchor = openServiceLedgerAnchor(path, { ...sqlite, journalMode });
    cleanup.push(() => anchor.close());
    const connection = probe.mock.contexts[0] as DatabaseSync;
    probe.mockRestore();
    await withOperationInventory(async open => {
      if (scenario === 'shared acquire') {
        const [one, two] = await Promise.all([open(path, 250), open(path, 250)]);
        expect(one).toBe(two);
        return;
      }
      const reader = await open(path, 250);
      expect((await reader.loadEffect('s', 'inspect-only')).state).toBe('settled');
      expect(connection.isTransaction).toBe(false);
      db.exec('INSERT INTO noise VALUES(1)');
      const checkpoint = db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();
      expect(checkpoint).toMatchObject({ busy: 0, log: journalMode === 'wal' ? 0 : -1 });
      if (journalMode === 'wal') expect((await lstat(path + '-wal')).size).toBe(0);
    });
    expect(connection.isTransaction).toBe(false);
    expect(await read()).toStrictEqual(view);
  } else {
    await rename(path, path + '.saved');
    const anchor = openServiceLedgerAnchor(path, sqlite, 'lazy');
    cleanup.push(() => anchor.close());
    await rename(path + '.saved', path);
    // A detached cold WAL ledger must remain sidecar-free even when the service is waiting for a writer.
    expect(await unchanged(f.root, read)).toStrictEqual(view);
    const writer = new DatabaseSync(path);
    cleanup.push(() => writer.close());
    writer.exec('CREATE TABLE noise(x)');
    primeWalReadMark(writer);
    const probe = vi.spyOn(DatabaseSync.prototype, 'prepare');
    expect(await unchanged(f.root, read)).toStrictEqual(view);
    const effectReader = () => probe.mock.contexts[probe.mock.calls.findIndex(([sql]) => sql.includes('FROM effect_intents'))] as DatabaseSync;
    const connection = effectReader();
    expect(connection.isOpen).toBe(true);
    expect(connection.isTransaction).toBe(false);
    probe.mockClear();
    expect(await unchanged(f.root, read)).toStrictEqual(view);
    expect(effectReader()).toBe(connection);
    probe.mockRestore();
  }
}

function bindAttemptProducer(db: DatabaseSync, root: string) {
  const identity = { ...fixtureIdentity, scopeId: 's' };
  const { scopeId, runId, layoutRevision, attemptId } = identity;
  const run = reserveRunTasks(createRun({ scopeId, runId, layoutRevision }, graph, 0, execution()), 0, [identity], 0);
  const attempt = createAttempt(identity);
  const dispatch = dispatchRecordSchema.parse({ schemaVersion: 2, owner: 'worker-owner', launch: 'granted', terminal: null,
    profile: { schemaVersion: 1, adapterId: 'test', adapterVersion: 1, parameters: {} },
    request: { protocolVersion: 1, identity, workspace: root, argv: ['fixture-command'] },
    grant: { generation: 1, grantedAt: 1, principal: { id: 'actor', issuer: 'test', subject: 'author' } } });
  db.prepare('INSERT INTO runs(scope_id,run_id,revision,snapshot,policy) VALUES(?,?,?,?,?)').run(scopeId, runId, run.revision, JSON.stringify(run), '{}');
  db.prepare('INSERT INTO attempts VALUES(?,?,?,?)').run(scopeId, attemptId, attempt.revision, JSON.stringify(attempt));
  db.prepare('INSERT INTO dispatches VALUES(?,?,?)').run(scopeId, attemptId, JSON.stringify(dispatch));
  db.prepare("UPDATE effect_intents SET record=json_set(record,'$.intent.producer',json(?)) WHERE command_id='inspect-only'")
    .run(JSON.stringify({ kind: 'attempt', identity }));
  return () => {
    const next = requestRunCancellation(run, run.revision, { now: 10, timeoutMs: 1000 });
    db.prepare('UPDATE runs SET list_v1=NULL,revision=?,snapshot=? WHERE scope_id=? AND run_id=?').run(next.revision, JSON.stringify(next), scopeId, runId);
  };
}

// Race a selected row, not the earlier session check that runs before the first autocommit read.
async function refuseChangedEvidence(f: Awaited<ReturnType<typeof fixture>>, table: 'dispatches' | 'effect_intents', change: () => void) {
  const probe = vi.spyOn(DatabaseSync.prototype, 'prepare');
  let changed = false;
  try {
    await expect(inspect(f, 'inspect-only', {}, { ...peer(), isConnectionActive() {
      if (!changed && probe.mock.calls.some(([sql]) => sql.includes('FROM ' + table))) {
        change();
        changed = true;
      }
      return true;
    } })).rejects.toMatchObject({ code: 'INVENTORY_UNAVAILABLE' });
    expect(changed).toBe(true);
  } finally { probe.mockRestore(); }
}

async function checkInspection(f: Awaited<ReturnType<typeof fixture>>, scenario: string) {
  const marker = 'private-operation-input';
  const command = f.command('inspect-only', { input: { nested: [{ private: marker }] } });
  await f.execute(command);
  const path = f.path, config = await loadConfig(f.project, { ...f.options, heal: false });
  const key = join(productResourcePath(config.productLayout, 'approvals'), config.approvals.keyFile);
  const read = () => inspect(f, 'inspect-only');
  const view = { schemaVersion: 1, record: { scopeId: 's', commandId: 'inspect-only', operation: ref('post-order'),
    state: 'settled', evidence: { kind: 'idempotency-record', observedAt: expect.any(Number) } } };
  const refused = async (work: () => Promise<unknown>) => {
    const error = await unchanged(f.root, work).then(() => null, (cause: unknown) => cause);
    expect(error).toMatchObject({ code: 'INVENTORY_UNAVAILABLE' });
    expect(JSON.stringify(error)).not.toContain(marker);
    expect(String(error)).not.toContain(marker);
  };
  if (scenario === 'delete lease' || scenario === 'wal lease' || scenario === 'shared acquire' || scenario === 'late external writer') {
    await checkLease(f, config.storage.sqlite, scenario, view);
  } else if (scenario === 'mask and authority') {
    await unchanged(f.root, async () => {
      expect(await read()).toStrictEqual(view);
      expect(await read()).toStrictEqual(view);
    });
    const invalid = await unchanged(f.root, () => inspect(f, 'inspect-only', { raw: true, input: marker })).catch((error: unknown) => error);
    expect(invalid).toMatchObject({ code: 'INVENTORY_QUERY_INVALID' });
    expect(JSON.stringify(invalid) + String(invalid)).not.toContain(marker);
    await refused(() => inspect(f, 'inspect-only', { scopeId: 'foreign' }));
    await refused(() => inspect(f, 'inspect-only', {}, { ...peer(), uid: userInfo().uid + 1 }));
    await refused(() => inspect(f, 'inspect-only', {}, { ...peer(), isConnectionActive: () => false }));
    await f.policy('allow', ['execute']);
    await refused(read);
    await refused(() => inspect(f, 'absent'));
    // An inspection that needs approval has no workflow: the masked Desktop read refuses like every other surface.
    await f.policy('require-approval', ['execute', 'compensate', 'inspect'], ['inspect']);
    await refused(read);
    await f.policy('allow', ['inspect']);
    await refused(() => inspect(f, 'absent'));
    expect(await unchanged(f.root, read)).toStrictEqual(view);
    const response = await read();
    for (const part of [response, response.record, response.record.operation, response.record.evidence]) expect(Object.isFrozen(part)).toBe(true);
  } else if (scenario === 'key and custody') {
    await rename(key, key + '.saved');
    await refused(read);
    await writeFile(key, 'invalid', { mode: 0o600 });
    await refused(read);
    await rename(key + '.saved', key);
    for (const suffix of ['-journal', '-wal', '-shm']) {
      await writeFile(path + suffix, 'incomplete', { mode: 0o600 });
      await refused(read);
      await unlink(path + suffix);
    }
    const old = new DatabaseSync(path);
    old.exec('PRAGMA user_version=1'); old.close();
    await refused(read);
    await rename(path, path + '.saved');
    await refused(read);
    await writeFile(path, '', { mode: 0o600 });
    await refused(read);
  } else {
    const db = openLedgerDatabase(path);
    let wal: Buffer, index: Buffer;
    try {
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      expect(await unchanged(f.root, read)).toStrictEqual(view);
      if (scenario !== 'record and WAL integrity') {
        db.exec('PRAGMA wal_autocheckpoint=0; CREATE TABLE noise(x); INSERT INTO noise VALUES(1)');
        const anchor = openServiceLedgerAnchor(path, config.storage.sqlite);
        cleanup.push(() => anchor.close());
        if (scenario === 'attempt producer') {
          const advance = bindAttemptProducer(db, f.root);
          primeWalReadMark(db);
          expect(await unchanged(f.root, read)).toStrictEqual(view);
          await refuseChangedEvidence(f, 'dispatches', advance);
          expect(await unchanged(f.root, read)).toStrictEqual(view);
        } else if (scenario === 'writer isolation') {
          db.exec("BEGIN; DELETE FROM effect_intents");
          try {
            expect(await unchanged(f.root, () => Promise.all([read(), read()]))).toStrictEqual([view, view]);
            expect(db.prepare('SELECT count(*) AS n FROM effect_intents').get()?.n).toBe(0);
          } finally { db.exec('ROLLBACK'); }
          const independent = openSqliteLedgerAnchor(path, config.storage.sqlite);
          try { expect(() => independent.exec('DELETE FROM effect_intents')).toThrow(); } finally { independent.close(); }
        } else if (scenario === 'unrelated commit') {
          let checks = 0;
          expect(await inspect(f, 'inspect-only', {}, { ...peer(), isConnectionActive() {
            if (++checks === 2) db.exec('INSERT INTO noise VALUES(2)');
            return true;
          } })).toStrictEqual(view);
          expect(checks).toBeGreaterThan(1);
        } else {
          const sql = 'PRAGMA cache_size=10; BEGIN; WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<2000) INSERT INTO noise SELECT randomblob(1000) FROM n';
          if (scenario === 'spilled rollback') db.exec(sql + '; ROLLBACK');
          else await expect(exec(process.execPath, ['-e', `const db=new (require('node:sqlite').DatabaseSync)(process.argv[1]);
            db.exec(process.argv[2]); process.kill(process.pid,'SIGKILL')`, path, sql])).rejects.toMatchObject({ signal: 'SIGKILL' });
          expect((await lstat(path + '-wal')).size).toBeGreaterThan(1_000_000);
          expect(await unchanged(f.root, read)).toStrictEqual(view);
          expect(db.prepare('SELECT count(*) AS n FROM noise').get()?.n).toBe(1);
          db.exec('INSERT INTO noise VALUES(2)');
          primeWalReadMark(db);
          expect(await unchanged(f.root, read)).toStrictEqual(view);
        }
        expect(f.server.operations).toHaveLength(1);
        return;
      }
      const row = db.prepare("SELECT record FROM effect_intents WHERE command_id='inspect-only'").get()!;
      const original = JSON.parse(String(row.record));
      const update = (record: unknown) => db.prepare("UPDATE effect_intents SET record=? WHERE command_id='inspect-only'").run(JSON.stringify(record));
      const changed = { ...original, evidence: { ...original.evidence, observedAt: original.evidence.observedAt + 1 } };
      db.exec('PRAGMA wal_autocheckpoint=0; BEGIN; CREATE TABLE extra(x); INSERT INTO extra VALUES(zeroblob(50000))');
      update(changed);
      db.exec('COMMIT');
      const state = () => db.prepare('SELECT total_changes() AS n, (SELECT count(*) FROM approvals) AS approvals, (SELECT count(*) FROM effect_intents) AS effects').get();
      const before = state();
      expect(await unchanged(f.root, read)).toStrictEqual({ ...view, record: { ...view.record, evidence: { kind: 'idempotency-record', observedAt: changed.evidence.observedAt } } });
      expect(state()).toEqual(before);
      wal = await readFile(path + '-wal');
      index = await readFile(path + '-shm');
      for (const intent of [
        { ...original.intent, command: { ...command, input: { altered: marker } } },
        { ...original.intent, command: { ...command, commandId: 'other' } },
        { ...original.intent, producer: undefined },
        { ...original.intent, targetBinding: undefined },
        { ...original.intent, wireKey: undefined },
        { ...original.intent, producer: { kind: 'attempt', identity: { scopeId: 's', runId: 'r', taskId: 't', attemptId: 'a', generation: 1, layoutRevision: 'l' } } },
        { ...original.intent, producer: { kind: 'attempt', identity: { scopeId: 'foreign', runId: 'r', taskId: 't', attemptId: 'a', generation: 1, layoutRevision: 'l' } } },
        { ...original.intent, descriptor: { ...original.intent.descriptor, operation: ref('other') } },
      ]) { update({ ...original, intent }); primeWalReadMark(db); await refused(read); }
      update(original);
      db.exec("INSERT INTO companies(company_id) VALUES('foreign'); UPDATE scope_registry SET company_id='foreign' WHERE scope_id='s'");
      primeWalReadMark(db);
      await refused(read);
      db.prepare("UPDATE scope_registry SET company_id=? WHERE scope_id='s'").run(config.company.id);
      await refuseChangedEvidence(f, 'effect_intents', () => update(changed));
      expect((await read()).record.evidence?.observedAt).toBe(changed.evidence.observedAt);
    } finally { db.close(); }
    // Even with both files present, a truncated frame or a damaged checksum must never expose the older main file.
    await writeFile(path + '-shm', index, { mode: 0o600 });
    await writeFile(path + '-wal', wal.subarray(0, -1), { mode: 0o600 });
    await refused(read);
    // A zero database-size field also occurs in an interior frame of a committed transaction.
    expect(wal.readUInt32BE(32 + 4)).toBe(0);
    const damaged = Buffer.from(wal);
    damaged[32 + 24] = damaged[32 + 24]! ^ 1;
    await writeFile(path + '-wal', damaged);
    await refused(read);
    wal[wal.length - 1] = wal[wal.length - 1]! ^ 1;
    await writeFile(path + '-wal', wal);
    await refused(read);
    await unlink(path + '-wal');
    await unlink(path + '-shm');
  }
  expect(f.server.operations).toHaveLength(1);
}

async function conditionalWrite(f: Awaited<ReturnType<typeof fixture>>) {
  const first = await f.execute(f.command('post'));
  expect(first).toMatchObject({ status: 'settled', sequence: 1, version: '"v2"', evidence: 'idempotency-record', compensates: null });
  expect(f.server.operations).toHaveLength(1);
  expect(await f.execute(f.command('post', { expectedVersion: '"v1"' }))).toEqual(first);
  expect(f.server.operations).toHaveLength(1);
  await expect(f.execute(f.command('other', { idempotencyKey: 'key-post', expectedVersion: '"v2"' }))).rejects.toMatchObject({ code: 'EFFECT_CONFLICT' });
  // KC-R5 (Astra item 3): an amount change under the same command is a conflict too; one durable row and one send remain.
  await expect(f.execute(f.command('post', { input: { amount: 11 }, expectedVersion: '"v2"' }))).rejects.toMatchObject({ code: 'EFFECT_CONFLICT' });
  expect({ post: f.state('post'), other: f.state('other'), posts: f.server.requests.posts }).toEqual({ post: { state: 'settled', sequence: 1 }, other: undefined, posts: 1 });
  // KC-R4: the installation never comes from the command; a caller-supplied one fails strict parsing before any I/O.
  await expect(f.execute({ ...f.command('forged'), installationId: randomUUID() } as never)).rejects.toThrow(); expect(f.state('forged')).toBeUndefined();
  expect((await inspectConfiguredOperation(f.project, { scopeId: 's', commandId: 'post' }, f.options)).record).toMatchObject({ state: 'settled', sequence: 1 });

  // A stale decision is refused before any intent; a change racing the write is refused by the target (If-Match) and recorded.
  await expect(f.execute(f.command('stale', { expectedVersion: '"v1"' }))).rejects.toMatchObject({ code: 'EFFECT_PRECONDITION_CHANGED' });
  expect(f.state('stale')).toBeUndefined();
  f.server.faults.bumpBeforeApply = 1;
  await expect(f.execute(f.command('raced'))).rejects.toMatchObject({ code: 'EFFECT_PRECONDITION_CHANGED' });
  expect(f.state('raced')).toEqual({ state: 'refused', sequence: 2 });
  await expect(f.execute(f.command('raced', { expectedVersion: '"v2"' }))).rejects.toMatchObject({ code: 'EFFECT_PRECONDITION_CHANGED' });
  expect(f.server.operations).toHaveLength(1);

  // C12 G2: a required approval is a pending result — no effect, no intent, the request is open for a decision.
  const pay = await f.execute(f.command('pay', { operation: ref('approve-payment'), expectedVersion: null }));
  expect(pay).toMatchObject({ schemaVersion: 2, status: 'approval-pending', commandId: 'pay', scopeId: 's', approval: { revision: 0 } });
  await f.policy('require-approval');
  expect(await f.execute(f.command('gated'))).toMatchObject({ status: 'approval-pending', commandId: 'gated' });
  expect(f.server.operations).toHaveLength(1); expect(f.state('pay')).toBeUndefined(); expect(f.state('gated')).toBeUndefined();
  await f.policy('allow', ['inspect']);
  await expect(f.execute(f.command('denied'))).rejects.toMatchObject({ code: 'POLICY_DENIED' });
  // No grant is refused before any ledger access: a recorded command id with another body is not a conflict probe for the unauthorized.
  await expect(f.execute(f.command('post', { input: { amount: 11 } }))).rejects.toMatchObject({ code: 'POLICY_DENIED' });
}

it.skipIf(process.platform !== 'linux').each([
  'settles a conditional write once, replays it, refuses stale and raced preconditions, and stops approval-gated operations before any effect',
  'delete lease', 'wal lease', 'shared acquire', 'late external writer', 'attempt producer',
  'mask and authority', 'key and custody', 'record and WAL integrity', 'unrelated commit', 'spilled rollback', 'crashed writer', 'writer isolation',
] as const)('[requires Linux live OS session /proc identity] %s', async scenario => {
  const f = await fixture();
  if (scenario.startsWith('settles')) await conditionalWrite(f);
  else await checkInspection(f, scenario);
});

it.skipIf(process.platform !== 'linux')('[requires Linux live OS session /proc identity] brokers a required operation approval: pending, decided allow, the same command settles once, the approval is consumed and bound to its command and input (C12 G1/G2)', async () => {
  const f = await fixture();
  await f.policy('require-approval');
  const decide = (approvalId: string, commandId: string, decision: 'allow' | 'deny') => terminalApproval(f.project, 'decide',
    { schemaVersion: 1, scopeId: 's', approvalId, commandId, expectedRevision: 0, decision, reason: 'Reviewed' }, f.options) as Promise<{ status: string }>;
  const pending = await f.execute(f.command('gated'));
  if (pending.status !== 'approval-pending') throw new Error(pending.status);
  // The same command asked again is the same pending request (idempotent on the action digest); nothing happened at the target.
  expect(await f.execute(f.command('gated'))).toEqual(pending);
  expect(f.server.operations).toHaveLength(0); expect(f.state('gated')).toBeUndefined();
  const listed = await configuredApproval(f.project, 'list', { schemaVersion: 1, scopeId: 's', afterId: null, limit: 10 }, f.options) as { request: { subject?: { kind: string; commandId?: string } } }[];
  expect(listed.map(record => record.request.subject)).toEqual([expect.objectContaining({ kind: 'operation', commandId: 'gated', target: { kind: 'records', id: 'PO-1' } })]);
  // Same command, other input: another subject, another request; the first approval never covers it.
  const other = await f.execute(f.command('gated', { input: { amount: 99 } }));
  expect(other).toMatchObject({ status: 'approval-pending' }); if (other.status !== 'approval-pending') throw new Error(other.status);
  expect(other.approval.approvalId).not.toBe(pending.approval.approvalId);

  expect(await decide(pending.approval.approvalId, 'allow-gated', 'allow')).toMatchObject({ status: 'decided' });
  const settled = await f.execute(f.command('gated'));
  expect(settled).toMatchObject({ schemaVersion: 1, status: 'settled', sequence: 1, version: '"v2"' });
  expect(f.server.operations).toHaveLength(1);
  // The intent carries the approval reference; a replay settles from the record without a new request.
  const record = (await inspectConfiguredOperation(f.project, { scopeId: 's', commandId: 'gated' }, f.options)).record;
  expect(record?.intent.approval).toEqual({ approvalId: pending.approval.approvalId, actionDigest: expect.stringMatching(/^[a-f0-9]{64}$/) });
  expect(await f.execute(f.command('gated', { expectedVersion: '"v1"' }))).toEqual(settled);
  const approvals = await configuredApproval(f.project, 'list', { schemaVersion: 1, scopeId: 's', afterId: null, limit: 10 }, f.options) as unknown[];
  expect(approvals).toHaveLength(2);
  expect(await unchanged(f.root, () => inspect(f, 'gated'))).toMatchObject({ record: { commandId: 'gated', state: 'settled' } });
  // KC-R4 on Desktop: that record carries this pair's v2 key and a D2 allow, so the masked read above verified both. Another pair's key is refused.
  expect(record?.intent.wireKey).toBe(v2Key(f, f.command('gated')));
  const keyed = new DatabaseSync(f.path), rekey = (key: string) => keyed.prepare("UPDATE effect_intents SET record=json_set(record,'$.intent.wireKey',?) WHERE command_id='gated'").run(key);
  try {
    rekey(v2Key({ installationId: randomUUID(), projectId: f.projectId }, f.command('gated')));
    await expect(unchanged(f.root, () => inspect(f, 'gated'))).rejects.toMatchObject({ code: 'INVENTORY_UNAVAILABLE' });
  } finally { rekey(record!.intent.wireKey!); keyed.close(); }
  // Consumed: a new command with the same input and target is not admitted by the earlier allow; it opens its own request.
  const again = await f.execute(f.command('gated-2', { expectedVersion: '"v2"' }));
  expect(again).toMatchObject({ status: 'approval-pending', commandId: 'gated-2' });
  if (again.status !== 'approval-pending') throw new Error(again.status);
  expect(again.approval.approvalId).not.toBe(pending.approval.approvalId); expect(f.server.operations).toHaveLength(1);
  // Deny is a typed refusal for that command; a different command opens its own request.
  await decide(again.approval.approvalId, 'deny-gated-2', 'deny');
  await expect(f.execute(f.command('gated-2', { expectedVersion: '"v2"' }))).rejects.toMatchObject({ code: 'APPROVAL_DENIED' });
  expect(f.state('gated-2')).toBeUndefined();
  // Catalog admitWithinMs: an allow that is not used in time is refused; nothing is sent.
  const late = await f.execute(f.command('late', { operation: ref('approve-payment'), expectedVersion: null }));
  if (late.status !== 'approval-pending') throw new Error(late.status);
  // The product measures the window on its trusted wall clock (process floor over Date.now), not on timers: the decision is stamped at a
  // frozen instant and the admission runs 50 ms later, so the case never depends on how the host wall clock moves (WSL2 steps it back ~2 s).
  const wall = vi.spyOn(Date, 'now'), decidedAt = new SystemTrustedClock().sample().wallMs; wall.mockReturnValue(decidedAt);
  await decide(late.approval.approvalId, 'allow-late', 'allow');
  wall.mockReturnValue(decidedAt + 50);
  await expect(f.execute(f.command('late', { operation: ref('approve-payment'), expectedVersion: null }))).rejects.toMatchObject({ code: 'APPROVAL_EXPIRED' });
  expect(f.state('late')).toBeUndefined(); expect(f.server.operations).toHaveLength(1);
  wall.mockRestore();
  const db = new DatabaseSync(f.path);
  try {
    db.prepare("UPDATE approvals SET snapshot=json_set(snapshot,'$.mac',?) WHERE approval_id=?").run('0'.repeat(64), pending.approval.approvalId);
    await expect(unchanged(f.root, () => inspect(f, 'gated'))).rejects.toMatchObject({ code: 'INVENTORY_UNAVAILABLE' });
  } finally { db.close(); }

  // KC-R4 P1, separate processes: an allow decided under installation A, still unused and inside its window, never admits the same command once the
  // installation identity reads B. B gets its own pending request (repeatable), with no effect row, observation, lookup or write; A then settles once under R.
  const c = await fixture(); await c.policy('require-approval');
  const copied = c.command('copied'), input = join(c.root, 'copied.json'); await writeFile(input, JSON.stringify(copied));
  const run = async () => JSON.parse((await exec(process.execPath, [cliEntry, 'operation', 'execute', '--input', input, '--json'], { cwd: c.project, env: { ...process.env, ...c.options.env } })).stdout);
  const first = await run(); expect(first).toMatchObject({ status: 'approval-pending', commandId: 'copied' });
  expect(await terminalApproval(c.project, 'decide', { schemaVersion: 1, scopeId: 's', approvalId: first.approval.approvalId, commandId: 'allow-copied', expectedRevision: 0,
    decision: 'allow', reason: 'Reviewed' }, c.options)).toMatchObject({ status: 'decided' });
  const identityFile = join(productResourcePath(c.layout, 'installationIdentity'), 'identity.json'), originalIdentity = await readFile(identityFile);
  await writeFile(identityFile, originalIdentity.toString().replace(c.installationId, randomUUID()));
  const copiedRun = await run().catch((error: { stderr?: string }) => error.stderr ?? String(error));
  expect({ copiedRun, again: await run().catch((error: { stderr?: string }) => error.stderr ?? String(error)), row: c.state('copied'), requests: c.server.requests })
    .toEqual({ copiedRun: expect.objectContaining({ status: 'approval-pending', commandId: 'copied' }), again: copiedRun, row: undefined, requests: { posts: 0, observations: 0, lookups: 0 } });
  expect(copiedRun.approval.approvalId).not.toBe(first.approval.approvalId);
  await writeFile(identityFile, originalIdentity);
  expect(await run()).toMatchObject({ status: 'settled', commandId: 'copied', sequence: 1 });
  expect({ pinned: (await inspectConfiguredOperation(c.project, { scopeId: 's', commandId: 'copied' }, c.options)).record?.intent.approval?.approvalId,
    keys: c.server.operations.map(item => item.key) }).toEqual({ pinned: first.approval.approvalId, keys: [v2Key(c, copied)] });

  // KC-R5 (Astra item 1), the real `--new`: a copy of the whole installation (the original stays live) takes a new installation ID and keeps P.
  // Rotation sends nothing; the copied unused allow asks again; the inherited open v2 effect is blocked, never rekeyed; the inherited open v1
  // effect keeps its stored key and asks for a new decision; fresh authorized work on a free record uses the new pair.
  const n = await fixture(), on = (id: string, commandId: string, extra: Record<string, unknown> = {}) => n.command(commandId, { target: { kind: 'records', id }, expectedVersion: '"v1"', ...extra });
  for (const id of ['PO-2', 'PO-3', 'PO-4', 'PO-5']) n.server.records.set(id, 1);
  for (const [id, commandId] of [['PO-2', 'n-open'], ['PO-3', 'n-legacy']] as const) {
    n.server.faults.dropAfterWrite = 1; n.server.faults.lookupDown = 1;
    await expect(n.execute(on(id, commandId))).rejects.toMatchObject({ code: 'EFFECT_OUTCOME_UNKNOWN' });
  }
  const legacyOpen = on('PO-3', 'n-legacy'), legacySent = n.server.operations.at(-1)!.key;
  n.server.idempotency.set(v1Key(legacyOpen), n.server.idempotency.get(legacySent)!); n.server.idempotency.delete(legacySent);
  const ledgerDb = new DatabaseSync(n.ledger);
  try { ledgerDb.prepare("UPDATE effect_intents SET record=json_set(record,'$.intent.wireKey',?) WHERE command_id='n-legacy'").run(v1Key(legacyOpen)); } finally { ledgerDb.close(); }
  await n.policy('require-approval');
  const unused = await n.execute(on('PO-4', 'n-unused')); if (unused.status !== 'approval-pending') throw new Error(unused.status);
  await terminalApproval(n.project, 'decide', { schemaVersion: 1, scopeId: 's', approvalId: unused.approval.approvalId, commandId: 'n-unused-allow', expectedRevision: 0, decision: 'allow', reason: 'Reviewed' }, n.options);
  const copyRoot = `${n.root}-clone`; cleanup.push(() => rm(copyRoot, { recursive: true, force: true })); await exec('cp', ['-a', n.root, copyRoot]);
  const copy = { project: join(copyRoot, 'project'), options: { env: { HOME: join(copyRoot, 'home') } } }, copyConfig = join(copy.project, '.deckent/config.json');
  await writeFile(copyConfig, JSON.stringify({ ...JSON.parse(await readFile(copyConfig, 'utf8')), layout: { root: join(copyRoot, 'data') } })); clearConfigCache();
  vi.spyOn(adapterNs, 'attestLocalInteractiveTerminal').mockResolvedValue(true);
  const sentBefore = { ...n.server.requests }, rotated = await resolveConfiguredInstallationIdentity(copy.project, 'new', copy.options);
  const copyProject = (await new FileProjectIdentityStore(copy.project).read() as { value: { projectId: string } }).value.projectId;
  const copyExec = (input: unknown) => executeConfiguredOperation(copy.project, input as never, copy.options).then(result => result, (error: { code?: string }) => error.code);
  const reasked = await copyExec(on('PO-4', 'n-unused')) as { status?: string; approval?: { approvalId: string } };
  const inherited = { open: await copyExec(on('PO-2', 'n-open')), legacy: await copyExec(on('PO-3', 'n-legacy')),
    legacyKey: (await inspectConfiguredOperation(copy.project, { scopeId: 's', commandId: 'n-legacy' }, copy.options)).record?.intent.wireKey };
  expect({ rotated: rotated.installationId !== n.installationId && rotated.previousInstallationId === n.installationId, project: copyProject, sent: n.server.requests,
    reasked: reasked.status === 'approval-pending' && reasked.approval?.approvalId !== unused.approval.approvalId, open: inherited.open, legacy: (inherited.legacy as { status?: string }).status, legacyKey: inherited.legacyKey })
    .toEqual({ rotated: true, project: n.projectId, sent: sentBefore, reasked: true, open: 'EFFECT_TARGET_CHANGED', legacy: 'approval-pending', legacyKey: v1Key(legacyOpen) });
  const freshWork = on('PO-5', 'n-fresh'), asked = await copyExec(freshWork) as { approval: { approvalId: string } };
  await terminalApproval(copy.project, 'decide', { schemaVersion: 1, scopeId: 's', approvalId: asked.approval.approvalId, commandId: 'n-fresh-allow', expectedRevision: 0, decision: 'allow', reason: 'Reviewed' }, copy.options);
  expect(await copyExec(freshWork)).toMatchObject({ status: 'settled', commandId: 'n-fresh' });
  expect(n.server.operations.at(-1)!.key).toBe(v2Key({ installationId: rotated.installationId, projectId: n.projectId }, freshWork));

  // KC-R6 (lead decision on W6): a cloned project folder (project identity only) and a fresh `init policy --apply` adopt that unflagged project
  // into the guard; each clone writes under its own installation's v2 key. A flagged identity stays unproven, an existing ledger is refused.
  const cloned = async (name: string, prepare?: (project: string, data: string) => Promise<void>) => {
    const root = `${n.root}-${name}`, project = join(root, 'project'), data = join(root, 'data'), options = { env: { HOME: join(root, 'home') } };
    cleanup.push(() => rm(root, { recursive: true, force: true })); await mkdir(join(project, '.deckent'), { recursive: true, mode: 0o700 });
    await exec('cp', ['-a', join(n.project, '.deckent/project-identity'), join(project, '.deckent/project-identity')]);
    await writeFile(join(project, '.deckent/config.json'), JSON.stringify({ ...JSON.parse(await readFile(join(n.project, '.deckent/config.json'), 'utf8')), layout: { root: data } }), { mode: 0o600 });
    await prepare?.(project, data); clearConfigCache();
    const guardPath = join(productResourcePath(resolveProductLayout({ projectRoot: project, root: data }), 'installationIdentity'), 'catalog-project.v1.json');
    const before = await readFile(guardPath, 'utf8').catch(() => null);
    const installed = await applyPolicyTemplateInstallation(project, 's', options).then(result => result.status, (error: { code?: string; params?: { reason?: string } }) => `${error.code}:${error.params?.reason ?? ''}`);
    const layout = resolveProductLayout({ projectRoot: project, root: data }), guard = await readFile(join(productResourcePath(layout, 'installationIdentity'), 'catalog-project.v1.json'), 'utf8').then(JSON.parse, () => null);
    return { project, options, layout, installed, guard, guardUnchanged: await readFile(guardPath, 'utf8').catch(() => null) === before };
  };
  const writeFrom = async (c: Awaited<ReturnType<typeof cloned>>, id: string) => {
    await writeFile(productResourcePath(c.layout, 'policy'), await readFile(productResourcePath(n.layout, 'policy')), { mode: 0o600 }); clearConfigCache();
    n.server.records.set(id, 1); const input = on(id, `clone-${id}`);
    const result = await executeConfiguredOperation(c.project, input as never, c.options).then(value => value.status, (error: { code?: string }) => error.code);
    const installationId = (await new FileInstallationIdentityStore(c.layout, 2000).read() as { value: { installationId: string } }).value.installationId;
    return { result, key: n.server.operations.at(-1)?.key === v2Key({ installationId, projectId: n.projectId }, input) ? 'own-v2' : 'other', installationId };
  };
  await n.policy('allow');
  const cloneA = await cloned('clone-a'), cloneB = await cloned('clone-b');
  const writes = cloneA.installed === 'installed' && cloneB.installed === 'installed' ? [await writeFrom(cloneA, 'PO-6'), await writeFrom(cloneB, 'PO-7')] : [];
  const flagged = await cloned('clone-flagged', async project => { await writeFile(join(project, '.deckent/project-identity/catalog-unproven.v1.json'), '{"schemaVersion":1}\n', { mode: 0o600 }); });
  const withLedger = await cloned('clone-ledger', async (_project, data) => { await exec('cp', ['-a', join(n.root, 'data'), data]); });
  expect({ clones: [cloneA, cloneB].map(c => ({ installed: c.installed, guard: c.guard })), writes: writes.map(w => ({ result: w.result, key: w.key })),
    distinct: writes.length === 2 && writes[0]!.installationId !== writes[1]!.installationId, flagged: { installed: flagged.installed, guard: flagged.guard },
    ledger: { refused: withLedger.installed !== 'installed', guardUnchanged: withLedger.guardUnchanged } })
    .toEqual({ clones: Array(2).fill({ installed: 'installed', guard: { schemaVersion: 1, projectId: n.projectId } }),
      writes: Array(2).fill({ result: 'settled', key: 'own-v2' }), distinct: true, flagged: { installed: 'PROJECT_IDENTITY_UNAVAILABLE:unproven', guard: null },
      ledger: { refused: true, guardUnchanged: true } });
});

it.skipIf(process.platform !== 'linux')('[requires Linux live OS session /proc identity] runs the approval flow end to end on the product CLI and through the SDK wait wrapper: pending, decided, the same command settles (C12 G2)', async () => {
  const f = await fixture();
  await f.policy('require-approval');
  const cli = async (...args: string[]) => JSON.parse((await exec(process.execPath, [resolve('dist/composition/core/cli/internal/entry.js'), ...args, '--json'],
    { cwd: f.project, env: { ...process.env, ...f.options.env } })).stdout);
  const input = join(f.root, 'gated.json'); await writeFile(input, JSON.stringify(f.command('cli-gated')));
  const pending = await cli('operation', 'execute', '--input', input);
  expect(pending).toMatchObject({ schemaVersion: 2, status: 'approval-pending', commandId: 'cli-gated', approval: { revision: 0 } });
  expect(f.server.operations).toHaveLength(0); expect(f.state('cli-gated')).toBeUndefined();
  // The decision: the same session-authenticated `decideApproval` every surface uses (the CLI `approval decide` reaches it through the
  // running runtime service, which this test does not start; the SDK path is the local-sdk channel of the one application).
  const decide = (approvalId: string, commandId: string, decision: 'allow' | 'deny') => terminalApproval(f.project, 'decide',
    { schemaVersion: 1, scopeId: 's', approvalId, commandId, expectedRevision: 0, decision, reason: 'Reviewed' }, f.options) as Promise<{ status: string }>;
  expect(await decide(pending.approval.approvalId, 'cli-allow', 'allow')).toMatchObject({ status: 'decided', decision: { decision: 'allow' } });
  const settled = await cli('operation', 'execute', '--input', input);
  expect(settled).toMatchObject({ schemaVersion: 1, status: 'settled', commandId: 'cli-gated', sequence: 1, version: '"v2"' });
  expect(f.server.operations).toHaveLength(1); expect(f.state('cli-gated')).toEqual({ state: 'settled', sequence: 1 });
  expect((await cli('operation', 'inspect', '--scope', 's', '--command-id', 'cli-gated')).record.intent.approval).toMatchObject({ approvalId: pending.approval.approvalId });

  // SDK wait wrapper: the core never blocks; the wrapper polls the request and resubmits once after an allow. A timeout returns the pending outcome.
  const waited = await executeConfiguredOperation(f.project, f.command('sdk-gated', { expectedVersion: '"v2"' }) as never, f.options, { awaitApproval: { timeoutMs: 30, pollMs: 5 } });
  expect(waited).toMatchObject({ status: 'approval-pending', commandId: 'sdk-gated' }); if (waited.status !== 'approval-pending') throw new Error(waited.status);
  expect(f.server.operations).toHaveLength(1);
  const settling = executeConfiguredOperation(f.project, f.command('sdk-gated', { expectedVersion: '"v2"' }) as never, f.options, { awaitApproval: { timeoutMs: 5_000, pollMs: 5 } });
  await new Promise(resolve => setTimeout(resolve, 30));
  await terminalApproval(f.project, 'decide', { schemaVersion: 1, scopeId: 's', approvalId: waited.approval.approvalId, commandId: 'sdk-allow', expectedRevision: 0, decision: 'allow', reason: 'Reviewed' }, f.options);
  expect(await settling).toMatchObject({ status: 'settled', commandId: 'sdk-gated', sequence: 2, version: '"v3"' });
  expect(f.server.operations).toHaveLength(2);
  // The CLI wait: `--wait` polls up to the given time; a deny while waiting is the typed refusal.
  const denyInput = join(f.root, 'deny.json'); await writeFile(denyInput, JSON.stringify(f.command('cli-denied', { expectedVersion: '"v3"' })));
  const opened = await cli('operation', 'execute', '--input', denyInput);
  const waiting = exec(process.execPath, [resolve('dist/composition/core/cli/internal/entry.js'), 'operation', 'execute', '--input', denyInput, '--wait', '5000', '--json'],
    { cwd: f.project, env: { ...process.env, ...f.options.env } });
  await new Promise(resolve => setTimeout(resolve, 300));
  await decide(opened.approval.approvalId, 'cli-deny', 'deny');
  await expect(waiting).rejects.toMatchObject({ stderr: expect.stringContaining('APPROVAL_DENIED') });
  expect(f.server.operations).toHaveLength(2); expect(f.state('cli-denied')).toBeUndefined();

  // KC-R5 P2: after the decision the waiter opens one authorized context from the root again (unchanged: `sdk-gated` settled above). A change
  // while it waits, with the old files still reachable, stops before any claim or send in any ledger: the data root moves (the fresh context's
  // own identity admission refuses), the ledger moves inside the root, or the operation's owner (its target endpoint) changes.
  const realWait = engine.awaitOperationApproval, configPath = join(f.project, '.deckent/config.json'), original = await readFile(configPath, 'utf8');
  const moved = join(f.root, 'moved-data'), copiedLedger = join(f.root, 'data/state/moved.db');
  const drifts = { root: async () => { await exec('cp', ['-a', join(f.root, 'data'), moved]);
    await writeFile(configPath, JSON.stringify({ ...JSON.parse(original), layout: { root: moved } })); },
  ledger: async () => { const db = new DatabaseSync(f.ledger); try { db.exec(`VACUUM INTO '${copiedLedger}'`); } finally { db.close(); } await exec('chmod', ['600', copiedLedger]);
    await writeFile(configPath, JSON.stringify({ ...JSON.parse(original), layout: { root: join(f.root, 'data'), resources: { ledger: 'state/moved.db' } } })); },
  owner: () => f.redirect('http://127.0.0.1:9') };
  const intent = (path: string, commandId: string) => { let db: DatabaseSync; try { db = new DatabaseSync(path, { readOnly: true }); } catch { return null; } try { return db.prepare('SELECT state FROM effect_intents WHERE command_id=?').get(commandId); } finally { db.close(); } };
  const outcomes: Record<string, unknown> = {};
  for (const [name, drift] of Object.entries(drifts)) {
    const commandId = `sdk-${name}`;
    vi.spyOn(engine, 'awaitOperationApproval').mockImplementationOnce(async (...args) => { const decided = await realWait(...args); await drift(); clearConfigCache(); return decided; });
    const drifting = executeConfiguredOperation(f.project, f.command(commandId) as never, f.options, { awaitApproval: { timeoutMs: 5_000, pollMs: 5 } })
      .catch((error: { code?: string }) => error.code);
    let requested: string | undefined;
    for (let tries = 0; !requested && tries < 200; tries += 1) {
      await new Promise(resolve => setTimeout(resolve, 10));
      requested = (await configuredApproval(f.project, 'list', { schemaVersion: 1, scopeId: 's', afterId: null, limit: 50 }, f.options) as { request: { approvalId: string; subject?: { commandId?: string } } }[])
        .find(item => item.request.subject?.commandId === commandId)?.request.approvalId;
    }
    await decide(requested!, `${commandId}-allow`, 'allow');
    outcomes[name] = { result: await drifting, intents: [f.ledger, join(moved, f.ledger.slice(join(f.root, 'data').length)), copiedLedger].map(path => intent(path, commandId) ?? null) };
    await writeFile(configPath, original); clearConfigCache();
  }
  const none = { intents: [null, null, null] };
  // The root move stops in the fresh context's own identity admission where the host binds the installation (every Linux root with an inode),
  // else in the comparison: either refusal is before the claim and the write.
  const rootStop = ['INSTALLATION_IDENTITY_RELOCATED', 'OPERATION_CONTEXT_CHANGED'].includes((outcomes.root as { result: string }).result) ? 'stopped' : outcomes.root;
  expect({ outcomes: { ...outcomes, root: { result: rootStop, intents: (outcomes.root as { intents: unknown }).intents } }, posts: f.server.requests.posts }).toEqual({ posts: 2, outcomes: { root: { result: 'stopped', ...none },
    ledger: { result: 'OPERATION_CONTEXT_CHANGED', ...none }, owner: { result: 'OPERATION_CONTEXT_CHANGED', ...none } } });
});

it.skipIf(process.platform !== 'linux')('[requires Linux live OS session /proc identity] recovers interrupted effects from target evidence and never retries an unknown outcome blindly', async () => {
  const f = await fixture();
  // Crash after the intent, before the write: the target is busy until the same command settles it.
  vi.spyOn(HttpConditionalEffectTarget.prototype, 'apply').mockImplementationOnce(async () => { throw new Error('process died before write'); });
  await expect(f.execute(f.command('first'))).rejects.toThrow();
  expect(f.state('first')).toEqual({ state: 'claimed', sequence: 1 });
  await expect(f.execute(f.command('second', { expectedVersion: '"v1"' }))).rejects.toMatchObject({ code: 'EFFECT_TARGET_BUSY' });
  expect(await f.execute(f.command('first', { expectedVersion: '"v1"' }))).toMatchObject({ status: 'settled', sequence: 1 });
  expect(f.server.operations).toHaveLength(1);

  // The write reached the target but the response was lost: the idempotency record settles it without a second write.
  f.server.faults.dropAfterWrite = 1;
  expect(await f.execute(f.command('dropped'))).toMatchObject({ status: 'settled', sequence: 2, version: '"v3"' });
  expect(f.server.operations).toHaveLength(2);
  // Lost response and the evidence endpoint is down: unknown now, settled later from evidence, still one write.
  f.server.faults.dropAfterWrite = 1; f.server.faults.lookupDown = 1;
  await expect(f.execute(f.command('uncertain'))).rejects.toMatchObject({ code: 'EFFECT_OUTCOME_UNKNOWN' });
  expect(f.state('uncertain')).toEqual({ state: 'unknown', sequence: 3 });
  expect(await unchanged(f.root, () => inspect(f, 'uncertain'))).toMatchObject({ record: { state: 'unknown', evidence: null } });
  await expect(f.execute(f.command('blocked', { expectedVersion: '"v4"' }))).rejects.toMatchObject({ code: 'EFFECT_TARGET_BUSY', params: { earlier: 'uncertain' } }); // L248
  expect(await f.execute(f.command('uncertain', { expectedVersion: '"v3"' }))).toMatchObject({ status: 'settled', sequence: 3, version: '"v4"' });
  expect(f.server.operations).toHaveLength(3);

  // A target without an idempotency lookup stays unknown: no retry, exactly one write, the record remains blocked.
  const blind = (commandId: string) => f.command(commandId, { operation: ref('post-blind'), target: { kind: 'blind', id: 'PO-9' }, expectedVersion: null });
  f.server.faults.dropAfterWrite = 1; f.server.records.set('PO-9', 1);
  const blindCommand = { ...blind('blind'), expectedVersion: '"v1"' };
  await expect(f.execute(blindCommand as never)).rejects.toMatchObject({ code: 'EFFECT_OUTCOME_UNKNOWN' });
  const writes = f.server.operations.length;
  await expect(f.execute(blindCommand as never)).rejects.toMatchObject({ code: 'EFFECT_OUTCOME_UNKNOWN' });
  expect(f.server.operations.length).toBe(writes); expect(f.state('blind')).toMatchObject({ state: 'unknown' });

  // KC-R4 v1 compatibility: an intent recorded before effect-key:2 keeps its stored address forever. Applied under v1 only: one lookup of exactly
  // that key, no POST, settled at the service's version. Nothing sent yet and definitively absent: one ordinary send, under v1 only (never a v2 probe).
  f.server.records.set('PO-7', 1);
  const legacy = (commandId: string) => f.command(commandId, { target: { kind: 'records', id: 'PO-7' }, expectedVersion: f.server.etag(f.server.records.get('PO-7')!) });
  const downgrade = (commandId: string, key: string) => {
    const db = new DatabaseSync(f.ledger);
    try { expect(db.prepare("UPDATE effect_intents SET record=json_set(record,'$.intent.wireKey',?) WHERE command_id=?").run(key, commandId).changes).toBe(1); } finally { db.close(); }
  };
  const applied = legacy('legacy-applied');
  f.server.faults.dropAfterWrite = 1; f.server.faults.lookupDown = 1;
  await expect(f.execute(applied)).rejects.toMatchObject({ code: 'EFFECT_OUTCOME_UNKNOWN' });
  const sentKey = f.server.operations.at(-1)!.key;
  if (sentKey !== v1Key(applied)) { f.server.idempotency.set(v1Key(applied), f.server.idempotency.get(sentKey)!); f.server.idempotency.delete(sentKey); }
  downgrade('legacy-applied', v1Key(applied));
  const looked = vi.spyOn(HttpConditionalEffectTarget.prototype, 'lookup'), before = { ...f.server.requests };
  expect(await f.execute(applied)).toMatchObject({ status: 'settled', version: '"v2"' });
  expect({ keys: looked.mock.calls.map(call => call[1]), posts: f.server.requests.posts - before.posts, lookups: f.server.requests.lookups - before.lookups,
    stored: (await inspectConfiguredOperation(f.project, { scopeId: 's', commandId: 'legacy-applied' }, f.options)).record?.intent.wireKey })
    .toEqual({ keys: [v1Key(applied)], posts: 0, lookups: 1, stored: v1Key(applied) });
  vi.spyOn(HttpConditionalEffectTarget.prototype, 'apply').mockImplementationOnce(async () => { throw new Error('process died before write'); });
  const absent = legacy('legacy-absent');
  await expect(f.execute(absent)).rejects.toThrow();
  downgrade('legacy-absent', v1Key(absent)); f.server.idempotency.set(v2Key(f, absent), '"v9"'); looked.mockClear();
  expect(await f.execute(absent)).toMatchObject({ status: 'settled', version: '"v3"' });
  expect({ keys: looked.mock.calls.map(call => call[1]), posted: f.server.operations.at(-1)!.key }).toEqual({ keys: [v1Key(absent)], posted: v1Key(absent) });

  // A 202 acknowledges a job, even with an ETag. Reopen the ledger in a separate process before the target finishes.
  for (const [queue, outcome] of [['with-etag', 'reject'], ['without-etag', 'apply']] as const) {
    const q = await fixture(), cmd = q.command('queued');
    q.server.faults.queue = queue;
    q.server.faults.lookupDown = 1;
    const submit = () => q.execute(cmd).catch((error: { code: string }) => error.code);
    const snapshot = () => ({ ledger: q.state('queued'), version: q.server.records.get('PO-1'), writes: q.server.operations.length, posts: q.server.requests.posts });
    const pending = { ledger: { state: 'unknown', sequence: 1 }, version: 1, writes: 0, posts: 1 };
    expect.soft({ result: await submit(), ...snapshot() }, queue).toEqual({ result: 'EFFECT_OUTCOME_UNKNOWN', ...pending });
    const input = join(q.root, 'queued.json'); await writeFile(input, JSON.stringify(cmd));
    await expect(exec(process.execPath, [resolve('dist/composition/core/cli/internal/entry.js'), 'operation', 'execute', '--input', input, '--json'],
      { cwd: q.project, env: { ...process.env, ...q.options.env } })).rejects.toMatchObject({ stderr: expect.stringContaining('EFFECT_OUTCOME_UNKNOWN') });
    expect.soft(snapshot()).toEqual(pending);
    expect(q.server.requests.lookups).toBe(2);
    const inspect = async () => (await inspectConfiguredOperation(q.project, { scopeId: 's', commandId: cmd.commandId }, q.options)).record;
    expect(await inspect()).toMatchObject({ state: 'unknown', evidence: null });
    q.server.finishQueued(outcome);
    if (outcome === 'reject') {
      // A negative job reply is not an applied idempotency record. The contract has no terminal negative lookup.
      expect.soft({ result: await submit(), ...snapshot() }).toEqual({ result: 'EFFECT_OUTCOME_UNKNOWN', ...pending });
      expect(await inspect()).toMatchObject({ state: 'unknown', evidence: null });
      await expect.soft(q.execute(q.command('blocked'))).rejects.toMatchObject({ code: 'EFFECT_TARGET_BUSY' });
    } else {
      const result = await submit();
      expect.soft(result).toMatchObject({ status: 'settled', version: '"v2"', sequence: 1 });
      expect(await submit()).toEqual(result);
      expect(await inspect()).toMatchObject({ state: 'settled', evidence: { kind: 'idempotency-record', version: '"v2"' } });
      expect(snapshot()).toEqual({ ledger: { state: 'settled', sequence: 1 }, version: 2, writes: 1, posts: 1 });
    }
  }
});

it.skipIf(process.platform !== 'linux')('[requires Linux live OS session /proc identity] compensates a settled operation with its catalog compensation as a new operation, through SDK and the product CLI', async () => {
  const f = await fixture();
  await f.execute(f.command('post'));
  const compensation = { ...f.command('cancel'), operation: ref('cancel-order'), compensates: 'post', idempotencyKey: 'cancel-post' };
  await expect(compensateConfiguredOperation(f.project, { ...compensation, operation: ref('post-order') } as never, f.options)).rejects.toMatchObject({ code: 'EFFECT_NOT_COMPENSABLE' });
  await expect(compensateConfiguredOperation(f.project, { ...compensation, commandId: 'cancel-missing', compensates: 'missing' } as never, f.options)).rejects.toMatchObject({ code: 'EFFECT_NOT_COMPENSABLE' });
  await expect(executeConfiguredOperation(f.project, compensation as never, f.options)).rejects.toMatchObject({ code: 'EFFECT_INVALID' });
  // Identical logical address and version on a different service must not authorize even a precondition read there.
  const other = await conditionalRecordServer(); cleanup.push(other.close);
  other.records.set('PO-1', 2);
  await f.redirect(other.baseUrl);
  const moved = await compensateConfiguredOperation(f.project, compensation as never, f.options).catch((error: { code: string }) => error.code);
  expect({ moved, record: f.state('cancel'), version: other.records.get('PO-1'), requests: other.requests, writes: other.operations.length })
    .toEqual({ moved: 'EFFECT_TARGET_CHANGED', record: undefined, version: 2, requests: { posts: 0, observations: 0, lookups: 0 }, writes: 0 });
  await f.redirect(f.server.baseUrl);
  await expect(compensateConfiguredOperation(f.project, { ...compensation, expectedVersion: '"v1"' } as never, f.options))
    .rejects.toMatchObject({ code: 'EFFECT_PRECONDITION_CHANGED' });
  expect(f.state('cancel')).toBeUndefined();
  const input = join(f.root, 'cancel.json'); await writeFile(input, JSON.stringify(compensation));
  const cli = JSON.parse((await exec(process.execPath, [resolve('dist/composition/core/cli/internal/entry.js'), 'operation', 'compensate', '--input', input, '--json'],
    { cwd: f.project, env: { ...process.env, ...f.options.env } })).stdout);
  expect(cli).toMatchObject({ status: 'settled', compensates: 'post', operation: ref('cancel-order'), sequence: 2 });
  expect(await compensateConfiguredOperation(f.project, compensation as never, f.options)).toEqual(cli);
  // The target only ever sees namespaced wire keys derived from the durable intent, never the caller's raw keys (Astra 2041).
  const keys = f.server.operations.map(entry => entry.key);
  expect(keys).toHaveLength(2); expect(new Set(keys).size).toBe(2);
  for (const key of keys) { expect(key).toMatch(/^[a-f0-9]{64}$/); expect(['key-post', 'cancel-post']).not.toContain(key); }
  const inspected = JSON.parse((await exec(process.execPath, [resolve('dist/composition/core/cli/internal/entry.js'), 'operation', 'inspect', '--scope', 's', '--command-id', 'cancel', '--json'],
    { cwd: f.project, env: { ...process.env, ...f.options.env } })).stdout);
  expect(inspected.record).toMatchObject({ state: 'settled', intent: { command: { compensates: 'post' } } });

  // Simulate an older open compensation whose own binding is intact but whose original predates pinned endpoints.
  const old = await fixture();
  await old.execute(old.command('post'));
  old.server.faults.dropAfterWrite = 1; old.server.faults.lookupDown = 1;
  const undo = () => compensateConfiguredOperation(old.project, compensation as never, old.options);
  await expect(undo()).rejects.toMatchObject({ code: 'EFFECT_OUTCOME_UNKNOWN' });
  const db = new DatabaseSync(old.ledger);
  try { expect(db.prepare("UPDATE effect_intents SET record=json_remove(record,'$.intent.targetBinding') WHERE command_id='post'").run().changes).toBe(1); }
  finally { db.close(); }
  const before = { ...old.server.requests };
  await expect(undo()).rejects.toMatchObject({ code: 'EFFECT_TARGET_CHANGED' });
  expect(old.server.requests).toEqual(before);
  expect(old.state('cancel')).toEqual({ state: 'unknown', sequence: 2 });

  // KC-R5 (Astra item 2): an original settled under v1 before the upgrade is compensated by a new v2 compensation; the original key stays
  // byte-identical. An open compensation recorded under v1 settles from its own stored key: one lookup of that key, no further write.
  const rekey = (who: typeof f, commandId: string, key: string) => {
    const db = new DatabaseSync(who.ledger);
    try { expect(db.prepare("UPDATE effect_intents SET record=json_set(record,'$.intent.wireKey',?) WHERE command_id=?").run(key, commandId).changes).toBe(1); } finally { db.close(); }
  };
  const wireKeyOf = async (who: typeof f, commandId: string) => (await inspectConfiguredOperation(who.project, { scopeId: 's', commandId }, who.options)).record?.intent.wireKey;
  const legacy = await fixture(), legacyPost = legacy.command('post');
  await legacy.execute(legacyPost); rekey(legacy, 'post', v1Key(legacyPost));
  const legacyUndo = { ...legacy.command('cancel'), operation: ref('cancel-order'), compensates: 'post', idempotencyKey: 'cancel-post' };
  expect(await compensateConfiguredOperation(legacy.project, legacyUndo as never, legacy.options)).toMatchObject({ status: 'settled', compensates: 'post' });
  expect({ original: await wireKeyOf(legacy, 'post'), compensation: await wireKeyOf(legacy, 'cancel'), sent: legacy.server.operations.at(-1)!.key })
    .toEqual({ original: v1Key(legacyPost), compensation: v2Key(legacy, legacyUndo), sent: v2Key(legacy, legacyUndo) });
  const opened = await fixture(); await opened.execute(opened.command('post'));
  const openUndo = { ...opened.command('cancel'), operation: ref('cancel-order'), compensates: 'post', idempotencyKey: 'cancel-post' };
  opened.server.faults.dropAfterWrite = 1; opened.server.faults.lookupDown = 1;
  await expect(compensateConfiguredOperation(opened.project, openUndo as never, opened.options)).rejects.toMatchObject({ code: 'EFFECT_OUTCOME_UNKNOWN' });
  const sent = opened.server.operations.at(-1)!.key;
  opened.server.idempotency.set(v1Key(openUndo), opened.server.idempotency.get(sent)!); opened.server.idempotency.delete(sent); rekey(opened, 'cancel', v1Key(openUndo));
  const looked = vi.spyOn(HttpConditionalEffectTarget.prototype, 'lookup'), posts = opened.server.requests.posts;
  expect(await compensateConfiguredOperation(opened.project, openUndo as never, opened.options)).toMatchObject({ status: 'settled', compensates: 'post' });
  expect({ keys: looked.mock.calls.map(call => call[1]), posts: opened.server.requests.posts - posts, stored: await wireKeyOf(opened, 'cancel') })
    .toEqual({ keys: [v1Key(openUndo)], posts: 0, stored: v1Key(openUndo) });
});

it.skipIf(process.platform !== 'linux')('[requires Linux live OS session /proc identity] namespaces target keys, never resumes against a changed endpoint and lets a losing concurrent replay return the settled outcome (Astra 2041)', async () => {
  const f = await fixture();
  // Two scopes reuse one caller key on different records: both writes really happen (a raw key would replay the first).
  f.server.records.set('PO-2', 1);
  expect(await f.execute(f.command('a', { idempotencyKey: 'shared' }))).toMatchObject({ status: 'settled' });
  expect(await f.execute(f.command('b', { scopeId: 's2', idempotencyKey: 'shared', target: { kind: 'records', id: 'PO-2' }, expectedVersion: '"v1"' })))
    .toMatchObject({ status: 'settled', version: '"v2"' });
  expect(f.server.operations.map(entry => entry.id)).toEqual(['PO-1', 'PO-2']);

  // A concurrent replay of an unknown effect: both callers settle from evidence; the CAS loser returns the durable outcome.
  f.server.faults.dropAfterWrite = 1; f.server.faults.lookupDown = 1;
  await expect(f.execute(f.command('race'))).rejects.toMatchObject({ code: 'EFFECT_OUTCOME_UNKNOWN' });
  const replay = f.command('race', { expectedVersion: '"v2"' });
  const [left, right] = await Promise.all([f.execute(replay), f.execute(replay)]);
  expect(left).toEqual(right); expect(left).toMatchObject({ status: 'settled' });

  // An unknown effect whose endpoint was reconfigured is never resent or looked up at the new service.
  f.server.faults.dropAfterWrite = 1; f.server.faults.lookupDown = 1;
  await expect(f.execute(f.command('moved'))).rejects.toMatchObject({ code: 'EFFECT_OUTCOME_UNKNOWN' });
  const other = await conditionalRecordServer(); cleanup.push(other.close);
  await f.redirect(other.baseUrl);
  await expect(f.execute(f.command('moved', { expectedVersion: '"v3"' }))).rejects.toMatchObject({ code: 'EFFECT_TARGET_CHANGED' });
  expect(other.operations).toHaveLength(0); expect(f.state('moved')).toMatchObject({ state: 'unknown' });

  // KC-R5 (Astra item 3): a winner lands between this submission's first read and its claim. Terminal winner: the claim returns the stored
  // record and settles from it; uncertain winner: one lookup of the stored key settles it; one send each. A winner stored under the other key
  // version is a conflict: no second key is tried, nothing is looked up or sent.
  const w = await fixture(), observe = HttpConditionalEffectTarget.prototype.observe, lookups = vi.spyOn(HttpConditionalEffectTarget.prototype, 'lookup');
  const between = (winner: () => Promise<unknown>) => vi.spyOn(HttpConditionalEffectTarget.prototype, 'observe').mockImplementationOnce(async function (this: HttpConditionalEffectTarget, ...args) {
    const seen = await observe.apply(this, args); await winner().catch(() => undefined); return seen;
  });
  between(() => w.execute(w.command('terminal')));
  expect({ outcome: await w.execute(w.command('terminal')), posts: w.server.requests.posts }).toEqual({ outcome: expect.objectContaining({ status: 'settled', sequence: 1 }), posts: 1 });
  between(async () => { w.server.faults.dropAfterWrite = 1; w.server.faults.lookupDown = 1; await w.execute(w.command('uncertain', { expectedVersion: '"v2"' })); });
  lookups.mockClear();
  expect({ outcome: await w.execute(w.command('uncertain', { expectedVersion: '"v2"' })), posts: w.server.requests.posts, keys: [...new Set(lookups.mock.calls.map(call => call[1]))] })
    .toEqual({ outcome: expect.objectContaining({ status: 'settled', sequence: 2 }), posts: 2, keys: [v2Key(w, w.command('uncertain'))] });
  const mixed = w.command('mixed', { expectedVersion: '"v3"' });
  between(async () => {
    vi.spyOn(HttpConditionalEffectTarget.prototype, 'apply').mockImplementationOnce(async () => { throw new Error('process died before write'); });
    await w.execute(mixed).catch(() => undefined);
    const db = new DatabaseSync(w.ledger);
    try { db.prepare("UPDATE effect_intents SET record=json_set(record,'$.intent.wireKey',?) WHERE command_id='mixed'").run(v1Key(mixed)); } finally { db.close(); }
  });
  lookups.mockClear();
  expect({ outcome: await w.execute(mixed).catch((error: { code: string }) => error.code), posts: w.server.requests.posts, lookups: lookups.mock.calls.length, state: w.state('mixed') })
    .toEqual({ outcome: 'EFFECT_CONFLICT', posts: 2, lookups: 0, state: { state: 'claimed', sequence: 3 } });

  // KC-R4 (KC-R3 probe as a contract row): two installations, the same operator-chosen scope and caller key, one record service. B read the record
  // after A's write and posts its own invoice: it is written under B's own installation + project key, never settled as A's repeat.
  const shared = await conditionalRecordServer(); cleanup.push(shared.close);
  const a = await fixture(shared), b = await fixture(shared);
  const invoice = (who: typeof a, commandId: string, input: unknown, expectedVersion: string, scopeId = 's') =>
    who.command(commandId, { scopeId, idempotencyKey: 'invoice.post-1', input, expectedVersion });
  const record = async (who: typeof a, scopeId: string, commandId: string) => (await inspectConfiguredOperation(who.project, { scopeId, commandId }, who.options)).record;
  const aCommand = invoice(a, 'a-1', { amount: 10, customer: 'A-customer' }, '"v1"'), bCommand = invoice(b, 'b-1', { amount: 99, customer: 'B-customer' }, '"v2"');
  const outcomes = [await a.execute(aCommand), await b.execute(bCommand)];
  const [aRecord, bRecord] = [await record(a, 's', 'a-1'), await record(b, 's', 'b-1')];
  expect({ distinctInstallations: a.installationId !== b.installationId, outcomes: outcomes.map(item => item.status === 'settled' && [item.sequence, item.version]),
    keys: [aRecord?.intent.wireKey, bRecord?.intent.wireKey], evidence: [aRecord?.evidence?.version, bRecord?.evidence?.version],
    posted: shared.operations.map(item => [item.key, item.body]), version: shared.records.get('PO-1'), requests: shared.requests }).toEqual({ distinctInstallations: true,
    outcomes: [[1, '"v2"'], [1, '"v3"']], keys: [v2Key(a, aCommand), v2Key(b, bCommand)], evidence: ['"v2"', '"v3"'],
    posted: [[v2Key(a, aCommand), expect.objectContaining({ input: aCommand.input })], [v2Key(b, bCommand), expect.objectContaining({ input: bCommand.input })]],
    version: 3, requests: { posts: 2, observations: 2, lookups: 0 } });
  expect(new Set([v1Key(aCommand), v2Key(a, aCommand), v2Key(b, bCommand)]).size).toBe(3);
  // An identical replay of B changes nothing; another scope on B is a third key, a third write.
  expect(await b.execute(bCommand)).toEqual(outcomes[1]); expect(shared.requests).toEqual({ posts: 2, observations: 2, lookups: 0 });
  const control = invoice(b, 'b-2', { amount: 77, customer: 'B-customer' }, '"v3"', 's2');
  expect(await b.execute(control)).toMatchObject({ status: 'settled', version: '"v4"' });
  expect({ key: (await record(b, 's2', 'b-2'))?.intent.wireKey, posts: shared.operations.length }).toEqual({ key: v2Key(b, control), posts: 3 });
});

it.skipIf(process.platform !== 'linux')('[requires Linux live OS session /proc identity] a person closes an uncertain operation on a card of their own: refused without a person or a named permission, every step audited, the target never written', async () => {
  const f = await fixture(), statement = (commandId: string, reason = 'The order is unchanged in the ERP') => ({ scopeId: 's', commandId, outcome: 'not-applied' as const, reason, artifact: { reference: 'screen.png', digest: 'd'.repeat(64) } });
  const uncertain = async (commandId: string) => { f.server.faults.dropAfterWrite = 1; f.server.faults.lookupDown = 1; await expect(f.execute(f.command(commandId))).rejects.toMatchObject({ code: 'EFFECT_OUTCOME_UNKNOWN' }); };
  await uncertain('lost'); f.server.idempotency.clear(); const posts = f.server.requests.posts;
  // This process has no person at a terminal; no peer, MCP or service entry exists at all.
  await expect(declareConfiguredOperation(f.project, statement('lost'), f.options)).rejects.toMatchObject({ code: 'AUTHORITY_WITNESS_REQUIRED' });
  const witness = vi.spyOn(engine, 'assertAuthorityWitness').mockImplementation(async () => {});
  const declare = (input: ReturnType<typeof statement>, answered?: string) => declareConfiguredOperation(f.project, input, f.options, answered);
  await expect(declare(statement('lost'))).rejects.toMatchObject({ code: 'POLICY_DENIED' });
  await f.policy('allow', ['execute', 'inspect', 'declare']);
  expect(await declare(statement('nothing'))).toBeNull();
  const card = async (input: ReturnType<typeof statement>) => { const asked = await declare(input); if (asked?.status !== 'approval-pending') throw new Error(asked?.status); return asked.approval; };
  const decide = (approvalId: string, decision: 'allow' | 'deny') => terminalApproval(f.project, 'decide', { schemaVersion: 1, scopeId: 's', approvalId, commandId: `answer-${approvalId}`, expectedRevision: 0, decision, reason: 'Reviewed' }, f.options);
  const first = await card(statement('lost')); expect((await card(statement('lost'))).approvalId).toBe(first.approvalId);
  for (const shown of ['post-order@1', 'records/PO-1', 'lost', 'NOT applied', 'The order is unchanged in the ERP', 'screen.png', 'no record of this command', 'cannot be undone']) expect(first.summary).toContain(shown);
  // A declined card is final: this run reports it, a later one opens a new card that says so. Another statement has a card of its own.
  await decide(first.approvalId, 'deny'); await expect(declare(statement('lost'), first.approvalId)).rejects.toMatchObject({ code: 'APPROVAL_DENIED' });
  const second = await card(statement('lost')), other = await card(statement('lost', 'Another reason'));
  expect(new Set([first.approvalId, second.approvalId, other.approvalId]).size).toBe(3); expect(second.summary).toContain('declined, expired');
  expect(f.state('lost')).toMatchObject({ state: 'unknown' });
  await decide(second.approvalId, 'allow');
  // An allow closes only what the card showed; the audit record is part of the close: when it cannot be written, nothing is closed.
  expect((await declare(statement('lost', 'Another reason')))!.status).toBe('approval-pending');
  vi.spyOn(adapterNs.SqliteAuditStore.prototype, 'append').mockImplementationOnce(() => { throw new Error('disk full'); });
  await expect(declare(statement('lost'))).rejects.toThrow(); expect(f.state('lost')).toMatchObject({ state: 'unknown' });
  const closed = await declare(statement('lost')); expect(closed).toMatchObject({ status: 'declared', declaration: { outcome: 'not-applied' } });
  expect((await inspectConfiguredOperation(f.project, { scopeId: 's', commandId: 'lost' }, f.options)).record!.declaration).toMatchObject({ approvalId: second.approvalId, reason: 'The order is unchanged in the ERP' });
  expect(await declare(statement('lost'))).toEqual(closed);
  await expect(declare(statement('lost', 'Another reason'))).rejects.toMatchObject({ code: 'EFFECT_NOT_DECLARABLE' });
  const steps = async () => { const db = new DatabaseSync(f.ledger, { readOnly: true }); try { return db.prepare("SELECT json_extract(record,'$.event.subject.action') action FROM audit_events").all().map(row => row.action as string).filter(action => action?.startsWith('operation-declare')); } finally { db.close(); } };
  expect(await steps()).toEqual(['operation-declare-request', 'operation-declare-denied', 'operation-declare-request', 'operation-declare-request', 'operation-declare-allowed', 'operation-declare-closed']);
  // The old command never writes again, for a service client either; the record accepts a new one.
  expect(await submitPeerOperation(f.project, 'execute', f.command('lost', { expectedVersion: '"v1"' }), peer(), f.options)).toMatchObject({ status: 'declared' });
  expect(f.server.requests.posts).toBe(posts); expect(await f.execute(f.command('next'))).toMatchObject({ status: 'settled' });
  // The target's own answer wins over a statement: settled with its evidence, no card.
  await uncertain('late'); expect(await declare(statement('late'))).toMatchObject({ status: 'settled' });
  expect((await inspectConfiguredOperation(f.project, { scopeId: 's', commandId: 'late' }, f.options)).record).toMatchObject({ state: 'settled', evidence: { kind: 'idempotency-record' }, unknownAt: expect.any(Number) });
  // An unanswered card ends too: asking again after its time opens a new one instead of leaving the record closed off.
  await uncertain('stale'); f.server.idempotency.clear(); const unanswered = await card(statement('stale')), wall = Date.now.bind(Date), wait = unanswered.expiresAt - wall() + 1000;
  const later = vi.spyOn(Date, 'now').mockImplementation(() => wall() + wait);
  const renewed = await card(statement('stale')); later.mockRestore();
  expect(renewed.approvalId).not.toBe(unanswered.approvalId); expect(renewed.summary).toContain('declined, expired'); expect(f.state('stale')).toMatchObject({ state: 'unknown' });
  witness.mockRestore();
}, 60_000);

it.skipIf(process.platform !== 'linux')('[requires Linux live OS session /proc identity] an allow closes only what its card showed, under the rules in force at the close', async () => {
  const f = await fixture(), statement = (commandId: string) => ({ scopeId: 's', commandId, outcome: 'not-applied' as const, reason: 'The order is unchanged in the ERP', artifact: { reference: 'screen.png', digest: 'd'.repeat(64) } });
  vi.spyOn(engine, 'assertAuthorityWitness').mockImplementation(async () => {}); await f.policy('allow', ['execute', 'inspect', 'declare']);
  const declare = (commandId: string, locale?: 'en' | 'tr') => declareConfiguredOperation(f.project, statement(commandId), f.options, undefined, locale);
  const card = async (commandId: string, locale?: 'en' | 'tr') => { const asked = await declare(commandId, locale); if (asked?.status !== 'approval-pending') throw new Error(asked?.status); return asked.approval; };
  const allow = (approvalId: string) => terminalApproval(f.project, 'decide', { schemaVersion: 1, scopeId: 's', approvalId, commandId: `answer-${approvalId}`, expectedRevision: 0, decision: 'allow', reason: 'Reviewed' }, f.options);
  const lose = (command: ReturnType<typeof f.command>) => { f.server.faults.dropAfterWrite = 1; f.server.faults.silentAfterDrop = 1; return expect(f.execute(command)).rejects.toMatchObject({ code: 'EFFECT_OUTCOME_UNKNOWN' }); };
  const decided = () => { const db = new DatabaseSync(f.ledger, { readOnly: true }); try { return db.prepare("SELECT 1 FROM audit_events WHERE json_extract(record,'$.event.subject.action')='operation-declare-allowed'").all().length; } finally { db.close(); } };
  // The same payment sent again after the card opened may have happened this time: the earlier answer says nothing about it.
  const again = f.command('again'); await lose(again); f.server.idempotency.clear(); const before = await card('again'); await allow(before.approvalId);
  const posts = f.server.requests.posts; await lose(again); expect(f.server.requests.posts).toBe(posts + 1); f.server.idempotency.clear();
  const after = await card('again'); expect(after.approvalId).not.toBe(before.approvalId);
  // An answer kept half-way leaves neither a decision nor a record of one.
  vi.spyOn(adapterNs.SqliteApprovalStore.prototype as unknown as { event(): void }, 'event').mockImplementationOnce(() => { throw new Error('disk full'); });
  const counted = decided(); await expect(allow(after.approvalId)).rejects.toThrow(); expect(decided()).toBe(counted);
  expect((await card('again')).approvalId).toBe(after.approvalId); await allow(after.approvalId); expect(decided()).toBe(counted + 1);
  // The card said "no record of this command"; a target that cannot be reached now is another card, and that card's own answer does close.
  f.server.faults.lookupDown = 1; const unread = await card('again'); expect(unread.approvalId).not.toBe(after.approvalId);
  // Only the newest card counts: the target answering again must not bring the earlier yes back, least of all past a person's no.
  const newest = await card('again'); expect([after.approvalId, unread.approvalId]).not.toContain(newest.approvalId);
  // The card it replaces is over: it is not offered any more, and answering it is refused instead of being quietly ignored.
  await expect(allow(unread.approvalId)).rejects.toMatchObject({ code: 'APPROVAL_EXPIRED' });
  await terminalApproval(f.project, 'decide', { schemaVersion: 1, scopeId: 's', approvalId: newest.approvalId, commandId: 'no', expectedRevision: 0, decision: 'deny', reason: 'Not yet' }, f.options);
  f.server.faults.lookupDown = 1; await expect(declareConfiguredOperation(f.project, statement('again'), f.options, newest.approvalId)).rejects.toMatchObject({ code: 'APPROVAL_DENIED' });
  f.server.faults.lookupDown = 1; const silent = await card('again', 'tr');
  expect(silent.summary).toContain('yanıt veremedi'); expect(silent.summary).toContain('kendi kuyruğundan'); expect(silent.summary).toContain('geri alınamaz');
  f.server.faults.lookupDown = 2; await allow(silent.approvalId); expect(await declare('again')).toMatchObject({ status: 'declared' });
  f.server.faults.lookupDown = 0;
  // The operation has a compensation, the statement has none: its card never offers one as the way back.
  const db = new DatabaseSync(f.ledger, { readOnly: true });
  try { expect(JSON.parse(String(db.prepare('SELECT snapshot FROM approvals WHERE approval_id=?').get(silent.approvalId)!.snapshot)).request.facts).toMatchObject({ reversibility: { kind: 'irreversible' } }); } finally { db.close(); }
  // A second person became mandatory, or the person lost the right to answer, after the yes: the yes no longer closes anything.
  const own = { issuer: hostname(), subject: String(userInfo().uid) }, policyPath = productResourcePath(f.layout, 'policy'), written = await readFile(policyPath, 'utf8');
  await lose(f.command('eyes')); f.server.idempotency.clear(); const mine = await card('eyes'); await allow(mine.approvalId);
  const grants = JSON.parse(written).grants as { id: string }[], v2 = { schemaVersion: 2, revision: 'eyes', roles: [], restrictions: [], grants, separationOfDuties: [{ id: 'eyes', rule: 'requester-cannot-approve', scopes: ['s'] }] };
  await writeFile(productResourcePath(f.layout, 'bindings'), JSON.stringify({ schemaVersion: 1, revision: 'none', bindings: [] }), { mode: 0o600 });
  await writeFile(policyPath, JSON.stringify(v2), { mode: 0o600 });
  const other = await card('eyes'); expect(other.approvalId).not.toBe(mine.approvalId); await expect(allow(other.approvalId)).rejects.toMatchObject({ code: 'APPROVAL_DENIED' });
  // Each rule meets a newest card that was allowed under the original policy, so only the rule itself can refuse the close.
  let latest = other.approvalId;
  for (const rule of [{ revision: 'no-answer', grants: grants.map(grant => grant.id === 'approvals' ? { ...grant, principals: [{ ...own, subject: 'someone-else' }] } : grant) },
    { revision: 'level', approvalAssurance: [{ id: 'level', subject: 'operation', scopes: ['s'], minimum: 'turn-bound' }] }]) {
    await writeFile(policyPath, written, { mode: 0o600 }); await allow(latest);
    await writeFile(policyPath, JSON.stringify({ ...v2, separationOfDuties: [], ...rule }), { mode: 0o600 });
    const next = await card('eyes'); expect(next.approvalId, rule.revision).not.toBe(latest); expect(f.state('eyes')).toMatchObject({ state: 'unknown' }); latest = next.approvalId;
  }
  // Under the original rules the newest yes does close. The decision's record names the policy its last check read, not an earlier one.
  await writeFile(policyPath, written, { mode: 0o600 });
  const hook = adapterNs.SqliteApprovalStore.prototype.onDecision, hooked = vi.spyOn(adapterNs.SqliteApprovalStore.prototype, 'onDecision').mockImplementation(function (this: adapterNs.SqliteApprovalStore, action) {
    writeFileSync(policyPath, JSON.stringify({ ...JSON.parse(written), revision: 'changed-meanwhile' }), { mode: 0o600 }); hook.call(this, action); });
  await allow(latest); hooked.mockRestore();
  const audited = new DatabaseSync(f.ledger, { readOnly: true });
  try { expect(audited.prepare("SELECT json_extract(record,'$.event.subject.verdict.revision') r FROM audit_events WHERE json_extract(record,'$.event.subject.action')='operation-declare-allowed' ORDER BY rowid DESC LIMIT 1").get()?.r).toBe('changed-meanwhile'); } finally { audited.close(); }
  expect((await declare('eyes'))!.status).toBe('declared');
}, 60_000);
it.skipIf(process.platform !== 'linux')('[requires Linux live OS session /proc identity] a host without the native file lock still writes, and a target that cannot be asked is not said to have been asked', async () => {
  const f = await fixture(); vi.spyOn(adapterNs, 'withExclusiveFileLock').mockRejectedValue(Object.assign(new Error('missing'), { code: 'LOCAL_RUNTIME_NATIVE_UNAVAILABLE' }));
  expect(await f.execute(f.command('plain'))).toMatchObject({ status: 'settled' });
  vi.spyOn(engine, 'assertAuthorityWitness').mockImplementation(async () => {}); await f.policy('allow', ['execute', 'inspect', 'declare']);
  f.server.faults.dropAfterWrite = 1; const lookups = f.server.requests.lookups;
  await expect(f.execute(f.command('blind', { operation: ref('post-blind'), target: { kind: 'blind', id: 'PO-1' } }))).rejects.toMatchObject({ code: 'EFFECT_OUTCOME_UNKNOWN' });
  const asked = await declareConfiguredOperation(f.project, { scopeId: 's', commandId: 'blind', outcome: 'undetermined', reason: 'The log is gone', artifact: { reference: 'screen.png', digest: 'd'.repeat(64) } }, f.options);
  if (asked?.status !== 'approval-pending') throw new Error(asked?.status);
  expect(asked.approval.summary).toContain('has no way to be asked'); expect(asked.approval.summary).not.toContain('asked just now'); expect(asked.approval.summary).toContain('own queue'); expect(f.server.requests.lookups).toBe(lookups);
});
