import { t, type Locale } from '#platform/index.js';
import { onboardingMessage } from './message.js';
import type { OnboardingFocus, OnboardingPort, OnboardingPresentation, OnboardingSnapshot, OnboardingStep } from './contract.js';
import presentation from './presentation.json' with { type: 'json' };
const readyIds = new Set(presentation.workerReady.members.filter(id => id !== 'work:kind'));
export const workerReadyStages = (stages: OnboardingSnapshot['plan']['stages']) =>
  presentation.workerReady.members.flatMap(id => stages.filter(row => row.id === id));
/** Projection over the same setup plan: grouping is presentation only; owners still settle every individual operation. */
export function onboardingSteps(snapshot: OnboardingSnapshot, revisit = false): readonly OnboardingStep[] {
  const steps: OnboardingStep[] = [], deferred = new Set(revisit ? [] : snapshot.deferred);
  const add = (step: OnboardingStep) => { if (!deferred.has(step.id)) steps.push(step); }; // owner 2026-10-30: Later on the model card holds; /setup reopens it
  if (!['applied', 'not-applicable'].includes(snapshot.permissions.state)) add({ id: 'permissions:start-mode', stages: [], kind: 'permissions' });
  if (snapshot.rights?.state === 'needed' && snapshot.rights.digest) add({ id: 'permissions:owner-rights', stages: [], kind: 'rights' });
  // /setup offers the AI execution permission (E12); first open does not ask again what the init window asked moments before.
  // Walk A4: an attached project's first open had no init window, so it offers the card too.
  if ((revisit || snapshot.attached) && snapshot.execution?.state === 'needed' && snapshot.execution.digest) add({ id: 'permissions:ai-execution', stages: [], kind: 'execution' });
  let workAt = -1;
  for (const stage of snapshot.plan.stages) {
    if (stage.id === 'work:kind') workAt = steps.length;
    if (stage.id === 'work:kind' && snapshot.folderFacts.kind !== 'coding' && !snapshot.answers['work:kind'] && stage.state !== 'done') continue;
    if (stage.phase !== 'onboarding' || readyIds.has(stage.id) || stage.state === 'skipped'
      || presentation.observationOnly.includes(stage.id) || (!revisit && stage.state === 'done' && stage.id !== 'work:kind' && stage.id !== presentation.workerReady.after)) continue;
    if (stage.id === 'work:kind' && ['work.registry', 'work.profile-add'].includes(stage.operation?.id ?? '')) continue;
    if (stage.id === 'work:kind' && stage.state === 'done' && !stage.question) {
      const chosen = snapshot.answers['work:kind'];
      if (!revisit || typeof chosen !== 'string' && snapshot.folderFacts.kind !== 'coding') continue;
    }
    if (stage.id !== presentation.workerReady.after || stage.state !== 'done') add({ id: stage.id, stages: [stage], kind: stage.id === 'work:kind' ? 'work' : 'stage' });
    if (stage.id === presentation.workerReady.after && stage.state === 'done') {
      const group = workerReadyStages(snapshot.plan.stages);
      if (group.some(row => row.state !== 'done' && row.state !== 'skipped')) add({ id: presentation.workerReady.id, stages: group, kind: 'ready' });
    }
    if (stage.id === 'core:model') {
      if (snapshot.budget.needed) add({ id: 'onboarding:budget', stages: [], kind: 'budget' });
    }
  }
  const image = steps.findIndex(row => row.id === 'execution:worker');
  // R13: the image card follows the work choice, also once that choice is answered and its card left the list (where it stood).
  if (image >= 0) { const [step] = steps.splice(image, 1), work = steps.findIndex(row => row.kind === 'work'); const runtime = steps.findIndex(row => row.id === 'execution:runtime');
    steps.splice(work >= 0 ? work + 1 : workAt >= 0 ? workAt - Number(image < workAt) : runtime >= 0 ? runtime : steps.length, 0, step!); }
  // A connected model's done stage is absent above; its dependent guide still has the same position before work.
  if (!steps.some(row => row.kind === 'budget') && snapshot.budget.needed && !deferred.has('onboarding:budget')) steps.splice(steps[0]?.kind === 'permissions' ? 1 : 0, 0, { id: 'onboarding:budget', stages: [], kind: 'budget' });
  for (const pending of snapshot.pending.filter(row => row.status !== 'cancelled')) add({ id: `parked:${pending.runId}`, kind: 'parked', stages: [], pending });
  return steps;
}
/** Historical first-task marker, also records that the separate post-setup welcome was seen. */
export const FIRST_TASK_DONE = 'onboarding:first-task:done';
/** R18: a deferral whose step is no longer open (settled through /setup, /model or /mode) is not a deferral any more. */
const openDeferrals = (snapshot: OnboardingSnapshot): readonly string[] => {
  const steps = onboardingSteps({ ...snapshot, deferred: [] }), open = new Set(steps.map(row => row.id));
  // A deferred image card whose work choice is open again (that answer lives in the session) is still owed, not settled.
  return snapshot.deferred.filter(id => open.has(id) || id === FIRST_TASK_DONE || id === 'execution:worker' && awaitedImage(snapshot, steps) === 1);
};
/** The image card enters the plan only once the work kind is answered; a pending work card counts it from the start (stable "Adım N"). */
const awaitedImage = (snapshot: OnboardingSnapshot, steps: readonly OnboardingStep[]) => Number(steps.some(row => row.kind === 'work')
  && !steps.some(row => row.id === 'execution:worker') && snapshot.plan.stages.some(row => row.id === 'execution:worker' && row.reason.code === 'setup.execution.noWorkKind'));
