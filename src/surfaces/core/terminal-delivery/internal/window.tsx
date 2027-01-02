import { displayId, requestTargetPermission, type CliCardRequest } from '#surfaces/core/cli-human/index.js';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { randomUUID } from 'node:crypto';
import type { SensitiveCard, AskedDelivery, CarriedRefusals, EffectAnswer, PartAhead, DeliverySummary, EffectConfirmationView, RunView, TargetBatchExecution, TargetQueueView, QueueConsent } from '#engine/index.js';
import { shortId, t, type KnownSecretSnapshot } from '#platform/index.js';
import { fillTemplate, humanRecordText, projectWorkTitle, span, type SpanStyle } from '#surfaces/core/terminal-render/index.js';
import { decisionKey } from '#surfaces/core/terminal-kit/index.js';
import { countdownClock } from '#surfaces/core/terminal-approval/index.js';
import { Window, WindowOpeningContext, type WindowLine } from '#surfaces/core/terminal-window/index.js';
import { taskTitle, adoptedTargetKeys, askedCard, deliveryTargetKey, type DeliveryCard, recordedDelivery, recoveryTargets, awaitingDeliveryTargets, consumeDeliveryConsent, submitDelivery, leftTicket, deliveredTargets, ticketOf, type AdoptionOutcome, type DeliveryAnswer, type DeliveryConsent, type DeliveryOutcome, type DeliveryPreview,
  type DeliveryTarget, type QueueRequest, type TerminalDeliveryPort, type VerificationCandidate } from '#surfaces/core/delivery-port/index.js';
import WINDOW from './window.json' with { type: 'json' };
/** Catalog words of the delivery window (terminal.delivery.*); `next` maps a typed error code to its next-step sentence. */
/** A5 #12: one changed file is singular ("1 file changed"). */
const changeSummary = (labels: Readonly<{ summary: string; summaryOne?: string }>, view: Readonly<{ files: readonly unknown[]; added: number; removed: number }>) =>
  fillTemplate(view.files.length === 1 && labels.summaryOne ? labels.summaryOne : labels.summary, { count: view.files.length, added: view.added, removed: view.removed });
export interface DeliveryWindowLabels {
  readonly locale: import('#platform/index.js').Locale; readonly allowHint: string; readonly allowNext: string;
  readonly permissionHints?: string; readonly permissionCard?: (path: string, before: string, after: string, command: string) => CliCardRequest;
  /** DW: `result` names every ticket of a confirmed batch with its own outcome (published, settled/refused/unknown, reason). */
  /** B22-8: `refreshOnly` the status step's keys while y does not act (the ticket does not await confirmation), `reask` where r asks about the part again; `running` the row while a confirmation or
   * preparation runs (r reads nothing until it ends). */
  readonly queue?: { readonly reprepare: string; /** The question a refused preview asks before the queue prepares the part on the current base. */ readonly reprepareAsk: string; readonly hints: string; readonly refreshOnly: string; readonly reask: string; readonly waiting: string; readonly running: string; readonly missing: string;
    notice(view: TargetQueueView, title: string): string; status(view: TargetQueueView): string; delivered(view: TargetQueueView): boolean; card(view: Omit<QueueConsent, 'capability'>): string; result(execution: TargetBatchExecution, job: Readonly<{ title: string; target: string }>): string };
  /** TESLIM-KARTI-OZET (shared renderer): a ticket's or Attempt's summary lines (`brief` leaves out what the window shows itself: title, operation,
   * files) and the block placed ABOVE an exact consent card. No shadow line exists here. */
  readonly cardSummary?: { lines(summary: DeliverySummary | null, brief: boolean, ownActions?: boolean): readonly string[]; consent(summaries: readonly (DeliverySummary | null)[]): readonly string[] };
  readonly title: string; readonly ids: string; readonly loading: string; readonly check: string; readonly outOfScope: string; readonly summary: string; readonly summaryOne?: string;
  readonly file: string; readonly moreFiles: string; readonly where: string; readonly adoptionLater: string; readonly reattempt: string; readonly previewReattempt: string; readonly previewNoReattempt: string; readonly hints: string;
  readonly working: string; readonly previewExpired?: string; readonly cramped?: string; readonly crampedDelivered?: string; readonly brief?: string; readonly briefChoice?: string; readonly verifyUnchosen?: string; readonly confirmBody: string; readonly confirmRef: string; readonly confirmHints: string;
  /** An open exact card's time left (`{clock}`), that it ran out, and the keys of the card that then stays readable. */
  readonly timeLeft: string; readonly timeUp: string; readonly expiredHints: string;
  readonly resize: string; readonly choiceScroll: string; readonly reviewScroll: string;
  readonly delivered: string; readonly adoptPrompt: string; readonly adoptTarget: string; readonly adoptHints: string; readonly adopting: string;
  readonly adopted: string; readonly doneHints: string; readonly failedHints: string;
  /** BeUser M-25: an already-delivered task in the /deliver list (`{title}`), and the adoption step with no adoption target configured. */
  /** Owner 373: a part its job's permit delivers (no card), and why a card asks although the job has a permit. */
  readonly permit?: Readonly<{ delivering: string; delivered: string; held(reason: string): string;
    /** The part whose answer this one stands behind; what a no does to this part's ticket, that it did, and that its delivery had already started. */
    behind?(after: PartAhead, asked: boolean): string; /** The refused parts whose change this one carries. */ carries?(carries: CarriedRefusals): readonly string[]; no?: string; keys?: string; readyKeys?(queued: boolean): string; /** What became of a part whose card was left without an answer, only as read then. */ left?(part: Pick<DeliveryTarget, 'scopeId' | 'runId' | 'taskId'>, state: 'waits' | 'holds' | 'unread'): string; declined?: string; /** The no is kept, and no ticket of the part was in the queue. */ unqueued?: string; started?: string; /** The queue refused the card, and how to reach the current one; `yesLost`: said first when a yes was given. */ /** A recorded no, with how its ticket stands as read then: it waits, it stopped (its status follows), or its read failed. */ noRecorded?: Readonly<Record<'waits' | 'ended' | 'unread', string>>; stale?: string; yesLost?: string; /** The open window shows an earlier state, and `r` opens the card that waits now. */ waitsNow?: string }>;
  readonly recovery: Readonly<Record<'title' | 'pending' | 'check' | 'keys' | 'queue' | 'masked' | 'missing' | 'actor' | 'unknown' | 'publisherBusy' | 'reference' | 'unpublished', string>>;
  readonly unavailableId: string; readonly candidateTitle?: string; readonly deliveredTitle: string; readonly adoptNone: string;
  /** R9p working-tree mode: where the yes writes, the confirm line, the result row and summary, and the next step of a file conflict. */
  readonly whereFiles: string; readonly confirmFiles: string; readonly deliveredFiles: string; readonly rollbackFiles: string; readonly summaryWritten: string; readonly setAside: string; readonly nextConflictFiles: string;
  /** L1c (owner "güncel hâle göre yeniden yap sunar"): the `r` hint of a working-tree conflict whose task request the Run recorded. */ readonly redoFiles: string;
  /** The same for work that deckent does not run again after a conflict on its branch, and what that means. */ readonly redoWork: string; readonly nextNoRerun: string;
  /** BeUser M-33: the x hint, the set-aside summary, a set-aside row in /deliver (`{title}`) and the brought-back summary. */
  readonly dismissHint: string; readonly dismissed: string; readonly dismissedTitle: string; readonly restored: string;
  readonly summaryDelivered: string; readonly summaryAdopted: string; readonly summaryLeft: string; readonly summaryFailed: string; readonly summaryAdoptFailed: string; readonly summaryNotAdopted: string;
  readonly summaryRecorded: string; readonly outcomeUnknown: string;
  /** DW: a held command's keys and hints in its own step (y repeats it) and in a refused step (r and Esc only), the closing line's way back, what `r` shows
   * (the Run view lists it delivered or adopted for this Attempt, or its result is not known) and a held enqueue's request. */
  readonly outcomeKeys: string; readonly outcomeReadKeys: string; readonly outcomeReopen: string; readonly heldHints: string; readonly heldReadHints: string;
  readonly queueUncertain: string; readonly dropHint: string; readonly recordAbsent: string; readonly recordStarted: string; readonly recordUnapplied: string; readonly dropped: string;
  readonly recordDelivered: string; readonly recordAdopted: string; readonly recordUnknown: string; readonly queueHeld: string;
  /** DW: a ticket matching a held enqueue in every shown field (its intent is not shown), and the verification a held adoption sends again. */
  readonly queueListed: string; readonly heldVerified: string; readonly heldUnverified: string;
  /** DW round 5: what `r` shows for a held delivery into the files whose record lists it, and when the record could not be read at all. */
  readonly recordWritten: string; readonly recordUnread: string;
  /** DW round 6: the row `r` shows while it reads the record, the held card (the last card answered yes, never an outcome), a held result's /deliver row
   * (`{title}`) and the closing line above a ticket's last read status. */
  readonly recordReading: string; readonly heldCard: string; readonly heldTitle: string; readonly summaryTicket: string;
  /** DW round 7: the loading row of a ticket read and of a held command's person check, the heading of evidence from an earlier preview (round 8: of
   * `{attempt}`), and the heading of the adoption request a held adoption's y repeats. Round 8: the heading of the worker's earlier patch (`{attempt}`, its
   * stat), and the line naming the Attempt a command or ticket names (`{sent}`) when the evidence shown is another's (`{shown}`). */
  readonly ticketReading: string; readonly heldChecking: string; readonly heldSummary: string; readonly heldAdopt: string; readonly earlierPatch: string; readonly otherAttempt: string;
  /** B22-8: a queue preview's ready step (what y prepares, its displayed Attempt, branch and re-attempt setting are checked when it starts) and keys, the loading row of an already-delivered result,
   * a ticket's yes while it awaits confirmation, a declined adoption card of a recorded delivery, and a verification Run list that hit its read bound. */
  readonly queueWhere: string; readonly queueHints: string; readonly loadingDelivered: string; readonly ticketYes: string; readonly adoptDeclined: string;
  readonly verifyCapped: string; readonly verifyCappedNone: string;
  readonly next: Readonly<Record<string, string>>; readonly nextDefault: string; readonly pickerTitle: string; readonly reading: string; readonly older: string; readonly none: string; readonly fallbackTitle: string;
  /** Y1: choosing the verification Run of an adoption (`execution.adoption.verification`), and how an adoption names its verification. */
  readonly verifyTitle: string; readonly verifyRow: string; readonly verifyWithout: string; readonly verifyLoading: string; readonly verifyNone: string;
  readonly verifyApprove: string; readonly verifyHow: string; readonly verifyCheck: string; readonly verifyHints: string; readonly verifyNoneHints: string;
  readonly verifiedBy: string; readonly notVerified: string;
  /** Read-only per-file diff view inside the window: key hints, header, why a body is absent, cut lines and the scroll position. */
  /** BeUser M-32: the refused window's list of the worker's changes (`{count}`, `{added}`, `{removed}`) and its keys. */
  readonly patchChanged: string; readonly failedDiffHints: string;
  readonly diffListHints: string; readonly diffHints: string; readonly diffHeader: string; readonly diffUnavailable: string;
  readonly diffEmpty: string; readonly diffHidden: string; readonly diffPosition: string;
}
type RefusedCard = { previous: TargetQueueView; yes: boolean; retry: number };
type DeliveryOpening = 'foreground' | 'background' | 'deferred';
/** The time to answer one card: it starts when the card is first drawn (`start`) and never outlasts the service's own end of it. */
type CardClock = { until?: number; /** One value for the card's whole life: starting or ticking the clock never makes it another question. */ readonly key: number; readonly left: () => number; readonly start: () => void };
type Waiting = Readonly<{ view: EffectConfirmationView; resolve: (answer: EffectAnswer) => void; clock?: CardClock }>;
type ExactCard = Readonly<{ kind: 'confirm'; waiting: Waiting }> | Readonly<{ kind: 'queue-confirm'; view: Omit<QueueConsent, 'capability'>; summaries?: readonly (DeliverySummary | null)[]; resolve: (answer: EffectAnswer) => void; clock?: CardClock }>;
/** `loading.record`: the held command whose record `r` reads (its row names that read, not the patch check). `failed.read`: a ticket read failed (DW round 7:
 * its step says only the read error, the ticket as last read and the returned outcomes). */
type Stage = Readonly<{ kind: 'recovery'; reason?: string; checking?: true; blocked?: true; drop?: true }> | Readonly<{ kind: 'permission'; card: CliCardRequest; resolve: (answer: EffectAnswer) => void; clock?: CardClock }> | Readonly<{ kind: 'loading'; record?: string }> | Readonly<{ kind: 'ready' | 'working' | 'adopting'; refreshed?: string }> | ExactCard
  /** A card whose time ran out: it stays readable and decides nothing. `over`: its command has ended, so `r` may open the current card. */
  | Readonly<{ kind: 'expired'; of: ExactCard; over?: true }> | Readonly<{ kind: 'queue' | 'queue-working'; sending?: boolean; refreshed?: string }>
  | Readonly<{ kind: 'delivered' }> | Readonly<{ kind: 'verify' }> | Readonly<{ kind: 'done' }> | Readonly<{ kind: 'failed'; error: string; code: string | null; read?: true; /** The queue refused this card: `r` opens the current one. */ stale?: true }>;
/** The verification choice of the selected branch: the candidates (null while read), the selected row and the last refusal or read failure. */
type Verify = { runs: readonly VerificationCandidate[] | null; selected: number; status: string; mismatch?: boolean; templateInput?: 'missing' | 'approved' | undefined; kind?: string; capped?: number; unread?: true };
/** The choices a verification step offers: each accepted candidate, and adopting without verification only when the installation allows it. */
const verifyOptions = (preview: DeliveryPreview, verify: Verify): readonly (string | null)[] =>
  [...(verify.runs ?? []).map(run => run.runId), ...(verify.runs && !preview.verification?.required ? [null] : [])];
/** Typed refusals of a moved base that the queue can re-prepare on the current base (`r`); every other failure only closes. */
/** The queue refused the answer to this card: it moved on, another ticket's turn came, or the ticket no longer asks. */
const QUEUE_CARD_OLD: ReadonlySet<string> = new Set(['QUEUE_CONFLICT', 'QUEUE_TARGET_BUSY', 'QUEUE_CONFIRMATION_REQUIRED', 'DELIVERY_CONFIRMATION_DECLINED']);
const QUEUE_REPREPARE = new Set(['PATCH_BASE_ADVANCED', 'ADOPTION_BASE_CHANGED', 'PATCH_CONFLICT']);
const inService = (view: TargetQueueView) => view.reattempt?.state === 'enqueued' || view.nextAction === 'wait-service' || view.nextAction === 'watch-reconciliation';
function retryStop(view: TargetQueueView) {
  const state = view.reattempt?.state;
  return state === 'refused' || state === 'failed' || state === 'exhausted' ? state : null;
}
const sending = (entry: Entry) => entry.stage.kind === 'queue-working' && entry.stage.sending;
/** DW round 8: typed next steps that say nothing was written (or no branch moved): never drawn once a ticket exists, which may have published. */
/** The question about a part of a job with a permit stands open, on its waiting ticket or before one: an explicit no here is a no to that part. */
const cardStands = (entry: Entry) => entry.asked?.permit === true && !entry.uncertain && !entry.settingAside && (entry.stage.kind === 'queue' && entry.queue?.state === 'awaiting-confirmation' || entry.stage.kind === 'ready');
/** The person's own ticket that the service stopped before any effect (its `human` says both): nothing makes it again but a new yes of theirs. */
const askAgain = (view: TargetQueueView | undefined) => view?.state === 'parked' && view.nextAction === 'prepare-current' && view.responsibility === 'human' && !view.delegation;
const NO_WRITE_NEXT = new Set(['PATCH_BASE_ADVANCED', 'PATCH_CONFLICT', 'DELIVERY_CONFIRMATION_DECLINED', 'DELIVERY_CONFIRMATION_UNANSWERED', 'ADOPTION_NOT_VERIFIED', 'ADOPTION_BASE_CHANGED']);
/** Typed refusals that mean "choose another verification" rather than "the adoption is over" (the window returns to the choice). */
const VERIFY_RETRY = new Set(['ADOPTION_NOT_VERIFIED', 'ADOPTION_VERIFICATION_MISMATCH', 'ADOPTION_VERIFICATION_CRITERIA_WEAKER', 'ADOPTION_VERIFICATION_FAILED',
  'ADOPTION_VERIFICATION_PENDING', 'ADOPTION_VERIFICATION_UNSETTLED', 'ADOPTION_VERIFICATION_CANCELLED']);
interface Entry {
  target: DeliveryTarget; readonly sinceMs: number;
  retryDepth?: number;
  /** An interrupted offer stays in the background. A preparation requested here may take focus if free. */
  openWhenReady?: { commandId: string; source: 'deferred' | 'prepared' };
  recoveryReported?: true;
  chosen?: boolean; opening: DeliveryOpening; generation: number; inputRevision: number; stage: Stage; /** The record that the person is asked about this part; every question below is drawn from it. One read uses it (its ticket can be replaced), the next asks again. */ asked?: AskedDelivery; askedUsed?: boolean; /** The next preview first reads what the Run offers for this part now: a ticket's preparation leaves its candidate there, so the target read before it is no longer the current one. */ reselect?: true; /** Why the job's permit did not deliver the part. */ held?: string; /** The part that stands before this one and waits for its own answer. */ after?: PartAhead | undefined; preview: DeliveryCard | null; consent: DeliveryConsent | null;
  delivered: DeliveryOutcome | null; adopted: AdoptionOutcome | null;
  /** Whether the window showed the re-attempt line: from the preview, or read from the queue port when a refused preview offers `r`. */
  /** The step during which the service said that a newer ticket than this window shows waits for the answer; `r` there opens the current card. */ waits?: Stage; permissionNotice?: string; readyUntil?: number; reattempt?: boolean; /** The refused check found a change to the same file, and deckent does not run this work again: a new ticket would end the same way. */ noRerun?: boolean; queueBlocked?: string; patch?: DeliveryPreview; queue?: TargetQueueView; queueSummary?: DeliverySummary | null; selected: number; fileSel?: number; diffScroll?: number | null; closed: boolean; settled: boolean; verify: Verify | null;
  /** M1: the latest ticket read and load (a newer one drops an older result), a set-aside in progress, the durable set-aside shown read-only, and the
   * window's mount (every open() remounts it; `generation` counts only openings after a close). */
  following?: true; ticketRead: number; /** The person's own `r` read under way (its `ticketRead`): the card starts none beside it. */ reading?: number; loads: number; mounts: number; settingAside?: true; aside?: string;
  /** M1: the command whose outcome a late error left open (shown as "not known yet", never as "not done"). DW: every queue confirmation's own returned
   * per-ticket outcome (a later read never erases it; round 7: how to read the ticket again follows its last read, never this outcome); what `r` last
   * showed, bound to its own held command; the held command's send (what its step shows); the newest started and shown read of the worker's changes (an
   * older read never replaces a newer one). */
  uncertain?: string; queueResult?: string; heldRead?: Readonly<{ kind: HeldKind; commandId: string; text: string; drop?: true; known?: true }>; sent?: Pending; patchReads?: number; patchShown?: number;
}
/** The card a stage shows, with the clock that ends it. */
const clockOf = (stage: Stage) => stage.kind === 'confirm' ? stage.waiting.clock : stage.kind === 'queue-confirm' || stage.kind === 'permission' ? stage.clock : undefined;
const codeOf = (error: unknown) => { const code = (error as { code?: unknown } | null)?.code; return typeof code === 'string' ? code : null; };
/** Each new question, including another exact card of the same kind, starts its own existing Window quiet period. */
const showQuestion = (entry: Entry, stage: Stage) => { entry.stage = stage; entry.inputRevision++; };
const newEntry = (target: DeliveryTarget, opening: DeliveryOpening): Entry => ({ target, sinceMs: Date.now(), opening, generation: 0, inputRevision: 0, stage: { kind: 'loading' }, preview: null,
  consent: null, delivered: null, adopted: null, selected: 0, closed: false, settled: false, verify: null, ticketRead: 0, loads: 0, mounts: 0 });
