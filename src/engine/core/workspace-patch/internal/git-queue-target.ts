import { targetBindingSchema, TargetQueueError, type EffectTargetRef } from '#domain/index.js';
import { assertQueueGitTarget, queueBranchName, queueGenerationRef, queueGenerationSchema, type GitQueueFence } from './queue-git.js';
import { adoptionRepositoryIdentity, legacyQueueBinding } from './git-fence.js';
import { targetQueueKey } from '#engine/core/effect/index.js';
interface QueueGitPort { custody(): Promise<void>; run(args: string[], input?: string): Promise<string>; common(): Promise<{ path: string; inode: number }> }
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). `main` and `master` are a product security invariant of the queue (never moved); the repository's default branch and remote HEADs extend them at binding. */
export const QUEUE_PROTECTED_BASE_REFS = Object.freeze(['refs/heads/main', 'refs/heads/master']);
/** BeUser DR2-06: the queue target-branch refusal known from configuration alone (no Git read), so a surface never offers a queue step that must fail. */
export function queueTargetConfigRefusal(ref: string, allowed: readonly string[], protectedRefs: readonly string[]): TargetQueueError | null {
  try { assertQueueGitTarget(ref, ref, allowed, [...QUEUE_PROTECTED_BASE_REFS, ...protectedRefs], false); return null; } catch (error) { if (error instanceof TargetQueueError) return error; throw error; }
}
export const GIT_QUEUE_DISPLAY = Object.freeze({ schemaVersion: 1 as const, labelKey: 'queue.git.target', basisKey: 'queue.git.basis', versionKey: 'queue.git.version', prepareActionKey: 'queue.git.prepare' });
/** Physical identity and protection producer. A config allow-list never overrides the security floor. */
export class GitQueueTargetApplication {
  constructor(private readonly options: { readonly baseRef?: string | undefined }, private readonly installationId: string, private readonly registeredId: string,
    private readonly targets: readonly string[], private readonly protectedRefs: readonly string[], private readonly git: QueueGitPort) {}
  binding(ref: string) { return this.checkedBinding(ref); }
  private async checkedBinding(ref: string, recoveryKey?: string) {
    await this.git.custody();
    const common = await this.git.common();
    const worktrees = await this.git.run(['worktree', 'list', '--porcelain']);
    const remoteDefaults = (await this.git.run(['for-each-ref', '--format=%(symref)', 'refs/remotes'])).split('\n')
      .filter(Boolean).map(value => `refs/heads/${value.split('/').slice(3).join('/')}`);
    // `main` is a product security invariant. The local default and remote HEADs extend it, even when allow-listed.
    const defaultBranch = await this.git.run(['config', '--get', 'init.defaultBranch']).catch(() => '');
    // Recovery may fence the recorded queue after revocation. Admission and new effects still need the allow-list.
    assertQueueGitTarget(ref, this.options.baseRef, recoveryKey === undefined ? this.targets : [ref], [...QUEUE_PROTECTED_BASE_REFS, ...(defaultBranch ? [`refs/heads/${defaultBranch}`] : []),
      ...remoteDefaults, ...this.protectedRefs], worktrees.split('\n').includes(`branch ${ref}`));
    await this.git.run(['check-ref-format', ref]);
    const exact = await this.git.run(['for-each-ref', '--format=%(refname) %(objecttype) %(symref)', ref]);
    if (exact !== `${ref} commit`) throw new TargetQueueError('QUEUE_AUTHORITY_REQUIRED');
    // The same physical identity as the adoption journal: no device number, which WSL2 renumbers across restarts (QUEUE_CONFLICT otherwise).
    const binding = targetBindingSchema.parse({ schemaVersion: 1, installationId: this.installationId, adapter: { id: 'git', version: 1 },
      resourceBinding: adoptionRepositoryIdentity(common), target: { kind: 'git-ref', id: ref } });
    if (recoveryKey !== undefined && targetQueueKey(binding) !== recoveryKey) {
      if (!('device' in common) || typeof common.device !== 'number'
        || targetQueueKey({ ...binding, resourceBinding: legacyQueueBinding({ ...common, device: common.device }) }) !== recoveryKey) throw new TargetQueueError('QUEUE_CONFLICT');
    }
    return binding;
  }
  /** Shape only. Repository custody, branch policy and existence still belong to binding. */
  static targetRefusal(target: EffectTargetRef) {
    return target.kind === 'git-ref' && queueBranchName(target.id) ? null : 'QUEUE_GIT_TARGET_INVALID';
  }
  async resolveTarget(target: EffectTargetRef) {
    if (GitQueueTargetApplication.targetRefusal(target)) throw new TargetQueueError('QUEUE_AUTHORITY_REQUIRED');
    return this.binding(target.id);
  }
  async describe() { return GIT_QUEUE_DISPLAY; }
  async fence(key: string, owner: string, epoch: number, phase: 'execute' | 'recover' = 'execute'): Promise<GitQueueFence> {
    await this.checkedBinding(this.options.baseRef ?? '', phase === 'recover' ? key : undefined);
    const ref = queueGenerationRef(this.options.baseRef ?? ''), payload = queueGenerationSchema.parse({ schemaVersion: 1, key, owner, epoch });
    const rows = await this.git.run(['for-each-ref', '--format=%(refname) %(objectname) %(objecttype) %(symref)', ref]);
    let previous: string | null = null;
    if (rows) {
      const [name, value, type, symbolic] = rows.split(' ');
      if (name !== ref || !value || type !== 'blob' || symbolic) throw new TargetQueueError('QUEUE_CORRUPT');
      const old = queueGenerationSchema.parse(JSON.parse(await this.git.run(['cat-file', 'blob', value])));
      if (old.key !== key || old.epoch > epoch || old.epoch === epoch && old.owner !== owner) throw new TargetQueueError('QUEUE_CONFLICT');
      if (old.epoch === epoch) return { ref, value };
      previous = value;
    }
    const value = await this.git.run(['hash-object', '-w', '--stdin'], JSON.stringify(payload) + '\n');
    await this.git.run(['update-ref', '--stdin'], `start\noption no-deref\n${previous ? `update ${ref} ${value} ${previous}` : `create ${ref} ${value}`}\nprepare\ncommit\n`);
    return { ref, value };
  }
  get registrationId() { return this.registeredId; }
}
