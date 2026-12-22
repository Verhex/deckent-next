import { useEffect, useRef, useState } from 'react';
import { PERMISSION_MODES, type PermissionModeView } from '#domain/index.js';
import { useTerminalSize, wrapCells } from '#surfaces/core/terminal-render-ink/index.js';
import { fillTemplate, span, type PermissionModeStop } from '#surfaces/core/terminal-render/index.js';
import { pickerView, PICKER_INITIAL, type PickerState, type PickerTree } from '#surfaces/core/terminal-picker/index.js';
import type { WindowLine } from '#surfaces/core/terminal-window/index.js';
import type { ModePanelLabels, ModePanelPort, PanelLabels } from './contract.js';
import { PickerWindow, useLoadingText } from './picker-window.js';

const STOPS: readonly PermissionModeStop[] = ['standart', 'ask-edits', 'full-auto', 'full-access'];
/** The focused mode's sentence: the body rows the window keeps for it (a longer one scrolls). */
const MODE_BODY_ROWS = 3;

/** Why a stop cannot be taken here, from the service's own view (the service decides again on the set). */
function blockedReason(stop: PermissionModeStop, view: PermissionModeView, current: PermissionModeStop | null, labels: ModePanelLabels): string | null {
  if (!view.supported) return fillTemplate(labels.unsupported, { mode: PERMISSION_MODES.includes(view.mode) ? view.mode : '-' });
  if (stop === 'full-access' && !view.fullAccess && current !== 'full-access') return fillTemplate(labels.fullAccessGrant, { scope: view.scopeId });
  if (stop === 'full-auto' && view.fullAuto === false) return fillTemplate(labels.fullAutoOff, { scope: view.scopeId });
  return null;
}

/** `/mode` as a list (Shift+Tab's panel form): every mode with what it does; the ones this person may not take are shown locked, with why. */
export function modePanelTree(view: PermissionModeView, current: PermissionModeStop | null, labels: ModePanelLabels, canOpen = false): PickerTree {
  return { title: labels.title, items: STOPS.map(stop => {
    const blocked = !view.supported || !canOpen ? blockedReason(stop, view, current, labels) : null;
    return { id: stop, label: stop === current ? `${labels.stops[stop]} · ${labels.current}` : labels.stops[stop], keywords: [stop],
      ...(blocked ? { blocked: { reason: blocked } } : {}) };
  }) };
}

export function ModePanel({ port, labels, onError, onClose }: { readonly port: ModePanelPort; readonly labels: PanelLabels;
  readonly onError: (error: unknown) => void; readonly onClose: () => void }) {
  const [view, setView] = useState<PermissionModeView | null>(null);
  const [state, setState] = useState<PickerState>(PICKER_INITIAL);
  const exits = useRef({ onError, onClose });
  exits.current = { onError, onClose };
  useEffect(() => {
    let live = true;
    port.inspect().then(value => { if (live) {
      setState({ ...PICKER_INITIAL, pos: Math.max(0, STOPS.findIndex(stop => stop === port.current())) }); setView(value);
    } }, error => { if (live) { exits.current.onError(error); exits.current.onClose(); } });
    return () => { live = false; };
  }, [port]);
  const words = labels.mode, loading = useLoadingText(labels, !view);
  // Reserve the same space during loading and on locked stops, even when a translated effect wraps.
  const width = Math.max(1, useTerminalSize().columns - 4);
  const bodyRows = Math.max(MODE_BODY_ROWS, ...STOPS.map(stop => wrapCells(words.effect[stop], width).length
    + (words.now ? wrapCells(fillTemplate(words.now, { mode: words.stops[stop] }), width).length : 0)));
  if (!view) return <PickerWindow title={[span(words.title)]} body={[{ spans: [span(loading)] }]} bodyRows={bodyRows} tree={null} labels={labels.picker}
    listHints={words.hints} position={labels.position} onClose={onClose} onResult={onClose} />;
  const current = port.current(), tree = modePanelTree(view, current, words, port.canOpen);
  const shown = pickerView(tree, state), focused = shown.rows[shown.pos];
  // A locked row's reason stands under the list; its effect sentence would only push the window past a short terminal.
  const stop = focused?.blocked ? undefined : STOPS.find(item => item === focused?.id);
  // The header (what `/mode show` used to print as text): the stop this session runs in, and when no company rule makes a mode matter here.
  const header: WindowLine[] = words.now && current ? [{ spans: [span(fillTemplate(words.now, { mode: words.stops[current] }), { bold: true }),
    ...(!view.eligible && current !== 'full-access' && words.inert ? [span(` · ${words.inert}`)] : [])] }] : [];
  // The mode list's own hints name Shift+Tab, the same modes' other key: the panel's words replace the list's (one hint row).
  return <PickerWindow title={[span(words.title)]} body={[...header, ...(stop ? [{ spans: [span(words.effect[stop])] }] : [])]} bodyRows={bodyRows} tree={tree}
    labels={labels.picker} listHints={words.hints} position={labels.position} initial={state} onState={setState}
      onResult={result => {
        const chosen = result.kind === 'selected' ? STOPS.find(item => item === result.id) : undefined;
        onClose();
        if (chosen && chosen !== current) void port.select(chosen);
      }} />;
}