/** M1/DW: a target's held commands (sent, their outcome not known), each with its whole first send: a delivery with its ids and preview, an adoption with
 * its preview, delivery, branch and verification, an enqueue with its request. Owner 11-30: no record read releases a held id. It is released only by
 * (a) that command's own success, or (b) a first call proven refused before it could reserve anything: a delivery or adoption whose card the window never
 * answered yes (the engine claims only after that yes), an enqueue refused before its request left this process or refused at the service's admission.
 * Only an explicit drop after two local journal checks can release a failed send; while one is held, nothing else starts on the entry and y repeats exactly that send: a delivery with the
 * definite card last answered yes (`card`), an adoption with the verification kind its first send used. */
type Pending = { delivery?: { candidate: string; delivery: string; preview: DeliveryCard; card?: Readonly<{ resource: string; from: string; to: string; files: boolean; carries?: CarriedRefusals }> };
  adopt?: { commandId: string; preview: DeliveryCard; delivered: DeliveryOutcome; targetRef: string; verificationRunId: string | undefined; verificationKind?: string | undefined };
  /** DW round 8: an enqueue keeps the evidence the window showed before it was sent (window-local, never sent): the preview or the worker's patch. */
  queue?: QueueRequest & { commandId: string; preview?: DeliveryCard; patch?: DeliveryPreview } };
type HeldKind = 'delivery' | 'adoption' | 'queue';
const heldOf = (held: Pending | undefined): Readonly<{ kind: HeldKind; id: string }> | undefined => held?.delivery ? { kind: 'delivery', id: held.delivery.delivery }
  : held?.adopt ? { kind: 'adoption', id: held.adopt.commandId } : held?.queue ? { kind: 'queue', id: held.queue.commandId } : undefined;
/** Owner 11-30 (b): the port's answer, remembering whether the window ever said yes during this call (no yes: the engine claimed nothing) and the card it
 * last said yes to. */
const answered = (answer: DeliveryAnswer) => { const said: { yes: boolean; view?: EffectConfirmationView } = { yes: false };
  return { said, answer: async (view: EffectConfirmationView) => { const given = await answer(view); if (given === 'yes') { said.yes = true; said.view = view; } return given; } }; };
/** M1: binds what the window SHOWS to the opening it started in. A generation starts only when a closed window opens again (refocusing an open window is the
 * same opening); a result is shown only while its generation is current, the window is open and the entry is still the one in the map. Effect outcomes
 * are always recorded on the entry, whatever the generation; only the screen they would open is bound. */
const openedNow = (entry: Entry, map: ReadonlyMap<string, Entry>) => { const generation = entry.generation; return () => entry.generation === generation && !entry.closed && map.get(entry.target.key) === entry; };
/** M1: a ticket read of this opening; its result applies only while it is the latest read and the stage is one of `stages`. */
const ticketRead = (entry: Entry, map: ReadonlyMap<string, Entry>, stages: readonly Stage['kind'][]) => { const request = ++entry.ticketRead, isOpen = openedNow(entry, map);
  return () => entry.ticketRead === request && isOpen() && stages.includes(entry.stage.kind); };
/** M1: one handler for every ticket read: a view replaces the ticket with its `settled` (its old summary cleared); a missing ticket says so and stays closable
 * (r reads again). True when a view was shown (its summary is read next). */
function showTicket(entry: Entry, view: TargetQueueView | null, missing: string, refreshed?: string): boolean {
  if (!view) { entry.stage = { kind: 'failed', error: fillTemplate(missing, { command: entry.queue?.commandId ?? '' }), code: null, read: true }; return false; }
  if (entry.stage.kind !== 'queue' || entry.queue?.state !== view.state) showQuestion(entry, { kind: 'queue', ...refreshed ? { refreshed } : {} });
  if (entry.queue !== view) delete entry.queueSummary;
  entry.queue = view; entry.settled = view.state === 'settled'; return true;
}

interface DeliveryWindowsInput {
  readonly port: TerminalDeliveryPort | undefined; readonly labels: DeliveryWindowLabels | undefined;
  /** This session's admitted Runs as last observed; only these open a window by themselves. */
  readonly runs: readonly RunView[];
  readonly ledger: Readonly<{ scopeId: string; inspectRun(runId: string): Promise<RunView | null> }> | undefined;
  readonly summary: (text: string, level?: 'info' | 'warning' | 'error', title?: string) => void; readonly errorText: (error: unknown) => string;
  readonly position: string; readonly known?: KnownSecretSnapshot | undefined;
  /** Bounded wait for a fresh `y` on the port's exact card (the session approval time); silence is no answer and records none. */
  readonly confirmTimeoutMs: number;
  /** L1c: puts a line into the person's composer (never sends it): `r` on a working-tree conflict prepares `/do <the task's recorded request>`. */
  readonly redo?: (text: string) => void;
  /** The session cadence for reading tickets in the background. */
  readonly followMs?: number;
  subscribe: ((listener: (text: string | null, part?: PartAhead, waits?: string | null) => void) => () => void) | undefined;
  notice(text: string): void; freeForCard(): boolean;
}

/**
 * The delivery windows of this terminal session. A Task of a Run this session admitted that reaches "accepted · patch ready, awaiting
 * delivery" opens a window by itself in the background (the composer keeps focus; Ctrl+O or the active work strip moves input to it);
 * `/deliver` and the strip open one in the foreground. One window is shown at a time; the others wait in the strip. No delivery is ever
 * started without the window's own `y`, and nothing here decides autonomously.
 */
