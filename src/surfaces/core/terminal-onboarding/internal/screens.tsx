import { randomUUID } from 'node:crypto';
import { workerImageQuestion, workerImageProgress } from './worker-image.js';
import type { WorkerImageState } from '#engine/index.js';
import { onboardingMessage } from './message.js';
import { headlessGovernedUseText, shellCommand, t, ErrorRegistry } from '#platform/index.js';
import { type CliCardIo } from '#surfaces/core/cli-human/index.js';
import { CLEAR_VISIBLE_SCREEN } from '#surfaces/core/terminal-host/index.js';
import type { FirstTaskIntent, OnboardingFocus, OnboardingPort, OnboardingSnapshot, OnboardingUi } from './contract.js';
import { createOnboardingSession, firstSignedInHost, FIRST_TASK_DONE, onboardingStepTitle, onboardingSteps, setupFinished, workerReadyStages } from './session.js';
import { askOnboardingQuestion, type OnboardingCardIo, type QuestionAnswer } from './question.js';
import { welcomeScreen } from './first-task.js';
export { welcomeScreen };
import { guideScreen } from './guides.js';
import { settleOnboardingReady } from './ready.js';
import { firstCommitScreen } from './first-commit.js';
import presentation from './presentation.json' with { type: 'json' };
const PARTS: Readonly<Record<string, (locale: CliCardIo['locale']) => string>> = { 'execution:worker-settings': locale => t('onboarding.ready.part.settings', {}, locale),
  'work:kind': locale => t('onboarding.ready.part.kind', {}, locale), 'work:pool': locale => t('onboarding.ready.part.pool', {}, locale) };
const partWritten = (io: CliCardIo) => (id: string) => { const line = PARTS[id]?.(io.locale); if (line) ((io.stdout ?? process.stdout) as NodeJS.WriteStream).write(`${line}\n`); };
/** The same session drives first open and /setup; no Workline/composer is mounted in this loop. */
export async function runOnboardingSession(port: OnboardingPort, ui: OnboardingUi, io: CliCardIo, revisit = false, focus?: OnboardingFocus, conversationNotice?: string): Promise<FirstTaskIntent | null> {
  if (io.signal?.aborted) return null;
  // Walk A6 A1.5, A7 E7-3: /setup from the workline would draw on the main screen, whose rows and scrollback still hold the first open's cards. It
  // draws on its own alternate screen instead (as the workline does) and leaves it on every return, so only this /setup's cards are seen; its
  // result lines reach the workline through `said`.
  const out = (io.stdout ?? process.stdout) as NodeJS.WriteStream, own = revisit && out.isTTY === true;
  if (own) out.write(`${ALTERNATE_SCREEN_ENTER}${CLEAR_VISIBLE_SCREEN}`);
  try { return await runSession(port, ui, io, revisit, focus, conversationNotice); } finally { if (own) out.write(ALTERNATE_SCREEN_LEAVE); }
}
const ALTERNATE_SCREEN_ENTER = '\u001b[?1049h', ALTERNATE_SCREEN_LEAVE = '\u001b[?1049l';
async function runSession(port: OnboardingPort, ui: OnboardingUi, io: CliCardIo, revisit: boolean, focus: OnboardingFocus | undefined, conversationNotice: string | undefined): Promise<FirstTaskIntent | null> {
  let prepared = await prepareOnboardingSession(port, revisit, focus);
  if (!revisit || focus || !setupFinished(prepared.snapshot)) return prepared.show(ui, io, conversationNotice);
  // Owner 251: /setup on a finished install is one screen; a chosen step, or another coding CLI, opens only that card. Walk A6 A1.5: Esc on that card
  // goes back to this screen (observed again), writing nothing; Ctrl+C closes /setup.
  for (;;) {
    const steps = onboardingSteps(prepared.snapshot, true), locale = io.locale, file = port.uncommittedInstructions ? await port.uncommittedInstructions().catch(() => null) : null;
    const answer = await askOnboardingQuestion({ title: t('onboarding.done.title', {}, locale), step: 0, total: 0,
      body: [t('onboarding.done.body', { scope: prepared.snapshot.observation.folder.configuredScope ?? '-' }, locale),
        ...prepared.snapshot.plan.stages.filter(row => row.id === 'work:kind' && ['setup.work.cliGap', 'setup.work.cliGapUnchecked'].includes(row.reason.code)).map(row => onboardingMessage(row.reason.code, row.reason.params, locale)),
        // Walk A5 #10: the instruction file setup wrote is not committed (workers read committed files only): the screen keeps the commit line.
        ...file ? [t('onboarding.instructions.uncommitted', { file }, locale), `${shellCommand(['git', 'add', file])} && ${shellCommand(['git', 'commit', '-m', t('onboarding.instructions.commitMessage', { file }, locale)])}`] : [],
        // A connection outside deckent's state keeps its limit and next step on this screen too (CARD-156).
        ...(prepared.snapshot.observation.model.externalConnections ?? []).flatMap(id => { const limit = headlessGovernedUseText(locale, id); return [`${id} · ${limit.text}`, limit.next]; })],
      choices: [...steps.map(step => ({ id: step.id, label: t('onboarding.done.review', { step: onboardingStepTitle(step.id, prepared.snapshot, locale) }, locale) })),
        ...steps.some(step => step.kind === 'work') ? [{ id: 'add', label: t('onboarding.work.add', {}, locale) }] : []] }, io);
    const work = steps.find(step => step.kind === 'work'), picked = answer.id === 'add' && work ? { step: work.id, add: true } : steps.some(step => step.id === answer.id) ? { step: answer.id } : null;
    if (!picked || io.signal?.aborted) return null;
    // The same settled observation (one per open) drives the chosen card.
    const session = createOnboardingSession(port, prepared.snapshot, true, picked, io.signal);
    await session.settle();
    const intent = await showOnboardingSession(session, port, ui, io, conversationNotice);
    if (intent || !session.back() || io.signal?.aborted) return intent;
    prepared = await prepareOnboardingSession(port, true);
  }
}
/** alpha.60 B: the half of an open that draws nothing — the person check, the one observation and its settle — so the opening runs it after the
 * first frame and knows how many steps wait (`total`, 0: none) before a card takes the terminal; `show` runs the cards of that same session. */
