import { useTimingFrame } from '#surfaces/core/terminal-kit-ink/index.js';
import type { PersonalCustodyRefusal } from '#engine/index.js';
import { ErrorRegistry, t } from '#platform/index.js';
import { loadSiwcWindow } from '#surfaces/core/siwc/index.js';
const SiwcWindow = lazy(loadSiwcWindow);
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { fillTemplate, span } from '#surfaces/core/terminal-render/index.js';
import { useHumanTextSecrets } from '#surfaces/core/terminal-render-ink/index.js';
import { PICKER_INITIAL, pickerView, type PickerNode, type PickerOutcome, type PickerResult, type PickerState, type PickerTree } from '#surfaces/core/terminal-picker/index.js';
import { EntryWindow, LinesWindow, QuestionWindow, panelWindowLines, PickerWindow, BudgetWindow, budgetEntry, CacheWindow, cacheEntry, type BudgetPanelView, type CachePanelView, type PanelLabels, type PanelNotice, type ModelOffer, type ModelPanelChoice, type ModelPanelPort, type ModelPanelReference, type ProviderConnectOutcome, type ProviderModelOutcome, type ProviderPanelKind, type ProviderPanelLabels, type ProviderPanelView, type ProviderSecretGrantPort } from '#surfaces/core/terminal-panels/index.js';
import type { ProviderWindowPort } from './context.js';
import { SubscriptionWindow } from './subscription-window.js';
import { pinSessionModel, referenceId } from './session-pin.js';

/** `/provider` as a list (T4 PROVIDER-CONNECT): each kind with its state and stored key name; connect (or replace the key) and disconnect. */
export function providerPanelTree(view: ProviderPanelView, labels: ProviderPanelLabels, models = false, signIn?: string, login?: Readonly<{ kinds: readonly string[]; action: string; existing?: string }>): PickerTree {
  // Walk B2: a connected provider comes first, so the cursor starts on it (stable order otherwise).
  const kinds = [...view.kinds.filter(kind => kind.connected), ...view.kinds.filter(kind => !kind.connected)];
  return { title: view.title, items: kinds.map((kind): PickerNode => ({ id: kind.id, label: kind.label, detail: kind.pendingNote ? `${kind.pendingNote} · ${kind.detail}` : kind.detail, keywords: [kind.id, ...(kind.keyName ? [kind.keyName] : [])],
    // FIX8b: the ChatGPT sign-in row has no key or catalog: its one action opens the sign-in window.
    ...(kind.blocked ? { blocked: { reason: kind.blocked } } : kind.id === signIn ? { childTitle: kind.label, children: [{ id: 'connect', label: labels.actions.signIn }] } : kind.legacy ? { childTitle: kind.label, children: [{ id: 'disconnect', label: labels.actions.disconnect }] }
      : { childTitle: kind.label, children: [
      // Walk B2: with models already connected, the existing sign-in comes first; a new sign-in stays one row down.
      ...(kind.connected && login?.existing && login.kinds.includes(kind.id) ? [{ id: 'existing', label: login.existing }] : []),
      ...(login?.kinds.includes(kind.id) ? [{ id: 'login', label: login.action }] : []), // PV 3: sign in with the CLI, then connect
      { id: 'connect', label: kind.keyStored ? labels.actions.replace : kind.keyName === null ? labels.actions.connectNoKey : kind.keyRequired ? labels.actions.connect : labels.actions.connectKeyOptional }, // BeUser: a CLI subscription signs in, no key
      // A sign-in that already exists is connected without a new one; the choice is made here, before any card.
      ...(!kind.connected && login?.existing && login.kinds.includes(kind.id) ? [{ id: 'existing', label: login.existing }] : []),
      ...(kind.keyStored && kind.grantRequired ? [{ id: 'grant', label: labels.actions.grant }] : []),
      // T4-B: connect one of the kind's models (governed models.connect), offered where the host binds it and the kind lists models.
      ...(models && (kind.models.length || kind.discoversModels) ? [{ id: 'model', label: labels.actions.model, ...(kind.modelBlocked ? { blocked: { reason: kind.modelBlocked } } : {}) }] : []),
      ...(kind.keyStored ? [{ id: 'disconnect', label: labels.actions.disconnect }] : [])] }) })) };
}
/** T4-B: the kind's models as a list (labels first; the exact id is the dimmed detail). */
export function providerModelTree(kind: ProviderPanelKind, labels: ProviderPanelLabels): PickerTree {
  return { title: fillTemplate(labels.modelTitle, { kind: kind.label }), items: kind.models.map(model => ({ id: model.id, label: model.label, detail: model.detail, keywords: [model.detail],
    ...(model.blocked ? { blocked: { reason: model.blocked } } : {}) })) };
}