export function useDeliveryWindows(input: DeliveryWindowsInput) {
  const { port, labels } = input;
  const entries = useRef(new Map<string, Entry>()), order = useRef<string[]>([]), seen = useRef(new Set<string>()), deliveredKeys = useRef(new Set<string>()), restoring = useRef(new Set<string>());
  // M1: per target, the effect commands whose outcome is not known yet (they outlive a closed window); DW: the result the person last chose in the foreground.
  const openCommands = useRef(new Map<string, Pending>()), foreground = useRef<string | null>(null);
  // DW round 6: a /deliver row's label (candidate, delivered, held) is the picker's alone: the row opens its target with the undecorated task title.
  const plain = useRef(new WeakMap<DeliveryTarget, DeliveryTarget>());
  const [, rerender] = useState(0);
  const changed = useCallback(() => rerender(value => value + 1), []);
  const latest = useRef(input); latest.current = input;
  const loadRef = useRef<(entry: Entry) => void>(() => {});
  const waitsSaid = useRef(new Map<string, string | null>());
  const replaced = useRef(new Set<string>());
  const carried = useRef(new Map<string, Readonly<{ target: DeliveryTarget; said: string; failed?: number }>>()), offering = useRef(new Set<string>()), unrecorded = useRef(false);
  // Only the number on the screen is shortened. Include other notices from the same beat.
  const jobs = useRef(new Set<string>());
  const jobNumber = useCallback((id: string) => displayId(id, [...jobs.current]), []);
  const partLabel = useCallback(async (part: PartAhead) => {
    const { ledger, known } = latest.current;
    jobs.current.add(part.runId);
    const run = ledger?.scopeId === part.scopeId ? await ledger.inspectRun(part.runId).catch(() => null) : null;
    const task = run?.scopeId === part.scopeId && run.runId === part.runId ? run.tasks.find(item => item.id === part.taskId) : undefined;
    return task ? { title: humanRecordText(taskTitle(task, shortId(part.taskId)), known), run: jobNumber(part.runId) } : null;
  }, [jobNumber]);
  /** True when the caller still needs to announce this receipt. The permit watch supplies its own fallback. */
  const permitDelivered = useCallback((part: PartAhead, fallback?: string): boolean => {
    const key = deliveryTargetKey(part), told = deliveredKeys.current.has(key); deliveredKeys.current.add(key); carried.current.delete(key);
    if (!openCommands.current.has(key) && entries.current.delete(key)) { order.current = order.current.filter(row => row !== key); changed(); }
    const words = latest.current.labels;
    if (!told && fallback && words) {
      void partLabel(part).then(params => latest.current.summary(params ? t('terminal.permit.delivered', params, words.locale) : fallback));
      return false;
    }
    return !told;
  }, [changed, partLabel]);
  const orderDelivered = useCallback((view: SensitiveCard, ids: readonly string[]) => {
    const scopeId = latest.current.ledger?.scopeId;
    if (!scopeId) return;
    // Retire only the automatic offers covered by the answer, before uncovering the stack.
    // They remain available through /deliver. Only the later receipt marks anything delivered.
    for (const { runId, taskId } of view.items) {
      const key = deliveryTargetKey({ scopeId, runId, taskId }), entry = entries.current.get(key);
      seen.current.add(key);
      carried.current.delete(key); offering.current.delete(key);
      if (entry && !entry.chosen && !entry.closed && !entry.uncertain && !entry.settingAside && !openCommands.current.has(key)) {
        entry.closed = true;
        order.current = order.current.filter(id => id !== key);
        changed();
      }
    }
    // The answer names runs, so a partial result cannot identify a particular task in a multi-task run.
    for (const runId of new Set(ids)) {
      const items = view.items.filter(item => item.runId === runId);
      if (items.length === ids.filter(id => id === runId).length) {
        for (const { taskId } of items) permitDelivered({ scopeId, runId, taskId });
      }
    }
  }, [changed, permitDelivered]);
  const finished = useCallback((entry: Entry, line: string) => {
    if (permitDelivered(entry.target)) latest.current.summary(line);
  }, [permitDelivered]);
  // Keep the batch evidence in the transcript before the current ticket takes over. Never replay it on Esc.
  const reportBatch = useCallback((entry: Entry) => {
    if (!entry.queueResult) return;
    latest.current.summary(entry.queueResult, 'warning'); delete entry.queueResult;
    delete entry.recoveryReported;
  }, []);
  const stopRetry = useCallback((entry: Entry, reason: NonNullable<ReturnType<typeof retryStop>> | 'invalid') => {
    const { labels, known, summary } = latest.current;
    const { key, title } = entry.target;
    entries.current.delete(key); order.current = order.current.filter(id => id !== key);
    const params = { title: humanRecordText(title, known) }, locale = labels!.locale;
    const message = reason === 'invalid' ? t('queue.window.retryUnverified', params, locale)
      : reason === 'exhausted' ? t('queue.window.retryExhausted', params, locale)
      : reason === 'failed' ? t('queue.window.retryFailed', params, locale)
      : entry.queue?.reattempt?.reason === 'DELIVERY_REATTEMPT_EFFECTS' ? t('queue.window.retryEffects', params, locale)
      : entry.queue?.reattempt?.reason === 'WORK_PERMIT_HOLD' ? t('queue.window.retryPermit', params, locale)
      : t('queue.window.retryRefused', params, locale);
    summary(message, 'warning'); changed();
  }, [changed]);
  // A returned batch describes the earlier send. Only the current ticket decides whether to wait, ask or finish.
  const summarize = useCallback((entry: Entry, sent = false) => {
    const view = entry.queue, read = latest.current.port?.queue?.summary, request = entry.ticketRead, isOpen = openedNow(entry, entries.current);
    const words = latest.current.labels?.queue;
    const stop = view && retryStop(view);
    if (view && !inService(view)) delete entry.openWhenReady;
    if (view && words && !entry.uncertain && (stop || sent || words.delivered(view) || inService(view))) {
      // A confirmed adoption supersedes the single ticket's earlier recovery instruction.
      if (!entry.recoveryReported || !words.delivered(view)) reportBatch(entry);
      if (stop) { stopRetry(entry, stop); return; }
      const title = humanRecordText(entry.target.title, latest.current.known);
      if (words.delivered(view)) { finished(entry, words.notice(view, title)); return; }
      entry.closed = true; entry.settled = false;
      if (inService(view)) { entry.following = true; waitsSaid.current.delete(entry.target.key); }
      else if (view.state === 'awaiting-confirmation') waitsSaid.current.set(entry.target.key, view.commandId);
      const queued = view.state === 'queued' && entry.openWhenReady?.source === 'prepared';
      const ahead = queued && [...entries.current.values()].some(other =>
        other !== entry && other.queue?.state === 'awaiting-confirmation' && other.queue.target.id === view.target.id && other.queue.target.kind === view.target.kind);
      latest.current.summary(ahead || view.state === 'queued' && entry.after
        ? t('terminal.batch.behind', { title }, latest.current.labels!.locale)
        : queued && (view.position ?? 0) > 1
          ? t('terminal.batch.queued', { title }, latest.current.labels!.locale) : words.notice(view, title)); return;
    }
    // M1: only for the same ticket view of the same opening and ticket read.
    if (view && read) read(view).then(summary => { if (entry.queue === view && entry.ticketRead === request && isOpen()) { entry.queueSummary = summary; changed(); } }, () => undefined);
  }, [changed, finished, reportBatch, stopRetry]);
  /** Leaves a ticket only a new yes replaces and asks about the part again: the service names its current ticket, or a fresh preview opens. Nothing is prepared here, and a send
   * whose outcome is not known keeps its id. False: the ticket stays. */
  const askInstead = useCallback((entry: Entry, view: TargetQueueView | null): boolean => {
    if (!view || !askAgain(view) || openCommands.current.has(entry.target.key)) return false;
    const { labels: words, known } = latest.current; // why it stopped is said once, unless the window already showed it
    if (words && entry.queue?.state !== 'parked') latest.current.summary(`${fillTemplate(words.summaryTicket, { title: humanRecordText(entry.target.title, known) })}\n${words.queue?.status(view) ?? ''}`, 'warning');
    delete entry.queue; delete entry.queueSummary; entry.askedUsed = true; entry.reselect = true; loadRef.current(entry); return true;
  }, []);
  // An order can land between the preview and its selection check. A conflict alone
  // proves nothing. Keep the refusal unless this very task has a recorded receipt.
  const checkReceipt = useCallback((entry: Entry, error: unknown, current: () => boolean, refused: () => void) => {
    const { ledger } = latest.current, { target } = entry;
    if (codeOf(error) !== 'RUN_STORE_CONFLICT' || !ledger || target.scopeId !== ledger.scopeId || openCommands.current.has(target.key)) return refused();
    void ledger.inspectRun(target.runId).catch(() => null).then(run => {
      if (!current()) return;
      if (run?.runId !== target.runId || run.scopeId !== target.scopeId) return refused();
      if (adoptedTargetKeys([run]).includes(target.key)) {
        if (permitDelivered(target)) latest.current.summary(t('queue.window.deliveredPart', { title: humanRecordText(target.title, latest.current.known) }, latest.current.labels!.locale));
        return;
      }
      const receipt = deliveredTargets([run], target.title).find(item => item.key === target.key)?.delivered;
      if (!receipt) return refused();
      entry.delivered = receipt; entry.stage = { kind: 'done' }; entry.settled = true; changed();
    });
  }, [changed, permitDelivered]);
  const load = useCallback((entry: Entry, how: 'offer' | 'person' = 'person', refused?: RefusedCard) => {
    const current = latest.current.port; if (!current) return;
    // M1: a reopened ticket loads afresh (its previous summary cleared); an older read never writes into it.
    entry.loads++;
    // DW round 8: a reopened ticket also leaves a diff that was open on its refused confirmation.
    // Owner 373: a ticket the service named with its answer may have been replaced since: the service names the current one.
    if (entry.queue && entry.asked?.commandId && !openCommands.current.has(entry.target.key)) delete entry.queue;
    // A retry belongs to another job. Ask about that job before showing its ticket.
    if (entry.queue && current.queue && (!entry.retryDepth || entry.askedUsed === false)) {
      entry.askedUsed = true;
      entry.stage = { kind: 'loading' }; entry.diffScroll = null; delete entry.queueSummary; const mine = ticketRead(entry, entries.current, ['loading']);
      current.queue.inspect(entry.target.scopeId, entry.queue.commandId).then(view => { if (!mine()) return; if (!askInstead(entry, view) && showTicket(entry, view, latest.current.labels?.queue?.missing ?? '')) summarize(entry); changed(); },
        error => { if (mine()) { entry.stage = { kind: 'failed', error: latest.current.errorText(error), code: codeOf(error), read: true }; changed(); } }); return; }
    entry.stage = { kind: 'loading' }; entry.preview = null; entry.consent = null; entry.selected = 0; entry.fileSel = 0; entry.diffScroll = null; entry.reattempt = false;
    delete entry.queueBlocked; delete entry.patch; delete entry.heldRead; delete entry.noRerun;
    // DW: a held command is shown as not known yet in every stage until its own outcome settles it.
    const held = openCommands.current.get(entry.target.key); holdState(entry);
    // BeUser M-25/DR2-07: an already-delivered result opens on its adoption step (no second delivery, no integration check).
    // M1: a terminal that may not answer is refused before the delivery or adoption question; a refused direct delivery still shows the worker's changes,
    // a refused adoption the delivered ref and files (a failed read shows nothing more). Every result of this load belongs to this load and opening: a window
    // closed and opened again, or loaded again, drops it, so the next view reads again and an older read never writes into a newer one.
    const delivered = entry.target.delivered ?? entry.delivered ?? undefined, refuse = (error: unknown) => checkReceipt(entry, error, live, () => {
      entry.readyUntil = performance.now() + latest.current.confirmTimeoutMs;
      showQuestion(entry, { kind: 'failed', error: latest.current.errorText(error), code: codeOf(error) }); changed();
    });
    const ready = () => {
      entry.readyUntil = performance.now() + latest.current.confirmTimeoutMs;
      const refreshed = refused?.yes && latest.current.labels?.permit?.yesLost;
      showQuestion(entry, { kind: 'ready', ...refreshed ? { refreshed } : {} });
      changed();
    };
    const opened = openedNow(entry, entries.current), token = entry.loads, isOpen = () => entry.loads === token && opened(), live = () => entry.stage.kind === 'loading' && isOpen();
    // Owner 11-30: a held command opens on its own step showing exactly what its y repeats (the sent preview; an adoption's branch and delivered commit; an
    // enqueue's request), before any current check. The person is checked first, as for every question; a refusal there offers only r and Esc.
    if (held) {
      const sent = held.delivery?.preview ?? held.adopt?.preview ?? held.queue?.preview;
      entry.preview = sent ? Object.freeze({ ...sent, source: '', ...(held.adopt ? { adoptionTargets: [held.adopt.targetRef] } : {}) }) : null;
      if (held.queue?.patch) entry.patch = held.queue.patch; // DW round 8: an enqueue's earlier evidence stays with the entry (a ticket step shows it)
      if (held.adopt) entry.delivered = held.adopt.delivered;
      if (held.queue) { ready(); return; }
      current.assertAvailable().then(() => { if (live()) { if (held.adopt) { showQuestion(entry, { kind: 'delivered' }); changed(); } else ready(); } }, error => { if (live()) refuse(error); }); return;
    }
    if (entry.target.recovery) {
      const request = entry.target.recovery;
      const reason = typeof request === 'string' ? request : !current.reconcile ? 'missing' : undefined;
      showQuestion(entry, { kind: 'recovery', ...(reason ? { blocked: true, reason: latest.current.labels!.recovery[reason] } : {}) });
      changed(); return;
    }
    if (entry.target.unavailableId) {
      entry.stage = { kind: 'failed', code: 'DELIVERY_ID_UNAVAILABLE', error: latest.current.labels?.unavailableId ?? 'DELIVERY_ID_UNAVAILABLE', read: true };
      changed(); return;
    }
    // Owner 373: no question about this part is read or drawn before the service recorded that its person is asked; a part the job's permit delivers has none.
    const asked = entry.askedUsed ? undefined : entry.asked; entry.askedUsed = true;
    // A pass returns the waiting ticket to preparation. Only refresh the question, never repeat a confirmation or execution.
    const retry = () => {
      if (!refused || refused.retry >= WINDOW.refreshDelaysMs.length) return false;
      const { retry } = refused;
      setTimeout(() => { if (live()) load(entry, how, { ...refused, retry: retry + 1 }); }, WINDOW.refreshDelaysMs[retry]);
      return true;
    };
    const readFailed = (error: unknown) => {
      if (!live() || (codeOf(error) === 'QUEUE_TARGET_BUSY' || codeOf(error) === 'QUEUE_CONFLICT') && retry()) return;
      refuse(error);
    };
    if (!asked) {
      current.ask(entry.target, how).then(answer => { if (!live()) return; if (answer.state === 'asked') { keepAsked(entry, answer.asked); carried.current.delete(entry.target.key); load(entry, how, refused); } else { carried.current.delete(entry.target.key); deliveredKeys.current.delete(entry.target.key); carryRef.current(entry.target, answer.state, answer.after); } }, readFailed);
      return;
    }
    if (asked.commandId !== null && current.queue && !delivered) { // its own ticket already waits: a second one would only stand behind it
      current.queue.inspect(entry.target.scopeId, asked.commandId).then(view => {
        if (!live()) return;
        const words = latest.current.labels;
        let refreshed: string | undefined;
        if (refused?.yes && view && words?.queue?.delivered(view) && words.permit?.yesLost) latest.current.summary(words.permit.yesLost, 'warning');
        if (view?.nextAction === 'wait-service' && (how === 'offer' || refused)) {
          if (retry()) return;
          entry.openWhenReady = { commandId: view.commandId, source: refused || entry.opening === 'foreground' ? 'prepared' : 'deferred' };
        }
        if (refused && view?.state === 'awaiting-confirmation' && words) {
          const before = refused.previous;
          refreshed = before.commandId === view.commandId && before.basis && view.basis && before.basis.effective !== view.basis.effective
            ? refused.yes ? t('queue.window.refreshedYes', {}, words.locale) : t('queue.window.refreshed', {}, words.locale) : refused.yes ? words.permit?.yesLost : undefined;
        }
        if (showTicket(entry, view, words?.queue?.missing ?? '', refreshed)) summarize(entry);
        changed();
      }, readFailed);
      return;
    }
    if (delivered && current.previewDelivered) { current.previewDelivered(entry.target).then(view => askedCard(view, asked)).then(preview => { if (!live()) return;
      const keep = () => { entry.preview = preview; entry.delivered = delivered; };
      if (preview.workingTree) { keep(); entry.stage = { kind: 'done' }; entry.settled = true; changed(); return; }
      current.assertAvailable().then(() => { if (live()) { keep(); showQuestion(entry, { kind: 'delivered' }); changed(); } }, error => { if (live()) { keep(); entry.settled = true; refuse(error); } }); },
    error => { if (live()) refuse(error); }); return; }
    const preview = entry.reselect && current.reselect ? current.reselect(entry.target).then(target => { if (live()) { entry.target = target; delete entry.reselect; } return current.preview(target); }) : current.preview(entry.target);
    preview.then(view => askedCard(view, asked)).then(async preview => { if (!(preview.queueTarget && current.queue)) await current.assertAvailable(); return preview; }).then(preview => { if (live()) { entry.preview = preview; entry.reattempt = preview.reattempt === true; ready(); } },
      error => { if (!live()) return;
        const show = () => { if (live()) refuse(error); };
        // BeUser M-32: a refused check still shows the worker's changes (read-only diffs of the retained patch); a failed read shows nothing more. DW: the newest
        // successful read stays (an older one returning later never replaces it).
        const read = entry.patchReads = (entry.patchReads ?? 0) + 1;
        current.patchOnly?.(entry.target).then(patch => { if (opened() && read > (entry.patchShown ?? 0) && (entry.stage.kind === 'loading' || entry.stage.kind === 'failed')) { entry.patchShown = read; entry.patch = patch; entry.fileSel = 0;
          // DW round 8: a patch shown while an enqueue sent without evidence is held becomes that enqueue's evidence (a reopen still shows it).
          const queued = openCommands.current.get(entry.target.key)?.queue; if (queued && !queued.preview && !queued.patch) { track(entry.target.key, 'queue', { ...queued, patch }); holdState(entry); }
          changed(); } }, () => undefined);
        // A refused preview that asks to prepare again (queue preparation on the current base) shows the re-attempt line first when that enqueue carries the intent.
        if (current.queue && QUEUE_REPREPARE.has(codeOf(error) ?? '')) Promise.all([current.queue.reattempt(), current.queue.blocked?.() ?? null, codeOf(error) === 'PATCH_BASE_ADVANCED' ? current.queue.runsAgain?.(entry.target).catch(() => undefined) : undefined]).then(([yes, blocked, again]) => { if (!live()) return; entry.reattempt = yes; if (again === false && !blocked) entry.noRerun = true;
          if (blocked) entry.queueBlocked = codeOf(blocked) === 'QUEUE_WORK_TARGET_REQUIRED' ? '' : latest.current.errorText(blocked); show(); }, show); else show(); // no work target: no queue, no line
      });
  }, [changed, summarize, askInstead, checkReceipt]);
  loadRef.current = load;
  const open = useCallback((requested: DeliveryTarget, source: DeliveryOpening | 'prepared', asked?: AskedDelivery) => {
    const opening = source === 'prepared' ? latest.current.freeForCard() ? 'foreground' : 'deferred' : source;
    const port = latest.current.port, words = latest.current.labels, target = heldTarget(plain.current.get(requested) ?? requested); if (!port || !words) return;
    if (opening === 'foreground') foreground.current = target.key;
    if (target.setAside !== undefined) { const { setAside: title, ...rest } = target, back = Object.freeze({ ...rest, title });
      // M1: only the person's own choice (a foreground open: /deliver or the strip) brings a set-aside result back; an automatic open shows it read-only.
      if (opening !== 'foreground') { seen.current.add(back.key);
        if (!entries.current.has(back.key)) { entries.current.set(back.key, { ...newEntry(back, opening), stage: { kind: 'done' }, settled: true, aside: asideText(back) }); order.current = [...order.current, back.key]; changed(); }
        return; }
      // One restore per result at a time; a second request while it runs is the same request. The restore is durable (its line is always written); it takes
      // the screen unless the person chose another result in the foreground meanwhile.
      if (!port.dismiss || restoring.current.has(back.key)) return; restoring.current.add(back.key);
      port.dismiss(back, 'restore').then(() => { restoring.current.delete(back.key); latest.current.summary(fillTemplate(words.restored, { title: humanRecordText(back.title, latest.current.known) }));
        if (entries.current.get(back.key)?.aside !== undefined) { entries.current.delete(back.key); order.current = order.current.filter(key => key !== back.key); changed(); }
        if (foreground.current === back.key) openRef.current(back, opening); },
        error => { restoring.current.delete(back.key); latest.current.summary(latest.current.errorText(error), 'error'); }); return; }
    seen.current.add(target.key); if (carried.current.get(target.key)?.said === 'unrecorded') carried.current.delete(target.key); // its window says the failure now; the beat asks no more
    let entry = entries.current.get(target.key);
    if (entry && sending(entry)) return;
    // M1: a local set-aside view gives way to a newer durable read that is no longer set aside (brought back elsewhere).
    if (entry?.aside !== undefined) { entries.current.delete(target.key); entry = undefined; }
    const fresh = !entry;
    if (!entry) { entry = newEntry(target, opening); entries.current.set(target.key, entry); }
    if (asked) keepAsked(entry, asked);
    // M1: only a closed (or new) window starts a new opening and reads afresh, from the durable record when a delivery was made here; refocusing an open
    // window keeps its opening and everything in flight.
    const reopen = fresh || entry.closed;
    if (reopen) { entry.generation++; entry.target = entry.delivered && !target.delivered ? Object.freeze({ ...target, delivered: entry.delivered }) : target; }
    delete entry.following; entry.closed = false; entry.chosen = source === 'foreground'; entry.opening = opening; entry.mounts++;
    // A failed open window reads again on /deliver too (same opening: its load token drops older reads; the worker's changes stay bound to the opening).
    if (reopen || entry.stage.kind === 'failed' && !entry.delivered) { if (!reopen) entry.target = target; load(entry, asked || source !== 'foreground' ? 'offer' : 'person'); }
    order.current = opening === 'foreground' ? [target.key, ...order.current.filter(key => key !== target.key)]
      : [...order.current.filter(key => key !== target.key), target.key];
    changed();
  }, [changed, load]);
  const openRef = useRef(open); openRef.current = open;
  /** M1: records (start) or settles (end) a target's effect command (owner 11-30: on its own success or a first call proven refused before any reserve). */
  function track<K extends keyof Pending>(key: string, part: K, value: Pending[K] | undefined) { const next: Pending = { ...openCommands.current.get(key), [part]: value };
    if (value === undefined) delete next[part]; if (next.delivery || next.adopt || next.queue) openCommands.current.set(key, next); else openCommands.current.delete(key); }
  /** DW: the entry's "not known yet" and the send its step shows follow its held command (set after an outcome is known not to be known, cleared when the
   * command settles); what `r` showed is dropped once another command, or none, is held. */
  function holdState(entry: Entry) { const held = openCommands.current.get(entry.target.key), now = heldOf(held);
    if (held && now) { entry.uncertain = now.id; entry.sent = held; } else { delete entry.uncertain; delete entry.sent; }
    if (entry.heldRead && (entry.heldRead.kind !== now?.kind || entry.heldRead.commandId !== now?.id)) delete entry.heldRead; }
  /** DW: a result whose command this session holds opens as its own entry; a row set aside elsewhere never takes its place (no restore while it is held). */
  function heldTarget(target: DeliveryTarget) { return target.setAside !== undefined && openCommands.current.has(target.key) ? entries.current.get(target.key)?.target ?? target : target; }
  /** The durable set-aside sentence of a result (what the transcript says when it is set aside). */
  function asideText(target: DeliveryTarget) { const words = latest.current.labels!;
    return fillTemplate(words.dismissed, { title: humanRecordText(target.title, latest.current.known), scope: target.scopeId, run: target.runId, task: target.taskId }); }
  /** Owner 373: a part its job's permit delivers has no card, row or count here; it is said once, and again when it arrived. */
  const carry = useCallback((target: DeliveryTarget, state: 'delivering' | 'delivered', after?: PartAhead) => {
    const words = latest.current.labels?.permit, say = (text: string | undefined) => { if (text) latest.current.summary(fillTemplate(text, { title: humanRecordText(target.title, latest.current.known) })); };
    entries.current.delete(target.key); order.current = order.current.filter(key => key !== target.key);
    if (state === 'delivered') { carried.current.delete(target.key); if (!deliveredKeys.current.has(target.key)) say(words?.delivered); deliveredKeys.current.add(target.key); }
    else { // said again only when the part it stands behind changes
      const said = after ? deliveryTargetKey(after) : ''; if (carried.current.get(target.key)?.said === said) return;
      carried.current.set(target.key, { target, said });
      if (after && words?.behind) {
        void partLabel(after).then(params => {
          if (carried.current.get(target.key)?.said !== said || !latest.current.labels) return;
          const ahead = params ?? { title: humanRecordText(shortId(after.taskId), latest.current.known), run: jobNumber(after.runId) };
          latest.current.summary(t('terminal.permit.behind', { ...ahead, waiting: humanRecordText(target.title, latest.current.known) }, latest.current.labels.locale));
        });
      } else say(words?.delivering);
    }
    changed();
  }, [changed, jobNumber, partLabel]);
  const carryRef = useRef(carry); carryRef.current = carry;
  /** A finished part nobody chose: the service answers first. Its card opens only when the permit will not deliver it, and only after that question is recorded. */
  const offer = useCallback((target: DeliveryTarget) => {
    const current = latest.current.port; if (!current || offering.current.has(target.key)) return;
    offering.current.add(target.key);
    current.ask(target, 'offer').then(answer => {
      if (!offering.current.delete(target.key)) return;
      unrecorded.current = false;
      if (entries.current.has(target.key) || deliveredKeys.current.has(target.key)) return; // the person opened it, or it arrived, meanwhile
      if (answer.state !== 'asked') { carry(target, answer.state, answer.after); return; }
      carried.current.delete(target.key); openRef.current(target, 'background', answer.asked);
    }, error => {
      if (!offering.current.delete(target.key) || entries.current.has(target.key)) return;
      if (codeOf(error) !== 'QUEUE_ASK_NOT_RECORDED') { openRef.current(target, 'background'); return; } // asked again in its window, still not as the person's own choice (that would end the permit)
      // The job has a permit, and its conditions could not be read or the question is not recorded: no card. The next beat asks again; another part's answer in between does not repeat the line.
      // A failure that stays is not asked about forever: after `unreadBeatsMax` beats its window opens with the error; the permit still stands, and /deliver opens it again.
      const failed = (carried.current.get(target.key)?.failed ?? 0) + 1, again = failed > 1;
      if (failed > WINDOW.unreadBeatsMax) { carried.current.delete(target.key); openRef.current(target, 'background'); return; }
      carried.current.set(target.key, { target, said: 'unrecorded', failed }); if (!again && !unrecorded.current) { unrecorded.current = true; latest.current.summary(latest.current.errorText(error), 'error'); }
    });
  }, [carry]);
  /** The permit's beat (terminal host): parts without a card are looked at again. */
  const permitBeat = useCallback(() => { for (const { target } of [...carried.current.values()]) offer(target); }, [offer]);
  /** This ticket of a part waits for the person's answer. A window open on an earlier state stays as it is and says so (only the person's `r` opens the current card); true when no card here does and that was not said yet. */
  const permitWaits = useCallback((part: PartAhead, commandId: string | null, fallback?: string): boolean => {
    const key = deliveryTargetKey(part), entry = entries.current.get(key);
    if (openCommands.current.has(key) || carried.current.has(key) || offering.current.has(key)) return false; // the beat's own offer opens it
    if (deliveredKeys.current.has(key) || entry?.settingAside || waitsSaid.current.get(key) === commandId) return false;
    if (entry && !entry.closed && commandId === null) return false; // no ticket came: the open window is still the current one
    if (entry && !entry.closed) { // every other step ends first
      const { stage, queue } = entry; if (stage.kind !== 'ready' && (stage.kind !== 'queue' || queue?.commandId === commandId && queue.state === 'awaiting-confirmation')) return false;
      waitsSaid.current.set(key, commandId); entry.waits = stage; changed(); return false;
    }
    waitsSaid.current.set(key, commandId);
    const words = latest.current.labels;
    if (!fallback || !words) return true;
    void partLabel(part).then(params => {
      if (deliveredKeys.current.has(key) || waitsSaid.current.get(key) !== commandId) return;
      latest.current.summary(!params ? fallback : commandId === null
        ? t('terminal.permit.ready', params, words.locale)
        : t('terminal.permit.notice', params, words.locale));
    });
    return false;
  }, [changed, partLabel]);
  // A Run this session admitted reaching "awaiting delivery" opens its window once, in the background; a refreshed snapshot never reopens it.
  const targets = useMemo(() => labels ? awaitingDeliveryTargets(input.runs, labels.fallbackTitle) : [], [input.runs, labels]);
  useEffect(() => { for (const target of targets) if (!seen.current.has(target.key)) { if (target.setAside !== undefined || target.unavailableId) open(target, 'background'); else { seen.current.add(target.key); offer(target); } } }, [targets, open, offer]);
  // D8-R B1 1.6: a result delivered elsewhere (another terminal) leaves no decidable "awaiting delivery" card here. Unless this session holds a
  // command for it or its card waits for an answer, a shown entry reads again as delivered and a background one leaves the strip (/deliver lists it).
  // Any fresh Run read reconciles: this session's tracked Runs, the pushed surface snapshot and /deliver's own read.
  const settleElsewhere = useCallback((runs: readonly RunView[]) => {
    const words = latest.current.labels; if (!words) return;
    const shown = order.current.map(key => entries.current.get(key)).find(entry => entry && !entry.closed);
    for (const run of runs) if (run.scopeId === latest.current.ledger?.scopeId) jobs.current.add(run.runId);
    for (const target of deliveredTargets(runs, words.fallbackTitle)) {
      const entry = entries.current.get(target.key);
      if (!entry || target.unavailableId || entry.delivered || entry.target.delivered || entry.settled || openCommands.current.has(target.key)
        || !['ready', 'loading', 'failed', 'expired'].includes(entry.stage.kind)) continue;
      entry.target = target;
      if (entry === shown) load(entry);
      else { entries.current.delete(target.key); order.current = order.current.filter(key => key !== target.key); }
      changed();
    }
    // Already on its branch (the queue moves it there in one step): nothing is left to ask, whoever delivered it.
    for (const key of adoptedTargetKeys(runs)) {
      const entry = entries.current.get(key), carriedTarget = carried.current.get(key);
      if (carriedTarget) carry(carriedTarget.target, 'delivered');
      else if (entry && !entry.delivered && !entry.settled && !openCommands.current.has(key) && ['ready', 'loading', 'failed', 'queue', 'expired'].includes(entry.stage.kind)) carry(entry.target, 'delivered');
    }
  }, [load, changed, carry]);
  // The watch also sends order receipts as text, without a part. Only a fresh run record
  // can retire a card. Fold duplicates into the same receipt as a pushed adoption.
  const orderNotice = useCallback(async (text: string) => {
    const { labels, ledger } = latest.current;
    if (!labels) return text;
    let line = text;
    const ids = text.match(/\b[a-f0-9]{64}\b/gu) ?? [];
    for (const id of ids) jobs.current.add(id);
    for (const runId of ids) {
      const receipt = t('terminal.deliveryOrder.delivered', { jobs: runId }, labels.locale);
      if (!line.includes(receipt)) continue;
      const run = await ledger?.inspectRun?.(runId).catch(() => null);
      const keys = run?.runId === runId && run.scopeId === ledger?.scopeId ? adoptedTargetKeys([run]) : [];
      if (keys.length && run) settleElsewhere([run]);
      line = line.replace(receipt, keys.length && keys.every(key => deliveredKeys.current.has(key)) ? ''
        : t('terminal.deliveryOrder.delivered', { jobs: jobNumber(runId) }, labels.locale));
    }
    return line.trim();
  }, [jobNumber, settleElsewhere]);
  const onNotice = useCallback((text: string | null, part?: PartAhead, waits?: string | null) => {
    if (text === null) permitBeat();
    else if (!part) void orderNotice(text).then(line => { if (line) latest.current.notice(line); });
    else if (waits !== undefined ? permitWaits(part, waits, text) : permitDelivered(part, text)) latest.current.notice(text);
  }, [orderNotice, permitBeat, permitWaits, permitDelivered]);
  useEffect(() => input.subscribe?.(onNotice), [input.subscribe, onNotice]);
  useEffect(() => { settleElsewhere(input.runs); }, [input.runs, settleElsewhere]);
  // An unmounted terminal ends every waiting card without an answer: the part and its ticket stay as they are.
  useEffect(() => () => {
    for (const entry of entries.current.values()) {
      if (entry.closed) continue; entry.closed = true;
      if (entry.stage.kind === 'confirm') entry.stage.waiting.resolve('closed');
      else if (entry.stage.kind === 'queue-confirm' || entry.stage.kind === 'permission') entry.stage.resolve('closed');
    }
  }, []);

  // M1: a card (full confirmation, queue confirmation, folder permission) opens and settles only in the opening its effect started in: in another one it
  // is closed at once (nothing is applied; the person asks again there), and its answer or timer settles only its own card.
  const card = useCallback(<T extends Stage>(entry: Entry, isOpen: () => boolean, make: (resolve: (answer: EffectAnswer) => void, clock: CardClock) => T, back: Stage, /** The service's own end of the card. */ endsAt = Infinity) => new Promise<EffectAnswer>(resolve => {
    if (!isOpen()) { resolve('closed'); return; }
    const limitMs = latest.current.confirmTimeoutMs, end = (at: number) => setTimeout(() => finish('expired'), Math.max(0, at - Date.now()));
    let timer = endsAt < Infinity ? end(endsAt) : undefined; // a card nobody sees still ends with the service's
    const clock: CardClock = { key: Math.min(Date.now() + limitMs, endsAt), left: () => (clock.until ?? Math.min(Date.now() + limitMs, endsAt)) - Date.now(),
      start() { if (clock.until !== undefined || entry.stage !== shown) return; clock.until = Math.min(Date.now() + limitMs, endsAt); clearTimeout(timer); timer = end(clock.until); } };
    const finish = (given: EffectAnswer) => {
      clearTimeout(timer); const answer = given !== 'closed' && clock.left() <= 0 ? 'expired' : given; // a key pressed after the end decides nothing
      if (entry.stage === shown) { entry.stage = answer === 'expired' && (shown.kind === 'confirm' || shown.kind === 'queue-confirm') ? { kind: 'expired', of: shown } : back; changed(); }
      resolve(answer); }, shown: Stage = make(finish, clock); showQuestion(entry, shown); changed();
  }), [changed]);
  const askEffect = useCallback((entry: Entry, isOpen: () => boolean, view: EffectConfirmationView) =>
    card(entry, isOpen, (finish, clock) => ({ kind: 'confirm', waiting: { view, resolve: finish, clock } }), { kind: view.operation === 'adopt-integration' ? 'adopting' : 'working' }), [card]);
  const answer = useCallback((entry: Entry): DeliveryAnswer => {
    const isOpen = openedNow(entry, entries.current), consent = entry.consent;
    entry.consent = null;
    return consumeDeliveryConsent(consent, isOpen, view => askEffect(entry, isOpen, view));
  }, [askEffect]);
  const fail = useCallback((entry: Entry, error: unknown, read?: true) => {
    entry.stage = { kind: 'failed', error: latest.current.errorText(error), code: codeOf(error), ...read ? { read } : {} };
    if (reprepares(entry, Boolean(latest.current.port?.queue))) entry.inputRevision++; // a new question: a y meant for the step before it answers nothing
    changed();
  }, [changed]);
  // M1: an effect outcome whose screen belongs to an opening no longer shown: the outcome is already recorded on the entry; a window open in another opening
  // reads afresh from that durable record (a delivery made here is its record); a closed one does when it opens again.
  const reconcile = useCallback((entry: Entry) => {
    if (entry.delivered && !entry.target.delivered) entry.target = recordedDelivery(entry.target, entry.delivered);
    if (!entry.closed && entries.current.get(entry.target.key) === entry) load(entry); else changed();
  }, [changed, load]);
  /** The command of a card whose time ran out has ended: the card stays, and `r` may open the current one. True when that card is shown. */
  const ranOut = useCallback((entry: Entry) => { if (entry.stage.kind !== 'expired') return false; entry.stage = { ...entry.stage, over: true }; changed(); return true; }, [changed]);
  /** M1: an effect error whose screen is gone goes to the transcript (the entry reconciles). */
  const lateError = useCallback((entry: Entry, error: unknown) => { if (codeOf(error) !== 'DELIVERY_CONFIRMATION_UNANSWERED') latest.current.summary(latest.current.errorText(error), 'error'); reconcile(entry); }, [reconcile]);
  // Once the last card gives the composer back, even a refusal must not take the next keystroke.
  const sendFailed = useCallback((entry: Entry, error: string, disconnected = false) => {
    entry.closed = true; entry.settled = false; entry.stage = { kind: 'failed', error, code: null, read: true };
    // A read failure after execution still leaves a ticket to follow. Never resubmit it.
    if (entry.queueResult || disconnected) { entry.following = true; waitsSaid.current.delete(entry.target.key); }
    reportBatch(entry);
    latest.current.summary(`${humanRecordText(entry.target.title, latest.current.known)}: ${error}`, 'warning'); changed();
  }, [changed, reportBatch]);
  /** `again`: the person's own r, which may leave a stopped ticket for a new question; any other read only shows it. */
  const refreshQueue = useCallback((entry: Entry, again = false) => {
    const queue = latest.current.port?.queue;
    if (!queue || !entry.queue) return;
    const mine = ticketRead(entry, entries.current, [entry.stage.kind]); // M1: a later read, another opening, a confirmation card or another stage drops this result
    const request = entry.reading = entry.ticketRead;
    queue.inspect(entry.target.scopeId, entry.queue.commandId).then(view => {
      if (!mine()) return;
      const sent = sending(entry);
      if (again && askInstead(entry, view)) { changed(); return; }
      if (showTicket(entry, view, latest.current.labels?.queue?.missing ?? '')) summarize(entry, sent);
      else if (sent && entry.stage.kind === 'failed') { sendFailed(entry, entry.stage.error); return; }
      changed();
    }, error => {
      if (!mine()) return;
      if (sending(entry)) sendFailed(entry, latest.current.errorText(error)); else fail(entry, error, true);
    }).finally(() => { if (entry.reading === request) delete entry.reading; });
  }, [changed, fail, summarize, askInstead, sendFailed]);
  const prepareCurrent = useCallback((entry: Entry) => {
    const queue = latest.current.port?.queue, key = entry.target.key, held = openCommands.current.get(key);
    if (!queue || held?.delivery || held?.adopt) return; // DW rule 2: no ticket while a delivery or adoption of this result is held
    entry.stage = { kind: 'queue-working' }; changed(); const isOpen = openedNow(entry, entries.current);
    const refused = (error: unknown) => { holdState(entry); if (isOpen()) checkReceipt(entry, error, isOpen, () => fail(entry, error)); else lateError(entry, error); };
    // Owner 11-30: the enqueue id is held from the moment its request can leave this process (the port resolves it locally first: a refusal there sent
    // nothing) and released only by its own answer or, on its first call, the service's admission refusal. A held one repeats its own request and id.
    const id = held?.queue?.commandId ?? `terminal-queue-${randomUUID()}`;
    // DW round 8: a repeat sends only its request's own fields; a first send keeps (window-local) the preview or worker's patch the window showed.
    const evidence = entry.preview ? { preview: entry.preview } : entry.patch ? { patch: entry.patch } : {};
    queue.prepareCurrent(entry.target, id, held?.queue ? { request: { identity: held.queue.identity, target: held.queue.target, reattempt: held.queue.reattempt } }
      : { active: isOpen, ...(evidence.preview?.queueTarget ? { expected: { identity: evidence.preview.identity, target: evidence.preview.queueTarget,
        reattempt: Boolean(evidence.preview.reattempt) } } : {}), sent: request => track(key, 'queue', { ...request, commandId: id, ...evidence }), unaccepted: () => track(key, 'queue', undefined) })
      .then(view => { track(key, 'queue', undefined); holdState(entry); if (!isOpen()) { entry.queue = view; reconcile(entry); return; }
        if (inService(view)) entry.openWhenReady = { commandId: view.commandId, source: 'prepared' };
        if (showTicket(entry, view, latest.current.labels?.queue?.missing ?? '')) summarize(entry); changed(); }, refused);
  }, [changed, checkReceipt, fail, lateError, reconcile, summarize]);
  /** A no was kept: its window is over; /deliver opens the part again. */
  const endDeclined = useCallback((entry: Entry) => {
    if (entries.current.get(entry.target.key) === entry && !openCommands.current.has(entry.target.key)) { entry.closed = true; entries.current.delete(entry.target.key); order.current = order.current.filter(key => key !== entry.target.key); }
    changed();
  }, [changed]);
  /** The person's no to a part of a job with a permit: its ticket leaves the queue, so the window is over and /deliver asks afresh. False: nothing was taken out. */
  const declineTicket = useCallback(async (entry: Entry): Promise<boolean> => {
    const current = latest.current.port, words = latest.current.labels?.permit; if (!entry.asked?.permit || !current?.decline) return false;
    const answer = await current.decline(entry.target, entry.queue);
    if (answer === 'delivered' || answer === 'published') {
      const title = humanRecordText(entry.target.title, latest.current.known), locale = latest.current.labels!.locale;
      latest.current.summary(answer === 'delivered' ? t('terminal.permit.partDelivered', { title }, locale) : t('terminal.permit.published', { title }, locale));
      endDeclined(entry); return true;
    }
    if (answer === 'none' && !entry.queue) return false;
    const text = answer === 'started' ? words?.started : answer === 'dropped' ? words?.declined : words?.unqueued; if (text) latest.current.summary(fillTemplate(text, { title: humanRecordText(entry.target.title, latest.current.known) }));
    if (answer === 'started') return false;
    endDeclined(entry); return true;
  }, [endDeclined]);
  const confirmQueue = useCallback((entry: Entry) => {
    const queue = latest.current.port?.queue;
    if (!queue || entry.queue?.state !== 'awaiting-confirmation') return;
    entry.stage = { kind: 'queue-working' }; entry.ticketRead++; changed(); // M1: a pending ticket read no longer applies once the confirmation starts
    const isOpen = openedNow(entry, entries.current);
    let answer: EffectAnswer | undefined;
    const ask = async (view: Omit<QueueConsent, 'capability'>, summaries: readonly (DeliverySummary | null)[]) => {
      answer = await card(entry, isOpen, (finish, clock) => ({ kind: 'queue-confirm', view, summaries, resolve: finish, clock }), { kind: 'queue-working' }, view.expiresAt);
      if (answer === 'yes' && view.operation !== 'publish' && isOpen()) { entry.opening = 'background'; entry.stage = { kind: 'queue-working', sending: true }; changed(); }
      return answer; };
    const { commandId, target } = entry.queue, words = latest.current.labels?.queue;
    queue.confirm(entry.target.scopeId, commandId, ask).then(result => {
      // DW: the service's returned outcome is recorded before any later read can fail: each ticket with its own id, publication, state and reason, after every
      // earlier confirmation's (a settled ticket no longer waits; an unknown one is reconciled by the service).
      const item = result.items.find(one => one.commandId === commandId);
      if (!entry.queueResult && result.items.length === 1 && item?.state === 'settled' && item.published && item.reason === 'QUEUE_RECOVERY_REQUIRED') entry.recoveryReported = true;
      if (item && words) { entry.queueResult = [entry.queueResult, words.result(result, { title: humanRecordText(entry.target.title, latest.current.known), target: target.id })].filter(Boolean).join('\n'); entry.settled ||= item.state === 'settled'; }
      if (entry.queueResult && item?.state === 'settled' && result.settledPrefix === result.items.length && result.items.every(one => one.state === 'settled' && one.published && !one.reason)) {
        finished(entry, result.items.length === 1 ? entry.queueResult : t('queue.window.batchDelivered', { count: result.items.length }, latest.current.labels!.locale)); return;
      }
      if (isOpen()) refreshQueue(entry); else reconcile(entry); }, async error => { if (answer === 'no' && await declineTicket(entry).catch(() => false)) return;
      // Only the service's own word says that the no was recorded. Without a permit the no leaves the ticket as it is, but it may have stopped while the card was open.
      const kept = latest.current.labels?.permit?.noRecorded;
      if (kept && !entry.asked?.permit && codeOf(error) === 'DELIVERY_CONFIRMATION_DECLINED') {
        endDeclined(entry); const left = await leftTicket({ inspect: (...of) => queue.inspect(...of) }, entry.target.scopeId, commandId);
        latest.current.summary(typeof left === 'object' ? `${kept.ended}\n${words?.status(left) ?? ''}` : left === 'unread' ? kept.unread : kept.waits); return; }
      // No answer: nothing was sent. A card that ran out stays readable; a closed one gives way to its ticket as the service reads it now.
      if (answer === 'expired' || answer === 'closed') { if (!isOpen()) reconcile(entry); else if (!ranOut(entry)) refreshQueue(entry); return; }
      // The refusal does not say why (the branch, the ticket, the queue's order or the policy), so the text does not either.
      const said = latest.current.labels?.permit, stale = QUEUE_CARD_OLD.has(codeOf(error) ?? '') && said?.stale ? [...answer === 'yes' && said.yesLost ? [said.yesLost] : [], said.stale].join(' ') : undefined;
      if (isOpen() && stale && answer !== 'no' && entry.queue && codeOf(error) !== 'DELIVERY_CONFIRMATION_DECLINED') {
        if (sending(entry)) entry.opening = 'deferred';
        const previous = entry.queue;
        delete entry.queue; delete entry.queueSummary; delete entry.held; entry.askedUsed = true; entry.reselect = true;
        load(entry, 'person', { previous, yes: answer === 'yes', retry: 0 }); changed(); return;
      }
      if (isOpen() && sending(entry)) {
        const labels = latest.current.labels!;
        const disconnected = ['LOCAL_RUNTIME_UNAVAILABLE', 'LOCAL_RUNTIME_TRANSPORT', 'RUNTIME_SERVICE_TRANSPORT'].includes(codeOf(error) ?? '');
        sendFailed(entry, stale ? t('queue.window.changed', {}, labels.locale) : latest.current.errorText(error), disconnected); return;
      }
      if (isOpen() && stale) { entry.stage = { kind: 'failed', error: stale, code: codeOf(error), stale: true }; changed(); } else if (isOpen()) fail(entry, error); else lateError(entry, error); });
  }, [card, changed, declineTicket, endDeclined, fail, finished, lateError, load, ranOut, reconcile, refreshQueue, sendFailed]);
  /** A delivery's definite outcome (its own result, a receipt read meanwhile or its durable record): recorded and its durable line written whatever the
   * window shows. The adoption question checks the person again (the adoption port keeps its own effect-time check); a refusal keeps the delivery shown. */
  const settleDelivery = useCallback((entry: Entry, preview: Pick<DeliveryPreview, 'workingTree' | 'adoptionTargets' | 'permissionTarget'>, outcome: DeliveryOutcome, isOpen: () => boolean) => {
    const current = latest.current.port!, words = latest.current.labels!;
    track(entry.target.key, 'delivery', undefined); holdState(entry); entry.consent = null;
    entry.delivered = Object.freeze({ ...outcome, application: preview.workingTree ? 'working-tree' as const : 'reference-only' as const });
    if (!isOpen()) reconcile(entry);
    else if (!preview.workingTree && (preview.adoptionTargets.length || preview.permissionTarget)) current.assertAvailable().then(() => { if (isOpen()) { showQuestion(entry, { kind: 'delivered' }); changed(); } else reconcile(entry); },
      error => { if (isOpen()) { entry.settled = true; fail(entry, error); } else reconcile(entry); });
    else { entry.stage = { kind: 'done' }; entry.settled = true; }
    const title = projectWorkTitle(entry.target.title, latest.current.known).label;
    latest.current.summary(fillTemplate(preview.workingTree ? words.summaryWritten : words.summaryDelivered, { title, commit: outcome.commit.slice(0, 12), ref: outcome.ref,
      command: outcome.commandId }) + (outcome.setAside?.length ? `\n${fillTemplate(words.setAside, { files: outcome.setAside.join(', ') })}` : ''), 'info', title);
    changed();
  }, [changed, fail, reconcile]);
  const recover = async (entry: Entry, drop = false) => {
    const { port, labels } = latest.current, request = entry.target.recovery;
    if (!port?.reconcile || !labels || !request || typeof request === 'string') return;
    const isOpen = openedNow(entry, entries.current);
    entry.stage = { kind: 'recovery', checking: true }; changed();
    try {
      const outcome = await port.reconcile(request);
      if (outcome.state === 'completed') {
        settleDelivery(entry, { adoptionTargets: [], ...(outcome.application === 'working-tree' ? { workingTree: true } : {}) }, outcome, isOpen);
        return;
      }
      if (outcome.state === 'unpublished' || outcome.state === 'remaining') {
        if (!isOpen() || latest.current.port !== port) return;
        if (drop || outcome.state === 'remaining') {
          const { recovery: retry, ...target } = entry.target;
          if (retry !== request) return;
          entry.target = { ...target, retry, candidateCommandId: outcome.candidateCommandId };
          load(entry);
        } else showQuestion(entry, { kind: 'recovery', drop: true, reason: fillTemplate(labels.recovery.unpublished, { command: request.commandId }) });
        changed(); return;
      }
      const { expected, publisherBusy } = outcome.state === 'unknown' ? outcome : {};
      const message = publisherBusy ? labels.recovery.publisherBusy : labels.recovery[outcome.state];
      const reason = expected ? message + '\n' + fillTemplate(labels.recovery.reference, { scope: request.scopeId, run: request.runId,
        repo: expected.repo, ref: expected.ref, commit: expected.commit }) : message;
      entry.stage = { kind: 'recovery', reason };
    } catch (error) {
      entry.stage = { kind: 'recovery', reason: latest.current.errorText(error) };
    }
    changed();
  };
  const deliver = useCallback(async (entry: Entry) => {
    const current = latest.current.port, words = latest.current.labels!, key = entry.target.key, held = openCommands.current.get(key)?.delivery;
    // DW: only from the ready step; a held delivery is sent with the preview it was sent with (the one shown). A definite delivery on the entry closes the send.
    const preview = held?.preview ?? entry.preview;
    if (!current || !preview || entry.delivered || entry.stage.kind !== 'ready' || !held && openCommands.current.has(key)) return;
    if (!held && preview.queueTarget && current.queue) { prepareCurrent(entry); return; }
    const isOpen = openedNow(entry, entries.current);
    delete entry.heldRead;
    entry.stage = { kind: 'working' }; changed();
    if (!held && current.checkFresh) {
      try { await current.checkFresh(preview); }
      catch (error) { if (isOpen()) fail(entry, error); return; }
      if (!isOpen()) return;
    }
    const ids = { candidate: held?.candidate ?? preview.target.candidateCommandId ?? `terminal-candidate-${randomUUID()}`, delivery: held?.delivery ?? preview.target.retry?.commandId ?? `terminal-delivery-${randomUUID()}` }, shown = held?.card;
    const permission = words.permissionCard ? (path: string, before: string, after: string, command: string) =>
      card(entry, isOpen, (finish, clock) => ({ kind: 'permission', card: words.permissionCard!(path, before, after, command), resolve: finish, clock }), { kind: 'working' }).then(said => said === 'yes') : undefined;
    // M1: the command is held until its outcome is known; its ids are reused by every repeat. DW: a repeat names its prepared candidate, so the port asks the
    // engine (which reads the command's durable record first) without a new candidate check.
    const binding = held ?? { ...ids, preview }; track(key, 'delivery', binding);
    const sent = held ? Object.freeze({ ...preview, target: Object.freeze({ ...preview.target, candidateCommandId: preview.target.candidateCommandId ?? ids.candidate }) }) : preview;
    let accepted: EffectConfirmationView | undefined;
    const expires = entry.readyUntil ?? Infinity;
    submitDelivery(current, sent, ids, { active: isOpen, fresh: () => performance.now() < expires, ask: view => askEffect(entry, isOpen, view), permission,
      ...(shown ? { shown } : {}), answered: view => { accepted = view; } }).then(outcome => settleDelivery(entry, preview, outcome, isOpen), error => {
      entry.consent = null;
      // Owner 11-30 (b): a first call whose card was never answered yes claimed nothing (delivery.ts claims after the confirmed card); anything else stays held,
      // keeping the definite card this call answered yes (the plan the engine may have claimed; a call with no yes keeps the earlier one).
      const yes = accepted;
      if (!held && !yes) track(key, 'delivery', undefined);
      else if (yes) track(key, 'delivery', { ...binding, card: Object.freeze({ resource: yes.resource, from: yes.from, to: yes.to, files: yes.changes !== undefined, ...(yes.carries ? { carries: yes.carries } : {}) }) });
      holdState(entry); if (!isOpen()) lateError(entry, error); else if (!ranOut(entry)) fail(entry, error);
    });
  }, [askEffect, card, changed, fail, lateError, prepareCurrent, ranOut, settleDelivery]);
  // Y1: the candidates of the configured verification kind, read again on `r`; a failed read is the step's status (nothing is chosen for the person).
  const readVerification = useCallback((entry: Entry) => {
    const current = latest.current.port, preview = entry.preview; if (!current || !preview || !entry.delivered) return;
    const previous = entry.verify?.runs, selected = entry.verify?.selected ?? 0;
    // Only a Run recorded for this delivery is selected for the person; with none, the person chooses (an unrelated older Run is never preset).
    const verify: Verify = { runs: null, selected: 0, status: previous ? '' : entry.verify?.status ?? '' }, isOpen = openedNow(entry, entries.current); entry.verify = verify; changed();
    current.verificationRuns(preview, entry.delivered.commandId).then(({ kind, runs, capped, templateInput, preferred }) => { if (entry.verify === verify && isOpen()) { verify.runs = runs; verify.selected = runs.length ? runs.findIndex(run => run.runId === preferred) : 0; verify.kind = kind; verify.templateInput = templateInput;
      if (capped === undefined) delete verify.capped; else verify.capped = capped;
      if (!previous || runs.length !== previous.length || runs.some((run, index) => run.runId !== previous[index]!.runId || run.taskId !== previous[index]!.taskId)) entry.inputRevision++;
      else verify.selected = selected;
      changed(); } }, error => { if (entry.verify === verify && isOpen()) { verify.runs = []; verify.unread = true; verify.status = latest.current.errorText(error);
        if (!previous || previous.length) entry.inputRevision++; changed(); } });
  }, [changed]);
  const allowTarget = async (entry: Entry, ref: string) => {
    const allow = latest.current.port?.allowTarget, isOpen = openedNow(entry, entries.current);
    if (!allow) return;
    const previous = entry.stage;
    delete entry.permissionNotice;
    showQuestion(entry, { kind: 'loading' }); changed();
    try {
      const outcome = await requestTargetPermission(allow, ref, entry.target.scopeId, latest.current.labels!.locale,
        request => card(entry, isOpen, (resolve, clock) => ({ kind: 'permission', card: request, resolve, clock }), { kind: 'loading' }).then(said => said === 'yes'), entry.delivered?.ref);
      latest.current.summary(outcome.note);
      if (!outcome.allowed && isOpen()) {
        entry.permissionNotice = outcome.note;
        showQuestion(entry, previous); changed();
      } else reconcile(entry);
    } catch (error) { if (isOpen()) fail(entry, error); else lateError(entry, error); }
  };
  const adopt = useCallback((entry: Entry, chosenRun?: string) => {
    const current = latest.current.port, words = latest.current.labels!, key = entry.target.key, pending = openCommands.current.get(key);
    // M1/DW: a held adoption is repeated exactly as it was first sent (its preview, delivery, branch, verification and command id), only from its own step,
    // which shows that branch and commit; a changed preview never changes it. No other adoption of this result starts meanwhile.
    const targetRef = entry.preview?.adoptionTargets[entry.selected], fresh = !pending && entry.preview && entry.delivered && targetRef !== undefined && ['delivered', 'verify'].includes(entry.stage.kind)
      ? { commandId: `terminal-adopt-${randomUUID()}`, preview: entry.preview, delivered: entry.delivered, targetRef, verificationRunId: chosenRun } : undefined;
    const send = pending?.adopt && entry.stage.kind === 'delivered' ? pending.adopt : fresh;
    if (!current || !send) return;
    const { commandId, preview, delivered } = send;
    entry.consent = { operation: 'adopt-integration', scopeId: preview.identity.scopeId, runId: preview.identity.runId, taskId: preview.identity.taskId, commandId, resource: send.targetRef, to: delivered.commit };
    delete entry.heldRead; entry.stage = { kind: 'adopting' }; changed(); const isOpen = openedNow(entry, entries.current);
    track(key, 'adopt', send);
    const asked = answered(answer(entry));
    // DW: a first send keeps the verification kind the port sent; a repeat sends that kind unchanged (the engine compares it with the recorded command; with
    // no record yet it checks the kind against today's policy).
    current.adopt(preview, delivered, send.targetRef, commandId, asked.answer, send.verificationRunId,
      fresh ? { ...(chosenRun !== undefined && entry.verify?.kind ? { kind: entry.verify.kind } : {}), sent: verificationKind => track(key, 'adopt', { ...fresh, verificationKind }) }
        : { kind: pending?.adopt?.verificationKind }).then(outcome => {
      // M1: the adoption is the durable final state of this result: any opening shows it done (nothing is left to read or ask).
      track(key, 'adopt', undefined); holdState(entry); entry.adopted = outcome; entry.consent = null; entry.stage = { kind: 'done' }; entry.settled = true;
      // The adoption and delivery command ids are what `deckent task integration-rollback` and `integration-adopt` name (BETA-BELGE rollback gap).
      latest.current.summary(fillTemplate(words.summaryAdopted, { target: outcome.targetRef, from: outcome.fromCommit.slice(0, 12), to: outcome.toCommit.slice(0, 12),
        verification: outcome.verifiedBy ? fillTemplate(words.verifiedBy, { run: outcome.verifiedBy }) : words.notVerified, command: outcome.commandId, delivery: delivered.commandId }));
      changed();
    }, error => {
      entry.consent = null;
      // Owner 11-30 (b): a first call whose card was never answered yes claimed nothing (adoption.ts claims after the confirmed card); anything else stays held.
      if (fresh && !asked.said.yes) track(key, 'adopt', undefined);
      holdState(entry);
      if (!isOpen()) { lateError(entry, error); return; }
      if (ranOut(entry)) return;
      // A verification refusal of a command that claimed nothing returns to the choice (its retry is a new adoption command).
      if (!entry.uncertain && preview.verification && VERIFY_RETRY.has(codeOf(error) ?? '')) {
        showQuestion(entry, { kind: 'verify' });
        entry.verify = { ...entry.verify, runs: entry.verify?.runs ?? null, selected: entry.verify?.selected ?? 0,
          status: latest.current.errorText(error), mismatch: codeOf(error) === 'ADOPTION_VERIFICATION_MISMATCH' };
        if (entry.verify.runs === null) readVerification(entry); else changed();
        return;
      }
      if (!entry.uncertain) entry.settled = true; fail(entry, error);
    });
  }, [answer, changed, fail, lateError, ranOut, readVerification]);
  /** r only reads. A separate d requests a second check of the same local command in this opening. */
  const readHeld = useCallback((entry: Entry, drop = false) => {
    const key = entry.target.key, held = openCommands.current.get(key), now = heldOf(held), port = latest.current.port, words = latest.current.labels!, back = entry.stage;
    if (!held || !now || !port) return;
    const id = now.id, unknown = fillTemplate(words.recordUnknown, { command: id });
    delete entry.heldRead;
    const reading = { kind: 'loading', record: id } as const;
    entry.stage = reading; changed(); const isOpen = openedNow(entry, entries.current);
    // A read applies only while the same command is still held and nothing else took the window (a definite result always wins); it is kept with that command.
    const current = () => isOpen() && entry.stage === reading && openCommands.current.get(key) === held;
    const show = (text: string, state?: 'drop' | 'known') => {
      if (!current()) return;
      entry.heldRead = { kind: now.kind, commandId: id, text, ...(state === 'drop' ? { drop: true } : {}), ...(state ? { known: true } : {}) };
      entry.stage = back;
      if (state === 'drop') entry.inputRevision++;
      changed();
    };
    // DW round 5: a failed or absent reader observed nothing about the record: it says so, never "the record does not list it".
    const request = held.queue, unread = () => show(fillTemplate(words.recordUnread, { command: id }));
    // DW: the ticket view does not show the re-attempt intent, so a ticket matching every shown field is named by those fields and its result stays not known.
    if (request) { if (!port.queue) { unread(); return; }
      port.queue.inspect(entry.target.scopeId, id).then(view => show(view && ticketOf(view, id, request)
        ? fillTemplate(words.queueListed, { command: id, attempt: `${request.identity.attemptId}#${request.identity.generation}`, target: request.target }) : `${unknown} ${words.queueUncertain}`), unread); return; }
    const kind = held.delivery ? 'delivery' : 'adoption', identity = (held.delivery ?? held.adopt)!.preview.identity;
    // DW round 5: a delivery into the files (its pinned mode) is recorded as written there: its record's ref names deckent's private journal, not a Git reference.
    const files = held.delivery?.preview.workingTree === true;
    if (port.status) {
      const send = held.adopt, delivery = held.delivery;
      const command = delivery ? { schemaVersion: 1 as const, identity, commandId: id, integrationCommandId: delivery.candidate }
        : { schemaVersion: 2 as const, identity, commandId: id, deliveryCommandId: send!.delivered.commandId, targetRef: send!.targetRef,
          ...(send!.verificationRunId && send!.verificationKind ? { verificationRunId: send!.verificationRunId, verificationKind: send!.verificationKind } : {}) };
      if (send?.verificationRunId !== undefined && !send.verificationKind) { unread(); return; }
      const status = port.status;
      const inspect = async () => {
        if (drop) await port.assertAvailable();
        if (!current()) return;
        const result = await status((delivery ?? send)!.preview, command);
        if (!current()) return;
        if (result.state === 'completed') return show(fillTemplate(files ? words.recordWritten : delivery ? words.recordDelivered : words.recordAdopted,
          { command: id, ref: result.ref, commit: result.commit.slice(0, 12) }), 'known');
        if (result.state !== 'absent') return show(fillTemplate(result.state === 'started' ? words.recordStarted : words.recordUnapplied, { command: id }), 'known');
        if (back.kind === 'failed' && back.code === 'DELIVERY_INTERACTIVE_REQUIRED') return show(unknown);
        if (!drop) {
          await port.assertAvailable();
          return show(fillTemplate(words.recordAbsent, { command: id }), 'drop');
        }
        if (order.current[0] !== key || latest.current.port !== port) return unread();
        openCommands.current.delete(key); holdState(entry);
        entry.target = delivery ? { ...delivery.preview.target, candidateCommandId: delivery.candidate } : { ...send!.preview.target, delivered: send!.delivered };
        entry.verify = null;
        latest.current.summary(fillTemplate(words.dropped, { command: id }));
        load(entry); changed();
      };
      void inspect().catch(unread);
      return;
    }
    if (!port.record) { unread(); return; }
    port.record(identity, kind, id).then(record => show(record ? fillTemplate(files ? words.recordWritten : kind === 'delivery' ? words.recordDelivered : words.recordAdopted,
      { command: id, ref: record.ref, commit: record.commit.slice(0, 12) }) : unknown), unread);
  }, [changed, load]);
  /** A window left on a waiting ticket says how that part stands, only from a read made now. */
  const leave = useCallback((entry: Entry, view: TargetQueueView) => {
    const { target } = entry, words = latest.current.labels!, queue = latest.current.port?.queue; if (!queue || !words.permit?.left) return;
    void leftTicket(queue, target.scopeId, view.commandId).then(state => {
      if (typeof state === 'object') { latest.current.summary(`${fillTemplate(words.summaryTicket, { title: humanRecordText(target.title, latest.current.known) })}\n${words.queue?.status(state) ?? ''}`); return; }
      if (state !== 'unread' && entry.closed) waitsSaid.current.set(target.key, view.commandId);
      const params = { title: humanRecordText(target.title, latest.current.known), run: jobNumber(target.runId) };
      latest.current.summary(state === 'unread' ? words.permit!.left!(target, state) : state === 'holds'
        ? t('terminal.permit.noticeHolds', params, words.locale) : t('terminal.permit.notice', params, words.locale));
    });
  }, [jobNumber]);
  /** `no`: the person's explicit n. Every other way to leave a card is no answer. */
  const close = useCallback((entry: Entry, no = false) => {
    const words = latest.current.labels!;
    if (entry.stage.kind === 'recovery' && entry.stage.checking) return;
    if (entry.stage.kind === 'working' || entry.stage.kind === 'adopting' || entry.stage.kind === 'queue-working') return;
    if (entry.stage.kind === 'queue-confirm' || entry.stage.kind === 'permission') { entry.stage.resolve(no ? 'no' : 'closed'); return; }
    if (entry.stage.kind === 'confirm') { entry.stage.waiting.resolve(no ? 'no' : 'closed'); return; }
    // M1: a set-aside view ends without a line (its set-aside line is in the transcript) and leaves the windows; /deliver lists it as set aside.
    if (entry.aside !== undefined) { entry.closed = true; if (entries.current.get(entry.target.key) === entry) entries.current.delete(entry.target.key);
      order.current = order.current.filter(key => key !== entry.target.key); changed(); return; }
    if (no && latest.current.port && queueQuestion(entry, Boolean(latest.current.port.queue))) {
      const shown = entry.stage.kind === 'queue' ? entry.queue : entry.preview ?? (entry.patch && entry.asked ? askedCard(entry.patch, entry.asked) : undefined);
      entry.stage = { kind: 'queue-working' }; entry.ticketRead++; changed();
      const title = humanRecordText(entry.target.title, latest.current.known);
      const reply = shown && latest.current.port.decline?.(entry.target, shown);
      void Promise.resolve(reply).catch(() => undefined).then(result => {
        endDeclined(entry);
        if (!result) latest.current.summary(t('terminal.delivery.noFailed', { title }, words.locale), 'error');
        else latest.current.summary(result === 'delivered' ? t('terminal.permit.partDelivered', { title }, words.locale)
          : result === 'published' ? t('terminal.permit.published', { title }, words.locale)
          : result === 'started' ? t('terminal.permit.started', { title }, words.locale)
          : result === 'dropped' ? t('terminal.permit.declined', { title }, words.locale)
          : entry.queue && entry.asked?.permit ? t('terminal.permit.unqueued', { title }, words.locale) : t('terminal.delivery.noSaved', { title }, words.locale));
      });
      return;
    }
    // A no to a part of a job with a permit: its waiting ticket leaves the queue (a ticket the service made after this preview too).
    if (no && cardStands(entry) && !entry.preview?.queueTarget && entry.stage.kind === 'ready') {
      void declineTicket(entry).catch(error => latest.current.summary(latest.current.errorText(error), 'error'));
    }
    // The one transcript line of a window that ends without a new result: left waiting, or why it was not done (a success already wrote its line).
    const title = humanRecordText(entry.target.title, latest.current.known), stage = entry.stage;
    // M1: an already-delivered target is named from its durable record even when the window closes before it is shown, by the receipt's mode: its
    // files, its ref, or (an older receipt without its mode) its delivery command. A shown delivery here is a ref delivery (a files one ends done).
    const record = entry.delivered ?? entry.target.delivered, mode = record?.application ?? (entry.delivered ? 'reference-only' : undefined);
    const kept = record && mode !== 'reference-only' ? fillTemplate(mode === 'working-tree' ? words.summaryWritten : words.summaryRecorded, { title, command: record.commandId }) : undefined;
    if (stage.kind === 'recovery') latest.current.summary(stage.drop && stage.reason ? stage.reason : fillTemplate(words.recovery.title, { title }), 'warning');
    else if (entry.heldRead?.known && entry.uncertain) latest.current.summary(`${entry.heldRead.text} ${words.outcomeReopen}`);
    else if (entry.uncertain) latest.current.summary(`${fillTemplate(words.outcomeUnknown, { title, command: entry.uncertain })} ${words.outcomeReopen}`, 'warning');
    // DW rule 4: a ticket that exists keeps its known outcome when a later read fails: its returned result, else (round 6) its state and next action as last
    // read, never "left waiting" or "not done". A ticket read in this step says the same, unless it settled (its status card showed that outcome).
    else if (stage.kind === 'failed' && stage.stale) latest.current.summary(`${title}: ${stage.error}`, 'warning');
    else if (entry.queue?.state === 'awaiting-confirmation' && !entry.queueResult && !no && (stage.kind === 'queue' || stage.kind === 'expired') && words.permit?.left) leave(entry, entry.queue);
    else if (entry.queue) { if (stage.kind === 'failed' && entry.queueResult) latest.current.summary(entry.queueResult, entry.settled ? 'info' : 'warning');
      // B22-8: a window closed from its status step also writes the outcomes the confirmation returned.
      else if (stage.kind === 'failed' || !entry.settled || entry.queueResult) latest.current.summary([...stage.kind === 'failed' || !entry.settled
        ? [`${fillTemplate(words.summaryTicket, { title })}\n${words.queue?.status(entry.queue) ?? ''}`] : [], ...entry.queueResult ? [entry.queueResult] : []].join('\n'),
        entry.settled ? 'info' : 'warning'); }
    else if (stage.kind === 'failed') latest.current.summary(kept ?? (record ? fillTemplate(words.summaryAdoptFailed, { ref: record.ref, reason: stage.error.split('\n')[0] ?? '' })
      : fillTemplate(words.summaryFailed, { title, reason: stage.error.split('\n')[0] ?? '' })), 'error');
    else if ((stage.kind === 'delivered' || stage.kind === 'expired') && entry.delivered) latest.current.summary(fillTemplate(words.summaryNotAdopted, { ref: entry.delivered.ref }));
    else if (!entry.delivered) latest.current.summary(kept ?? (record ? fillTemplate(words.summaryNotAdopted, { ref: record.ref }) : fillTemplate(words.summaryLeft, { title })));
    // DW: a result whose command is held is never dropped: it stays listed and /deliver opens it again.
    const held = openCommands.current.has(entry.target.key);
    if ((stage.kind === 'delivered' || stage.kind === 'expired' && entry.delivered) && !held) entry.settled = true;
    entry.closed = true; delete entry.openWhenReady; waitsSaid.current.delete(entry.target.key);
    if (entry.retryDepth && entry.queue?.state === 'awaiting-confirmation' && !no && !held) {
      entry.following = true; waitsSaid.current.set(entry.target.key, entry.queue.commandId);
    }
    if (entry.settled && !held) { entries.current.delete(entry.target.key); deliveredKeys.current.add(entry.target.key); }
    order.current = order.current.filter(key => key !== entry.target.key);
    changed();
  }, [changed, declineTicket, endDeclined, leave]);

  const visible = order.current.map(key => entries.current.get(key)).find((entry): entry is Entry => Boolean(entry && !entry.closed && !sending(entry))) ?? null;
  const ticking = visible ? clockOf(visible.stage) : undefined; useEffect(() => { if (!ticking) return; const beat = setInterval(changed, WINDOW.countdownMs); return () => clearInterval(beat); }, [ticking, changed]);
  // One part at a time. Reopening its card or starting another read invalidates the response.
  const { followMs } = input, following = [...entries.current.values()].some(entry => entry.following);
  useEffect(() => {
    if (!following || !followMs) return;
    let busy = false, stopped = false, cursor = 0;
    const timer = setInterval(() => {
      if (busy) return;
      const waiting = [...entries.current.values()].filter(entry => entry.following);
      if (!waiting.length) return;
      const entry = waiting[cursor++ % waiting.length], queue = latest.current.port?.queue, labels = latest.current.labels;
      if (!entry?.queue || !queue || !labels?.queue) return;
      const words = labels.queue;
      const before = entry.queue, key = entry.target.key, request = ++entry.ticketRead;
      const active = () => !stopped && entry.following && entries.current.get(key) === entry && request === entry.ticketRead;
      busy = true;
      const current = async () => {
        // Run records are in submission order. A stopped ticket may have a successor for the same part.
        const { ledger } = latest.current, { scopeId, runId, taskId } = entry.target;
        // One hop per beat. Never infer a retry from another job's title or from its position in a list.
        const retry = before.reattempt;
        if (retry?.state === 'enqueued') {
          if (!retry.runId || !retry.commandId || retry.runId === runId || retry.commandId === before.commandId
            || (entry.retryDepth ?? 0) >= WINDOW.maxRetryHops) return 'invalid';
          const expected = deliveryTargetKey({ scopeId, runId: retry.runId, taskId });
          if (replaced.current.has(expected)) return 'invalid';
          const ticket = await queue.inspect(scopeId, retry.commandId);
          return ticket && ticket.commandId === retry.commandId && ticket.operation === 'delivery' && deliveryTargetKey(ticket.identity) === expected
            && ticket.target.kind === before.target.kind && ticket.target.id === before.target.id ? ticket : 'invalid';
        }
        const run = ledger?.scopeId === scopeId ? await ledger.inspectRun(runId).catch(() => null) : null;
        if (!active()) return null;
        const records = run?.scopeId === scopeId && run.runId === runId && !run.targetQueue?.truncated ? run.targetQueue?.records : undefined;
        let next: TargetQueueView | undefined;
        for (const row of records ?? []) if (row.operation === 'delivery' && deliveryTargetKey(row.identity) === key) next = row;
        if (next && next.commandId !== before.commandId && (next.responsibility === 'human' || words.delivered(next))) return next;
        // Only the service knows the live retry and requeue bounds.
        const id = next?.commandId ?? before.commandId, view = await queue.inspect(scopeId, id);
        return view && view.commandId === id && view.operation === 'delivery' && deliveryTargetKey(view.identity) === key ? view : null;
      };
      current().then(view => {
        if (!active() || !view) return;
        if (view === 'invalid') { stopRetry(entry, 'invalid'); return; }
        let part = entry;
        if (view.identity.runId !== entry.target.runId) {
          const { scopeId, runId, taskId, attemptId } = view.identity, nextKey = deliveryTargetKey(view.identity);
          replaced.current.add(key); entries.current.delete(key); order.current = order.current.filter(id => id !== key);
          seen.current.add(nextKey); jobs.current.add(runId);
          // Never transfer a preview, permission, answer or held command across jobs.
          if (entries.current.has(nextKey) || deliveredKeys.current.has(nextKey) || openCommands.current.has(nextKey)) { changed(); return; }
          part = newEntry({ key: nextKey, scopeId, runId, taskId, attemptId, title: entry.target.title }, 'background');
          part.retryDepth = (entry.retryDepth ?? 0) + 1; part.closed = true; part.following = true;
          if (entry.openWhenReady?.commandId === before.commandId) part.openWhenReady = { ...entry.openWhenReady, commandId: view.commandId };
          part.stage = { kind: 'queue' }; entries.current.set(nextKey, part);
        }
        part.queue = view;
        const stop = retryStop(view);
        if (stop) { stopRetry(part, stop); return; }
        const title = humanRecordText(part.target.title, latest.current.known);
        if (inService(view)) {
          if (view.reattempt?.state === 'running' && !before.reattempt) latest.current.summary(words.notice(view, title));
          if (before.state === 'awaiting-confirmation') { waitsSaid.current.delete(key); changed(); }
          return;
        }
        const approval = view.state === 'awaiting-confirmation';
        const resume = approval && part.openWhenReady?.commandId === view.commandId && part.openWhenReady.source;
        delete part.openWhenReady;
        if (part.retryDepth && approval && !resume) {
          if (before.commandId === view.commandId && before.state === view.state && waitsSaid.current.get(key) === view.commandId) return;
        } else delete part.following;
        part.settled = false;
        if (words.delivered(view)) { finished(part, words.notice(view, title)); return; }
        if (!approval || permitWaits(part.target, view.commandId)) latest.current.summary(approval && part.retryDepth
          ? t('queue.window.retryApproval', { title, run: jobNumber(part.target.runId) }, labels.locale) : words.notice(view, title));
        if (resume) openRef.current(part.target, resume);
        changed();
      }, () => undefined).finally(() => { busy = false; });
    }, followMs);
    return () => { stopped = true; clearInterval(timer); };
  }, [following, followMs, finished, jobNumber, permitWaits, stopRetry, changed]);
  const choice = visible?.stage.kind === 'delivered' || visible?.stage.kind === 'verify';
  const reprepare = visible !== null && reprepares(visible, Boolean(port?.queue));
  const recordNo = visible && visible.diffScroll == null && queueQuestion(visible, Boolean(port?.queue));
  const review = visible && (visible.diffScroll === null || visible.diffScroll === undefined) && (reprepare || ['ready', 'permission', 'confirm', 'queue-confirm'].includes(visible.stage.kind));
  // Only a question that nobody has answered yet may be replaced by "too short, it keeps waiting": every other step (running, failed, held, done) tells what happened.
  const waiting = (choice || review) && !visible?.uncertain;
  const runs = visible?.verify?.runs, selection = visible?.verify?.selected, branch = visible?.selected, question = visible?.stage;
  const verification = visible?.verify, refusal = verification?.status, kind = verification?.kind;
  // The entry can mutate between reading a key and rendering its successor.
  const preview = visible?.preview, patch = visible?.patch, delivered = visible?.delivered, sent = visible?.sent, heldRead = visible?.heldRead, file = visible?.fileSel;
  const sameQuestion = useCallback(() => visible?.stage === question && branch === visible?.selected && verification === visible?.verify
    && runs === verification?.runs && selection === verification?.selected && refusal === verification?.status && kind === verification?.kind
    && preview === visible?.preview && patch === visible?.patch && delivered === visible?.delivered && sent === visible?.sent && heldRead === visible?.heldRead && file === visible?.fileSel,
  [visible, question, branch, verification, runs, selection, refusal, kind, preview, patch, delivered, sent, heldRead, file]);
  const focused = useRef(false);
  // Cover a passive offer without closing it until the person answers.
  const orderReady = () => !visible || !focused.current && !visible.chosen && visible.diffScroll == null
    && !visible.settingAside && !visible.uncertain && !openCommands.current.has(visible.target.key)
    && ['ready', 'loading', 'queue', 'expired', 'failed', 'done'].includes(visible.stage.kind);
  const element = visible && labels ? <WindowOpeningContext.Provider value={visible.opening === 'deferred' ? 'background' : visible.opening}>
    {/* DW round 6: a held result's title says what its hold proves (its outcome is not known yet), with the task's own title. */}
    <Window onUnseenDismiss={() => close(visible)} letterKeys={visible.diffScroll == null ? 'ynprdx' : ''} onFocusChange={value => { focused.current = value; }} key={`${visible.target.key}:${visible.mounts}`} title={[span(fillTemplate(labels.title, { title: projectWorkTitle(visible.uncertain && !visible.heldRead?.known
      ? fillTemplate(labels.heldTitle, { title: visible.target.title }) : visible.target.title, input.known).label }))]}
      body={deliveryLines(visible, labels, input.known, Boolean(port?.queue)).map((row, index) => index === 0 && ticking ? { ...row, onDrawn: ticking.start } : row)} hints={withDismiss(visible, labels, hintsOf(visible, labels, Boolean(port?.queue)), Boolean(port?.dismiss))} position={input.position}
      // B5 F10: once the card's own pane is the delivery result (stage `done`), it is read-only: input stays in the composer, Ctrl+O reads it.
      yesNoAvailable={!visible.settingAside && (question?.kind !== 'queue' || visible.queue?.state === 'awaiting-confirmation')
        && (question?.kind !== 'verify' || Boolean(preview && verification && verifyOptions(preview, verification)[verification.selected] !== undefined))}
      decision={visible.stage.kind !== 'done'} readOnly={visible.stage.kind === 'done'}
      nonCommit={(text, key) => key.return || text.toLowerCase() === 'n' || text === 'p' || text === 'r' && (reprepare || visible.stage.kind === 'verify' || visible.stage.kind === 'expired')}
      // The steps where y acts; the diff page and a delivery that still needs its permission take none.
      answers={(visible.diffScroll === null || visible.diffScroll === undefined) && (reprepare || ['ready', 'permission', 'confirm', 'queue-confirm', 'queue', 'delivered', 'verify'].includes(visible.stage.kind))
        && !(permissionFor(visible) && !visible.preview?.workingTree) ? (text, key) => decisionKey(text, key) === 'yes' || Boolean(recordNo && !key.ctrl && !key.meta && text.toLowerCase() === 'n') : null}
      consent={choice || review ? { subject: sameQuestion, resize: labels.resize } : undefined} cramped={waiting ? visible.delivered ? labels.crampedDelivered : labels.cramped : null}
      briefHints={waiting && !(permissionFor(visible) && !visible.preview?.workingTree) ? choice ? labels.briefChoice : labels.brief : undefined}
      inputRevision={visible.inputRevision}
      scrollHint={permissionFor(visible) && !visible.preview?.workingTree || visible.diffScroll != null
        ? t('onboarding.session.scroll', {}, labels.locale) : choice ? labels.choiceScroll : review || visible.stage.kind === 'expired' ? labels.reviewScroll : undefined}
      onInput={(text, key, meta) => {
        // One key rule with the decision cards: only a single typed y says yes; Ctrl/Alt+y, pasted or coalesced keys leave it waiting.
        const stage = visible.stage, decision = decisionKey(text, key);
        // On a delivery only a typed n on a card that is on the screen is a No; Enter, Esc and Ctrl+C leave the card without an answer.
        const said = decision === 'no' && !(!meta?.unseen && !key.return && !key.escape && !key.ctrl && text.toLowerCase() === 'n') ? 'closed' : decision;
        if (stage.kind === 'expired') { if (said === 'closed') close(visible); else if (text === 'r' && !key.ctrl && !key.meta) { if (stage.over) reconcile(visible); } else if (decision === null) return false; return true; }
        if (said === 'no' && (!sameQuestion() || recordNo && !meta?.atEnd)) return true;
        if (decision === 'yes' && (!sameQuestion() || ((choice || reprepare) && !meta?.decisionVisible) || (review && !meta?.atEnd))) return true;
        if (stage.kind === 'recovery' && !stage.blocked && !stage.checking && (text === 'r' || stage.drop && text === 'd') && !key.ctrl && !key.meta) {
          void recover(visible, text === 'd'); return true;
        }
        if (stage.kind === 'permission' || stage.kind === 'queue-confirm') { if (said !== null) stage.resolve(said); return said !== null; }
        // M1: no second action while a set-aside runs: n, Esc and Ctrl+C close the window, every other key is consumed.
        if (visible.settingAside) { if (key.escape || key.ctrl && text === 'c' || !key.ctrl && !key.meta && (text === 'n' || text === 'N')) close(visible); return true; }
        // DW rule 2: one gate for every way to start work on this result: while a command is held, y repeats THAT command in its own step (which shows what
        // it sends) and r shows its record (no re-preparation, queue ticket, /do line, other branch or verification); a refused step offers r and Esc only.
        // The diff view decides nothing, before any r path.
        const held = openCommands.current.get(visible.target.key), inDiff = visible.diffScroll !== null && visible.diffScroll !== undefined;
        if (!inDiff && (stage.kind === 'ready' || reprepare) && (decision === 'yes' || said === 'no') && performance.now() >= (visible.readyUntil ?? Infinity)) {
          if (labels.previewExpired) latest.current.summary(labels.previewExpired, 'warning');
          load(visible);
          return true;
        }
        if (held && ['ready', 'delivered', 'failed'].includes(stage.kind) && !inDiff) {
          if (text === 'd' && !key.ctrl && !key.meta && visible.heldRead?.drop && held === visible.sent) { readHeld(visible, true); return true; }
          if (text === 'r' && !key.ctrl && !key.meta) { readHeld(visible); return true; }
          if (decision === 'yes' && stage.kind !== 'failed') { if (held.adopt) adopt(visible); else if (held.queue) prepareCurrent(visible); else deliver(visible); return true; }
        }
        const permission = !held && !inDiff && permissionFor(visible);
        if (permission && !key.ctrl && !key.meta) {
          if (text === 'p') { void allowTarget(visible, permission); return true; }
          if (text === 'r') { delete visible.permissionNotice; reconcile(visible); return true; }
          if (!visible.preview?.workingTree && decision === 'yes') return true;
        }
        if (text === 'r' && !key.ctrl && !key.meta && !inDiff && redoable(visible) && input.redo) { input.redo(`/do ${visible.target.request}`); close(visible); return true; }
        if (reprepare && !inDiff && decision === 'yes') { prepareCurrent(visible); return true; }
        if (text === 'r' && !key.ctrl && !key.meta && !inDiff && (visible.waits === stage || ['queue', 'failed'].includes(stage.kind)) && latest.current.port?.queue) {
          if (visible.waits === stage || stage.kind === 'failed' && stage.stale || reprepare) { delete visible.queue; visible.reselect = true; load(visible); changed(); } else if (visible.queue) refreshQueue(visible, true);
          else return false;
          return true;
        }
        if (stage.kind === 'queue') { if (decision === 'yes') { confirmQueue(visible); return true; } if (decision === 'no') { close(visible, said === 'no'); return true; } return false; }
        // BeUser M-33: x sets this result aside (person card in the composition, reversible); it stays retained and /deliver lists it under "set aside".
        if (text === 'x' && !key.ctrl && !key.meta && dismissable(visible) && latest.current.port?.dismiss) {
          // M1: the set-aside is durable whatever happens to the window (its line is always written). Its own opening closes; a window opened again meanwhile
          // shows it set aside (no delivery, not waiting); a closed one leaves the windows. An error fails only its own opening, else it is a transcript line.
          const entry = visible, isOpen = openedNow(entry, entries.current); entry.settingAside = true; latest.current.port.dismiss(entry.target, 'dismiss').then(result => { delete entry.settingAside;
            latest.current.summary(asideText(entry.target)); if (result === 'started' && labels.permit?.started) latest.current.summary(fillTemplate(labels.permit.started, { title: humanRecordText(entry.target.title, latest.current.known) }), 'warning');
            const own = isOpen(), held = entries.current.get(entry.target.key) === entry;
            if (own || held && entry.closed) { entry.closed = true; if (held) entries.current.delete(entry.target.key); order.current = order.current.filter(key => key !== entry.target.key); }
            else if (held) { entry.aside = asideText(entry.target); entry.stage = { kind: 'done' }; entry.settled = true; entry.inputRevision++; }
            changed(); },
          error => { delete entry.settingAside; if (isOpen()) fail(entry, error); else { latest.current.summary(latest.current.errorText(error), 'error'); changed(); } }); return true;
        }
        if (stage.kind === 'confirm') {
          if (said !== null) stage.waiting.resolve(said);
          return said !== null;
        }
        // Read-only diff of the changed files (ready step only): ↑↓ choose a file, Enter opens its hunks, ↑↓ scroll them (no letter moves: owner 111), the page keys scroll the
        // window, Esc goes back. No key here delivers, adopts or declines.
        const source = diffSource(visible), diffs = source?.diffs;
        if (diffs?.length && source && !key.ctrl && !key.meta) {
          const up = key.upArrow, down = key.downArrow, file = visible.fileSel ?? 0;
          if (visible.diffScroll !== null && visible.diffScroll !== undefined) {
            // The page keys stay the Window's own scroll, so a short terminal still reaches the page's last rows; every other key stays here and never decides.
            if (key.pageUp || key.pageDown || key.home || key.end) return false;
            const room = Math.max(0, (diffs[file]?.lines.length ?? 0) - WINDOW.diffViewLines);
            if (key.escape) visible.diffScroll = null;
            else if (up) visible.diffScroll = Math.max(0, visible.diffScroll - 1);
            else if (down) visible.diffScroll = Math.min(room, visible.diffScroll + 1);
            else return false;
            changed(); return true;
          }
          const count = Math.min(source.files.length, WINDOW.maxFiles);
          if ((up || down) && count) { visible.fileSel = (file + (up ? count - 1 : 1)) % count; changed(); return true; }
          if (key.return) { visible.diffScroll = 0; changed(); return true; }
        }
        const heldAdopt = Boolean(openCommands.current.get(visible.target.key)?.adopt);
        if (stage.kind === 'delivered' && (key.upArrow || key.downArrow) && visible.preview && !heldAdopt) {
          const count = visible.preview.adoptionTargets.length;
          if (!count) return false;
          visible.selected = (visible.selected + (key.upArrow ? count - 1 : 1)) % count; changed(); return true;
        }
        if (stage.kind === 'verify' && visible.preview && visible.verify) {
          // The verification step: ↑↓ choose, a single typed y adopts with the chosen row, r reads the candidates again, n/Esc/Ctrl+C go back.
          const options = verifyOptions(visible.preview, visible.verify), verify = visible.verify;
          if ((key.upArrow || key.downArrow) && options.length) { verify.selected = (key.upArrow ? Math.max(0, verify.selected) + options.length - 1 : verify.selected + 1) % options.length; changed(); return true; }
          if (key.return) return false;
          if (decision === 'yes') { const chosen = options[verify.selected]; if (chosen === undefined) return verify.selected < 0; adopt(visible, chosen ?? undefined); return true; }
          if (decision === 'no') { showQuestion(visible, { kind: 'delivered' }); visible.verify = null; changed(); return true; }
          if (text === 'r' && !key.ctrl && !key.meta) { readVerification(visible); return true; }
          return false;
        }
        // Enter only closes a finished window; on a pending step it neither confirms nor declines.
        if (key.return) { if (stage.kind === 'done' || stage.kind === 'failed') { close(visible); return true; } return false; }
        if (decision === 'yes') {
          if (stage.kind === 'ready') deliver(visible);
          // With a configured verification bar the branch's y opens the verification choice first (the CLI's --verification-run).
          else if (stage.kind === 'delivered' && visible.preview?.verification) { showQuestion(visible, { kind: 'verify' }); visible.verify = null; readVerification(visible); }
          else if (stage.kind === 'delivered') adopt(visible);
          else return false;
          return true;
        }
        if (decision === 'no') { close(visible, said === 'no'); return true; }
        return false;
      }} />
  </WindowOpeningContext.Provider> : null;
  // DW: a result whose command is held says so in the strip (its outcome is not known), not "awaiting delivery".
  const pending = [...entries.current.values()].filter(entry => !entry.settled && !sending(entry)
    && (!entry.following || entry.retryDepth && entry.queue?.state === 'awaiting-confirmation')).map(entry => Object.freeze({ key: entry.target.key, title: entry.target.title, sinceMs: entry.sinceMs, runId: entry.target.runId, ...(entry.uncertain || (entry.stage.kind === 'recovery' && entry.stage.drop) ? { unknown: 'held' as const } : entry.stage.kind === 'recovery' ? { unknown: 'recovery' as const } : {}) }));
  const progress = labels && [...entries.current.values()].some(sending) ? t('queue.window.sending', {}, labels.locale) : null;
  return { available: Boolean(port && labels), orderReady, orderDelivered, passive: visible?.opening === 'background' && !visible.chosen, progress, open, element, visible: visible !== null, deferred: visible?.opening === 'deferred', pending,
    /** F-W4: a slash command the person types steps the shown read-only result pane (stage `done`; its line is in the transcript) aside, so the command's window shows. */
    closeResult: () => { if (visible?.stage.kind === 'done') close(visible); }, settleElsewhere, candidates: (runs: readonly RunView[]) => {
    settleElsewhere(runs);
    // The first view of a Run wins (callers pass the fresh read model first); a verified rollback reopens a settled task.
    const fresh = new Map<string, RunView>();
    for (const run of runs) {
      const key = JSON.stringify([run.scopeId, run.runId]);
      if (!fresh.has(key)) fresh.set(key, run);
    }
    if (!labels) return [];
    const awaiting = awaitingDeliveryTargets([...fresh.values()], labels.fallbackTitle).filter(target => {
      if (target.afterRollback && !openCommands.current.has(target.key)) deliveredKeys.current.delete(target.key);
      return !replaced.current.has(target.key) && !deliveredKeys.current.has(target.key) && !entries.current.get(target.key)?.delivered;
    });
    for (const entry of entries.current.values()) if (entry.retryDepth && entry.queue?.state === 'awaiting-confirmation'
      && !awaiting.some(target => target.key === entry.target.key)) awaiting.push(entry.target);
    // DW round 6: a row's label is formatted for the picker only; choosing the row opens its target with the task's own title (window title, strip, lines).
    const label = (target: DeliveryTarget, words: string) => { const row = Object.freeze({ ...target, title: fillTemplate(words, { title: target.title }) }); plain.current.set(row, target); return row; };
    // BeUser M-25/DR2-07: delivered results not adopted yet are offered too (their window opens on the adoption step).
    const recovering = recoveryTargets([...fresh.values()], labels.fallbackTitle).filter(target => !entries.current.get(target.key)?.delivered);
    const listed = [...recovering.map(target => [target, labels.recovery.title] as const), ...awaiting.map(target => [target, target.candidateCommandId ? labels.candidateTitle : undefined] as const), ...deliveredTargets([...fresh.values()], labels.fallbackTitle)
      .filter(target => !entries.current.get(target.key)?.adopted && !awaiting.some(other => other.key === target.key)).map(target => [target, labels.deliveredTitle] as const)];
    // DW: a result whose command this session holds is always offered as its own entry (its Run view may no longer list it: an open adoption is "adopting";
    // a row set aside elsewhere does not replace it), so /deliver reaches the held command as its notice says. Round 6: its row says what the hold proves
    // (its outcome is not known yet), never what the list or an earlier label said.
    return [...listed.map(([target, words]) => openCommands.current.has(target.key) ? label(heldTarget(target), labels.heldTitle) : words ? label(target, words) : target),
      ...[...entries.current.values()].filter(entry => entry.uncertain && !listed.some(([target]) => target.key === entry.target.key)).map(entry => label(entry.target, labels.heldTitle))];
  },
    target: (key: string) => entries.current.get(key)?.target ?? null,
    /** BeUser M-33: the candidates with the set-aside ones (the Run view's `set-aside` outlook) moved last as their own rows. */
    async offered(input: readonly DeliveryTarget[]): Promise<readonly DeliveryTarget[]> { if (!labels) return input;
      // L1c: a delivered result is offered for adoption only when its own Run delivered a reference (its pinned mode, never today's config); unread keeps it.
      // DW: also any result whose command this window still holds (its window repeats that command).
      // The Run view carries that mode; any other receipt still needs the whole patch read here (opening the row reads it either way).
      const kept = await Promise.all(input.map(async target => !target.delivered || openCommands.current.has(target.key) || target.delivered.application === 'reference-only'
        || !port?.previewDelivered || !(await port.previewDelivered(target).then(view => view.workingTree, () => false))));
      const targets = input.filter((_, index) => kept[index]);
      return [...targets.filter(target => target.setAside === undefined), ...targets.filter(target => target.setAside !== undefined).map(target => Object.freeze({ ...target, title: fillTemplate(labels.dismissedTitle, { title: target.setAside! }) }))]; } };
}

