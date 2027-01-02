import { NATIVE_CLI_WORKER_ADAPTER_ID, readWorkerModelPin } from '#domain/core/worker-event/index.js';
import { z } from 'zod';
import { counterSchema } from '#domain/core/primitives/index.js';
import { workInputSchema, type WorkInput, blockingDependencyIds, taskDependencyIds, type TaskGraph } from '#domain/core/task-graph/index.js';
import type { RunSnapshot } from './contract.js';
import type { RunExecutionSnapshot } from './registry.js';
import limits from './review-limits.json' with { type: 'json' };

export const REVIEW_EVALUATOR = 'independent-review';
const frozenParameters = z.strictObject({ maxCorrections: counterSchema });
export const reviewParametersSchema = frozenParameters.extend({ maxCorrections: counterSchema.max(limits.maxCorrections) });
export function reviewStep(graph: TaskGraph, taskId: string) {
  if (!graph.criterionDefinitions?.some(row => row.evaluator.id === REVIEW_EVALUATOR)) return;
  const task = graph.tasks.find(row => row.id === taskId);
  const criterion = task && graph.criterionDefinitions.find(row => row.evaluator.id === REVIEW_EVALUATOR && task.acceptanceCriteria.includes(row.id));
  if (!task || !criterion) return undefined;
  return { task, criterion, authorId: blockingDependencyIds(task)[0]!, ...frozenParameters.parse(criterion.parameters) };
}

// Generated step ids are retained in proposal agent selections, including before a Run exists.
// Append new versions. Unversioned manual review ids use the original instructions.
const newestFirst = [...limits.instructions].reverse();
function instructions(id: string) {
  return newestFirst.find(row => id.startsWith(row.prefix)) ?? limits.instructions[0]!;
}
export function reviewStepPrefix(recordedId?: string) { return (recordedId ? instructions(recordedId) : newestFirst[0]!).prefix; }
export function reviewWorkInput(author: WorkInput, stepId = '') {
  const text = instructions(stepId);
  return workInputSchema.parse({ schemaVersion: 2, task: text.task, scope: author.scope, acceptance: text.acceptance, noChangeAllowed: true, workClass: 'review' });
}
export const reviewCorrectionLimit = limits.maxCorrections;
function unguardedConsumer(graph: TaskGraph, authorId: string, reviewerId: string) {
  return graph.tasks.some(row => row.id !== reviewerId && taskDependencyIds(row).includes(authorId)
    && !blockingDependencyIds(row).includes(reviewerId));
}
export function hasReviewConflict(graph: TaskGraph) {
  return graph.tasks.some(task => {
    const step = reviewStep(graph, task.id);
    return step && unguardedConsumer(graph, step.authorId, task.id);
  });
}

export function reviewUsesSameModel(graph: TaskGraph, execution: RunExecutionSnapshot, taskId: string) {
  const step = reviewStep(graph, taskId);
  if (!step) return false;
  const model = (id: string) => readWorkerModelPin(execution.tasks.find(row => row.taskId === id)?.profile.parameters)?.pin.modelId;
  const reviewer = model(taskId);
  return !!reviewer && reviewer === model(step.authorId);
}

export function reviewUsesLocalCli(execution: RunExecutionSnapshot, authorId: string, reviewerId: string) {
  return execution.tasks.some(row => (row.taskId === authorId || row.taskId === reviewerId) && row.profile.adapter.id === NATIVE_CLI_WORKER_ADAPTER_ID);
}

/** A second consumer must wait for independent acceptance before it can read the author. */
export function validReviewGraph(graph: TaskGraph, execution: RunExecutionSnapshot): boolean {
  for (const row of execution.criteria) {
    const { evaluator } = row;
    if ((evaluator.id === REVIEW_EVALUATOR || evaluator.implementation.id === REVIEW_EVALUATOR)
      && (evaluator.id !== REVIEW_EVALUATOR || evaluator.implementation.id !== REVIEW_EVALUATOR || evaluator.version !== 1 || evaluator.implementation.version !== 1)) return false;
  }
  for (const task of graph.tasks) {
    const step = reviewStep(graph, task.id);
    if (!step) {
      if (task.kind === REVIEW_EVALUATOR && execution.tasks.find(row => row.taskId === task.id)?.acceptance?.workClass === 'review') return false;
      continue;
    }
    const reviewer = execution.tasks.find(row => row.taskId === task.id), author = execution.tasks.find(row => row.taskId === step.authorId);
    const input = task.inputs?.[0], edge = task.dependencies[0];
    const source = graph.tasks.find(row => row.id === step.authorId)?.workInput;
    if (task.workInput && (!source || JSON.stringify(task.workInput) !== JSON.stringify(reviewWorkInput(source, task.id)))) return false;
    if (reviewStep(graph, step.authorId) || !author?.agent || !reviewer?.agent || reviewer.agent.workClass !== 'review' || reviewer.acceptance?.workClass !== 'review'
      || author.agent.agentId === reviewer.agent.agentId || reviewer.workspaceDelivery !== 'none' || task.acceptanceCriteria.length !== 1
      || task.dependencies.length !== 1 || task.inputs?.length !== 1 || input?.taskId !== step.authorId || input.name !== 'candidate' || input.output
      || (source && (typeof edge === 'string' || edge?.startFrom !== 'accepted-patch'))
      || unguardedConsumer(graph, step.authorId, task.id)) return false;
  }
  return true;
}

export function reviewForAuthor(graph: TaskGraph, taskId: string) {
  if (!graph.criterionDefinitions?.some(row => row.evaluator.id === REVIEW_EVALUATOR)) return;
  return graph.tasks.find(task => taskDependencyIds(task).includes(taskId) && reviewStep(graph, task.id)?.authorId === taskId);
}

/** A non-workspace draft cannot authorize a patch added later. Review workers themselves never deliver. */
export function reviewAllowsDelivery(run: RunSnapshot, taskId: string) {
  if (reviewStep(run.graph, taskId)) return false;
  const reviewer = reviewForAuthor(run.graph, taskId);
  if (!reviewer) return true;
  const progress = run.progress.find(row => row.taskId === reviewer.id);
  return !!run.graph.tasks.find(task => task.id === taskId)?.workInput && progress?.phase === 'accepted' && !progress.acceptedEvidence;
}

/** Prior pairs are appended together by this transition. Other retries never consume review rounds. */
export function correctionRounds(run: RunSnapshot, authorId: string, reviewerId: string) {
  return (run.previousBindings ?? []).filter((row, index, all) => row.identity.taskId === reviewerId && !row.restartRequired && row.observedKind === 'exited'
    && !all[index - 1]?.restartRequired && all[index - 1]?.identity.taskId === authorId && all[index - 1]?.observedKind === 'exited');
}
