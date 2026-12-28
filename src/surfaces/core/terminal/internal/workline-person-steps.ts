import type { PersonStep } from '#domain/index.js';
import { shortId, t, type Locale } from '#platform/index.js';
import { pinSessionModel, referenceId, type ProviderWindowPort } from '#surfaces/core/terminal-provider/index.js';
import type { ModelPanelChoice, ModelPanelPort, PanelLabels } from '#surfaces/core/terminal-panels/index.js';
import { span } from '#surfaces/core/terminal-render/index.js';
import type { SlashPickSpec } from '#surfaces/core/terminal-session/index.js';
import { systemSummaryEntry, type LocalExecution } from '#surfaces/core/terminal-work/index.js';
import type { WorkLedgerEntry } from '#surfaces/core/terminal-ledger/index.js';

export type StepRequest = Readonly<{ named: boolean; step: PersonStep }>;
/** The one turn the terminal starts itself after a step: what happened as a fact (English, model-facing), and the model to return to if that turn fails. */
export type StepFollowUp = Readonly<{ fact: string; previous?: ModelPanelChoice }>;
type Ports = Readonly<{
  locale: Locale; hints: string; labels: PanelLabels | undefined; model: ModelPanelPort | undefined; provider: ProviderWindowPort | undefined;
  push(entries: readonly WorkLedgerEntry[]): void;
  /** A single-choice list window. */ ask(spec: SlashPickSpec): Promise<string | null>;
  /** A y/N card with nothing chosen beforehand; only `y` is yes. */ confirm(question: Readonly<{ title: string; lines: readonly Readonly<{ label: string; text: string }>[]; prompt: string }>, signal: AbortSignal): Promise<boolean>;
  openProvider(focus: Readonly<{ kind: string; address?: string }>, execution: LocalExecution): Promise<boolean>; openMode(execution: LocalExecution): Promise<boolean>;
  job(action: 'cancel' | 'hold' | 'resume', runId: string | null, execution: LocalExecution): Promise<void>;
  /** A fact for the model with the person's next message. */ note(fact: string): void;
  followUp(next: StepFollowUp): void;
}>;
const KEEP = ':keep';

/**
 * Owner 379: opens what the model asked for in the turn that just ended, one after another, through the windows and cards that already exist. The
 * person decides in each; the model hears only a fact afterwards. A step the person's own message did not name says that the model suggests it and
 * starts from "no". Nothing here reads what a window held: a connection's outcome is the difference in usable models before and after it.
 */
