import { sameAttemptIdentity, type AttemptIdentity } from '#domain/index.js';
import { awaitingDeliveryTask, declineBound, queueDeliveryCommandId, unchangedCommandId, queueTargetConfigRefusal, type AskedDelivery, type DeliveryAsk, type DeliveryDecline, type EffectAnswer, type DeliveryRecoveryRequest, type IntegrationDeliveryCommand, type IntegrationAdoptionCommand, type DeliverySummary, type EffectConfirmationView, type RunView, type TargetQueueView, type QueueConsent, type TargetBatchExecution } from '#engine/index.js';
import { ErrorRegistry } from '#platform/index.js';
import PORT from './deliver-port.json' with { type: 'json' };

/**
 * TESLIM-PENCERESI (owner 2026-10-14): the terminal delivery window's port. The surface never writes Git, refs or the ledger itself:
 * `preview` is read-only (inventory, patch preview, integration check, configured adoption targets) and `deliver` / `adopt` go through the
 * existing integration applications and the TESLIM-GUVENLIK confirmation port that the trusted CLI composition binds to this verified TTY.
 */
/** `delivered` (BeUser M-25/DR2-07): the task's result is already at its delivery ref and not adopted; the window offers the adoption step only. */
/** `setAside` (BeUser M-33): a set-aside row in /deliver carrying its own title; opening it brings the result back first. */
/** `request`: the task's request as the Run recorded it (L1c: `r` on a working-tree conflict prepares `/do <request>`). */
/** `unavailableId`: show the refusal only. Never prepare, restore, deliver or adopt from an incomplete receipt. */
/** `candidateCommandId`: the existing integration receipt reopens its retained candidate; no new persisted field. */
export type DeliveryTarget = Readonly<{ afterRollback?: string; retry?: DeliveryRecoveryRequest; recovery?: DeliveryRecoveryRequest | 'masked' | 'queue'; key: string; attemptId?: string | null; scopeId: string; runId: string; taskId: string; title: string; delivered?: DeliveryOutcome; candidateCommandId?: string; unavailableId?: 'candidate' | 'delivery'; setAside?: string; request?: string }>;

export function recordedDelivery(target: DeliveryTarget, delivered: DeliveryOutcome): DeliveryTarget {
  // Candidate and unpublished-retry selection are no longer valid after publication.
  const record = { ...target, delivered };
  delete record.candidateCommandId;
  delete record.retry; delete record.afterRollback;
  return Object.freeze(record);
}

/** The pending-delivery map, picker and strip share this key. Each identity component can contain colons. */
export function deliveryTargetKey({ scopeId, runId, taskId }: Pick<DeliveryTarget, 'scopeId' | 'runId' | 'taskId'>): string {
  return `delivery:${JSON.stringify([scopeId, runId, taskId])}`;
}

export type DeliveryFileStat = Readonly<{ path: string; added: number; removed: number }>;
/**
 * Read-only diff content of one changed file, bounded by the port's limits (`deliver-port.json`). `lines` are the unified-diff body lines
 * (hunk headers included) of the same patch the preview counted; `hidden` counts lines cut at the line bound; `unavailable` says why no body is
 * carried (binary content, or beyond the byte/file bound). Viewing it never prepares, delivers or adopts anything.
 */
export type DeliveryFileDiff = Readonly<{ path: string; lines: readonly string[]; hidden: number; unavailable: 'binary' | 'too-large' | null }>;
/** What the window shows before the person's `y`; `base`/`source`/`proposal` come from the integration check of the current source. */
/** `verification`: the installation's adoption bar (`execution.adoption.verification`): the verifying task kind and whether adoption requires it. */
/** `reattempt`: with a queue target, the enqueue carries the bounded service re-attempt intent (`targetQueue.reattempts` > 0). */
/** `summary`: TESLIM-KARTI-OZET, what the Attempt claims, what acceptance rests on, model and risk (null: not readable; absent: no reader bound). */
/** `workingTree`: the Run's retained source binds delivery into the project's files; `changes`: each path's before/after digest the yes binds. */
export type DeliveryPreview = Readonly<{ target: DeliveryTarget; binding?: string; outputDigest?: string; identity: AttemptIdentity; files: readonly DeliveryFileStat[]; diffs?: readonly DeliveryFileDiff[]; added: number; removed: number;
  source: string; base: string; proposal: string; inherited?: readonly Readonly<{ task: string; path: string }>[]; outOfScope: readonly string[]; adoptionTargets: readonly string[]; permissionTarget?: string;
  verification: Readonly<{ kind: string; required: boolean }> | null; queueTarget?: string; reattempt?: true; summary?: DeliverySummary | null; workingTree?: true; changes?: EffectConfirmationView['changes'] }>;