const OTHER = ':other';
/** The address list of a kind (owner 2026-10-08, D3): the known addresses, then "a new address…" as the last row (the narrow typed exception). */
function providerEndpointTree(kind: ProviderPanelKind, labels: ProviderPanelLabels): PickerTree {
  return { title: `${kind.label} · ${labels.endpointTitle}`, items: [...kind.endpointChoices.map(choice => ({ id: choice.id, label: choice.label, detail: choice.url })),
    { id: OTHER, label: labels.endpointOther }] };
}

/**
 * `/provider` opened by the chat for one connection. `largeContext`: the conversation's size measured before the message's steps (a pin forgets it).
 * `answered`: what the person said to the window's own "use it now", so nobody asks it again.
 */
export type ProviderPanelFocus = Readonly<{ kind: string; offer?: ModelOffer; address?: string; largeContext: number | null; answered(use: 'used' | 'fresh' | 'kept'): void }>;
/** `forModel` (T4-B): the address is chosen for a model connection, not for storing a key. */
type Step = { kind: 'workspace'; target: ProviderPanelKind; endpoint: string | null; workspaces: readonly Readonly<{ id: string; name: string }>[] } | Readonly<{ kind: 'list' } | { kind: 'endpoint'; target: ProviderPanelKind; forModel?: true } | { kind: 'address'; target: ProviderPanelKind; text: string; problem: string | null; forModel?: true }
  | { kind: 'preview'; target: ProviderPanelKind; text: string; base: string; check: string; forModel?: true } | { kind: 'key'; target: ProviderPanelKind; endpoint: string | null; grant?: boolean }
  | { kind: 'optional-key'; target: ProviderPanelKind; endpoint: string | null }
  | { kind: 'key-consent'; target: ProviderPanelKind; endpoint: string | null; grant: boolean; lines: readonly import('#surfaces/core/terminal-panels/index.js').PanelLine[] }
  | { kind: 'api-list' } | { kind: 'start'; target: ProviderPanelKind } | { kind: 'siwc' } | { kind: 'busy'; leave?: () => void } | { kind: 'use'; title: string; lines: readonly import('#surfaces/core/terminal-panels/index.js').PanelLine[]; summary: string | null; settled: boolean; choice: ModelPanelChoice }
  | { kind: 'result'; outcome: ProviderConnectOutcome } | { kind: 'confirm'; target: ProviderPanelKind }
  | { kind: 'model'; target: ProviderPanelKind; endpoint: string | null } | { kind: 'connected'; outcome: ProviderModelOutcome } | { kind: 'budget' } | { kind: 'cache' }
  | { kind: 'grant'; question: Awaited<ReturnType<ProviderSecretGrantPort['question']>>; answer: (yes: boolean) => void }
  | { kind: 'subscription'; target: ProviderPanelKind; existing?: boolean } | { kind: 'refusal'; title: string; lines: readonly import('#surfaces/core/terminal-panels/index.js').PanelLine[] }>;
/** The typed refusal that opens the first-use card: a main-vault key without a grant in this project (name and project only, never a value). */
const grantRefusal = (error: unknown): Readonly<{ name: string; project: string }> | null => {
  const { code, params } = (error ?? {}) as { code?: unknown; params?: Record<string, unknown> };
  return code === 'SECRET_GRANT_REQUIRED' && typeof params?.['name'] === 'string' && typeof params['project'] === 'string' ? { name: params['name'], project: params['project'] } : null;
};
const API = ':api-key';
const BUDGET = ':budget', CACHE = ':cache', LATER = ':later', USE = ':use', USE_FRESH = ':use-fresh';

type OperationCustodyRefusal = Readonly<{ id: string; code: 'SIWC_STORE_NOT_PERSONAL' | 'OAUTH_CONNECTION_STORE_REQUIRED';
  reason: PersonalCustodyRefusal | undefined; directory: boolean; message: string }>;
function preflightCanClear(refusal: OperationCustodyRefusal): boolean {
  // The preflight checks the selected backend and host conditions. A generic unsafe-root can also come from the binding file.
  return refusal.code === 'OAUTH_CONNECTION_STORE_REQUIRED' || refusal.reason === 'remote-store' || refusal.reason === 'unknown-locality'
    || (refusal.reason === 'unsafe-root' && refusal.directory);
}

/**
 * `/provider` as a window: connect a kind (its address chosen from a list when it takes one — a typed address only as the list's last row,
 * checked and previewed — then the key, masked, with how it is kept, then the free check and its typed result; only a passing check stores the
 * key, through the runtime service), or disconnect it (the stored key is removed). Results stay in the window (owner 2026-10-08: slash output
 * only in a window); the key lives only in the entry and the one connect call: it is never drawn, pushed to scrollback or kept here.
 */
