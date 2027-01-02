import { workSecretContext } from '#composition/core/secrets/index.js';
import { stripVTControlCharacters } from 'node:util';
import { resolve } from 'node:path';
import { userInfo } from 'node:os';
import { DockerSupervisor, executionTaskHiddenPaths, resolveDockerReadOnlyMounts, resolveGitWorkTarget, scanWorkerTree, withAttemptCopy, workerTreeViews, workspaceReadResultBytes } from '#adapters/index.js';
import { agentToolResult, decideWorkerCheck, startPermitCheck, workerCheckChanged, workerCheckTool, WORKER_TREE_SCAN_ADMISSION, type SandboxRequest } from '#engine/index.js';
import type { AgentToolOutcome, AgentToolSpec, RunSnapshot } from '#domain/index.js';
import { getConfigKnownSecrets, prepareProductDirectory, productResourcePath, redactForRecord, type ConfigLoadOptions, type ProductResource } from '#platform/index.js';
import { configuredWorkerCheck, loadConfiguredStandingStart } from '#composition/core/runs/index.js';
import { loadConfiguredScopeContext, withScopeAudit } from '#composition/core/scoped-request/index.js';

/** The model reads these; like every tool answer they are not catalog texts. */
const NOT_ALLOWED = 'this call is not allowed; nothing ran. Do not repeat it: go on with the allowed tools and report what you could not do; a check you could not run keeps its role and has outcome "not-run"';
const REFUSED = `this job runs without asking a person, and ${NOT_ALLOWED}`, UNREADABLE = `deckent could not read how this job was started, so nobody is asked, and ${NOT_ALLOWED}`;
/** Bytes one character can take, so that a cut by characters stays within the byte bound. */
const UTF8_MOST = 4;
export type WorkerCheck = Readonly<{ spec: AgentToolSpec; authorize(): Promise<ReturnType<typeof decideWorkerCheck>>; run(args: Record<string, unknown>, timeoutMs: number, signal: AbortSignal): Promise<AgentToolOutcome> }>;
/** What a worker of a job nobody watches is told, and the one check its limit names. */
export type UnattendedWork = Readonly<{ refusal: string; check: WorkerCheck | null }>;

