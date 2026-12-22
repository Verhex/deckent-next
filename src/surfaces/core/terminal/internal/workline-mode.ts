import type { SecretGrantAsk } from '#surfaces/core/terminal-kit/index.js';
import { useCallback, useRef, useState } from 'react';
import { useInput } from 'ink';
import { fullAutoNotInEffect, PERMISSION_MODES, type PermissionMode, type PermissionModeChange, type PermissionModeView } from '#domain/index.js';
import { type WorkLedgerEntry, notice, fillTemplate } from '#surfaces/core/terminal-ledger/index.js';
import type { PermissionModeStop } from '#surfaces/core/terminal-render/index.js';
import { useFocusOwner } from '#surfaces/core/terminal-window/index.js';
import { systemSummaryEntry } from '#surfaces/core/terminal-work/index.js';

/**
 * The person's permission mode through the runtime service (T-L4 slice 4c, protocol v15; MODES-3 v17). The surface reads and writes no
 * file: it asks the service for the mode and sets it conditionally on the revision it last read; a moved revision is the service's typed
 * conflict. `askEdits` absent keeps the person's "ask for edits too" preference.
 */
export interface WorklinePermissionModePort {
  /** Trusted host only; optional presenter lets the mounted workline reuse its existing y/N window. */
  open?(mode: Exclude<PermissionMode, 'standart'>, ask?: SecretGrantAsk): Promise<boolean>;
  inspect(signal?: AbortSignal): Promise<PermissionModeView>;
  /** `session` (v21 FA-SESSION): full access for this terminal session only — decided and audited by the service, never stored. */
  set(mode: PermissionMode, expectedRevision: string, askEdits?: boolean, session?: WorklineModeSession): Promise<PermissionModeChange>;
}
/** The terminal session a session-only full access belongs to (its conversation id; null before the first one). */
interface WorklineModeSession { readonly sessionId: string | null }
/** Templates with `{mode}` and `{previous}`; `inert` is appended when no company rule is mode-eligible here. */
export interface WorklineModeLabels {
  readonly current: string;
  readonly changed: string;
  readonly inert: string;
  readonly unsupported: string;
  readonly usage: string;
  /** One sentence per catalog mode on what it changes; `switch` has `{options}` (the other modes with their sentences). Both optional: the
   * neutral notice stays a bare mode line. */
  readonly effect?: Readonly<Record<PermissionMode, string>>;
  readonly switch?: string;
  /** T2 (owner 2026-10-07): full access is switched into inside a session only on the company grant; this says which grant is missing. */
  readonly fullAccessGrant?: string;
  /** MODES-3: the start mode was saved as full access (next launch); this session keeps its mode (`/mode start full-access`, an explicit request). */
  readonly startSaved?: string;
  /** MODES-3: the "ask for edits too" preference is on / off (`/mode ask-edits on|off`). */
  readonly askEditsOn?: string; readonly askEditsOff?: string;
  /** T2 T-MODE-CYCLE: the word of each cycle stop (status row and notices), and the one-line notice of a Shift+Tab step (`{previous}`, `{mode}`);
   * `cycledFullAccess` is the step into full access, which also says what that means. Neutral catalog ids meanwhile. */
  readonly stops?: Readonly<Record<PermissionModeStop, string>>;
  readonly cycled?: string; readonly cycledFullAccess?: string;
  /** T3 L4 (owner 2026-10-07): the one standing line above the composer while the session holds full access (what it means, how to leave). PRE-9 (b): `fullAutoRevoked` says a stored full-auto is not granted here now. alpha.60 B: `startFullAccess` / `startDenied` say, at the first read, that a stored full-access start mode opened on the grant or runs as standart without it. */
  readonly fullAccessLine?: string; readonly fullAutoRevoked?: string; readonly startFullAccess?: string; readonly startDenied?: string;
  /** The status row's words in the mode's place when the service refused the mode read (`/mode` reads it again). */
  readonly unread?: string;
}
// Until the catalog carries these templates the notices stay language-neutral: the command, the catalog mode and the policy field.
const NEUTRAL: WorklineModeLabels = { current: '/mode · {mode}', changed: '/mode · {previous} → {mode}', inert: ' · modeEligible: 0',
  unsupported: '/mode · {mode} · policy v1', usage: '/mode [standart|full-auto|full-access] · /mode ask-edits on|off · /mode start full-access' };