/** BeUser M-33: x is offered wherever it acts (the same rule as the key handler): an undelivered result, ready or failed. A delivered one is not set aside,
 * nor (DW) one whose command is held (its outcome is not known). */
const dismissable = (entry: Entry) => !entry.target.unavailableId && !entry.delivered && !entry.target.delivered && !entry.uncertain && (entry.stage.kind === 'ready' || entry.stage.kind === 'failed');
const withDismiss = (entry: Entry, labels: DeliveryWindowLabels, hints: string, available: boolean) => available && dismissable(entry) ? `${hints} · ${labels.dismissHint}` : hints;

/** BeUser M-32: the worker's changes a refused check still shows (read-only, nothing written); DW round 7/8: only while no ticket exists and no command is
 * held (either may have published: `earlierOf` shows them then, without that caption). */
const shownPatch = (entry: Pick<Entry, 'preview'> & Partial<Pick<Entry, 'patch' | 'queue' | 'uncertain'>>) => !entry.preview && !entry.queue && !entry.uncertain ? entry.patch : undefined;
/** DW round 8: evidence from before the current state, shown labelled with its own Attempt and never with its consent: a held delivery's sent preview, a
 * held enqueue's earlier preview or worker's patch, or after a failed ticket call that is not a read (a refused confirmation) the preview or patch shown
 * before. `sent`: the Attempt the held request or the ticket names. A failed ticket read shows none (its frame says only what the read proved). */
