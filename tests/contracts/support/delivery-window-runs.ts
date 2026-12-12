import { projectResultBrief, type RunView } from '#engine/index.js';

const brief = (outlook: string) => ({ schemaVersion: 1, attemptId: 'a', claimLabel: 'CLAIM', report: null, evaluation: { verdict: 'accepted' }, runDelivery: null, openIssues: null,
  deliveryOutlook: outlook });
export function run(state: RunView['state'], phase: string, outlook?: string, id = 'r', title = 'ORDER-TASK'): RunView {
  return { schemaVersion: 3, scopeId: 's', runId: id, revision: outlook ? 3 : 1, cancellationRequested: false, state,
    tasks: [{ id: 'task', phase, ...(outlook ? { resultBrief: brief(outlook) } : {}),
      taskBrief: { schemaVersion: 1, task: title, scopePaths: [], acceptance: null, criteria: [], profile: null, model: null, effort: null, contextRefs: [] } }] } as unknown as RunView;
}
export const RUNNING = { kind: 'running' } as const, COMPLETED = { kind: 'terminal', outcome: 'completed', reason: 'completed' } as const;
export const awaiting = (id = 'r', title = 'ORDER-TASK') => run(COMPLETED, 'accepted', 'awaiting-delivery', id, title);
export const collidingDeliveries = () => [awaiting('r:part', 'FIRST-COLLISION'), awaiting('r', 'SECOND-COLLISION')].map((view, index) => ({
  ...view, tasks: [{ ...view.tasks[0]!, id: index === 0 ? 'task' : 'part:task' }],
}));

// Project the same receipt with a reusable ID and with a control that the display must mask.
export function* receiptRuns(source: RunView) {
  for (const state of ['integrated', 'integrating', 'delivered'] as const) {
    for (const commandId of ['ready-id', 'open-\u0085c']) {
      const delivered = state === 'delivered';
      const resultBrief = projectResultBrief('a', { verdict: 'accepted' }, null, {
        state, commandId: state === 'integrating' ? 'unfinished-c' : commandId, commit: delivered ? 'c'.repeat(40) : null,
        receipts: [{ state: 'integrated', commandId, commit: null }],
      }, { deliveryOutlook: 'awaiting-delivery' });
      yield { runs: [{ ...source, tasks: [{ ...source.tasks[0]!, resultBrief }] }], delivered, exact: commandId === 'ready-id' };
    }
  }
}
