import { copyFile, mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, it } from 'vitest';
import { BUILTIN_PACKAGE_LEDGER_VERSION, CURRENT_LEDGER_VERSION, openSqliteLedger, upgradeExistingLedger } from '#adapters/core/sqlite-ledger/index.js';
import { AgentCatalogApplication } from '#engine/core/agent-catalog/index.js';
import { options } from '../../fixtures/hub-client.js';
import { firstAgents } from '../../fixtures/first-agents.js';
import { DOWNGRADE_TO_V82_LEDGER_SQL } from '../../fixtures/ledger-previous.js';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
const at = new Date('2027-01-01T00:00:00Z'), version = (db: DatabaseSync) => db.prepare('PRAGMA user_version').get()?.user_version;
const schema = (db: DatabaseSync) => db.prepare('SELECT type,name,sql FROM sqlite_schema ORDER BY name').all();
/** Every row of every table that exists without this step. */
const everything = (db: DatabaseSync) => Object.fromEntries(db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name!='builtin_package_installs' ORDER BY name").all()
  .map(({ name }) => [name, db.prepare(`SELECT * FROM "${String(name)}"`).all()]));
/** A v82 ledger with a person's own skill, a trusted publisher and their audit events. */
async function v82() {
  const f = await firstAgents(), backups = join(f.root, 'backups'); roots.push(f.root); await mkdir(backups, { mode: 0o700 }); await f.trust();
  await new AgentCatalogApplication(f.catalog).defineSkill({ schemaVersion: 1, scopeId: 's', commandId: 'local', skillId: 'local', expectedRevision: null, content: { name: 'Local', text: 'Keep this text.' } });
  const db = new DatabaseSync(f.path); db.exec(DOWNGRADE_TO_V82_LEDGER_SQL);
  return { ...f, backups, db };
}
it('upgrades v82 with every earlier row unchanged, runs again without effect, and keeps the saved file as the way back', async () => {
  const f = await v82(), before = everything(f.db); expect(version(f.db)).toBe(82); f.db.close();
  expect(() => openSqliteLedger(f.path, options, 'forbid')).toThrow('ATTEMPT_STORE_VERSION');
  const upgrade = upgradeExistingLedger(f.path, options, f.backups, at)!; expect(upgrade).toMatchObject({ from: 82, to: CURRENT_LEDGER_VERSION }); expect(BUILTIN_PACKAGE_LEDGER_VERSION).toBe(83);
  expect(upgradeExistingLedger(f.path, options, f.backups, at)).toBeNull();
  const db = openSqliteLedger(f.path, options);
  try { expect(everything(db)).toEqual(before); expect(db.prepare('PRAGMA integrity_check').get()?.integrity_check).toBe('ok'); } finally { db.close(); }
  const restored = join(f.backups, 'restored.db'); await copyFile(upgrade.backupPath, restored); const old = new DatabaseSync(restored);
  try { expect(version(old)).toBe(82); expect(everything(old)).toEqual(before); } finally { old.close(); }
});
it('a reader of a ledger that is not upgraded yet finds no built-in package and keeps working', async () => {
  const f = await v82(); f.db.close(); const store = await f.deps.openStore('read');
  try {
    expect(await store.builtinInstalls('s')).toEqual([]); expect(await store.retainedArtifacts()).toEqual([]); expect(await store.upstream('s', 'skill', 'local', 1)).toBe('clear');
    expect(await store.skillBundle('s', 'local', 1, 'a'.repeat(64))).toBeNull();
  } finally { store.close(); }
  expect((await f.app.inspect('s')).state).toBe('ready');
});
it.each(['CREATE TABLE builtin_package_installs(foreign_data TEXT)', "CREATE TRIGGER builtin_package_installs_no_update BEFORE UPDATE ON skill_definitions BEGIN SELECT RAISE(ABORT,'x'); END"])('leaves a v82 ledger as it was when a foreign object has the name: %s', async sql => {
  const f = await v82(); f.db.exec(sql); const before = { schema: schema(f.db), rows: everything(f.db) }; f.db.close();
  expect(() => upgradeExistingLedger(f.path, options, f.backups, at)).toThrow('ATTEMPT_STORE_VERSION');
  const db = new DatabaseSync(f.path); try { expect(version(db)).toBe(82); expect({ schema: schema(db), rows: everything(db) }).toEqual(before); } finally { db.close(); }
});
it('a receipt cannot be changed, removed or forged', async () => {
  const f = await firstAgents(); roots.push(f.root); await f.trust(); await f.app.install(await f.command('install'));
  const db = new DatabaseSync(f.path);
  try {
    for (const sql of ['DELETE FROM builtin_package_installs', 'UPDATE builtin_package_installs SET record=record']) expect(() => db.exec(sql)).toThrow(/BUILTIN_PACKAGE_APPEND_ONLY/);
    db.exec("INSERT INTO builtin_package_installs SELECT 'other',package_id,version,command_id,record FROM builtin_package_installs");
  } finally { db.close(); }
  const store = await f.deps.openStore('read'); try { await expect(store.builtinInstalls('other')).rejects.toThrow(expect.objectContaining({ code: 'AGENT_CATALOG_CORRUPT' })); } finally { store.close(); }
});