export const firstSignedInHost = (snapshot: OnboardingSnapshot): string | null => snapshot.hosts.find(row => row.cli === 'found' && row.login === 'found')?.id ?? null;
/** One answer/apply at a time. Reobserve changes applicability, while the answered prefix remains counted. */
export function createOnboardingSession(port: OnboardingPort, initial: OnboardingSnapshot, revisit = false, focus?: OnboardingFocus, signal?: AbortSignal) {
  let snapshot = initial, answers = { ...initial.answers }, completed: string[] = [], shown = 0, folded = 0, folding = 0, pendingFold = false, back = false;
  const deferred = new Set<string>();
  const model = (): OnboardingPresentation => {
    const steps = onboardingSteps({ ...snapshot, deferred: [...snapshot.deferred, ...deferred] }, revisit)
      .filter(row => !completed.includes(row.id) && !deferred.has(row.id) && (typeof focus === 'object' ? row.id === focus.step : focus === 'model' ? row.id === 'core:model'
        : focus !== 'workers' || row.kind === 'work' || row.kind === 'ready' || /^(work|execution):/u.test(row.id)));
    // A step that leaves the list unseen (the image card counted ahead for a deferred work card) counts as done; the total comes down only by folded steps (below).
    // Acceptance walk A3 (E9): a work card that offers a connected subscription also confirms the ready writes (R8f, one card) and needs no image
    // card, so neither is counted as a step of its own that the counter then skips. "Change" to a host CLI adds them back (the total may grow).
    const offersSubscription = steps.some(row => row.kind === 'work') && !snapshot.admittedProviders?.length && (snapshot.connections ?? []).some(row => !row.governedUse);
    const foldsReady = Number((offersSubscription || pendingFold) && steps.some(row => row.kind === 'ready')), image = awaitedImage(snapshot, steps);
    // A subscription connected during this session (the model card's provider step) folds steps already counted: the total comes down by exactly them.
    const fold = foldsReady + (offersSubscription ? image : 0); shown = Math.max(0, shown - Math.max(0, fold - folding)); folding = fold;
    const remaining = steps.length - foldsReady + (offersSubscription ? 0 : image), total = Math.max(shown, completed.length - folded + remaining);
    shown = total;
    return { schemaVersion: 1, steps, completed: total - remaining, total, snapshot };
  };
  // Settling forgets settled deferrals and reconciles parked intents on the current snapshot (no second observation at open).
  const settle = async () => {
    const open = openDeferrals(snapshot), settled = snapshot.deferred.filter(id => !open.includes(id));
    // Astra 2862 R1: a launch that ended (`signal`, e.g. its shell closed) starts no settle write.
    if (settled.length && port.settle) { signal?.throwIfAborted(); await port.settle(settled); snapshot = { ...snapshot, deferred: snapshot.deferred.filter(id => !settled.includes(id)) }; }
    const pending = [];
    for (const intent of snapshot.pending) { if (['parked', 'released'].includes(intent.status)) signal?.throwIfAborted(); pending.push(['parked', 'released'].includes(intent.status) ? await port.reconcile(intent) : intent); }
    snapshot = { ...snapshot, pending }; answers = { ...snapshot.answers, ...answers }; return model();
  };
  const refresh = async () => { snapshot = await port.observe(answers); return settle(); };
  const closeFold = (step: OnboardingStep) => { if (!pendingFold || step.kind !== 'ready') return false; folded += 1; pendingFold = false; return true; };
  return { model, refresh, settle, adding: () => typeof focus === 'object' && focus.add === true,
    answer: async (stage: string, value: unknown) => { answers[stage] = value; return refresh(); },
    /** `foldsNext`: this card's answer also confirms the ready step that follows (a subscription choice), which stays uncounted until it settles. */
    finish: async (step: OnboardingStep, foldsNext = false) => { completed = [...completed, step.id]; pendingFold = closeFold(step) ? false : foldsNext; return refresh(); },
    /** A step settled by the card before it (the ready writes a subscription choice confirms): done, but not a step of its own in the count. */
    finishFolded: async (step: OnboardingStep) => { completed = [...completed, step.id]; closeFold(step); return refresh(); },
    /** Walk B2: a folded ready step whose writes did not settle with the choice shows its own card as the continuation of that choice (no number of
     * its own) and stays folded until it is finished or put off, so the total never grows back. */
    folding: () => pendingFold,
    defer: async (step: OnboardingStep) => {
      // Walk A6 A1.5: Esc on a card chosen on the finished-setup screen goes back to that screen: nothing is put off, so nothing is written.
      if (typeof focus === 'object') back = true;
      else { await port.assertPerson(); await port.defer(step.id, snapshot.plan.planDigest); }
      deferred.add(step.id); completed = [...completed, step.id]; closeFold(step); return model();
    },
    /** A card chosen on the finished-setup screen was left (Esc): /setup shows that screen again. */
    back: () => back,
  };
}

