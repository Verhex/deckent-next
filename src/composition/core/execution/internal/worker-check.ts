import { stripVTControlCharacters } from 'node:util';
import { resolve } from 'node:path';
import { userInfo } from 'node:os';
import { DockerSupervisor, executionTaskHiddenPaths, resolveDockerReadOnlyMounts, resolveGitWorkTarget, scanWorkerTree, withAttemptCopy, workerTreeViews, workspaceReadResultBytes } from '#adapters/index.js';
import { agentToolResult, startPermitCheck, workerCheckAllowed, workerCheckTool, WORKER_TREE_SCAN_ADMISSION, type SandboxRequest } from '#engine/index.js';
import type { AgentToolOutcome, AgentToolSpec, RunSnapshot } from '#domain/index.js';
import { getConfigKnownSecrets, prepareProductDirectory, productResourcePath, redactForRecord, type ConfigLoadOptions, type ProductResource } from '#platform/index.js';
import { configuredWorkerCheck, loadConfiguredStandingStart } from '#composition/core/runs/index.js';
import { loadConfiguredScopeContext, withScopeAudit } from '#composition/core/scoped-request/index.js';

/** The model reads these; like every tool answer they are not catalog texts. */
const REFUSED = 'this job runs without asking a person, and this call is not allowed; nothing ran. Do not repeat it: go on with the allowed tools and report what you could not do';
const CHECKED_AGAIN = 'deckent checks this work again before delivery: report a check you could not run with role "exploratory" and outcome "not-run", never as passed';
/** Bytes one character can take, so that a cut by characters stays within the byte bound. */
const UTF8_MOST = 4;
export type WorkerCheck = Readonly<{ spec: AgentToolSpec; authorize(): Promise<'allow' | 'deny'>; run(args: Record<string, unknown>, timeoutMs: number, signal: AbortSignal): Promise<AgentToolOutcome> }>;
/** What a worker of a job nobody watches is told, and the one check its limit names. */
export type UnattendedWork = Readonly<{ refusal: string; check: WorkerCheck | null }>;

/** Null for a job a person started on its card: its worker's calls ask that person. */
export async function openUnattendedWork(root: string, request: SandboxRequest, run: RunSnapshot, options: ConfigLoadOptions): Promise<UnattendedWork | null> {
  const start = await loadConfiguredStandingStart(root, run, options); if (!start) return null;
  const { scopeId, taskId } = request.identity, open = () => loadConfiguredScopeContext(root, scopeId, { ...options, force: true }, 'read');
  const c = await open(), again = c.config.execution?.adoption.verification?.required === true ? `. ${CHECKED_AGAIN}` : '', refusal = REFUSED + again;
  const sealed = await withScopeAudit(c, async audit => startPermitCheck(audit, scopeId, start.permitId), false, 'read').catch(() => null); if (!sealed) return { refusal, check: null };
  const spec = workerCheckTool(sealed.id), hidden = executionTaskHiddenPaths(run.execution.tasks.find(row => row.taskId === taskId)!.profile);
  const notRun = (why: string) => agentToolResult({ status: 'error' as const, text: `[deckent] run_check: not run (${why}); this is no result${again}` }, 'ordinary', true);
  return { refusal, check: { spec,
    async authorize() {
      try { const now = await open(); return await withScopeAudit(now, async audit => workerCheckAllowed(audit, now.document, { scopeId, permitId: start.permitId, principal: now.principal }), false, 'read') ? 'allow' : 'deny'; }
      catch { return 'deny'; }
    },
    async run(args, timeoutMs, signal) {
      if (args.check !== sealed.id) return notRun(`the only registered check is "${sealed.id}"`);
      const until = Date.now() + timeoutMs;
      try {
        const { config, layout } = await open(), current = configuredWorkerCheck(config), execution = config.execution, known = getConfigKnownSecrets(config);
        if (current?.sealed.digest !== sealed.digest) return notRun('the installation changed this check after the person drew the limit');
        if (!execution?.docker) return notRun('Docker is not configured here');
        const { profile } = current, workspaceRoot = await prepareProductDirectory(layout, 'workspaces'), os = userInfo();
        const readOnlyMounts = profile.readOnlyMounts?.length ? await resolveDockerReadOnlyMounts(root, profile.readOnlyMounts, [layout.root, ...(Object.keys(layout.resources) as ProductResource[]).map(name => productResourcePath(layout, name))]) : undefined;
        const docker = new DockerSupervisor({ ...profile.options, executable: execution.docker.executable, workspaceRoot, uid: os.uid, gid: os.gid, ...(readOnlyMounts ? { readOnlyMounts } : {}) });
        const git = { ...execution.git, ...(await resolveGitWorkTarget(resolve(root), execution, layout)).git, workspaceRoot };
        return await withAttemptCopy(request.identity, git, { ...config.artifacts.patchPreview, maxBytes: config.artifacts.maxBytes }, hidden, async copy => {
          // The worker may have changed the script that runs, and what it prints reaches the model: this tree passes the same scan as the worker's own.
          const gate = execution.secretGate, views = workerTreeViews(copy.workspace, readOnlyMounts, { inputs: [], handoffInputs: [] }, profile.argv), cacheDirectory = await prepareProductDirectory(layout, 'treeScanCache');
          const scan = await WORKER_TREE_SCAN_ADMISSION.admit(gate, () => scanWorkerTree(views, { ...gate, cacheDirectory, checkoutRoot: git.sourceRoot }, known));
          if (scan.status !== 'clean') return notRun('the copy holds a protected file or a secret, or could not be scanned');
          // The bridge stops waiting at `until`; the container and its removal end before that.
          const left = Math.min(profile.options.deadlineMs, until - Date.now() - 2 * profile.options.controlTimeoutMs);
          if (left <= 0) return notRun('no time was left');
          const result = await docker.check({ ...request, identity: copy.identity, workspace: copy.workspace, argv: profile.argv }, left, signal);
          const output = redactForRecord(stripVTControlCharacters([result.stdout, result.stderr].filter(Boolean).join('\n')), known), most = Math.floor(workspaceReadResultBytes(config.service.responseMaxBytes) / UTF8_MOST);
          const shown = output.length > most ? `[deckent] only the end of the output is shown\n${output.slice(-most)}` : output;
          if (result.kind === 'none') return notRun(`${signal.aborted ? 'it was cancelled' : result.reason === 'deadline' ? 'it did not finish in time' : result.reason === 'output' ? 'it wrote more output than allowed' : 'Docker or its image is not available, or the container could not be proven removed'}${shown ? `; output so far:\n${shown}\n[deckent] end of output` : ''}`);
          return agentToolResult({ status: 'ok' as const, text: `[deckent] run_check: ${result.exitCode === 0 ? 'passed' : `failed (exit code ${result.exitCode})`}; check ${sealed.id}@${sealed.version}, ${copy.changed} changed files, tree ${copy.digest.slice(0, 12)}. It does not replace the check before delivery.\n${shown}` }, 'ordinary', true);
        });
      } catch { return signal.aborted ? notRun('it was cancelled') : notRun('the copy of your changes or the container could not be prepared'); }
    } } };
}
