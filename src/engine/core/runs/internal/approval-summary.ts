import { reviewUsesLocalCli, reviewUsesSameModel, reviewStep, advisoryProposalPermissions, dependencyTaskId, getPolicyVocabulary, isConflictEdge, isRecognisedProposalPermission, isWorkloadPrincipalRef, resolveTaskWorkClass,
  NATIVE_CLI_WORKER_ADAPTER_ID, NATIVE_NODE_DEPENDENCY_LAYOUT,
  type AiExecutionGap, type PolicyDecision, type ProposalPermissionCatalog, type WorkClassRegistry, type WorkerAssignment, type TaskAgentSeal } from '#domain/index.js';
import { currencyAmountText, shortId, t, type KnownSecretSnapshot, type Locale } from '#platform/index.js';
import type { BoundRunAdmission } from './admission.js';
import { previousLine, workMember, type PreviousWork } from '#engine/core/previous-work/index.js';
import { cardField as field, assignmentRows, permitGapNote, permitLines, permitOmittedLine, sealedPackages, taskClassText, type PermitGaps } from '#engine/core/permit-card/index.js';
import type { RunCreate } from './store.js';
import limits from './approval-summary-limits.json' with { type: 'json' };

function taskRowsFor(assignment: WorkerAssignment | undefined, locale: Locale, known?: KnownSecretSnapshot, agent?: TaskAgentSeal): { head: string[]; detail: string[] } {
  const named = agent?.name !== undefined && agent.name !== agent.agentId, seal = agent ? { agentId: field(agent.agentId, limits.assignmentChars, known), name: field(agent.name ?? '', limits.assignmentChars, known), revision: agent.revision, standing: agent.standing === 'active' ? t('agent.standing.active', {}, locale) : t('agent.standing.candidate', {}, locale) } : null, chosen = agent && seal ? [named ? t('agent.card.selectedNamed', seal, locale) : t('agent.card.selected', seal, locale), ...(agent.skills.length ? [t('agent.card.skills', { skills: field(agent.skills.map(row => t('agent.card.skill', { skillId: row.skillId, revision: row.revision }, locale)).join(', '), limits.assignmentChars, known) }, locale)] : [])] : []; // S8-1b; F2-11 pinned skills; a64: the name beside the immutable id in the head, so a name can never stand in for another agent's id
  if (!assignment) return { head: chosen, detail: [] };
  const rows = assignmentRows(assignment, locale, limits, known);
  return { head: [...chosen, ...rows.head], detail: rows.detail };
}

/** One catalog for the person's refusal and the model's 'unrecognised (advisory)' marker, so the two paths cannot diverge (accept_mark). */
export function runProposalPermissionCatalog(registry: WorkClassRegistry | undefined): ProposalPermissionCatalog {
  return [...getPolicyVocabulary().resources, ...(resolveTaskWorkClass('', undefined, registry).policy.proposalPermissions ?? [])];
}

/** One producer renderer for all approval observers; derived only from the input and basis the authority decision seals.
 * `askedAtExecution`: tasks whose task restriction requires approval; TaskApprovalAdmission asks each once, when it runs (g4-cift-onay).
 * F2-12 (owner: a short plan card): the head says each task's title, its worker and the mode ceiling with one note; the rest follows under "Details". */
