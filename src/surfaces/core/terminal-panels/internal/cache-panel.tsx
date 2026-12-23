import { useState } from 'react';
import { span } from '#surfaces/core/terminal-render/index.js';
import type { PickerResult, PickerTree } from '#surfaces/core/terminal-picker/index.js';
import { panelWindowLines } from './lines.js';
import { PickerWindow } from './picker-window.js';
import type { CachePanelLabels, CachePanelPort, CachePanelView, PanelLabels, PanelNotice } from './contract.js';

const CONFIRM = 'confirm';
/** The list row that opens the cache window (CACHE-SLICE1), or null when no existing profile is offered the change. */
export function cacheEntry(view: CachePanelView | null, words: CachePanelLabels): Readonly<{ label: string; detail: string }> | null {
  return view ? { label: words.entry, detail: view.detail } : null;
}
function cacheConfirmTree(words: CachePanelLabels): PickerTree {
  return { title: words.title, items: [{ id: CONFIRM, label: words.confirm }, { id: 'cancel', label: words.cancel }] };
}

/**
 * CACHE-SLICE1 (owner 2026-10-09): the one-step, visible migration of existing profiles to the 5-minute prompt cache. The body says what changes and
 * what it costs (each model's own write and read price against its input price, and after how many reuses within 5 minutes it pays back); nothing
 * is written before the answer, and the write is the governed `/config` writer's (a policy approval opens after the window closes).
 */
export function CacheWindow({ port, view, labels, words = labels.cache, push, openApproval, onError, onDone }: { readonly port: CachePanelPort; readonly view: CachePanelView; readonly labels: PanelLabels;
  readonly words?: CachePanelLabels;
  readonly push: (notices: readonly PanelNotice[]) => void; readonly openApproval?: (approvalId: string) => void; readonly onError: (error: unknown) => void; readonly onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const title = [span(words.title, { bold: true })];
  if (busy) return <PickerWindow title={title} body={[{ spans: [span(labels.loading)] }]} bodyRows={view.lines.length} tree={null} labels={labels.picker} listHints={words.hints}
    position={labels.position} onResult={() => undefined} />;
  const answer = (result: PickerResult) => {
    if (result.kind !== 'selected' || result.id !== CONFIRM) { onDone(); return; }
    setBusy(true);
    port.apply(view).then(outcome => {
      push([{ level: outcome.status === 'applied' ? 'info' : 'warning', text: outcome.lines.join('\n') }]);
      onDone();
      if (outcome.status === 'approval-pending' && outcome.approvalId && openApproval) openApproval(outcome.approvalId);
    }, error => { onError(error); onDone(); });
  };
  return <PickerWindow confirm title={title} body={panelWindowLines(view.lines)} bodyRows={view.lines.length} tree={cacheConfirmTree(words)} labels={labels.picker} listHints={words.hints}
    position={labels.position} onResult={answer} />;
}
