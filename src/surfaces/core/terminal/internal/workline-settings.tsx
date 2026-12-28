import type { PermissionModeView } from '#domain/index.js';
import { currentTiming, type TimingTrace } from '#platform/index.js';
import { TimingFrameContext } from '#surfaces/core/terminal-kit-ink/index.js';
import { useCallback, useMemo, useRef } from 'react';
import { notice, type WorkLedgerEntry } from '#surfaces/core/terminal-ledger/index.js';
import { systemSummaryEntry, type LocalExecution, type WorklinePanel } from '#surfaces/core/terminal-work/index.js';
import type { PanelSnapshot, TerminalLocalContext } from '#surfaces/core/terminal-kit/index.js';
import { type ModelPanelChoice, type ModelPanelReference, type ModelPanelSource, type PanelKind, type PanelLabels, type PanelPorts, type ThemePanelPort } from '#surfaces/core/terminal-panels/index.js';
import { SettingsPanel } from '#surfaces/core/terminal-provider/index.js';
import type { TerminalHostContext } from '#surfaces/core/terminal-host/index.js';
import type { PermissionModeStop } from '#surfaces/core/terminal-render/index.js';
import type { WorklinePermissionModePort } from './workline-mode.js';

/** T3 L4: the `/config` and `/mcp` window ports and every panel's words; `/mode`'s port is the workline's own mode hook. T4: `/model`'s source
 * (the session pin is the workline's own) and the `/provider` port. */
export type WorklinePanels = Readonly<{ ports: Omit<PanelPorts, 'mode' | 'model' | 'theme'> & { readonly model?: ModelPanelSource; readonly theme?: ThemePanelPort | ((control: TerminalHostContext['theme']) => ThemePanelPort) }; labels: PanelLabels }>;
/** T4 MODEL-SWITCH: the session's pinned model, read when a turn starts (the next turn carries it). */
type WorklineSessionModel = Readonly<{ pinned: () => ModelPanelReference | null; pin: (choice: ModelPanelChoice, fresh?: boolean) => void;
  /** CACHE-SLICE1: the conversation's measured context at or above the registry threshold, else null. */
  largeContext?: () => number | null; reasoning?: () => 'off' | undefined }>;
type Mode = Readonly<{ stop: PermissionModeStop | undefined; select: (stop: PermissionModeStop) => Promise<void>; inspect: () => Promise<PermissionModeView> }>;

const PANEL_COMMANDS: readonly PanelKind[] = ['beuser', 'hub', 'mode', 'config', 'theme', 'mcp', 'model', 'provider', 'policy'];
/**
 * The settings window a `/mode`, `/config`, `/mcp`, `/model` or `/provider` opens, when its port is here. The rich workline already runs a
 * typed slash command bare (I-1, with its one-time note); CS-1: `/config` opens its panel even with a typed argument (never a typed write),
 * the others keep a typed argument for the text command where no window words exist.
 */
function settingsPanelOf(command: string, args: string, ports: PanelPorts | null): PanelKind | null {
  if (!ports) return null;
  if (command === 'config' && ports.config) return 'config';
  if (args.trim()) return null;
  const kind = PANEL_COMMANDS.find(item => item === command);
  return kind && ports[kind] ? kind : null;
}

/**
 * The workline's settings windows (T3 L4). `open` runs inside the command that asked for one: the window is a picker of the panel controller
 * (queued lines wait, one input owner), and an approval the `/config` window caused (a write the policy holds) opens when it closes, in the
 * same command. `window` is the open window, or null.
 */
