import type { DatabaseSync } from 'node:sqlite';
import { hubRevocationFeedSchema, hubRevocationEntrySchema, signerKeySchema, HubError } from '#domain/index.js';
import { AgentCatalogStoreError, FIRST_AGENT_PACKAGE, builtinPackageRevoked, hubFeedKey, hubKeyRevoked, hubInstallSchema, hubSourceSchema, hubRefreshResultSchema, verifyHubRevocationFeed, type CatalogUpstream } from '#engine/index.js';
import { readBuiltinInstalls } from './builtin-installs.js';

/** SA1: a built-in package's rows leave new selections when this release withdraws its key or version (`revoked`), or the scope's own trust row is no longer active.
 * An agent also leaves them when the package's newest installed version no longer holds it ready; the next version that does brings it back as a new revision. */
export function catalogBuiltinUpstream(db: DatabaseSync, open: (value: unknown) => unknown, scopeId: string, kind: 'agent' | 'skill', id: string, revision: number,
  revokedKeyIds: readonly string[] = [], withdrawn = FIRST_AGENT_PACKAGE.revoked): CatalogUpstream {
  const installs = readBuiltinInstalls(db, open, scopeId);
  for (const install of installs) {
    if (!install.items.some(item => item.kind === kind && item.id === id && item.revision === revision)) continue;
    // Receipts are kept in install order and a package never goes back a version, so its last one is the newest.
    if (kind === 'agent' && !installs.filter(row => row.packageId === install.packageId).at(-1)!.items.some(item => item.kind === kind && item.id === id)) return 'withdrawn';
    const { keyId } = install.publisher;
    if (builtinPackageRevoked(withdrawn, { keyId, packageId: install.packageId, version: install.version })) return 'revoked';
    const row = db.prepare('SELECT record FROM skill_signer_keys WHERE scope_id=? AND key_id=?').get(scopeId, keyId), signer = row ? signerKeySchema.parse(open(row.record)) : null;
    if (signer?.scopeId !== scopeId || signer.keyId !== keyId || signer.state !== 'active' || revokedKeyIds.includes(keyId)) return 'withdrawn';
  }
  return 'clear';
}
/** Read-only overlay. Retained catalog bytes and standings never change; frozen Run pins remain readable. `revokedKeyIds`: the scope's local
 * signer revocations; a package key or the stored feed's delegated signing key named there (or in this hub's entries) withdraws the content. */
