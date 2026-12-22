import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { ErrorRegistry, loadConfig, type ConfigLoadOptions } from '#platform/index.js';
import { adoptionTargetRefSchema, queueTargetConfigRefusal } from '#engine/index.js';
import { GitIntegrationAdoption, GitQueueTarget, resolveGitWorkTarget } from '#adapters/index.js';
import { personWitness } from '#composition/core/scoped-request/index.js';
import { assertConfiguredConfigWitness, createConfiguredConfigApplication, resolveConfiguredConfigPrincipal, snapshotConfiguredConfig } from '#composition/core/config/index.js';
export async function assertConfiguredAdoptionTarget(root: string, options: ConfigLoadOptions, ref: string) {
  const config = await loadConfig(root, { ...options, force: true, heal: false, onWarning(warning) {
    if (warning.code === 'CONFIG_GLOBAL_CORRUPT') throw ErrorRegistry.createError('CONFIG_READ_IO_HOLD');
    options.onWarning?.(warning);
  } });
  if (!config.execution?.adoption.targets.includes(ref)) throw ErrorRegistry.createError('ADOPTION_TARGET_DENIED');
}
/** Local person surfaces only. The answer grants one project list addition, never a Git effect. */
export async function allowConfiguredAdoptionTarget(root: string, options: ConfigLoadOptions, ref: string, scopeId: string,
  confirm: (changesDefault: boolean) => Promise<boolean>, retry?: { commandId: string; expect: string | null }) {
  const keyPath = 'execution.adoption.targets', witness = personWitness(root, options);
  await assertConfiguredConfigWitness('set', keyPath, witness);
  const snapshot = await snapshotConfiguredConfig(root, options), config = await loadConfig(root, { ...options, force: true, heal: false }), execution = config.execution;
  if (!execution) throw ErrorRegistry.createError('EXECUTION_NOT_CONFIGURED');
  const { targets, protectedTargets } = execution.adoption;
  if (!adoptionTargetRefSchema.safeParse(ref).success || queueTargetConfigRefusal(ref, [ref], protectedTargets))
    throw ErrorRegistry.createError('ADOPTION_TARGET_DENIED');
  const source = await resolveGitWorkTarget(resolve(root), execution, config.productLayout);
  if (source.git.baseRef && ref !== source.git.baseRef) throw ErrorRegistry.createError('ADOPTION_TARGET_DENIED');
  const git = { ...execution.git, ...source.git, baseRef: ref, workspaceRoot: source.git.sourceRoot };
  const branch = new GitIntegrationAdoption(git);
  const observed = await branch.observe(ref);
  if (observed.checkedOut) throw ErrorRegistry.createError('ADOPTION_TARGET_CHECKED_OUT');
  if (!observed.tip) return { status: 'missing' } as const;
  // Reuse the repository's default/remote, checkout and exact-ref guards, including before the first Run.
  const check = new GitQueueTarget(git, scopeId, source.id ?? scopeId, [ref], protectedTargets);
  await check.binding(ref);
  if (targets.includes(ref)) return { status: 'allowed' } as const;
  const principal = await resolveConfiguredConfigPrincipal(root, scopeId, options);
  const app = createConfiguredConfigApplication(root, options, current => {
    if (JSON.stringify(current.effective.execution?.adoption.targets) !== JSON.stringify(targets) || JSON.stringify(current.global) !== JSON.stringify(snapshot.global)) throw ErrorRegistry.createError('CONFIG_CONCURRENT_REVISION_HOLD');
  }, witness);
  const input = { keyPath, layer: 'project' as const, principal, scopeId, value: [...targets, ref],
    commandId: retry?.commandId ?? randomUUID(), expect: retry ? retry.expect : snapshot.digest };
  const view = await app.inspectValue(input);
  if (JSON.stringify(view.effective) !== JSON.stringify(targets)) throw ErrorRegistry.createError('CONFIG_CONCURRENT_REVISION_HOLD');
  if ((await app.preview('set', input)).after !== JSON.stringify(input.value)) throw ErrorRegistry.createError('CONFIG_SECRET_SECTION_REFUSED');
  if (!await confirm(!source.id && !execution.deliveryMode && !targets.length)) return { status: 'declined' } as const;
  await check.binding(ref);
  if ((await branch.observe(ref)).repository !== observed.repository) throw ErrorRegistry.createError('ADOPTION_CONFLICT');
  const outcome = await app.submit('set', input);
  if (outcome.status === 'approval-pending') return { status: 'pending', id: outcome.approval.approvalId, commandId: outcome.commandId, expect: outcome.expect } as const;
  if (outcome.result.overridden || !(await snapshotConfiguredConfig(root, options)).effective.execution?.adoption.targets.includes(ref))
    throw ErrorRegistry.createError('CONFIG_CONCURRENT_REVISION_HOLD');
  return { status: 'allowed' } as const;
}