export function ProviderPanel({ port, labels, push, openApproval, onError, onClose, errorText, laterLabel, model, focus }: { readonly port: ProviderWindowPort; readonly labels: PanelLabels;
  /** `/model`'s port: after a connection the window offers to use the connected model in this session (absent: only the result is shown). */
  readonly model?: ModelPanelPort | undefined;
  readonly push: (notices: readonly PanelNotice[]) => void; readonly openApproval?: (approvalId: string) => void; readonly onError: (error: unknown) => void;
  readonly onClose: () => void; readonly errorText?: (error: unknown) => string; readonly laterLabel?: string;
  /** The connection the chat asked for: the window starts at its first choice (a typed address already filled in). The person opened nothing
   * here, so before that choice there is no request, program, sign-in or record, and a held Enter is not a choice. */
  readonly focus?: ProviderPanelFocus | undefined }) {
  const words = labels.provider, known = useHumanTextSecrets(), focused = useRef(focus);
  const [view, setView] = useState<ProviderPanelView | null>(null);
  const [checked, setChecked] = useState(false);
  const timing = useTimingFrame(checked, view !== null);
  const [step, setStep] = useState<Step>({ kind: 'list' });
  const [state, setState] = useState<PickerState>(PICKER_INITIAL);
  const [generation, setGeneration] = useState(0);
  const [refusals, setRefusals] = useState<Readonly<Record<string, string>>>({});
  const [preflightCustody, setPreflightCustody] = useState<Readonly<{ id: string; reason: string }> | null>(null);
  const [operationCustody, setOperationCustody] = useState<OperationCustodyRefusal | null>(null);
  const connecting = useRef<string | null>(null);
  /** The last typed address of each kind: a key that confirms nothing never loses it. */
  const endpointFilter = useRef('');
  const typed = useRef(new Map<string, Readonly<{ text: string; base: string | null }>>());
  // Stage 1: the scope budget row (create / change) above the kinds; a budget read failure only hides the row.
  const [budget, setBudget] = useState<BudgetPanelView | null>(null);
  // CACHE-SLICE1: the cache migration row (existing profiles without a cache choice); a read failure only hides the row.
  const [cache, setCache] = useState<CachePanelView | null>(null);
  const inspection = useRef(0), mounted = useRef(true), inspectionAbort = useRef<AbortController | null>(null);
  const reload = useCallback(async (closeOnError = false) => { const generation = ++inspection.current; inspectionAbort.current?.abort(); const abort = new AbortController(); inspectionAbort.current = abort; setChecked(false);
    const active = () => mounted.current && inspection.current === generation && !abort.signal.aborted;
    const publish = (view: ProviderPanelView) => { if (active()) { setView(view); return timing.frame(); } };
    void timing.run(() => port.inspectCustody?.()).then(result => {
      if (!active() || !result) return;
      const { id, reason } = result;
      setPreflightCustody(previous => reason !== null ? { id, reason } : previous?.id === id ? null : previous);
      if (reason === null) setOperationCustody(previous => previous?.id === id && preflightCanClear(previous) ? null : previous);
    }).catch(() => {});
    try {
      const result = await port.inspect(publish, abort.signal, focused.current !== undefined);
      if (!active()) return;
      setView(result); setChecked(true);
      const budget = port.budget ? await port.budget.inspect().catch(() => null) : null;
      if (!active()) return;
      setBudget(budget);
      const cache = port.cache ? await port.cache.inspect().catch(() => null) : null;
      if (active()) setCache(cache);
    } catch (error) { if (active()) { timing.fail(); exits.current.onError(error); if (closeOnError) exits.current.onClose(); } }
  }, [port]);
  const exits = useRef({ onError, onClose });
  exits.current = { onError, onClose };
  useEffect(() => { mounted.current = true; void timing.run(() => reload(true));
    return () => { mounted.current = false; inspection.current++; inspectionAbort.current?.abort(); }; }, [reload]);
  // Opened for one connection from the chat: leaving a step leaves the window, never into a list the person did not ask for.
  const back = () => { if (focus) { exits.current.onClose(); return; } setGeneration(value => value + 1); setStep({ kind: 'list' }); void reload(); };
  // A refused connection belongs beside the alternatives, not in the onboarding host's fatal-error path.
  const failed = (error: unknown) => {
    const typed = error as { code?: string; params?: Readonly<Record<string, string | number> & { reason?: PersonalCustodyRefusal }> }, locale = port.locale ?? port.siwc?.locale;
    const entry = typed?.code ? ErrorRegistry.describe(error, locale) : undefined;
    const message = [errorText?.(error) ?? entry?.message ?? (error instanceof Error ? error.message : String(error)), entry?.suggestion].filter(Boolean).join('\n');
    const id = connecting.current;
    // Without a list to return to, the reason gets its own page; closing it closes the window.
    if (focus) { setStep({ kind: 'refusal', title: view?.kinds.find(kind => kind.id === id)?.label ?? words.title, lines: message.split('\n').map(text => ({ label: '', text, tone: 'warning' })) }); return; }
    if (id && id === port.siwc?.connection && (typed?.code === 'SIWC_STORE_NOT_PERSONAL' || typed?.code === 'OAUTH_CONNECTION_STORE_REQUIRED')) {
      const { reason, folder, path, mode } = typed.params ?? {};
      const directory = (folder === 'root' || folder === 'parent') && typeof path === 'string' && typeof mode === 'string';
      setOperationCustody({ id, code: typed.code, reason, directory, message });
    } else if (id) setRefusals(previous => ({ ...previous, [id]: message }));
    back();
  };
  /**
   * PRE-8 v2: runs one step; a typed `SECRET_GRANT_REQUIRED` opens the SAME first-use card (only where the composition offers it: solo, attested
   * terminal). Yes records the governed grant and runs the step once more; no, a refused offer, a failed grant or a second refusal end at `refused`.
   */
  const granting = <T,>(work: () => Promise<T>, done: (value: T) => void, refused: (error: unknown) => void = failed) => {
    work().then(done, async (error: unknown) => {
      const asked = grantRefusal(error), card = port.secretGrant;
      if (!asked || !card || !await card.offer().catch(() => false)) { refused(error); return; }
      let question;
      try { question = await card.question(asked.name, asked.project); } catch (error) { refused(error); return; }
      setStep({ kind: 'grant', question, answer: yes => {
        if (!yes) { refused(error); return; }
        setStep({ kind: 'busy' });
        card.grant(asked.name).then(() => work().then(done, refused), refused);
      } });
    });
  };
  const reviewStore = (next: () => void, intent?: 'default') => {
    if (!port.reviewStore) { next(); return; }
    setStep({ kind: 'busy' });
    port.reviewStore(question => new Promise<boolean>(answer => {
      if (!mounted.current) { answer(false); return; }
      setStep({ kind: 'grant', question, answer: yes => { setStep({ kind: 'busy' }); answer(yes); } });
    }), intent).then(ok => { if (mounted.current) { if (ok) next(); else back(); } }, failed);
  };
  const beginKey = (target: ProviderPanelKind, endpoint: string | null) => {
    if (!port.prepareKey) { setStep({ kind: 'key', target, endpoint }); return; }
    setStep({ kind: 'busy' });
    reviewStore(() => { void port.prepareKey!(target.id, endpoint).then(prepared => setStep({ kind: 'key-consent', target, endpoint, ...prepared }), failed); }, 'default');
  };
  /** One step back from a question about an address: the typed text again, or the address list; a kind with a fixed address returns to the list. */
  const reopenAddress = (target: ProviderPanelKind, endpoint: string | null) => {
    const last = typed.current.get(target.id);
    if (!target.endpointEditable) back();
    else setStep(last && last.base === endpoint ? { kind: 'address', target, text: last.text, problem: null } : { kind: 'endpoint', target });
  };
  /** After a connection: a model of it that can be used now is offered in the same window (the session's own or the project's default first);
   * otherwise the result stands alone. */
  const offerUse = (models: readonly ModelPanelReference[] | undefined, title: string, lines: ProviderModelOutcome['lines'], summary: string | null, settled: boolean, otherwise: Step) => {
    if (!model || !models?.length) { setStep(otherwise); return; }
    let left = false; // Esc while the model is looked up shows the result alone
    setStep({ kind: 'busy', leave: () => { left = true; focus?.answered('kept'); setStep(otherwise); } });
    const pinned = model.pinned(), current = (row: ModelPanelChoice) => pinned ? referenceId(row.reference) === referenceId(pinned) : row.configured;
    model.inspect().then(({ choices }) => {
      const usable = models.flatMap(reference => choices.filter(row => row.blocked === null && referenceId(row.reference) === referenceId(reference)));
      return usable.find(current) ?? usable[0];
    }, () => undefined)
      .then(choice => { if (mounted.current && !left) setStep(choice ? { kind: 'use', title, lines, summary, settled, choice } : otherwise); });
  };
  const connected = (outcome: ProviderModelOutcome) => offerUse(outcome.connected ? outcome.models : undefined, outcome.title, outcome.lines, outcome.summary, outcome.settled === true, { kind: 'connected', outcome });
  const stored = (outcome: ProviderConnectOutcome) => offerUse(outcome.models, outcome.title, outcome.lines, null, true, { kind: 'result', outcome });
  const withoutKey = (target: ProviderPanelKind, endpoint: string | null) => {
    setStep({ kind: 'busy' });
    port.connect({ kind: target.id, endpoint, key: null }).then(outcome => !outcome.workspaces ? stored(outcome) : setStep({ kind: 'workspace', target, endpoint, workspaces: outcome.workspaces }), failed);
  };
  const beginConnection = (target: ProviderPanelKind, endpoint: string | null) => {
    if (!port.prepareKey || target.keyRequired) { beginKey(target, endpoint); return; }
    if (target.keyName === null) { withoutKey(target, endpoint); return; }
    setStep({ kind: 'optional-key', target, endpoint });
  };
  const chooseModels = (target: ProviderPanelKind, endpoint: string | null) => {
    if (!target.discoversModels || !port.listModels) { setStep({ kind: 'model', target, endpoint }); return; }
    setStep({ kind: 'busy' });
    granting(() => port.listModels!(target.id, endpoint), models => setStep({ kind: 'model', target: { ...target, models }, endpoint }));
  };
  const title = (text: string) => [span(text, { bold: true })];
  if (step.kind === 'siwc' && port.siwc) return <Suspense fallback={null}><SiwcWindow port={port.siwc} onClose={back} onError={failed} onApi={() => { setState(PICKER_INITIAL); setStep({ kind: 'api-list' }); }} /></Suspense>;
  if (!view || step.kind === 'busy' || focused.current && !checked) return <PickerWindow title={title(words.title)} body={[{ spans: [span(view ? words.checking : labels.loading)] }]} bodyRows={BODY_ROWS} tree={null}
    labels={labels.picker} listHints={words.hints} position={labels.position} onResult={() => undefined}
    {...(step.kind === 'busy' && step.leave ? { onClose: step.leave } : {})} />;
  if (step.kind === 'budget' && budget && port.budget) return <BudgetWindow port={port.budget} view={budget} labels={labels} push={push} onDone={back} />;
  if (step.kind === 'cache' && cache && port.cache) return <CacheWindow port={port.cache} view={cache} labels={labels} push={push} onError={onError} onDone={back}
    {...(openApproval ? { openApproval: (approvalId: string) => { openApproval(approvalId); onClose(); } } : {})} />;
  if (step.kind === 'grant') return <QuestionWindow title={step.question.title} lines={step.question.lines} hints={step.question.prompt} position={labels.position}
    onAnswer={value => step.answer(value === true)} />;
  if (step.kind === 'subscription' && port.subscription) return <SubscriptionWindow port={port.subscription} offer={focus?.offer} kind={step.target} labels={labels} onBack={back} existing={step.existing === true} guarded={focus !== undefined}
    {...(focus && port.subscription.isolated ? { unsupported: async () => await port.subscription!.isolated!() ? null
      : port.subscription!.refusal(step.target.id, view.kinds.filter(kind => !kind.blocked && !kind.legacy && !port.subscription!.kinds.includes(kind.id)).map(kind => kind.label)) } : {})}
    onDone={connected} />;
  if (step.kind === 'refusal') return <LinesWindow title={step.title} lines={step.lines} hints={words.resultHints} position={labels.position} onClose={back} />;
  if (step.kind === 'result') return <LinesWindow title={step.outcome.title} lines={step.outcome.lines} hints={words.resultHints} position={labels.position} onClose={back} />;
  // T4-B: a model connection's result; closing it leaves its one system summary line (and opens the approval card policy asked for).
  if (step.kind === 'connected') return <LinesWindow title={step.outcome.title} lines={step.outcome.lines} hints={words.resultHints} position={labels.position} onClose={() => {
    push([{ level: step.outcome.connected ? 'info' : 'warning', text: step.outcome.summary }]);
    if (step.outcome.approvalId && openApproval) { openApproval(step.outcome.approvalId); onClose(); return; }
    // BeUser re-walk (3t): a connected model ends the errand - closing its result closes the window (inside /model: back to the refreshed list).
    if (step.outcome.connected) { onClose(); return; }
    back();
  }} />;
  if (step.kind === 'use') {
    const { title: heading, lines, summary, settled, choice } = step, tokens = focus ? focus.largeContext : model?.largeContext?.() ?? null, locale = port.locale;
    const use = t('tui.provider.use.now', { model: choice.label }, locale);
    const next = t('tui.provider.model.next', {}, locale); // the choice below replaces the "choose it with /model" line
    // The connection is already made: only what using the model costs must be in view for the choice; warnings, then the record of the steps, scroll
    // below it. A connection that names no spending (a paid API) is read to its end first.
    const spend = t('tui.provider.model.field.spend', {}, locale), shown = lines.filter(line => line.text !== next);
    const rank = (line: (typeof shown)[number]) => line.label === spend ? 0 : line.tone === 'warning' ? 1 : 2, free = shown.some(line => line.label === spend);
    const body = panelWindowLines(free ? [...shown].sort((a, b) => rank(a) - rank(b)) : shown, known).map((line, index) => free && index === 0 ? { ...line, decisionLine: true as const } : line);
    // A decision: an Enter held since the step before never answers it.
    return <PickerWindow confirm title={title(heading)} body={body} bodyRows={USE_BODY_ROWS} wholeBody labels={labels.picker} position={labels.position} pickerKey="use"
      tree={{ title: heading, items: [...(tokens === null ? [{ id: USE, label: use }] : [{ id: USE, label: `${use} · ${labels.model.switch.keep}` }, { id: USE_FRESH, label: `${use} · ${labels.model.switch.fresh}` }]),
        { id: 'cancel', label: t('tui.provider.use.later', {}, locale) }] }} onResult={result => {
        const say = () => { if (summary) push([{ level: 'info', text: summary }]); };
        const used = result.kind === 'selected' && result.id !== 'cancel' && Boolean(model);
        focus?.answered(!used ? 'kept' : result.id === USE_FRESH ? 'fresh' : 'used');
        if (!used || !model) { say(); onClose(); return; }
        if (!settled) say(); // what the connection left to do stays said; "choose it with /model" does not, once it is chosen
        let left = false; // Esc while the model is prepared leaves it unpinned
        setStep({ kind: 'busy', leave: () => { left = true; focus?.answered('kept'); if (settled) say(); onClose(); } });
        pinSessionModel(model, port, choice, result.id === USE_FRESH, labels.model, () => mounted.current && !left)
          .then(notices => { if (notices) { push(notices); onClose(); } }, error => { if (!left) { onError(error); onClose(); } });
      }} />;
  }
  if (step.kind === 'workspace') return <PickerWindow title={title(step.target.label)} bodyRows={BODY_ROWS} labels={labels.picker} position={labels.position}
    tree={{ title: step.target.label, items: step.workspaces.map(row => ({ id: row.id, label: row.name, detail: row.id, unscoped: true })) }} onResult={result => {
      if (result.kind !== 'selected' || !port.connectModel) { back(); return; }
      const selected = step; setStep({ kind: 'busy' });
      granting(() => port.connectModel!({ kind: selected.target.id, endpoint: selected.endpoint, model: 'pull:available', workspaceId: result.id }), connected);
    }} />;
  if (step.kind === 'model') {
    const { target, endpoint } = step, connectModel = port.connectModel;
    return <PickerWindow title={title(fillTemplate(words.modelTitle, { kind: target.label }))} bodyRows={BODY_ROWS} labels={labels.picker} position={labels.position}
      body={target.models.length ? [] : [{ spans: [span(words.modelEmpty, { role: 'muted' })] }]} pickerKey="model"
      tree={providerModelTree(target, words)} onResult={result => {
        if (result.kind !== 'selected' || !connectModel) { back(); return; }
        setStep({ kind: 'busy' });
        granting(() => connectModel({ kind: target.id, endpoint, model: result.id }), connected);
      }} />;
  }
  if (step.kind === 'optional-key') return <QuestionWindow alternative key="optional-key" title={words.optionalKeyQuestion} lines={[]}
    hints={words.optionalKeyKeys} position={labels.position} onAnswer={answer => {
      if (answer === null) { reopenAddress(step.target, step.endpoint); return; }
      if (answer) beginKey(step.target, step.endpoint); else withoutKey(step.target, step.endpoint);
    }} />;
  if (step.kind === 'key-consent') return <QuestionWindow key="key-consent" title={fillTemplate(words.keyTitle, { kind: step.target.label })} lines={step.lines}
    hints={words.previewKeys} position={labels.position} onAnswer={answer => {
      if (!answer) { reopenAddress(step.target, step.endpoint); return; }
      setStep({ kind: 'key', target: step.target, endpoint: step.endpoint, grant: step.grant });
    }} />;
  if (step.kind === 'confirm') return <QuestionWindow title={fillTemplate(words.disconnectTitle, { kind: step.target.label })} lines={[]} hints={words.disconnectKeys} position={labels.position}
    onAnswer={answer => {
      if (!answer) { back(); return; }
      setStep({ kind: 'busy' });
      // The answer stays in the window too (no scrollback line).
      port.disconnect(step.target.id).then(lines => setStep({ kind: 'result', outcome: { stored: false, title: step.target.label, lines: lines.map(text => ({ label: '', text })) } }),
        failed);
    }} />;
  if (step.kind === 'endpoint') {
    const target = step.target, address = (text: string) => setStep({ kind: 'address', target, text, problem: null, ...(step.forModel ? { forModel: true } : {}) });
    return <PickerWindow confirm={focus !== undefined} title={title(`${target.label} · ${words.endpointTitle}`)} bodyRows={BODY_ROWS} labels={labels.picker} position={labels.position} pickerKey="endpoint"
      tree={providerEndpointTree(target, words)} onState={next => { endpointFilter.current = next.filter; }}
      onOutcome={outcome => { if (outcome.kind === 'invalid') address(endpointFilter.current); /* an address typed into the list itself */ }} onResult={result => {
        if (result.kind !== 'selected') { back(); return; }
        const choice = target.endpointChoices.find(item => item.id === result.id);
        if (choice && step.forModel) { chooseModels(target, choice.url); return; }
        if (choice) beginConnection(target, choice.url);
        else address(typed.current.get(target.id)?.text ?? '');
      }} />;
  }
  // Each entry step is its own window instance (key): an accepted entry stays deaf, and the key step never inherits the address's text.
  if (step.kind === 'address') return <EntryWindow key="address" title={`${step.target.label} · ${words.endpointOther}`} hints={words.endpointHint} position={labels.position}
    initial={step.text} problem={step.problem} onCancel={() => setStep({ kind: 'endpoint', target: step.target, ...(step.forModel ? { forModel: true } : {}) })}
    onSubmit={text => {
      const checked = port.endpoint(step.target.id, text);
      typed.current.set(step.target.id, { text: text.trim(), base: checked.ok ? checked.base : null });
      if (!checked.ok) return checked.reason;
      setStep({ kind: 'preview', target: step.target, text: text.trim(), base: checked.base, check: checked.check, ...(step.forModel ? { forModel: true } : {}) });
      return null;
    }} />;
  if (step.kind === 'preview') return <QuestionWindow title={words.previewTitle} hints={words.previewKeys} position={labels.position}
    lines={[{ label: words.previewAddress, text: step.base }, ...(step.forModel ? [] : [{ label: words.previewCheck, text: `GET ${step.check}`, tone: 'muted' as const }]),
      // T4-B (Jev da5312fb): the key name this address gets is shown before anything is saved.
      ...((name => name ? [{ label: words.keyName, text: name }] : [])(port.keyName?.(step.target.id, step.base) ?? null))]}
    onAnswer={answer => {
      if (answer && step.forModel) { chooseModels(step.target, step.base); return; }
      if (answer) beginConnection(step.target, step.base);
      else setStep({ kind: 'address', target: step.target, text: step.text, problem: null, ...(step.forModel ? { forModel: true } : {}) });
    }} />;
  if (step.kind === 'key') {
    const { target, endpoint } = step;
    const keyName = port.keyName?.(target.id, endpoint) ?? null;
    return <EntryWindow key="key" title={fillTemplate(words.keyTitle, { kind: target.label })} body={panelWindowLines([...(keyName ? [{ label: words.keyName, text: keyName }] : []),
      ...port.transparency])} masked
      hints={target.keyRequired ? words.keyHint : words.keyOptionalHint} position={labels.position} onCancel={() => reopenAddress(target, endpoint)}
      onSubmit={text => {
        if (target.keyRequired && !text) return words.keyRequired;
        setStep({ kind: 'busy' });
        port.connect({ kind: target.id, endpoint, key: text === '' ? null : text, ...(step.grant !== undefined ? { grant: step.grant } : {}) }).then(outcome => {
          if (outcome.workspaces) { setStep({ kind: 'workspace', target, endpoint, workspaces: outcome.workspaces }); return; }
          // PRE-8 v2: a key just stored in the main vault is offered to this project right away (the same card); declining keeps the stored key.
          const name = outcome.stored ? outcome.keyName ?? null : null, check = port.secretGrant?.check;
          if (port.prepareKey || !name || !check) { stored(outcome); return; }
          granting(() => check(name), () => stored(outcome), error => { onError(error); setStep({ kind: 'result', outcome }); });
        }, failed);
        return null;
      }} />;
  }
  const begin = (target: ProviderPanelKind, action: string) => {
    if ((action === 'login' || action === 'existing') && port.subscription) { setStep({ kind: 'subscription', target, existing: action === 'existing' }); return; }
    if ((action === 'model' || action === 'connect') && port.siwc?.connection === target.id) { reviewStore(() => setStep({ kind: 'siwc' })); return; }
    if (action === 'model') {
      if (target.endpointEditable) setStep({ kind: 'endpoint', target, forModel: true }); else chooseModels(target, null);
      return;
    }
    if (target.endpointEditable) setStep({ kind: 'endpoint', target }); else beginConnection(target, null);
  };
  if (step.kind === 'start') { const locale = port.locale ?? port.siwc?.locale;
    return <QuestionWindow title={t('terminal.step.startTitle', { connection: step.target.label }, locale)} lines={[{ label: '', text: t('terminal.step.startNothing', {}, locale) }]} hints={t('terminal.step.keys', {}, locale)}
      position={labels.position} onAnswer={answer => { if (answer === true) begin(step.target, 'connect'); else back(); }} />; }
  const wanted = checked && step.kind === 'list' ? focused.current : undefined;
  if (wanted) {
    const target = view.kinds.find(kind => kind.id === wanted.kind && !kind.blocked), typed = target?.endpointEditable && wanted.address ? port.endpoint(target.id, wanted.address) : null;
    if (wanted.offer && (!target || target.modelBlocked || !port.subscription?.kinds.includes(target.id))) {
      const reason = target?.modelBlocked ?? view.kinds.find(kind => kind.id === wanted.kind)?.blocked ?? t('tui.provider.unavailable', {}, port.locale);
      return <LinesWindow title={wanted.offer.label} lines={[{ label: '', text: reason }]} hints={words.resultHints} position={labels.position} onClose={back} />;
    }
    focused.current = undefined;
    if (target) { connecting.current = target.id; queueMicrotask(() => { if (!mounted.current) return;
      if (wanted.offer) begin(target, 'existing');
      else if (typed?.ok) setStep({ kind: 'preview', target, text: wanted.address!, base: typed.base, check: typed.check });
      else if (port.subscription?.kinds.includes(target.id)) begin(target, 'login');
      // The sign-in window and the address list start with the person's own choice; every other connection gets one here.
      else if (target.endpointEditable) begin(target, 'connect'); else setStep({ kind: 'start', target }); }); }
  }
  const chosen = (result: PickerResult, at: PickerState) => {
    if (result.kind !== 'selected') { if (step.kind === 'api-list') back(); else onClose(); return; }
    if (result.id === API) { setState(PICKER_INITIAL); setStep({ kind: 'api-list' }); return; }
    if (result.id === LATER) { onClose(); return; }
    if (result.id === BUDGET) { setState(at); setStep({ kind: 'budget' }); return; }
    if (result.id === CACHE) { setState(at); setStep({ kind: 'cache' }); return; }
    const [id, action] = result.path, target = view.kinds.find(kind => kind.id === id);
    if (!target || !action) { setState(at); back(); return; }
    connecting.current = target.id;
    // A filtered list's position is not the provider's position in the full list returned after a refusal.
    const rootPos = view.kinds.indexOf(target);
    setState({ ...PICKER_INITIAL, pos: rootPos });
    if (action === 'grant' && target.keyName && port.secretGrant?.check) {
      setStep({ kind: 'busy' }); granting(() => port.secretGrant!.check!(target.keyName!), () => back()); return;
    }
    if (action === 'disconnect') { setStep({ kind: 'confirm', target }); return; }
    begin(target, action);
  };
  const body = [...(view.kinds.length ? [] : [{ spans: [span(words.empty, { role: 'muted' as const })] }]),
    // The notes speak of every connection, so they stay with the list: inside one provider they would only hold its actions back.
    ...(state.trail.length ? [] : view.notes).map(note => ({ spans: [span(note, { role: 'warning' as const })] })),
    // K6: a key-only kind says so in the window body too (a narrow terminal may cut the row's detail).
    ...view.kinds.filter(kind => kind.pendingNote).map(kind => ({ spans: [span(`${kind.label}: `, { bold: true }), span(kind.pendingNote!, { role: 'muted' as const })] }))];
  const apiOnly = step.kind === 'api-list';
  const apiLabel = t('siwc.card.apiKey', {}, port.locale ?? port.siwc?.locale);
  const listTitle = apiOnly ? t('tui.provider.apiTitle', {}, port.locale ?? port.siwc?.locale) : view.title;
  const shownKinds = apiOnly ? view.kinds.filter(kind => kind.billing === 'metered' || kind.billing === undefined && (kind.keyRequired || kind.keyName !== null)) : view.kinds;
  const kinds = shownKinds.map(kind => {
    const reason = operationCustody?.id === kind.id ? operationCustody.message : preflightCustody?.id === kind.id ? preflightCustody.reason : refusals[kind.id];
    return reason ? { ...kind, blocked: reason } : kind;
  });
  const tree = withRows(providerPanelTree({ ...view, title: listTitle, kinds }, words, Boolean(port.connectModel), port.siwc?.connection, port.subscription && { kinds: port.subscription.kinds, action: port.subscription.words.action, existing: port.subscription.words.existingAction }),
    budgetEntry(budget, labels.budget), cacheEntry(cache, labels.cache));
  // PV 2a: Enter on a CLI subscription this host cannot run opens its refusal card, which lists the rows that can be used here.
  const refused = (outcome: PickerOutcome) => {
    const shown = outcome.kind === 'blocked' && state.trail.length === 0 ? pickerView(tree, state) : null, row = shown?.rows[shown.pos], card = port.subscription;
    if (!row || !card?.kinds.includes(row.id)) return;
    setStep({ kind: 'refusal', ...card.refusal(row.id, view.kinds.filter(kind => !kind.blocked && !kind.legacy).map(kind => kind.label)) });
  };
  return <PickerWindow submitFilter navigationIds={[API, LATER, BUDGET, CACHE]} title={title(listTitle)} body={body} bodyRows={view.notes.length ? REFUSAL_BODY_ROWS : BODY_ROWS} labels={labels.picker} position={labels.position} pickerKey={apiOnly ? 'api-list' : generation} initial={state} onState={setState}
    tree={{ ...tree, items: [...tree.items, ...(laterLabel ? [{ id: LATER, label: laterLabel }] : []), ...(!apiOnly ? [{ id: API, label: apiLabel }] : [])] }} onClose={apiOnly ? back : onClose} onResult={result => chosen(result, state)} onOutcome={refused} />;
}
/** The body rows every provider window keeps (an empty list's line, the notes and key-only kinds scroll past it). */
const BODY_ROWS = 1, REFUSAL_BODY_ROWS = 6, USE_BODY_ROWS = 4;
/** The connection rows first (BeUser r-rest 3: a subscription person starts on a connection, not on money); then the budget row when the window
 * offers a budget action, and (CACHE-SLICE1) the cache migration row when one is offered. */
function withRows(tree: PickerTree, entry: ReturnType<typeof budgetEntry>, cacheRow: ReturnType<typeof cacheEntry>): PickerTree {
  return { ...tree, items: [...tree.items, ...(entry ? [{ id: BUDGET, label: entry.label, detail: entry.detail }] : []),
    ...(cacheRow ? [{ id: CACHE, label: cacheRow.label, detail: cacheRow.detail }] : [])] };
}