const SWITCHABLE: readonly PermissionMode[] = PERMISSION_MODES;
/**
 * T2 T-MODE-CYCLE (owner 2026-10-07, corrected): the stops Shift+Tab walks — every mode the person may take here. `ask-edits` is `standart` with
 * the person's "ask for edits too" preference (not a policy mode). Full-auto is in the cycle unless the company's set grant leaves it out (an
 * older service that does not say keeps it in and answers the set itself). A CLI host opening port also visits closed modes through a card. A v1 policy has no cycle.
 */
export function permissionModeCycle(view: PermissionModeView, canOpen = false): readonly PermissionModeStop[] {
  if (!view.supported) return [];
  return ['standart', 'ask-edits', ...(view.fullAuto === false && !canOpen ? [] : ['full-auto' as const]), ...(view.fullAccess || canOpen ? ['full-access' as const] : [])];
}
export function permissionModeStop(view: PermissionModeView, fullAccess: boolean): PermissionModeStop {
  const mode = sessionMode(view, fullAccess);
  return mode === 'standart' && view.askEdits ? 'ask-edits' : mode;
}
/** The stop after `current`; a current stop the cycle no longer holds (a grant withdrawn meanwhile) goes back to the start, standart. */
export function nextPermissionModeStop(cycle: readonly PermissionModeStop[], current: PermissionModeStop): PermissionModeStop | null {
  return cycle.length ? cycle[(cycle.indexOf(current) + 1) % cycle.length]! : null;
}
const STOP_TARGET: Readonly<Record<PermissionModeStop, { readonly mode: PermissionMode; readonly askEdits: boolean }>> = {
  standart: { mode: 'standart', askEdits: false }, 'ask-edits': { mode: 'standart', askEdits: true },
  'full-auto': { mode: 'full-auto', askEdits: false }, 'full-access': { mode: 'full-access', askEdits: false },
};
/** The mode this session runs in: full access only while the session holds it; a stored full-access, or a full-auto without its grant now, is standart (the decision's reading). */
function sessionMode(view: PermissionModeView, fullAccess: boolean): PermissionMode {
  return fullAccess ? 'full-access' : view.mode === 'full-access' || fullAutoNotInEffect(view) ? 'standart' : view.mode;
}
function line(view: PermissionModeView, labels: WorklineModeLabels, fullAccess: boolean, previous?: PermissionMode): string {
  const mode = sessionMode(view, fullAccess);
  if (!view.supported) return fillTemplate(labels.unsupported, { mode });
  const text = previous === undefined ? fillTemplate(labels.current, { mode }) : fillTemplate(labels.changed, { previous, mode });
  const said = labels.effect ? `${text} — ${labels.effect[mode]}` : text;
  const edits = view.askEdits && mode !== 'full-access' && labels.askEditsOn ? ` · ${labels.askEditsOn}` : '';
  return view.eligible || mode === 'full-access' ? `${said}${edits}` : `${said}${edits}${labels.inert}`;
}
const revokedNotice = (view: PermissionModeView, labels: WorklineModeLabels) => labels.fullAutoRevoked && fullAutoNotInEffect(view) ? [notice('warning', fillTemplate(labels.fullAutoRevoked, { scope: view.scopeId }))] : [];
/** What the person can try next: every other mode they may take here with its sentence; without the full-access grant, which grant it needs. */
function options(view: PermissionModeView, labels: WorklineModeLabels, fullAccess: boolean): WorkLedgerEntry[] {
  if (!view.supported || !labels.effect || !labels.switch) return [];
  const current = sessionMode(view, fullAccess);
  const others = SWITCHABLE.filter(mode => mode !== current && (mode !== 'full-access' || view.fullAccess) && (mode !== 'full-auto' || view.fullAuto !== false))
    .map(mode => `/mode ${mode} (${labels.effect![mode]})`);
  return [...(others.length ? [notice('info', fillTemplate(labels.switch, { options: others.join('; ') }))] : []),
    ...(labels.fullAccessGrant && !view.fullAccess && !fullAccess ? [notice('info', fillTemplate(labels.fullAccessGrant, { scope: view.scopeId }))] : [])];
}
/**
 * `/mode` (and `/mode show`) shows the mode; `/mode standart|full-auto|full-access` sets it with the revision last read (read first when none is known). Full
 * access (T2, owner 2026-10-07) is switched into inside the session through the same service set, for this session only (FA-SESSION): the
 * service decides the company grant and audits the switch (`permission-mode-session`) but stores nothing, so the next launch starts in the last
 * stored mode; every later turn is admitted and audited on the grant again; choosing standart or full-auto leaves it (and stores that mode). `/mode ask-edits on|off` sets the person's preference; `/mode start full-access` saves full access as the start mode of
 * the next launch while this session keeps its mode. Anything else is the usage line and calls nothing. Port failures propagate.
 */