/** What every delivery question is drawn from: the facts above and the record that the person is being asked (`TerminalDeliveryPort.ask`). There is no other way to make one. */
export type DeliveryCard = DeliveryPreview & Readonly<{ asked: AskedDelivery }>;
export function askedCard(preview: DeliveryPreview, asked: AskedDelivery): DeliveryCard {
  const { scopeId, runId, taskId } = preview.target;
  if (asked.scopeId !== scopeId || asked.runId !== runId || asked.taskId !== taskId) throw ErrorRegistry.createError('RUN_STORE_CONFLICT');
  return Object.freeze({ ...preview, asked });
}
/** `setAside` (R1, Astra 3017): files a working-tree delivery left beside their names; the person is told. */
/** `application` (M1): a stored delivery's mode from the application or its receipt (absent on older receipts): its files or a ref. */
export type DeliveryOutcome = Readonly<{ ref: string; commit: string; commandId: string; setAside?: readonly string[] | undefined; application?: 'working-tree' | 'reference-only' }>;
/** `commandId`: the adoption's own command (what `deckent task integration-rollback --adoption-command-id` names); `verifiedBy`: the verification Run, if any. */
export type AdoptionOutcome = Readonly<{ targetRef: string; fromCommit: string; toCommit: string; commandId: string; verifiedBy: string | null }>;
/** An accepted Run of the configured verification kind with one task (the bar's shape). Whether it ran on this delivered commit and meets the
 * criteria is decided by the adoption application, never by this list. */
export type VerificationCandidate = Readonly<{ runId: string; taskId: string }>;
/** B22-8: the candidates with the kind they were read for and, when the read stopped at its bound, that bound (more may exist in the scope; the inventory order is not by age). */
export type VerificationRuns = Readonly<{ preferred?: string; kind: string; templateInput?: 'missing' | 'approved'; runs: readonly VerificationCandidate[]; capped?: number }>;
/** DW (owner 11-30): what the Run view lists for one delivery or adoption command of an Attempt, only when it lists that very command applied as that kind
 * for that Attempt. A filtered view proves nothing, so this is shown to the person and never settles or releases a command. */
export type CommandRecord = Readonly<{ ref: string; commit: string }>;
/** DW (owner 11-30): one queue enqueue as it is sent: its Attempt, branch and re-attempt intent, resolved once and repeated as it is under the same id. */
export type QueueRequest = Readonly<{ identity: AttemptIdentity; target: string; reattempt: boolean }>;
/** `request`: repeat exactly this request (nothing is resolved again). `sent(request)`: called right before the request can leave this process (a refusal
 * before it sent nothing). `unaccepted()`: the service refused every bounded attempt at admission (RUNTIME_SERVICE_BUSY), so it never accepted this one. */
export type QueueSend = Readonly<{ request?: QueueRequest; expected?: QueueRequest; active?: (() => boolean) | undefined; sent?(request: QueueRequest): void; unaccepted?(): void }>;
/** Whether a ticket read matches this enqueue in every field the view shows: the same id, Attempt and Git branch. The view does not show the re-attempt
 * intent, so a match never proves the ticket holds this request. */
export const ticketOf = (view: TargetQueueView, commandId: string, request: QueueRequest) => view.commandId === commandId && view.operation === 'delivery'
  && view.target.kind === 'git-ref' && view.target.id === request.target && sameAttemptIdentity(view.identity, request.identity);
/** DW: an adoption's verification kind as it is sent. `kind`: a repeat sends its first send's kind unchanged (nothing is read again; the adoption application
 * compares it with the recorded command, or with no record yet checks it against today's policy); without it the kind is read from the configuration and
 * `sent(kind)` names it right before the command is sent. */
