import { isCodedError, isAuthorizationRefusal, PERSON_AUTHORIZATION_REFUSALS } from '#platform/index.js';
import type { SurfaceSnapshotAccess, SurfacePublicationKind, RunView, WorkerObservationReport } from '#engine/index.js';
import type { WorklineLedgerPorts, WorklineSurfaceSnapshot, WorklineApproval } from '#surfaces/core/terminal-ledger/index.js';

/** An admission without its policy content is never the same as another one. */
const sameAccess = (one: SurfaceSnapshotAccess | null | undefined, other: SurfaceSnapshotAccess | null | undefined) =>
  !!one && !!other && one.policy !== undefined && one.policy === other.policy && one.binding === other.binding;

export function withSurfaceSnapshot(ports: WorklineLedgerPorts, access: (() => Promise<SurfaceSnapshotAccess | null>) | undefined): WorklineLedgerPorts {
  if (!access) return ports;
  // Closed Runs' views of the last live read, only for the person, scope and policy content that held from its admission to its final check.
  type Live = { readonly access: SurfaceSnapshotAccess; readonly settled: ReadonlyMap<string, RunView> };
  let live: Live | undefined;
  return { ...ports, readSurfaceSnapshot: async (kinds: readonly SurfacePublicationKind[], signal: AbortSignal, runs?: Readonly<{ also: readonly string[] }>): Promise<WorklineSurfaceSnapshot> => {
    const denied = new Set<SurfacePublicationKind>();
    const admitted = signal.aborted ? null : await access();
    const data: { runs?: readonly RunView[]; workers?: WorkerObservationReport; approvals?: readonly WorklineApproval[]; approvalsTruncated?: boolean } = {};
    let read: Live | undefined;
    for (const kind of new Set(kinds)) {
      if (signal.aborted) break;
      const current = await access();
      if (!admitted || current?.binding !== admitted.binding || !current.kinds.includes(kind)) { denied.add(kind); continue; }
      if (signal.aborted) break;
      try {
        if (kind === 'worker') data.workers = await ports.listWorkers();
        // The terminal-ledger and approval-presentation barrels reach the Ink/React UI; the CLI entry graph reaches them only when a snapshot reads.
        if (kind === 'run') {
          const reads = await import('#surfaces/core/terminal-ledger/index.js');
          if (runs) data.runs = await reads.loadUnfinishedRunViews(ports, runs.also);
          else {
            const held = sameAccess(live?.access, current) ? live!.settled : undefined;
            let result = await reads.loadLiveRunViews(ports, held);
            if (sameAccess(admitted, current) && sameAccess(current, await access())) read = { access: current, settled: result.settled };
            // Reused views were admitted under a policy that no longer holds: every Run passes its own inspection again.
            else if (held?.size) result = await reads.loadLiveRunViews(ports);
            data.runs = result.views;
          }
        }
        if (kind === 'approval' && ports.listApprovalPage) {
          const scan = await (await import('#surfaces/core/approval-presentation/index.js')).scanPendingApprovals(ports.listApprovalPage, Date.now());
          data.approvals = scan.pending; data.approvalsTruncated = scan.truncated;
        }
      } catch (error) { const code = (error as { code?: unknown } | null)?.code;
        if (typeof code === 'string' && isCodedError(error, code) && isAuthorizationRefusal(code, { include: PERSON_AUTHORIZATION_REFUSALS })) denied.add(kind);
        else throw error;
      }
    }
    // Recheck all requested kinds after the awaits, including kinds read before a later revocation.
    const current = signal.aborted ? null : await access();
    if (data.runs && !runs) live = read && sameAccess(read.access, current) ? read : undefined;
    const allowed = admitted && current?.binding === admitted.binding ? current.kinds : [];
    for (const kind of kinds) if (!allowed.includes(kind)) denied.add(kind);
    return { scopeId: ports.scopeId, denied: [...denied],
      ...(!denied.has('run') && data.runs ? { runs: data.runs } : {}),
      ...(!denied.has('worker') && data.workers ? { workers: data.workers } : {}),
      ...(!denied.has('approval') && data.approvals ? { approvals: data.approvals, approvalsTruncated: data.approvalsTruncated } : {}) };
  } };
}
