import { lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { CATALOG_EVOLUTION_PASS_MODES, assertAuthorityWitness, catalogAggregatorFor, configServiceState, installationOwnScopes, PolicyAuthorizationError, SignerKeyApplication, type AgentCatalogDependencies, type AuthorityWitness } from '#engine/index.js';
import type { SignerKey } from '#domain/index.js';
import { localPrincipalChannel, localPrincipalPeer, withPrivateKeyFile } from '#adapters/index.js';
import { ED25519_PKCS8_BYTES, ed25519Signer, inspectProductDirectory, isCodedError, matchRuntimeBuild, readRunningBuild, serviceManagerRestartCommand, sha256, type BuildIdentity,
  type ConfigLoadOptions, type ProductLayout, type ServiceManagerUnit } from '#platform/index.js';
import type { ScorecardPort, ScorecardResult, ScorecardState } from '#surfaces/index.js';
import { createConfiguredConfigApplication } from '#composition/core/config/index.js';
import { loadConfiguredScopeContext, personWitness } from '#composition/core/scoped-request/index.js';
import { queryFailure } from '#composition/core/query-errors/index.js';
import { catalogDependencies, type ScopeContext } from './application.js';
import { inspectConfiguredCatalogAggregator } from './drafts.js';
import { inspectConfiguredAgentStats } from './stats.js';

/** The service facts and the restart the CLI host owns. `describe` throws LOCAL_RUNTIME_UNAVAILABLE when none runs. */
export interface ScorecardServicePort {
  describe(root: string, options: ConfigLoadOptions): Promise<Readonly<{ instanceId: string; processId?: number | undefined; configDigest?: string | undefined; build?: Pick<BuildIdentity, 'sourceTreeSha256'> | undefined }>>;
  manager(pid: number | undefined): Promise<ServiceManagerUnit | null>;
  imageBuildRunning(root: string, options: ConfigLoadOptions): Promise<boolean>;
  restart(root: string, options: ConfigLoadOptions, inspected: string): Promise<unknown>;
}
const MODE = 'catalogEvolution.mode', KEY_FILE = /^([a-f0-9]{64})\.p8$/u, IN_FLIGHT_MS = 5000, LABEL = 'scorecards';
const passOff = (mode: string) => !(CATALOG_EVOLUTION_PASS_MODES as readonly string[]).includes(mode);
const signersDirectory = (layout: ProductLayout) => inspectProductDirectory(layout, 'signers').catch((error: unknown) => { if (isCodedError(error, 'MANAGED_FILE_MISSING')) return null; throw error; });

/**
 * A key file is written before its ledger row, so a stop between the two leaves a file no row names. The next enrol uses that file instead of
 * making a second key, only when no scope of this installation has (or had) a row for it and no revocation names it. A file that is not a whole
 * key is left where it is; nothing is deleted. A young file may belong to an enrol running now: it is read again once that has had time to end.
 */
async function unregisteredKey(context: ScopeContext, deps: AgentCatalogDependencies) {
  const directory = await signersDirectory(context.layout);
  if (!directory) return null;
  const revoked = new Set((await deps.revocations?.list() ?? []).map(row => row.keyId)), scopes = installationOwnScopes(context.document, [(context.config['terminal'] as { scopeId?: string } | undefined)?.scopeId, ...(context.config.reconciliationRuntime?.scopeIds ?? [])]
    .filter((scope): scope is string => !!scope));
  for (const name of await readdir(directory)) {
    const keyId = KEY_FILE.exec(name)?.[1];
    if (!keyId || revoked.has(keyId)) continue;
    const named = async () => {
      const store = await deps.openStore('read');
      try { for (const scope of scopes) if (await store.signer(scope, keyId)) return true; return false; } finally { store.close(); }
    };
    if (await named()) continue;
    const age = Date.now() - (await lstat(join(directory, name))).mtimeMs;
    if (age < IN_FLIGHT_MS) { await delay(IN_FLIGHT_MS - Math.max(0, age)); if (await named()) continue; }
    const key = await withPrivateKeyFile(directory, name, false, material => { const signer = ed25519Signer(material); return { keyId: signer.keyId, publicKey: Buffer.from(signer.spki).toString('base64') }; },
      { length: ED25519_PKCS8_BYTES, generate: () => { throw new Error('read-only'); } }).catch(() => null);
    if (key?.keyId === keyId) return key;
  }
  return null;
}

async function signerOf(context: ScopeContext, deps: AgentCatalogDependencies, scopeId: string): Promise<ScorecardState['signer'] & { revision: number }> {
  const aggregator = catalogAggregatorFor(context.principal, scopeId), principal = { issuer: aggregator.issuer, subject: aggregator.subject };
  const listed = await new SignerKeyApplication(deps).list({ schemaVersion: 1, scopeId });
  const rows = (listed.items as readonly SignerKey[]).filter(row => row.purpose === 'action' && row.boundPrincipal?.issuer === principal.issuer && row.boundPrincipal.subject === principal.subject);
  // A restored ledger may show a revoked key as active until the next service start: the revocation log decides, as it does when signing.
  const logged = listed.log === 'ok' ? new Set((await deps.revocations?.list() ?? []).filter(row => row.scopeId === scopeId).map(row => row.keyId)) : new Set<string>();
  const active = rows.find(row => row.state === 'active' && !logged.has(row.keyId)), known = active ?? rows[0], directory = active ? await signersDirectory(context.layout) : null;
  const held = active && directory ? await lstat(join(directory, `${active.keyId}.p8`)).then(info => info.isFile(), () => false) : false;
  return { principal, keyId: known?.keyId ?? null, revision: rows.length,
    state: listed.log === 'broken' ? 'log-broken' : active ? active.custody === 'host' && held ? 'active' : 'file-missing' : known ? 'revoked' : 'none' };
}

async function serviceOf(root: string, options: ConfigLoadOptions, port: ScorecardServicePort): Promise<ScorecardState['service'] & { instanceId: string | null }> {
  let found: Awaited<ReturnType<ScorecardServicePort['describe']>>;
  try { found = await port.describe(root, options); }
  catch (error) { return { state: isCodedError(error, 'LOCAL_RUNTIME_UNAVAILABLE') ? 'stopped' : 'unknown', current: false, command: null, instanceId: null }; }
  const current = await configServiceState(root, options, async () => found) === 'current', base = { current, command: null, instanceId: found.instanceId };
  let manager: ServiceManagerUnit | null;
  try { manager = await port.manager(found.processId); } catch { return { ...base, state: 'unknown' }; }
  if (manager) return { ...base, state: 'managed', command: serviceManagerRestartCommand(manager) };
  if (matchRuntimeBuild(readRunningBuild(), found.build) !== 'same') return { ...base, state: 'other-build' };
  return { ...base, state: await port.imageBuildRunning(root, options) ? 'image-build' : 'ready' };
}

interface Reading { readonly context: ScopeContext; readonly deps: AgentCatalogDependencies; readonly state: ScorecardState; readonly digest: string | null; readonly instanceId: string | null }
/** Reads only: no key, database or migration is made. */
async function read(root: string, scopeId: string, options: ConfigLoadOptions, port: ScorecardServicePort, access: 'read' | 'write' = 'read'): Promise<Reading> {
  const context = await loadConfiguredScopeContext(root, scopeId, { ...options, heal: false, force: true }, access), deps = catalogDependencies(context), app = createConfiguredConfigApplication(root, options);
  const { revision, ...signer } = await signerOf(context, deps, scopeId), { digest, effective } = await app.inspectValue({ keyPath: MODE, layer: 'project' }), mode = effective as ScorecardState['mode'];
  const enrol = await deps.authorizeSigner!('enrol', scopeId, context.principal).then(() => true, (error: unknown) => { if (error instanceof PolicyAuthorizationError) return false; throw error; });
  const decision = (await app.permissions({ principal: context.principal, scopeId, keys: [MODE], layers: ['project'] }))?.[0]?.decision;
  // The scopes the service's own loop runs the pass for (prepareConfiguredReconciliationRuntime), whatever this person may read.
  const reached = context.config.reconciliationRuntime?.scopeIds ?? installationOwnScopes(context.document, []), scopes: { scopeId: string; signing: boolean }[] = [];
  let hiddenScopes = 0;
  for (const id of reached) {
    const ready = id === scopeId ? signer.state === 'active' : await inspectConfiguredCatalogAggregator(root, id, options).then(row => row.ready, () => null);
    if (ready === null) hiddenScopes++; else scopes.push({ scopeId: id, signing: ready });
  }
  const { instanceId, ...service } = await serviceOf(root, options, port), permission = { enrol, mode: decision === 'allow' || decision === 'require-approval' ? decision : decision === undefined ? 'allow' as const : 'deny' as const };
  const keyNeeded = signer.state === 'none' || signer.state === 'revoked', modeNeeded = passOff(mode);
  const status = signer.state === 'file-missing' || signer.state === 'log-broken' || (keyNeeded && !enrol) || (modeNeeded && permission.mode === 'deny') ? 'blocked'
    : keyNeeded || modeNeeded || (service.state === 'ready' && !service.current) ? 'needed' : service.state === 'stopped' ? 'service-stopped' : !service.current ? 'service-pending'
      : (await inspectConfiguredAgentStats(root, { schemaVersion: 1, scopeId, limit: 1 }, options)).lastPass ? 'recording' : 'waiting-first-result';
  const shown = { schemaVersion: 1 as const, scopeId, status, signer, mode, permission, scopes, hiddenScopes, service } as const;
  return { context, deps, digest, instanceId, state: { ...shown, previewDigest: sha256(JSON.stringify({ ...shown, revision, digest, instanceId })) } };
}

/**
 * `deckent agents setup`, scorecards: one person's card over up to three durable effects, in order: the aggregator's signing key, the shadow mode, the
 * service restart. They are not one transaction: each is done only while its own state still lacks it, so a run after an interruption does the rest and
 * never makes a second key. A mode already on is left on. The card's preview is compared before the first effect; the settings are then bound by digest.
 */
export const configuredScorecards = (port: ScorecardServicePort, witness?: AuthorityWitness): ScorecardPort => Object.freeze({
  async inspect(root: string, scopeId: string, options: ConfigLoadOptions) { try { return (await read(root, scopeId, options, port)).state; } catch (error) { throw queryFailure(error); } },
  async apply(root: string, input: Readonly<{ scopeId: string; commandId: string; previewDigest: string }>, options: ConfigLoadOptions): Promise<ScorecardResult> {
    const person = witness ?? personWitness(root, options), { scopeId } = input, did = { key: false, mode: false, restart: false };
    const settle = async (outcome: ScorecardResult['outcome'], more: Pick<ScorecardResult, 'approvalId' | 'failure'> = {}): Promise<ScorecardResult> =>
      ({ outcome, did, ...more, state: (await read(root, scopeId, options, port)).state });
    try {
      await assertAuthorityWitness('agents.setup', localPrincipalChannel() ?? (localPrincipalPeer() ? 'mcp' : undefined), person);
      const { context, deps, state, digest, instanceId } = await read(root, scopeId, options, port, 'write');
      if (state.previewDigest !== input.previewDigest) return { outcome: 'changed', did, state };
      if (state.status !== 'needed') return { outcome: 'applied', did, state };
      const app = createConfiguredConfigApplication(root, options, undefined, person), modeNeeded = passOff(state.mode);
      // The command is the one of this exact document: once an organization's approval allows it, the next run applies it instead of asking again.
      const change = { keyPath: MODE, value: 'shadow', layer: 'project' as const, principal: context.principal, scopeId, commandId: `agents-setup:${(digest ?? 'absent').slice(0, 32)}`, expect: digest };
      if (modeNeeded) await app.preview('set', change); // a refused setting leaves no key behind
      if (state.signer.state !== 'active') {
        const custody = deps.custody!, signers = new SignerKeyApplication({ ...deps, custody: { ...custody, create: async () => await unregisteredKey(context, deps) ?? custody.create() } });
        await signers.replay(scopeId); // a revocation a restored ledger lacks is put back first, as at service start
        await signers.enrol({ schemaVersion: 1, scopeId, commandId: input.commandId, principal: state.signer.principal, label: LABEL });
        did.key = true;
      }
      try {
        if (modeNeeded) {
          const written = await app.submit('set', change);
          if (written.status === 'approval-pending') return await settle('approval-pending', { approvalId: written.approval.approvalId });
          did.mode = true;
        }
        const service = await serviceOf(root, options, port);
        // Only the instance the card showed is restarted; a stopped one is not started, a managed or other one keeps its own command.
        if (service.state === 'ready' && !service.current && service.instanceId === instanceId) { await port.restart(root, options, service.instanceId!); did.restart = true; }
      } catch (error) {
        if (isCodedError(error, 'CONFIG_CONCURRENT_REVISION_HOLD') || isCodedError(error, 'CONFIG_APPROVAL_STALE')) return await settle('changed');
        return await settle('failed', { failure: queryFailure(error) });
      }
      return await settle('applied');
    } catch (error) { throw queryFailure(error); }
  },
});
