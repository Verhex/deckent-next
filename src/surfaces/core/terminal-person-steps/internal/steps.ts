import type { PersonStep } from '#domain/index.js';
import { shortId, t, type Locale } from '#platform/index.js';
import { requestedModel, pinSessionModel, referenceId, type ProviderPanelFocus, type ProviderWindowPort } from '#surfaces/core/terminal-provider/index.js';
import type { ModelPanelChoice, ModelPanelPort, ModelPanelReference, PanelLabels } from '#surfaces/core/terminal-panels/index.js';
import { span } from '#surfaces/core/terminal-render/index.js';
import type { SlashPickSpec } from '#surfaces/core/terminal-session/index.js';
import { systemSummaryEntry, type LocalExecution } from '#surfaces/core/terminal-work/index.js';
import type { WorkLedgerEntry } from '#surfaces/core/terminal-ledger/index.js';

export type StepRequest = Readonly<{ named: boolean; step: PersonStep; words?: string }>;
/**
 * The one turn the terminal starts itself after a message's steps: everything they connected as facts (English, model-facing), the model that turn
 * runs on when a connection changed it (`using`, said to it in `running`) and the one to return to if it does not answer. `pin`: the session's
 * choice as the connection's yes left it. Every later choice of a model is another object, so `followUpHolds` is the one rule that ends both.
 */
export type StepFollowUp = Readonly<{ facts: readonly string[]; using?: ModelPanelChoice; running?: string; previous?: ModelPanelChoice; pin?: ModelPanelReference | null }>;
/** The turn and the way back belong to the connection's own model only: any model the person chose after that yes, by whatever way, ends them. */
export const followUpHolds = (follow: StepFollowUp, now: ModelPanelReference | null): boolean => !follow.using || now === follow.pin;
type Ports = Readonly<{
  locale: Locale; hints: string; labels: PanelLabels | undefined; model: ModelPanelPort | undefined; provider: ProviderWindowPort | undefined;
  push(entries: readonly WorkLedgerEntry[]): void;
  /** A single-choice list window. */ ask(spec: SlashPickSpec): Promise<string | null>;
  /** A y/N card with nothing chosen beforehand; only `y` is yes. */ confirm(question: Readonly<{ title: string; lines: readonly Readonly<{ label: string; text: string }>[]; prompt: string }>, signal: AbortSignal): Promise<boolean>;
  openProvider(focus: ProviderPanelFocus, execution: LocalExecution): Promise<boolean>; openMode(execution: LocalExecution): Promise<boolean>;
  job(action: 'cancel' | 'hold' | 'resume', runId: string | null, execution: LocalExecution): Promise<void>;
  card(step: Extract<PersonStep, { targets: unknown }>, execution: LocalExecution): Promise<void>;
  openApproval(approvalId: string, execution: LocalExecution): Promise<void>;
  /** A fact for the model with the person's next message. */ note(fact: string): void;
}>;
const KEEP = ':keep';

/** Keep this input active until the person confirms the sentence. Nothing reaches chat on cancellation. */
export async function confirmDeliveryOrder({ input, signal }: LocalExecution, { locale, confirm }: Pick<Ports, 'locale' | 'confirm'>) {
  const yes = await confirm({ title: t('terminal.step.confirmDelivery', {}, locale), lines: [{ label: '', text: input.text }],
    prompt: t('terminal.step.keys', {}, locale) }, signal);
  return yes && !signal.aborted;
}

/**
 * Owner 379: opens what the model asked for in the turn that just ended, one after another, through the windows and cards that already exist. The
 * person decides in each; the model hears only a fact afterwards. A step the person's own message did not name says that the model suggests it and
 * starts from "no". Nothing here reads what a window held: a connection's outcome is the difference in that provider's usable models before and
 * after it. Returns what the terminal's own next turn is about, or null.
 */