type Earlier = Readonly<{ view: DeliveryPreview; patch: boolean; sent?: DeliveryPreview['identity'] }>;
function earlierOf(entry: LinesEntry): Earlier | undefined {
  const stage = entry.stage, request = entry.uncertain ? entry.sent?.queue : undefined;
  if (stage.kind === 'failed' && stage.read) return undefined;
  const of = (preview: DeliveryPreview | null | undefined, patch: DeliveryPreview | undefined, sent: DeliveryPreview['identity']) =>
    preview ? { view: preview, patch: false, sent } : patch ? { view: patch, patch: true, sent } : undefined;
  if (request) return of(request.preview, request.patch, request.identity);
  if (entry.queue) return stage.kind === 'failed' ? of(entry.preview, entry.patch, entry.queue.identity) : undefined;
  return entry.uncertain && entry.sent?.delivery && entry.preview && !entry.delivered ? { view: entry.preview, patch: false } : undefined;
}
/** The diffs the ready or failed step's keys open: its earlier evidence, else the fresh preview (ready) or the refused check's patch (failed). */
const diffSource = (entry: LinesEntry) => entry.stage.kind !== 'ready' && entry.stage.kind !== 'failed' ? undefined
  : earlierOf(entry)?.view ?? (entry.stage.kind === 'ready' ? entry.preview ?? undefined : shownPatch(entry));
