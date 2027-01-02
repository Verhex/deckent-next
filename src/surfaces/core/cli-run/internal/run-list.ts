import { emit, isCodedError, t, terminalSafeText, type Locale } from '#platform/index.js';
import { formatAgo, runTitle } from '#surfaces/core/cli-human/index.js';
import { cliMode, cliTableStyle, renderCliTable } from '#surfaces/core/cli-human/index.js';
import { runProgressionLines, workTextLines } from '#surfaces/core/recovery-text/index.js';
import type { RunProgressionDiagnostic, RunView } from '#engine/index.js';
import type { RunCommandContext } from './context.js';
import { damagedRunLines, familyScope, olderRunsLine, readScopeRunPage, wholeRunReads, runHumanIo, runStateWord, scopeLine, shownId } from './run-human.js';
import REGISTRY from './run.json' with { type: 'json' };

/** A table of Runs as a person reads it: short id (git-like), state in the `/runs` words, accepted tasks, title. Cells are made safe by the table. */
function renderRunTable(runs: readonly RunView[], context: RunCommandContext, locale: Locale, observations: ReadonlyMap<string, RunProgressionDiagnostic>): string {
  const ids = runs.map(run => run.runId);
  return renderCliTable([{ header: t('cli.run.list.col.id', {}, locale), shrink: false }, { header: t('cli.run.list.col.state', {}, locale), shrink: false },
    { header: t('cli.run.list.col.tasks', {}, locale), align: 'right', shrink: false }, { header: t('cli.run.list.col.title', {}, locale), work: true }],
  runs.map(run => [shownId(run.runId, ids), [runStateWord(run, locale, true), ...(run.workTextHidden ? [] : runProgressionLines(run, observations.get(run.runId), locale).slice(0, 1))].join(' · '), `${run.tasks.filter(task => task.phase === 'accepted').length}/${run.tasks.length}`, runTitle(run, locale)]),
  cliTableStyle(context));
}

/**
 * `deckent run list` (CLI review §run, the CLI counterpart of the terminal's `/runs`): the scope's Runs from the same query, waiting Runs first,
 * then newest. Read scope rule (typed, else the configured default, else a person picks on a terminal). `--json` carries the Run views as read.
 */
export async function runList(values: ReadonlyMap<string, string>, json: boolean, context: RunCommandContext, locale: Locale): Promise<void> {
  const interactive = cliMode(context, json).mode === 'interactive';
  const io = interactive && !values.get('--scope') ? await runHumanIo(context, locale) : undefined;
  const scope = await familyScope(context, { command: 'deckent run list', locale, explicit: values.get('--scope'), mutating: false, interactive, ...(io ? { ask: io.ask } : {}) });
  if (!scope) return;
  const limit = Number(values.get('--limit') ?? REGISTRY.list.runsShown);
  const observations = new Map<string, RunProgressionDiagnostic>();
  // For a person a stopped service (no endpoint: LOCAL_RUNTIME_UNAVAILABLE) does not hide the record: each Run is read in this process through the
  // control read, the same reader the pickers use. `--json` keeps the typed refusal (as `runtime status` does), and any other failure still refuses.
  let stopped = false;
  const { inspectRun, inspectRunControl } = context;
  const reader: RunCommandContext = !json && inspectRun && inspectRunControl ? { ...context, inspectRun: (root, query, options, answerTaskId) =>
    inspectRun(root, query, options, answerTaskId).catch(error => {
      if (!isCodedError(error, 'LOCAL_RUNTIME_UNAVAILABLE')) throw error;
      stopped = true; return inspectRunControl(root, query, options, answerTaskId);
    }) } : wholeRunReads(context, json);
  const { runs, ids, damaged, listed } = await readScopeRunPage(reader, scope.scopeId, limit, data => { if (data.run && data.progression) observations.set(data.run.runId, data.progression); });
  const refused = await refusedRequests(context, scope.scopeId), older = json ? [] : await olderRunsLine(context, listed, locale);
  emit({ schemaVersion: 1 as const, scopeId: scope.scopeId, runs, refused, progression: runs.flatMap(run => observations.get(run.runId) ?? []), ...(damaged.length ? { damaged } : {}) }, { json, ...(context.stdout ? { stdout: context.stdout } : {}), render: data => terminalSafeText([
    ...scopeLine(scope, locale), ...(stopped ? [t('cli.run.list.serviceStopped', {}, locale)] : []),
    ...(data.runs.length ? [renderRunTable(data.runs, context, locale, observations), t('cli.run.list.footer', { shown: data.runs.length, total: ids.length }, locale), ...older]
      : damaged.length ? [] : [t('cli.run.list.empty', { scope: data.scopeId }, locale)]),
    ...damagedRunLines(damaged, ids, scope.scopeId, locale),
    ...new Set(data.runs.flatMap(run => workTextLines(run.workTextHidden, locale))),
    ...data.runs.flatMap(run => runProgressionLines(run, observations.get(run.runId), locale, shownId(run.runId, data.runs.map(row => row.runId))).slice(run.workTextHidden ? 1 : 0)),
    ...refusedLines(data.refused, locale),
  ].join('\n')) });
}
/** BeUser D-08: requests the planner refused before any Run existed (none when no record or no reader). */
export const refusedRequests = (context: RunCommandContext, scopeId: string) => context.listRefusedRequests?.(context.root ?? process.cwd(), scopeId, REGISTRY.list.refusedShown,
  { env: context.env ?? process.env }).catch(() => []) ?? Promise.resolve([]);
export function refusedLines(rows: readonly Readonly<{ atMs: number; code: string; title: string }>[], locale: Locale): string[] {
  return rows.length ? ['', t('cli.run.refused.title', { count: rows.length }, locale), ...rows.map(row => t('cli.run.refused.row', { ago: formatAgo(row.atMs, Date.now(), locale),
    code: row.code, title: row.title }, locale)), ...(rows.some(row => row.code === 'BRAIN_OUTCOME_UNKNOWN') ? [t('cli.run.refused.outcomeUnknownNext', {}, locale)] : []),
    ...(rows.some(row => row.code === 'HEADLESS_LOGIN_REQUIRED') ? [`  HEADLESS_LOGIN_REQUIRED: ${t('headless.login.signInNext', {}, locale)}`] : [])] : [];
}