export async function prepareOnboardingSession(port: OnboardingPort, revisit = false, focus?: OnboardingFocus, signal?: AbortSignal) {
  await port.assertPerson();
  // One observation per open: settling writes (forgotten deferrals, reconciled intents) and the settled snapshot is the one shown and shared.
  // A closed terminal (`signal`) ends the observation and starts no settle write.
  const observed = await port.observe({}, signal); signal?.throwIfAborted();
  const session = createOnboardingSession(port, observed, revisit, focus, signal), model = await session.settle();
  const welcome = !focus && !model.snapshot.deferred.includes(FIRST_TASK_DONE);
  return { total: model.steps.length ? model.total : 0, welcome, snapshot: model.snapshot, /** The steps still open now. */ left: () => session.model().steps.length,
    show: (ui: OnboardingUi, io: OnboardingCardIo, conversationNotice?: string) => showOnboardingSession(session, port, ui, io, conversationNotice, welcome) };
}
async function showOnboardingSession(session: ReturnType<typeof createOnboardingSession>, port: OnboardingPort, ui: OnboardingUi, io: OnboardingCardIo, conversationNotice?: string, welcome = false): Promise<FirstTaskIntent | null> {
  let shown = false;
  // REVISE 4007: a bound kind whose worker activation waits (approval, continuing command) or failed (its code) is told on its own card.
  // Esc (later) and Ctrl+C (exit) on it are the person's answer, as on every other card here (REVISE 4011).
  const activationNotice = (question: Parameters<typeof askOnboardingQuestion>[0]) => async (lines: readonly string[]): Promise<'continue' | 'later' | 'exit'> => {
    const answer = await askOnboardingQuestion({ ...question, title: t('setup.work.kindTitle', {}, io.locale), body: [...lines], choices: [{ id: 'continue', label: t('onboarding.session.continue', {}, io.locale) }] }, io);
    return answer.id === 'exit' ? 'exit' : answer.id === 'later' ? 'later' : 'continue';
  };
  // A model connected but not chosen: Continue on the model card leads to the /model chooser once the session's cards end (the Workline holds it).
  let chooseModel: FirstTaskIntent | null = null;
  // Acceptance walk B2 (R1): a refused worker-ready write is not a finished setup: the session ends without the "Let's start" welcome.
  let readyRefused = false;
  const watched = <T extends Readonly<{ status: string }>>(result: T): T => { if (result.status === 'refused') readyRefused = true; return result; };
  const readyPort: OnboardingPort = { ...port, apply: async (...args: Parameters<OnboardingPort['apply']>) => watched(await port.apply(...args)) };
  const readyUi: OnboardingUi = { ...ui, foreground: async stage => watched(await ui.foreground(stage)) };
  // Right after the provider step the model observation may still count no connection while the subscription list already holds it (walk A3).
  const connectedNotChosen = (snapshot: OnboardingSnapshot) => (snapshot.observation.model.connections > 0 || (snapshot.connections ?? []).length > 0) && !snapshot.observation.model.selection;
  const say = ui.said ?? ((line: string) => { ((io.stdout ?? process.stdout) as NodeJS.WriteStream).write(`${line}\n`); });
  // Walk A6 6 (E-4): a connected, unchosen chat model is offered on one card that continues the model step (same number); every answer says one line.
  const offerChat = async (question: Parameters<typeof askOnboardingQuestion>[0]): Promise<'used' | 'chooser' | 'later' | 'exit' | null> => {
    const offer = await ui.chatOffer?.().catch(() => null), locale = io.locale;
    if (!offer || io.signal?.aborted) return null;
    let result = null as Readonly<{ used: boolean; text: string }> | null;
    const answer = await askOnboardingQuestion({ ...question, title: t('onboarding.chat.title', {}, locale), body: [t('onboarding.chat.body', { model: offer.model }, locale)], initial: 'use',
      choices: [{ id: 'use', label: t('onboarding.chat.use', { model: offer.model }, locale) }, { id: 'other', label: t('onboarding.chat.other', {}, locale) }, { id: 'later', label: t('onboarding.chat.later', {}, locale) }] },
    io, async picked => { if (picked.id === 'use') result = await offer.use(); }).catch((error: unknown) => {
      result = { used: false, text: t('onboarding.chat.notSaved', { reason: error instanceof Error ? error.message : String(error) }, locale) }; return { id: 'use' }; });
    if (answer.id === 'exit') return 'exit';
    say(answer.id === 'use' ? result?.text ?? t('onboarding.chat.notChosen', {}, locale) : answer.id === 'other' ? t('onboarding.chat.chooser', {}, locale) : t('onboarding.chat.notChosen', {}, locale));
    return answer.id === 'use' ? result?.used ? 'used' : 'later' : answer.id === 'other' ? 'chooser' : 'later';
  };
  const modelChooser = (snapshot: OnboardingSnapshot): FirstTaskIntent => ({ commandId: `setup-model-${randomUUID()}`, scopeId: snapshot.observation.folder.configuredScope ?? '',
    folder: snapshot.folder, intent: '/model', destination: 'command' });
  while (!io.signal?.aborted) {
    const model = session.model(), step = model.steps[0], locale = io.locale;
    if (!step) {
      if (!shown) ui.observed?.(model.snapshot);
      if (chooseModel && !io.signal?.aborted) return chooseModel;
      if (!welcome || readyRefused || io.signal?.aborted) return null;
      const result = await welcomeScreen(model, io, conversationNotice);
      // R3d: the marker records a welcome that was shown (a usable model); a welcome marker never discards the person's explicit choice.
      if (!io.signal?.aborted && model.snapshot.modelUsable) await port.defer(FIRST_TASK_DONE, model.snapshot.plan.planDigest).catch(() => undefined);
      return result;
    }
    shown = true;
    if (step.kind === 'budget' || step.kind === 'permissions' || step.kind === 'rights' || step.kind === 'execution') {
      try {
        const result = await guideScreen(model, step.kind, port, io, ui.said);
        if (result === 'exit') return null;
        if (result === 'later') await session.defer(step); else await session.finish(step);
      } catch (error) {
        const feedback = await askOnboardingQuestion({ title: t('onboarding.session.blocked', {}, locale), step: model.completed + 1, total: model.total,
          body: [error instanceof Error ? error.message : t('onboarding.session.waiting', {}, locale)], choices: [] }, io);
        if (feedback.id === 'exit') return null;
        await session.defer(step);
      }
      continue;
    }
    const stage = step.stages[0], pending = step.pending;
    const title = pending ? t('onboarding.parked.title', {}, locale) : stage ? onboardingMessage(stage.title, {}, locale) : '';
    const body = stage ? [onboardingMessage(stage.reason.code, stage.reason.params, locale)] : pending ? [pending.status === 'starting' ? t('onboarding.parked.unknown', {}, locale) : pending.status === 'released' ? t('onboarding.parked.released', {}, locale) : ErrorRegistry.createError(pending.fact.reason, { locale, params: pending.fact.params }).message] : [];
    if (stage?.reason.code === 'setup.work.workerMissing' && stage.cli) body.push(shellCommand(stage.cli));
    const externalConnections = model.snapshot.observation.model.externalConnections;
    if (stage?.id === 'core:model' && externalConnections?.length) {
      for (const id of externalConnections) {
        const limit = headlessGovernedUseText(locale, id);
        body.push(`${id} · ${limit.text}`, limit.next);
      }
    }
    const stages = model.snapshot.plan.stages, pool = stages.find(row => row.id === 'work:pool');
    const poolNeedsKind = pool?.reason.code === 'setup.work.poolNeedsKind';
    const readyStage = poolNeedsKind && stages.some(row => row.id === presentation.workerReady.after) ? workerReadyStages(stages)[0] : undefined;
    const poolStep = readyStage && onboardingMessage(readyStage.title, {}, locale);
    if (poolNeedsKind && stage?.id === 'core:model' && model.steps.some(row => row.kind === 'work')) {
      body.push(t('setup.work.poolWizardModel', { next: t('onboarding.session.continue', {}, locale) }, locale));
    }
    // Walk A5 #10: the instruction file setup wrote is not committed, and workers read committed files only: say so with the exact commit line.
    if ((stage?.id === 'coding:first-commit' || stage?.id === 'instructions:bridges') && stage.state === 'done' && port.uncommittedInstructions) {
      const file = await port.uncommittedInstructions().catch(() => null);
      if (file) body.push(t('onboarding.instructions.uncommitted', { file }, locale), `${shellCommand(['git', 'add', file])} && ${shellCommand(['git', 'commit', '-m', t('onboarding.instructions.commitMessage', { file }, locale)])}`);
    }
    if (stage?.id === 'core:model' || step.kind === 'work' || step.kind === 'ready') {
      if (pool?.reason.code === 'setup.work.firstWorkerPool') body.push(t('doctor.firstWorker.pool', {}, locale), ...(pool.cli ? [shellCommand(pool.cli)] : []));
    }
    if (step.kind === 'ready' && model.snapshot.ready) {
      const ready = model.snapshot.ready;
      body.push(...ready.connection ? [t('onboarding.ready.connectionBody', {}, locale), t('onboarding.ready.connection', { provider: ready.provider ?? '-' }, locale)]
        : [t('onboarding.ready.body', {}, locale), t('onboarding.ready.image', { provider: ready.provider ?? '-', image: ready.imageId ?? '-' }, locale),
          t('onboarding.ready.fallback', { before: ready.fallbackBefore ?? '-', after: ready.fallbackAfter ?? '-' }, locale)]);
      const connection = model.snapshot.connections?.find(row => row.id === ready.connection && row.governedUse);
      if (connection) {
        const limit = headlessGovernedUseText(locale, connection.channelId);
        body.push(limit.text, limit.next);
      }
    }
    const question = { title, body, step: session.continues(step) ? 0 : model.completed + 1, total: model.total,
      choices: pending ? [...(pending.status === 'released' ? [{ id: 'start', label: t('onboarding.parked.start', {}, locale) }] : []),
        ...(pending.status === 'starting' ? [{ id: 'reconcile', label: t('onboarding.parked.reconcile', {}, locale) }] : [{ id: 'cancel', label: t('onboarding.parked.cancel', {}, locale) }])]
        : [{ id: 'continue', label: t('onboarding.session.continue', {}, locale) }] };
    let choice: QuestionAnswer;
    if (step.kind === 'work') {
      const rows = model.snapshot.hosts.filter(row => !model.snapshot.admittedProviders?.includes(row.id)), admitted = model.snapshot.admittedProviders ?? [];
      // F2-13: the system assigns the worker model per WorkClass, so one eligible choice per CLI is enough.
      const provider = firstSignedInHost({ ...model.snapshot, hosts: rows }), connections = (model.snapshot.connections ?? []).filter((row, index, all) =>
        row.governedUse || all.findIndex(other => !other.governedUse && other.provider === row.provider) === index);
      const uncertain = model.snapshot.hosts.some(row => row.cli === 'unknown' || row.cli === 'found' && row.login === 'unknown');
      const picker = { title: firstSignedInHost(model.snapshot) ? t('onboarding.work.none', {}, locale) : uncertain ? t('onboarding.work.notReady', {}, locale) : model.snapshot.hosts.some(row => row.cli === 'found') ? t('onboarding.work.unsigned', {}, locale) : t('onboarding.work.missing', {}, locale),
        body: [...body, t('onboarding.work.explain', {}, locale), ...(poolStep && provider ? [t('setup.work.poolWizardPicker', { poolStep }, locale)] : [])], choices: rows.map(row => {
          const ready = row.cli === 'found' && row.login === 'found', guidance = presentation.cliGuidance.find(entry => entry.id === row.id);
          const status = ready ? t('onboarding.work.available', {}, locale) : row.cli === 'absent' ? t('onboarding.work.cliMissing', {}, locale)
            : row.cli === 'found' && row.login === 'absent' ? t('onboarding.work.loginMissing', {}, locale) : t('onboarding.work.unknown', {}, locale);
          return { id: row.id, label: `${row.id} · ${status}`,
            disabled: !ready, detail: !ready && guidance ? [t('onboarding.work.install', { cli: row.id, page: guidance.installPage }, locale),
              t('onboarding.work.signIn', { command: guidance.signIn }, locale), t('onboarding.work.return', {}, locale)] : [] };
        }) };
      // R3a: a connected subscription is offered first (a worker without Docker or a token); a host CLI on Docker stays under Change.
      const allEligible = connections.every(row => !row.governedUse), consent = t('onboarding.ready.connectionBody', {}, locale);
      const next = t('onboarding.session.continue', {}, locale);
      const workBody = (cli: string) => poolStep ? [...body, t('setup.work.poolWizardWork', { cli, next, poolStep }, locale)] : body;
      const offer = connections.length ? { title: allEligible ? t('onboarding.work.connection', {}, locale)
        : connections.some(row => !row.governedUse) ? t('setup.work.kindTitle', {}, locale) : t('headless.governedUse.notReady', {}, locale),
        body: [...body, ...(poolNeedsKind && connections.some(row => !row.governedUse) ? [t('setup.work.poolWizardSubscription', {}, locale)] : []),
          ...(allEligible ? [consent] : [])], choices: connections.map(row => {
        const id = `connection:${row.id}`;
        if (!row.governedUse) return { id, label: t('onboarding.work.useSubscription', { cli: row.provider }, locale), detail: allEligible ? [] : [consent] };
        const limit = headlessGovernedUseText(locale, row.channelId);
        return { id, label: `${row.id} · ${t('headless.governedUse.notReady', {}, locale)}`, disabled: true, detail: [limit.text, limit.next] };
      }) }
        : provider ? { title: t('onboarding.work.selected', { cli: provider }, locale), body: workBody(provider), choices: [{ id: provider, label: next }] } : picker;
      // BeUser M-28: a kind already set up (revisit) is kept by default; adding another CLI is the explicit second choice.
      choice = admitted.length && step.stages[0]?.state === 'done' ? session.adding() ? { id: 'change' } : await askOnboardingQuestion({ ...question, body, title: t('onboarding.work.configured', { cli: admitted.join(', ') }, locale),
        choices: [{ id: 'keep', label: t('onboarding.session.continue', {}, locale) }, { id: 'change', label: t('onboarding.work.add', {}, locale) }] }, io) : await askOnboardingQuestion({ ...question, title: offer.title, body: offer.body,
        choices: [...offer.choices, ...(provider || connections.length ? [{ id: 'change', label: t('onboarding.work.change', {}, locale) }] : [])] }, io);
      if (choice.id === 'keep') { await session.finish(step); continue; }
      const connection = connections.find(row => choice.id === `connection:${row.id}`);
      if (connection) {
        // Walk B2: the writes behind this choice take 20-30 s; one progress line says what runs (never a blank screen).
        ((io.stdout ?? process.stdout) as NodeJS.WriteStream).write(`${t('onboarding.ready.working', { cli: connection.provider }, locale)}\n`);
        const answered = await session.answer('work:kind', { connection: connection.id });
        if (answered.snapshot.plan.stages.some(row => row.id === 'work:kind' && row.reason.code === 'setup.work.governedUseBlocked')) continue;
        await session.finish(step);
        // R8f: choosing the subscription also confirms the worker-ready writes (one card, not two in a row); a refusal leaves the ready card to show.
        const ready = session.model().steps[0];
        const settled = ready?.kind === 'ready' ? await settleOnboardingReady(readyPort, readyUi, session.refresh, async () => false, true, activationNotice(question), partWritten(io)).catch(() => false) : false;
        if (settled === 'exit') return null;
        if (settled === true && ready) {
          // Acceptance walk A3 (E9): the one card that wrote the kind, the Git setting and the pool says so in one result line.
          ((io.stdout ?? process.stdout) as NodeJS.WriteStream).write(`${t('onboarding.ready.result', { cli: connection.provider }, locale)}\n`);
          await session.finish(ready);
        }
        continue;
      }
      const changing = choice.id === 'change';
      if (changing) choice = await askOnboardingQuestion({ ...question, ...picker }, io);
      if (changing && rows.some(row => row.id === choice.id && row.cli === 'found' && row.login === 'found')) {
        const selected = choice.id;
        const confirmed = await askOnboardingQuestion({ ...question, title: t('onboarding.work.selected', { cli: selected }, locale), body: workBody(selected),
          choices: [{ id: selected, label: next }] }, io);
        choice = confirmed;
      }
      if (rows.some(row => row.id === choice.id && row.cli === 'found' && row.login === 'found')) {
        await session.answer('work:kind', choice.id); await session.finish(step); continue;
      }
    } else if (stage?.id === 'execution:worker') {
      const worker = (model.snapshot.observation.families?.['execution'] as { worker?: { acquisition?: WorkerImageState | null; image?: string; configured?: string | null } } | undefined)?.worker;
      if (worker?.acquisition && ['requested', 'waiting-docker', 'acquiring'].includes(worker.acquisition.phase)) {
        const progress = await askOnboardingQuestion({ ...question, title: t('setup.workerImage.card.progress', {}, locale),
          body: workerImageProgress(worker.acquisition, locale), choices: [{ id: 'continue', label: t('onboarding.session.continue', {}, locale) }] }, io);
        if (progress.id === 'exit') return null;
        await session.finish(step); continue;
      }
      if (worker?.configured && worker.image !== 'missing' && worker.image !== 'present') {
        choice = await askOnboardingQuestion({ ...question, choices: [] }, io);
      } else {
        const provider = model.snapshot.answers['work:kind'];
        if (typeof provider !== 'string') { await session.defer(step); continue; }
        try {
          const preview = await port.previewConsent(provider);
          const asked = workerImageQuestion(preview, locale, worker?.image === 'missing' ? worker.configured ?? undefined : undefined), interrupted = worker?.acquisition?.code === 'WORKER_IMAGE_BUILD_INTERRUPTED'; // BeUser D-01
          choice = await askOnboardingQuestion({ ...question, ...asked, body: [...(interrupted ? [t('setup.workerImage.card.interrupted', {}, locale)] : []), ...asked.body] }, io);
          if (choice.id === 'exit') return null;
          if (choice.id === 'later') { await session.defer(step); continue; }
          const selected = preview.images?.find(image => image.imageId === choice.id && image.ready);
          if (choice.id !== 'consent' && !selected) continue;
          await port.consent(provider, preview.digest, selected?.imageId);
          if (!selected && (await askOnboardingQuestion({ ...question, title: t('setup.workerImage.card.progress', {}, locale), body: [t('setup.workerImage.card.started', {}, locale)],
            choices: [{ id: 'continue', label: t('onboarding.session.continue', {}, locale) }] }, io)).id === 'exit') return null; // BeUser D-01: say it started and where to watch
          await session.finish(step); continue;
        } catch (error) {
          const feedback = await askOnboardingQuestion({ ...question, title: t('onboarding.session.blocked', {}, locale),
            body: [error instanceof Error ? error.message : t('onboarding.session.waiting', {}, locale)], choices: [] }, io);
          if (feedback.id === 'exit') return null;
          await session.defer(step); continue;
        }
      }
    } else choice = await askOnboardingQuestion({ ...question, ...(stage?.state === 'blocked' ? { choices: [] } : {}) }, io);
    if (choice.id === 'exit') return null;
    if (choice.id === 'later') { await session.defer(step); continue; }
    try {
      if (pending && choice.id === 'cancel') { await port.cancel(pending); await session.finish(step); continue; }
      if (pending) return { commandId: pending.command.commandId, scopeId: pending.command.scopeId, folder: model.snapshot.folder, intent: pending.command.intent, pending };
      else if (stage?.id === 'coding:first-commit') {
        const result = await firstCommitScreen(port, model, io, stage.operation?.id === 'coding.first-commit-recovery');
        if (result === 'exit') return null;
        if (result === 'later') { await session.defer(step); continue; }
      }
      else if (stage?.id === 'core:model' && connectedNotChosen(model.snapshot)) {
        const offered = await offerChat(question);
        if (offered === 'exit') return null;
        if (offered === 'used') { await session.finish(step); continue; }
        if (offered !== 'later') chooseModel = modelChooser(model.snapshot);
        await session.defer(step); continue;
      }
      // Walk A4 / round 7: a chosen model's card (done) continues to the /model chooser too, never the provider list.
      else if (stage?.id === 'core:model' && stage.state === 'done' && model.snapshot.observation.model.selection) chooseModel = modelChooser(model.snapshot);
      else if (stage?.id === 'core:model') {
        await ui.provider();
        // Leaving the provider choice without a usable model is the same persistent Later as on the model card. Acceptance walk A3 (E10): a model
        // connected there but not chosen yet is chosen in the same flow: the /model chooser opens when the cards end.
        // Walk A7 E7-2: the offer that follows the model card continues it unnumbered (the model card already showed this step's number).
        const after = (await session.refresh()).snapshot, offered = connectedNotChosen(after) ? await offerChat({ ...question, step: 0 }) : 'used';
        if (offered === 'exit') return null;
        if (offered === null || offered === 'chooser') chooseModel = modelChooser(after);
        if (!after.modelUsable) { await session.defer(step); continue; }
      }
      else if (stage?.id === 'instructions:bridges' && stage.state !== 'done') await ui.instructions(); // walk A4: existing files are kept; no empty preview card
      else if (step.kind === 'ready') {
        ((io.stdout ?? process.stdout) as NodeJS.WriteStream).write(`${t('onboarding.ready.working', { cli: model.snapshot.ready?.provider ?? '-' }, locale)}\n`);
        let exited = false; // Ctrl+C, or typing on a card of the opening: ends the session and defers nothing
        const settled = await settleOnboardingReady(readyPort, readyUi, session.refresh, async preview => {
          const { id } = await askOnboardingQuestion({ ...question, title: t('onboarding.profile.title', {}, locale),
            body: [t('onboarding.profile.body', { profile: preview.profile, image: preview.image, provider: preview.provider, kind: preview.kind }, locale)], choices: [{ id: 'apply', label: t('onboarding.session.continue', {}, locale) }] }, io);
          exited = id === 'exit'; return id === 'apply'; },
          false, activationNotice(question), partWritten(io));
        if (settled === 'exit' || exited) return null;
        if (!settled) { await session.defer(step); continue; }
      } else if (stage?.operation) {
        const result = await ui.foreground(stage);
        if (result.status !== 'applied') { await session.defer(step); continue; }
      }
      if (io.signal?.aborted) return null;
      await session.finish(step);
    } catch (error) {
      const feedback = await askOnboardingQuestion({ ...question, title: t('onboarding.session.blocked', {}, locale),
        body: [error instanceof Error ? error.message : t('onboarding.session.waiting', {}, locale)], choices: [] }, io);
      if (feedback.id === 'exit') return null;
      await session.defer(step);
    }
  }
  return null;
}