export async function runPersonSteps(requests: readonly StepRequest[], execution: LocalExecution, ports: Ports): Promise<StepFollowUp | null> {
  const { locale, push } = ports;
  const tell = (text: string, level: 'info' | 'warning' = 'info') => push([systemSummaryEntry(text, level)]);
  const choices = async () => (await ports.model?.inspect())?.choices ?? [];
  const usable = (choice: ModelPanelChoice) => choice.blocked === null, name = (choice: ModelPanelChoice) => `${choice.label} (${choice.providerLabel ?? choice.group})`;
  const current = (all: readonly ModelPanelChoice[]) => { const pinned = ports.model!.pinned(); return all.find(choice => pinned ? referenceId(choice.reference) === referenceId(pinned) : choice.configured); };
  const costs = (choice: ModelPanelChoice) => (choice.billing ?? 'metered') === 'metered';
  const suggested = (what: string, lines: readonly string[] = []) => ports.confirm({ title: what, lines: [{ label: '', text: t('terminal.step.suggested', {}, locale) }, ...lines.map(text => ({ label: '', text }))], prompt: t('terminal.step.keys', {}, locale) }, execution.signal);

  // Measured once, before any step pins a model: a pin forgets the measurement, and the question about a large conversation must survive it.
  let large = ports.model?.largeContext?.() ?? null;
  const connected: string[] = []; let using = null as ModelPanelChoice | null, previous: ModelPanelChoice | undefined, pin = null as ModelPanelReference | null, stayed: ModelPanelChoice | undefined;

  /** Switches the session, asking when it is not certain, is paid per use, or the conversation is large; `ask`: always, with nothing chosen. */
  async function use(offered: readonly ModelPanelChoice[], all: readonly ModelPanelChoice[], named: boolean, ask = false): Promise<ModelPanelChoice | null> {
    const model = ports.model!, now = current(all), only = offered.length === 1 ? offered[0]! : null;
    if (only && only === now) { tell(t('terminal.step.already', { model: name(only) }, locale)); return only; }
    let choice = only, fresh = false;
    const paid = offered.some(costs), cost = paid ? [t('terminal.step.costs', {}, locale)] : [];
    if (!only || large !== null) {
      const body = [...(named ? [] : [t('terminal.step.suggested', {}, locale)]), ...cost], safe = !named || paid || ask;
      const rows = offered.flatMap(row => { const label = costs(row) ? `${name(row)} · ${t('terminal.step.paid', {}, locale)}` : name(row), id = referenceId(row.reference);
        return large === null ? [{ id, label, detail: row.detail }] : [{ id, label: `${label} · ${ports.labels!.model.switch.keep}`, detail: row.detail }, { id: `fresh:${id}`, label: `${label} · ${ports.labels!.model.switch.fresh}` }]; });
      const keep = { id: KEEP, label: t('terminal.step.keep', {}, locale) };
      const picked = await ports.ask({ title: t('terminal.step.chooseModel', {}, locale), hints: ports.hints, card: true, body: () => body.map(text => ({ spans: [span(text)] })), tree: { title: t('terminal.step.chooseModel', {}, locale), items: safe ? [keep, ...rows] : [...rows, keep] } });
      fresh = picked?.startsWith('fresh:') ?? false;
      choice = offered.find(row => referenceId(row.reference) === picked?.replace(/^fresh:/u, '')) ?? null;
    } else if (!named || paid || ask) {
      const title = t('terminal.step.useTitle', { model: name(only) }, locale);
      if (!await (named ? ports.confirm({ title, lines: cost.map(text => ({ label: '', text })), prompt: t('terminal.step.keys', {}, locale) }, execution.signal) : suggested(title, cost))) choice = null;
    }
    if (!choice || execution.signal.aborted) { tell(t('terminal.step.modelKept', {}, locale)); return null; }
    const notices = await pinSessionModel(model, ports.provider, choice, fresh, ports.labels!.model, () => !execution.signal.aborted);
    if (!notices) return null;
    if (fresh) large = null;
    push(notices.map((item, index) => ({ ...systemSummaryEntry(index === 0 && now && now !== choice ? [item.text, ...(choice.configured ? [t('terminal.step.isDefault', {}, locale)] : []), t('terminal.step.back', { model: now.label }, locale)].join(' ') : item.text, item.level), ...(item.identity ? { identity: item.identity } : {}) })));
    return choice;
  }

  async function connect(step: Extract<PersonStep, { operation: 'provider.connect' }>, named: boolean): Promise<void> {
    const connection = ports.provider?.kindLabel?.(step.connection) ?? step.connection, title = t('terminal.step.connectTitle', { connection }, locale);
    if (!ports.model || !ports.provider) { tell(t('terminal.step.unavailable', {}, locale), 'warning'); return; }
    if (!named && !await suggested(title, step.address ? [step.address] : [])) { tell(t('terminal.step.notOpened', { what: title }, locale)); ports.note(`provider.connect ${step.connection}: the person closed it; do not open it again unless they ask`); return; }
    const before = await choices(), ready = new Set(before.filter(usable).map(choice => referenceId(choice.reference))), pinned = ports.model.pinned(), was = current(before);
    let answer: Parameters<ProviderPanelFocus['answered']>[0] | null = null;
    if (!await ports.openProvider({ kind: step.connection, ...(step.address ? { address: step.address } : {}), largeContext: large, answered: use => { answer = use; } }, execution)) { tell(t('terminal.step.unavailable', {}, locale), 'warning'); return; }
    if (execution.signal.aborted) return;
    const after = await choices(), added = after.filter(choice => usable(choice) && !ready.has(referenceId(choice.reference)) && (ports.provider!.provides?.(step.connection, choice.reference) ?? true));
    // Only the window's own yes moves the session here; a model picked elsewhere meanwhile is the person's and stays.
    const now = ports.model.pinned(), moved = now !== null && (!pinned || referenceId(now) !== referenceId(pinned));
    const chosen = moved && (answer === 'used' || answer === 'fresh') ? after.find(choice => referenceId(choice.reference) === referenceId(now)) ?? null : null;
    if (!added.length && !chosen && answer === null) { tell(t('terminal.step.nothingConnected', { connection }, locale)); ports.note(`provider.connect ${step.connection}: the window was closed and no new model became usable`); return; }
    // With one connected model the default is implied; a second connection makes it ambiguous. So the session names the model it was using.
    if (!pinned && was && !moved) ports.model.pin(was);
    // The window asks "use it now" itself; that answer is the answer. A connection whose window could not ask is asked here, never switched silently.
    if (answer === 'fresh') large = null;
    if (chosen && was && chosen !== was && referenceId(chosen.reference) !== referenceId(was.reference)) tell(t('terminal.step.back', { model: was.label }, locale));
    const next = chosen ?? (answer === null && !moved ? await use(added, after, true, true) : null);
    if (!next) { stayed = was; ports.note(`provider.connect ${step.connection}: connected; the person kept the current model`); return; }
    if (!using || pinned !== pin) previous = was; // a model chosen since the last connection is the one to return to
    using = next; pin = ports.model.pinned(); connected.push(`provider.connect ${step.connection}: connected`);
  }

  for (const { named, step, words } of requests) {
    if (execution.signal.aborted) break;
    try {
      if ('targets' in step) {
        if (named && requests.length === 1) await ports.card(step, execution);
      } else if (step.operation === 'provider.connect' && step.connection === 'new-model') {
        if (!named || !words || step.address !== undefined) continue;
        const wanted = requestedModel(words);
        if (wanted === 'ignore') continue;
        if (wanted === 'unknown') { tell(t('tui.model.unknownName', {}, locale)); continue; }
        if (wanted === 'ambiguous') { tell(t('tui.model.chooseOffer', {}, locale)); continue; }
        const offers = await ports.model?.newer?.(execution.signal, wanted);
        if (execution.signal.aborted) break;
        if (offers && offers.length > 1) { tell(t('tui.model.chooseOffer', {}, locale)); continue; }
        const offer = offers?.[0];
        if (!offer || !ports.provider) { tell(t('tui.model.noOffer', {}, locale)); continue; }
        const opened = await ports.openProvider({ kind: offer.kind, offer, largeContext: large, answered() {} }, execution);
        if (!opened && !execution.signal.aborted) tell(t('terminal.step.unavailable', {}, locale), 'warning');
      } else if (step.operation === 'provider.connect') await connect(step, named);
      else if (step.operation === 'model.use') {
        if (!ports.model) { tell(t('terminal.step.unavailable', {}, locale), 'warning'); continue; }
        const all = await choices(), wanted = new Set(step.candidates.map(referenceId)), offered = all.filter(choice => usable(choice) && wanted.has(referenceId(choice.reference)));
        if (!offered.length) tell(t('terminal.step.modelGone', {}, locale), 'warning');
        else { const next = await use(offered, all, named); if (!next) ports.note('model.use: the person kept the current model'); }
      } else if (step.operation === 'mode.change') {
        if (!named && !await suggested(t('terminal.step.modeTitle', {}, locale))) ports.note('mode.change: the person closed it');
        else if (!await ports.openMode(execution)) tell(t('terminal.step.unavailable', {}, locale), 'warning');
      } else {
        const action = step.operation.slice('jobs.'.length) as 'cancel' | 'hold' | 'resume';
        // The job's own card asks y/N with nothing chosen, so a suggestion is one line before it, not a second card.
        if (!named) tell(`${{ cancel: t('terminal.step.cancelTitle', {}, locale), hold: t('terminal.step.holdTitle', {}, locale), resume: t('terminal.step.resumeTitle', {}, locale) }[action]} · ${t('terminal.step.suggested', {}, locale)}`);
        await ports.job(action, step.runId, execution);
        ports.note(`${step.operation}${step.runId ? ` ${shortId(step.runId)}` : ''}: its card was shown and closed; runs.show tells the job's state now`);
      }
    } catch (error) { tell(t('terminal.step.failed', { reason: (error as { message?: string } | null)?.message ?? String(error) }, locale), 'warning'); ports.note(`${step.operation}: failed, nothing changed`); }
  }
  if (using && !execution.signal.aborted) return { using, pin, ...(previous ? { previous } : {}),
    facts: connected, running: `This answer already runs on ${using.label}. Say in one short sentence that it is connected and in use now, then continue what the person wanted, if anything was left` };
  for (const fact of connected) ports.note(fact);
  if (stayed && !execution.signal.aborted) await offerSessionDefault(stayed, execution, ports);
  return null;
}

