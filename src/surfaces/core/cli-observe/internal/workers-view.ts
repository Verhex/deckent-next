import { shellWord, terminalSafeText, t, type Locale } from '#platform/index.js';
import { resolveWorkerUsage, workerKind, type WorkerKind, type WorkerObservation, type WorkerObservationReport, type WorkerObservationSource } from '#engine/index.js';
import { displayId, formatAgo, formatResourceBreakdown, formatResourceGaps, formatBytes, formatDecimal, formatDuration, orderPendingFirst, renderCliTable, type CliTableStyle } from '#surfaces/core/cli-human/index.js';
const MICROSECONDS_PER_MILLISECOND = 1000;

/** The newest instant this worker was heard from: its heartbeat, else its last resource sample, else its last reported event. */
function lastSignalAt(worker: WorkerObservation, observedAt: number): number | null {
  const heartbeat = worker.files?.heartbeat;
  if (heartbeat && heartbeat.ageMs !== null) return observedAt - heartbeat.ageMs;
  return worker.resources?.latest?.observedAtMs ?? worker.files?.activity?.receivedAt ?? null;
}

/** A source's read status in the person's words (one map for the summary and `--verbose`). */
export function sourceStatusText(status: WorkerObservationSource['status'], locale: Locale): string {
  return status === 'available' ? t('cli.workers.source.available', {}, locale) : status === 'denied' ? t('cli.workers.source.denied', {}, locale)
    : status === 'not-sampled' ? t('cli.workers.source.notSampled', {}, locale) : t('cli.workers.source.unavailable', {}, locale);
}

interface WorkersViewInput {
  readonly report: WorkerObservationReport; readonly scopeLine: string; readonly all: boolean; readonly sinceMs: number | null;
  readonly style: CliTableStyle; readonly locale: Locale;
  /** The exact command that reads a truncated source's next page. */
  readonly nextPage?: (source: string, after: string) => string;
}

function stateWord(worker: WorkerObservation, kind: WorkerKind, locale: Locale): string {
  if (kind === 'finished') return worker.terminal && worker.terminal.exitCode !== 0 && worker.terminal.exitCode !== null
    ? t('cli.workers.state.failed', {}, locale) : t('cli.workers.state.finished', {}, locale);
  if (kind === 'lost') return t('cli.workers.state.lost', {}, locale);
  if (kind === 'unknown') return t('cli.workers.state.unknown', {}, locale);
  const word = worker.process === 'paused' ? t('cli.workers.state.paused', {}, locale) : worker.process === 'created' ? t('cli.workers.state.starting', {}, locale)
    : t('cli.workers.state.running', {}, locale);
  return worker.files?.heartbeat.freshness === 'stale' ? t('cli.workers.state.quiet', { state: word }, locale) : word;
}

/**
 * `deckent workers` for a person (CLI review 2026-10-19 §workers): a summary line, then one row per worker (task · state · model · duration ·
 * CPU · memory · last signal), workers that need a person first; history only with `--all` or `--since`. A lost or unverifiable worker gets
 * the command to look at it. Every worker-reported value (model, ids) reaches the terminal through the table's safe cells (SEC-5S F37).
 */
