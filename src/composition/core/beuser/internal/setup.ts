import { contextPolicySource } from '#composition/core/policy/index.js';
import { isDeepStrictEqual } from 'node:util';
import { mkdir, readFile, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import personas from '../../../../../assets/beuser/personas.json' with { type: 'json' };
import calibration from '../../../../../assets/beuser/calibration/manifest.json' with { type: 'json' };
import controllerData from '../../../../../assets/beuser/controller.json' with { type: 'json' };
import { executionRegistrySchema } from '#domain/index.js';
import { inspectPackagedBeuserJourney, readInstallationProfileFile, readBeuserCandidate, readMeasuredBeuserRecord, openSqliteModelActivationReader, canonicalRealmPath, measureInstalledPackage, BEUSER_REALM_RECIPE } from '#adapters/index.js';
import { configuredInvocationProfiles, inspectRoleModelsInScope, roleModelInvocationReference, BEUSER_LIMITS_REGISTRY, BEUSER_ARRANGE_REGISTRY, beuserPersonaDigest, PoolControlPolicyAuthorization, assertPoolControlAllowed } from '#engine/index.js';
import { beuserDigest } from '#capabilities/index.js';
import { assertGlobalConfigEnvironment, bindGlobalFolder, globalFolderIdentity, globalWriterOptions, CONFIG_FIELDS, ErrorRegistry, loadConfig, sha256, type ConfigLoadOptions } from '#platform/index.js';
import { configPersonWitness, createConfiguredConfigApplication, projectSettingCommand, snapshotConfiguredConfig } from '#composition/core/config/index.js';
import { loadConfiguredScopeContext } from '#composition/core/scoped-request/index.js';
import { installConfiguredExecutionPool } from '#composition/core/installation/index.js';
import { applyConfiguredPoolCapacity, inspectConfiguredPoolCapacity } from '#composition/core/runs/index.js';
import { beuserJourneyProfileSchema, pinBeuserProfile, beuserProfileLimits } from '#composition/core/supervisors/index.js';
import { withConfiguredBeuserWalkCustody } from './custody.js';

/** This package's own build: the default candidate of `deckent beuser walk` (owner S9). A source checkout has no staged manifest and is refused. */
export const BEUSER_PACKAGE_ROOT = fileURLToPath(new URL('../../../../../', import.meta.url));
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export interface BeuserSetupInput { readonly scopeId: string; readonly profile: string; readonly apply: boolean; readonly expect?: string }
/** One-command walk (owner S9): the controller is a private Deckent installation at `<global state root>/beuser-controller`; its person connects models there. */
interface BeuserWalkSetupInput { readonly journey: string; readonly candidate?: string | undefined; readonly scopeId?: string | undefined;
  readonly walkers?: readonly { readonly channelId: string; readonly modelId: string }[] | undefined;
  readonly evaluator?: { readonly channelId: string; readonly modelId: string } | undefined; readonly apply: boolean; readonly expect?: string | undefined }
/** Person-selected, bounded execution data. ConfigApplication remains the only config writer; no model or policy grants are created here. */
export async function setupConfiguredBeuser(root: string, input: BeuserSetupInput | BeuserWalkSetupInput, options: ConfigLoadOptions = {}) {
  await configPersonWitness()('beuser setup');
  if ('journey' in input) return walkSetup(input, options);
  return install(root, input, options, c => readInstallationProfileFile(input.profile, c.config.inspection.policyMaxBytes), false);
}

type Scope = Awaited<ReturnType<typeof loadConfiguredScopeContext>>;
type Journey = { journeyId: string; limitsProfile: string; branches: { id: string; personaIds: string[]; goal: Record<string, string> }[];
  rubric: { digest: string; parameters: { branches: { id: string; initialStates: string[]; probeSet: string }[]; probeSets: { id: string; probes: unknown[] }[] } } };
const invalid = () => ErrorRegistry.createError('BEUSER_INPUT_INVALID'), mismatch = () => ErrorRegistry.createError('BEUSER_CANDIDATE_MISMATCH');
async function modelSources<T>(c: Scope, work: (sources: Parameters<typeof inspectRoleModelsInScope>[0]) => Promise<T>) {
  const reader = await openSqliteModelActivationReader(await c.path(), { busyTimeoutMs: c.config.storage.sqlite.busyTimeoutMs });
  try { return await work({ modelRoles: c.config['model_roles'], providerCatalog: c.config['provider_catalog'], activation: (scopeId, reference) => reader.loadRecord(scopeId, reference) }); }
  finally { reader.close(); }
}

/** Steps: controller → connected models (none: the next step, nothing staged) → the person's model choice → profile from installed references and the measured candidate → setup. */
async function walkSetup(input: BeuserWalkSetupInput, options: ConfigLoadOptions) {
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/u.test(input.journey)) throw invalid();
  const journey = await readFile(join(BEUSER_PACKAGE_ROOT, 'assets', 'beuser', 'journeys', `${input.journey}.json`), 'utf8').then(text => JSON.parse(text) as Journey, () => { throw invalid(); });
  const assetInspection = await inspectPackagedBeuserJourney(journey);
  options = await globalWriterOptions(options); // the controller stays in the folder selected here, before its cards
  const { root: state, check } = await bindGlobalFolder(options);
  const root = join(state, controllerData.folder); await mkdir(root, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'EEXIST') throw error; });
  await check();
  const configured = (await loadConfig(root, { ...options, heal: false }) as { terminal?: { scopeId?: unknown } }).terminal?.scopeId;
  const scopeId = input.scopeId ?? (typeof configured === 'string' ? configured : null), controller = { root, scopeId };
  if (!scopeId) return { status: 'model-required', controller, models: [], assetInspection };
  const c = await loadConfiguredScopeContext(root, scopeId, { ...options, heal: false }, 'write');
  await withConfiguredBeuserWalkCustody(root, scopeId, options, async () => undefined);
  const models = await modelSources(c, async sources => {
    const rows = (await inspectRoleModelsInScope(sources, 'beuser-walker', scopeId, Date.now())).models;
    const profiles = configuredInvocationProfiles(c.config);
    const available = rows.filter(row => row.active && roleModelInvocationReference(sources, { profiles: configuredInvocationProfiles(c.config) }, scopeId, row));
    const suggestions = new Set<string>(), seeds = await readdir(join(BEUSER_PACKAGE_ROOT, 'assets', 'model-catalog'));
    for (const channelId of new Set(available.map(row => row.channelId))) {
      const catalog = seeds.includes(`${channelId}.json`)
        ? await readInstallationProfileFile(join(BEUSER_PACKAGE_ROOT, 'assets', 'model-catalog', `${channelId}.json`), c.config.inspection.policyMaxBytes) as { schemaVersion: number; recommendedActivations?: { channelId: string; modelIds: string[] }[] } : null;
      const preferred = catalog?.schemaVersion === 3 ? catalog.recommendedActivations?.find(row => row.channelId === channelId)?.modelIds : [];
      const modelId = preferred?.find(id => available.some(row => row.channelId === channelId && row.modelId === id))
        ?? available.find(row => row.channelId === channelId)!.modelId;
      suggestions.add(JSON.stringify([channelId, modelId]));
    }
    return available.map(({ channelId, modelId }) => {
      const reference = roleModelInvocationReference(sources, { profiles: configuredInvocationProfiles(c.config) }, scopeId, { channelId, modelId });
      const profile = profiles.find(row => row.scopeId === scopeId && isDeepStrictEqual(row.reference, reference, { skipPrototype: true }));
      return { channelId, modelId, recommended: suggestions.has(JSON.stringify([channelId, modelId])), subscription: !!profile && profile.schemaVersion !== 1 && profile.billingAxis === 'subscription' };
    });
  });
  const ceiling = Math.min(controllerData.pool.executionSlots, controllerData.pool.inFlightSlots);
  const walkers = input.walkers, evaluator = input.evaluator;
  if (!models.length || !walkers || !evaluator) return { status: models.length ? 'choose-model' : 'model-required', controller, models, ceiling, assetInspection };
  if (!walkers.length || walkers.length > ceiling || new Set(walkers.map(row => JSON.stringify([row.channelId, row.modelId]))).size !== walkers.length) throw invalid();
  if ([...walkers, evaluator].some(choice => !models.some(row => row.channelId === choice.channelId && row.modelId === choice.modelId))) throw ErrorRegistry.createError('BEUSER_MODEL_UNAVAILABLE');
  const candidateRoot = await canonicalRealmPath(resolve(input.candidate ?? BEUSER_PACKAGE_ROOT), 'directory');
  const measured = await measureInstalledPackage(candidateRoot, c.config.installation.packageMeasurement).catch(() => { throw mismatch(); });
  const release = await readMeasuredBeuserRecord(candidateRoot, measured.files.find(file => file.path === 'release.json')).catch(() => { throw mismatch(); });
  if (typeof release['sourceCommit'] !== 'string' || typeof release['sourceTreeSha256'] !== 'string') throw mismatch();
  const manifest = measured.files.find(file => file.path === 'manifest.json'), files = measured.files.map(({ path, sha256, size }) => ({ path, sha256, size }));
  if (measured.declaredMissing.length || !manifest) throw mismatch();
  // The packaged example's selection: the journey's first rubric branch, its first persona and that branch's own probe set.
  const branch = journey.rubric.parameters.branches[0], visible = journey.branches.find(row => row.id === branch?.id);
  const person = personas.personas.find(row => row.personaId === visible?.personaIds[0]), probeSet = journey.rubric.parameters.probeSets.find(row => row.id === branch?.probeSet);
  const limits = BEUSER_LIMITS_REGISTRY.profiles.find(row => row.revision === journey.limitsProfile);
  if (journey.journeyId !== input.journey || !branch || !visible || !person || !probeSet || !limits) throw invalid();
  const summary = { ...person, journeyId: input.journey, goal: visible.goal[person.language] }, id = `${person.personaId}-${input.journey}`, pending = 'pending-admission';
  const binding = { schemaVersion: 1, identity: { scopeId: pending, runId: pending, taskId: id, attemptId: pending, layoutRevision: pending, generation: 1 },
    // The environment reference names what it digests: the realm recipe and the controller's configured image (null when absent; the walk then reports it).
    candidate: { adapter: 'installed-package', version: measured.packageVersion, evidenceRef: 'controller-candidate', stateDigest: sha256(JSON.stringify(files)),
      environmentDigest: sha256(JSON.stringify({ realm: BEUSER_REALM_RECIPE.revision, image: c.config.execution?.docker?.imageId ?? null })) },
    candidateDigest: measured.measurementDigest, personaDigest: beuserPersonaDigest(summary), journeyDigest: beuserDigest(journey), rubricDigest: journey.rubric.digest,
    // Admission replaces every pending identity, including the nonce, so equal choices keep an equal document.
    realmId: pending, nonce: '00000000-0000-4000-8000-000000000000', transcriptId: pending };
  const parameters = { schemaVersion: 3, binding, summary, limitsRevision: limits.revision, candidateRoot, packageDigest: measured.measurementDigest,
    candidateManifest: { sha256: manifest.sha256, fileCount: measured.files.length, sourceCommit: release['sourceCommit'], sourceTreeSha256: release['sourceTreeSha256'], version: measured.packageVersion },
    startState: { schemaVersion: 2, catalogRevision: BEUSER_ARRANGE_REGISTRY.revision, states: branch.initialStates },
    size: controllerData.size, bounds: controllerData.bounds, completionTokens: controllerData.completionTokens, rubric: journey.rubric,
    choices: { 'beuser-walker': walkers[0]!, 'beuser-evaluator': evaluator }, contributorModels: [{ maker: null, evidence: 'contributor-receipts-unavailable' }],
    entry: { mode: 'pty', nodeExecutable: BEUSER_REALM_RECIPE.nodeExecutable, args: [] }, probes: probeSet.probes, calibration: calibration.calibration };
  const profiles = walkers.map((walker, index) => {
    const profileId = `${id}-walker-${index + 1}`;
    return { id: profileId, version: 1, adapter: { id: 'beuser', version: 1 }, parameters: pinBeuserProfile(beuserJourneyProfileSchema.parse({ ...parameters,
      binding: { ...binding, identity: { ...binding.identity, taskId: profileId } }, choices: { 'beuser-walker': walker, 'beuser-evaluator': evaluator } }), c.config.beuser.limits) };
  });
  const existing = c.config.admission;
  const admission = { ...(existing ?? controllerData.pool), executionSlots: walkers.length, inFlightSlots: walkers.length,
    registry: { schemaVersion: 1, revision: `beuser-controller-${input.journey}`, profiles,
      kinds: profiles.map((profile, index) => ({ kind: `${input.journey}-walker-${index + 1}`, profile: { id: profile.id, version: 1 }, workspaceDelivery: 'none' })),
      evaluators: [{ id: 'beuser', version: 1, implementation: { id: 'beuser', version: 1 } }] } };
  const result = await install(root, { scopeId, apply: input.apply, ...(input.expect ? { expect: input.expect } : {}) }, options, async () => admission, true);
  return { ...result, controller, models, ceiling, candidate: { root: candidateRoot, version: measured.packageVersion, revision: release['sourceCommit'] }, limits: beuserProfileLimits(beuserJourneyProfileSchema.parse(profiles[0]!.parameters)),
    slots: { before: result.poolBefore,
      after: { executionSlots: walkers.length, inFlightSlots: walkers.length } }, completionTokens: controllerData.completionTokens,
    independence: walkers.some(walker => walker.channelId === evaluator.channelId && walker.modelId === evaluator.modelId) ? 'reduced' : 'unknown' };

}