export function renderRunCreateApprovalSummary(command: BoundRunAdmission, create: RunCreate, verdict: PolicyDecision,
  locale: Locale = 'en', known?: KnownSecretSnapshot, registry?: WorkClassRegistry, askedAtExecution: readonly string[] = [], previous?: { members: string[]; display: PreviousWork[]; info: PreviousWork | undefined; shown: string[] }, aiExecution?: AiExecutionGap | null, startPermit?: string | null, /** A standing limit answers this request: it says so, and asks nobody. */ allowed = false, /** What the turned-on delivery permit leaves to the person, as the installation is now; null = off. */ gaps?: PermitGaps | null): string {
  // A proposal's checked set is system-derived from the graph; its own list is advisory only (live 2026-10-18) and shown as such.
  const tasks = create.graph.tasks, permissions = command.proposal ? advisoryProposalPermissions(command.proposal.requiredPermissions, command.graph) : undefined;
  const aiProposal = !!command.proposal && isWorkloadPrincipalRef(create.actor);
  const unknown = t('approval.plan.undeclared', {}, locale), executionOf = (id: string) => create.execution.tasks.find(row => row.taskId === id);
  const taskTitle = (task: (typeof tasks)[number]) => field(task.workInput?.title ?? task.workInput?.task ?? task.id, limits.titleChars, known), assigned = tasks.slice(0, limits.taskRows).map(task => ({ task, rows: taskRowsFor(executionOf(task.id)?.assignment, locale, known, executionOf(task.id)?.agent) }));
  const taskRows = assigned.map(({ task, rows }) => {
    const profile = executionOf(task.id)?.profile, review = reviewStep(create.graph, task.id);
    const label = profile ? field(profile.id, limits.assignmentChars, known).replace(/[0-9a-f]{32,}/giu, shortId) : '';
    const boundary = profile && create.execution.workerMode ? profile.adapter.id === NATIVE_CLI_WORKER_ADAPTER_ID
      ? t('approval.plan.workerMode.native', {}, locale)
      : t('approval.plan.workerMode.profile', { profile: label }, locale) : undefined;
    return [t('approval.plan.task', { title: review ? t('agent.review.title', {}, locale) : taskTitle(task) }, locale), ...rows.head,
      ...(review ? [t('agent.review.plan', { author: field(review.authorId, limits.titleChars, known), limit: review.maxCorrections }, locale), ...(reviewUsesLocalCli(create.execution, review.authorId, task.id) ? [t('agent.review.localCli', {}, locale)] : [])] : []),
      ...(boundary ? [boundary] : [])].join('\n');
  });
  const taskDetailRows = assigned.map(({ task, rows }, index) => [t('approval.plan.taskDetail', { n: index + 1, kind: field(task.kind, limits.taskKindChars, known),
    workClass: taskClassText(task, executionOf(task.id)?.acceptance?.workClass, unknown, registry, locale, known) }, locale), ...rows.detail].join('\n'));
  const catalog = runProposalPermissionCatalog(registry); // accept_mark (owner 2026-10-18): an unrecognised model entry is marked, never refused.
  const permissionRows = (permissions ?? []).slice(0, limits.permissionRows).map(permission => {
    const params = { kind: field(permission.kind, limits.permissionKindChars, known), action: field(permission.action, limits.permissionActionChars, known), resource: field(permission.resourceId, limits.permissionResourceChars, known) };
    return isRecognisedProposalPermission(permission, catalog) ? t('approval.plan.permission', params, locale) : t('approval.plan.permission.unrecognised', params, locale);
  });
  // D7a: the system's order edges are part of what the human approves (sealed in the admission input digest); always counted, rows bounded.
  const edges = tasks.flatMap(task => task.dependencies.filter(isConflictEdge).map(edge => ({ task: task.id, after: dependencyTaskId(edge) })));
  const edgeRows = edges.slice(0, limits.edgeRows).map(edge => t('approval.plan.conflictEdge', { task: field(edge.task, limits.titleChars, known), after: field(edge.after, limits.titleChars, known) }, locale));
  const ceiling = command.proposal?.budgetCeiling, metered = command.proposal?.admission?.budgetSemantics !== 'not-metered';
  const title = (id: string) => { const task = tasks.find(row => row.id === id); return reviewStep(create.graph, id) ? t('agent.review.title', {}, locale) : field(task?.workInput?.title ?? task?.workInput?.task ?? id, limits.titleChars, known); };
  // g4-cift-onay (owner-approved card text 2026-10-18): a task approval is asked once, when that task runs; the plan card says so instead of asking it here.
  const asked = askedAtExecution.length ? [t('approval.plan.askedAtExecution', { tasks: askedAtExecution.slice(0, limits.taskRows).map(title).join(', ')
    + (askedAtExecution.length > limits.taskRows ? ' ' + t('approval.plan.moreTasks', { count: askedAtExecution.length - limits.taskRows }, locale) : '') }, locale)] : [];
  const checked = command.proposal ? [t('approval.plan.checked', { count: command.graph.tasks.length }, locale)] : [], mode = create.execution.workerMode ? [t('approval.plan.workerMode', { mode: create.execution.workerMode.mode === 'full-auto' ? aiProposal && create.execution.workerMode.askEdits ? t('approval.plan.workerMode.full-auto-ask-edits', {}, locale) : t('approval.plan.workerMode.full-auto', {}, locale) : create.execution.workerMode.askEdits ? t('approval.plan.workerMode.ask-edits', {}, locale) : t('approval.plan.workerMode.standart', {}, locale) }, locale)] : []; // R9/C3 worker ceiling
  const rule = verdict.ruleId ? field(verdict.ruleId, limits.ruleChars, known) : t('approval.plan.registryGate', {}, locale), required = t('approval.plan.required', {}, locale); // the plain requirement needs no code beside its words
  const decision = allowed ? t('approval.plan.standing', {}, locale) : verdict.reason === 'APPROVAL_REQUIRED' ? t('approval.plan.decisionRule', { decision: required, rule }, locale) : t('approval.plan.decision', { decision: required, rule, reason: field(verdict.reason, limits.reasonChars, known) }, locale);
  const inputs = create.execution.tasks.flatMap(({ profile }) => sealedPackages(profile))[0];
  const packageLines = (width: number) => inputs ? [t('coding.dependencies.reference', { project: field(inputs.project, width, known),
    target: field(inputs.workTarget, width, known), platform: inputs.platform, layout: inputs.layout, lockfile: NATIVE_NODE_DEPENDENCY_LAYOUT.lockfile,
    listDigest: inputs.listDigest, lockfileDigest: inputs.lockfileDigest, mount: NATIVE_NODE_DEPENDENCY_LAYOUT.mount }, locale),
    inputs.allowance ? t('coding.dependencies.allowance.runCard', {}, locale) : t('coding.dependencies.approval', {}, locale)] : [];
  const prior = previousLines(command.scopeId, previous, locale, known), packages = packageLines(limits.assignmentChars); let brief = false; // the permit's short text keeps every limit, so it gives way before any task does
  const { permit, permitOmitted } = allowed ? {} : command.proposal ?? {}, permitted = (compact: boolean) => permit ? permitLines({ graph: command.graph, runId: command.runId, permit }, brief || compact && !!inputs, locale, known) : permitOmitted ? [permitOmittedLine(permitOmitted, locale)] : [], note = permitGapNote(allowed || permitOmitted ? null : gaps, command.graph, permit, locale, known);
  const reviews = tasks.filter(task => reviewStep(create.graph, task.id)), reviewNames = field(reviews.map(task => task.id).join(', '), limits.assignmentChars, known);
  const reviewTotal = t('agent.review.total', { count: reviews.length }, locale);
  const render = (compact = false) => [...prior.lines(), t('approval.plan.tasks', { count: tasks.length }, locale), ...taskRows,
    ...(reviews.length && tasks.length > taskRows.length ? [compact ? reviewTotal : `${reviewTotal} · ${reviewNames}`] : []),
    ...(!compact && tasks.length > taskRows.length ? [t('approval.plan.moreTasks', { count: tasks.length - taskRows.length }, locale)] : []),
    ...(tasks.some(task => reviewUsesSameModel(create.graph, create.execution, task.id)) ? [t('agent.review.sameModel', {}, locale)] : []), ...prior.info(), ...mode, ...(aiProposal && !allowed ? [t('approval.plan.aiAuthorityNotice', {}, locale)] : []), ...(compact ? packageLines(limits.runChars) : packages),
    ...(!compact && command.proposal ? asked : []), ...(command.proposal?.delivery ? [t('approval.plan.delivery', { target: field(command.proposal.delivery.target.id, limits.runChars, known) }, locale)] : []), ...permitted(compact), ...note.lines(),
    ...(metered ? [t('approval.plan.budget', { ceiling: ceiling ? currencyAmountText(ceiling.limitMinorUnits, ceiling.currency, locale) : unknown }, locale)] : []),
    ...(compact ? [t('approval.plan.compactDetails', { tasks: tasks.length, edges: edges.length, asks: askedAtExecution.length,
      permissions: permissions?.length ?? unknown }, locale)] : [
    ...(edges.length ? [t('approval.plan.conflictEdges', { count: edges.length }, locale), ...edgeRows] : []),
    ...(edges.length > edgeRows.length ? [t('approval.plan.moreConflictEdges', { count: edges.length - edgeRows.length }, locale)] : []),
    t('approval.plan.authorityNotice', {}, locale), t('approval.plan.details', {}, locale), ...taskDetailRows, ...(taskDetailRows.length < taskRows.length ? [t('approval.plan.moreTasks', { count: taskRows.length - taskDetailRows.length }, locale)] : []), ...checked,
    t('approval.plan.permissions', { count: permissions?.length ?? unknown }, locale), ...permissionRows,
    ...(permissions && permissions.length > permissionRows.length ? [t('approval.plan.morePermissions', { count: permissions.length - permissionRows.length }, locale)] : [])]),
    ...(metered ? [command.proposal?.admission?.budgetSemantics === 'run-ceiling' ? t('approval.plan.budgetEnforced', {}, locale) : t('approval.plan.budgetNotice', {}, locale)] : [t('proposal.budget.notMetered', {}, locale)]) /* R9d: no API ceiling to name */,
    ...(startPermit ? [t('approval.plan.startPermit', { reason: startPermit }, locale)] : []), decision, t('approval.plan.run', { run: field(shortId(command.runId), limits.runChars, known) }, locale)].join('\n');
  // Preserve the budget/decision and explicit omitted counts even with unusually long catalog text. Task titles are
  // proposer-authored, so they are dropped before declared permissions: long titles cannot push permissions off the card.
  while (render().length > limits.summaryChars) {
    if (note.shorten() || prior.shorten(taskRows.length <= 1)) continue;
    if (permit && (!brief || taskDetailRows.length)) { if (brief) taskDetailRows.pop(); else brief = true; continue; } // its class is in the permit's line; the task itself stays named
    if (taskRows.length) { taskRows.pop(); taskDetailRows.pop(); } else if (edgeRows.length) edgeRows.pop(); else if (permissionRows.length) permissionRows.pop();
    else break; // A package reference plus a delivery intent can fill the card even after all optional rows are gone: the compact card.
  }
  // The warning takes only the room the finished card leaves: `shown` is what the yes acknowledges, so it may never push a previous job off. Full, brief, none.
  const fitted = () => render(render().length > limits.summaryChars), card = fitted().length > limits.summaryChars && note.drop() ? fitted() : fitted(), warnings = !aiExecution ? [] : aiExecution === 'restricted' ? [t('approval.plan.aiPermissionRestricted', {}, locale)] : [t('approval.plan.aiPermissionMissing', { scope: command.scopeId }, locale), t('approval.plan.aiPermissionBrief', {}, locale)];
  return [...warnings.map(warning => `${warning}\n${card}`), card].find(text => text.length <= limits.summaryChars) ?? card;
}

