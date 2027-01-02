import { isDeepStrictEqual } from 'node:util';
import { assertWorkText, type ToolErrorClass } from '#capabilities/index.js';
import { AI_PROPOSAL_REGISTRY, agentTurnStreamEventSchema, type AgentToolOutcome, type AgentToolSpec, type AgentTurnStreamEvent, type BrainPlanCommand, type BrainPlanObserver, type BrainPlanProgress } from '#domain/index.js';
import { agentTurnWorkCommand, AI_PROPOSAL_TOOL_SPECS, aiProposalToolSpecs, agentToolResult, aiProposalToolDecision, AuditApplication, awaitAgentToolApproval, isDefiniteRefusal, isRunIntentResult, planAiProposal, verifyApproval, type AgentTurnStore, type RunPackageCardCheck, type RunPlanningResult } from '#engine/index.js';
import { openLocalIntegrityAuthority, openReadOnlyAuditStore, openSqliteApprovalStore, withMcpPrincipal, type LocalPeerIdentity } from '#adapters/index.js';
import { globalConfigOptions, CodedError, ErrorRegistry, workTurnNote, sha256, SystemTrustedClock, t, type ConfigLoadOptions, type KnownSecretSnapshot, type Locale } from '#platform/index.js';
import { createConfiguredConfigApplication, resolveConfiguredConfigPrincipal } from '#composition/core/config/index.js';
import { loadPeerInvocationContext } from '#composition/core/model-invocation/index.js';
import type { createChatSameTurnPlanning } from './same-turn.js';

type ApprovalCard = Extract<AgentTurnStreamEvent, { kind: 'approval.requested' }>;
type Emit = (event: Extract<AgentTurnStreamEvent, { kind: 'approval.requested' | 'approval.settled' | 'work' | 'text' }>) => void;
type Plan = (command: BrainPlanCommand, signal: AbortSignal, observe: BrainPlanObserver, checkPackageCard: RunPackageCardCheck) => Promise<RunPlanningResult>;
type SameTurnProposal = Pick<NonNullable<ReturnType<typeof createChatSameTurnPlanning>>, 'prepare' | 'finalize' | 'admit' | 'callId' | 'invocationId' | 'chosenBrain'>;
/** The card and choice presentation the CLI host lends the service (composition never imports surfaces; the SDK entry stays surface-free). */
export interface AgentProposalViews {
  readonly cardLines: (result: RunPlanningResult, locale: Locale, pool?: undefined,
    sameTurn?: Readonly<{ invocationId: string; chosenBrain: string | null }>) => readonly string[];
  readonly schemaChoices: (schema: unknown) => readonly unknown[];
}
const said = { deny: 'the person declined; nothing was changed', expired: 'the card expired unanswered; nothing was changed', cancelled: 'the turn ended before the person answered; nothing was changed' } as const;
const codeOf = (error: unknown) => String((error as { code?: unknown } | null)?.code ?? 'failed');
const packageChatRefusal = (code: string) => code === 'CHAT_PACKAGE_APPROVAL_CARD_TOO_LARGE' || code === 'NATIVE_WORKER_PACKAGE_REVIEW_OVER_LIMIT';
// Setup instructions remain useful while admission is unknown. They do not decide admission.
const setupRefusal = (code: string) => code === 'RUN_ADMISSION_NOT_CONFIGURED' || code === 'WORKER_SETUP_PENDING';
type Params = Readonly<Record<string, string | number>> | undefined;

/** Durable refusals of a work proposal whose code is a business answer (never an uncertain outcome), with the model-facing error class. */
const KNOWN_WORK_REFUSALS: Readonly<Partial<Record<string, ToolErrorClass>>> = Object.freeze({
  RUN_PROPOSAL_BUDGET_EXCEEDED: 'limit', RUN_PROPOSAL_SOURCE_INVALID: 'session', RUN_PROPOSAL_ACTOR_MISMATCH: 'session', RUN_PROPOSAL_BUDGET_SCOPE: 'session',
  APPROVAL_CONFLICT: 'session', APPROVAL_STALE: 'session', RUN_PROPOSAL_GRAPH_INVALID: 'ordinary', RUN_PROPOSAL_WORK_CLASS_REQUIRED: 'ordinary',
  RUN_PROPOSAL_BASIS_STALE: 'ordinary', RUN_PROPOSAL_BUDGET_MISSING: 'ordinary', RUN_PROPOSAL_BUDGET_CURRENCY: 'ordinary',
  RUN_PROPOSAL_PERMISSION_UNKNOWN: 'ordinary', RUN_APPROVAL_REQUIRED: 'ordinary',
});
/** Of those, the refusals whose registered words address the proposing AI (what to resubmit), not the person. */
const AI_CORRECTABLE: ReadonlySet<string> = new Set(['RUN_PROPOSAL_SOURCE_INVALID', 'RUN_PROPOSAL_ACTOR_MISMATCH', 'RUN_PROPOSAL_BASIS_STALE', 'RUN_PROPOSAL_PERMISSION_UNKNOWN']);

