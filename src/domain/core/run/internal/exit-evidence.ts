/** A task as a Run view or snapshot carries it: a pending decision's exit deadline, or a closed task's unreconciled one. */
export interface ExitEvidenceTask {
  readonly decision?: { readonly exitEvidenceDeadline?: number | undefined } | null | undefined;
  readonly unreconciledExitDeadline?: number | undefined;
}
/** Both pending decisions and closed tasks can require reconciliation in the target system. Pure: the CLI cold path may load it. */
export const taskExitEvidenceDeadline = (task: ExitEvidenceTask) => task.decision?.exitEvidenceDeadline ?? task.unreconciledExitDeadline;
export const runAwaitsExitReconciliation = (run: { readonly tasks: readonly ExitEvidenceTask[] }) => run.tasks.some(task => taskExitEvidenceDeadline(task) !== undefined);
