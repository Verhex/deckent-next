import { useEffect, useRef, useState } from 'react';
import { fillTemplate, span, useTerminalHandover } from '#surfaces/core/terminal-render-ink/index.js';
import { PICKER_INITIAL } from '#surfaces/core/terminal-picker/index.js';
import { EntryWindow, LinesWindow, PickerWindow, QuestionWindow, type ModelOffer, type PanelLabels, type PanelLine, type ProviderModelOutcome, type ProviderPanelKind } from '#surfaces/core/terminal-panels/index.js';
import type { ProviderDelegateClass, ProviderSubscriptionOutcome, ProviderSubscriptionPort } from './context.js';
import type { NativeAgentLoginMethod } from '#capabilities/index.js';

type Step = Readonly<{ kind: 'busy' } | { kind: 'dir'; owned: string; lines: readonly PanelLine[] } | { kind: 'existing'; lines: readonly PanelLine[] } | { kind: 'other'; problem: string | null }
  | { kind: 'method'; configDir: string | null }
  | { kind: 'ended'; title: string; lines: readonly PanelLine[]; retry: boolean }
  | { kind: 'consent'; outcome: ProviderSubscriptionOutcome; configDir: string | null; now: readonly ProviderDelegateClass[]; ticked: readonly ProviderDelegateClass[]; pos: number }
  | { kind: 'confirm'; outcome: ProviderSubscriptionOutcome; configDir: string | null; now: readonly ProviderDelegateClass[]; ticked: readonly ProviderDelegateClass[] }>;
const CLASSES: readonly ProviderDelegateClass[] = ['system', 'ai'];
/** The dir step's explanation and shell twin wrap on a narrow terminal; they keep this many rows (a longer body scrolls). */
const DIR_BODY_ROWS = 4;

/**
 * PV 3 (owner S10; proven UX: Claude Code `/login`, Codex login): a CLI subscription from `/provider`. The login dir (the Brain's own first, its
 * path shown), then the terminal is handed to the CLI's own sign-in as for `$EDITOR` (Ink suspended, the host's mouse and focus reports off,
 * SIGINT left to the CLI in the same foreground group; the registry bound ends it), a line break after the CLI's last output (2e), the governed
 * connect, and the person's delegated-use card: the consent in force ticked (a first connect takes ai, the default consent; workers need it), MCP never
 * grantable; a widening asks once more on an armed card.
 */
