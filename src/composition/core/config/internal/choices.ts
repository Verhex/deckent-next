import { basename, dirname } from 'node:path';
import { loadComposedConfig } from '#composition/core/root/index.js';
import { contextPolicySource } from '#composition/core/policy/index.js';
import { resolveConfiguredScopeMembership, loadConfiguredScopeContext } from '#composition/core/scoped-request/index.js';
import { inspectConfiguredInvocableModels } from '#composition/core/model-invocation/index.js';
import { modelInvocabilityText, IdentityProfileRegistry, installationOwnScopes, PoolControlPolicyAuthorization } from '#engine/index.js';
import { executionRegistrySchema } from '#domain/index.js';
import { readLocalOsIdentity } from '#adapters/index.js';
import { discoverConfigRecordFiles, readConfigRecordFile, discoverConfigExecutables, discoverConfigBranches, discoverConfigImages, discoverConfigFiles, discoverConfigPools } from '#adapters/index.js';
import { ErrorRegistry, inspectProductDirectory, isCodedError, resolveLocale, type ConfigLoadOptions } from '#platform/index.js';
import type { ConfigChoiceList, ConfigChoiceSourcePort, ConfigValueChoice } from '#surfaces/index.js';
/** Each inspection gets a fresh snapshot. No source grants write authority; ConfigApplication still admits the chosen value. A discovery its time limit or a size bound cut short stays `partial` (which) on its list. */
export function configuredConfigChoiceSources(root: string, options: ConfigLoadOptions): ConfigChoiceSourcePort {
  const reading = loadComposedConfig(root, { ...options, heal: false });
  const values = (entries: readonly string[] | Awaited<ReturnType<typeof discoverConfigFiles>>, label: (value: string) => string = value => value): ConfigChoiceList => { const found = 'partial' in entries ? entries : { values: entries, partial: false as const }; return Object.freeze(Object.assign(found.values.map((value, i): ConfigValueChoice => ({ id: `r${i}`, label: label(value), value, detail: value })), { partial: found.partial })); };
  const files = new Set<string>();
  return {
    async browse(directory) {
      const config = await reading;
      const entries = await discoverConfigRecordFiles(directory, { timeoutMs: config.toolchains.currency.timeoutMs, outputBytes: config.toolchains.currency.responseMaxBytes, maxEntries: config.inspection.maxPageSize });
      files.clear(); for (const entry of entries) if (entry.kind === 'file') files.add(entry.path);
      return entries;
    },
    async readDocument(path) {
      if (!files.has(path)) throw ErrorRegistry.createError('CONFIG_RECORD_INVALID');
      const config = await reading; return readConfigRecordFile(path, config.cli.graphInputMaxBytes);
    },
    async list(source, keyPath, selection) {
    const config = await reading, env = options.env ?? process.env;
    const limits = { timeoutMs: config.toolchains.currency.timeoutMs, outputBytes: config.toolchains.currency.responseMaxBytes, maxEntries: config.inspection.maxPageSize };
    const scopeId = (config['terminal'] as { scopeId?: string } | undefined)?.scopeId;
    if (source === 'environment') return values(Object.keys(env).filter(key => env[key] !== undefined).sort());
    if (source === 'docker-executables' || source === 'git-executables') return values(await discoverConfigExecutables(source === 'docker-executables' ? 'docker' : 'git', env, limits), basename);
    if (source === 'paths') return values(keyPath.startsWith('execution.workTargets') ? [] : [...new Set([root, dirname(root), config.productLayout.root])], basename); // D-03: browse to a clone
    // /etc holds one `machine-id` at most: once it is found the list is complete, whatever cut the listing.
    if (source === 'machine-files') { const found = await discoverConfigFiles('/etc', limits), id = found.values.filter(path => basename(path) === 'machine-id'); return values({ values: id, partial: !id.length && found.partial }, basename); }
    if (source === 'key-files') { const found = await discoverConfigFiles(await inspectProductDirectory(config.productLayout, 'approvals'), limits); return values({ ...found, values: found.values.filter(path => /\.key$/u.test(path) && basename(path) !== 'prefix-cache-salt.key').map(path => basename(path)) }); }
    if (source === 'branches') {
      const found = await discoverConfigExecutables('git', env, limits), git = found.values[0]; if (!git) return values(found);
      const index = /\.targets\.(\d+)\.baseRef$/u.exec(keyPath)?.[1];
      const target = selection?.path ?? (index === undefined ? root : config.execution?.workTargets?.targets[Number(index)]?.path);
      return target ? values(await discoverConfigBranches(git, target, env, limits), value => value.replace(/^refs\/heads\//u, '')) : [];
    }
    if (source === 'images') { const found = await discoverConfigExecutables('docker', env, limits), docker = found.values[0]; return docker ? values(await discoverConfigImages(docker, limits), id => `Docker · ${id.slice(7, 19)}`) : values(found); }
    if (source === 'task-kinds') { const registry = executionRegistrySchema.safeParse(config.admission?.registry); return registry.success ? values(registry.data.kinds.map(kind => kind.kind)) : []; }
    if (source === 'identity-profiles') {
      const selection = config['identity'] as { packages?: readonly unknown[] } | undefined;
      return new IdentityProfileRegistry(selection?.packages).list().map((entry, i) => ({ id: `r${i}`, label: entry.labels?.[resolveLocale(undefined, env, config.language)] ?? entry.definition.id, value: { id: entry.definition.id, version: entry.definition.version }, detail: `${entry.definition.id} · v${entry.definition.version}` }));
    }
    if (source === 'serving-profiles') { const serving = config['inference_serving'] as { profiles?: readonly { id: string }[] } | undefined; return values(serving?.profiles?.map(profile => profile.id) ?? []); }
    if (source === 'scopes') {
      // J2c/J2d: a folder with no installation (no product directory or no policy file) refuses with the typed setup answer
      // (`CLI_INSTALLATION_MISSING`: run `deckent init`). Only a missing file means "no installation": an unsafe, changed or invalid
      // authority file still refuses with its own error. An installation with no scope this person may read stays an empty list.
      const loaded = await contextPolicySource({ layout: config.productLayout, config }).load()
        .catch((error: unknown) => { if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') return null; throw error; });
      if (loaded === null) throw ErrorRegistry.createError('CLI_INSTALLATION_MISSING');
      const document = loaded;
      const candidates = installationOwnScopes(document, [scopeId, config.service.identity?.scopeId, ...(config.cancellationRuntime?.scopeIds ?? []), ...(config.reconciliationRuntime?.scopeIds ?? [])].filter((value): value is string => !!value));
      const identity = readLocalOsIdentity(), admitted: string[] = []; let otherVersion = false;
      for (const scope of candidates) { try { admitted.push(...await resolveConfiguredScopeMembership(config, document, identity, [scope], 'read')); } catch (error) { if (isCodedError(error, 'ATTEMPT_STORE_VERSION')) otherVersion = true; /* Foreign/unregistered scopes are not displayed. */ } }
      // A ledger of another deckent version hides every scope: that is its own answer, never "no scope here, run init".
      if (!admitted.length && otherVersion) throw ErrorRegistry.createError('ATTEMPT_STORE_VERSION');
      return values([...new Set(admitted)]);
    }
    if (!scopeId) return [];
    if (source === 'models') {
      const reading = await inspectConfiguredInvocableModels(root, scopeId, options);
      return reading.models.map(model => ({ id: JSON.stringify(model.reference), label: model.label, value: model.reference,
        detail: `${model.reference.providerId} · ${modelInvocabilityText(model.availability, resolveLocale(undefined, env, config.language))}`,
        ...(!model.availability.invocable ? { blocked: modelInvocabilityText(model.availability, resolveLocale(undefined, env, config.language)) } : {}) }));
    }
    const context = await loadConfiguredScopeContext(root, scopeId, options, 'read');
    if (source === 'companies') return values([context.config.company.id]); // Policy/membership pins this installation to one company; no foreign enumeration.
    if (source === 'pools') {
      const authorizer = new PoolControlPolicyAuthorization(contextPolicySource(context, context.document)), admitted: string[] = [];
      const path = await context.path(), page = (after?: string) => discoverConfigPools(path, config.storage.sqlite.busyTimeoutMs, limits.maxEntries, after);
      // Only pools the person may inspect fill the list and cut it; another one never shows through the notice.
      for (let ids = page(); ids.length && admitted.length <= limits.maxEntries; ids = page(ids.at(-1)))
        for (const id of ids) if ((await authorizer.decide('inspect', id, scopeId, context.principal)).effect === 'allow') admitted.push(id);
      return values({ values: admitted.slice(0, limits.maxEntries), partial: admitted.length > limits.maxEntries && 'size' });
    }
    return [];
  } };
}
