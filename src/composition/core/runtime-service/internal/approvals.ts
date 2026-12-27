import type { LocalPeerIdentity } from '#adapters/index.js';
import type { ConfigLoadOptions } from '#platform/index.js';
import { RuntimeServiceProtocolError, approvalResultForProtocol, approvalSubjectsHiddenFromProtocol, runtimeServiceResultCapacity, type RuntimeServiceRequest,
  clearSessionStandingSchema, sessionStandingClearanceSchema, SessionStanding, type SessionApprovalAnswers, type TurnDecisionCapabilities } from '#engine/index.js';
import { loadPeerInvocationContext } from '#composition/core/model-invocation/index.js';
import { attendedWorkerApprovalInput } from './operations.js';
import { configuredApproval } from '#composition/core/approvals/index.js';
import type { startApprovedRunProposal } from '#composition/core/runs/index.js';

type AllowedStart = Parameters<typeof startApprovedRunProposal>[1];
/** Runtime approval operations, answered in the request's protocol shape (C12 G1/G2: a released client never receives a record it cannot parse). */
export async function executeRuntimeApproval(projectRoot: string, request: RuntimeServiceRequest,
  peer: LocalPeerIdentity, responseMaxBytes: number, options: ConfigLoadOptions, decisions?: TurnDecisionCapabilities, answers?: SessionApprovalAnswers,
  /** Starts the job a person just allowed; it reports its own failure and never rejects, since the decision is already recorded. */ start?: (record: AllowedStart) => Promise<void>) {
  if (request.operation === 'clearSessionStanding') {
    if (!request.delivery || !answers) throw new RuntimeServiceProtocolError('RUNTIME_SERVICE_DELIVERY_INVALID');
    const input = clearSessionStandingSchema.parse(request.input);
    const context = await loadPeerInvocationContext(projectRoot, input.scopeId, options, peer, 'write');
    const result = sessionStandingClearanceSchema.parse({ ...input, cleared: true });
    if (Buffer.byteLength(JSON.stringify(result)) > runtimeServiceResultCapacity(request.requestId, responseMaxBytes, request.delivery.maxResultBytes)) throw new RuntimeServiceProtocolError('RUNTIME_SERVICE_RESPONSE_LIMIT');
    answers.clear(SessionStanding.sessionKey(input.scopeId, context.principal, input.sessionId));
    return result;
  }
  const actions = { listApprovals: 'list', inspectApproval: 'inspect', decideApproval: 'decide', renewApproval: 'renew' } as const;
  if (!(request.operation in actions) || !request.delivery) throw new RuntimeServiceProtocolError('RUNTIME_SERVICE_DELIVERY_INVALID');
  const capacity = runtimeServiceResultCapacity(request.requestId, responseMaxBytes, request.delivery.maxResultBytes);
  const action = actions[request.operation as keyof typeof actions];
  // Subjects the client cannot parse are excluded in the page selection (LIMIT counts visible records) and the capacity applies to that page.
  const view = { excludeSubjects: approvalSubjectsHiddenFromProtocol(request.schemaVersion) };
  const input = action === 'decide' ? await attendedWorkerApprovalInput(projectRoot, request.input, peer, options, decisions) : request.input;
  let allowed: AllowedStart | undefined;
  try {
    return approvalResultForProtocol(request.schemaVersion, action, await configuredApproval(projectRoot, action, input, options, peer, capacity, view, decisions, answers, record => {
      // A chat turn that waits for this card sends its own command again (`propose_work`); the service adds no second start.
      if (!decisions?.holds(record.request.scopeId, record.request.approvalId)) allowed = record;
    }));
  } finally { if (allowed) await start?.(allowed); } // before the answer, so the caller's next read shows what became of the job
}
