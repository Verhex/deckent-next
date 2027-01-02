import { randomUUID } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import { CATALOG_EVOLUTION_PASS_MODES, assertAuthorityWitness, catalogAggregatorFor, configServiceState, evaluateConfigWrite, installationOwnScopes, PolicyAuthorizationError, SignerKeyApplication, type AgentCatalogDependencies, type AuthorityWitness, type ScorecardResult, type ScorecardState } from '#engine/index.js';
import type { SignerKey } from '#domain/index.js';
import { openSqliteCatalogEvolutionStore, configLayersShareTarget, localPrincipalChannel, localPrincipalPeer, withPrivateKeyFile } from '#adapters/index.js';
import { ED25519_PKCS8_BYTES, ed25519Signer, inspectProductDirectory, isCodedError, matchRuntimeBuild, readRunningBuild, serviceManagerRestartCommand, sha256, type BuildIdentity,
  type ConfigLoadOptions, type ProductLayout, type ServiceManagerUnit } from '#platform/index.js';
import { createConfiguredConfigApplication, ownConfigChangeRequest } from '#composition/core/config/index.js';
import { loadConfiguredScopeContext, personWitness } from '#composition/core/scoped-request/index.js';
import { queryFailure } from '#composition/core/query-errors/index.js';
import { catalogDependencies, type ScopeContext } from './application.js';

/** The service facts and the restart the CLI host owns. `describe` throws LOCAL_RUNTIME_UNAVAILABLE when none runs. */
export interface ScorecardServicePort {
  describe(root: string, options: ConfigLoadOptions): Promise<Readonly<{ instanceId: string; processId?: number | undefined; configDigest?: string | undefined; build?: Pick<BuildIdentity, 'sourceTreeSha256'> | undefined }>>;
  manager(pid: number | undefined): Promise<ServiceManagerUnit | null>;
  imageBuildRunning(root: string, options: ConfigLoadOptions): Promise<boolean>;
  restart(root: string, options: ConfigLoadOptions, inspected: string): Promise<unknown>;
}
const MODE = 'catalogEvolution.mode', KEY_FILE = /^([a-f0-9]{64})\.p8$/u, LABEL = 'scorecards';
const passOff = (mode: string) => !(CATALOG_EVOLUTION_PASS_MODES as readonly string[]).includes(mode);
const signersDirectory = (layout: ProductLayout) => inspectProductDirectory(layout, 'signers').catch((error: unknown) => { if (isCodedError(error, 'MANAGED_FILE_MISSING')) return null; throw error; });

const LIVE = { length: ED25519_PKCS8_BYTES, generate: () => { throw new Error('read-only'); } };
/** The key file as signing would take it: the local-key custody rules, and the key it holds is the one its row names. Reads only. */
const usableKey = async (directory: string | null, keyId: string) => directory !== null
  && await withPrivateKeyFile(directory, `${keyId}.p8`, false, material => ed25519Signer(material).keyId, LIVE).then(held => held === keyId, () => false);

/**
 * Key files no ledger row of this installation's scopes names and no revocation lists: an enrol that stopped between the file and its row, a scope taken
 * out of the policy, or a restored ledger. A file says nothing about its scope or identity, so none is ever used, changed or deleted. Only that there are
 * such files is told, never which: one may be of a scope this person may not read.
 */
async function hasUnregisteredKeys(context: ScopeContext, deps: AgentCatalogDependencies): Promise<boolean> {
  const directory = await signersDirectory(context.layout);
  const files = directory ? (await readdir(directory)).flatMap(name => KEY_FILE.exec(name)?.[1] ?? []).sort() : [];
  if (!files.length) return false;
  const revoked = new Set((await deps.revocations?.list().catch(() => []) ?? []).map(row => row.keyId)), store = await deps.openStore('read');
  const scopes = installationOwnScopes(context.document, [(context.config['terminal'] as { scopeId?: string } | undefined)?.scopeId, context.principal.scopeIds, context.config.reconciliationRuntime?.scopeIds ?? []].flat()
    .filter((scope): scope is string => !!scope));
  try {
    for (const keyId of files) {
      if (revoked.has(keyId)) continue;
      let named = false;
      for (const scope of scopes) if (await store.signer(scope, keyId)) { named = true; break; }
      if (!named) return true;
    }
  } finally { store.close(); }
  return false;
}