export type AdoptionSend = Readonly<{ kind?: string | undefined; sent?(kind: string | undefined): void }>;
/** The answer the confirmation port asks for; only the window that showed the card supplies it (never a command field, model or SDK). */
export type DeliveryAnswer = (view: EffectConfirmationView) => Promise<EffectAnswer>;
export type DeliveryIds = Readonly<{ candidate: string; delivery: string }>;
export type LocalCommand = IntegrationDeliveryCommand | IntegrationAdoptionCommand;
export type CommandStatus = Readonly<{ state: 'started' | 'unapplied' | 'absent' }> | (CommandRecord & { state: 'completed' });
export interface TerminalDeliveryPort {
  sensitiveDelivery?: import('#engine/index.js').SensitiveDelivery;
  /** Owner 373: before any question about a part's delivery. `offer`: nobody chose the part, so a part its job's permit still delivers gets no card. A refusal means no card. */
  ask(target: DeliveryTarget, ask: 'person' | 'offer'): Promise<DeliveryAsk>;
  /** A shown part binds the refusal to its patch and target, even before a ticket exists. */
  decline?(target: DeliveryTarget, shown?: DeliveryCard | TargetQueueView): Promise<DeliveryDecline>;
  allowTarget?: import('#surfaces/core/cli-human/index.js').TargetPermission;
  /** Settle only an existing command from verified custody. Never request publication. */
  reconcile?(request: DeliveryRecoveryRequest): Promise<({ state: 'completed' } & DeliveryOutcome) | { state: 'unpublished' | 'remaining'; candidateCommandId: string } | { state: 'missing' | 'actor' } | { state: 'unknown'; publisherBusy?: boolean; expected?: CommandRecord & { repo: string } }>;
  checkFresh?(preview: DeliveryPreview): Promise<void>;
  /** Read-only: this part as the Run offers it now, for a new question. It never makes an answer to an older card count: that card keeps its own target. */
  reselect?(target: DeliveryTarget): Promise<DeliveryTarget>;
  /** Only the local synchronous journal owner can prove absence after a failed call has returned. */
  status?(preview: DeliveryPreview, command: LocalCommand): Promise<CommandStatus>;
  queue?: {
    currentRequest?(target: DeliveryTarget): Promise<QueueRequest>;
    prepareCurrent(target: DeliveryTarget, commandId: string, send?: QueueSend): Promise<TargetQueueView>;
    /** Read-only: whether `prepareCurrent` would carry the bounded re-attempt intent now (a work target and `targetQueue.reattempts` > 0). */
    reattempt(): Promise<boolean>;
    /** Read-only: whether the service would run this part's work again by itself after a conflict on the same file (the setting and the sealed Run); absent = not known. */
    runsAgain?(target: DeliveryTarget): Promise<boolean>;
    /** BeUser DR2-06: the queue's refusal of the configured branch known without Git (then `r` is not offered and the refusal is shown instead). */
    blocked?(): Promise<Error | null>;
    inspect(scopeId: string, commandId: string, signal?: AbortSignal): Promise<TargetQueueView | null>;
    /** `ask` also receives each asked ticket's summary, read when the card is asked: shown ABOVE the exact card, never in its place. */
    confirm(scopeId: string, commandId: string, ask: (view: Omit<QueueConsent, 'capability'>, summaries: readonly (DeliverySummary | null)[]) => Promise<EffectAnswer>): Promise<TargetBatchExecution>;
    /** Read-only: whether other open tickets of this branch stand behind this one. */
    behind?(view: TargetQueueView): Promise<boolean>;
    summary?(view: TargetQueueView): Promise<DeliverySummary | null>;
  };
  preview(target: DeliveryTarget): Promise<DeliveryPreview>;
  /** BeUser M-25: what an already-delivered task needs for its adoption step (attempt, changed files, configured adoption targets); no integration check. */
  previewDelivered?(target: DeliveryTarget): Promise<DeliveryPreview>;
  /** BeUser M-32: the retained patch's read-only per-file diffs without the integration check, so a refused check still shows what the worker changed. */
  patchOnly?(target: DeliveryTarget): Promise<DeliveryPreview>;
  /** BeUser M-33 (owner 2026-10-28): set an accepted task's undelivered result aside or bring it back (person card); the Run view then says `set-aside`. */
  dismiss?(target: DeliveryTarget, action: 'dismiss' | 'restore'): Promise<DeliveryDecline | void>;
  /** M1: the delivery's and adoption's own verified-person check, run before the window shows either question (nothing is asked or prepared). */
  assertAvailable(): Promise<void>;
  /** One flow after the person's `y`: verified-terminal check, candidate preparation, then delivery to a dedicated ref. */
  deliver(preview: DeliveryPreview, ids: DeliveryIds, answer: DeliveryAnswer, permission?: (path: string, before: string, after: string, command: string) => Promise<boolean>, active?: () => boolean): Promise<DeliveryOutcome>;
  /** Moves one configured adoption target to the delivered commit, after its own explicit `y`. A verification Run is named like the CLI's
   * `--verification-run`; on a first send its kind is read from the configuration at that moment, a repeat sends the kind of its first send (`send`). */
  adopt(preview: DeliveryPreview, delivery: DeliveryOutcome, targetRef: string, commandId: string, answer: DeliveryAnswer, verificationRunId?: string, send?: AdoptionSend): Promise<AdoptionOutcome>;
  /** Y1: the scope's accepted Runs of the configured verification kind (read-only); empty when none exists yet. */
  verificationRuns(preview: DeliveryPreview, deliveryCommandId: string): Promise<VerificationRuns>;
  /** DW (read-only, shown only): the Run view's record of one delivery or adoption command of this Attempt; null unless listed applied (absent: no Run reader). */
  record?(identity: AttemptIdentity, kind: 'delivery' | 'adoption', commandId: string): Promise<CommandRecord | null>;
}

