import { workerApprovalExpirySchema, type WorkerApprovalExpiry } from '#domain/index.js';
import { approvalRequestDigest, verifyApproval, agentToolResult } from '#engine/index.js';
import { nativeWorkerToolFloor } from './worker-floor.js';
import { workerToolCardSummary, nativeWorkerToolLifetime, type ToolSessionPort } from '#capabilities/index.js';
import { ErrorRegistry, SystemTrustedClock, sha256, redactForRecord, resolveLocale, type ConfigLoadOptions } from '#platform/index.js';
import { runDurableAgentTurn, requestAgentToolApproval, settleAgentToolApproval, agentToolApprovalLeft,
  prepareApprovalPreview, projectModelIngressField, agentToolApprovalFacts, AgentToolPolicyAuthorization, type AgentTurnPorts } from '#engine/index.js';
import { projectEditArea, WORKSPACE_EDIT_TOOL_SPECS, RUN_SHELL_TOOL_SPEC,
  isSelfSourceWriteFloored, agentProductStateDeny, agentGlobalStateRoots,
  sealedRootEntryRefused, sandboxWriteSetRoot, readTerminalShellConfig,
  keepFullPreview, dropFullPreview, LocalOsSessionAuthority, openSqliteAgentTurnStore, openSqliteApprovalStore, openLocalIntegrityAuthority, type NativeCliWorkerPorts } from '#adapters/index.js';
import { chatTurnApprovalPreview, describeAgentCall, createAgentCallApprovals, createAgentCallDecisions, createAgentFileEdits, createAgentShell } from '#composition/core/agent-turn/index.js';
import { recheckNativeWorkerUse } from '#composition/core/runs/index.js';
import type { UnattendedWork } from './worker-check.js';
import { relative } from 'node:path';
import { agentWorkspaceDeny, createWorkspaceScope } from '#adapters/index.js';

// Only a read may relinquish the turn queue on cancellation. Never detach an effect or its settlement.
async function cancellableRead<T>(signal: AbortSignal, read: () => Promise<T>): Promise<T> {
  signal.throwIfAborted();
  let stop!: () => void;
  const cancelled = new Promise<never>((_, reject) => { stop = () => reject(signal.reason); });
  signal.addEventListener('abort', stop, { once: true });
  try { return await Promise.race([read(), cancelled]); }
  finally { signal.removeEventListener('abort', stop); }
}

