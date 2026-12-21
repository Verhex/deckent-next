import { randomUUID } from 'node:crypto';
import { executionRegistrySchema, NATIVE_CODING_TEMPLATE_ADAPTER_ID, resolveTaskWorkClass } from '#domain/index.js';
import { ErrorRegistry, sha256, t, type DeckentConfig, type Locale } from '#platform/index.js';
import { assertConfigPersonWitness } from '#engine/core/config/index.js';
import { registryLayerHold } from '#engine/core/toolchain-currency/index.js';
import type { NativeTemplatePorts } from './native-template.js';
import defaults from './initial-registry.json' with { type: 'json' };

/** The configured bar wins. Only the single native kind of an initial installation can propose a first, optional bar. */
export function deliveryVerificationPlan(config: DeckentConfig) {
  const registry = executionRegistrySchema.safeParse(config.admission?.registry).data;
  const bar = config.execution?.adoption.verification;
  const kind = bar?.kind ?? (registry?.kinds.length === 1 ? registry.kinds[0]?.kind : undefined);
  const entry = registry?.kinds.find(row => row.kind === kind);
  const profile = entry && registry?.profiles.find(row => row.id === entry.profile.id && row.version === entry.profile.version);
  if (!registry || !entry || !profile || !config.execution) return null;
  const template = profile.adapter.id === NATIVE_CODING_TEMPLATE_ADAPTER_ID;
  if (!template && (!bar || entry.verificationInput)) return null;
  const requirement = bar ?? { ...defaults.verification, kind: entry.kind };
  return { registry, entry, requirement, needsApproval: !bar || template && !entry.verificationInput };
}

export function deliveryVerificationGraph(config: DeckentConfig) {
  const plan = deliveryVerificationPlan(config);
  if (!plan || plan.needsApproval) throw ErrorRegistry.createError('ADOPTION_VERIFICATION_NOT_CONFIGURED');
  const { kind, verificationInput } = plan.entry;
  const criteria = plan.requirement.criteria.map((criterion, index) => {
    const id = `verify-${index + 1}`;
    return { id, version: 1, description: id, ...criterion };
  });
  return { schemaVersion: 4, revision: 1, criterionDefinitions: criteria,
    tasks: [{ id: 'verify', kind, dependencies: [], acceptanceCriteria: criteria.map(row => row.id), ...(verificationInput ? { workInput: verificationInput } : {}) }] };
}

/** No caller-supplied graph, task or patch. Only the exact serialized proposal goes to the person's card. */
export async function approveVerificationInput(ports: NativeTemplatePorts, locale: Locale, confirm: (proposal: string) => Promise<boolean>,
  initial?: Readonly<{ scopeId: string; digest: string; explicitFlag: boolean }>) {
  const keyPath = 'admission.registry';
  await assertConfigPersonWitness('set', keyPath, ports.witness);
  const read = await ports.snapshot(), config = read.effective;
  const hold = registryLayerHold(read);
  if (hold) throw ErrorRegistry.createError(hold);
  const plan = deliveryVerificationPlan(config);
  if (!plan) throw ErrorRegistry.createError('ADOPTION_VERIFICATION_NOT_CONFIGURED');
  const { registry, entry, requirement } = plan;
  const scopeId = config.service.identity?.scopeId ?? (config['terminal'] as { scopeId?: string } | undefined)?.scopeId;
  // Setup may only approve the kind it just created. The flag covers the default proposal alone.
  if (initial && (initial.scopeId !== scopeId || initial.digest !== sha256(JSON.stringify(registry))
    || initial.explicitFlag && config.execution?.adoption.verification)) throw ErrorRegistry.createError('CONFIG_CONCURRENT_REVISION_HOLD');
  if (!plan.needsApproval) return 'current';
  if (!scopeId) throw ErrorRegistry.createError('TERMINAL_SCOPE_REQUIRED');
  const input = entry.verificationInput ?? { ...defaults.verificationInput,
    workClass: resolveTaskWorkClass(entry.kind, undefined, registry.workClasses).workClass?.id ?? defaults.verificationInput.workClass,
    task: t('coding.verification.task', {}, locale), acceptance: t('coding.verification.acceptance', {}, locale) };
  const updated = { ...entry, verificationInput: input };
  const kinds = registry.kinds.map(row => row === entry ? updated : row);
  const value = executionRegistrySchema.parse({ ...registry, kinds, revision: `verification-${sha256(JSON.stringify({ registry, kinds }))}` });
  const first = !config.execution?.adoption.verification;
  if (!await confirm(JSON.stringify({ scopeId, profile: entry.profile, verification: requirement, verificationInput: input }, null, 2))) return 'declined';
  await assertConfigPersonWitness('set', keyPath, ports.witness);
  const policyKey = 'execution.adoption.verification';
  if (first) await assertConfigPersonWitness('set', policyKey, ports.witness);
  const principal = await ports.principal(scopeId);
  await ports.writer(current => {
    if (JSON.stringify(current.global) !== JSON.stringify(read.global) || current.digest !== read.digest)
      throw ErrorRegistry.createError('CONFIG_CONCURRENT_REVISION_HOLD');
  }).setAll({ layer: 'project', principal, scopeId, expect: read.digest }, [{ keyPath, value, commandId: randomUUID() },
    ...(first ? [{ keyPath: policyKey, value: requirement, commandId: randomUUID() }] : [])]);
  return 'applied';
}