/** A working-tree conflict (the person's files changed while the worker ran) of a task whose request the Run recorded: `r` prepares the same request again. */
const redoable = (entry: Pick<LinesEntry, 'stage' | 'preview' | 'patch' | 'target' | 'noRerun'>) => entry.stage.kind === 'failed' && (entry.stage.code === 'PATCH_CONFLICT' && !!(entry.preview ?? entry.patch)?.workingTree || entry.noRerun === true) && !!entry.target.request;
/** Review REV-360: a refused check the queue can take on the current base is a question like any other: `y` alone prepares its ticket, `r` only reads again. */
const reprepares = (entry: LinesEntry, queueAvailable: boolean) => queueAvailable && entry.stage.kind === 'failed' && !entry.stage.stale && QUEUE_REPREPARE.has(entry.stage.code ?? '')
  && !entry.queue && !entry.uncertain && entry.queueBlocked === undefined && !entry.noRerun && !redoable(entry);
const queueQuestion = (entry: Entry, available: boolean) => !entry.uncertain && !entry.settingAside && (
  entry.stage.kind === 'ready' && !!entry.preview?.queueTarget && !permissionFor(entry) ||
  entry.stage.kind === 'queue' && entry.queue?.state === 'awaiting-confirmation' && entry.queue.operation === 'delivery' ||
  reprepares(entry, available));