export function catalogHubUpstream(db: DatabaseSync, open: (value: unknown) => unknown, scopeId: string, kind: 'agent' | 'skill', id: string, revision: number, nowMs: number,
  verifiedKeyIds?: readonly string[], revokedKeyIds: readonly string[] = []): CatalogUpstream {
  const builtin = catalogBuiltinUpstream(db, open, scopeId, kind, id, revision, revokedKeyIds);
  if (builtin !== 'clear') return builtin;
  if (!db.prepare("SELECT name FROM sqlite_master WHERE name='hub_installs'").get()) return 'clear';
  let status: CatalogUpstream = 'clear';
  const entries = (hubId: string, keyId: string) => {
    const row = db.prepare('SELECT record FROM hub_revocation_entries WHERE scope_id=? AND hub_id=? AND kind=? AND id=?').get(scopeId, hubId, 'key', keyId);
    return row ? [hubRevocationEntrySchema.parse((open(row.record) as { entry: unknown }).entry)] : [];
  };
  for (const row of db.prepare('SELECT hub_id,package_id,version,record FROM hub_installs WHERE scope_id=?').iterate(scopeId)) {
    const install = hubInstallSchema.parse(open(row.record));
    if (install.scopeId !== scopeId || install.hubId !== row.hub_id || install.packageId !== row.package_id || install.version !== row.version) throw new AgentCatalogStoreError('AGENT_CATALOG_CORRUPT');
    if (!install.items.some(item => item.kind === kind && item.id === id && item.revision === revision)) continue;
    const refresh = db.prepare("SELECT record FROM hub_client_receipts WHERE scope_id=? AND (CASE WHEN json_valid(record) THEN json_extract(record,'$.value.result.kind') END)='revocations' AND (CASE WHEN json_valid(record) THEN json_extract(record,'$.value.result.hubId') END)=? ORDER BY rowid DESC LIMIT 1").get(scopeId, install.hubId);
    const previous = refresh ? hubRefreshResultSchema.parse((open(refresh.record) as { result: unknown }).result) : null;
    if (previous && previous.hubId !== install.hubId) throw new AgentCatalogStoreError('AGENT_CATALOG_CORRUPT');
    const keyIds = install.signerKeyIds ?? verifiedKeyIds ?? previous?.packages.find(row => row.packageId === install.packageId && row.version === install.version)?.signerKeyIds;
    const targets = [...new Set([install.hubId, install.publisherKeyId, ...keyIds ?? []])].map(id => ({ kind: 'key', id }));
    targets.push({ kind: 'publisher', id: install.packageId.split('/')[0]! }, { kind: 'package-version', id: `${install.packageId}@${install.version}` });
    let yanked = false;
    for (const target of targets) {
      const entryRow = db.prepare('SELECT record FROM hub_revocation_entries WHERE scope_id=? AND hub_id=? AND kind=? AND id=?').get(scopeId, install.hubId, target.kind, target.id);
      if (!entryRow) continue;
      const value = open(entryRow.record) as { scopeId: string; hubId: string; entry: unknown }, entry = hubRevocationEntrySchema.parse(value.entry);
      if (value.scopeId !== scopeId || value.hubId !== install.hubId || entry.kind !== target.kind || entry.id !== target.id) throw new AgentCatalogStoreError('AGENT_CATALOG_CORRUPT');
      if (entry.severity === 'revoke') return 'revoked';
      yanked = true;
    }
    if (!keyIds || !verifiedKeyIds && previous?.verified === false || targets.some(target => target.kind === 'key' && hubKeyRevoked(target.id, [], revokedKeyIds))) { status = 'withdrawn'; continue; }
    const sourceRow = db.prepare('SELECT record FROM hub_sources WHERE scope_id=? AND hub_id=?').get(scopeId, install.hubId);
    const feedRow = db.prepare('SELECT record FROM hub_revocation_snapshots WHERE scope_id=? AND hub_id=? ORDER BY sequence DESC LIMIT 1').get(scopeId, install.hubId);
    if (!sourceRow || !feedRow) { status = 'withdrawn'; continue; }
    const source = hubSourceSchema.parse(open(sourceRow.record)), feed = hubRevocationFeedSchema.parse(open(feedRow.record));
    if (source.scopeId !== scopeId || source.hubId !== install.hubId || feed.hubId !== source.hubId) throw new AgentCatalogStoreError('AGENT_CATALOG_CORRUPT');
    if (source.state !== 'active' || feed.catchup?.complete === false) { status = 'withdrawn'; continue; }
    try {
      // The stored feed's signing key must still be delegated now and unrevoked, by the same rule the client's feed path uses.
      const key = hubFeedKey({ hubId: source.hubId, publicKey: source.publicKey }, feed, nowMs);
      if (key.keyId !== source.hubId && hubKeyRevoked(key.keyId, entries(source.hubId, key.keyId), revokedKeyIds)) { status = 'withdrawn'; continue; }
      verifyHubRevocationFeed(feed, { hubId: source.hubId, key, nowMs, previous: null });
    } catch (error) {
      if (error instanceof HubError && (error.code === 'HUB_FEED_STALE' || error.code === 'HUB_SIGNER_UNTRUSTED')) { status = 'withdrawn'; continue; }
      throw error;
    }
    if (yanked && status !== 'withdrawn') {
      status = previous?.items.some(item => item.kind === kind && item.id === id && item.revision === revision && item.upstream === 'withdrawn') ? 'withdrawn' : 'yanked';
    }
  }
  return status;
}