/**
 * The window's `y` is recorded as a one-shot consent of exactly what it showed. The confirmation port's answer consumes it and says yes only
 * when the port's card is the same operation, scope, Run, Task and command, and — for delivery — the same changed file set and base commit,
 * for adoption the same target branch and delivered commit. Anything else is shown to the person as the port's exact card and needs a fresh `y`.
 */
export type DeliveryConsent = Readonly<{ operation: 'deliver-integration' | 'adopt-integration'; scopeId: string; runId: string; taskId: string; commandId: string;
  files?: readonly string[]; from?: string; resource?: string; to?: string; changes?: EffectConfirmationView['changes']; /** What the shown card said about the refused parts whose change this one carries. */ carries?: EffectConfirmationView['carries'] | undefined }>;
export function consentMatches(consent: DeliveryConsent, view: EffectConfirmationView): boolean {
  if (view.operation !== consent.operation || view.scopeId !== consent.scopeId || view.runId !== consent.runId || view.taskId !== consent.taskId
    || view.commandId !== consent.commandId || JSON.stringify(view.carries) !== JSON.stringify(consent.carries)) return false;
  if (consent.files) {
    const shown = [...new Set(consent.files)].sort(), asked = [...new Set(view.files)].sort();
    if (shown.length !== asked.length || shown.some((path, index) => path !== asked[index])) return false;
  }
  const shown = consent.changes, asked = view.changes;
  if (shown !== undefined || asked !== undefined) {
    if (!shown || !asked || shown.length !== asked.length || shown.some((change, index) => change.path !== asked[index]!.path
      || change.before !== asked[index]!.before || change.after !== asked[index]!.after)) return false;
  }
  return (consent.from === undefined || consent.from === view.from) && (consent.resource === undefined || consent.resource === view.resource)
    && (consent.to === undefined || consent.to === view.to);
}

export function consumeDeliveryConsent(consent: DeliveryConsent | null, active: () => boolean, ask: DeliveryAnswer, fresh: () => boolean = () => true): DeliveryAnswer {
  return async view => {
    const shown = consent;
    consent = null;
    if (!active()) return 'closed';
    if (shown && fresh() && consentMatches(shown, view)) return 'yes';
    const said = await ask(view); return said === 'yes' && !active() ? 'closed' : said;
  };
}

/** A part whose card was left without an answer or with a recorded no, as the service reads it now: it waits (and others behind it), its read failed or took too long, or it no longer asks. Never guessed. */
export async function leftTicket(queue: Pick<NonNullable<TerminalDeliveryPort['queue']>, 'inspect' | 'behind'>, scopeId: string, commandId: string): Promise<'waits' | 'holds' | 'unread' | TargetQueueView> {
  const view = await queue.inspect(scopeId, commandId, declineBound()).catch(() => null); if (!view) return 'unread'; return view.state !== 'awaiting-confirmation' ? view : await queue.behind?.(view).catch(() => false) ? 'holds' : 'waits';
}

