import { monitorWorkMask } from '#composition/core/runs/index.js';
import type { MonitorSnapshot } from '#engine/index.js';
import type { ConfigLoadOptions } from '#platform/index.js';

/** Project after scope and output authorization. Do not mutate the capture shared with the next poll. */
export async function protectMonitorWork(snapshot: MonitorSnapshot,
  scope: (path: string, scopeId: string) => Promise<Parameters<typeof monitorWorkMask>[0]>, options: ConfigLoadOptions): Promise<MonitorSnapshot> {
  const installs = await Promise.all(snapshot.installs.map(async install => {
    const scopeId = install.scopeIds[0];
    if (!scopeId || !install.workers.length && !install.runs.length) return install;
    const { hidden, safe, brief, resultOf } = await monitorWorkMask(await scope(install.path, scopeId), options);
    const workers = install.workers.map(worker => {
      const { human } = worker;
      if (!human) return worker;
      const resultBrief = human.resultBrief && resultOf(human.resultBrief);
      return { ...worker, human: { ...human, title: human.title && safe(human.title),
        ...(human.taskBrief && { taskBrief: brief(human.taskBrief) }), ...(resultBrief && { resultBrief }),
        finalReport: resultBrief ? resultBrief.report : hidden ? null : human.finalReport,
        transcript: { ...human.transcript, excerpt: human.transcript.excerpt.map(row => ({ ...row, summary: safe(row.summary) })) },
        patch: { ...human.patch, files: human.patch.files.map(safe) } } };
    });
    const runs = install.runs.map(run => ({ ...run, tasks: run.tasks.map(task => {
      const { decision, lastAttempt } = task;
      return { ...task, ...(decision?.question && { decision: { ...decision, question: safe(decision.question) } }),
        ...(lastAttempt && { lastAttempt: { ...lastAttempt,
          ...(lastAttempt.firstFailure && { firstFailure: safe(lastAttempt.firstFailure) }),
          ...(lastAttempt.failedTests && { failedTests: { ...lastAttempt.failedTests, names: lastAttempt.failedTests.names.map(safe) } }),
          ...(lastAttempt.recentEvents && { recentEvents: lastAttempt.recentEvents.map(row => ({ ...row, summary: safe(row.summary) })) }) } }) };
    }) }));
    return { ...install, workers, runs, diagnostics: hidden ? [...install.diagnostics, 'work-text-hidden:' + hidden] : install.diagnostics };
  }));
  return Object.freeze({ ...snapshot, installs: Object.freeze(installs) });
}