/** What a stored summary asks for, read back from the plan rows written above (the request seals no separate title): the first task's title
 * and the other lines in their order. Null: another producer's text, or a plan whose titles did not fit. */
export function runCreateSummaryRequest(summary: string): Readonly<{ title: string; rest: readonly string[] }> | null {
  const lines = summary.split('\n'), at = lines.findIndex(line => /^Plan · .*: \d+$/u.test(line)), row = at < 0 ? undefined : lines[at + 1];
  if (!row?.startsWith('• ')) return null;
  return { title: row.slice(2), rest: lines[at]!.endsWith(': 1') ? lines.filter((_, index) => index !== at + 1) : lines };
}

// A partial command cannot be inspected. Drop it as a unit and acknowledge only complete risk lines.
function previousLines(scope: string, previous: Parameters<typeof renderRunCreateApprovalSummary>[7], locale: Locale, known?: KnownSecretSnapshot) {
  const total = previous?.members.length ?? 0, shown = previous?.shown ?? [], rows: string[] = [];
  shown.length = 0;
  let info = previous?.info ? previousLine(scope, previous.info, locale, known) : '';
  const brief = t('approval.plan.activeBrief', {}, locale);
  for (const row of previous?.display ?? []) {
    const line = previousLine(scope, row, locale, known);
    if (!line || line.length + rows.join('\n').length > limits.summaryChars / 2) continue;
    rows.push(line);
    shown.push(workMember(scope, row));
  }
  return {
    lines: () => [...(total ? [t('approval.plan.second', {}, locale)] : []), ...rows,
      ...(total > rows.length ? [t('approval.plan.otherWork', { count: total - rows.length }, locale)] : [])],
    // An unrelated active job is information, not the request: it follows the plan's own tasks.
    info: () => info ? [info] : [],
    shorten(minimal: boolean) {
      if (info && info !== brief) { info = brief; return true; }
      if (info && minimal) { info = ''; return true; }
      if (rows.length && (minimal || rows.length > 1)) { rows.pop(); shown.pop(); return true; }
      return false;
    },
  };
}