type OpenTools = NativeCliWorkerPorts['openTools'];
/** The K1 coordinator owns proposals and durable settlement. The model CLI never receives this workspace. */
export async function openConfiguredNativeWorkerTools(root: string, request: Parameters<OpenTools>[0], binding: Parameters<OpenTools>[1],
  signal: AbortSignal, resources: Parameters<OpenTools>[3], options: ConfigLoadOptions, plan: import('#domain/index.js').RunExecutionSnapshot['workerMode'] | null = null,
  onRefusalAuditLoss?: (loss: 'refusal-audit-loss') => void, restarted = false,
  unattended: UnattendedWork | null = null): Promise<ToolSessionPort> {
  const { scopeId, generation, runId, taskId, attemptId } = request.identity, turnId = sha256(JSON.stringify(request.identity));
  const { current, context, person, env, known, workspace, inputs, authority, selfSource, writeFloor, sandbox, sandboxes } = await nativeWorkerToolFloor(root, request, binding, resources, options);
  const clock = new SystemTrustedClock();
  const sessions = () => LocalOsSessionAuthority.create(context.principal.scopeIds, context.config.approvals.sessionTtlMs, clock);
  const sealed = resources.sealedNodeModules, editScope = sealed ? await createWorkspaceScope(request.workspace, [
    ...agentWorkspaceDeny(request.workspace, context.layout, false, env), relative(request.workspace, sealed.lockfile),
    relative(request.workspace, sealed.target), `${relative(request.workspace, sealed.target)}/**`,
  ]) : workspace.scope;
  const producer = { kind: 'attempt' as const, identity: request.identity };
  const edits = createAgentFileEdits({ producer, area: projectEditArea(editScope, sandbox.hardFloor.editDenied), context, sessions, scopeId, turnId, authority, locale: resolveLocale(undefined, options.env ?? process.env, context.config.language),
    selfSource: selfSource ? isSelfSourceWriteFloored : () => false });
  const shell = createAgentShell({ producer, worker: true, ...(resources.observe ? { measure: resources.observe.shell } : {}), scope: { ...workspace.scope, editDenied: sandbox.hardFloor.editDenied }, context, sessions, scopeId, turnId, config: readTerminalShellConfig(context.config as unknown as Record<string, unknown>),
    channel: { signal, emit() {}, async drained() { return false; }, room: () => context.config.service.responseMaxBytes }, scratch: null, sandboxes, profile: current.profile,
    globalStateRoots: agentGlobalStateRoots([env, process.env]), productState: agentProductStateDeny(request.workspace, context.layout, env), authority,
    selfSource, writeFloor, writeSetRoot: () => sandboxWriteSetRoot(request.workspace, context.layout, env), sealed: sealedRootEntryRefused(request.workspace, sandbox.hardFloor) });
  const tools = [...workspace.specs, ...WORKSPACE_EDIT_TOOL_SPECS, RUN_SHELL_TOOL_SPEC, ...(unattended?.check ? [unattended.check.spec] : [])], describe = describeAgentCall;
  const approvals = createAgentCallApprovals({ context, clock, scopeId, turnId, describe });
  const decisions = createAgentCallDecisions({ context, clock, scopeId, turnId, edits: () => edits, shell, approvals, fetch: null, person, requireFreshApproval: restarted, origin: { kind: 'run', ceiling: plan }, attempt: { runId, taskId, attemptId, generation } });
  const store = await openSqliteAgentTurnStore(await context.path(), context.config.storage.sqlite, 'forbid');
  const lifetime = nativeWorkerToolLifetime();
  let failure: 'approval-expired' | null = null;
  let expiry: WorkerApprovalExpiry | undefined;
  // Nobody watches a job that started without asking: a call that would ask is refused at once. One a person restarted has that person again.
  const check = unattended?.check, checks = (tool: { readonly name: string }) => check?.spec.name === tool.name;
  const ports: AgentTurnPorts = {
    async invokeRound() { throw ErrorRegistry.createError('NATIVE_AGENT_BRIDGE_UNAVAILABLE'); },
    async invokeAgent(input) { lifetime.ready(input.session); await lifetime.finished;
      return { status: 'responded', content: '', reasoning: '', toolCalls: [], finish: 'stop', usage: null }; },
    async authorize(tool, args, call) {
      if (!checks(tool)) return decisions.authorize(tool, args, call);
      const decided = await check!.authorize(); if (decided.decision === 'deny') decisions.proposal(tool, args, call, decided); // sealed with the turn's other refusals
      return decided.decision;
    },
    refusal: decisions.coordinatorRefusal,
    prepare: async (tool, args) => tool.toolClass === 'shell' || tool.toolClass === 'edit' ? decisions.prepare(tool, args) : Promise.resolve({ ok: true }), describe,
    ...(unattended && !restarted ? { unattended: unattended.refusal } : { async requestApproval(input, callSignal) {
      if (callSignal.aborted) return 'cancelled';
      // A worker's finished result has no asking chat to show its text in: it stays withheld, with no card and no "effect not entered" record.
      if (input.purpose.kind !== 'execute') return 'policy-deny';
      const journal = openSqliteApprovalStore(await context.path(), context.config.storage.sqlite);
      let kept: string | null = null;
      try {
        const integrity = await openLocalIntegrityAuthority(context.layout, context.config.approvals.keyFile, true), policy = await context.policy.load();
        const started = clock.sample(), { id, issuer, subject: actor } = context.principal;
        const raw = edits.preview(input.tool.name, input.args) ?? shell.previewText(input.tool.name, input.args) ?? chatTurnApprovalPreview(input.tool.name, input.args);
        const preview = await prepareApprovalPreview(raw, async text => kept = await keepFullPreview(context.layout, sha256(`${turnId}\0${input.round}\0${input.index}`), text), { redact: text => redactForRecord(text, known), known, crlf: input.tool.toolClass === 'edit', args: input.args });
        const record = requestAgentToolApproval(journal.store, integrity, { scopeId, requester: { id, issuer, subject: actor },
          origin: { kind: 'worker-tool-call', identity: request.identity, turnId, resourceDigest: sha256(input.target ?? '(no target)'), argsDigest: input.argsDigest },
          preview: { schemaVersion: 1, argsDigest: input.argsDigest, text: projectModelIngressField(preview.text).modelText, cut: preview.cut },
          subject: approvals.subject(input, input.tool, input.target, input.argsDigest), facts: agentToolApprovalFacts(policy, scopeId, decisions.cell(input.tool, input.args)),
          policyRevision: policy.revision, summary: workerToolCardSummary({ identity: request.identity, turnId, tool: input.tool.name, resource: preview.text ? redactForRecord(input.target ?? '(no target)', known) : '—', resourceDigest: sha256(input.target ?? '(no target)'), argsDigest: input.argsDigest }),
          createdAt: started.wallMs, expiresAt: started.wallMs + context.config.approvals.requestTtlMs });
        const answer = await settleAgentToolApproval(journal.store, integrity, record, clock, callSignal, started, { ...(input.personDenied ? { personDenied: input.personDenied } : {}),
          recheck: async () => { await recheckNativeWorkerUse(root, scopeId, binding, options); return await new AgentToolPolicyAuthorization(context.policy).decide(input.tool, scopeId, context.principal) !== 'deny'; },
          refused: () => decisions.refusedAfterApproval(input.tool, input.args, { round: input.round, index: input.index, callId: input.call.id }, policy.revision),
          allowed: approval => approvals.allowed(input, approval) });
        const outcome = typeof answer === 'string' ? answer : answer.outcome;
        const sampled = clock.sample(), due = agentToolApprovalLeft(record.request.expiresAt, started, sampled) <= 0;
        const bridge = callSignal.aborted && callSignal.reason?.name === 'TimeoutError';
        if (outcome === 'expired' || outcome === 'cancelled' && (bridge || due)) {
          failure = 'approval-expired';
          const current = verifyApproval(journal.store.load(scopeId, record.request.approvalId), integrity);
          if (!signal.aborted && (bridge || due) && current.status !== 'pending' && current.decision?.decision !== 'deny'
            && approvalRequestDigest(current.request) === approvalRequestDigest(record.request)) {
            expiry = workerApprovalExpirySchema.parse({ schemaVersion: 1, identity: request.identity, turnId, callId: input.call.id,
              round: input.round, index: input.index, approvalId: record.request.approvalId, requestDigest: approvalRequestDigest(record.request),
              actionDigest: record.request.actionDigest, observedAt: sampled.wallMs, enteredEffect: false,
              operationKey: input.tool.toolClass === 'shell' ? null : sha256(JSON.stringify(['worker-operation:1', scopeId, runId, taskId, input.tool.name, input.tool.version, input.argsDigest])),
              cause: current.decision ? 'admission-expired' : due ? 'request-deadline' : 'bridge-deadline' });
          }
        }
        return answer;
      } finally { journal.close(); if (kept) await dropFullPreview(kept); }
    } } satisfies Pick<AgentTurnPorts, 'requestApproval'>),
    async execute(tool, args, callSignal, callId, execution) {
      const recheck = () => recheckNativeWorkerUse(root, scopeId, binding, options);
      if (tool.toolClass === 'read') return cancellableRead(callSignal, async () => {
        await recheck();
        callSignal.throwIfAborted();
        const result = await inputs.read(tool.name, args, callSignal) ?? await workspace.execute(tool.name, args, callSignal,
          reason => decisions.observeCall(tool, args, { ...execution, callId }, { basis: 'workspace-read-guard', reason, role: 'workspace-path', operationClass: 'read' }));
        return agentToolResult({ ...result, text: redactForRecord(result.text, known) }, result);
      });
      if (checks(tool)) { await recheck(); return check!.run(args, context.config.approvals.requestTtlMs, callSignal); }
      if (tool.toolClass !== 'edit' && tool.toolClass !== 'shell') throw ErrorRegistry.createError('NATIVE_AGENT_BRIDGE_UNAVAILABLE');
      await recheck();
      const result = await decisions.execute(tool, args, execution, callId, (gate, authority, writes, track) => tool.toolClass === 'edit'
          ? resources.observe ? resources.observe.edit(() => edits.apply(tool.name, args, execution, gate)) : edits.apply(tool.name, args, execution, gate)
          : shell.apply(tool.name, args, callSignal, callId, execution, gate, authority, writes, track));
      return agentToolResult({ ...result, text: redactForRecord(result.text, known) }, result);
    }, now: Date.now,
  };
  const turn = runDurableAgentTurn({ claim: { scopeId, turnId, principalKey: `${context.principal.issuer}\0${context.principal.subject}`,
    requestDigest: sha256(JSON.stringify({ identity: request.identity, workspace: workspace.scope.root, binding, tools,
      ...(sealed ? { packageListDigest: sealed.digest } : {}) })), claimedAtMs: Date.now() },
    messages: [], tools, nativeSession: { schemaVersion: 1, turnId, generation, tools, readToolTimeoutMs: context.config.runRuntime.readToolTimeoutMs, approvalTtlMs: context.config.approvals.requestTtlMs }, signal,
    admission: { outputReserveTokens: 0, safetyReserveTokens: 0, requestMaxBytes: context.config.service.inputMaxBytes }, emit() {} }, store, ports)
    .then(result => { if (!result.recorded || result.replayed) throw ErrorRegistry.createError('NATIVE_WORKER_EFFECTS_UNKNOWN'); return result; })
    .finally(async () => { try {
      const policyRecorded = await decisions.flush();
      const loss = await decisions.flushRefusals();
      if (loss) try { onRefusalAuditLoss?.(loss); } catch { /* diagnostic delivery is best effort */ }
      if (!policyRecorded) throw ErrorRegistry.createError('NATIVE_WORKER_EFFECTS_UNKNOWN'); } finally { store.close(); } });
  // Cancellation before K1 reaches invokeAgent must not leave an unresolved openTools promise.
  void turn.then(() => lifetime.failed(ErrorRegistry.createError('NATIVE_AGENT_BRIDGE_UNAVAILABLE')), lifetime.failed);
  const session = await lifetime.opened;
  return { ...session, workerApprovalExpiry: () => expiry, terminalFailure: () => failure, propose: async (...args) => {
    if (failure) throw ErrorRegistry.createError('APPROVAL_EXPIRED'); return session.propose(...args); }, cancel: () => lifetime.close(() => session.cancel(), turn), revoke: () => lifetime.close(() => session.revoke(), turn) };
}