function permissionFor(entry: Pick<Entry, 'stage' | 'preview' | 'uncertain'>) {
  const { stage, preview } = entry;
  return !entry.uncertain && (stage.kind === 'delivered' && !preview?.adoptionTargets.length || stage.kind === 'ready' && (preview?.workingTree || preview?.queueTarget))
    ? preview?.permissionTarget : undefined;
}
function hintsOf(entry: Entry, labels: DeliveryWindowLabels, queueAvailable: boolean): string {
  // DW: a held command's own step offers what its keys do (y repeats it, r shows its record, Esc keeps it held), a refused step r and Esc only; the diff list
  // and view keep their own keys.
  const diff = entry.diffScroll !== null && entry.diffScroll !== undefined, held = entry.stage.kind === 'failed' ? labels.heldReadHints : labels.heldHints, diffs = diffSource(entry)?.diffs?.length;
  if (entry.uncertain && ['ready', 'delivered', 'failed'].includes(entry.stage.kind) && !diff) {
    const keys = entry.heldRead?.drop ? `${labels.dropHint} · ${held}` : held;
    return diffs ? `${keys} · ${labels.diffListHints}` : keys;
  }
  if (!diff && permissionFor(entry) && !entry.preview?.workingTree) return labels.allowHint;
  switch (entry.stage.kind) {
    case 'recovery': return entry.stage.checking ? '' : entry.stage.blocked ? labels.failedHints : entry.stage.drop ? `${labels.dropHint} · ${labels.recovery.keys}` : labels.recovery.keys;
    case 'queue': return (entry.queue?.state === 'awaiting-confirmation' ? entry.asked?.permit && labels.permit?.keys || labels.queue?.hints : askAgain(entry.queue) ? labels.queue?.reask : labels.queue?.refreshOnly) ?? ''; // B22-8: y only where it acts
    case 'expired': return entry.stage.over ? labels.expiredHints : '';
    case 'queue-confirm': return labels.confirmHints;
    case 'ready': { const keys = permissionFor(entry) ? labels.allowHint + ' · ' + labels.hints : cardStands(entry) && labels.permit?.readyKeys?.(Boolean(entry.preview?.queueTarget && queueAvailable)) || (entry.preview?.queueTarget && queueAvailable ? labels.queueHints : labels.hints); // B22-8: a queue preview's y prepares a ticket
      return diffs ? diff ? labels.diffHints : `${keys} · ${labels.diffListHints}` : keys; }
    case 'confirm': return labels.confirmHints;
    case 'permission': return entry.stage.card.hints ?? labels.permissionHints ?? labels.confirmHints;
    case 'delivered': return labels.adoptHints;
    case 'verify': return entry.preview && entry.verify?.runs && verifyOptions(entry.preview, entry.verify).length ? labels.verifyHints : labels.verifyNoneHints;
    case 'done': return labels.doneHints;
    // The re-prepare key is offered only where `y` acts (the same rule as the key handler); closing stays visible on every failure.
    case 'failed': if (diffs && diff) return labels.diffHints; // the diff view decides its keys first
      if (entry.stage.stale && labels.queue) return labels.queue.refreshOnly;
      if (redoable(entry)) return `${entry.noRerun ? labels.redoWork : labels.redoFiles} · ${diffs ? labels.failedDiffHints : labels.failedHints}`;
      return `${labels.queue && reprepares(entry, queueAvailable) ? `${labels.queue.reprepare} · ` : ''}${diffs ? labels.failedDiffHints : labels.failedHints}`;
    default: return '';
  }
}

const keepAsked = (entry: Entry, asked: AskedDelivery) => { entry.asked = asked; entry.askedUsed = false; entry.after = asked.after; if (asked.reason) entry.held = asked.reason; };
type LinesEntry = Pick<Entry, 'target' | 'stage' | 'preview' | 'delivered' | 'adopted' | 'selected'>
  & Partial<Pick<Entry, 'verify' | 'queue' | 'queueSummary' | 'fileSel' | 'diffScroll' | 'reattempt' | 'queueBlocked' | 'permissionNotice' | 'patch' | 'aside' | 'uncertain' | 'queueResult' | 'heldRead' | 'sent' | 'held' | 'after' | 'asked' | 'waits' | 'noRerun'>>;
/** Body rows: the stage's own rows, then (DW rule 5) a held command's notice in the window's common part on every view, with the keys that act in a step
 * where y or r act (never in a card or the diff view), and what `r` last showed of it. */
export function deliveryLines(entry: LinesEntry, labels: DeliveryWindowLabels, known?: KnownSecretSnapshot, queueAvailable = false): WindowLine[] {
  const rows = stageLines(entry, labels, known), keys = ['ready', 'delivered', 'failed'].includes(entry.stage.kind) && (entry.diffScroll === null || entry.diffScroll === undefined);
  if (!entry.uncertain) return keys && labels.queue && reprepares(entry, queueAvailable) ? [...rows, { spans: [span(labels.queue.reprepareAsk, { bold: true })], decisionLine: true }] : rows;
  if (entry.heldRead?.known && readOfHold(entry)) return [...rows, { spans: [span(humanRecordText(entry.heldRead.text, known))], exact: true }];
  const notice = `${fillTemplate(labels.outcomeUnknown, { title: entry.target.title, command: entry.uncertain })}${keys ? ` ${entry.stage.kind === 'failed' ? labels.outcomeReadKeys : labels.outcomeKeys}` : ''}`;
  return [...rows, { spans: [span(humanRecordText(notice, known), { role: 'warning' })] },
    ...(readOfHold(entry) ?? '').split('\n').filter(Boolean).map(value => ({ spans: [span(humanRecordText(value, known))], exact: true }))];
}
/** DW: what `r` showed, only while it belongs to the command held now (same kind and id). */
const readOfHold = (entry: LinesEntry) => { const now = heldOf(entry.sent), read = entry.heldRead;
  return read && now && read.kind === now.kind && read.commandId === now.id && now.id === entry.uncertain ? read.text : undefined; };
