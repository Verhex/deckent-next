import { evaluatePolicy, isAiPrincipal, policyResources, subscriptionDelegationRefusal, type Policy, type VerifiedPrincipal, packagedFamilyModel, isFamilyFollower, orderCatalogFamilies, roleModelKey, type ModelReference } from '#domain/index.js';
import { compareToolchainVersions } from '#engine/core/toolchain-currency/index.js';
import { isRetiredCatalogModel, modelCatalogTargetId, sameModelCatalogRequest, verifyCatalogActivationChange,
  type ModelCatalogChannelView, type ModelCatalogReader } from './catalog.js';

type Channel = Extract<ModelCatalogChannelView, { access: 'allowed' }>;
type Entry = Channel['models'][number];
export type FamilyFollowStatus = 'opened' | 'credits' | 'connection' | 'version' | 'role' | 'policy' | 'scheduled';
export type FamilyCreditReader = (login: { scopeId: string; resourceKey: string; reference: ModelReference }, signal: AbortSignal) =>
  Promise<{ hasCredits: boolean; unlimited: boolean } | null>;
export type FamilyConnection = Readonly<{ resourceKey: string; executable: string; reference: ModelReference; digest: string;
  version: string | null; checkCredits: boolean }>;

export function familyOwner(principal: VerifiedPrincipal, scopeId: string) {
  return !isAiPrincipal(principal) && principal.scopeIds.includes(scopeId);
}

export function familyConsent(owner: VerifiedPrincipal, consent: unknown) {
  return !subscriptionDelegationRefusal({ billing: 'subscription', principalClass: 'ai', owner, consent });
}

export function familyPermission(document: Policy, principal: VerifiedPrincipal, scopeId: string, channelId: string, modelId: string) {
  const resource = { kind: policyResources.modelActivation.kind, id: modelCatalogTargetId({ channelId, modelId }) };
  const verdict = evaluatePolicy(document, { principal, scopeId, resource, action: 'follow-family' });
  return { principal, resource, verdict };
}

function commandFor(scopeId: string, channelId: string, modelId: string) {
  return { schemaVersion: 1 as const, commandId: 'family-follow-' + modelCatalogTargetId({ channelId, modelId }),
    scopeId, action: 'activate' as const, channelId, modelId, expectedRevision: 0 };
}

/** Only a matching service receipt for the current revision labels a row. A later person activation stands on its own. */
export async function followedWorker(reader: ModelCatalogReader, scopeId: string, channelId: string, entry: Entry) {
  if (entry.activation?.revision !== 1 || entry.activation.state !== 'active') return false;
  const command = commandFor(scopeId, channelId, entry.modelId);
  const receipt = await reader.loadReceipt?.(scopeId, command.commandId);
  if (!receipt || !isFamilyFollower(receipt.actor) || receipt.actor.assurance !== 'workload-verified'
    || !sameModelCatalogRequest(receipt, command, receipt.actor)) return false;
  verifyCatalogActivationChange(receipt, command);
  return true;
}

/** Follow only a strict increase over the highest active generation on this channel. */
export function familyCandidates(channel: Channel, now: number) {
  const { channelId, models } = channel;
  if (channel.activation?.state !== 'active' || channel.channel.kind !== 'native-cli' || !('billing' in channel.channel) || channel.channel.billing !== 'subscription') return [];
  // A register needs no witness. Only the package can establish a family or generation.
  const members = models.flatMap(entry => {
    const model = packagedFamilyModel(channelId, entry.modelId);
    return model && entry.model.nativeId === entry.modelId ? [{ channelId, model, entry: { ...entry, channelId } }] : [];
  });
  const active = new Map<string, typeof members[number]>();
  const candidates = [];
  const ordered = orderCatalogFamilies(members);
  for (const member of ordered) {
    const { familyId } = member.model;
    if (familyId && member.entry.activation?.state === 'active' && !active.has(familyId)) active.set(familyId, member);
  }
  for (const { model, entry } of ordered) {
    const { familyId, generation } = model;
    const prior = familyId && active.get(familyId);
    if (!prior || !generation || entry.activation !== null) continue;
    const older = prior.model.generation!, previous = prior.entry;
    if (older[0] > generation[0] || older[0] === generation[0] && older[1] >= generation[1]) continue;
    const records: Entry['model'][] = [model, entry.model, prior.model, previous.model];
    if (entry.chatState === 'inactive' || previous.chatState === 'inactive'
      || records.some(row => row.lifecycle.state !== 'active'
        || isRetiredCatalogModel({ model: row }, now) || !('pricing' in row) || row.pricing.kind !== 'subscription')) continue;
    const minimum = records.map(row => row.minCliVersion).reduce((left, right) =>
      left && right && (compareToolchainVersions(left, right) > 0 ? left : right));
    candidates.push({ entry, previous, minimum });
  }
  return candidates;
}

export async function assessFamilyWorker(scopeId: string, channel: Channel, pair: ReturnType<typeof familyCandidates>[number],
  ports: { roles: ReadonlySet<string>; connection(entry: Entry): Promise<FamilyConnection | null>;
    authorize(modelId: string): Promise<boolean>; credits?: FamilyCreditReader | undefined; signal: AbortSignal }) {
  const { channelId } = channel, { entry, previous } = pair;
  const hold = (status: FamilyFollowStatus) => ({ status } as const);
  if (![entry, previous].every(row => ports.roles.has(roleModelKey(row)))) return hold('role');
  if (!await ports.authorize(entry.modelId)) return hold('policy');
  const current = await ports.connection(entry), prior = await ports.connection(previous);
  if (!current || !prior || current.resourceKey !== prior.resourceKey || current.executable !== prior.executable) return hold('connection');
  const { minimum } = pair;
  if (!minimum || [current, prior].some(login => !login.version || compareToolchainVersions(login.version, minimum) < 0)) return hold('version');
  if (current.checkCredits) {
    const credits = await ports.credits?.({ scopeId, resourceKey: current.resourceKey, reference: current.reference }, ports.signal);
    if (credits?.hasCredits !== false || credits.unlimited !== false) return hold('credits');
  }
  return { status: 'scheduled' as const, roles: ports.roles, command: commandFor(scopeId, channelId, entry.modelId), current, prior,
    guard: { channelRevision: channel.revision, activation: channel.activation!.revision, revision: entry.revision,
      previous: previous.modelId, previousRevision: previous.revision, previousActivation: previous.activation!.revision,
      references: [prior.reference, current.reference] } };
}
