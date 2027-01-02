import { ConfigApplicationError, configFieldView, type ConfigLayer, type ConfigSnapshot, type ConfigDocumentPort } from '#engine/index.js';
import { assertGlobalConfigEnvironment, globalConfigEnvironment, assertConfigTarget, configNamesMatch, readConfigDocuments, versionedConfig, withConfigTargetLock, serializeJsonDocument, type ConfigLoadOptions } from '#platform/index.js';
import { AGENT_ENVIRONMENT_KEY, FAMILY_FOLLOW_KEY, familyFollowBlocked, isRecord, digestText, ErrorRegistry } from '#platform/index.js';

/** Filesystem adapter: fixed bootstrap paths, guarded preimages, durable backups and atomic publication. */
export function createConfigFileDocuments(projectRoot: string, options: ConfigLoadOptions = {}): ConfigDocumentPort {
  return {
    snapshot: layer => readConfigFileSnapshot(projectRoot, options, layer),
    async publish(input, planner) {
      const layer = input.layer ?? 'project';
      const env = options.env ?? process.env;
      // The physical target answers which file and layer this is; the selected name answers whether it is still the one the person was shown.
      const request = { ...options, env: layer === 'global' ? await globalConfigEnvironment(env, options.platform) : env, globalOnly: false };
      const checkTarget = () => assertGlobalConfigEnvironment(request.env);
      options.signal?.throwIfAborted();
      await assertGlobalConfigEnvironment(request.env, { create: layer === 'global' });
      const initial = await readConfigDocuments(projectRoot, request);
      const target = initial.targets[layer]!;
      const waitingPolicy = initial.resolved.configFile;
      return withConfigTargetLock(target, async writer => {
        const current = await readConfigDocuments(projectRoot, request);
        const { targets } = current;
        if (targets[layer]?.identity !== writer.target.identity) throw ErrorRegistry.createError('CONFIG_CONCURRENT_REVISION_HOLD');
        // Until the engine authorizes the actual installation layer, never apply project authority to a shared target.
        if (layer === 'project' && targets.shared) throw new ConfigApplicationError('CONFIG_LAYER_INVALID');
        const before = toSnapshot(current, layer, request.env);
        const assertHeld = async () => {
          await assertConfigTarget(targets.global);
          if (targets.project) await assertConfigTarget(targets.project);
          await writer.assertHeld();
        };
        const plan = await planner(before, assertHeld);
        await assertHeld();
        const backupPath = plan.event === null ? null : await writer.publish({ expected: before.digest, document: plan.document, keep: before.effective.configFile.backupKeep });
        const after = { ...before, document: plan.document, ...(layer === 'project' ? { project: plan.document } : { global: plan.document }) };
        return { keyPath: input.keyPath, layer, beforeDigest: before.digest, afterDigest: digestText(serializeJsonDocument(plan.document)), backupPath,
          // A project only adds to the floored marker list, so it never overrides an installation write of it.
          overridden: layer === 'project' && input.keyPath === FAMILY_FOLLOW_KEY && familyFollowBlocked(after.global, after.project)
            || configFieldView(after, input.keyPath).source === 'env' || layer === 'global' && !`${input.keyPath}.`.startsWith(`${AGENT_ENVIRONMENT_KEY}.`)
            && configFieldView(after, input.keyPath).source === 'project' };
      }, waitingPolicy.writeLockTimeoutMs, { ...options, checkTarget });
    },
  };
}

/** Legacy synchronous model-connection hint only. Publication always resolves the physical target. */
export function configLayersShareFile(projectRoot: string, options: ConfigLoadOptions = {}): boolean {
  return configNamesMatch(projectRoot, options);
}
/** Whether both layers are physically one file (one path, a link or a bind mount): the same answer `publish` refuses a project write on. */
export async function configLayersShareTarget(projectRoot: string, options: ConfigLoadOptions = {}): Promise<boolean> {
  return (await readConfigDocuments(projectRoot, { ...options, env: { ...(options.env ?? process.env) } })).targets.shared;
}

export async function readConfigFileSnapshot(projectRoot: string, options: ConfigLoadOptions, layer: ConfigLayer, effective?: ConfigSnapshot['effective']): Promise<ConfigSnapshot> {
  const env = { ...(options.env ?? process.env) };
  return toSnapshot(await readConfigDocuments(projectRoot, { ...options, env }, effective), layer, env);
}

function toSnapshot({ global: globalRead, project: projectRead, resolved, targets }: Awaited<ReturnType<typeof readConfigDocuments>>,
  layer: ConfigLayer, env: ConfigSnapshot['env']): ConfigSnapshot {
  for (const read of [globalRead, projectRead]) if (read.kind === 'io' || read.kind === 'corrupt' || read.kind === 'ready' && !isRecord(read.value)) throw new ConfigApplicationError('CONFIG_READ_IO_HOLD');
  const global = globalRead.kind === 'ready' && isRecord(globalRead.value) ? versionedConfig(globalRead.value) : {};
  const project = projectRead.kind === 'ready' && isRecord(projectRead.value) ? versionedConfig(projectRead.value) : {};
  const installation = targets.shared || layer === 'global', targetRead = installation ? globalRead : projectRead;
  return { document: installation ? global : project, global, project, effective: resolved,
    digest: targetRead.kind === 'ready' ? targetRead.digest : null, layer, env, ...(targets.shared ? { oneFile: true as const } : {}) };
}