export async function runModeCommand(args: string, port: WorklinePermissionModePort, known: PermissionModeView | null, labels: WorklineModeLabels = NEUTRAL,
  fullAccess = false, terminal: WorklineModeSession = { sessionId: null }): Promise<{ readonly entries: readonly WorkLedgerEntry[]; readonly view: PermissionModeView | null; readonly fullAccess: boolean }> {
  const words = args.trim().split(/\s+/u).filter(Boolean);
  const done = (entries: readonly WorkLedgerEntry[], view: PermissionModeView | null, session = fullAccess) => ({ entries, view, fullAccess: session });
  // T3 (lead, L4 decision 3): a bare `/mode` opens the window where one can; `/mode show` is the same answer as text (no TTY, scripts, scrollback).
  if (words.length === 0 || (words.length === 1 && words[0] === 'show')) {
    const view = await port.inspect(); return done([notice('info', line(view, labels, fullAccess)), ...revokedNotice(view, labels), ...options(view, labels, fullAccess)], view);
  }
  const askEdits = words.length === 2 && words[0] === 'ask-edits' && (words[1] === 'on' || words[1] === 'off') ? words[1] === 'on' : undefined;
  const start = words.length === 2 && words[0] === 'start' && words[1] === 'full-access';
  const mode = words.length === 1 ? SWITCHABLE.find(value => value === words[0]) : undefined;
  if (!mode && askEdits === undefined && !start) return done([notice('error', labels.usage)], known);
  let base = known ?? await port.inspect();
  // A v1 policy has no modes: there is nothing to set, so the service is not asked (it would only refuse, and the person needs the way forward).
  if (!base.supported) return done([notice('error', line(base, labels, fullAccess))], base);
  const target = start ? 'full-access' : mode ?? base.mode;
  if (closedMode(target, base) && port.open) { if (!await port.open(target as Exclude<PermissionMode, 'standart'>)) return done([], base); base = await port.inspect(); }
  const changed = mode === 'full-access' ? await port.set(target, base.revision, undefined, terminal) : await port.set(target, base.revision, askEdits);
  const { previous, changed: wrote, ...view } = changed;
  if (start) return done([notice('info', labels.startSaved ?? line(view, labels, fullAccess))], view);
  // The service set the mode (a refused full access throws): the session follows it; a preference change keeps the session's mode.
  const session = mode ? mode === 'full-access' : fullAccess;
  const said = askEdits === undefined ? (wrote || fullAccess !== session ? line(view, labels, session, fullAccess ? 'full-access' : previous) : line(view, labels, session))
    : (askEdits ? labels.askEditsOn : labels.askEditsOff) ?? line(view, labels, session);
  return done([notice(mode === 'full-access' ? 'warning' : 'info', said)], view, session);
}
/**
 * One Shift+Tab step (T2 T-MODE-CYCLE): the next stop of the cycle set through the service with the revision last read and the stop's
 * explicit `askEdits` (full-auto never inherits "ask for edits too"). The service decides each grant and audits every change; a refusal or a
 * moved revision propagates. Returns the one-line notice, the new view and whether the session now holds full access.
 */
