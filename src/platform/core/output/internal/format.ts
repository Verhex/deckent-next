import { getConfigFieldDefault } from '#platform/core/config-fields/index.js';
import type { OutputMode } from '#platform/core/common/index.js';
import { t, resolveLocale, type Locale } from '#platform/core/i18n/index.js';
import { shellCommand, stripAnsi } from './color.js';
export function formatValue(value: unknown): string {
  if (typeof value === 'string') return value;
  return JSON.stringify(value, null, 2) ?? 'null';
}
/** Lossless, single-line JSON record: quotes delimit the value; hidden and directional marks are visible escapes. */
export function terminalRecordText(value: string): string {
  return JSON.stringify(value).replace(/[\p{Default_Ignorable_Code_Point}\p{Cc}\p{Zl}\p{Zp}]/gu,
    char => char.split('').map(unit => `\\u${unit.charCodeAt(0).toString(16).padStart(4, '0')}`).join(''));
}
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export function formatTable(headers: readonly string[], rows: readonly (readonly string[])[]): string {
  const widths = headers.map((h, i) => Math.max(stripAnsi(h).length, ...rows.map(row => stripAnsi(row[i] ?? '').length)));
  return [headers, ...rows].map(row => headers.map((_, i) => {
    const cell = row[i] ?? ''; return cell + ' '.repeat(widths[i]! - stripAnsi(cell).length);
  }).join('  ').trimEnd()).join('\n');
}
interface StatusData { status?: string; phase?: string; completedTasks?: number; totalTasks?: number; activeWorkers?: number; liveRows?: readonly string[]; memory?: { state: 'known'; count: number } | { state: 'unknown' } }
export function formatStatus(data: StatusData, mode: OutputMode = getConfigFieldDefault('output_mode'), locale: Locale = resolveLocale()): string {
  const terminal = data.status === 'COMPLETE' || data.phase === 'COMPLETE';
  const safe = { ...data, activeWorkers: terminal ? 0 : data.activeWorkers ?? 0, liveRows: terminal ? [] : data.liveRows ?? [] };
  if (mode === 'json') return JSON.stringify(safe);
  const summary = t('output.status', { phase: safe.phase ?? safe.status ?? t('output.unknown', {}, locale), completed: safe.completedTasks ?? 0, total: safe.totalTasks ?? 0, workers: safe.activeWorkers }, locale);
  const memory = data.memory?.state === 'known' ? String(data.memory.count) : t('output.unknown', {}, locale);
  return [summary, ...safe.liveRows, ...(mode === 'standard' ? [] : [t('output.details', { value: memory }, locale)])].join('\n');
}
export async function readMemoryKnowledge(read: () => Promise<number>): Promise<{ state: 'known'; count: number } | { state: 'unknown' }> {
  try { const count = await read(); return Number.isSafeInteger(count) && count >= 0 ? { state: 'known', count } : { state: 'unknown' }; }
  catch { return { state: 'unknown' }; }
}
type WorkerActivationTargetOutcome = { readonly reference: string; readonly status: string; readonly code?: string; readonly approvalId?: string; readonly continuation?: readonly string[]; readonly source?: string };
export type WorkerActivationOutcome = { readonly status: string; readonly code?: string; readonly results?: readonly WorkerActivationTargetOutcome[] };
/** Every target still open, one line each in the person's words: a pending approval with its id, its target and its own exact continuing connect; a
 * blocked or failed target with its real code and the repair. An outcome that failed before any target names that code. */
export const activationLine = (activation: WorkerActivationOutcome, locale: Locale) => {
  const open = (activation.results ?? []).filter(row => row.status !== 'written' && row.status !== 'present');
  const lines = open.map(row => row.status === 'source' && row.continuation && row.source
    // B2: an attached project's models belong to its source project: one line, the step there (never /provider here).
    ? t('worker.activation.source', { models: row.reference, project: row.source, command: shellCommand(row.continuation) }, locale)
    : row.status === 'approval-pending' && row.continuation
    ? t('setup.work.activationPending', { reference: row.reference, approval: row.approvalId ?? '-', command: shellCommand(row.continuation) }, locale)
    : t('setup.work.activationFailed', { code: `${row.reference} ${row.code ?? row.status}` }, locale));
  return (lines.length ? lines : [t('setup.work.activationFailed', { code: activation.code ?? activation.status }, locale)]).join('\n');
};
