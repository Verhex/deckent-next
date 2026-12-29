import { createRun, type RunSnapshot } from '#domain/index.js';
import type { MonitorLedgerAttempt, MonitorRunEvidence } from '#engine/index.js';
import { fixtureExecution } from './execution-registry.js';

export const identity = (taskId: string) => ({ runId: 'r', taskId, attemptId: 'a-' + taskId, scopeId: 's', layoutRevision: 'l', generation: 1 });
const input = { schemaVersion: 1 as const, task: 'work', acceptance: 'ok', scope: { paths: ['a.txt'] }, model: { channelId: 'c', modelId: 'm', auxiliaryModelIds: [] } };
export function accepted(tasks: readonly { id: string; work: boolean }[]): RunSnapshot {
  const plain = { schemaVersion: 2 as const, revision: 1, tasks: tasks.map(task => ({ id: task.id, kind: 'coding', dependencies: [], acceptanceCriteria: ['ok'] })),
    criterionDefinitions: [{ id: 'ok', version: 1, description: 'ok', evaluator: { id: 'process-exit', version: 1 }, parameters: {} }] };
  const created = createRun({ runId: 'r', scopeId: 's', layoutRevision: 'l' }, plain, 0, fixtureExecution(plain));
  // Work input is attached after admission, like the existing H1 fixture (the registry would demand a work-input template at creation).
  const base = { ...created, graph: { ...created.graph, schemaVersion: 3 as const, tasks: created.graph.tasks.map(task => tasks.find(value => value.id === task.id)!.work ? { ...task, workInput: input } : task) } };
  return { ...base, state: { kind: 'terminal', outcome: 'completed', reason: 'completed' }, bindings: tasks.map(task => ({ identity: identity(task.id), observedRevision: 3, observedKind: 'exited' as const })),
    progress: tasks.map(task => ({ taskId: task.id, phase: 'accepted' as const, unresolvedEffects: false, eligibility: { kind: 'immediate' as const } })) } as unknown as RunSnapshot;
}
export const done = (taskId: string, over: Partial<MonitorLedgerAttempt> = {}, dispatch: Partial<NonNullable<MonitorLedgerAttempt['dispatch']>> = {}): MonitorLedgerAttempt => ({ attemptId: 'a-' + taskId, generation: 1, observedKind: 'exited',
  observedRevision: 3, evaluationObserved: true, reservedAtMs: 100, sealedAtMs: 900, dispatch: { launch: 'granted', grantedAtMs: 200, outputRecorded: true,
    terminal: { exitCode: 0, signal: null, interrupted: false }, ...dispatch }, ...over });
export const evidence = (run: RunSnapshot, attempts: MonitorLedgerAttempt[], delivery?: MonitorRunEvidence['run']['delivery']): MonitorRunEvidence => ({
  run: { snapshot: run, poolId: 'p', admitted: true, createdAtMs: 50, attempts, ...(delivery !== undefined ? { delivery } : {}) }, approvals: [], pool: null, workers: new Map(), observedAt: 1_000_000 });
