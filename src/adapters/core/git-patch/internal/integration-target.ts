import { mkdir, lstat, realpath } from 'node:fs/promises';
import { makePrivateDirectory } from '#platform/index.js';
import { join } from 'node:path';
import { GitWorkspaceBroker, runBaseRepository, type GitWorkspaceOptions } from '#adapters/core/git-workspace/index.js';
import { type PatchStarts, prepareIntegrationSnapshot, workingTreeSource, assertIntegrationBefore, assertIntegrationSnapshot, patchDigest, WorkspacePatchError, type IntegrationIntent, type IntegrationObservation, type IntegrationManifest, type IntegrationTarget, type WorkspacePatch, type PatchLimits } from '#engine/index.js';
import { hashAlgorithmOf, readWorkspace, snapshotDigest, SnapshotBudget } from './snapshot.js';
import { parseBaseListing } from '#engine/index.js';
import { GitCommand } from './git-command.js';
import { assertIntegrationBase } from './integration-base.js';
import { copyPrivateCommit } from './copy-private.js';
import { applyWorkspacePatchChanges } from './patch-apply.js';
import { observeIntegration } from './integration-observe.js';
import { privateTextMerge } from './text-merge.js';
import { cardReadDeadline } from './card-read.js';
/** Only the winning durable command creates a candidate. Interrupted allocation is held, never adopted. */
export class GitIntegrationTarget implements IntegrationTarget {
  constructor(private readonly options: GitWorkspaceOptions, private readonly limits: PatchLimits,
    private readonly prospective?: Readonly<{ commit: string; repository: string }>,
    /** The accepted patches a patch was built on, where its job's permit lets them arrive before it (`permitPatchStarts`); absent = none. */
    private readonly starts?: (patch: WorkspacePatch) => Promise<PatchStarts | null>,
    private readonly queue?: 'queue') {}
  async observe(patch: WorkspacePatch): Promise<IntegrationObservation> {
    const starts = await this.starts?.(patch) ?? null, { effective: onTarget, ...current } = await observeIntegration(this.options, this.limits, patch, starts, this.queue);
    if (!this.prospective) return onTarget ? { ...current, effective: onTarget } : current;
    const git = new GitCommand({ ...this.options, sourceRoot: this.prospective.repository }); await git.custody();
    const budget = this.budget();
    const effective = await assertIntegrationBase(args => git.raw(args, budget.deadline), patch, this.prospective.commit, budget, starts, this.queue && 'preflight');
    return { ...(starts ? { effective } : {}), source: current.source, head: this.prospective.commit, digest: patchDigest(JSON.stringify({ current, prospective: this.prospective.commit })) };
  }
  private location(command: IntegrationIntent['command']) {
    return join(this.options.workspaceRoot, 'integrations', patchDigest(JSON.stringify({ scopeId: command.identity.scopeId, commandId: command.commandId })));
  }
  private async directory(path: string) {
    const stat = await lstat(path);
    if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== process.getuid!() || stat.mode & 0o022 || await realpath(path) !== path)
      throw new WorkspacePatchError('PATCH_UNSAFE');
  }
  /** R9n: a working-tree patch's candidate is cloned out of its Run's private base repository (the patch's source pins the mode). */
  private broker(command: IntegrationIntent['command'], patch: WorkspacePatch) {
    return new GitWorkspaceBroker({ ...this.options, workspaceRoot: this.location(command), ...workingTreeSource(patch.source) ? { runBase: runBaseRepository(this.options.workspaceRoot, patch.identity) } : {} });
  }
  private budget() { return new SnapshotBudget(this.limits, Date.now() + this.options.timeoutMs); }
  /** The candidate's own private repository, where the commit it stands on is also while the ticket before it still waits. */
  private async candidate(command: IntegrationIntent['command'], patch: WorkspacePatch, timeoutMs = this.options.timeoutMs) {
    await this.directory(join(this.options.workspaceRoot, 'integrations')); await this.directory(this.location(command));
    const lease = await this.broker(command, patch).openRecorded(command.identity);
    if (!lease || lease.sourceBase.sourceFingerprint !== patch.source.sourceFingerprint) throw new WorkspacePatchError('PATCH_CONFLICT');
    const git = new GitCommand({ ...this.options, timeoutMs, sourceRoot: lease.workspace }); await git.custody(); return { lease, git };
  }
  async effective(manifest: IntegrationManifest | null, patch: WorkspacePatch, since?: number) {
    const starts = await this.starts?.(patch);
    if (!starts && !manifest && this.queue) return { patch, startsProven: true };
    if (!starts && !(this.queue && manifest?.schemaVersion === 2 && manifest.effectiveBaseCommit !== patch.baseCommit)) return null;
    const budget = since === undefined ? this.budget() : new SnapshotBudget(this.limits, cardReadDeadline(since, this.options.timeoutMs)); budget.time(); const timeoutMs = budget.deadline - Date.now();
    if (!manifest) return (await observeIntegration({ ...this.options, timeoutMs }, this.limits, patch, starts, this.queue)).effective ?? null;
    const { lease, git } = await this.candidate(manifest.command, patch, timeoutMs); if (lease.workspace !== manifest.workspace) throw new WorkspacePatchError('PATCH_CORRUPT');
    return this.onBase(git, patch, manifest.schemaVersion === 2 ? manifest.effectiveBaseCommit : patch.baseCommit, budget, starts);
  }
  async preflight(patch: WorkspacePatch, head: string) {
    if (!this.queue || !this.options.baseRef) return null;
    const git = new GitCommand({ ...this.options, sourceRoot: this.prospective?.repository ?? this.options.sourceRoot });
    await git.custody();
    return this.onBase(git, patch, head, this.budget(), await this.starts?.(patch), 'probe');
  }
  private onBase(git: GitCommand, patch: WorkspacePatch, base: string, budget: SnapshotBudget, starts?: PatchStarts | null, prepare: boolean | 'probe' = false) {
    return assertIntegrationBase(args => git.raw(args, budget.deadline), patch, base, budget, starts,
      this.queue && this.options.baseRef ? privateTextMerge(git, budget, prepare) : undefined);
  }
  private async expected(command: IntegrationIntent['command'], patch: WorkspacePatch, baseCommit: string, prepare = false) {
    const { lease, git } = await this.candidate(command, patch), { patch: effective } = await this.onBase(git, patch, baseCommit, this.budget(), await this.starts?.(patch), prepare);
    const listing = parseBaseListing(await git.run(['ls-tree', '-r', '-z', '-l', '--full-tree', baseCommit]), this.budget()); const algorithm = hashAlgorithmOf(baseCommit);
    assertIntegrationBefore(listing, algorithm, effective);
    return { lease, listing, algorithm, effective };
  }
  async prepare(intent: IntegrationIntent, patch: WorkspacePatch): Promise<IntegrationManifest> {
    const observation = await this.observe(patch);
    if (observation.digest !== intent.observation) throw new WorkspacePatchError('PATCH_CONFLICT');
    await this.directory(this.options.workspaceRoot);
    const parent = join(this.options.workspaceRoot, 'integrations');
    await makePrivateDirectory(parent); await this.directory(parent);
    // Exclusive directory is a second fence against unknown filesystem residue.
    await mkdir(this.location(intent.command), { mode: 0o700 });
    const actual = await observeIntegration(this.options, this.limits, patch, await this.starts?.(patch) ?? null, this.queue);
    const lease = await this.broker(intent.command, patch).allocate({ schemaVersion: 1, identity: intent.command.identity, baseCommit: actual.head });
    if (this.prospective) {
      await copyPrivateCommit(this.options, this.prospective.repository, lease.workspace, observation.head, actual.head);
      await new GitCommand({ ...this.options, sourceRoot: lease.workspace }).run(['checkout', '--detach', observation.head]);
    }
    const { listing, algorithm, effective } = await this.expected(intent.command, patch, observation.head, true);
    const kept = new Set(effective.changes.map(change => change.path));
    const initial = await readWorkspace(lease.workspace, this.budget(), { listing, algorithm, keep: kept });
    const snapshot = prepareIntegrationSnapshot(listing, algorithm, effective, initial);
    await applyWorkspacePatchChanges(lease.workspace, effective.changes);
    return { schemaVersion: 2, kind: 'integration-candidate', baseCommit: patch.baseCommit, effectiveBaseCommit: observation.head, command: intent.command, patch: intent.patch,
      observation: intent.observation, workspace: lease.workspace, snapshotDigest: snapshotDigest(snapshot), application: 'candidate-only' };
  }
  async verify(manifest: IntegrationManifest, patch: WorkspacePatch) {
    if (manifest.schemaVersion === 2 && manifest.baseCommit !== patch.baseCommit) throw new WorkspacePatchError('PATCH_CORRUPT');
    const { lease, listing, algorithm, effective } = await this.expected(manifest.command, patch, manifest.schemaVersion === 2 ? manifest.effectiveBaseCommit : patch.baseCommit);
    if (lease.workspace !== manifest.workspace) throw new WorkspacePatchError('PATCH_CORRUPT');
    for (let pass = 0; pass < 2; pass++) {
      const current = await readWorkspace(lease.workspace, this.budget(), { listing, algorithm, keep: new Set(effective.changes.map(change => change.path)) });
      assertIntegrationSnapshot(listing, algorithm, effective, current);
      if (snapshotDigest(current) !== manifest.snapshotDigest) throw new WorkspacePatchError('PATCH_CONFLICT');
    }
  }
}