/** The preview itself carries the exact Attempt and proposal. Only the effect shown on the card can reuse its answer. */
export function submitDelivery(port: TerminalDeliveryPort, preview: DeliveryCard, ids: DeliveryIds, input: Readonly<{
  active: () => boolean; ask: DeliveryAnswer; fresh?: (() => boolean) | undefined; permission?: Parameters<TerminalDeliveryPort['deliver']>[3];
  shown?: Pick<EffectConfirmationView, 'resource' | 'from' | 'to' | 'carries'>;
  answered?: (view: EffectConfirmationView) => void;
}>): Promise<DeliveryOutcome> {
  const { scopeId, runId, taskId } = preview.identity;
  const answer = consumeDeliveryConsent({ operation: 'deliver-integration', scopeId, runId, taskId, commandId: ids.delivery,
    files: preview.files.map(file => file.path), from: input.shown?.from ?? preview.base, changes: preview.changes, carries: (input.shown ?? preview.asked).carries,
    ...(input.shown ? { resource: input.shown.resource, to: input.shown.to } : {}) }, input.active, input.ask, input.fresh);
  if (!input.active()) return Promise.reject(ErrorRegistry.createError('DELIVERY_CONFIRMATION_UNANSWERED'));
  const permission = input.permission;
  return port.deliver(preview, ids, async view => {
    const said = await answer(view); if (said === 'yes') input.answered?.(view); return said;
  }, permission && (async (...args) => input.active() && await permission(...args) && input.active()), input.active);
}

/** F2-5: a task's human title: the Brain-authored title, else the instruction's first line within the window's bound (never the whole instruction). */
export function taskTitle(task: RunView['tasks'][number], fallbackTitle: string): string {
  const titled = task.taskBrief?.title?.trim(), first = task.taskBrief?.task?.split(/\r?\n/u).find(line => line.trim())?.trim().replace(/\s+/gu, ' ');
  const text = titled || first, chars = text ? [...text] : [];
  return !text ? fallbackTitle : chars.length > PORT.titleChars ? `${chars.slice(0, PORT.titleChars - 1).join('')}…` : text;
}
/** The ledger projection preserves a command ID verbatim or masks the entire field.
 * A literal or partial mask cannot distinguish an original ID from a display replacement. */
export function exactReceiptId(value: string | null | undefined): value is string {
  return !!value && !value.includes('[REDACTED]') && unchangedCommandId(value);
}
type History = NonNullable<NonNullable<RunView['tasks'][number]['resultBrief']>['runDelivery']>;
export function pendingDelivery(view?: History | null) {
  return view?.state === 'delivering' ? view : view?.receipts?.find(row => row.state === 'delivering');
}
// Keep unfinished receipts out of the fresh-delivery and adoption selectors, even on a mixed Run.
export function recoveryTargets(runs: readonly RunView[], fallbackTitle: string): DeliveryTarget[] {
  const targets: DeliveryTarget[] = [];
  for (const run of runs) for (const task of run.tasks) {
    const receipt = pendingDelivery(task.resultBrief?.runDelivery);
    if (!receipt) continue;
    const { commandId } = receipt, attemptId = task.resultBrief?.attemptId;
    const taskKey = { scopeId: run.scopeId, runId: run.runId, taskId: task.id };
    const recovery = !exactReceiptId(commandId) ? 'masked' : queueDeliveryCommandId.matches(commandId) ? 'queue'
      : !exactReceiptId(attemptId) ? 'masked' : { ...taskKey, attemptId, commandId };
    targets.push({ key: deliveryTargetKey(taskKey), ...taskKey, title: taskTitle(task, fallbackTitle), recovery });
  }
  return targets;
}
function inProgress(view?: History | null) {
  return pendingDelivery(view) || view?.receipts?.some(row => row.state === 'adopting' || row.state === 'rolling-back');
}
/** BeUser M-25/DR2-07: accepted tasks of finished Runs whose result is delivered to its ref and adopted nowhere yet (the brief's delivery receipt). */
export function deliveredTargets(runs: readonly RunView[], fallbackTitle: string): readonly DeliveryTarget[] {
  const out: DeliveryTarget[] = [];
  for (const run of runs) if (run.state.kind === 'terminal') for (const task of run.tasks) {
    const delivery = task.resultBrief?.runDelivery;
    if (task.phase !== 'accepted' || delivery?.state !== 'delivered' || !delivery.commit || inProgress(delivery)) continue;
    const identity = { scopeId: run.scopeId, runId: run.runId, taskId: task.id, attemptId: task.resultBrief?.attemptId ?? null };
    const target = { key: deliveryTargetKey(identity), ...identity, title: taskTitle(task, fallbackTitle) };
    if (!exactReceiptId(delivery.commandId)) {
      out.push(Object.freeze({ ...target, unavailableId: 'delivery' as const }));
      continue;
    }
    out.push(Object.freeze({ ...target, delivered: Object.freeze({ ref: delivery.targetRef ?? delivery.commit, commit: delivery.commit,
      commandId: delivery.commandId, ...('application' in delivery ? { application: delivery.application } : {}) }) }));
  }
  return Object.freeze(out);
}
/** Accepted tasks whose result already reached its target branch (the queue publishes and adopts in one step), and nothing about it is still open. */
export function adoptedTargetKeys(runs: readonly RunView[]): readonly string[] {
  return runs.flatMap(run => run.tasks.filter(task => { const view = task.resultBrief?.runDelivery; return task.phase === 'accepted' && view?.state === 'adopted' && !inProgress(view); })
    .map(task => deliveryTargetKey({ scopeId: run.scopeId, runId: run.runId, taskId: task.id })));
}
/**
 * Tasks whose prepared patch awaits delivery: an accepted task that carries work input, whose Run is finished and whose result brief says
 * "awaiting delivery" (the monitor's derivation; no new rule), and such a part of a job with a permit before that (`beforeEnd`). A Run's tasks without work input deliver nothing.
 */