/** What the ready step's `y` covers: the held card it sends again, else the preview it stands on (`submitDelivery` compares the same value). */
const readyCarries = (entry: LinesEntry) => { const held = entry.uncertain ? entry.sent?.delivery : undefined; return (held?.card ?? (held?.preview ?? entry.preview)?.asked)?.carries; };
/** A stage's rows: ids, the check of the current source, the changed files with their stat, where it writes, and the stage's own lines. */
function stageLines(entry: LinesEntry, labels: DeliveryWindowLabels, known?: KnownSecretSnapshot): WindowLine[] {
  const text = (value: string) => humanRecordText(value, known), line = (value: string, extra: SpanStyle = {}): WindowLine => ({ spans: [span(text(value), extra)] });
  const exact = (value: string, extra: SpanStyle = {}): WindowLine => ({ spans: [span(text(value), extra)], exact: true });
  const { target, preview, delivered, adopted } = entry, stage = entry.stage.kind === 'expired' ? entry.stage.of : entry.stage;
  if (stage.kind === 'permission') return [line(stage.card.title, { bold: true }), ...(stage.card.body ?? []).map(value => stage.card.exactBody ? exact(value) : line(value)), ...stage.card.options.map(option => line(option.label))];
  const rows: WindowLine[] = [line(fillTemplate(labels.ids, { run: shortId(target.runId), task: target.taskId }), { role: 'muted' })];
  if ((stage.kind === 'queue' || stage.kind === 'ready') && stage.refreshed) rows.push(line(stage.refreshed, { role: 'warning' }));
  if (stage.kind === 'recovery' && target.recovery) {
    if (stage.drop && stage.reason) return [...rows, line(stage.reason)];
    const delivery = typeof target.recovery === 'string' ? '—' : target.recovery.commandId;
    return [...rows, line(fillTemplate(labels.recovery.pending, { delivery, scope: target.scopeId, run: target.runId, task: target.taskId }), { role: 'warning' }),
      ...(stage.reason?.split('\n').map(value => exact(value, { role: 'warning' })) ?? []),
      ...stage.blocked ? [] : [line(stage.checking ? fillTemplate(labels.recordReading, { command: delivery }) : labels.recovery.check)]];
  }
  // The queue's internal verification run is not a job the person can select.
  const summaryOf = (summary: DeliverySummary | null) => {
    const check = summary?.tests.verification;
    return summary && check?.state === 'available' && /^queue-verify-[a-f0-9]{64}$/u.test(check.runId)
      ? { ...summary, tests: { ...summary.tests, verification: { ...check, runId: t('terminal.batch.check', {}, labels.locale) } } } : summary;
  };
  // A ticket whose result reached its branch says that first; what an earlier step asked or could not do no longer applies.
  const reached = stage.kind === 'queue' && entry.queue && labels.queue?.delivered(entry.queue) ? labels.queue.status(entry.queue).split('\n').map(value => exact(value)) : undefined;
  if (reached && entry.aside === undefined) return [...rows, ...reached, ...(entry.queueSummary !== undefined && labels.cardSummary ? labels.cardSummary.lines(summaryOf(entry.queueSummary), false, true) : []).map(value => line(value))];
  // Owner decision 12: above every other line of a card, and only from what that very card was made with. A waiting ticket says what the service answered when this
  // window asked. The branch choice says nothing: the yes there opens the exact card whenever the part carries a refused change (`consentMatches`).
  const carried = stage.kind === 'queue-confirm' ? stage.view.items.map(item => item.carries) : stage.kind === 'confirm' ? [stage.waiting.view.carries] : stage.kind === 'ready' ? [readyCarries(entry)]
    : stage.kind === 'queue' && entry.queue?.state === 'awaiting-confirmation' ? [entry.asked?.carries] : [];
  for (const carries of carried) if (carries) rows.push(...(labels.permit?.carries?.(carries) ?? []).map(value => line(value, { role: 'warning' })));
  if (entry.stage.kind === 'expired') rows.push(line(labels.timeUp, { role: 'error' }));
  else if (stage.kind === 'confirm' || stage.kind === 'queue-confirm') { const clock = clockOf(stage);
    if (clock) rows.push({ ...line(fillTemplate(labels.timeLeft, { clock: countdownClock(clock.left()) }), { role: 'accent' }), countdownUntil: clock.key }); }
  if (entry.waits === stage && labels.permit?.waitsNow) rows.push(line(labels.permit.waitsNow, { role: 'warning' }));
  if (entry.held && labels.permit && ['ready', 'queue', 'queue-confirm', 'confirm', 'failed'].includes(stage.kind)) rows.push(line(labels.permit.held(entry.held), { role: 'warning' }));
  if (entry.after && labels.permit?.behind && ['ready', 'queue'].includes(stage.kind)) rows.push(line(labels.permit.behind(entry.after, true), { role: 'warning' }));
  if (entry.aside !== undefined) return [...rows, line(entry.aside, { role: 'warning' })]; // M1: the durable set-aside, read-only
  // The summary stands ABOVE the exact card or status, never inside it (the consent stays bound to the card's digest).
  if (stage.kind === 'queue-confirm' && labels.queue) return [...rows, ...(labels.cardSummary?.consent((stage.summaries ?? []).map(summaryOf)) ?? []).map(value => line(value)),
    ...labels.queue.card(stage.view).split('\n').map(value => exact(value))];
  // DW round 6: a ticket's summary offers the card's yes/no only while its y acts (awaiting confirmation).
  // B22-8: the summary's own yes/no never shows here; while the ticket awaits confirmation the window says what its y opens (the exact publication card).
  if (entry.queue && labels.queue && stage.kind === 'queue') return [...rows, ...(entry.queueSummary !== undefined && labels.cardSummary
    ? labels.cardSummary.lines(summaryOf(entry.queueSummary), false, true) : []).map(value => line(value)),
    ...entry.queue.state === 'awaiting-confirmation' ? [line(labels.ticketYes, { role: 'muted' }), ...entry.asked?.permit && labels.permit?.no ? [line(labels.permit.no, { role: 'muted' })] : []] : [],
    ...labels.queue.status(entry.queue).split('\n').map(value => exact(value))];
  if (stage.kind === 'queue-working' && labels.queue) return [...rows, line(labels.queue.running)];
  if (stage.kind === 'confirm') {
    const view = stage.waiting.view;
    rows.push(line(labels.confirmBody, { role: 'warning' }), line(view.title, { bold: true }), exact(fillTemplate(view.changes ? labels.confirmFiles : labels.confirmRef, { ref: view.resource, from: view.from, to: view.to })),
      line(changeSummary(labels, view)),
      ...view.files.slice(0, WINDOW.maxFiles).map(path => exact(path)));
    if (view.files.length > WINDOW.maxFiles) rows.push(line(fillTemplate(labels.moreFiles, { count: view.files.length - WINDOW.maxFiles }), { role: 'muted' }));
    return rows;
  }
  // DW round 7: the loading row names what runs: the held record read, a ticket read, a held command's person check, else the check of the patch.
  if (stage.kind === 'loading') return [...rows, line(stage.record !== undefined ? fillTemplate(labels.recordReading, { command: stage.record })
    : entry.queue ? labels.ticketReading : entry.uncertain ? labels.heldChecking : delivered ?? target.delivered ? labels.loadingDelivered : labels.loading, { role: 'muted' })];
  // DW (owner 11-30): a held command shows what its y repeats: an enqueue's Attempt, branch and re-attempt intent; a delivery's definite card last answered
  // yes (round 6: named as that card, never as a write that happened).
  const sent = entry.uncertain ? entry.sent : undefined, request = sent?.queue, card = sent?.delivery?.card;
  const permission = permissionFor(entry);
  if (permission && entry.diffScroll == null) rows.push(line(entry.permissionNotice ?? fillTemplate(labels.allowNext, { ref: permission }), { role: 'accent' }));
  if (request) rows.push(exact(fillTemplate(labels.queueHeld, { attempt: `${request.identity.attemptId}#${request.identity.generation}`, target: request.target })),
    ...request.reattempt ? [line(labels.reattempt, { role: 'muted' })] : []);
  if (card) rows.push(exact(fillTemplate(labels.heldCard, { card: fillTemplate(card.files ? labels.confirmFiles : labels.confirmRef, { ref: card.resource, from: card.from, to: card.to }) })));
  const inDiff = entry.diffScroll !== null && entry.diffScroll !== undefined, fileRows = (view: DeliveryPreview) => [...view.files.slice(0, WINDOW.maxFiles).map((file, index) =>
    exact(`${view.diffs?.length ? `${index === (entry.fileSel ?? 0) ? '›' : ' '} ` : ''}${fillTemplate(labels.file, { path: file.path, added: file.added, removed: file.removed })}`,
      view.diffs?.length && index === (entry.fileSel ?? 0) ? { role: 'accent', bold: true } : {})),
    ...view.files.length > WINDOW.maxFiles ? [line(fillTemplate(labels.moreFiles, { count: view.files.length - WINDOW.maxFiles }), { role: 'muted' })] : []];
  // DW round 8: evidence from before this state keeps its diff access and is labelled with its own Attempt (and the other one a command or ticket names),
  // with no consent, integration-check or no-write line: the command or ticket may already have written.
  const earlier = earlierOf(entry);
  if (earlier) {
    const view = earlier.view, attempt = `${view.identity.attemptId}#${view.identity.generation}`, other = earlier.sent && `${earlier.sent.attemptId}#${earlier.sent.generation}`;
    if (inDiff && view.diffs?.length) return [...rows, ...diffLines(view, entry.fileSel ?? 0, entry.diffScroll!, labels, text)];
    if (other && other !== attempt) rows.push(line(fillTemplate(labels.otherAttempt, { sent: other, shown: attempt }), { role: 'warning' }));
    if (earlier.patch) rows.push(line(fillTemplate(labels.earlierPatch, { attempt, count: view.files.length, added: view.added, removed: view.removed }), { bold: true }), ...fileRows(view));
    else rows.push(line(fillTemplate(labels.heldSummary, { attempt }), { role: 'muted' }),
      ...view.inherited?.map(row => line(t('delivery.inherited', row, labels.locale))) ?? [],
      ...view.outOfScope.length ? [line(fillTemplate(labels.outOfScope, { count: view.outOfScope.length, paths: view.outOfScope.join(', ') }), { role: 'warning' })] : [],
      line(changeSummary(labels, view)), ...fileRows(view),
      ...(view.summary !== undefined && labels.cardSummary ? labels.cardSummary.lines(summaryOf(view.summary), true, true) : []).map(value => line(value)));
  // DW round 7: once a ticket exists or an enqueue is held, the direct preview's consent and "where" never show.
  } else if (preview && !entry.queue && !request) {
    if (stage.kind === 'ready' && inDiff && preview.diffs?.length) return [...rows, ...diffLines(preview, entry.fileSel ?? 0, entry.diffScroll!, labels, text)];
    // R9p: only a preview that ran the integration check has a base and source to name (an already-delivered one does not).
    if (preview.source) rows.push(line(fillTemplate(labels.check, { base: preview.base.slice(0, 12), source: preview.source }), { role: 'success' }));
    for (const row of preview.inherited ?? []) rows.push(line(t('delivery.inherited', row, labels.locale)));
    if (preview.outOfScope.length) rows.push(line(fillTemplate(labels.outOfScope, { count: preview.outOfScope.length, paths: preview.outOfScope.join(', ') }), { role: 'warning' }));
    rows.push(line(changeSummary(labels, preview)), ...fileRows(preview));
    // DW: a fresh step's yes/no (what a yes writes, that a no writes nothing) is never a held command's: its effect may already have happened.
    if (!delivered && !entry.uncertain) {
      // A queue preview's y prepares a queue ticket only (its displayed Attempt, branch and re-attempt setting are checked when it starts); publication and adoption ask their own cards.
      const queued = preview.queueTarget;
      if (preview.summary !== undefined && labels.cardSummary) rows.push(...labels.cardSummary.lines(summaryOf(preview.summary), true, preview.workingTree === true || queued !== undefined).map(value => line(value)));
      rows.push(line(queued !== undefined ? fillTemplate(labels.queueWhere, { target: queued }) : preview.workingTree ? labels.whereFiles : labels.where, { role: 'muted' }));
      if (queued === undefined && !preview.workingTree && preview.adoptionTargets.length) rows.push(line(fillTemplate(labels.adoptionLater, { targets: preview.adoptionTargets.join(', ') }), { role: 'muted' }));
      // The re-attempt intent shown is the setting this preview read; the first send reads it again (deliver-port prepareCurrent), on or off.
      if (queued !== undefined) rows.push(line(preview.reattempt ? labels.previewReattempt : labels.previewNoReattempt, { role: 'muted' }));
    }
  }
  if (stage.kind === 'working' || stage.kind === 'adopting') rows.push(line(stage.kind === 'working' ? labels.working : labels.adopting, { role: 'accent' }));
  if (delivered) {
    const files = preview?.workingTree || delivered.application === 'working-tree';
    // F-W10: both rows wrap between words, so the delivery command id and the ids of the rollback command (its own line) never break across rows.
    rows.push(line(fillTemplate(files ? labels.deliveredFiles : labels.delivered, { commit: delivered.commit, ref: delivered.ref, command: delivered.commandId }), { role: 'success' }));
    // A5 #12: the Run's 8-character head; each identity is one shell word (Astra 2543 P1).
    if (files) rows.push(line(fillTemplate(labels.rollbackFiles, { scope: target.scopeId, run: target.runId, task: target.taskId }), { role: 'success' }));
  }
  const adoption = sent?.adopt; // DW: a held adoption's step names the request its y sends again (branch, commit, verification), never a fresh question
  if (stage.kind === 'delivered' && preview && delivered) {
    const prompt = line(adoption ? labels.heldAdopt : fillTemplate(labels.adoptPrompt, { commit: delivered.commit.slice(0, 12) }), { bold: true });
    if (!permission && !preview.adoptionTargets.length) rows.push(line(labels.adoptNone, { role: 'muted' }));
    preview.adoptionTargets.forEach((targetRef, index) => {
      const selected = index === entry.selected;
      if (selected) rows.push({ ...prompt, decisionLine: true });
      rows.push({ ...exact(fillTemplate(labels.adoptTarget, { mark: selected ? '›' : ' ', target: targetRef, commit: delivered.commit.slice(0, 12) }),
        selected ? { role: 'accent', bold: true } : {}), ...(selected && { decisionLine: true }) });
    });
    if (adoption) rows.push({ ...line(adoption.verificationRunId === undefined ? labels.heldUnverified
      : fillTemplate(labels.heldVerified, { run: adoption.verificationRunId, kind: adoption.verificationKind ?? '' }), { role: 'muted' }), decisionLine: true });
  }
  if (stage.kind === 'verify' && preview?.verification && delivered) rows.push(...verifyLines(entry.verify ?? null, preview, delivered, preview.adoptionTargets[entry.selected] ?? '', labels, text));
  if (adopted) rows.push(exact(fillTemplate(labels.adopted, { target: adopted.targetRef, from: adopted.fromCommit, to: adopted.toCommit, command: adopted.commandId,
    verification: adopted.verifiedBy ? fillTemplate(labels.verifiedBy, { run: adopted.verifiedBy }) : labels.notVerified }), { role: 'success' }));
  if (stage.kind === 'failed') {
    const patch = shownPatch(entry); // BeUser M-32: the worker's changes stay viewable when the check refused
    if (patch?.diffs?.length && inDiff) return [...rows, ...diffLines(patch, entry.fileSel ?? 0, entry.diffScroll!, labels, text)];
    rows.push(...stage.error.split('\n').map(value => line(value, { role: 'error' })));
    if (stage.stale) return rows; // the ticket as last read is the one that is no longer current
    if (patch?.diffs?.length) rows.push(line(fillTemplate(labels.patchChanged, { count: patch.files.length, added: patch.added, removed: patch.removed }), { bold: true }), ...fileRows(patch));
    if (!preview && !entry.queue && entry.reattempt && !entry.noRerun && entry.queueBlocked === undefined && QUEUE_REPREPARE.has(stage.code ?? '')) rows.push(line(labels.reattempt, { role: 'muted' }));
    if (entry.queueBlocked) rows.push(line(entry.queueBlocked, { role: 'warning' })); // BeUser DR2-06: why the queue is not offered
    // DW rule 4: a ticket that exists keeps its last known state and its returned outcome next to a later read failure.
    if (entry.queue && labels.queue) rows.push(...labels.queue.status(entry.queue).split('\n').map(value => exact(value)));
    // A next step may name the exact command for this attempt, delivery and selected branch (ADOPTION_NOT_VERIFIED: the CLI with --verification-run).
    // M1: a held command's outcome is open: its notice says so (it may have taken effect), never "nothing more was written".
    if (entry.uncertain) return rows;
    if (entry.queueResult) rows.push(...entry.queueResult.split('\n').map(value => line(value, { role: 'warning' })));
    // DW round 7: how to read the ticket again follows its last read (it waits on the service), drawn here only (`r` acts in this step). A failed ticket read
    // gets no next-step sentence: it proves nothing about what was written.
    if (entry.queue && labels.queue && ['wait-service', 'watch-reconciliation'].includes(entry.queue.nextAction)) rows.push(line(labels.queue.waiting, { role: 'muted' }));
    if (stage.read) return rows;
    // DW round 8: once a ticket exists (a failed confirmation), the error's own next step only when it claims no write, and never the default "Nothing more
    // was written": neither the ticket's call nor its saved outcomes prove it.
    // B22-8: a declined or timed-out adoption card of a recorded delivery names that delivery; it never says that nothing was written.
    const typed = stage.code === 'PATCH_CONFLICT' && (preview ?? entry.patch)?.workingTree ? labels.nextConflictFiles : entry.noRerun ? labels.nextNoRerun
      : (stage.code === 'DELIVERY_CONFIRMATION_DECLINED' || stage.code === 'DELIVERY_CONFIRMATION_UNANSWERED') && delivered ? labels.adoptDeclined : stage.code ? labels.next[stage.code] : undefined;
    const next = entry.queue ? NO_WRITE_NEXT.has(stage.code ?? '') ? undefined : typed : typed ?? labels.nextDefault, id = preview?.identity;
    if (next === undefined) return rows;
    // Identities admit spaces, quotes, $() and ; — every value placed into the suggested command is one POSIX shell word (Astra 2543 P1).
    const target = preview?.adoptionTargets[entry.selected];
    if ((stage.code === 'ADOPTION_NOT_VERIFIED' || stage.code === 'ADOPTION_BASE_CHANGED') && (!id || !delivered || !target)) {
      return [...rows, line(labels.nextDefault, { role: 'accent' })];
    }
    const hint = fillTemplate(next, id ? { scope: id.scopeId, run: id.runId, task: id.taskId, attempt: id.attemptId,
      generation: String(id.generation), layout: id.layoutRevision, ...(delivered && { delivery: delivered.commandId, ref: delivered.ref }), ...(target && { target }) }
      : { scope: entry.target.scopeId, run: entry.target.runId, task: entry.target.taskId });
    rows.push(...hint.split('\n').map(value => line(value, { role: 'accent' })));
  }
  return rows;
}
/** The opened file's hunks: the Attempt/base/proposal the preview was built from, then one bounded page of the diff body (every row sanitized and redacted by `text`). */
function diffLines(preview: DeliveryPreview, index: number, scroll: number, labels: DeliveryWindowLabels, text: (value: string) => string): WindowLine[] {
  const diff = preview.diffs![index], id = preview.identity;
  const row = (value: string, extra: SpanStyle = {}): WindowLine => ({ spans: [span(text(value), extra)], exact: true });
  const rows: WindowLine[] = [row(fillTemplate(labels.diffHeader, { path: diff?.path ?? '', index: index + 1, count: preview.files.length, attempt: `${id.attemptId}#${id.generation}`,
    base: preview.base.slice(0, 12), proposal: preview.proposal.slice(0, 12) }), { bold: true })];
  if (!diff || diff.unavailable) return [...rows, row(labels.diffUnavailable, { role: 'warning' })];
  if (!diff.lines.length) return [...rows, row(labels.diffEmpty, { role: 'muted' })];
  const page = diff.lines.slice(scroll, scroll + WINDOW.diffViewLines);
  rows.push(...page.map(value => row(value, value.startsWith('@@') ? { role: 'accent' } : value.startsWith('+') ? { role: 'success' } : value.startsWith('-') ? { role: 'error' } : {})));
  rows.push(row(fillTemplate(labels.diffPosition, { from: scroll + 1, to: scroll + page.length, total: diff.lines.length }), { role: 'muted' }));
  if (diff.hidden) rows.push(row(fillTemplate(labels.diffHidden, { count: diff.hidden }), { role: 'muted' }));
  return rows;
}
/** The verification step's rows: what is chosen for which branch, the candidates (or why there is none and how to make one), and what the adoption checks. */
function verifyLines(verify: Verify | null, preview: DeliveryPreview, delivered: DeliveryOutcome, target: string, labels: DeliveryWindowLabels, text: (value: string) => string): WindowLine[] {
  // B22-8: the heading names the kind the Run list was read with (the adoption's first send carries that kind), the drawn one only while it loads.
  const kind = verify?.kind ?? preview.verification!.kind, line = (value: string, extra: SpanStyle = {}): WindowLine => ({ spans: [span(text(value), extra)] });
  const title = { ...line(fillTemplate(labels.verifyTitle, { target, kind }), { bold: true }), decisionLine: true } as const;
  if (!verify?.runs) return [title, line(labels.verifyLoading, { role: 'muted' })];
  const refusal = verify.status ? verify.status.split('\n').map(value => ({ ...line(value, { role: 'error' }), decisionLine: true } as const)) : [];
  const options = verifyOptions(preview, verify);
  const rows: WindowLine[] = !options.length ? [title, ...refusal] : verify.selected < 0 ? [title, { ...line(labels.verifyUnchosen ?? '', { role: 'warning' }), decisionLine: true }, ...refusal] : [];
  options.forEach((runId, index) => {
    if (index === verify.selected) rows.push(title);
    const mark = index === verify.selected ? '›' : ' ', style: SpanStyle = index === verify.selected ? { role: 'accent', bold: true } : {};
    const candidate = verify.runs!.find(run => run.runId === runId);
    rows.push({ spans: [span(text(runId === null ? fillTemplate(labels.verifyWithout, { mark }) : fillTemplate(labels.verifyRow, { mark, run: runId, task: candidate?.taskId ?? '' })), style)], exact: true, ...(index === verify.selected && { decisionLine: true }) });
    if (index === verify.selected) rows.push(...refusal);
  });
  // B22-8: a failed read says its error only (never that none exists); a list read up to its bound says how many Runs were read.
  if (verify.runs.length && verify.capped !== undefined) rows.push(line(fillTemplate(labels.verifyCapped, { kind, count: verify.capped }), { role: 'muted' }));
  if (!verify.runs.length && !verify.unread && verify.templateInput !== 'missing') {
    rows.push(line(fillTemplate(verify.capped === undefined ? labels.verifyNone : labels.verifyCappedNone, { kind, count: verify.capped ?? 0 }), { role: 'warning' }));
  }
  if (!verify.unread && (!verify.runs.length || verify.mismatch || verify.templateInput)) {
    const how = fillTemplate(verify.templateInput === 'missing' ? labels.verifyApprove : labels.verifyHow,
      { scope: preview.identity.scopeId, delivery: delivered.commandId });
    for (const value of how.split('\n')) rows.push({ ...line(value, { role: 'accent' }), exact: true });
  }
  rows.push(line(labels.verifyCheck, { role: 'muted' }));
  return rows;
}
