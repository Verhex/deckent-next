import type { TaskGraph } from '#domain/index.js';
import { ErrorRegistry, hasSecret, terminalSafeText, type KnownSecretSnapshot } from '#platform/index.js';

/** Check the original fields before redaction, encoding, approval or recording. Never use submitted text as a field label. */
export function assertWorkText(text: string, field: string, known?: KnownSecretSnapshot, taskId?: string) {
  if (!hasSecret(text, known, 'work')) return;
  if (taskId === undefined) throw ErrorRegistry.createError('WORK_TEXT_SECRET_REFUSED', { params: { field } });
  const shown = terminalSafeText(taskId);
  throw ErrorRegistry.createError('WORK_TEXT_SECRET_REFUSED', { params: {
    taskId: hasSecret(taskId, known, 'work') || shown !== taskId && hasSecret(shown, known, 'work') ? '[REDACTED]' : shown, field } });
}

export function* workFields(graph: TaskGraph, onlyTask?: string) {
  const owners = new Map<string, string>();
  for (const [index, task] of graph.tasks.entries()) {
    if (onlyTask !== undefined && task.id !== onlyTask) continue;
    yield { text: task.id, field: 'id', taskId: '#' + (index + 1) };
    const item = (text: string, field: string) => ({ text, field, taskId: task.id });
    const input = task.workInput;
    if (input) {
      yield item(input.task, 'workInput.task');
      if (input.title) yield item(input.title, 'workInput.title');
      yield item(input.acceptance, 'workInput.acceptance');
      for (const [i, path] of input.scope.paths.entries()) yield item(path, 'workInput.scope.paths[' + i + ']');
    }
    for (const [i, value] of (task.inputs ?? []).entries()) {
      const path = 'inputs[' + i + '].';
      yield item(value.name, path + 'name');
      yield item(value.taskId, path + 'taskId');
      if (value.output) yield item(value.output, path + 'output');
    }
    for (const id of task.acceptanceCriteria) if (!owners.has(id)) owners.set(id, task.id);
  }
  for (const [i, item] of graph.criterionDefinitions.entries()) {
    const taskId = owners.get(item.id);
    if (onlyTask === undefined || taskId !== undefined) yield { text: item.description, field: 'criterionDefinitions[' + i + '].description', taskId };
  }
}
export function assertWorkGraph(graph: TaskGraph, known?: KnownSecretSnapshot) {
  for (const { text, field, taskId } of workFields(graph)) assertWorkText(text, field, known, taskId);
}