export function renderWorkersView(input: WorkersViewInput): string {
  const { report, locale } = input, now = report.observedAt;
  const workers = report.sources.flatMap(source => source.workers);
  const kinds = new Map(workers.map(worker => [worker, workerKind(worker)]));
  const count = (kind: WorkerKind) => workers.filter(worker => kinds.get(worker) === kind).length;
  const attention = count('lost') + count('unknown');
  const lines = [t('cli.workers.summary', { scope: input.scopeLine, active: count('active'), unknown: count('unknown'), attention, history: count('finished') }, locale)];
  for (const source of report.sources) {
    lines.push(...loginLines(source, locale));
    if (source.status !== 'available') lines.push(t('cli.workers.sourceDown', { source: source.id, status: sourceStatusText(source.status, locale) }, locale));
    if (source.truncated) lines.push(t('cli.workers.more', { source: source.id,
      command: input.nextPage && source.nextAfter ? input.nextPage(source.id, source.nextAfter) : '-' }, locale));
  }
  const shown = orderPendingFirst(workers.filter(worker => {
    if (!input.all && input.sinceMs === null) return kinds.get(worker) !== 'finished';
    if (input.sinceMs === null) return true;
    const at = lastSignalAt(worker, now);
    return kinds.get(worker) !== 'finished' || (at !== null && at >= now - input.sinceMs);
  }), { pending: worker => kinds.get(worker) !== 'finished', time: worker => lastSignalAt(worker, now) });
  if (!shown.length) {
    lines.push('', t('cli.workers.noneActive', {}, locale));
    if (!input.all && count('finished')) lines.push(t('cli.workers.historyHint', {}, locale));
  } else {
    const taskIds = workers.map(worker => worker.taskId), runIds = workers.map(worker => worker.identity?.runId ?? '');
    const rows = shown.map(worker => {
      const usage = resolveWorkerUsage(worker), sample = worker.resources?.latest ?? null;
      const receipt = worker.resources?.receipt, approximate = worker.resources?.approximate;
      const cpu = receipt ? receipt.userCpuUsec !== null && receipt.systemCpuUsec !== null && receipt.durationMs
        ? (receipt.userCpuUsec + receipt.systemCpuUsec) / (receipt.durationMs * MICROSECONDS_PER_MILLISECOND) : null : sample?.cpuCores ?? null;
      const memory = receipt ? receipt.peakMemoryBytes : sample?.memoryBytes ?? worker.resources?.sampledPeakBytes ?? null;
      const label = (value: string | null) => receipt?.conflicted ? t('resource.conflict', { n: 1 }, locale) : value === null ? (approximate ? t('resource.notMeasured', {}, locale) : '-')
        : approximate ? t('resource.approximateValue', { value }, locale) : value;
      return [displayId(worker.taskId, taskIds), worker.identity ? displayId(worker.identity.runId, runIds) : '-', stateWord(worker, kinds.get(worker)!, locale),
        worker.model?.requested.modelId ?? usage?.model ?? '-', usage?.durationMs != null ? formatDuration(usage.durationMs, locale)
          : receipt?.durationMs == null ? '-' : label(formatDuration(receipt.durationMs, locale)),
        label(cpu === null ? null : formatDecimal(cpu, locale)), approximate ? label(memory === null ? null : formatBytes(memory, locale)) : formatBytes(memory, locale),
        formatAgo(lastSignalAt(worker, now), now, locale)];
    });
    lines.push('', renderCliTable([{ header: t('cli.workers.column.task', {}, locale) }, { header: t('cli.workers.column.run', {}, locale) },
      { header: t('cli.workers.column.state', {}, locale) }, { header: t('cli.workers.column.model', {}, locale), shrink: true },
      { header: t('cli.workers.column.duration', {}, locale), align: 'right' }, { header: t('cli.workers.column.cpu', {}, locale), align: 'right' },
      { header: t('cli.workers.column.memory', {}, locale), align: 'right' }, { header: t('cli.workers.column.signal', {}, locale) }], rows, input.style));
    const scope = report.scopeId;
    for (const worker of shown) {
      const receipt = worker.resources?.receipt, source = receipt ? receipt.source : worker.resources?.latest?.source;
      if (receipt && !receipt.conflicted) {
        const detail = [formatResourceGaps(receipt, locale), receipt.breakdown && formatResourceBreakdown(receipt.breakdown, locale)].filter(Boolean).join(' · ');
        if (detail) lines.push(displayId(worker.taskId, taskIds) + ' · ' + detail);
      }
      if (source === 'cgroup-v2' || source === 'mixed') lines.push(t('resource.source.cgroup', {}, locale));
      const kind = kinds.get(worker), run = worker.identity?.runId;
      if (kind === 'lost') lines.push(t('cli.workers.action.lost', { task: displayId(worker.taskId, taskIds),
        step: run ? `deckent run inspect --scope ${shellWord(scope)} --run ${shellWord(run)}` : 'deckent workers --verbose' }, locale));
      else if (kind === 'unknown') lines.push(t('cli.workers.action.unknown', { task: displayId(worker.taskId, taskIds) }, locale));
    }
  }
  lines.push('', t('cli.workers.monitorHint', {}, locale), t('cli.workers.notice', {}, locale));
  return lines.join('\n');
}

export function loginLines(source: WorkerObservationSource, locale: Locale) {
  const lines = source.serialLogin ? [t('headless.login.externalSerial', {}, locale)] : [];
  if (source.loginLocksUnavailable) lines.push(t('headless.login.locksUnavailable', {}, locale));
  if (source.loginTerminationUnconfirmed) lines.push(t('headless.login.terminationUnconfirmed', {}, locale));
  if (source.loginCommands?.length) lines.push(...source.loginCommands.map(command => t('headless.login.recovery', { command: terminalSafeText(command) }, locale)));
  else if (source.loginStopped) lines.push(t('error.headless.loginRequired.workerStopped', {}, locale));
  return lines;
}
