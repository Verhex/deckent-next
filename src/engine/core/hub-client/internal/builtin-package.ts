import { z } from 'zod';
import { HubError, canonicalHubJson, clientCommandIdSchema, hubDigestSchema, identitySchema, isAiPrincipal, type VerifiedPrincipal } from '#domain/index.js';
import type { AgentStanding } from '#domain/index.js';
import { ed25519KeyId, sha256 } from '#platform/index.js';
import { AgentCatalogApplication, SignerKeyApplication, personaDigest } from '#engine/core/agent-catalog/index.js';
import { authenticate, verifiedPrincipal } from '#engine/core/authentication/index.js';
import { skillContentV2Digest, verifyHubPackage } from '#engine/core/hub/index.js';
import { decodeHubBundle, encodeHubBundle, hubSkillContentOf } from './bundle.js';
import { builtinPackageRevoked, type BuiltinAgentPackage, type CopyFix, type CopyProblem, type FirstPackageState, type PackageMember } from './builtin-record.js';
import { HubClientError, builtinPackageInstallSchema, type BuiltinPackageInstall, type HubBundle, type HubClientDependencies, type HubClientStore } from './contract.js';
import { hubItemCommandId } from './install.js';
import { keptCopyProblem } from './skill-files.js';
import { higherHubVersion, localRevokedKeyIds } from './verification.js';

export interface BuiltinPackageDependencies extends Pick<HubClientDependencies, 'catalog' | 'openStore' | 'artifacts'> {
  readonly product: BuiltinAgentPackage;
  /** The signed package shipped beside this build, or the earlier `version` shipped only to put a kept copy back; null = missing. */
  readonly readPackage: (version?: string) => Promise<Uint8Array | null>;
  /** The class the installation's first registered work kind resolves to; null = it has none. */
  readonly firstWorkClass: () => Promise<string | null>;
  /** The one path of the package store whose permission alone is wrong; null = none, or more than a permission is wrong. */
  readonly copyFix?: () => Promise<CopyFix | null>;
}
const commandSchema = z.strictObject({ scopeId: identitySchema, commandId: clientCommandIdSchema, previewDigest: hubDigestSchema });
const publisherKeyId = (publicKey: string) => ed25519KeyId(Buffer.from(publicKey, 'base64'));

/** The shipped bytes against the product record: its exact digest, key and members, one publisher signature, SKILL.md-only skills and no
 * dependency, delegation or Hub attestation. Used before any card or write and by the release gate. */
export function verifyBuiltinPackage(product: BuiltinAgentPackage, bytes: Uint8Array): HubBundle {
  if (!product.publisher) throw new HubError('HUB_SIGNER_UNTRUSTED');
  const bundle = decodeHubBundle(bytes), { manifest, envelope } = bundle, keyId = publisherKeyId(product.publisher.publicKey);
  if (envelope.payloadDigest !== product.manifestDigest) throw new HubError('HUB_DIGEST_MISMATCH');
  verifyHubPackage(manifest, envelope, bundle.files, { publisher: { keyId, publicKey: product.publisher.publicKey, role: 'publisher', active: true }, reviewers: [] });
  const members = new Set(product.members.map(row => `${row.kind}/${row.id}`));
  if (manifest.packageId !== product.packageId || manifest.version !== product.version || manifest.kind !== 'set' || manifest.dependencies.length || bundle.delegation
    || envelope.signatures.length !== 1 || manifest.items.length !== members.size
    || manifest.items.some(item => !members.has(item.kind === 'skill' ? `skill/${item.skillId}` : `agent/${item.agentId}`)
      || (item.kind === 'skill' ? item.files.length !== 1 : item.parentHint !== null || item.skills.some(ref => ref.packageId !== manifest.packageId || ref.version !== manifest.version
        || !manifest.items.some(own => own.kind === 'skill' && own.skillId === ref.skillId && skillContentV2Digest(hubSkillContentOf(bundle, own)) === ref.digest))))) throw new HubError('HUB_PACKAGE_INVALID');
  return bundle;
}
/** The digest a receipt keeps for this member's signed text. */
function signedText(bundle: HubBundle, kind: 'agent' | 'skill', id: string): string | undefined {
  const item = bundle.manifest.items.find(row => row.kind === 'skill' ? kind === 'skill' && row.skillId === id : kind === 'agent' && row.agentId === id);
  return item?.kind === 'skill' ? skillContentV2Digest(hubSkillContentOf(bundle, item)) : item && personaDigest(item.persona);
}
/** One order for every caller: a withdrawn publisher is said before "installed", and what blocks an install before the person is asked to trust. */
export function builtinPackageState(f: { readonly offered: boolean; readonly verified: boolean; readonly revoked: boolean; readonly installed: boolean; readonly conflicts: number;
  readonly trusted: boolean; readonly upgrade?: boolean }): FirstPackageState['state'] {
  return !f.offered ? 'unavailable' : !f.verified ? 'invalid' : f.revoked ? 'revoked' : f.installed ? 'installed' : f.conflicts ? 'conflict' : !f.trusted ? 'untrusted' : f.upgrade ? 'upgrade' : 'ready';
}

