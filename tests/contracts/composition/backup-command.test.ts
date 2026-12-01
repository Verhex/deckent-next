import { REBIND_CLASS } from '#domain/index.js';
import { PREVIOUS_LEDGER_VERSION } from '../../fixtures/ledger-previous.js';
import { Worker } from 'node:worker_threads';
import { chmod, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
// SF: the identity observation's directory `stat` fails while `statFault` names that directory (an unproven config file identity).
const statFault = vi.hoisted(() => ({ path: undefined as string | undefined, skip: 0, rename: undefined as { to: string; code: string } | undefined }));
vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, stat: (async (path: string, ...rest: [{ bigint?: boolean }?]) => { if (rest[0]?.bigint && String(path) === statFault.path && statFault.skip-- <= 0) throw Object.assign(new Error('fault'), { code: 'EIO' });
    return (actual.stat as (...args: unknown[]) => unknown)(path, ...rest); }) as unknown as typeof actual.stat,
  // SF: a one-shot rename onto `statFault.rename.to` fails with its code, as the system call reports it (nothing renamed).
  rename: (async (from: string, to: string) => { const fault = statFault.rename; if (fault && String(to) === fault.to) { statFault.rename = undefined;
    throw Object.assign(new Error('fault'), { code: fault.code, syscall: 'rename', path: from, dest: to }); } return actual.rename(from, to); }) as typeof actual.rename };
});
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { Readable } from 'node:stream';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, it, vi } from 'vitest';
import { FileBackupStorage } from '#adapters/index.js';
import { readFileSync } from 'node:fs';
import { executeBackup, clearConfigCache, configuredApproval, loadConfig, resolveProductLayout, productResourcePath, startConfiguredRuntimeService } from '../../../src/index.js';
import { FileInstallationIdentityStore, FileProjectIdentityStore } from '#adapters/core/installation-files/index.js';
import { openLocalIntegrityAuthority } from '#adapters/core/local-keyring/index.js';
import { openSqliteLedger } from '#adapters/core/sqlite-ledger/index.js';
import { readLocalOsIdentity } from '#adapters/core/local-principal/index.js';
import { firstRunPolicyTemplate } from '#domain/index.js';
import { main } from '#surfaces/core/cli/index.js';
import { verifyAuditRecord } from '#engine/index.js';
import { DOWNGRADE_TO_PREVIOUS_LEDGER_SQL } from '../../fixtures/ledger-previous.js';
import { composeCore } from '#composition/core/root/index.js';
import { openConfiguredArtifactStore } from '../support/configured-open.js';
import { restoreHoldPath } from '#platform/index.js';
import { startBackupSchedule } from '#composition/core/backup/index.js';
import type { BackupScheduleEvent } from '#engine/index.js';
const filesystem = await import('#adapters/core/installation-files/internal/filesystem-identity.js');
const roots: string[] = [], workers: Worker[] = [], services: Awaited<ReturnType<typeof startConfiguredRuntimeService>>[] = [];
const phrase = 'CANARY-backup-operator-secret-🐦';
afterEach(async () => {
  statFault.path = undefined; statFault.skip = 0; statFault.rename = undefined;
  for (const worker of workers.splice(0)) await worker.terminate();
  for (const service of services.splice(0)) { await service.stop(); await service.done; }
  clearConfigCache(); for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
async function fixture() {
  const base = await mkdtemp(join(tmpdir(), 'deckent-product-backup-')); roots.push(base);
  const root = join(base, 'project'), data = join(base, 'data'), env = { HOME: join(base, 'home'), DECKENT_GLOBAL_HOME: join(base, 'global'), NO_COLOR: '1' };
  const layout = resolveProductLayout({ projectRoot: root, root: data });
  for (const dir of [root, join(root, '.deckent'), data, join(data, 'state'), join(data, 'artifacts')]) await mkdir(dir, { recursive: true, mode: 0o700 });
  const file = async (path: string, value: unknown) => { await writeFile(path, typeof value === 'string' ? value : JSON.stringify(value), { mode: 0o600 }); };
  await file(join(root, '.deckent/config.json'), { layout: { root: data }, backup: { schedule: 'off' },
    cancellation: { maxConcurrentDeliveries: 1 }, cancellationRuntime: { scopeIds: ['scope'], pollIntervalMs: 1000, failureBackoffMs: 1000 },
    service: { identity: { scopeId: 'scope', serviceId: 'backup-host' } }, toolchains: { update: { atStartup: false, intervalMs: 0 } } });
  const identity = await new FileInstallationIdentityStore(layout, 2000).loadOrCreate();
  await openLocalIntegrityAuthority(layout, 'authority.key', true);
  const template = firstRunPolicyTemplate({ scopeId: 'scope', principal: readLocalOsIdentity(), readToolNames: ['read_file'], scratchToolNames: ['write_scratch'],
    scratchWriteOperationId: 'workspace.scratch.write', editShellToolNames: ['edit_file', 'run_shell'], writeOperationId: 'workspace.file.write', shellOperationId: 'shell.execute',
    proposeMcpToolName: 'propose_mcp_server', mcpCallOperationId: 'mcp.tool.call', policyAdministerOperationId: 'policy.administer' });
  await file(productResourcePath(layout, 'policy'), template.policy); await file(productResourcePath(layout, 'bindings'), template.bindings);
  await file(join(data, 'artifacts/result.txt'), 'retained artifact');
  const ledger = productResourcePath(layout, 'ledger');
  const db = openSqliteLedger(ledger, { busyTimeoutMs: 1000, journalMode: 'wal', durability: 'full' });
  db.exec('CREATE TABLE backup_load(id INTEGER PRIMARY KEY, value TEXT); CREATE TABLE backup_count(n INTEGER NOT NULL); INSERT INTO backup_count VALUES(0);');
  db.close(); await chmod(ledger, 0o600);
  return { base, root, layout, env, ledger, installationId: identity.installationId, set: join(base, 'set'), target: join(base, 'restored') };
}
async function call(f: Awaited<ReturnType<typeof fixture>>, action: 'create' | 'verify' | 'restore', passphrase = phrase, extra = {}) {
  return executeBackup(f.root, { schemaVersion: 1, scopeId: 'scope', action, set: f.set, ...(action === 'restore' ? { target: f.target } : {}), ...extra } as Parameters<typeof executeBackup>[1], passphrase, { env: f.env });
}
async function audit(f: Awaited<ReturnType<typeof fixture>>) {
  const dir = join(f.layout.root, 'audit/backup-operations');
  const integrity = await openLocalIntegrityAuthority(f.layout, 'authority.key');
  return Promise.all((await readdir(dir)).map(async name => verifyAuditRecord(JSON.parse(await readFile(join(dir, name), 'utf8')), integrity)));
}
it.skipIf(process.platform !== 'linux')('[requires Linux local runtime socket: backup and restore coordinate with the runtime service] CLI → application → online WAL backup under concurrent writes → verify → restore preserves a consistent ledger, artifacts, key and relocation', async () => {
  const filesystemProbe = vi.spyOn(filesystem, 'inspectFilesystemIdentity').mockResolvedValue({ status: 'unavailable', reason: 'native-unavailable' });
  const f = await fixture();
  const identityDirectory = productResourcePath(f.layout, 'installationIdentity');
  const original = await readFile(join(identityDirectory, 'identity.json'));
  filesystemProbe.mockResolvedValue({ status: 'available', identity: { kind: 'linux.ext4.statfs-fsid.v1', value: '033b6aacc3f1ba86' } });
  await new FileInstallationIdentityStore(f.layout, 2000).upgradeAdmittedBinding(f.installationId);
  const upgraded = await readFile(join(identityDirectory, 'identity.json'));
  expect(JSON.parse(upgraded.toString()).binding).toMatchObject({ schemaVersion: 3 });
  expect(await readFile(join(identityDirectory, 'identity.pre-v3.json'))).toEqual(original);
  const worker = new Worker(`const { parentPort, workerData } = require('node:worker_threads'); const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(workerData, { timeout: 1000 }); db.exec('PRAGMA journal_mode=WAL');
    let count = 0; function batch() { db.exec('BEGIN IMMEDIATE'); for (let i=0;i<100;i++) db.prepare('INSERT INTO backup_load(value) VALUES(?)').run('value-'+(++count));
      db.prepare('UPDATE backup_count SET n=?').run(count); db.exec('COMMIT'); if(count===100) parentPort.postMessage('ready'); setTimeout(batch,1); } batch();`, { eval: true, workerData: f.ledger }); workers.push(worker);
  await new Promise<void>((resolve, reject) => { worker.once('message', () => resolve()); worker.once('error', reject); });
  let output = '', errors = '';
  expect(await main(['backup', 'create', '--scope', 'scope', '--set', f.set, '--json'], { root: f.root, env: f.env, initialize: composeCore,
    executeBackup, stdin: Readable.from([phrase + '\n']), stdout: { write: text => { output += text; } }, stderr: { write: text => { errors += text; } } })).toBe(0);
  expect(errors).toBe(''); expect(JSON.parse(output).action).toBe('create'); expect(output).not.toContain(phrase);
  // BeUser S-06: a create without its set (or a restore off a terminal without its target) names the missing flag, nothing is written.
  for (const argv of [['create', '--scope', 'scope'], ['restore', '--scope', 'scope', '--set', f.set]]) {
    let refused = '';
    expect(await main(['backup', ...argv], { root: f.root, env: f.env, initialize: composeCore, executeBackup, stdin: Readable.from([]), stdout: { write() {} }, stderr: { write: text => { refused += text; } } })).toBe(2);
    expect(refused).toContain(argv[0] === 'create' ? '--set <path>' : '--target <project>'); expect(refused).toContain('CLI_ARGUMENT_MISSING');
  }
  await call(f, 'verify');
  const frozen = new DatabaseSync(join(f.set, 'ledger.db'), { readOnly: true });
  const count = Number(frozen.prepare('SELECT n FROM backup_count').get()?.n);
  expect(count).toBeGreaterThanOrEqual(100); expect(frozen.prepare('SELECT count(*) AS n FROM backup_load').get()?.n).toBe(count); frozen.close();
  expect((await stat(f.ledger+'-wal')).size).toBeGreaterThan(0);
  await worker.terminate(); workers.splice(workers.indexOf(worker), 1);
  const result = await call(f, 'restore');
  expect(result.relocation?.required).toBe(true); expect(result.relocation?.changedPaths).toContain('/layout/root');
  const restored = resolveProductLayout({ projectRoot: f.target });
  const restoredIdentity = productResourcePath(restored, 'installationIdentity');
  expect(await readFile(join(restoredIdentity, 'identity.json'))).toEqual(upgraded);
  expect(await readFile(join(restoredIdentity, 'identity.pre-v3.json'))).toEqual(original);
  expect(await readFile(join(restored.root, 'artifacts/result.txt'), 'utf8')).toBe('retained artifact');
  expect(await readFile(join(restored.root, 'approvals/authority.key'))).toEqual(await readFile(join(f.layout.root, 'approvals/authority.key')));
  const db = new DatabaseSync(productResourcePath(restored, 'ledger'), { readOnly: true });
  expect(db.prepare('SELECT n FROM backup_count').get()?.n).toBe(count); db.close();
  await expect(new FileInstallationIdentityStore(restored, 2000).read()).rejects.toMatchObject({ code: 'INSTALLATION_IDENTITY_RELOCATED' });
  await new FileInstallationIdentityStore(restored, 2000).resolvePlainRelocation({ choice: 'keep', admission: { class: REBIND_CLASS.moved, basis: 'human-tty' } }, { issuer: readLocalOsIdentity().issuer, subject: readLocalOsIdentity().subject });
  expect((await new FileInstallationIdentityStore(restored, 2000).read())).toMatchObject({ value: { installationId: f.installationId } });
  expect(await readFile(join(restoredIdentity, 'identity.pre-v3.json'))).toEqual(original);
  for (const name of ['MANIFEST.sha256','ledger.db','ledger.fingerprint.json','state.archive.json.gz','authority.key.enc']) expect((await stat(join(f.set,name))).mode & 0o777).toBe(0o600);
  // S1 O6: create, verify and restore leave no SQLite sidecar in the set.
  expect((await readdir(f.set)).sort()).toEqual(['MANIFEST.sha256','authority.key.enc','ledger.db','ledger.fingerprint.json','state.archive.json.gz']);
  expect((await stat(f.set)).mode & 0o777).toBe(0o700);
  const integrity = await openLocalIntegrityAuthority(f.layout, 'authority.key');
  const recoveryAudit = join(f.base, '.deckent-backup-audit');
  const recoveryRecords = await Promise.all((await readdir(recoveryAudit)).map(async name => verifyAuditRecord(JSON.parse(await readFile(join(recoveryAudit, name), 'utf8')), integrity)));
  expect(recoveryRecords.map(record => record.event.subject.kind === 'backup-operation' ? record.event.subject.phase : null).sort()).toEqual(['intent','succeeded']);
  expect(JSON.stringify(recoveryRecords)).not.toContain(phrase);
  const records = await audit(f); expect(records.filter(record => record.event.subject.kind === 'backup-operation')).toHaveLength(4);
  expect(JSON.stringify(records)).not.toContain(phrase);
  const { gunzipSync } = await import('node:zlib');
  expect(gunzipSync(await readFile(join(f.set, 'state.archive.json.gz'))).toString()).not.toContain((await readFile(join(f.layout.root, 'approvals/authority.key'))).toString('base64'));
  filesystemProbe.mockRestore();
}, 30000);
it.skipIf(process.platform === 'win32')('[unsupported on Windows: backup needs the OS-user identity] tampered manifest and wrong passphrase refuse before any target state is published, and are audited without secrets', async () => {
  const f = await fixture(); await call(f,'create');
  await expect(call(f,'verify','CANARY-wrong-passphrase')).rejects.toMatchObject({code:'BACKUP_PASSPHRASE_INVALID'});
  const manifest = join(f.set,'MANIFEST.sha256'); await writeFile(manifest,(await readFile(manifest,'utf8')).replace(/^[0-9a-f]/,'x'));
  await expect(call(f,'restore')).rejects.toMatchObject({code:'BACKUP_MANIFEST_INVALID'});
  await expect(stat(f.target)).rejects.toMatchObject({code:'ENOENT'});
  const records=await audit(f);expect(records.some(record=>record.event.subject.kind==='backup-operation'&&record.event.subject.code==='BACKUP_PASSPHRASE_INVALID')).toBe(true);
  expect(JSON.stringify(records)).not.toContain('CANARY-wrong-passphrase');
});
it.skipIf(process.platform !== 'linux')('[requires Linux local runtime socket: backup and restore coordinate with the runtime service] refuses nonempty targets without exact confirmation, preserves damaged files on confirmed restore and requires installation-wide policy', async () => {
  const f=await fixture();await call(f,'create');
  await expect(call(f,'create')).rejects.toMatchObject({code:'BACKUP_SET_EXISTS'}); // S5-e4: an existing set is never replaced
  await expect(call(f,'restore',phrase,{target:f.root})).rejects.toMatchObject({code:'BACKUP_TARGET_NOT_EMPTY'});
  await writeFile(join(f.layout.root,'artifacts/result.txt'),'damaged');
  const result=await call(f,'restore',phrase,{target:f.root,confirmTarget:f.root});
  expect(result.preserved.length).toBeGreaterThan(0);expect(await readFile(join(f.layout.root,'artifacts/result.txt'),'utf8')).toBe('retained artifact');
  const policyPath=productResourcePath(f.layout,'policy');const policy=JSON.parse(await readFile(policyPath,'utf8'));
  policy.grants.find((grant:{id:string})=>grant.id==='first-run-backup').scopes=['scope'];await writeFile(policyPath,JSON.stringify(policy));
  await expect(call(f,'verify')).rejects.toMatchObject({code:'BACKUP_POLICY_DENIED'});
});
it.skipIf(process.platform !== 'linux')('refuses restore while the actual runtime service owns the ledger, even at another configured endpoint', async () => {
  const f=await fixture();await call(f,'create');
  const path=join(f.root,'.deckent/config.json'),config=JSON.parse(await readFile(path,'utf8')); config.layout.resources={runtimeSocket:'state/alternate.sock'};await writeFile(path,JSON.stringify(config));clearConfigCache();
  const service=await startConfiguredRuntimeService(f.root,{async onPage(){},async onError(){}},{env:f.env});services.push(service);
  config.layout.resources = {}; await writeFile(path, JSON.stringify(config)); clearConfigCache();
  await expect(call(f,'restore',phrase,{target:f.root,confirmTarget:f.root})).rejects.toMatchObject({code:'BACKUP_SERVICE_RUNNING'});
  expect(await readFile(join(f.layout.root,'artifacts/result.txt'),'utf8')).toBe('retained artifact');
});
it.skipIf(process.platform !== 'linux')('[requires Linux local runtime socket: backup and restore coordinate with the runtime service] total-loss restore uses the authenticated retained policy and keeps the installation id',async()=>{
  const f=await fixture();await call(f,'create');
  await rm(f.root,{recursive:true,force:true});await rm(f.layout.root,{recursive:true,force:true});
  const lost=join(f.base,'lost');await mkdir(lost,{mode:0o700});
  const result=await executeBackup(lost,{schemaVersion:1,scopeId:'scope',action:'restore',set:f.set,target:lost},phrase,{env:f.env});
  expect(result.relocation?.required).toBe(true);
  const identity=JSON.parse(await readFile(join(lost,'.deckent/installation-identity/identity.json'),'utf8'));expect(identity.installationId).toBe(f.installationId);
});

it.skipIf(process.platform !== 'linux')('runtime serve exposes the actual daily backup event, audits it and shutdown awaits its work',async()=>{
  const f=await fixture(),path=join(f.root,'.deckent/config.json');const config=JSON.parse(await readFile(path,'utf8'));
  config.backup={schedule:'daily',retention:3};await writeFile(path,JSON.stringify(config));clearConfigCache();
  const controller=new AbortController();let output='',errors='';
  const timer=setTimeout(()=>controller.abort(),10000);
  try {
    expect(await main(['runtime','serve','--json'],{root:f.root,signal:controller.signal,env:{...f.env,BACKUP_PASSPHRASE:phrase},
      startRuntimeService:startConfiguredRuntimeService,stdout:{write(text){output+=text;if(text.includes('backup-schedule'))controller.abort();}},stderr:{write(text){errors+=text;}}})).toBe(0);
  } finally {clearTimeout(timer);}
  expect(output).toContain('backup-schedule');expect(output).toContain('created');expect(output+errors).not.toContain(phrase);
  const directory=join(f.layout.root,'state/backups/recovery');expect(await readdir(directory)).toHaveLength(1);
  expect((await audit(f)).some(record=>record.event.subject.kind==='backup-operation'&&record.event.subject.phase==='succeeded')).toBe(true);
  const sets=await readdir(directory);await executeBackup(f.root,{schemaVersion:1,scopeId:'scope',action:'verify',set:join(directory,sets[0]!)},phrase,{env:f.env});
});
it.skipIf(process.platform !== 'linux')('before-upgrade creates a complete set before migrating the ledger, and missing scheduling credentials prevent migration',async()=>{
  const f=await fixture(),path=join(f.root,'.deckent/config.json');const config=JSON.parse(await readFile(path,'utf8'));
  config.backup={schedule:'before-upgrade',retention:3};await writeFile(path,JSON.stringify(config));clearConfigCache();
  const db=new DatabaseSync(f.ledger);db.exec(DOWNGRADE_TO_PREVIOUS_LEDGER_SQL);db.close();
  await expect(startConfiguredRuntimeService(f.root,{async onPage(){},async onError(){}},{env:f.env})).rejects.toMatchObject({code:'BACKUP_SCHEDULE_SECRET_REQUIRED'});
  const unchanged=new DatabaseSync(f.ledger,{readOnly:true});expect(unchanged.prepare('PRAGMA user_version').get()?.user_version).toBe(PREVIOUS_LEDGER_VERSION);unchanged.close();
  const service=await startConfiguredRuntimeService(f.root,{async onPage(){},async onError(){}},{env:{...f.env,BACKUP_PASSPHRASE:phrase}});services.push(service);
  const directory=join(f.layout.root,'state/backups/recovery'),sets=await readdir(directory);expect(sets).toHaveLength(1);
  const snapshot=new DatabaseSync(join(directory,sets[0]!,'ledger.db'),{readOnly:true});expect(snapshot.prepare('PRAGMA user_version').get()?.user_version).toBe(PREVIOUS_LEDGER_VERSION);snapshot.close();
  // Owner 2026-10-18: unlike the daily schedule, an older set that no longer verifies (a changed passphrase) still stops the migration.
  await service.stop();await service.done;services.splice(services.indexOf(service),1);
  const again=new DatabaseSync(f.ledger);again.exec(DOWNGRADE_TO_PREVIOUS_LEDGER_SQL);again.close();
  await expect(startConfiguredRuntimeService(f.root,{async onPage(){},async onError(){}},{env:{...f.env,BACKUP_PASSPHRASE:'CANARY-changed-passphrase'}})).rejects.toMatchObject({code:'BACKUP_PASSPHRASE_INVALID'});
  const kept=new DatabaseSync(f.ledger,{readOnly:true});expect(kept.prepare('PRAGMA user_version').get()?.user_version).toBe(PREVIOUS_LEDGER_VERSION);kept.close();
  expect(await readdir(directory)).toEqual(sets);
});
it.skipIf(process.platform === 'win32')('[unsupported on Windows: backup needs the OS-user identity] a rewritten payload plus a recomputed manifest still cannot bypass AEAD, and link targets are refused',async()=>{
  const f=await fixture();await call(f,'create');const {createHash}=await import('node:crypto');
  const {symlink}=await import('node:fs/promises');const link=join(f.base,'link');await symlink(f.root,link);
  await expect(call(f,'restore',phrase,{target:link,confirmTarget:link})).rejects.toMatchObject({code:'BACKUP_PATH_UNSAFE'});
  // KG11 F5: the target `/` holds every set; a set below a target folder named `..x` is inside it too (a name, not a parent step).
  await expect(call(f,'restore',phrase,{target:'/',confirmTarget:'/'})).rejects.toMatchObject({code:'BACKUP_PATH_UNSAFE'});
  const dotted=join(f.base,'..x');await mkdir(dotted,{mode:0o700});await rename(f.set,join(dotted,'set'));
  await expect(call(f,'restore',phrase,{set:join(dotted,'set'),target:dotted,confirmTarget:dotted})).rejects.toMatchObject({code:'BACKUP_PATH_UNSAFE'});
  await rename(join(dotted,'set'),f.set);
  // S5-e4: another valid ledger in the set is caught by the manifest before any fingerprint (a recomputed manifest fails the AEAD, below).
  const setLedger=join(f.set,'ledger.db'),other=join(f.base,'other.db'),saved=await readFile(setLedger);const db=new DatabaseSync(other);db.exec('CREATE TABLE forged(value TEXT)');db.close();
  await writeFile(setLedger,await readFile(other));await expect(call(f,'verify')).rejects.toMatchObject({code:'BACKUP_MANIFEST_INVALID'});await writeFile(setLedger,saved);
  const path=join(f.set,'ledger.fingerprint.json');await writeFile(path,'forged');
  const manifest=join(f.set,'MANIFEST.sha256'),text=await readFile(manifest,'utf8');
  const digest=createHash('sha256').update('forged').digest('hex');await writeFile(manifest,text.replace(/^[a-f0-9]{64} {2}ledger.fingerprint.json$/m,digest+'  ledger.fingerprint.json'));
  const refused=await call(f,'verify').then(()=>null,(error:{code?:string;message?:string})=>error);
  expect(refused?.code).toBe('BACKUP_PASSPHRASE_INVALID');expect(refused?.message).toContain('the recovery set was modified');
});

it.skipIf(process.platform !== 'linux')('[requires Linux local runtime socket: backup and restore coordinate with the runtime service] recovers damaged configuration and a lost key in place without inventing an installation identity',async()=>{
  const f=await fixture();await call(f,'create');await writeFile(join(f.root,'.deckent/config.json'),'{broken');
  await rm(join(f.layout.root,'approvals/authority.key'));clearConfigCache();
  const result=await call(f,'restore',phrase,{target:f.root,confirmTarget:f.root});
  expect(result.relocation?.required).toBe(false);
  const identity=await new FileInstallationIdentityStore(f.layout,2000).read();expect(identity).toMatchObject({value:{installationId:f.installationId}});
  expect(JSON.parse(await readFile(join(f.root,'.deckent/config.json'),'utf8')).layout.root).toBe(f.layout.root);
});
it.skipIf(process.platform !== 'linux')('[requires Linux local runtime socket: backup and restore coordinate with the runtime service] archives the global layer apart: a restore on the same machine keeps it in the global file, never in the project config (S1 D1)',async()=>{
  const f=await fixture();await mkdir(f.env.DECKENT_GLOBAL_HOME,{recursive:true,mode:0o700});
  await writeFile(join(f.env.DECKENT_GLOBAL_HOME,'config.json'),JSON.stringify({language:'tr'}),{mode:0o600});clearConfigCache();
  await call(f,'create');const result=await call(f,'restore');
  expect(JSON.parse(await readFile(join(f.target,'.deckent/config.json'),'utf8')).language).toBeUndefined();
  expect(result.globalConfig).toEqual({path:join(f.env.DECKENT_GLOBAL_HOME,'config.json'),added:[],kept:[]});
  expect((await loadConfig(f.target,{env:f.env})).language).toBe('tr');
  // SF: a target whose config file identity stays unproven stops before its first publication: the target config is not written.
  const targetConfig=join(f.target,'.deckent/config.json'),kept=await readFile(targetConfig,'utf8');statFault.path=dirname(targetConfig);
  await expect(call(f,'restore',phrase,{confirmTarget:f.target})).rejects.toMatchObject({code:'BACKUP_TARGET_CONFIG_CONFLICT'});
  statFault.path=undefined;expect(await readFile(targetConfig,'utf8')).toBe(kept);
  // SF: the layout decided for the target is measured again right before its first publication; one no longer proven stops there too.
  statFault.path=dirname(targetConfig);statFault.skip=1;
  await expect(call(f,'restore',phrase,{confirmTarget:f.target})).rejects.toMatchObject({code:'BACKUP_TARGET_CONFIG_CONFLICT'});
  statFault.path=undefined;expect(await readFile(targetConfig,'utf8')).toBe(kept);
  // SF: the installation file's writer marks a publication only at its replacement: a write refused before it (here its lock cannot be taken)
  // published nothing, so the restore stops with that refusal (the backup failure carries it) and withdraws its hold (root writes any mode).
  await writeFile(join(f.env.DECKENT_GLOBAL_HOME,'config.json'),'{}',{mode:0o600});
  if(process.getuid?.()!==0){await chmod(f.env.DECKENT_GLOBAL_HOME,0o500);
    const unwritten=await call(f,'restore',phrase,{confirmTarget:f.target}).then(()=>null,(error:unknown)=>error);await chmod(f.env.DECKENT_GLOBAL_HOME,0o700);
    expect(unwritten).toMatchObject({code:'BACKUP_IO',cause:{code:'CONFIG_READ_IO_HOLD'}});
    await expect(stat(restoreHoldPath(f.target))).rejects.toMatchObject({code:'ENOENT'});expect(await readFile(targetConfig,'utf8')).toBe(kept);}
  // SF: a replacement the system refuses (the file is untouched) published nothing either; an I/O error there cannot prove that, so it counts
  // as published (a partial restore, the hold stays).
  const globalConfig=join(f.env.DECKENT_GLOBAL_HOME,'config.json');statFault.rename={to:globalConfig,code:'EACCES'};
  await expect(call(f,'restore',phrase,{confirmTarget:f.target})).rejects.toMatchObject({code:'BACKUP_IO'});
  await expect(stat(restoreHoldPath(f.target))).rejects.toMatchObject({code:'ENOENT'});expect([await readFile(globalConfig,'utf8'),await readFile(targetConfig,'utf8')]).toEqual(['{}',kept]);
  statFault.rename={to:globalConfig,code:'EIO'};
  await expect(call(f,'restore',phrase,{confirmTarget:f.target})).rejects.toMatchObject({code:'BACKUP_RESTORE_INCOMPLETE'});
  expect([(await stat(restoreHoldPath(f.target))).isFile(),await readFile(globalConfig,'utf8')]).toEqual([true,'{}']);
  // SF: the decision to publish the project config after the global one is measured again at that step: a layout no longer proven there
  // stops it, and the global layer already written is reported as a partial restore (the hold stays).
  await writeFile(join(f.env.DECKENT_GLOBAL_HOME,'config.json'),'{}',{mode:0o600});await writeFile(targetConfig,`${kept}\n`);statFault.path=dirname(targetConfig);statFault.skip=2;
  await expect(call(f,'restore',phrase,{confirmTarget:f.target})).rejects.toMatchObject({code:'BACKUP_RESTORE_INCOMPLETE'});
  statFault.path=undefined;expect(await readFile(targetConfig,'utf8')).toBe(`${kept}\n`);
  expect(JSON.parse(await readFile(join(f.env.DECKENT_GLOBAL_HOME,'config.json'),'utf8'))).toMatchObject({language:'tr'});
});
const SELECTED_STORE='core.secret-store.encrypted-file@1';
const SET_FILES=['MANIFEST.sha256','authority.key.enc','ledger.db','ledger.fingerprint.json','state.archive.json.gz'];
async function selectStore(f: Awaited<ReturnType<typeof fixture>>) {
  await mkdir(f.env.DECKENT_GLOBAL_HOME,{recursive:true,mode:0o700});
  await writeFile(join(f.env.DECKENT_GLOBAL_HOME,'config.json'),JSON.stringify({language:'tr',secrets:{store:SELECTED_STORE}}),{mode:0o600});clearConfigCache();
}
it.skipIf(process.platform !== 'linux')('[requires Linux local runtime socket: backup and restore coordinate with the runtime service] store selected → backup → ledger and config lost → in-place restore → config admitted and the service starts, no manual step (S1 D1)',async()=>{
  const f=await fixture();await selectStore(f);
  // SF: an installation-only limit in the project file is ignored there (used at the end of this case).
  const projectConfig=join(f.root,'.deckent/config.json');await writeFile(projectConfig,JSON.stringify({...JSON.parse(await readFile(projectConfig,'utf8')),installation:{sealedPackageStoreMaxBytes:1073741824},projectName:join(f.base,'limited','named')}),{mode:0o600});
  // SF: an installation value under the old project root that the project layer overrides with the text it moves to (used at the end of this case).
  const globalFile=join(f.env.DECKENT_GLOBAL_HOME,'config.json');await writeFile(globalFile,JSON.stringify({...JSON.parse(await readFile(globalFile,'utf8')),projectName:join(f.root,'named')}),{mode:0o600});
  await call(f,'create');
  await rm(f.ledger);await writeFile(join(f.root,'.deckent/config.json'),'{broken');clearConfigCache();
  const result=await call(f,'restore',phrase,{target:f.root,confirmTarget:f.root});
  expect(result.globalConfig).toMatchObject({added:[],kept:[]});
  const project=JSON.parse(await readFile(join(f.root,'.deckent/config.json'),'utf8'));expect(project.secrets).toBeUndefined();expect(project.language).toBeUndefined();
  clearConfigCache();const config=await loadConfig(f.root,{env:f.env});expect((config as unknown as Record<string, unknown>).secrets).toEqual({store:SELECTED_STORE});expect(config.language).toBe('tr');
  // The set was taken before the project identity existed: restore publishes no empty identity directory (it would read as a lost record).
  await expect(stat(join(f.root,'.deckent/project-identity'))).rejects.toMatchObject({code:'ENOENT'});
  if(process.platform==='linux'){const service=await startConfiguredRuntimeService(f.root,{async onPage(){},async onError(){}},{env:f.env});await service.stop();await service.done;
    expect(await new FileProjectIdentityStore(f.root).read()).toMatchObject({status:'available'});}
  // SF: one file for both layers (the global home is the project's .deckent) is the installation layer: the backup archives it once, as the
  // global layer, and an in-place restore writes it once, keeping its installation-only sections and never setting it aside as damaged.
  const shared={...f.env,DECKENT_GLOBAL_HOME:join(f.root,'.deckent')},sharedSet=join(f.base,'set-shared'),configPath=join(f.root,'.deckent/config.json');
  // A package allowance in that file is the project's own consent: archived as the project's row and restored.
  const row={operation:'worker-dependencies.consent@1',partition:'a'.repeat(64),generation:'0b5c3f1e-2d4a-4e6b-8c7d-9e0f1a2b3c4d',version:1,decisionId:'1c6d4e2f-3a5b-4f7c-9d8e-0f1a2b3c4d5e',lockfileDigest:'b'.repeat(64),listDigest:'c'.repeat(64)};
  const repo={id:'main',kind:'git',path:join(f.root,'repo'),baseRef:'refs/heads/main'};
  const authored=JSON.parse(await readFile(configPath,'utf8')),own={...authored,installation:{...authored.installation,npmPackageCache:join(f.root,'npm-cache')},execution:{git:{gitExecutable:join(f.root,'bin','git'),timeoutMs:5000},workTargets:{schemaVersion:1,targets:[repo]}}};await writeFile(configPath,JSON.stringify({...own,language:'tr',secrets:{store:SELECTED_STORE},backup:{...own.backup,retention:30},toolchains:{...own.toolchains,packageAllowances:[row]}}),{mode:0o600});clearConfigCache();
  // SF: the backup reads that file once and derives both archived layers from that one read: an atomic update of the file between two reads
  // (here before a second read of it) cannot pair one revision's project layer with another's installation layer.
  const files=await import('#adapters/core/backup-store/internal/files.js'),readOnce=files.readPrivate;let reads=0;
  const between=vi.spyOn(files,'readPrivate').mockImplementation(async(path,maxBytes)=>{if(path===configPath&&++reads===2){const next=JSON.parse(await readFile(configPath,'utf8'));
    next.execution.workTargets.targets[0].path=join(f.root,'other');await writeFile(`${configPath}.next`,JSON.stringify(next),{mode:0o600});await rename(`${configPath}.next`,configPath);}return readOnce(path,maxBytes);});
  try{await executeBackup(f.root,{schemaVersion:1,scopeId:'scope',action:'create',set:sharedSet},phrase,{env:shared});}finally{between.mockRestore();}
  await writeFile(configPath,JSON.stringify(own),{mode:0o600});clearConfigCache();
  const setAside=async()=>(await readdir(join(f.root,'.deckent'))).filter(name=>name.startsWith('config.json.damaged-')),before=await setAside();
  const restored=await executeBackup(f.root,{schemaVersion:1,scopeId:'scope',action:'restore',set:sharedSet,target:f.root,confirmTarget:f.root},phrase,{env:shared});
  expect(restored.globalConfig).toMatchObject({path:configPath,added:['language','secrets']});expect(await setAside()).toEqual(before);
  clearConfigCache();expect(((await loadConfig(f.root,{env:shared})) as unknown as Record<string, unknown>).secrets).toEqual({store:SELECTED_STORE});
  expect((await loadConfig(f.root,{env:shared})).backup).toMatchObject({retention:30,schedule:'off'});
  const { gunzipSync } = await import('node:zlib'), archived=JSON.parse(gunzipSync(await readFile(join(sharedSet,'state.archive.json.gz'))).toString());
  const entry=archived.entries.find((item: { resource: string; path: string }) => item.resource==='config'&&item.path==='');
  const [projectLayer,installationLayer]=[entry.content,archived.globalConfig].map((content: string)=>JSON.parse(Buffer.from(content,'base64').toString()));
  expect([projectLayer.execution?.workTargets,installationLayer.execution.workTargets.targets]).toEqual([installationLayer.execution.workTargets,[repo]]);
  // The project layer is that read's project-legal part (an installation-only section such as the secrets selection stays in the installation layer).
  expect([projectLayer.secrets,projectLayer.toolchains.packageAllowances,projectLayer.execution,installationLayer.secrets]).toEqual([undefined,[row],installationLayer.execution,{store:SELECTED_STORE}]);
  expect(JSON.parse(await readFile(configPath,'utf8')).toolchains.packageAllowances).toEqual([row]);
  // SF: a restore whose only difference is a key missing inside a section the file already has is written too.
  const inSection=JSON.parse(await readFile(configPath,'utf8'));delete inSection.backup.retention;await writeFile(configPath,JSON.stringify(inSection),{mode:0o600});clearConfigCache();
  const filled=await executeBackup(f.root,{schemaVersion:1,scopeId:'scope',action:'restore',set:sharedSet,target:f.root,confirmTarget:f.root},phrase,{env:shared});
  expect(JSON.parse(await readFile(configPath,'utf8')).backup.retention).toBe(30);
  // SF: the section the restore filled is not named among the values not restored from the set (no value of the file won over the set's there).
  expect(filled.globalConfig?.kept).toEqual([]);
  // SF: that set restored into another folder whose config is one file too: every archived value landing in the file is moved to the new root
  // (here the work target, from the installation layer), the move is reported and read back.
  const moved=join(f.base,'moved'),movedEnv={...f.env,DECKENT_GLOBAL_HOME:join(moved,'.deckent')};await mkdir(moved,{mode:0o700});
  const relocated=await executeBackup(moved,{schemaVersion:1,scopeId:'scope',action:'restore',set:sharedSet,target:moved,confirmTarget:moved},phrase,{env:movedEnv});
  expect(relocated.relocation?.changedPaths).toContain('/execution/workTargets/targets/0/path');
  clearConfigCache();expect((await loadConfig(moved,{env:movedEnv})).execution?.workTargets?.targets[0]).toEqual({...repo,path:join(moved,'repo')});
  // SF: restored into a folder with two config files, that set moves what a project copy of the file moved: its project-legal part is the
  // project config, under the new root (here the work target, the Git executable and the package cache), and the installation file gains only its
  // missing sections.
  const twoFiles=join(f.base,'two-files'),twoEnv={...f.env,DECKENT_GLOBAL_HOME:join(f.base,'two-files-home')};await mkdir(twoFiles,{mode:0o700});
  const split=await executeBackup(twoFiles,{schemaVersion:1,scopeId:'scope',action:'restore',set:sharedSet,target:twoFiles,confirmTarget:twoFiles},phrase,{env:twoEnv});
  expect(split.relocation?.changedPaths).toEqual(expect.arrayContaining(['/execution/workTargets/targets/0/path','/execution/git/gitExecutable','/installation/npmPackageCache']));
  clearConfigCache();const twoConfig=await loadConfig(twoFiles,{env:twoEnv});
  expect([twoConfig.execution,twoConfig.installation.npmPackageCache]).toMatchObject([{workTargets:{targets:[{...repo,path:join(twoFiles,'repo')}]},git:{gitExecutable:join(twoFiles,'bin','git')}},join(twoFiles,'npm-cache')]);
  // SF: an installation file that already has its own `execution` (here none) keeps it, and the restored project config still loads over it.
  const present=join(f.base,'two-present'),presentEnv={...f.env,DECKENT_GLOBAL_HOME:join(f.base,'two-present-home')};
  await mkdir(present,{mode:0o700});await mkdir(presentEnv.DECKENT_GLOBAL_HOME,{mode:0o700});await writeFile(join(presentEnv.DECKENT_GLOBAL_HOME,'config.json'),JSON.stringify({execution:null}),{mode:0o600});
  await executeBackup(present,{schemaVersion:1,scopeId:'scope',action:'restore',set:sharedSet,target:present,confirmTarget:present},phrase,{env:presentEnv});
  clearConfigCache();expect((await loadConfig(present,{env:presentEnv})).execution?.git.gitExecutable).toBe(join(present,'bin','git'));
  // SF: a project layer's installation package-store limit (ignored where it was taken) is not promoted into such a file: it stays out and the
  // restore names it among the values the file keeps.
  const limited=join(f.base,'limited'),limitedEnv={...f.env,DECKENT_GLOBAL_HOME:join(limited,'.deckent')};await mkdir(limited,{mode:0o700});
  const unpromoted=await executeBackup(limited,{schemaVersion:1,scopeId:'scope',action:'restore',set:f.set,target:limited,confirmTarget:limited},phrase,{env:limitedEnv});
  expect(unpromoted.globalConfig?.kept).toContain('installation.sealedPackageStoreMaxBytes');
  // SF: a moved value that the merge did not keep is not reported as moved: the project layer's own value wins there, even with the same text.
  expect([unpromoted.relocation?.changedPaths.includes('/projectName'),JSON.parse(await readFile(join(limited,'.deckent/config.json'),'utf8')).projectName]).toEqual([false,join(limited,'named')]);
  expect(JSON.parse(await readFile(join(limited,'.deckent/config.json'),'utf8')).installation?.sealedPackageStoreMaxBytes).toBeUndefined();
});
it.skipIf(process.platform !== 'linux')('[requires Linux local runtime socket: backup and restore coordinate with the runtime service] whole machine lost: the empty global home receives the archived global layer, the project config stays project-only (S1 D1)',async()=>{
  const f=await fixture();await selectStore(f);await call(f,'create');
  await rm(f.root,{recursive:true,force:true});await rm(f.layout.root,{recursive:true,force:true});await rm(f.env.DECKENT_GLOBAL_HOME,{recursive:true,force:true});clearConfigCache();
  const lost=join(f.base,'lost');await mkdir(lost,{mode:0o700});
  const result=await executeBackup(lost,{schemaVersion:1,scopeId:'scope',action:'restore',set:f.set,target:lost},phrase,{env:f.env});
  const globalPath=join(f.env.DECKENT_GLOBAL_HOME,'config.json');
  expect(result.globalConfig).toEqual({path:globalPath,added:['language','secrets'],kept:[]});
  expect(JSON.parse(await readFile(globalPath,'utf8'))).toMatchObject({language:'tr',secrets:{store:SELECTED_STORE}});
  expect((await stat(f.env.DECKENT_GLOBAL_HOME)).mode&0o777).toBe(0o700);expect((await stat(globalPath)).mode&0o777).toBe(0o600);
  expect(JSON.parse(await readFile(join(lost,'.deckent/config.json'),'utf8')).secrets).toBeUndefined();
  clearConfigCache();expect(((await loadConfig(lost,{env:f.env})) as unknown as Record<string, unknown>).secrets).toEqual({store:SELECTED_STORE});
});
/** Recovery envelope v1 as documented (scrypt N=65536,r=8,p=1 + AES-256-GCM, AAD = payload manifest lines), written independently here. */
async function sealKeyV1(material: Buffer, passphrase: string, aad: string) {
  const { createCipheriv, randomBytes, scrypt } = await import('node:crypto');
  const salt = randomBytes(16), iv = randomBytes(12);
  const key = await new Promise<Buffer>((resolve, reject) => scrypt(passphrase, salt, 32, { N: 65536, r: 8, p: 1, maxmem: 100663296 }, (error, out) => error ? reject(error) : resolve(out)));
  const cipher = createCipheriv('aes-256-gcm', key, iv); cipher.setAAD(Buffer.from(aad));
  const ciphertext = Buffer.concat([cipher.update(material), cipher.final()]);
  return JSON.stringify({ schemaVersion: 1, kdf: 'scrypt', cipher: 'aes-256-gcm', salt: salt.toString('hex'), iv: iv.toString('hex'), tag: cipher.getAuthTag().toString('hex'), ciphertext: ciphertext.toString('hex') });
}
/** An alpha.18 (v1) set: one merged global+project config document. Produced from a v2 set and re-sealed with the set's own passphrase. */
async function downgradeToV1(f: Awaited<ReturnType<typeof fixture>>) {
  const { gunzipSync, gzipSync } = await import('node:zlib'); const { createHash } = await import('node:crypto');
  const archive = join(f.set, 'state.archive.json.gz'), state = JSON.parse(gunzipSync(await readFile(archive)).toString());
  const entry = state.entries.find((item: { resource: string; path: string }) => item.resource === 'config' && item.path === '');
  const global = state.globalConfig ? JSON.parse(Buffer.from(state.globalConfig, 'base64').toString()) : {};
  entry.content = Buffer.from(JSON.stringify({ ...global, ...JSON.parse(Buffer.from(entry.content, 'base64').toString()) })).toString('base64');
  state.schemaVersion = 1; delete state.globalConfig;
  // alpha.18 also kept the source's WAL header in the snapshot (a read-only open then left -wal/-shm in the set).
  const snapshot = new DatabaseSync(join(f.set, 'ledger.db')); snapshot.exec('PRAGMA journal_mode=WAL'); snapshot.close();
  await writeFile(archive, gzipSync(JSON.stringify(state)), { mode: 0o600 });
  const digest = async (name: string) => createHash('sha256').update(await readFile(join(f.set, name))).digest('hex');
  const payload = (await Promise.all(['ledger.db', 'ledger.fingerprint.json', 'state.archive.json.gz'].map(async name => `${await digest(name)}  ${name}\n`))).join('');
  await writeFile(join(f.set, 'authority.key.enc'), await sealKeyV1(await readFile(join(f.layout.root, 'approvals/authority.key')), phrase, payload), { mode: 0o600 });
  await writeFile(join(f.set, 'MANIFEST.sha256'), payload + `${await digest('authority.key.enc')}  authority.key.enc\n`, { mode: 0o600 });
}
it.skipIf(process.platform !== 'linux')('[requires Linux local runtime socket: backup and restore coordinate with the runtime service] an alpha.18 merged (v1) set restores without moving the secrets selection into the project layer (S1 D1)',async()=>{
  const f=await fixture();await selectStore(f);await call(f,'create');await downgradeToV1(f);await call(f,'verify');
  await rm(f.env.DECKENT_GLOBAL_HOME,{recursive:true,force:true});await writeFile(join(f.root,'.deckent/config.json'),'{broken');clearConfigCache();
  const result=await call(f,'restore',phrase,{target:f.root,confirmTarget:f.root});
  expect(result.globalConfig?.added).toEqual(['secrets']);
  expect((await readdir(f.set)).sort()).toEqual(SET_FILES);
  const project=JSON.parse(await readFile(join(f.root,'.deckent/config.json'),'utf8'));
  expect(project.secrets).toBeUndefined();expect(project.language).toBe('tr');
  clearConfigCache();expect(((await loadConfig(f.root,{env:f.env})) as unknown as Record<string, unknown>).secrets).toEqual({store:SELECTED_STORE});
  if(process.platform==='linux'){const service=await startConfiguredRuntimeService(f.root,{async onPage(){},async onError(){}},{env:f.env});await service.stop();await service.done;}
});
it.skipIf(process.platform !== 'linux')('scheduled retention keeps the three newest authenticated sets and preserves foreign names',async()=>{
  const f=await fixture(),path=join(f.root,'.deckent/config.json'),config=JSON.parse(await readFile(path,'utf8'));
  config.backup={schedule:'before-upgrade',retention:3};await writeFile(path,JSON.stringify(config));clearConfigCache();
  const directory=join(f.layout.root,'state/backups/recovery');
  await mkdir(directory,{recursive:true,mode:0o700});await writeFile(join(directory,'operator-note'),'keep',{mode:0o600});
  for(let round=0;round<4;round++){
    const db=new DatabaseSync(f.ledger);db.exec(DOWNGRADE_TO_PREVIOUS_LEDGER_SQL);db.close();
    const service=await startConfiguredRuntimeService(f.root,{async onPage(){},async onError(){}},{env:{...f.env,BACKUP_PASSPHRASE:phrase}});
    services.push(service);await service.stop();await service.done;services.splice(services.indexOf(service),1);
  }
  expect((await readdir(directory)).filter(name=>name.startsWith('recovery-'))).toHaveLength(3);
  expect(await readFile(join(directory,'operator-note'),'utf8')).toBe('keep');
});

// g2-yedek-dakika (analysis 2026-10-18): with the daily schedule on, every minute fully re-verified every set (scrypt + ledger scan) before the
// one-day check, and one set that no longer verified (a changed passphrase) failed every minute and blocked every new backup.
it.skipIf(process.platform !== 'linux')('daily schedule: the minute check reads set names only; an old set that no longer verifies is reported and kept, and the new set is made',async()=>{
  const f=await fixture(),path=join(f.root,'.deckent/config.json'),config=JSON.parse(await readFile(path,'utf8'));
  config.backup={schedule:'daily',retention:3};await writeFile(path,JSON.stringify(config));clearConfigCache();
  const directory=join(f.layout.root,'state/backups/recovery'),changed='CANARY-changed-passphrase';
  const run=async(passphrase:string)=>{const events:BackupScheduleEvent[]=[],controller=new AbortController();
    const done=startBackupSchedule(f.root,{env:{...f.env,BACKUP_PASSPHRASE:passphrase}},controller.signal,{onBackup(event){events.push(event);if(event.status!=='skipped')controller.abort();}});
    const timer=setTimeout(()=>controller.abort(),3000);try{await done;}finally{clearTimeout(timer);}return events;};
  expect(await run(phrase)).toEqual([{trigger:'daily',status:'created',code:null}]);
  const [first]=await readdir(directory);
  // Within the day the minute check decides from the name: a changed passphrase is not even tried (before: BACKUP_PASSPHRASE_INVALID every minute).
  expect(await run(changed)).toEqual([]);
  // A day later the full check runs: the old set does not verify with the new passphrase, is reported and kept, and the new set is still made.
  const old=`recovery-${new Date(Date.now()-2*86400000).toISOString().replaceAll(':','-').replace(/\.\d{3}/,'')}-${first!.slice(-36)}`;
  await rename(join(directory,first!),join(directory,old));
  const events=await run(changed);
  expect(events).toEqual([{trigger:'daily',status:'skipped',code:expect.stringMatching(/^BACKUP_/),set:old},{trigger:'daily',status:'created',code:null}]);
  const sets=(await readdir(directory)).filter(name=>name.startsWith('recovery-'));expect(sets).toHaveLength(2);expect(sets).toContain(old);
});
it.skipIf(process.platform === 'win32')('[unsupported on Windows: backup needs the OS-user identity] exact target confirmation does not grant authority to overwrite another installation',async()=>{
  const f=await fixture();await call(f,'create');const directory=join(f.target,'.deckent/installation-identity');
  await mkdir(directory,{recursive:true,mode:0o700});const path=join(directory,'identity.json');
  await writeFile(path,JSON.stringify({schemaVersion:1,installationId:'another-installation'}),{mode:0o600});
  await expect(call(f,'restore',phrase,{confirmTarget:f.target})).rejects.toMatchObject({code:'BACKUP_TARGET_IDENTITY_MISMATCH'});
  expect(JSON.parse(await readFile(path,'utf8')).installationId).toBe('another-installation');
});

it.skipIf(process.platform !== 'linux')('refuses a confirmed target whose existing service uses another external layout',async()=>{
  const f=await fixture(),other=await fixture();await call(f,'create');
  const path=join(other.root,'.deckent/config.json'),before=await readFile(path);
  const service=await startConfiguredRuntimeService(other.root,{async onPage(){},async onError(){}},{env:other.env});services.push(service);
  await expect(call(f,'restore',phrase,{target:other.root,confirmTarget:other.root})).rejects.toMatchObject({code:'BACKUP_PATH_UNSAFE'});
  expect(await readFile(path)).toEqual(before);
});

it.skipIf(process.platform !== 'linux')('[requires Linux local runtime socket: backup and restore coordinate with the runtime service] same-root restore after a layout move publishes into the layout its restored config names; the real artifact reader opens the content (Astra 2471 R2)',async()=>{
  const f=await fixture();const opened=await openConfiguredArtifactStore(f.root,{env:f.env});
  const receipt=await opened.store.put('scope',Buffer.from('retained by the reader'));await call(f,'create');
  const path=join(f.root,'.deckent/config.json'),config=JSON.parse(await readFile(path,'utf8'));
  config.layout.resources={artifacts:'artifacts-v2'};await writeFile(path,JSON.stringify(config));
  await rename(join(f.layout.root,'artifacts'),join(f.layout.root,'artifacts-v2'));await writeFile(join(f.layout.root,'artifacts-v2/result.txt'),'changed after backup');clearConfigCache();
  await call(f,'restore',phrase,{target:f.root,confirmTarget:f.root});
  expect(JSON.parse(await readFile(path,'utf8')).layout.resources.artifacts).toBe('artifacts-v2');clearConfigCache();
  const reopened=await openConfiguredArtifactStore(f.root,{env:f.env});expect(reopened.path).toBe(join(f.layout.root,'artifacts-v2'));
  expect(Buffer.from(await reopened.store.read('scope',receipt)).toString()).toBe('retained by the reader');
  expect(await readFile(join(reopened.path,'result.txt'),'utf8')).toBe('retained artifact');
  expect(await readdir(f.layout.root)).toContainEqual(expect.stringMatching(/^artifacts-v2\.damaged-/));
});
it.skipIf(process.platform !== 'linux')('[requires Linux local runtime socket: backup and restore coordinate with the runtime service] a damaged installation policy refuses restore with a typed code naming the file; moving it aside and rerunning restores the set policy (S1 D3)',async()=>{
  const f=await fixture();await call(f,'create');const policyPath=productResourcePath(f.layout,'policy'),before=await readFile(policyPath,'utf8');
  await writeFile(policyPath,'{corrupt');clearConfigCache();
  await expect(call(f,'restore',phrase,{target:f.root,confirmTarget:f.root})).rejects.toMatchObject({code:'BACKUP_POLICY_UNREADABLE',params:{path:policyPath,reason:'POLICY_FILE_INVALID'}});
  let errors='';
  expect(await main(['backup','restore','--scope','scope','--set',f.set,'--target',f.root,'--confirm-target',f.root,'--json','--lang','tr'],{root:f.root,env:f.env,initialize:composeCore,executeBackup,
    stdin:Readable.from([phrase+'\n']),stdout:{write:()=>{}},stderr:{write:text=>{errors+=text;}}})).not.toBe(0);
  expect(JSON.parse(errors)).toMatchObject({code:'BACKUP_POLICY_UNREADABLE'});expect(errors).toContain(`mv ${policyPath} ${policyPath}.damaged`);expect(errors).toContain('hiçbir şey değiştirilmedi');
  await rename(policyPath,`${policyPath}.damaged`);clearConfigCache();
  await call(f,'restore',phrase,{target:f.root,confirmTarget:f.root});
  expect(await readFile(policyPath,'utf8')).toBe(before);
});
it.skipIf(process.platform === 'win32')('[unsupported on Windows: backup needs the OS-user identity] backup reports a restore hold in the installation\'s saved language without --lang (S1 O5)',async()=>{
  const f=await fixture();await mkdir(f.env.DECKENT_GLOBAL_HOME,{recursive:true,mode:0o700});
  await writeFile(join(f.env.DECKENT_GLOBAL_HOME,'config.json'),JSON.stringify({language:'tr'}),{mode:0o600});
  await writeFile(restoreHoldPath(f.root),'{}',{mode:0o600});clearConfigCache();
  let errors='';
  expect(await main(['backup','create','--scope','scope','--set',f.set,'--json'],{root:f.root,env:f.env,initialize:composeCore,executeBackup,
    stdin:Readable.from([phrase+'\n']),stdout:{write:()=>{}},stderr:{write:text=>{errors+=text;}}})).not.toBe(0);
  expect(JSON.parse(errors)).toMatchObject({code:'BACKUP_RESTORE_HOLD'});expect(errors).toContain('Tamamlanmamış bir yedek geri yüklemesi');
});
/** Astra 2475 R1: audit records sealed before the backup, read back through the restored effective config, exactly as approvals/audit consumers open it. */
async function sealedThroughConfig(root: string, env: Record<string, string>) {
  clearConfigCache();const config=await loadConfig(root,{env}),dir=join(productResourcePath(config.productLayout,'audit'),'backup-operations');
  const integrity=await openLocalIntegrityAuthority(config.productLayout,config.approvals.keyFile),names=await readdir(dir);
  return { keyFile: config.approvals.keyFile, records: await Promise.all(names.map(async name=>verifyAuditRecord(JSON.parse(await readFile(join(dir,name),'utf8')),integrity))) };
}
async function recoveryKeyed(f: Awaited<ReturnType<typeof fixture>>) {
  const globalPath=join(f.env.DECKENT_GLOBAL_HOME,'config.json');await mkdir(f.env.DECKENT_GLOBAL_HOME,{recursive:true,mode:0o700});
  await writeFile(globalPath,JSON.stringify({approvals:{keyFile:'recovery.key'}}),{mode:0o600});await openLocalIntegrityAuthority(f.layout,'recovery.key',true);clearConfigCache();
  await new FileProjectIdentityStore(f.root,2000).loadOrCreate();
  // The first set's audit records (sealed with recovery.key) are archived by the second create.
  await executeBackup(f.root,{schemaVersion:1,scopeId:'scope',action:'create',set:join(f.base,'set0')},phrase,{env:f.env});await call(f,'create');
  return globalPath;
}
it.skipIf(process.platform !== 'linux')('[requires Linux local runtime socket: backup and restore coordinate with the runtime service] restore binds the set key to the name the target effective config opens; the kept global preference is untouched (Astra 2475 R1)',async()=>{
  const f=await fixture();const globalPath=await recoveryKeyed(f);
  // Recovery time: the user's global now names authority.key (a different key of this machine); the project config is damaged.
  await writeFile(globalPath,JSON.stringify({approvals:{keyFile:'authority.key'}}),{mode:0o600});const globalBefore=await readFile(globalPath);
  await writeFile(join(f.root,'.deckent/config.json'),'{broken');clearConfigCache();
  const result=await call(f,'restore',phrase,{target:f.root,confirmTarget:f.root});
  // Real readers first: the restored effective config's key verifies the pre-backup seals; the approval surface opens the same configured key.
  const read=await sealedThroughConfig(f.root,f.env);expect(read.keyFile).toBe('recovery.key');expect(read.records.length).toBeGreaterThan(0);
  await expect(configuredApproval(f.root,'list',{schemaVersion:1,scopeId:'scope',afterId:null,limit:10},{env:f.env})).resolves.toBeDefined();
  expect(result.globalConfig).toEqual({path:globalPath,added:[],kept:['approvals']});expect(await readFile(globalPath)).toEqual(globalBefore);
  expect(result.relocation?.changedPaths).toContain('/approvals/keyFile');
  expect(JSON.parse(await readFile(join(f.root,'.deckent/config.json'),'utf8')).approvals).toEqual({keyFile:'recovery.key'});
  await expect(stat(restoreHoldPath(f.root))).rejects.toMatchObject({code:'ENOENT'});
  // Negative control: the key the kept global names cannot verify the restored seals.
  const decoy=await openLocalIntegrityAuthority(f.layout,'authority.key'),dir=join(productResourcePath(f.layout,'audit'),'backup-operations'),name=(await readdir(dir))[0]!;
  expect(()=>verifyAuditRecord(JSON.parse(readFileSync(join(dir,name),'utf8')),decoy)).toThrow(expect.objectContaining({code:'AUDIT_INTEGRITY'}));
});
it.skipIf(process.platform !== 'linux')('[requires Linux local runtime socket: backup and restore coordinate with the runtime service] empty global at recovery: the archived approvals selection is added there and no project pin is needed (Astra 2475 R1)',async()=>{
  const f=await fixture();await recoveryKeyed(f);await rm(f.env.DECKENT_GLOBAL_HOME,{recursive:true,force:true});clearConfigCache();
  const result=await call(f,'restore');
  expect(result.globalConfig?.added).toEqual(['approvals']);expect(result.relocation?.changedPaths).not.toContain('/approvals/keyFile');
  expect(JSON.parse(await readFile(join(f.target,'.deckent/config.json'),'utf8')).approvals).toBeUndefined();
  const read=await sealedThroughConfig(f.target,f.env);expect(read.keyFile).toBe('recovery.key');expect(read.records.length).toBeGreaterThan(0);
});
it.skipIf(process.platform !== 'linux')('[requires Linux local runtime socket: backup and restore coordinate with the runtime service] a target global the restored project config cannot load with is refused before any write (Astra 2475 R1)',async()=>{
  const f=await fixture(),projectPath=join(f.root,'.deckent/config.json'),project=JSON.parse(await readFile(projectPath,'utf8'));
  const policy=(choice: number)=>({schemaVersion:1,limits:{maxCaseBytes:65536,maxEvidence:16,maxOptions:8,maxChecks:8,maxTextBytes:4096},thresholds:{choice,sufficiency:0.7}});
  await writeFile(projectPath,JSON.stringify({...project,decision:policy(0.8)}));clearConfigCache();await call(f,'create');
  const globalPath=join(f.env.DECKENT_GLOBAL_HOME,'config.json');await mkdir(f.env.DECKENT_GLOBAL_HOME,{recursive:true,mode:0o700});
  await writeFile(globalPath,JSON.stringify({approvals:{keyFile:'authority.key'},decision:policy(0.95)}),{mode:0o600});
  await writeFile(projectPath,'{broken');clearConfigCache();
  const snapshot=async()=>Promise.all([globalPath,projectPath,join(f.layout.root,'approvals/authority.key'),f.ledger,productResourcePath(f.layout,'policy')].map(path=>readFile(path)));
  const before=await snapshot(),entries=(await readdir(join(f.root,'.deckent'))).sort(),data=(await readdir(f.layout.root)).sort();
  await expect(call(f,'restore',phrase,{target:f.root,confirmTarget:f.root})).rejects.toMatchObject({code:'BACKUP_TARGET_CONFIG_CONFLICT',params:{path:globalPath,section:'decision'}});
  expect(await snapshot()).toEqual(before);expect((await readdir(join(f.root,'.deckent'))).sort()).toEqual(entries);expect((await readdir(f.layout.root)).sort()).toEqual(data);
  await expect(stat(restoreHoldPath(f.root))).rejects.toMatchObject({code:'ENOENT'});
});
/** Owner CLI review 2026-10-19 (C-PRIO): `backup verify` names why a set cannot be used; only the AEAD failure says "wrong passphrase". */
it.skipIf(process.platform === 'win32')('[unsupported on Windows: backup needs the OS-user identity] a missing set is BACKUP_SET_NOT_FOUND, never a passphrase failure, with or without a passphrase and through the CLI',async()=>{
  const f=await fixture(),missing=join(f.base,'no-such-set');
  for(const passphrase of [phrase,''])await expect(call(f,'verify',passphrase,{set:missing})).rejects.toMatchObject({code:'BACKUP_SET_NOT_FOUND',params:{path:missing}});
  await expect(call(f,'restore','',{set:missing})).rejects.toMatchObject({code:'BACKUP_SET_NOT_FOUND'});
  // The owner's measurement: a pipe with no passphrase and a path that does not exist.
  let output='',errors='';
  expect(await main(['backup','verify','--scope','scope','--set',missing,'--json'],{root:f.root,env:f.env,initialize:composeCore,executeBackup,
    stdin:Readable.from([]),stdout:{write:text=>{output+=text;}},stderr:{write:text=>{errors+=text;}}})).toBe(78);
  expect(output).toBe('');expect(JSON.parse(errors)).toMatchObject({code:'BACKUP_SET_NOT_FOUND'});expect(errors).not.toContain('BACKUP_PASSPHRASE_INVALID');
  // A folder that holds sets (or anything else) but no manifest is not a set either; a set that lost its manifest was modified.
  const folder=join(f.base,'recovery');await mkdir(folder,{mode:0o700});await mkdir(join(folder,'set-a'),{mode:0o700});
  await expect(call(f,'verify',phrase,{set:folder})).rejects.toMatchObject({code:'BACKUP_SET_NOT_FOUND'});
  await call(f,'create');await rm(join(f.set,'MANIFEST.sha256'));
  await expect(call(f,'verify',phrase)).rejects.toMatchObject({code:'BACKUP_MANIFEST_INVALID'});
  const records=await audit(f);expect(records.filter(record=>record.event.subject.kind==='backup-operation'&&record.event.subject.code==='BACKUP_SET_NOT_FOUND').length).toBeGreaterThanOrEqual(3);
  expect(JSON.stringify(records)).not.toContain(phrase);
});
/** C-PRIO J1 (lead): the recovery audit lives next to the set, so a set that does not exist is refused before that audit is written. */
it.skipIf(process.platform === 'win32'||process.getuid?.()===0)('[unsupported on Windows: backup needs the OS-user identity; root writes any mode] a restore of a missing set is BACKUP_SET_NOT_FOUND even under a read-only folder, and leaves no audit folder',async()=>{
  const f=await fixture(),locked=join(f.base,'locked');await mkdir(locked,{mode:0o500});
  // Before J1 this answered BACKUP_AUDIT_UNAVAILABLE: the intent record was written next to the set before the set was located.
  try{await expect(call(f,'restore',phrase,{set:join(locked,'no-such-set')})).rejects.toMatchObject({code:'BACKUP_SET_NOT_FOUND'});}finally{await chmod(locked,0o700);}
  expect(await readdir(locked)).toEqual([]);
  await expect(call(f,'restore','',{set:join(f.base,'typo-set')})).rejects.toMatchObject({code:'BACKUP_SET_NOT_FOUND'});
  expect(await readdir(f.base)).not.toContain('.deckent-backup-audit');
  const foreign = { code: 'BACKUP_SET_NOT_FOUND' };
  const locate = vi.spyOn(FileBackupStorage.prototype, 'locate').mockRejectedValue(foreign);
  try {
    await expect(call(f, 'restore', phrase, { set: join(f.base, 'foreign-set') })).rejects.toBe(foreign);
    expect(await readdir(f.base)).not.toContain('.deckent-backup-audit');
  } finally { locate.mockRestore(); }
});
it.skipIf(process.platform === 'win32'||process.getuid?.()===0)('[unsupported on Windows: backup needs the OS-user identity; root reads any mode] an unreadable set or member is BACKUP_SET_UNREADABLE; a removed member is a modified set',async()=>{
  const f=await fixture();await call(f,'create');
  await chmod(f.set,0o000);
  try{await expect(call(f,'verify',phrase)).rejects.toMatchObject({code:'BACKUP_SET_UNREADABLE',params:{path:f.set}});}finally{await chmod(f.set,0o700);}
  const member=join(f.set,'authority.key.enc');await chmod(member,0o000);
  try{await expect(call(f,'verify',phrase)).rejects.toMatchObject({code:'BACKUP_SET_UNREADABLE'});}finally{await chmod(member,0o600);}
  await call(f,'verify');
  await rm(join(f.set,'ledger.db'));
  await expect(call(f,'verify',phrase)).rejects.toMatchObject({code:'BACKUP_MANIFEST_INVALID'});
});
it.skipIf(process.platform === 'win32')('[unsupported on Windows: backup needs the OS-user identity] an empty passphrase is BACKUP_PASSPHRASE_REQUIRED; a wrong one on a real set stays BACKUP_PASSPHRASE_INVALID',async()=>{
  const f=await fixture();await call(f,'create');
  await expect(call(f,'verify','')).rejects.toMatchObject({code:'BACKUP_PASSPHRASE_REQUIRED'});
  const wrong=await call(f,'verify','CANARY-wrong-passphrase').then(()=>null,(error:{code?:string;message?:string})=>error);
  expect(wrong?.code).toBe('BACKUP_PASSPHRASE_INVALID');expect(wrong?.message).not.toContain('CANARY-wrong-passphrase');
  let errors='';
  expect(await main(['backup','verify','--scope','scope','--set',f.set,'--json'],{root:f.root,env:f.env,initialize:composeCore,executeBackup,
    stdin:Readable.from(['CANARY-wrong-passphrase\n']),stdout:{write:()=>{}},stderr:{write:text=>{errors+=text;}}})).toBe(78);
  expect(JSON.parse(errors)).toMatchObject({code:'BACKUP_PASSPHRASE_INVALID'});expect(errors).not.toContain('CANARY-wrong-passphrase');
});