export async function cyclePermissionMode(port: WorklinePermissionModePort, known: PermissionModeView | null, labels: WorklineModeLabels = NEUTRAL,
  fullAccess = false, session: WorklineModeSession = { sessionId: null }): Promise<{ readonly entries: readonly WorkLedgerEntry[]; readonly view: PermissionModeView | null; readonly fullAccess: boolean }> {
  const base = known ?? await port.inspect();
  if (!base.supported) return { entries: [notice('error', line(base, labels, fullAccess))], view: base, fullAccess };
  const current = permissionModeStop(base, fullAccess);
  return stepPermissionMode(port, base, labels, current, nextPermissionModeStop(permissionModeCycle(base, Boolean(port.open)), current) ?? 'standart', session);
}
/**
 * T3 L4 `/mode` panel: the chosen stop, set exactly as a Shift+Tab step to it would be (same service set, grant check and audit); the
 * view is read first so the set carries the current revision. A stop the cycle does not hold here is refused by the service, not here.
 */
async function selectPermissionModeStop(port: WorklinePermissionModePort, target: PermissionModeStop, labels: WorklineModeLabels = NEUTRAL,
  fullAccess = false, session: WorklineModeSession = { sessionId: null }): Promise<{ readonly entries: readonly WorkLedgerEntry[]; readonly view: PermissionModeView | null; readonly fullAccess: boolean }> {
  const base = await port.inspect();
  if (!base.supported) return { entries: [notice('error', line(base, labels, fullAccess))], view: base, fullAccess };
  return stepPermissionMode(port, base, labels, permissionModeStop(base, fullAccess), target, session);
}
const closedMode = (mode: PermissionMode, view: PermissionModeView) => mode === 'full-access' ? !view.fullAccess : mode === 'full-auto' && view.fullAuto === false;
async function stepPermissionMode(port: WorklinePermissionModePort, base: PermissionModeView, labels: WorklineModeLabels, current: PermissionModeStop, next: PermissionModeStop,
  session: WorklineModeSession): Promise<{ readonly entries: readonly WorkLedgerEntry[]; readonly view: PermissionModeView | null; readonly fullAccess: boolean }> {
  const target = STOP_TARGET[next];
  if (closedMode(target.mode, base) && port.open) { if (!await port.open(target.mode as Exclude<PermissionMode, 'standart'>)) return { entries: [], view: base, fullAccess: current === 'full-access' }; base = await port.inspect(); }
  // FA-SESSION: the full-access stop is this session's only; every other stop is stored (the next launch's mode).
  const changed = next === 'full-access' ? await port.set('full-access', base.revision, undefined, session) : await port.set(target.mode, base.revision, target.askEdits);
  const view: PermissionModeView = Object.freeze({ schemaVersion: changed.schemaVersion, scopeId: changed.scopeId, supported: changed.supported, mode: changed.mode,
    askEdits: changed.askEdits, revision: changed.revision, eligible: changed.eligible, fullAccess: changed.fullAccess, ...(changed.fullAuto === undefined ? {} : { fullAuto: changed.fullAuto }) });
  const word = (stop: PermissionModeStop) => labels.stops?.[stop] ?? stop;
  const template = next === 'full-access' ? labels.cycledFullAccess ?? labels.changed : labels.cycled ?? labels.changed;
  // T3 L4 (owner 2026-10-07): entering full access is said in the warning tone (text and mark carry it without colour). SLASH-WINDOWS: the
  // change (the `/mode` window and Shift+Tab alike) is the one system summary line, never a chat notice.
  return { entries: [systemSummaryEntry(fillTemplate(template, { previous: word(current), mode: word(next) }), next === 'full-access' ? 'warning' : 'info')], view, fullAccess: next === 'full-access' };
}
/** The status row's mode stop (null: unknown or unsupported — no segment; full access always shown), `/mode` and the Shift+Tab step. A failure
 * refreshes the view. `launchedFullAccess`: the session was launched in full access (the launch already checked the company grant). alpha.60 B: the
 * first read waits for `opening` (the service) and applies a stored full-access start mode with the launch's rule (MODES-3); `read` settles after it. */