export function awaitingDeliveryTargets(runs: readonly RunView[], fallbackTitle: string): readonly DeliveryTarget[] {
  const targets = new Map<string, DeliveryTarget>();
  for (const run of runs) {
    for (const task of run.tasks) {
      if (!awaitingDeliveryTask(run, task)) continue;
      const instruction = task.taskBrief!.task!;
      const aside = task.resultBrief?.setAside === true; // BeUser M-33: a set-aside one is listed to bring back
      const identity = { scopeId: run.scopeId, runId: run.runId, taskId: task.id, attemptId: task.resultBrief?.attemptId ?? null };
      const key = deliveryTargetKey(identity), title = taskTitle(task, fallbackTitle);
      const delivery = task.resultBrief?.runDelivery;
      if (targets.has(key)) continue;
      const candidate = delivery?.state === 'integrated' ? delivery : delivery?.receipts?.filter(value => value.state === 'integrated').at(-1);
      if (delivery?.state === 'rolled-back' && !exactReceiptId(delivery.commandId)) {
        targets.set(key, Object.freeze({ key, ...identity, title, unavailableId: 'delivery' as const }));
        continue;
      }
      if (candidate && !exactReceiptId(candidate.commandId)) {
        targets.set(key, Object.freeze({ key, ...identity, title, unavailableId: 'candidate' as const }));
        continue;
      }
      targets.set(key, Object.freeze({ key, ...identity, title, request: instruction, ...(delivery?.state === 'rolled-back' && delivery.commandId ? { afterRollback: delivery.commandId } : {}), ...(candidate?.commandId ? { candidateCommandId: candidate.commandId } : {}), ...(aside ? { setAside: title } : {}) }));
    }
  }
  return Object.freeze([...targets.values()]);
}
/** BeUser DR2-06: the queue's refusal of the work target's branch that configuration alone shows (protected, not allow-listed), as the typed error the service would give. */
export function queueConfigRefusal(execution: Readonly<{ workTargets?: Readonly<{ targets: readonly Readonly<{ baseRef: string }>[] }> | undefined; adoption: Readonly<{ targets: readonly string[]; protectedTargets: readonly string[] }> }> | null | undefined) {
  const ref = execution?.workTargets?.targets[0]?.baseRef, refusal = execution && ref ? queueTargetConfigRefusal(ref, execution.adoption.targets, execution.adoption.protectedTargets) : null;
  return refusal ? ErrorRegistry.createError(refusal.code, refusal.params ? { params: refusal.params } : undefined) : null;
}