/**
 * alpha.64 B + C (owner S4/S5/S6 2026-11-09): the chat turn's `propose_work`, `propose_setting` and `list_setting_choices`. Every decision and
 * application call of these tools runs as the AI actor (`withMcpPrincipal`), in the API loop too, whose turn principal is the person. The
 * proposal application requires the very card `/do` (Run create) or `/config` (config-change) opens, regardless of grants or mode; it goes to the
 * person on this turn's stream (the turn mints the decision capability for the person, never for the AI), and only the AI's same command
 * submitted again after the person's yes has an effect. A no, an expired card or an ended turn changes nothing; the model reads which.
 */
export function createAgentProposals(input: { readonly projectRoot: string; readonly options: ConfigLoadOptions; readonly peer: LocalPeerIdentity; readonly scopeId: string;
  readonly known?: KnownSecretSnapshot;
  readonly recordWorkIntent: (commandId: string, disposition?: 'refused', reason?: string) => ReturnType<AgentTurnStore['recordWorkIntent']>;
  readonly turnId: string; readonly signal: AbortSignal; readonly emit: Emit; readonly locale: Locale; /** Absent (no service plan port): `propose_work` is not offered. */ readonly plan?: Plan;
  /** Owner 379: a worker registry with direct work open: `propose_work` is described for large work only, and no answer sends the person to /do. */ readonly directWork?: boolean;
  readonly sameTurn?: SameTurnProposal | null; /** Absent: the proposal tools answer unavailable. */ readonly views?: () => Promise<AgentProposalViews> }) {
  const { projectRoot, options, peer, scopeId, signal } = input;
  const ai = () => withMcpPrincipal(() => loadPeerInvocationContext(projectRoot, scopeId, options, peer, 'write'));
  const tag = (tool: string, text: string, kind: ToolErrorClass = 'ordinary'): AgentToolOutcome => agentToolResult({ status: 'error' as const, text: `[deckent] ${tool}: ${text}` }, kind);
  const retry = input.directWork ? 'say what stopped it; the person can ask for the work again in this chat' : 'the person can start the work with /do';
  const origin = t('agent.proposal.origin', {}, input.locale);
  const refusal = (code: string, params?: Params) => ErrorRegistry.createError(code, { locale: input.locale, ...(params ? { params } : {}) });
  let workCommand: { commandId: string; uncertain: boolean; recovered?: true } | null = null;
  const commands = new Set<string>();
  const remember = (commandId: string, uncertain: boolean, recovered = false) => {
    commands.add(commandId);
    workCommand = { commandId: [...commands].join(', '), uncertain: uncertain || !!workCommand?.uncertain, ...(recovered && { recovered: true }) };
    return workCommand;
  };
  // Only the ledger can retire a dispatched command. A failed read or commit keeps its reference. `failure`: how the finished planning call ended.
  const refused = async (id: string, failure?: { reason: string; params?: Params }) => {
    const outcome = await input.recordWorkIntent(id, 'refused', failure?.reason).catch(() => 'unknown');
    if (outcome === 'refused') return null;
    const work = remember(id, outcome !== 'accepted', outcome === 'accepted');
    const note = workTurnNote(outcome === 'accepted' ? 'accepted' : 'admission', work.commandId, input.locale);
    const message = failure && setupRefusal(failure.reason) && work.uncertain ? note + ' ' + refusal(failure.reason, failure.params).message : note;
    input.emit({ kind: 'text', text: message });
    return message;
  };
  const showWorkFailure = (text: string, cause: 'notice' | 'notStarted' = 'notice') => {
    // This proposal is already proven refused: its reason stays, and an earlier job of the turn is named apart from it.
    const message = !workCommand ? text : cause === 'notice' && !workCommand.uncertain
      ? `${text}\n${t('agent.work.earlier', { command: workCommand.commandId }, input.locale)}`
      : workTurnNote(cause, workCommand.commandId, input.locale, workCommand.uncertain);
    input.emit({ kind: 'text', text: message });
    return message;
  };
  const showRefusal = (name: string, code: string, params?: Params) => {
    const { message } = refusal(code, params);
    return tag(name, showWorkFailure(message));
  };
  /** REVIEW-11 #4: a stored proposal's known refusal reaches the person too, in their words, even when the model says nothing; the step the
   * reason names (or, for a correction only the AI can make, that it may send a corrected one), and the turn's own /do line after it. */
  const refusedWork = (name: string, code: string, kind: ToolErrorClass, params?: Params) => {
    const unset = t('agent.proposal.unset', {}, input.locale);
    const reason = AI_CORRECTABLE.has(code) ? t('agent.proposal.aiCorrectable', { code }, input.locale) : refusal(code, { reason: unset, approvalId: unset, ...params }).message;
    const message = showWorkFailure(t('agent.proposal.refused', { reason }, input.locale));
    if (workCommand) return tag(name, message, kind);
    return tag(name, `error=${code}; no Run was admitted (${retry})`, kind);
  };
  function assertPackageCard(event: ApprovalCard) {
    const parsed = agentTurnStreamEventSchema.safeParse(event);
    if (parsed.success) return;
    if (parsed.error.issues.some(issue => issue.code === 'too_big' && issue.path[0] === 'preview'))
      throw refusal('CHAT_PACKAGE_APPROVAL_CARD_TOO_LARGE');
    throw refusal('NATIVE_WORKER_DEPENDENCIES_REFUSED');
  }
  function planCard(callId: string, views: AgentProposalViews, sameTurn?: Readonly<{ invocationId: string; chosenBrain: string | null }>) {
    const render = (result: RunPlanningResult) => [origin, ...views.cardLines(result, input.locale, undefined, sameTurn)].join('\n');
    let checked: string | undefined;
    return {
      check(result: RunPlanningResult, { summary, review }: Parameters<RunPackageCardCheck>[1]) {
        signal.throwIfAborted();
        const preview = checked ?? render(result);
        // The broker supplies a UUID, non-negative revision and expiry. Check the actual call id and text now.
        assertPackageCard({ kind: 'approval.requested', callId, approvalId: 'pending', revision: 0, expiresAt: 0,
          summary, preview: `${preview}\n${review}` });
        checked = preview;
      },
      preview(result: RunPlanningResult) { return checked ?? render(result); },
    };
  }
  /** The deciding rule of a run-create decision record, read through the verified audit path (seal, scope and event id) with the installation's
   * integrity key; none when the record is absent, unverifiable or names no rule (a registry gate). Display only: the card stays usable without it. */
  async function decidingRule(path: string, sqlite: Parameters<typeof openReadOnlyAuditStore>[1], integrity: Parameters<typeof verifyApproval>[1], scope: string,
    eventId: string): Promise<string | undefined> {
    try {
      const store = await openReadOnlyAuditStore(path, sqlite);
      try { const subject = new AuditApplication(store, integrity).load(scope, eventId)?.event.subject; return subject?.kind === 'authority-decision' ? subject.verdict.ruleId ?? undefined : undefined; }
      finally { store.close(); }
    } catch { return undefined; }
  }
  /** One pending approval the AI's request opened: on this turn's stream, awaited, always settled once requested. */
  async function card(callId: string, approvalId: string, preview: string) {
    const context = await ai(), integrity = await openLocalIntegrityAuthority(context.layout, context.config.approvals.keyFile, true);
    const ledger = await context.path(), journal = openSqliteApprovalStore(ledger, context.config.storage.sqlite);
    let outcome: 'allow' | 'deny' | 'expired' | 'cancelled' | 'unsettled' = 'unsettled', requested = false;
    try {
      const loaded = journal.store.load(scopeId, approvalId);
      if (!loaded) return { answer: 'expired' as const, kind: 'uncertain' as const };
      const record = verifyApproval(loaded, integrity);
      const { request } = record;
      const packages = request.schemaVersion === 3 && request.subject.kind === 'run-create' ? request.preview : undefined;
      // The card names the rule that asked: a setting's own rule, or a plan's sealed run-create decision record (read only, by the verified subject's id).
      const subject = request.schemaVersion === 1 ? null : request.subject;
      const rule = subject?.kind === 'config-change' ? subject.ruleId
        : subject?.kind === 'run-create' ? await decidingRule(ledger, context.config.storage.sqlite, integrity, scopeId, subject.decisionRecordId) : undefined;
      const event = { kind: 'approval.requested' as const, callId, approvalId, revision: record.revision, summary: request.summary,
        preview: packages ? `${preview}\n${packages.text}` : preview, expiresAt: request.expiresAt, ...(rule ? { rule } : {}) };
      // A previously stored record still needs verification before the person's decision capability is minted.
      if (packages?.cut) throw refusal('NATIVE_WORKER_DEPENDENCIES_REFUSED');
      if (packages) assertPackageCard(event);
      input.emit(event);
      requested = true;
      let kind: ToolErrorClass = 'uncertain';
      outcome = await awaitAgentToolApproval(journal.store, integrity, record, new SystemTrustedClock(), signal, 250, undefined, terminal => {
        if (terminal.request.approvalId === approvalId && terminal.request.actionDigest === record.request.actionDigest
          && terminal.request.scopeId === scopeId) kind = 'ordinary';
      });
      return { answer: outcome, kind: outcome === 'cancelled' ? 'cancelled' as const : kind };
    } finally { journal.close(); if (requested) input.emit({ kind: 'approval.settled', callId, approvalId, outcome }); }
  }
  async function choices(keyPath: string, layer: 'project' | 'global', selected = options) {
    const views = await input.views?.(); if (!views) throw new CodedError('AGENT_PROPOSAL_VIEWS_UNAVAILABLE');
    const field = (await createConfiguredConfigApplication(projectRoot, selected).inspect({ keyPath, layer })).fields[0]!;
    return { keyPath, layer, current: field.value ?? null, choices: views.schemaChoices(field.schema) };
  }
  const workCommandId = (callId: string) => agentTurnWorkCommand(scopeId, input.turnId, callId);
  let sameTurnIntent: string | null = null, declinedIntent: string | null = null;
  async function work(name: string, request: string, callId: string, args: Record<string, unknown>): Promise<AgentToolOutcome> {
    if (workCommand?.uncertain) return tag(name, workTurnNote('admission', workCommand.commandId, input.locale), 'uncertain');
    try { assertWorkText(request, 'request', input.known); }
    catch (error) { return showRefusal(name, codeOf(error), (error as { params?: Params }).params); }
    const command: BrainPlanCommand = { schemaVersion: 1, commandId: workCommandId(callId), scopeId, intent: request };
    // v31 (/do parity): the plan's progress reaches the person's terminal as `/do` shows it (planning, a Brain quota wait, the admitted Run for /tasks).
    const progress = (value: BrainPlanProgress) => { if (value.kind === 'planning') input.emit({ kind: 'work', callId, phase: 'planning', attempt: value.attempt });
      else if (value.kind === 'quota-wait') input.emit({ kind: 'work', callId, phase: 'quota-wait', untilMs: value.untilMs, attempt: value.attempt, maxAttempts: value.maxAttempts }); };
    const views = await input.views?.().catch(() => undefined);
    if (!views) return tag(name, 'unavailable');
    try { await input.recordWorkIntent(command.commandId); }
    catch {
      // No planner was called, even when the intent write itself has an unknown outcome.
      const text = t('agent.work.notStarted', {}, input.locale);
      return tag(name, showWorkFailure(text, 'notStarted'));
    }
    if (input.sameTurn) {
      progress({ kind: 'planning', attempt: 1 }); sameTurnIntent = request; // D1: named in /do if this plan never completes
      return input.sameTurn.prepare(command, args, callId, name);
    }
    const presentation = planCard(callId, views);
    const plan = () => withMcpPrincipal(() => input.plan!(command, signal, progress, presentation.check));
    progress({ kind: 'planning', attempt: 1 });
    let result = await plan();
    for (let round = 0; round < AI_PROPOSAL_REGISTRY.maxCardRounds && !isRunIntentResult(result) && result.proposal.status === 'pending' && result.proposal.approval; round++) {
      const settled = await card(callId, result.proposal.approval.approvalId, presentation.preview(result));
      if (settled.answer !== 'allow') {
        const recovery = await refused(command.commandId);
        return recovery ? tag(name, recovery, 'uncertain') : tag(name, said[settled.answer], settled.kind);
      }
      result = await plan();
    }
    if (result.run) {
      remember(command.commandId, false);
      input.emit({ kind: 'work', callId, phase: 'admitted', runId: result.run.runId });
      return { status: 'ok', text: `[deckent] ${name}: Run ${result.run.runId} was admitted and is listed in /tasks.` };
    }
    const recovery = await refused(command.commandId, isRunIntentResult(result) ? result.intent.fact : undefined);
    if (recovery) return tag(name, recovery, 'uncertain');
    if (isRunIntentResult(result)) return showRefusal(name, result.intent.fact.reason, result.intent.fact.params);
    // The durable proposal can contain any registered failure. Only known business refusal codes are ordinary.
    const reason = result.proposal.reason ?? result.proposal.status;
    if (packageChatRefusal(reason)) return showRefusal(name, reason);
    const kind = KNOWN_WORK_REFUSALS[reason];
    if (kind) return refusedWork(name, reason, kind, { ...result.reasonParams, ...(result.proposal.approval ? { approvalId: result.proposal.approval.approvalId } : {}) });
    if (workCommand) return tag(name, workTurnNote('notice', workCommand.commandId, input.locale), 'uncertain');
    return tag(name, `error=${reason}; no Run was admitted (${retry})`, 'uncertain');
  }
  async function completeSameTurn(parentSignal: AbortSignal) {
    const turn = input.sameTurn!;
    const { callId, invocationId, chosenBrain } = turn;
    if (!callId || !invocationId) throw new CodedError('BRAIN_SAME_TURN_REFUSED');
    const views = await input.views?.();
    const presentation = views && planCard(callId, views, { invocationId, chosenBrain });
    let result = await turn.finalize(parentSignal, presentation?.check);
    if (!result.run) {
      parentSignal.throwIfAborted();
      if (result.proposal.reason && packageChatRefusal(result.proposal.reason)) throw refusal(result.proposal.reason);
      if (!presentation || result.proposal.status !== 'pending' || !result.proposal.approval) throw new CodedError('BRAIN_SAME_TURN_REFUSED');
      const { answer: decision } = await card(callId, result.proposal.approval.approvalId, presentation.preview(result));
      if (decision === 'deny') { declinedIntent = sameTurnIntent; throw new CodedError('BRAIN_SAME_TURN_REFUSED'); }
      // Astra 4019 b: a card closed by the turn's cancel names the cancel, apart from the person's No above.
      if (decision !== 'allow') throw new CodedError('BRAIN_SAME_TURN_REFUSED', decision === 'cancelled' ? { params: { reason: 'cancelled' } } : {});
      parentSignal.throwIfAborted();
      result = await turn.admit();
      if (!result.run) throw new CodedError('BRAIN_SAME_TURN_REFUSED');
    }
    remember(workCommandId(callId), false);
    input.emit({ kind: 'work', callId, phase: 'admitted', runId: result.run.runId });
    return t('brain.sameTurn.admitted', { run: result.run.runId.slice(0, 8) }, input.locale);
  }
  async function finishSameTurn(parentSignal: AbortSignal) {
    try { const said = await completeSameTurn(parentSignal); sameTurnIntent = null; return said; }
    catch (error) {
      const callId = input.sameTurn?.callId, reason = codeOf(error);
      // The generic same-turn refusal does not say whether the proposal was sent.
      if (callId && await refused(workCommandId(callId), reason === 'BRAIN_SAME_TURN_REFUSED' ? undefined : { reason })) throw error;
      if (declinedIntent) { sameTurnIntent = null; return t('brain.sameTurn.declined', {}, input.locale); }
      throw error;
    }
  }
  async function setting(name: string, keyPath: string, choice: unknown, layer: 'project' | 'global', callId: string): Promise<AgentToolOutcome> {
    const selected = layer === 'global' ? await globalConfigOptions(options) : options;
    const listed = await choices(keyPath, layer, selected);
    if (!listed.choices.some(value => isDeepStrictEqual(value, choice))) return tag(name, `error=choice-not-listed; choose one of ${JSON.stringify(listed.choices)}; nothing was proposed`);
    const app = createConfiguredConfigApplication(projectRoot, selected, undefined, undefined, input.locale), principal = await withMcpPrincipal(() => resolveConfiguredConfigPrincipal(projectRoot, scopeId, selected));
    const write = { keyPath, value: choice, layer, principal, scopeId, commandId: `propose-setting-${sha256(`propose-setting:1\0${scopeId}\0${input.turnId}\0${callId}`).slice(0, 40)}` };
    let outcome = await withMcpPrincipal(() => app.propose(write));
    if (outcome.status === 'approval-pending') {
      const settled = await card(callId, outcome.approval.approvalId, origin);
      if (settled.answer !== 'allow') return tag(name, said[settled.answer], settled.kind);
      const expect = outcome.expect;
      outcome = await withMcpPrincipal(() => app.propose({ ...write, ...(expect === null ? {} : { expect }) }));
    }
    return outcome.status === 'applied' ? { status: 'ok', text: `[deckent] ${name}: ${keyPath} is now ${JSON.stringify(choice)} on the ${outcome.result.layer} layer.` }
      : tag(name, 'error=approval-pending; nothing was changed');
  }
  return {
    finishSameTurn,
    workCommand: () => workCommand,
    /** D1: the request of a same-turn plan that never completed (admitted or declined); null otherwise. */
    unsettledPlanIntent: () => sameTurnIntent,
    /** Astra 4019 b: the request of a same-turn plan the person declined on its card; null otherwise. */
    declinedPlanIntent: () => declinedIntent,
    owns: (name: string) => AI_PROPOSAL_TOOL_SPECS.some(spec => spec.name === name) && (!!(input.plan || input.sameTurn) || name !== AI_PROPOSAL_REGISTRY.tools.work),
    /** Offered, and each call authorized, for the AI actor while its v20 rule holds: revoking or denying it stops the proposals (fail closed). */
    async authorize(tool: AgentToolSpec): Promise<{ readonly decision: 'allow' | 'deny'; readonly revision: string }> {
      const context = await ai().catch(() => null), policy = context ? await context.policy.load().catch(() => null) : null;
      return context && policy ? aiProposalToolDecision(policy, context.principal, scopeId, tool.name) : { decision: 'deny', revision: 'unknown' };
    },
    async offered(): Promise<readonly AgentToolSpec[]> {
      const offered: AgentToolSpec[] = [];
      for (const spec of aiProposalToolSpecs(!!input.directWork)) if (this.owns(spec.name) && (await this.authorize(spec)).decision === 'allow') offered.push(spec);
      return offered;
    },
    async apply(name: string, args: Record<string, unknown>, callId: string): Promise<AgentToolOutcome> {
      const planned = planAiProposal(name, args);
      if (!planned.ok) return agentToolResult({ status: 'error' as const, text: planned.text }, planned);
      try {
        if (planned.tool === 'choices') return { status: 'ok', text: JSON.stringify(await choices(planned.keyPath, 'project')) };
        return planned.tool === 'work' ? await work(name, planned.request, callId, args) : await setting(name, planned.keyPath, planned.choice, planned.layer, callId);
      } catch (error) {
        const code = codeOf(error);
        if (planned.tool === 'work') {
          const command = workCommandId(callId);
          const params = (error as { params?: Params } | null)?.params;
          const recovery = await refused(command, { reason: code, params });
          if (recovery) return tag(name, `error=${code} ${recovery}`, 'uncertain');
          if (code === 'WORK_TEXT_SECRET_REFUSED' || packageChatRefusal(code) || setupRefusal(code)) return showRefusal(name, code, params);
          if (isDefiniteRefusal(code)) return refusedWork(name, code, KNOWN_WORK_REFUSALS[code] ?? 'ordinary', params);
          return tag(name, `error=${code} ${t('cli.do.command', { command }, input.locale)}`, 'uncertain');
        }
        return tag(name, `error=${code}; check the setting before retrying`, 'uncertain');
      }
    },
  };
}
