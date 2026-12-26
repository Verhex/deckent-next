import { isCodedError, isAuthorizationRefusal, PERSON_AUTHORIZATION_REFUSALS } from '#platform/index.js';
import type { SurfaceSnapshotAccess, SurfacePublicationKind, RunView, WorkerObservationReport } from '#engine/index.js';
import type { WorklineLedgerPorts, WorklineSurfaceSnapshot, WorklineApproval } from '#surfaces/core/terminal-ledger/index.js';

export function withSurfaceSnapshot(ports: WorklineLedgerPorts, access: (() => Promise<SurfaceSnapshotAccess | null>) | undefined): WorklineLedgerPorts {
  if (!access) return ports;
  let live: { policy: string | undefined; binding: string; read: (ports: WorklineLedgerPorts) => Promise<readonly RunView[]> } | undefined;
  return { ...ports, readSurfaceSnapshot: async (kinds: readonly SurfacePublicationKind[], signal: AbortSignal, runs?: Readonly<{ also: readonly string[] }>): Promise<WorklineSurfaceSnapshot> => {
    const denied = new Set<SurfacePublicationKind>();
    const admitted = signal.aborted ? null : await access();
    const data: { runs?: readonly RunView[]; workers?: WorkerObservationReport; approvals?: readonly WorklineApproval[]; approvalsTruncated?: boolean } = {};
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
          if (!runs && (current.policy === undefined || live?.binding !== current.binding || live.policy !== current.policy)) live = { policy: current.policy, binding: current.binding, read: reads.runViewsForLiveList() };
          data.runs = runs ? await reads.loadUnfinishedRunViews(ports, runs.also) : await live!.read(ports);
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
    const allowed = admitted && current?.binding === admitted.binding ? current.kinds : [];
    for (const kind of kinds) if (!allowed.includes(kind)) denied.add(kind);
    return { scopeId: ports.scopeId, denied: [...denied],
      ...(!denied.has('run') && data.runs ? { runs: data.runs } : {}),
      ...(!denied.has('worker') && data.workers ? { workers: data.workers } : {}),
      ...(!denied.has('approval') && data.approvals ? { approvals: data.approvals, approvalsTruncated: data.approvalsTruncated } : {}) };
  } };
}