export function useWorklineSettings(input: { readonly panels: WorklinePanels | undefined; readonly permissionMode: WorklinePermissionModePort | undefined; readonly mode: Mode;
  readonly panel: WorklinePanel; readonly state: PanelSnapshot<TerminalLocalContext>; readonly openApprovals: (approvalId: string, execution: LocalExecution) => Promise<void>;
  readonly push: (entries: readonly WorkLedgerEntry[]) => void; readonly errorText: (error: unknown) => string; readonly blocked: boolean;
  readonly sessionModel?: WorklineSessionModel; readonly themeControl?: TerminalHostContext['theme'] }) {
  const { panels, permissionMode, panel, state, push, errorText } = input;
  const modeNow = useRef(input.mode); modeNow.current = input.mode;
  const sessionModel = useRef(input.sessionModel); sessionModel.current = input.sessionModel;
  const pinnable = Boolean(input.sessionModel);
  const boundTheme = useRef<{ source: WorklinePanels['ports']['theme']; control: TerminalHostContext['theme']; port: ThemePanelPort } | null>(null);
  const ports = useMemo<PanelPorts | null>(() => {
    if (!panels) return null;
    const { model, theme, ...rest } = panels.ports;
    if (typeof theme === 'function' && input.themeControl && (boundTheme.current?.source !== theme || boundTheme.current.control !== input.themeControl)) {
      boundTheme.current = { source: theme, control: input.themeControl, port: theme(input.themeControl) };
    }
    const themePort = typeof theme === 'function' ? input.themeControl ? boundTheme.current?.port : undefined : theme;
    return { ...rest, ...(themePort ? { theme: themePort } : {}), ...(permissionMode ? { mode: {
      canOpen: Boolean(permissionMode.open), inspect: () => modeNow.current.inspect(), current: () => modeNow.current.stop ?? null, select: (stop: PermissionModeStop) => modeNow.current.select(stop) } } : {}),
    // Every optional host port passes as it is (`budget`/`resolveShadow` on 2026-10-09, then `setBrain` in alpha.63 went missing when this
    // was copied field by field: the window offered the row and nothing ran); only the session-bound members are this workline's own.
    ...(model && pinnable ? { model: { ...model,
      ...(model.prepare ? { prepare: (choice: ModelPanelChoice) => model.prepare!(choice, sessionModel.current?.reasoning?.()) } : {}),
      largeContext: () => sessionModel.current?.largeContext?.() ?? null,
      pinned: () => sessionModel.current?.pinned() ?? null, pin: (choice: ModelPanelChoice, fresh?: boolean) => sessionModel.current?.pin(choice, fresh) } } : {}) };
  }, [panels, permissionMode, pinnable, input.themeControl]);
  const timing = useRef<TimingTrace | undefined>(undefined);
  const approvalAfter = useRef<string | null>(null), openApprovals = useRef(input.openApprovals); openApprovals.current = input.openApprovals;
  const focus = useRef<Readonly<{ kind: string; address?: string }> | undefined>(undefined);
  const open = useCallback(async (command: string, args: string, execution: LocalExecution, at?: Readonly<{ kind: string; address?: string }>): Promise<boolean> => {
    const kind = settingsPanelOf(command, args, ports);
    if (!kind) return false;
    approvalAfter.current = null; timing.current = currentTiming(); focus.current = at;
    await panel.pick(execution, { kind: 'settings', panel: kind }, ['close']);
    const approvalId = approvalAfter.current; approvalAfter.current = null;
    if (approvalId && !execution.signal.aborted) {
      try { await openApprovals.current(approvalId, execution); } catch (error) { push([notice('error', errorText(error))]); }
    }
    return true;
  }, [errorText, panel, ports, push]);
  const presentation = panel.presentation(state), kind = presentation?.kind === 'settings' && state.picker ? presentation.panel : null;
  const handle = useRef<string | undefined>(undefined); handle.current = kind ? state.picker?.pickerHandle : undefined;
  const window = kind && ports && panels && !input.blocked
    // SLASH-WINDOWS: what a settings window reports when it closes (a `/model` pin, a `/config` or `/mcp` outcome, a `/provider` result) is the
    // one system summary line, never a chat notice.
    ? <TimingFrameContext.Provider value={timing.current}><SettingsPanel kind={kind} focus={focus.current} ports={ports} labels={panels.labels} push={notices => push(notices.map(item => ({ ...systemSummaryEntry(item.text, item.level), ...(item.identity ? { identity: item.identity } : {}) })))}
      onError={error => push([systemSummaryEntry(errorText(error), 'error')])} errorText={errorText} openApproval={approvalId => { approvalAfter.current = approvalId; }}
      onClose={() => { panel.choose(handle.current, 'close'); }} /></TimingFrameContext.Provider> : null;
  return { open, openKind: kind, window, model: ports?.model, provider: ports?.provider };
}