/**
 * After a connection, when the person never chose a default model: one question whether new sessions use this one too, saved through `/model`'s own
 * governed write. An existing default (the person's or the project's) is never asked about and never changes; neither is a model the chat has left.
 */
export async function offerSessionDefault(choice: ModelPanelChoice, execution: LocalExecution, ports: Pick<Ports, 'locale' | 'model' | 'confirm' | 'push' | 'openApproval'>): Promise<void> {
  const { model, locale } = ports, view = await model?.inspect().catch(() => null);
  if (!model?.makeDefault || !view?.defaultUnset || view.defaultBlocked || execution.signal.aborted) return;
  const now = model.pinned(); if (!now || referenceId(now) !== referenceId(choice.reference)) return;
  const tell = (text: string, level: 'info' | 'warning') => ports.push([systemSummaryEntry(text, level)]);
  if (!await ports.confirm({ title: t('terminal.step.defaultTitle', { model: choice.label }, locale), lines: [{ label: '', text: t('terminal.step.defaultWhy', {}, locale) }], prompt: t('terminal.step.keys', {}, locale) }, execution.signal)) return;
  try {
    const outcome = await model.makeDefault(choice);
    tell(outcome.lines.join('\n'), outcome.status === 'applied' ? 'info' : 'warning');
    if (outcome.status === 'approval-pending' && outcome.approvalId) await ports.openApproval(outcome.approvalId, execution);
  } catch (error) { tell(t('terminal.step.failed', { reason: (error as { message?: string } | null)?.message ?? String(error) }, locale), 'warning'); }
}