export function useWorklineMode(port: WorklinePermissionModePort | undefined, push: (entries: readonly WorkLedgerEntry[]) => void, errorText: (error: unknown) => string,
  unavailable: string, labels?: WorklineModeLabels, launchedFullAccess = false, sessionId: () => string | null = () => null, opening: Promise<unknown> = Promise.resolve()) {
  const [view, setView] = useState<PermissionModeView | null>(null), [fullAccess, setFullAccess] = useState(launchedFullAccess), [unread, setUnread] = useState(false);
  // Read by the turn when it starts (a `/mode` queued before a message holds for it although no render ran between them).
  const current = useRef(launchedFullAccess);
  // One step at a time: a Shift+Tab pressed while a set is in flight is not queued behind a revision it would conflict with.
  const stepping = useRef(false), revokedSaid = useRef(false), first = useRef<() => Promise<void>>(async () => undefined), [read] = useState(() => opening.then(() => first.current(), () => undefined)); // PRE-9 (b): a withdrawn full-auto is said once (at start or a turn's refresh)
  const refresh = useCallback(async (start = false) => {
    if (!port) return;
    try { const next = await port.inspect(), revoked = fullAutoNotInEffect(next), stored = start && !launchedFullAccess && next.mode === 'full-access';
      if (stored && next.fullAccess) { current.current = true; setFullAccess(true); } if (stored && labels?.startFullAccess && labels.startDenied) push([notice(next.fullAccess ? 'warning' : 'error', next.fullAccess ? labels.startFullAccess : fillTemplate(labels.startDenied, { scope: next.scopeId }))]);
      setView(next); setUnread(false); if (revoked && !revokedSaid.current && labels) push(revokedNotice(next, labels)); revokedSaid.current = revoked; } catch { setView(null); setUnread(true); }
  }, [labels, port, push, launchedFullAccess]); first.current = () => refresh(true);
  const apply = useCallback(async (work: () => ReturnType<typeof runModeCommand>) => {
    try {
      const result = await work();
      push(result.entries);
      // Only a real read clears a refused one: a usage answer reads nothing and hands back the null view it was given.
      setView(result.view); if (result.view) setUnread(false);
      current.current = result.fullAccess; setFullAccess(result.fullAccess);
    } catch (error) { push([notice('error', errorText(error))]); await refresh(); }
  }, [errorText, push, refresh]);
  // The /mode window reads through here, so the bottom row and the window share the same read (and a refused one).
  const inspect = useCallback(async (): Promise<PermissionModeView> => {
    if (!port) throw new Error(unavailable);
    try { const next = await port.inspect(); setView(next); setUnread(false); return next; } catch (error) { setView(null); setUnread(true); throw error; }
  }, [port, unavailable]);
  const run = useCallback(async (args: string) => {
    if (!port) { push([notice('error', unavailable)]); return; }
    await apply(() => runModeCommand(args, port, view, labels, current.current, { sessionId: sessionId() }));
  }, [apply, labels, port, push, sessionId, unavailable, view]);
  const cycle = useCallback(async () => {
    if (!port) { push([notice('error', unavailable)]); return; }
    if (stepping.current) return;
    stepping.current = true;
    try { await apply(() => cyclePermissionMode(port, view, labels, current.current, { sessionId: sessionId() })); } finally { stepping.current = false; }
  }, [apply, labels, port, push, sessionId, unavailable, view]);
  const select = useCallback(async (stop: PermissionModeStop) => {
    if (!port) { push([notice('error', unavailable)]); return; }
    if (stepping.current) return;
    stepping.current = true;
    try { await apply(() => selectPermissionModeStop(port, stop, labels, current.current, { sessionId: sessionId() })); } finally { stepping.current = false; }
  }, [apply, labels, port, push, sessionId, unavailable]);
  const stop = fullAccess ? 'full-access' as const : view?.supported ? permissionModeStop(view, false) : undefined;
  return { mode: fullAccess ? 'full-access' as const : view?.supported ? sessionMode(view, false) : undefined, stop, unread: unread && !fullAccess, fullAccess: current, refresh, inspect, run, cycle, select, read };
}
/**
 * T2 T-MODE-CYCLE + TS-WINDOW: Shift+Tab (Alt+M where the console cannot report Shift+Tab) steps the mode only while the base layer owns the
 * keyboard — `active` (no card, picker or running turn) and the window stack idle. Any open window, including one that is neither a card
 * nor a picker, owns Shift+Tab, so the mode never changes behind a window. Rendered inside the `WindowStackProvider`.
 */
export function PermissionModeKeys({ active, onCycle }: { readonly active: boolean; readonly onCycle: () => void }): null {
  const owner = useFocusOwner();
  useInput((input, key) => { if ((key.tab && key.shift) || (key.meta && !key.ctrl && input === 'm')) onCycle(); }, { isActive: active && owner.idle });
  return null;
}
