import { blockingDependencyIds, reviewStepPrefix, TASK_GRAPH_SCHEMA_VERSION, REVIEW_EVALUATOR, reviewStep, reviewForAuthor, reviewWorkInput, reviewCorrectionLimit, validateTaskGraph, type TaskGraph, type RecordedTaskAgent } from '#domain/index.js';
import { ErrorRegistry } from '#platform/index.js';
import { systemOrderedGraph } from '#engine/core/runs/index.js';

/** Keep the submitted graph and its source digest intact. On replay the recorded agent set identifies system-added steps. */
export function proposalRunGraph(graph: TaskGraph, selection?: boolean | readonly RecordedTaskAgent[]) {
  const recorded = typeof selection === 'boolean' ? undefined : selection?.find(row => !graph.tasks.some(task => task.id === row.taskId));
  const enabled = selection === true || recorded !== undefined;
  const prefix = reviewStepPrefix(recorded?.taskId);
  let ordered: TaskGraph;
  try {
    const authors = enabled ? graph.tasks.filter(task => task.workInput && !reviewStep(graph, task.id) && !reviewForAuthor(graph, task.id)) : [];
    if (!authors.length) ordered = systemOrderedGraph(graph);
    else {
      const used = new Set([...graph.tasks, ...graph.criterionDefinitions].map(row => row.id));
      let n = 0;
      const next = () => { while (used.has(prefix + n)) n++; return prefix + n++; };
      const id = next(), criterion = { id, version: 1, description: reviewWorkInput(authors[0]!.workInput!, prefix).acceptance, evaluator: { id: REVIEW_EVALUATOR, version: 1 }, parameters: { maxCorrections: reviewCorrectionLimit } };
      const steps = authors.map(task => ({ id: next(), kind: REVIEW_EVALUATOR, workClass: 'review', acceptanceCriteria: [id],
        dependencies: [{ taskId: task.id, startFrom: 'accepted-patch' }], inputs: [{ name: 'candidate', taskId: task.id }],
        workInput: reviewWorkInput(task.workInput!, prefix) }));
      // Keep the original input/patch edge. The additional blocking edge carries no second copy of the patch.
      const guards = new Map(authors.map((task, index) => [task.id, steps[index]!.id]));
      const tasks = graph.tasks.map(task => {
        const required = blockingDependencyIds(task).flatMap(id => guards.get(id) ?? []);
        return required.length ? { ...task, dependencies: [...task.dependencies, ...required] } : task;
      });
      ordered = systemOrderedGraph(validateTaskGraph({ ...graph, schemaVersion: Math.max(TASK_GRAPH_SCHEMA_VERSION, graph.schemaVersion), tasks: [...tasks, ...steps],
        criterionDefinitions: [...graph.criterionDefinitions, criterion] }));
    }
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'AGENT_REVIEW_DEPENDENCY') throw error;
    throw ErrorRegistry.createError('RUN_PROPOSAL_GRAPH_INVALID', { params: { reason: 'TASK_GRAPH_INVALID' } }); }
  return ordered;
}