/** Validates a complete admission document and installs it through ConfigApplication. `replace` (the controller only) swaps a BeUser-only registry and explicitly resizes its slots within the packaged ceiling. */
async function install(root: string, input: { readonly scopeId: string; readonly apply: boolean; readonly expect?: string }, options: ConfigLoadOptions,
  document: (c: Scope) => Promise<unknown>, replace: boolean) {
  const read = await snapshotConfiguredConfig(root, { ...options, heal: false });
  const c = await loadConfiguredScopeContext(root, input.scopeId, { ...options, heal: false }, 'write');
  const admission = CONFIG_FIELDS.admission.schema.safeParse(await document(c));
  if (!admission.success || !admission.data) throw invalid();
  const admitted = admission.data;
  const parsed = executionRegistrySchema.safeParse(admission.data.registry);
  if (!parsed.success || !parsed.data.profiles.length) throw invalid();
  const registry = { ...parsed.data, profiles: parsed.data.profiles.map(profile => {
    const data = beuserJourneyProfileSchema.safeParse(profile.parameters);
    if (!data.success || profile.adapter.id !== 'beuser' || profile.adapter.version !== 1) throw invalid();
    return { ...profile, parameters: pinBeuserProfile(data.data, c.config.beuser.limits) };
  }) };
  const installed = { ...admitted, registry };
  await modelSources(c, async sources => {
    for (const profile of registry.profiles) {
      const p = profile.parameters;
      if (await canonicalRealmPath(p.candidateRoot, 'directory') !== p.candidateRoot) throw invalid();
      await readBeuserCandidate(p.candidateRoot, p.candidateManifest, c.config.installation.packageMeasurement,
        p.packageDigest, p.binding.candidate.stateDigest);
      for (const role of ['beuser-walker', 'beuser-evaluator'] as const) {
        const target = p.choices[role], held = await inspectRoleModelsInScope(sources, role, input.scopeId, Date.now());
        if (!held.models.some(row => row.channelId === target.channelId && row.modelId === target.modelId && row.active)
          || !roleModelInvocationReference(sources, { profiles: configuredInvocationProfiles(c.config) }, input.scopeId, target)) throw ErrorRegistry.createError('BEUSER_MODEL_UNAVAILABLE');
      }
    }
  });
  const existing = read.effective.admission;
  // This installer never replaces an unrelated registry; only the controller may change its slot counts after the setup card.
  // The config loader uses null-prototype JSON objects; prototypes do not change the selected data.
  const same = existing && isDeepStrictEqual(existing, installed, { skipPrototype: true });
  const swap = replace && existing && installed.executionSlots <= controllerData.pool.executionSlots && installed.inFlightSlots <= controllerData.pool.inFlightSlots
    && isDeepStrictEqual({ ...existing, registry: null, executionSlots: null, inFlightSlots: null }, { ...installed, registry: null, executionSlots: null, inFlightSlots: null }, { skipPrototype: true })
    && executionRegistrySchema.safeParse(existing.registry).data?.profiles.every(profile => profile.adapter.id === 'beuser');
  if (existing && !same && !swap) throw ErrorRegistry.createError('BEUSER_SETUP_CONFLICT');
  const heldPool = replace && existing ? await inspectConfiguredPoolCapacity(root, { schemaVersion: 1, scopeId: input.scopeId }, options) : null;
  if (heldPool && (heldPool.occupancy.execution > installed.executionSlots || heldPool.occupancy.inFlight > installed.inFlightSlots)) throw ErrorRegistry.createError('RUN_POOL_CAPACITY_OCCUPIED');
  const digest = sha256(JSON.stringify({ folder: await globalFolderIdentity(options.env, options.platform), project: read.digest, global: read.global, admission: installed, capacity: heldPool?.capacity ?? null }));
  const result = { schemaVersion: 1 as const, status: same ? 'current' : 'preview', digest, admission: installed, poolBefore: heldPool?.capacity ?? null };
  if (!input.apply) return result;
  if (input.expect !== digest) throw ErrorRegistry.createError('CONFIG_CONCURRENT_REVISION_HOLD');
  await assertGlobalConfigEnvironment(options.env ?? {});
  return withConfiguredBeuserWalkCustody(root, input.scopeId, options, async () => {
  await assertGlobalConfigEnvironment(options.env ?? {}); // it may have waited for the walk custody
  const capacity = { executionSlots: installed.executionSlots, inFlightSlots: installed.inFlightSlots };
  if (replace && heldPool && !isDeepStrictEqual(heldPool.capacity, capacity, { skipPrototype: true })) {
    assertPoolControlAllowed(await new PoolControlPolicyAuthorization(contextPolicySource(c, c.document))
      .decide('set-capacity', admitted.poolId, input.scopeId, c.principal));
  }
  let status = 'current';
  if (!same) {
    const app = createConfiguredConfigApplication(root, options, current => {
      if (!isDeepStrictEqual(current.global, read.global)) throw ErrorRegistry.createError('CONFIG_CONCURRENT_REVISION_HOLD');
    });
    const written = await app.submit('set', { keyPath: 'admission', value: installed, layer: 'project', expect: read.digest,
      scopeId: input.scopeId, principal: c.principal, commandId: await projectSettingCommand(c, input.scopeId, 'admission', `beuser-setup-${digest}`) });
    if (written.status !== 'applied') return { ...result, status: 'approval-pending', approval: written };
    status = 'applied';
  }
  try {
  const pool = await installConfiguredExecutionPool(root, input.scopeId, true, options);
  // Installer policy is immutable; the existing capacity owner records an effective override separately.
  if (replace && heldPool && (pool.status === 'current' || pool.status === 'conflict' && pool.reason === 'pool-policy')) {
    const capacity = { executionSlots: installed.executionSlots, inFlightSlots: installed.inFlightSlots };
    if (!isDeepStrictEqual(heldPool.capacity, capacity, { skipPrototype: true })) {
      await applyConfiguredPoolCapacity(root, { schemaVersion: 1, scopeId: input.scopeId, commandId: `beuser-pool-${digest}`, capacity }, options);
    }
    const effective = await inspectConfiguredPoolCapacity(root, { schemaVersion: 1, scopeId: input.scopeId }, options);
    return { ...result, status: isDeepStrictEqual(effective.capacity, capacity, { skipPrototype: true }) ? status : status === 'applied' ? 'applied-unverified' : 'pool-unavailable', pool, effective };
  }
  return { ...result, status: pool.status === 'created' || pool.status === 'current' ? status : status === 'applied' ? 'applied-unverified' : 'pool-unavailable', pool };
  } catch (error) {
    if (status !== 'applied') throw error;
    return { ...result, status: 'applied-unverified', errorCode: error instanceof Error && 'code' in error ? String(error.code) : 'BEUSER_INPUT_INVALID' };
  }
  });
}
