import { expect, it } from 'vitest';
import { projectHumanState, projectMonitorRun, type RunView } from '#engine/index.js';
import { loadMonitorSurface, scopeRunSummary } from '#surfaces/core/monitor/index.js';
import { runListStateText } from '#surfaces/core/terminal-work/index.js';
import { runStateWord } from '#surfaces/core/cli-run/index.js';
import { workSurfaceLabels } from '#surfaces/core/work-labels/index.js';
import { emptySnapshot } from '../../fixtures/monitor/snapshots.js';
import { accepted, done, evidence, identity } from '../support/accepted-run.js';

const surface = await loadMonitorSurface();
const { finished } = await import('../../../apps/desktop/src/activity.js');
const cases = [
  ['awaiting-delivery', 'held', 'Teslim bekliyor', 'Delivery pending', 'deliveryPending'],
  ['patch-not-prepared', 'held', 'Yama yok', 'No patch', 'patchMissing'],
  ['none', 'done', 'Tamam', 'Done', 'completed'],
  ['delivered', 'done', 'Hedefe yazıldı', 'Delivered', 'delivered'],
  ['reference-only', 'held', 'Benimseme bekliyor', 'Awaiting adoption', 'referenceOnly'],
  ['partial', 'held', 'Kısmi teslim', 'Partial delivery', 'deliveryPartial'],
  ['unknown', 'held', 'Sonuç belirsiz', 'Outcome unknown', 'deliveryUnknown'],
  ['set-aside', 'stopped', 'Kenara bırakıldı', 'Set aside', 'setAside'],
  ['rolled-back', 'stopped', 'Geri alındı', 'Rolled back', 'rolledBack'],
  ['not-visible', 'held', 'Yetki sınırlı', 'Not visible', 'notVisible'],
] as const;
it('keeps the same delivery result through the engine, narrow monitor, /runs, CLI and Desktop', () => {
  for (const [status, bucket, tr, en, desktop] of cases) {
    const ids = status === 'partial' ? ['a', 'b'] : ['a'];
    const source = evidence(accepted(ids.map(id => ({ id, work: status !== 'none' }))), ids.map(id => done(id, {}, { patchRecorded: status !== 'patch-not-prepared' })));
    const receipt = status === 'rolled-back' ? 'rolled-back' : status === 'unknown' ? 'delivering' : status === 'partial' || status === 'delivered' || status === 'reference-only' ? 'delivered' : null;
    const delivery = receipt && { schemaVersion: 2, application: status === 'reference-only' ? 'reference-only' : 'working-tree', state: receipt, commit: null } as const;
    const run = projectMonitorRun({ ...source, dismissed: new Set(status === 'set-aside' ? ['s\0r\0a'] : []),
      run: { ...source.run, deliveryOutputPermitted: status !== 'not-visible', delivery, deliveryReceipts: delivery ? [{ identity: identity('a'), receipt: delivery }] : [] } });
    const snapshot = { ...emptySnapshot, installs: [{ ...emptySnapshot.installs[0]!, scopeIds: ['s'], runs: [run] }] };
    const view = { state: source.run.snapshot.state, tasks: [], deliveryStatus: run.deliveryStatus } as unknown as RunView;
    for (const [locale, label] of [['tr', tr], ['en', en]] as const) {
      const summary = scopeRunSummary(snapshot, 's', locale);
      expect(summary[1]).toContain(label);
      if (status === 'awaiting-delivery') expect(summary[0]).toContain(locale === 'tr' ? '1 beklemede · 0 tamam' : '1 on hold · 0 done');
      const long = { ...run, runId: 'long-id-from-another-entry-in-the-list' };
      const both = { ...snapshot, installs: [{ ...snapshot.installs[0]!, runs: [run, long] }] };
      const block = surface.buildMonitorView(both, locale, false).tabs.runs[0]!;
      if (block.kind !== 'table') throw new Error('expected table');
      const cell = block.rows[0]!.cells[1]!;
      for (const width of [40, 60, 80, 120]) {
        const text = surface.flattenBlocks([block], width, '…', false).map(row => surface.lineText(row.line)).join('\n');
        expect(text.split('\n').filter(line => line.includes(label))).toHaveLength(2);
        if (status === 'awaiting-delivery') expect(text).toContain('/deliver');
      }
      expect(cell.text).toBe(label);
      expect(cell.role === 'success').toBe(bucket === 'done');
      expect(runStateWord(view, locale)).toContain(label);
      expect(runListStateText(view, workSurfaceLabels(locale).jobs!)).toContain(label);
    }
    expect(run.deliveryStatus).toBe(status);
    expect(projectHumanState({ kind: 'run', value: run }).state).toBe(bucket);
    expect(finished(view)).toBe(desktop);
  }
});