export async function runPersonSteps(requests: readonly StepRequest[], execution: LocalExecution, ports: Ports): Promise<void> {
  const { locale, push } = ports;
  const tell = (text: string, level: 'info' | 'warning' = 'info') => push([systemSummaryEntry(text, level)]);
  const choices = async () => (await ports.model?.inspect())?.choices ?? [];
  const usable = (choice: ModelPanelChoice) => choice.blocked === null, name = (choice: ModelPanelChoice) => `${choice.label} (${choice.providerLabel ?? choice.group})`;
  const current = (all: readonly ModelPanelChoice[]) => { const pinned = ports.model!.pinned(); return all.find(choice => pinned ? referenceId(choice.reference) === referenceId(pinned) : choice.configured); };
  const costs = (choice: ModelPanelChoice) => (choice.billing ?? 'metered') === 'metered';
  const suggested = (what: string, lines: readonly string[] = []) => ports.confirm({ title: what, lines: [{ label: '', text: t('terminal.step.suggested', {}, locale) }, ...lines.map(text => ({ label: '', text }))], prompt: t('terminal.step.keys', {}, locale) }, execution.signal);

  /** Switches the session, asking when it is not certain, is paid per use, or the conversation is large. */
  async function use(offered: readonly ModelPanelChoice[], all: readonly ModelPanelChoice[], named: boolean): Promise<ModelPanelChoice | null> {
    const model = ports.model!, now = current(all), only = offered.length === 1 ? offered[0]! : null, large = model.largeContext?.() ?? null;
    if (only && only === now) { tell(t('terminal.step.already', { model: name(only) }, locale)); return only; }
    let choice = only, fresh = false;
    const paid = offered.some(costs), cost = paid ? [t('terminal.step.costs', {}, locale)] : [];
    if (!only || large !== null) {
      const body = [...(named ? [] : [t('terminal.step.suggested', {}, locale)]), ...cost], safe = !named || paid;
      const rows = offered.flatMap(row => { const label = costs(row) ? `${name(row)} · ${t('terminal.step.paid', {}, locale)}` : name(row), id = referenceId(row.reference);
        return large === null ? [{ id, label, detail: row.detail }] : [{ id, label: `${label} · ${ports.labels!.model.switch.keep}`, detail: row.detail }, { id: `fresh:${id}`, label: `${label} · ${ports.labels!.model.switch.fresh}` }]; });
      const keep = { id: KEEP, label: t('terminal.step.keep', {}, locale) };
      const picked = await ports.ask({ title: t('terminal.step.chooseModel', {}, locale), hints: ports.hints, card: true, body: () => body.map(text => ({ spans: [span(text)] })), tree: { title: t('terminal.step.chooseModel', {}, locale), items: safe ? [keep, ...rows] : [...rows, keep] } });
      fresh = picked?.startsWith('fresh:') ?? false;
      choice = offered.find(row => referenceId(row.reference) === picked?.replace(/^fresh:/u, '')) ?? null;
    } else if (!named || paid) {
      const title = t('terminal.step.useTitle', { model: name(only) }, locale);
      if (!await (named ? ports.confirm({ title, lines: cost.map(text => ({ label: '', text })), prompt: t('terminal.step.keys', {}, locale) }, execution.signal) : suggested(title, cost))) choice = null;
    }
    if (!choice || execution.signal.aborted) { tell(t('terminal.step.modelKept', {}, locale)); return null; }
    const notices = await pinSessionModel(model, ports.provider, choice, fresh, ports.labels!.model, () => !execution.signal.aborted);
    if (!notices) return null;
    push(notices.map((item, index) => ({ ...systemSummaryEntry(index === 0 && now && now !== choice ? `${item.text} ${t('terminal.step.back', { model: now.label }, locale)}` : item.text, item.level), ...(item.identity ? { identity: item.identity } : {}) })));
    return choice;
  }

  async function connect(step: Extract<PersonStep, { operation: 'provider.connect' }>, named: boolean): Promise<void> {
    const connection = ports.provider?.kindLabel?.(step.connection) ?? step.connection, title = t('terminal.step.connectTitle', { connection }, locale);
    if (!ports.model || !ports.provider) { tell(t('terminal.step.unavailable', {}, locale), 'warning'); return; }
    if (!named && !await suggested(title, step.address ? [step.address] : [])) { tell(t('terminal.step.notOpened', { what: title }, locale)); ports.note(`provider.connect ${step.connection}: the person closed it; do not open it again unless they ask`); return; }
    const before = await choices(), ready = new Set(before.filter(usable).map(choice => referenceId(choice.reference))), pinned = ports.model.pinned(), was = current(before);
    if (!await ports.openProvider({ kind: step.connection, ...(step.address ? { address: step.address } : {}) }, execution)) { tell(t('terminal.step.unavailable', {}, locale), 'warning'); return; }
    if (execution.signal.aborted) return;
    const after = await choices(), added = after.filter(choice => usable(choice) && !ready.has(referenceId(choice.reference)));
    const now = ports.model.pinned(), chosen = now && (!pinned || referenceId(now) !== referenceId(pinned)) ? after.find(choice => referenceId(choice.reference) === referenceId(now)) ?? null : null;
    if (!added.length && !chosen) { tell(t('terminal.step.nothingConnected', { connection }, locale)); ports.note(`provider.connect ${step.connection}: the window was closed and no new model became usable`); return; }
    // With one connected model the default is implied; a second connection makes it ambiguous. So the session names the model it was using.
    if (!pinned && was && !chosen) ports.model.pin(was);
    // The window itself may already have switched the session; the person is never asked twice.
    const using = chosen ?? await use(added, after, true);
    if (!using) { ports.note(`provider.connect ${step.connection}: connected; the person kept the current model`); return; }
    ports.followUp({ fact: `provider.connect ${step.connection}: connected, and this answer already runs on ${using.label}. Say in one short sentence that it is connected and in use now, then continue what the person wanted, if anything was left`, ...(was ? { previous: was } : {}) });
  }

  for (const { named, step } of requests) {
    if (execution.signal.aborted) return;
    try {
      if (step.operation === 'provider.connect') await connect(step, named);
      else if (step.operation === 'model.use') {
        if (!ports.model) { tell(t('terminal.step.unavailable', {}, locale), 'warning'); continue; }
        const all = await choices(), wanted = new Set(step.candidates.map(referenceId)), offered = all.filter(choice => usable(choice) && wanted.has(referenceId(choice.reference)));
        if (!offered.length) tell(t('terminal.step.modelGone', {}, locale), 'warning');
        else if (!await use(offered, all, named)) ports.note('model.use: the person kept the current model');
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
}
