/** A task as a Run view or snapshot carries it: a pending decision's exit deadline, or a closed task's unreconciled one. */
export interface ExitEvidenceTask {
  readonly decision?: { readonly exitEvidenceDeadline?: number | undefined } | null | undefined;
  readonly unreconciledExitDeadline?: number | undefined;
}
/** Both pending decisions and closed tasks can require reconciliation in the target system. Pure: the CLI cold path may load it. */
export const taskExitEvidenceDeadline = (task: ExitEvidenceTask) => task.decision?.exitEvidenceDeadline ?? task.unreconciledExitDeadline;
/** A cancelled Run whose worker is proven gone and its slot freed, with only the outcome unknown: nothing runs any more, a person decides. Pure display
 * rule over a Run view; the recorded state stays `running`. The service's idle check asks the ledger the same question (`ledgerActivity`). */
export const runAwaitsOutcomeDecision = (run: { readonly state?: { readonly kind: string } | undefined; readonly cancellationRequested?: boolean | undefined;
  readonly tasks?: readonly { readonly phase?: string | undefined; readonly custodyDisposition?: string | undefined }[] | undefined }): boolean =>
  run.state?.kind === 'running' && run.cancellationRequested === true && !!run.tasks?.some(task => task.custodyDisposition === 'released')
  && run.tasks.every(task => task.phase === 'reconciling' ? task.custodyDisposition === 'released' : ['accepted', 'failed', 'cancelled', 'skipped'].includes(task.phase ?? ''));
export const runAwaitsExitReconciliation = (run: { readonly tasks: readonly ExitEvidenceTask[] }) => run.tasks.some(task => taskExitEvidenceDeadline(task) !== undefined);
/** What keeps a next step from repeating a Run's work: missing exit evidence ('pending'), or an effect nobody has settled yet ('unknown': inspect first). */
export const runRepeatHold = (run: { readonly tasks: readonly (ExitEvidenceTask & { readonly unresolvedEffects?: boolean | undefined })[] }): 'pending' | 'unknown' | undefined =>
  runAwaitsExitReconciliation(run) ? 'pending' : run.tasks.some(task => task.unresolvedEffects) ? 'unknown' : undefined;