const PRESENTATION_TITLES: Readonly<Record<string, string>> = { 'onboarding:budget': 'onboarding.budget.question', 'permissions:start-mode': 'onboarding.permissions.title',
  'onboarding:first-task': 'onboarding.firstTask.title', 'onboarding:worker-ready': 'onboarding.ready.title', 'permissions:owner-rights': 'onboarding.rights.title', 'permissions:ai-execution': 'setup.aiExecution.title' };
/** The title of the card a step id opens, in the person's words. */
export const onboardingStepTitle = (id: string, snapshot: OnboardingSnapshot, locale: Locale) => onboardingMessage(snapshot.plan.stages.find(stage => stage.id === id)?.title
  // Walk B2: the worker-ready card is titled by its first stage ("Execution settings"); a notice names the card the person saw.
  ?? (id === presentation.workerReady.id ? workerReadyStages(snapshot.plan.stages)[0]?.title : undefined) ?? PRESENTATION_TITLES[id] ?? (id.startsWith('parked:') ? 'onboarding.parked.title' : id), {}, locale);
/** Owner 251: nothing is open (no first-open step, deferred ones included) and a usable chat model is chosen; /setup then shows one screen. */
export const setupFinished = (snapshot: OnboardingSnapshot) => snapshot.modelUsable && !!snapshot.observation.model.selection && onboardingSteps({ ...snapshot, deferred: [] }).length === 0;

export function deferredOnboardingNotice(input: OnboardingSnapshot, locale: Locale): string | null {
  const done = input.deferred.includes(FIRST_TASK_DONE), snapshot = { ...input, deferred: openDeferrals(input).filter(id => id !== FIRST_TASK_DONE && !(done && id === 'onboarding:first-task')) }; // AYSE-R2-04
  if (!snapshot.deferred.length) return null;
  return t('onboarding.deferredLine', { stages: snapshot.deferred.map(id => onboardingStepTitle(id, snapshot, locale)).join(', ') }, locale);
}