/** Null for a job a person started on its card: its worker's calls ask that person. A start that cannot be read gives nothing and waits for nobody. */
export async function openUnattendedWork(root: string, request: SandboxRequest, run: RunSnapshot, options: ConfigLoadOptions): Promise<UnattendedWork | null> {
  let start; try { start = await loadConfiguredStandingStart(root, run, options); } catch { return { refusal: UNREADABLE, check: null }; }
  if (!start) return null;
  const { scopeId, taskId } = request.identity, open = () => loadConfiguredScopeContext(root, scopeId, { ...options, force: true }, 'read');
  const c = await open();
  const sealed = await withScopeAudit(c, async audit => startPermitCheck(audit, scopeId, start.permitId), false, 'read').catch(() => null); if (!sealed) return { refusal: REFUSED, check: null };
  const spec = workerCheckTool(sealed.id), hidden = executionTaskHiddenPaths(run.execution.tasks.find(row => row.taskId === taskId)!.profile);
  const notRun = (why: string) => agentToolResult({ status: 'error' as const, text: `[deckent] run_check: not run (${why}); this is no result` }, 'ordinary', true);
  return { refusal: REFUSED, check: { spec,
    async authorize() {
      try { const now = await open(); return await withScopeAudit(now, async audit => decideWorkerCheck(audit, now.document, { scopeId, permitId: start.permitId, principal: now.principal }), false, 'read'); }
      catch { return { decision: 'deny', revision: 'unknown' }; }
    },
    async run(args, timeoutMs, signal) {
      if (args.check !== sealed.id) return notRun(`the only registered check is "${sealed.id}"`);
      const until = Date.now() + timeoutMs;
      try {
        const { config, layout } = await workSecretContext(await open(), options), current = configuredWorkerCheck(config), execution = config.execution, known = getConfigKnownSecrets(config);
        if (current?.sealed.digest !== sealed.digest) return notRun('the installation changed this check after the person drew the limit');
        if (!execution?.docker) return notRun('Docker is not configured here');
        const { profile } = current, workspaceRoot = await prepareProductDirectory(layout, 'workspaces'), os = userInfo();
        const readOnlyMounts = profile.readOnlyMounts?.length ? await resolveDockerReadOnlyMounts(root, profile.readOnlyMounts, [layout.root, ...(Object.keys(layout.resources) as ProductResource[]).map(name => productResourcePath(layout, name))]) : undefined;
        const docker = new DockerSupervisor({ ...profile.options, executable: execution.docker.executable, workspaceRoot, uid: os.uid, gid: os.gid, ...(readOnlyMounts ? { readOnlyMounts } : {}) });
        const git = { ...execution.git, ...(await resolveGitWorkTarget(resolve(root), execution, layout)).git, workspaceRoot };
        return await withAttemptCopy(request.identity, git, { ...config.artifacts.patchPreview, maxBytes: config.artifacts.maxBytes }, hidden, async copy => {
          signal.throwIfAborted();
          // The worker may have changed the script that runs, and what it prints reaches the model: this tree passes the same scan as the worker's own.
          const gate = execution.secretGate, views = workerTreeViews(copy.workspace, readOnlyMounts, { inputs: [], handoffInputs: [] }, profile.argv), cacheDirectory = await prepareProductDirectory(layout, 'treeScanCache');
          const scan = await WORKER_TREE_SCAN_ADMISSION.admit(gate, () => scanWorkerTree(views, { ...gate, cacheDirectory, checkoutRoot: git.sourceRoot, gitExecutable: git.gitExecutable }, known, () => { signal.throwIfAborted(); return Date.now(); })); // its clock is read at every step
          if (scan.status !== 'clean') return notRun('the copy holds a protected file or a secret, or could not be scanned');
          // The bridge stops waiting at `until`; the container and its removal end before that.
          const left = Math.min(profile.options.deadlineMs, until - Date.now() - 2 * profile.options.controlTimeoutMs);
          if (left <= 0) return notRun('no time was left');
          const result = await docker.check({ ...request, identity: copy.identity, workspace: copy.workspace, argv: profile.argv }, left, signal);
          const output = redactForRecord(stripVTControlCharacters([result.stdout, result.stderr].filter(Boolean).join('\n')), known), most = Math.floor(workspaceReadResultBytes(config.service.responseMaxBytes) / UTF8_MOST);
          const shown = output.length > most ? `[deckent] only the end of the output is shown\n${output.slice(-most)}` : output;
          if (result.kind === 'uncertain') return agentToolResult({ status: 'error' as const, text: `[deckent] run_check: unknown (its container ${result.container} could not be proven removed and may still run); this is no result, and the check does not start again until it is gone` }, 'uncertain');
          if (result.kind === 'none') return notRun(`${signal.aborted ? 'it was cancelled' : result.reason === 'deadline' ? 'it did not finish in time' : result.reason === 'output' ? 'it wrote more output than allowed' : 'Docker or its image is not available'}${shown ? `; output so far:\n${shown}\n[deckent] end of output` : ''}`);
          const touched = workerCheckChanged(profile.argv, copy.changed, copy.inBase);
          return agentToolResult({ status: 'ok' as const, text: `[deckent] run_check: ${result.exitCode === 0 ? 'passed' : `failed (exit code ${result.exitCode})`}; check ${sealed.id}@${sealed.version}, ${copy.changed.length} changed files, tree ${copy.digest.slice(0, 12)}. It does not replace the check before delivery.${touched.length ? ` Weigh this result with care: this job changed the code of this check (${touched.join(', ')}).` : ''}\n${shown}` }, 'ordinary', true);
        }, signal);
      } catch { return signal.aborted ? notRun('it was cancelled') : notRun('the copy of your changes or the container could not be prepared'); }
    } } };
}