/**
 * SA1 (owner 389): the product's own signed agent package. No Hub source, feed or root is involved. Trust is a person's `import` signer row; the
 * install writes the skills, the ready agents (as candidates), their audit events and one sealed receipt in a single ledger transaction through the
 * catalog's own import and define. A later version goes over an earlier one the same way: every member gets its next revision and a receipt of its own, all or
 * nothing, so no mixed version can be selected; earlier revisions, scorecards and receipts stay, and a Run keeps the revision it was admitted with.
 * One list, the product record's ready members, feeds the card, the conflict check and the write; an agent outside it leaves new selection (the catalog's upstream).
 * A state that stands in the way is returned, never written past; AI principals are refused here as well.
 */
export class BuiltinPackageApplication {
  constructor(private readonly deps: BuiltinPackageDependencies) {}
  private async admit(scopeId: string, credential: unknown, decides: boolean): Promise<VerifiedPrincipal> {
    const principal = await authenticate(this.deps.catalog.verifier, credential, scopeId);
    if (decides && isAiPrincipal(principal)) throw new HubClientError('HUB_AUTHORITY_REFUSED');
    await this.deps.catalog.authorize('inspect', scopeId, principal);
    return principal;
  }
  private empty(scopeId: string, state: 'unavailable' | 'invalid'): FirstPackageState {
    return { schemaVersion: 1, scopeId, state, package: this.identity(), members: [], conflicts: [], previewDigest: null };
  }
  private identity(): FirstPackageState['package'] {
    const { publisher, manifestDigest, packageId, version } = this.deps.product;
    return publisher && manifestDigest ? { id: packageId, version, digest: manifestDigest, publisher: { name: publisher.name, keyId: publisherKeyId(publisher.publicKey) } } : null;
  }
  /** The verified package, or the state that says why there is none. */
  private async offered(scopeId: string): Promise<HubBundle | FirstPackageState> {
    if (!this.deps.product.publisher) return this.empty(scopeId, 'unavailable');
    const bytes = await this.deps.readPackage();
    try { if (bytes) return verifyBuiltinPackage(this.deps.product, bytes); } catch (error) { if (!(error instanceof HubError)) throw error; }
    return this.empty(scopeId, 'invalid');
  }
  /** Reads the kept copy back whole. An unexpected failure is not called damage. */
  private async storedCopy(install: BuiltinPackageInstall): Promise<NonNullable<FirstPackageState['storedCopy']>> {
    try { await this.deps.artifacts.read(install.scopeId, install.bundle); return 'present'; }
    catch (error) { const problem = keptCopyProblem(error); if (problem) return problem; throw error; }
  }
  /** The kept copy of each installed version, newest first. Only the exact bytes a receipt names can take a damaged copy's place. */
  private async copies(newest: readonly BuiltinPackageInstall[], bundle: HubBundle) {
    const found: { install: BuiltinPackageInstall; storedCopy: 'present' | CopyProblem; bytes: Uint8Array | null }[] = [];
    for (const install of newest) {
      const storedCopy = await this.storedCopy(install), own = encodeHubBundle(bundle);
      const shipped = storedCopy !== 'damaged' ? null : sha256(own) === install.bundle.digest ? own : await this.deps.readPackage(install.version);
      found.push({ install, storedCopy, bytes: shipped && sha256(shipped) === install.bundle.digest ? shipped : null });
    }
    return found;
  }
  /** The store refused a repair: the copy it was for stays unused, and the answer says why instead of offering it again. */
  private async repairRefused({ repairDigest: _offered, copies = [], ...view }: FirstPackageState): Promise<FirstPackageState> {
    void _offered; const copyFix = await this.deps.copyFix?.(), now = copies.map(row => row.version === view.repairOf?.version ? { version: row.version, storedCopy: 'unsafe' as const } : row);
    return { ...view, storedCopy: now[0]!.storedCopy, copies: now, ...(copyFix ? { copyFix } : {}), previewDigest: view.state === 'installed' ? null : view.previewDigest };
  }
  private async evaluate(store: HubClientStore, scopeId: string, principal: VerifiedPrincipal, bundle: HubBundle) {
    const { product, catalog } = this.deps, identity = this.identity()!, { keyId } = identity.publisher, conflicts: string[] = [];
    const installs = (await store.builtinInstalls(scopeId)).filter(row => row.packageId === product.packageId);
    const newest = [...installs].sort((a, b) => higherHubVersion(a.version, b.version) ? -1 : 1), current = newest[0];
    const installed = current?.version === product.version && current.manifestDigest === product.manifestDigest ? current : undefined, other = installed ? undefined : current;
    const prior = other && higherHubVersion(product.version, other.version) ? other : undefined;
    const signer = await store.signer(scopeId, keyId), trusted = signer?.state === 'active' && signer.purpose === 'import' && signer.publicKey === product.publisher!.publicKey;
    const gone = [...product.revoked.keyIds, ...await localRevokedKeyIds(this.deps, scopeId)], keyGone = async (id: string) => gone.includes(id) || (await store.signer(scopeId, id))?.state === 'revoked';
    const keyRevoked = await keyGone(keyId);
    const revoked = keyRevoked || builtinPackageRevoked(product.revoked, { keyId, packageId: product.packageId, version: product.version });
    if (signer?.state === 'active' && !trusted) conflicts.push(`signer/${keyId}`);
    if (other && !prior) conflicts.push(`${other.version === product.version ? 'copy' : 'package'}/${other.packageId}@${other.version}`);
    if (prior && prior.publisher.keyId !== keyId) conflicts.push(`publisher/${prior.publisher.keyId}`);
    const known = catalog.workClassIds ? await catalog.workClassIds(scopeId) : [], first = await this.deps.firstWorkClass(), members: PackageMember[] = [];
    // The package's own last revision of a member, whichever version brought it; any other row under the name is the person's.
    const own = (kind: 'agent' | 'skill', id: string) => newest.flatMap(value => value.items).find(value => value.kind === kind && value.id === id);
    const activeIn = (rows: readonly AgentStanding[]) => rows.filter(value => value.standing === 'active').map(value => value.workClass);
    for (const row of product.members) {
      const item = bundle.manifest.items.find(value => value.kind === 'agent' && row.kind === 'agent' && value.agentId === row.id), ready = row.availability === 'ready';
      let workClasses: readonly string[] = [];
      if (ready && item?.kind === 'agent') {
        const bound = installed?.items.find(value => value.kind === 'agent' && value.id === row.id);
        // The signed hints are Core classes; the one that stands for the first work kind follows this installation's own binding. Never a guess for a class it lacks.
        const wanted = item.workClassHints.map(hint => ({ hint, id: hint === product.firstKindHint ? first : hint }));
        workClasses = bound ? (await store.loadAgent(scopeId, bound.id, bound.revision))?.content.workClasses ?? [] : [...new Set(wanted.flatMap(value => value.id ? [value.id] : []))];
        if (!installed) for (const value of wanted) if (!value.id || !known.includes(value.id)) conflicts.push(`work-class/${value.id ?? value.hint}`);
      }
      const before = own(row.kind, row.id);
      let active: readonly string[] = [];
      if (ready && !installed) {
        const now = await (row.kind === 'skill' ? store.loadSkill(scopeId, row.id) : store.loadAgent(scopeId, row.id));
        if (now && !before) conflicts.push(`${row.kind}/${row.id}`);
        else if (prior && before && now?.revision !== before.revision) conflicts.push(`edited-${row.kind}/${row.id}`);
        else if (prior && before && row.kind === 'agent') {
          const standings = await store.standings(scopeId, row.id, before.revision); active = activeIn(standings);
          if (standings.some(value => value.standing === 'retired')) conflicts.push(`retired-agent/${row.id}`);
        }
      }
      const change = !prior || !ready ? undefined : !before ? 'new' as const : before.digest === signedText(bundle, row.kind, row.id) ? 'same' as const : 'changed' as const;
      members.push({ kind: row.kind, id: row.id, version: row.version, purposeKey: row.purposeKey, workClasses, availability: row.availability, ...(change ? { change } : {}), ...(active.length ? { active } : {}) });
    }
    const state = builtinPackageState({ offered: true, verified: true, revoked, installed: installed !== undefined, conflicts: conflicts.length, trusted, upgrade: prior !== undefined });
    const ready = new Set(members.filter(row => row.availability === 'ready').map(row => `${row.kind}/${row.id}`)), outside = [...new Map(installs.flatMap(row => row.items).map(row => [`${row.kind}/${row.id}`, row])).values()].filter(row => !ready.has(`${row.kind}/${row.id}`));
    const left: { id: string; active: readonly string[] }[] = [];
    if (prior || installed) for (const { id, revision } of outside.filter(row => row.kind === 'agent'))
      if ((await store.loadAgent(scopeId, id))?.revision === revision) left.push({ id, active: activeIn(await store.standings(scopeId, id, revision)) });
    const shown = { schemaVersion: 1 as const, scopeId, state, package: identity, members, conflicts: state === 'conflict' ? conflicts : [], ...(state === 'revoked' ? { revokedBy: keyRevoked ? 'key' as const : 'version' as const } : {}), ...(left.length ? { left } : {}),
      ...(other ? { installed: { version: other.version, withdrawn: builtinPackageRevoked(product.revoked, { keyId: other.publisher.keyId, packageId: other.packageId, version: other.version }), kept: outside.filter(row => row.kind === 'skill').map(row => row.id) } } : {}) };
    const by = { issuer: principal.issuer, subject: principal.subject }, digest = (value: unknown) => sha256(canonicalHubJson({ shown: value, principal: by }));
    const copies = await this.copies(newest, bundle), repair = copies.find(row => row.bytes), copyFix = copies.some(row => row.storedCopy === 'unsafe') ? await this.deps.copyFix?.() : null;
    const withdrawn = !repair ? undefined : await keyGone(repair.install.publisher.keyId) ? 'key' as const : builtinPackageRevoked(product.revoked, { keyId: repair.install.publisher.keyId, packageId: repair.install.packageId, version: repair.install.version }) ? 'version' as const : undefined;
    const repairOf = repair && { version: repair.install.version, publisher: repair.install.publisher, ...(withdrawn ? { withdrawn } : {}) }, repairDigest = repair && digest({ repair: repair.install.bundle, repairOf, scopeId });
    const decidable = state === 'untrusted' || state === 'ready' || state === 'upgrade';
    return { view: { ...shown, ...(copies.length ? { storedCopy: copies[0]!.storedCopy, copies: copies.map(row => ({ version: row.install.version, storedCopy: row.storedCopy, ...(row.bytes ? { repairable: true as const } : {}) })) } : {}), ...(copyFix ? { copyFix } : {}),
      ...(repairOf && repairDigest ? { repairDigest, repairOf } : {}), previewDigest: decidable ? digest(shown) : state === 'installed' ? repairDigest ?? null : null } satisfies FirstPackageState,
      downgrade: other !== undefined && higherHubVersion(other.version, product.version), prior, ready, repair: repair?.bytes ?? null };
  }
  async inspect(scopeId: string, credential?: unknown): Promise<FirstPackageState> { return this.read(identitySchema.parse(scopeId), credential, false); }
  private async read(scopeId: string, credential: unknown, decides: boolean): Promise<FirstPackageState> {
    const principal = await this.admit(scopeId, credential, decides), bundle = await this.offered(scopeId);
    if ('state' in bundle) return bundle;
    const store = await this.deps.openStore('read');
    try { return (await this.evaluate(store, scopeId, principal, bundle)).view; } finally { store.close(); }
  }
  /** The person's trust card: the record's key becomes an `import` signer of this scope, nothing else. An existing trust is not written again. */
  async trust(input: unknown, credential?: unknown): Promise<FirstPackageState> {
    const command = commandSchema.parse(input), view = await this.read(command.scopeId, credential, true), { publisher } = this.deps.product;
    if (view.state !== 'untrusted' || !publisher) return view;
    if (view.previewDigest !== command.previewDigest) throw new HubClientError('HUB_INSTALL_CONFLICT');
    await new SignerKeyApplication(this.deps.catalog).add({ schemaVersion: 1, scopeId: command.scopeId, commandId: command.commandId, purpose: 'import', publicKey: publisher.publicKey,
      principal: null, label: publisher.name }, credential);
    return this.read(command.scopeId, credential, true);
  }
  async install(input: unknown, credential?: unknown): Promise<FirstPackageState> {
    const command = commandSchema.parse(input), { scopeId } = command, principal = await this.admit(scopeId, credential, true), bundle = await this.offered(scopeId);
    if ('state' in bundle) return bundle;
    const by = { issuer: principal.issuer, subject: principal.subject }, commandDigest = sha256(canonicalHubJson({ action: 'builtin-install', command, principal: by }));
    const store = await this.deps.openStore('write');
    try {
      return await store.atomic(async () => {
        const { view, downgrade, prior, ready, repair } = await this.evaluate(store, scopeId, principal, bundle), replay = (await store.builtinInstalls(scopeId)).find(row => row.commandId === command.commandId);
        if (replay && replay.commandDigest !== commandDigest) throw new HubClientError('HUB_INSTALL_CONFLICT');
        // A copy's repair is its own decision: it changes no version, so neither a later nor an earlier build is in its way.
        if (repair && !replay && (view.state === 'installed' || view.repairDigest === command.previewDigest)) {
          if (view.repairDigest !== command.previewDigest) throw new HubClientError('HUB_INSTALL_CONFLICT');
          await this.deps.catalog.authorize('import', scopeId, principal);
          // Another file of the store may not be safe: nothing was put back, and the person is told.
          try { await this.deps.artifacts.put(scopeId, repair); }
          catch (error) { if (keptCopyProblem(error) === 'unsafe') return await this.repairRefused(view); throw error; }
          return (await this.evaluate(store, scopeId, principal, bundle)).view;
        }
        if (downgrade) throw new HubClientError('HUB_DOWNGRADE_REFUSED');
        if (view.state !== 'ready' && view.state !== 'upgrade') return view;
        if (view.previewDigest !== command.previewDigest) throw new HubClientError('HUB_INSTALL_CONFLICT');
        await this.write(store, view, bundle, command, commandDigest, principal, ready, prior !== undefined);
        return (await this.evaluate(store, scopeId, principal, bundle)).view;
      });
    } finally { store.close(); }
  }
  /** The caller holds the one transaction. The catalog verifies each skill against the scope's own active `import` row (no borrowed trust anchor). */
  private async write(store: HubClientStore, view: FirstPackageState, bundle: HubBundle, command: z.infer<typeof commandSchema>, commandDigest: string, principal: VerifiedPrincipal, ready: ReadonlySet<string>, upgrade: boolean) {
    const { scopeId } = command, { manifest } = bundle, { catalog: deps, artifacts } = this.deps, source = { ref: `builtin:${manifest.packageId}@${manifest.version}` };
    const catalog = new AgentCatalogApplication({ ...deps, verifier: verifiedPrincipal(principal), openStore: async () => store.borrowCatalog() });
    // Over an earlier version the evaluated revision is the next one's parent; no standing is carried, whatever the new text or skills are: the agent starts as a candidate.
    const base = async (kind: 'agent' | 'skill', id: string) => ({ schemaVersion: 1, scopeId, commandId: hubItemCommandId(command.commandId, kind, `${manifest.packageId}/${id}`),
      expectedRevision: upgrade ? (await (kind === 'skill' ? store.loadSkill(scopeId, id) : store.loadAgent(scopeId, id)))?.revision ?? null : null });
    const items: { kind: 'agent' | 'skill'; id: string; revision: number; digest: string }[] = [];
    for (const item of manifest.items) if (item.kind === 'skill' && ready.has(`skill/${item.skillId}`)) {
      const content = hubSkillContentOf(bundle, item), done = await catalog.importHubSkill({ ...await base('skill', item.skillId), skillId: item.skillId, content, source, pin: skillContentV2Digest(content), signature: item.signature });
      items.push({ kind: 'skill', id: item.skillId, revision: done.item.revision, digest: done.item.contentDigest });
    }
    for (const item of manifest.items) if (item.kind === 'agent' && ready.has(`agent/${item.agentId}`)) {
      const member = view.members.find(row => row.kind === 'agent' && row.id === item.agentId)!;
      const skills = item.skills.map(ref => ({ skillId: ref.skillId, revision: items.find(row => row.kind === 'skill' && row.id === ref.skillId)!.revision, digest: ref.digest }));
      const done = await catalog.defineAgent({ ...await base('agent', item.agentId), agentId: item.agentId, content: { name: item.name, persona: item.persona, workClasses: member.workClasses, skills, parentAgentId: null } }, undefined, { carryStanding: false });
      items.push({ kind: 'agent', id: item.agentId, revision: done.item.revision, digest: done.item.personaDigest });
    }
    await store.saveBuiltinInstall(builtinPackageInstallSchema.parse({ schemaVersion: 1, scopeId, packageId: manifest.packageId, version: manifest.version, manifestDigest: bundle.envelope.payloadDigest,
      publisher: view.package!.publisher, installedBy: { issuer: principal.issuer, subject: principal.subject }, commandId: command.commandId, commandDigest, items,
      waiting: view.members.flatMap(row => row.availability === 'ready' ? [] : [{ agentId: row.id, availability: row.availability }]),
      bundle: await artifacts.put(scopeId, encodeHubBundle(bundle)), atMs: deps.now() }));
  }
}