export function SubscriptionWindow({ port, offer, kind, labels, onDone, onBack, existing = false, guarded = false, unsupported }: { readonly port: ProviderSubscriptionPort; readonly kind: ProviderPanelKind;
  readonly labels: PanelLabels; readonly onDone: (outcome: ProviderModelOutcome) => void; readonly onBack: () => void;
  /** The person chose to connect the sign-in already in deckent's own directory: no CLI sign-in, as `deckent models connect` does. */
  readonly existing?: boolean; readonly offer?: ModelOffer | undefined;
  /** Opened from the chat, not by a key: the choices that start the sign-in arm first, so a held Enter answers none of them. */
  readonly guarded?: boolean;
  /** Asked after the person's first choice: the refusal when this host cannot run the sign-in (absent: the list already said so). */
  readonly unsupported?: () => Promise<Readonly<{ title: string; lines: readonly PanelLine[] }> | null> }) {
  const words = port.words, handOver = useTerminalHandover();
  const [step, setStep] = useState<Step>({ kind: 'busy' });
  const live = useRef(true);
  const show = (next: Step) => { if (live.current) setStep(next); };
  const ended = (title: string, lines: readonly PanelLine[], retry: boolean) => show({ kind: 'ended', title, lines, retry });
  // A refusal before anything starts (an AI or CI environment, no person terminal, a kind without a sign-in) ends here with its typed reason.
  const prepare = () => { show({ kind: 'busy' }); void port.prepare(kind.id, existing).then(ready => ready.owned === null ? ended(ready.title, ready.lines, ready.retry === true)
    : show(existing ? { kind: 'existing', lines: ready.lines } : { kind: 'dir', owned: ready.owned, lines: ready.lines })); };
  const opened = useRef(prepare);
  useEffect(() => { opened.current(); return () => { live.current = false; }; }, []);
  const connect = (configDir: string | null, delegate?: readonly ProviderDelegateClass[]) =>
    offer ? port.connect(kind.id, configDir, delegate, offer) : port.connect(kind.id, configDir, delegate);
  const methods = port.methods?.(kind.id) ?? [];
  const chooseMethod = (configDir: string | null) => methods.length > 1 ? show({ kind: 'method', configDir }) : signIn(configDir, methods[0]?.id);
  // Lead 2026-10-31: the card opens with the consent in force ticked (ai after a first connect), so an unchanged Enter keeps it; revoking is an untick.
  const connected = async (configDir: string | null, before: readonly PanelLine[]) => {
    const outcome = await connect(configDir), shown = { ...outcome, lines: [...before, ...outcome.lines] };
    if (outcome.state !== 'applied') { onDone(shown); return; }
    show({ kind: 'consent', outcome: shown, configDir, now: outcome.delegate, ticked: outcome.delegate, pos: 0 });
  };
  const signIn = (configDir: string | null, method?: NativeAgentLoginMethod) => {
    show({ kind: 'busy' });
    void (async () => {
      const done = await handOver(fillTemplate(words.banner, { kind: kind.label }), () => port.login(kind.id, configDir, method));
      if (!done || !done.signedIn) { ended(done?.title ?? kind.label, done?.lines ?? [], !done?.refused); return; }
      await connected(configDir, done.lines);
    })();
  };
  const supported = (next: () => void) => {
    if (!unsupported) { next(); return; }
    show({ kind: 'busy' });
    void unsupported().then(refusal => { if (!live.current) return; if (refusal) ended(refusal.title, refusal.lines, false); else next(); });
  };
  const who = (classes: readonly ProviderDelegateClass[]) => classes.length ? fillTemplate(words.youAnd, { classes: classes.join(', ') }) : words.onlyYou;
  const title = (text: string) => [span(text, { bold: true })];
  if (step.kind === 'busy') return <PickerWindow title={title(kind.label)} body={[{ spans: [span(labels.loading)] }]} bodyRows={1} tree={null} labels={labels.picker}
    position={labels.position} onResult={() => undefined} />;
  if (step.kind === 'ended') return step.retry
    ? <QuestionWindow title={step.title} lines={step.lines} hints={words.retryKeys} position={labels.position} onAnswer={answer => { if (answer) prepare(); else onBack(); }} />
    : <LinesWindow title={step.title} lines={step.lines} hints={labels.provider.resultHints} position={labels.position} onClose={onBack} />;
  if (step.kind === 'existing') return <QuestionWindow title={offer?.label ?? fillTemplate(words.existingQuestion, { kind: kind.label })}
    lines={offer ? [{ label: kind.label, text: offer.question }] : step.lines} hints={offer?.hints ?? words.existingKeys}
    position={labels.position} onAnswer={answer => { if (!answer) { offer?.dismiss(); onBack(); return; } supported(() => { show({ kind: 'busy' }); void connected(null, []); }); }} />;
  if (step.kind === 'other') return <EntryWindow key="login-dir" title={`${kind.label} · ${words.otherTitle}`} hints={words.otherHint} position={labels.position} problem={step.problem}
    onCancel={prepare} onSubmit={text => { if (!text.trim().startsWith('/')) return words.otherAbsolute; chooseMethod(text.trim()); return null; }} />;
  if (step.kind === 'method') return <PickerWindow confirm={guarded} title={title(`${kind.label} · ${words.methodTitle}`)} body={[{ spans: [span(words.methodHint ?? '')] }]} bodyRows={DIR_BODY_ROWS} wholeBody
    labels={labels.picker} position={labels.position} pickerKey="login-method"
    tree={{ title: words.methodTitle ?? kind.label, items: (port.methods?.(kind.id, step.configDir) ?? []).map(method => ({ id: method.id, label: method.label, detail: method.command })) }}
    onResult={result => { if (result.kind !== 'selected') { prepare(); return; } const method = methods.find(row => row.id === result.id); if (method) signIn(step.configDir, method.id); }} />;
  if (step.kind === 'dir') return <PickerWindow confirm={guarded} title={title(`${kind.label} · ${words.dirTitle}`)} body={step.lines.map(line => ({ spans: [...(line.label ? [span(`${line.label}: `, { bold: true })] : []),
    span(line.text, line.tone === 'muted' ? { role: 'muted' } : {})] }))} bodyRows={DIR_BODY_ROWS} wholeBody labels={labels.picker} position={labels.position} navigationIds={methods.length > 1 ? ['owned', 'other'] : ['other']} pickerKey="login-dir"
    tree={{ title: words.dirTitle, items: [{ id: 'owned', label: words.dirOwned, detail: step.owned }, { id: 'other', label: words.dirOther }] }}
    onResult={result => { if (result.kind !== 'selected') { onBack(); return; } supported(() => { if (result.id === 'other') show({ kind: 'other', problem: null }); else chooseMethod(null); }); }} />;
  if (step.kind === 'confirm') {
    const { outcome, configDir, now, ticked } = step;
    return <QuestionWindow title={fillTemplate(words.question, { classes: ticked.join(', '), kind: kind.label })} lines={[]} hints={words.questionKeys} position={labels.position}
      onAnswer={answer => {
        if (!answer) { show({ kind: 'consent', outcome, configDir, now, ticked, pos: 0 }); return; }
        show({ kind: 'busy' }); void connect(configDir, ticked).then(onDone);
      }} />;
  }
  const { outcome, configDir, now, ticked } = step, box = (id: ProviderDelegateClass) => `[${ticked.includes(id) ? 'x' : ' '}] `;
  const partial = outcome.state === 'applied' && outcome.partial;
  return <PickerWindow confirm title={title(fillTemplate(words.consentTitle, { kind: kind.label }))} body={[...(partial ? [outcome.title, ...partial.lines] : [fillTemplate(words.consentNow, { who: who(now) })]), ...now.includes('ai') ? [partial ? words.aiSharedPartial : words.aiShared] : [], words.configPolicy,
    ...(outcome.delegationBlocked ? [outcome.delegationBlocked] : [])].map(text => ({ spans: [span(text)] }))} bodyRows={partial ? 8 : 4} bodyPages wholeBody
    labels={labels.picker} position={labels.position} pickerKey={`consent:${ticked.join(',')}`} initial={{ ...PICKER_INITIAL, pos: step.pos }}
    tree={{ title: words.consentTitle, items: [{ id: 'confirm', label: partial && !ticked.length ? words.revokeCompatible : fillTemplate(words.consentConfirm, { who: who(ticked) }) },
      ...CLASSES.map(id => ({ id, label: `${box(id)}${words[id]}`, ...(outcome.delegationBlocked ? { blocked: { reason: outcome.delegationBlocked } } : {}) })),
      // Walk A5: the row says why it cannot be ticked, not only "[blocked]".
      { id: 'mcp', label: `[ ] ${words.mcp} · ${words.mcpBlocked}`, blocked: { reason: words.mcpBlocked } }] }}
    onResult={result => {
      // Esc keeps the consent as it is now; Enter on a class ticks or unticks it; the first row confirms what is ticked (nothing: only you).
      if (result.kind !== 'selected') { onDone(outcome); return; }
      const id = result.id as ProviderDelegateClass | 'confirm';
      if (id !== 'confirm') { show({ ...step, ticked: ticked.includes(id) ? ticked.filter(item => item !== id) : CLASSES.filter(item => item === id || ticked.includes(item)), pos: CLASSES.indexOf(id) + 1 }); return; }
      if (ticked.length === now.length && ticked.every(item => now.includes(item))) { onDone(outcome); return; }
      // Widening asks once more on an armed card; narrowing (fewer classes, or only you) is sent at once.
      if (ticked.some(item => !(partial ? partial.common : now).includes(item))) { show({ kind: 'confirm', outcome, configDir, now, ticked }); return; }
      show({ kind: 'busy' }); void connect(configDir, ticked).then(onDone);
    }} />;
}