async function signerOf(context: ScopeContext, deps: AgentCatalogDependencies, scopeId: string): Promise<ScorecardState['signer'] & { revision: number }> {
  const aggregator = catalogAggregatorFor(context.principal, scopeId), principal = { issuer: aggregator.issuer, subject: aggregator.subject };
  const listed = await new SignerKeyApplication(deps).list({ schemaVersion: 1, scopeId });
  const rows = (listed.items as readonly SignerKey[]).filter(row => row.purpose === 'action' && row.boundPrincipal?.issuer === principal.issuer && row.boundPrincipal.subject === principal.subject);
  // A restored ledger may show a revoked key as active until the next service start: the revocation log decides, as it does when signing.
  const logged = listed.log === 'ok' ? new Set((await deps.revocations?.list() ?? []).filter(row => row.scopeId === scopeId).map(row => row.keyId)) : new Set<string>();
  const active = rows.find(row => row.state === 'active' && !logged.has(row.keyId)), known = active ?? rows[0];
  const held = active !== undefined && active.custody === 'host' && await usableKey(await signersDirectory(context.layout), active.keyId);
  return { principal, keyId: known?.keyId ?? null, revision: rows.length, state: listed.log === 'broken' ? 'log-broken' : active ? held ? 'active' : 'file-missing' : known ? 'revoked' : 'none' };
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

interface Reading { readonly context: ScopeContext; readonly deps: AgentCatalogDependencies; readonly state: ScorecardState; readonly digest: string | null; readonly instanceId: string | null; readonly request: Awaited<ReturnType<typeof requestOf>> }
const REQUESTS = 'agents-setup:', requestPrefix = (digest: string | null) => `${REQUESTS}${(digest ?? 'absent').slice(0, 32)}:`;
/** The newest request of this setup. One for other settings than the present ones cannot go on, but its refusal is still told. */
async function requestOf(context: ScopeContext, scopeId: string, digest: string | null) {
  const found = await ownConfigChangeRequest(context, scopeId, MODE, REQUESTS);
  return found && (found.state === 'refused' || found.commandId.startsWith(requestPrefix(digest))) ? found : null;
}
// Preserve catalog inspection and the pass digest check. No job, output, position or count is returned.
async function hasPass(context: ScopeContext, deps: AgentCatalogDependencies, scopeId: string) {
  await deps.authorize('inspect', scopeId, context.principal);
  const store = openSqliteCatalogEvolutionStore(await context.path(), context.config.storage.sqlite, 'read');
  try { return (await store.lastPass(scopeId)) !== null; } finally { store.close(); }
}
/** Reads only, for `--status` too: no write context is opened, no key, identity, membership, database or migration is made. */
async function read(root: string, scopeId: string, given: ConfigLoadOptions, port: ScorecardServicePort): Promise<Reading> {
  const options = { ...given, heal: false, force: true }, context = await loadConfiguredScopeContext(root, scopeId, options, 'read'), deps = catalogDependencies(context);
  // One file for both layers is written as the installation layer, under that layer's own rule.
  const layer = await configLayersShareTarget(root, options) ? 'global' as const : 'project' as const;
  const { revision, ...signer } = await signerOf(context, deps, scopeId), { digest, effective } = await createConfiguredConfigApplication(root, options).inspectValue({ keyPath: MODE, layer }), mode = effective as ScorecardState['mode'];
  const enrol = await deps.authorizeSigner!('enrol', scopeId, context.principal).then(() => true, (error: unknown) => { if (error instanceof PolicyAuthorizationError) return false; throw error; });
  const modeNeeded = passOff(mode), permission = { enrol, mode: modeDecision(context, scopeId, layer) };
  const request = modeNeeded && permission.mode === 'require-approval' ? await requestOf(context, scopeId, digest) : null;
  // The scopes the service's own loop runs the pass for (prepareConfiguredReconciliationRuntime), whatever this person may read.
  const reached = context.config.reconciliationRuntime?.scopeIds ?? installationOwnScopes(context.document, []), scopes: { scopeId: string; signing: boolean }[] = [];
  let hiddenScopes = 0;
  for (const id of reached) {
    const ready = id === scopeId ? signer.state === 'active' : await loadConfiguredScopeContext(root, id, options, 'read').then(async other => (await signerOf(other, catalogDependencies(other), id)).state === 'active').catch(() => null);
    if (ready === null) hiddenScopes++; else scopes.push({ scopeId: id, signing: ready });
  }
  const { instanceId, ...service } = await serviceOf(root, options, port), keyNeeded = signer.state === 'none' || signer.state === 'revoked';
  // A running service with other settings than the saved ones may work in a wider mode: it gets a key only once it has the saved ones.
  const restarts = service.state === 'ready' && !service.current, keyWaits = keyNeeded && service.state !== 'stopped' && !service.current && !restarts;
  // Nothing this setup does can record a scope the service passes over: said before any effect, whatever else is in place.
  const status = !reached.includes(scopeId) ? 'scope-not-watched' : signer.state === 'file-missing' || signer.state === 'log-broken' || (keyNeeded && !enrol) || (modeNeeded && permission.mode === 'deny') ? 'blocked'
    : (keyNeeded && !keyWaits) || modeNeeded || restarts ? 'needed' : service.state === 'stopped' ? 'service-stopped' : !service.current ? 'service-pending'
      : await hasPass(context, deps, scopeId) ? 'recording' : 'waiting-first-result';
  const shown = { schemaVersion: 1 as const, scopeId, status, signer, keyWaits, unregisteredKeys: await hasUnregisteredKeys(context, deps), mode, layer, permission, approval: request && { approvalId: request.approvalId, state: request.state },
    scopes, hiddenScopes, service } as const;
  return { context, deps, digest, instanceId, request, state: { ...shown, previewDigest: sha256(JSON.stringify({ ...shown, revision, digest, instanceId })) } };
}
/** What the package cards will need, asked before them: adding the publisher's key and installing skills and agents. Reads the policy only. */
export async function inspectConfiguredAgentSetupRights(root: string, scopeId: string, options: ConfigLoadOptions = {}): Promise<{ readonly trust: boolean; readonly install: boolean }> {
  try {
    const context = await loadConfiguredScopeContext(root, scopeId, { ...options, heal: false }, 'read'), deps = catalogDependencies(context);
    const may = (asked: Promise<unknown>) => asked.then(() => true, (error: unknown) => { if (error instanceof PolicyAuthorizationError) return false; throw error; });
    return { trust: await may(deps.authorizeSigner!('add', scopeId, context.principal)), install: await may(deps.authorize('import', scopeId, context.principal)) && await may(deps.authorize('define', scopeId, context.principal)) };
  } catch (error) { throw queryFailure(error); }
}
/** The policy's answer for the one setting, from the context already read. */
function modeDecision(context: ScopeContext, scopeId: string, layer: 'project' | 'global'): ScorecardState['permission']['mode'] {
  try { return evaluateConfigWrite(context.document, context.principal, { principal: context.principal, scopeId, commandId: 'agents-setup', keyPath: MODE, value: 'shadow', layer }).decision; }
  catch (error) { if (isCodedError(error, 'POLICY_DENIED')) return 'deny'; throw error; }
}

/**
 * `deckent agents setup`, scorecards: one person's card over up to three durable effects, in order: the shadow mode, the service restart, the
 * aggregator's signing key. The key is last, and only for a service that is stopped or has the saved settings, so it never serves a wider mode than the
 * card shows. They are not one transaction: each is done only while its own state still lacks it, so a run after an interruption does the rest. A mode
 * already on is left on. The card's preview is compared before the first effect; the settings are then bound by digest.
 */
export const configuredScorecards = (port: ScorecardServicePort, witness?: AuthorityWitness) => Object.freeze({
  async inspect(root: string, scopeId: string, options: ConfigLoadOptions): Promise<ScorecardState> { try { return (await read(root, scopeId, options, port)).state; } catch (error) { throw queryFailure(error); } },
  async apply(root: string, input: Readonly<{ scopeId: string; commandId: string; previewDigest: string }>, options: ConfigLoadOptions): Promise<ScorecardResult> {
    const person = witness ?? personWitness(root, options), { scopeId } = input, did = { key: false, mode: false, restart: false };
    const settle = async (outcome: ScorecardResult['outcome'], more: Pick<ScorecardResult, 'approvalId' | 'failure'> = {}): Promise<ScorecardResult> =>
      ({ outcome, did, ...more, state: (await read(root, scopeId, options, port)).state });
    try {
      await assertAuthorityWitness('agents.setup', localPrincipalChannel() ?? (localPrincipalPeer() ? 'mcp' : undefined), person);
      const { context, state, digest, instanceId, request } = await read(root, scopeId, options, port);
      if (state.previewDigest !== input.previewDigest) return { outcome: 'changed', did, state };
      if (state.status !== 'needed') return { outcome: 'applied', did, state };
      try {
        if (passOff(state.mode)) {
          // An open or allowed request goes on under its own command; a refused, expired or already used one is final for its command, and this person's Yes, given on a card that says so, asks anew.
          const commandId = request && (request.state === 'pending' || request.state === 'allowed') ? request.commandId : `${requestPrefix(digest)}${randomUUID()}`;
          const written = await createConfiguredConfigApplication(root, options, undefined, person).submit('set', { keyPath: MODE, value: 'shadow', layer: state.layer, principal: context.principal, scopeId, commandId, expect: digest });
          if (written.status === 'approval-pending') return await settle('approval-pending', { approvalId: written.approval.approvalId });
          did.mode = true;
        }
        let service = await serviceOf(root, options, port);
        // Only the instance the card showed is restarted; a stopped one is not started, a managed or other one keeps its own command.
        if (service.state === 'ready' && !service.current && service.instanceId === instanceId) { await port.restart(root, options, service.instanceId!); did.restart = true; service = await serviceOf(root, options, port); }
        // The shown instance had the saved settings before this run changed them: its mode is the one on the card, never a wider one.
        const known = service.state === 'stopped' || service.current || (state.service.current && service.instanceId === instanceId);
        if (known && (state.signer.state === 'none' || state.signer.state === 'revoked')) {
          const writing = await loadConfiguredScopeContext(root, scopeId, { ...options, heal: false, force: true }, 'write'), signers = new SignerKeyApplication(catalogDependencies(writing));
          // A mode changed by someone else since the card is another card's question.
          if (writing.config.catalogEvolution.mode !== (passOff(state.mode) ? 'shadow' : state.mode)) return await settle('changed');
          await signers.replay(scopeId); // a revocation a restored ledger lacks is put back first, as at service start
          await signers.enrol({ schemaVersion: 1, scopeId, commandId: input.commandId, principal: state.signer.principal, label: LABEL });
          did.key = true;
        }
      } catch (error) {
        if (isCodedError(error, 'CONFIG_CONCURRENT_REVISION_HOLD') || isCodedError(error, 'CONFIG_APPROVAL_STALE') || isCodedError(error, 'CONFIG_APPROVAL_USED')) return await settle('changed');
        return await settle('failed', { failure: queryFailure(error) });
      }
      return await settle('applied');
    } catch (error) { throw queryFailure(error); }
  },
});
