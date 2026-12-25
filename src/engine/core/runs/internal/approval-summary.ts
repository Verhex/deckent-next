import { advisoryProposalPermissions, dependencyTaskId, getPolicyVocabulary, isConflictEdge, isRecognisedProposalPermission, isWorkloadPrincipalRef, resolveTaskWorkClass,
  nativeCliWorkerWrapperSchema, NATIVE_CLI_WORKER_ADAPTER_ID, NATIVE_NODE_DEPENDENCY_LAYOUT, approvalPreviewSchema,
  type ExecutionProfileDefinition, type PolicyDecision, type ProposalPermissionCatalog, type RunWorkPermit, type TaskAgentSeal, type WorkClassRegistry, type WorkerAssignment } from '#domain/index.js';
import { ErrorRegistry, currencyAmountText, redactForRecord, shortId, terminalSafeText, t, type KnownSecretSnapshot, type Locale } from '#platform/index.js';
import type { BoundRunAdmission, PackageApprovalRow } from './admission.js';
import { previousLine, workMember, type PreviousWork } from '#engine/core/previous-work/index.js';
import type { RunCreate } from './store.js';
import limits from './approval-summary-limits.json' with { type: 'json' };

// Versioned display bounds only; neither the DAG nor permissions are shortened for admission.
const field = (raw: string, max: number, known?: KnownSecretSnapshot): string => {
  const clean = redactForRecord(terminalSafeText(redactForRecord(raw, known)), known).replace(/\s+/gu, ' ').trim();
  return clean.length > max ? clean.slice(0, max - 1) + '…' : clean;
};

/** ATAMA-1: the worker the system chose for a task (sealed in the admission input the person approves) and the listed ones it skipped; F2-12: how it was chosen goes under details. */
function assignmentRows(assignment: WorkerAssignment | undefined, locale: Locale, known?: KnownSecretSnapshot, agent?: TaskAgentSeal): { head: string[]; detail: string[] } {
  const named = agent?.name !== undefined && agent.name !== agent.agentId, seal = agent ? { agentId: field(agent.agentId, limits.assignmentChars, known), name: field(agent.name ?? '', limits.assignmentChars, known), revision: agent.revision, standing: agent.standing === 'active' ? t('agent.standing.active', {}, locale) : t('agent.standing.candidate', {}, locale) } : null, chosen = agent && seal ? [named ? t('agent.card.selectedNamed', seal, locale) : t('agent.card.selected', seal, locale), ...(agent.skills.length ? [t('agent.card.skills', { skills: field(agent.skills.map(row => t('agent.card.skill', { skillId: row.skillId, revision: row.revision }, locale)).join(', '), limits.assignmentChars, known) }, locale)] : [])] : []; // S8-1b; F2-11 pinned skills; a64: the name beside the immutable id in the head, so a name can never stand in for another agent's id
  if (!assignment) return { head: chosen, detail: [] };
  const worker = t('assignment.card.worker', { modelId: field(assignment.modelId, limits.assignmentChars, known), channelId: field(assignment.channelId, limits.assignmentChars, known) }, locale);
  const sel = 'selector' in assignment ? assignment.selector : undefined, choice = { effort: assignment.effort.level ?? t('assignment.effort.cliDefault', {}, locale), workClass: field(assignment.workClass, limits.workClassChars, known), position: assignment.candidateIndex + 1 };
  const how = !sel && assignment.skipped.length === assignment.candidateIndex ? t('assignment.card.workerChoiceFirst', choice, locale) : t('assignment.card.workerChoice', choice, locale); // A5 #12: plain words
  // F-W2: no "skipped before it" count: it named no model and no reason; the choice line says the model is the first that can run here.
  return { head: [...chosen, worker], detail: [how, ...(sel ? [t('assignment.card.selector', { position: sel.position + 1, expanded: sel.expanded, revision: field(sel.roleRevision, limits.workClassChars, known) }, locale)] : [])] };
}
/** One catalog for the person's refusal and the model's 'unrecognised (advisory)' marker, so the two paths cannot diverge (accept_mark). */
export function runProposalPermissionCatalog(registry: WorkClassRegistry | undefined): ProposalPermissionCatalog {
  return [...getPolicyVocabulary().resources, ...(resolveTaskWorkClass('', undefined, registry).policy.proposalPermissions ?? [])];
}

/** The sealed package list a worker profile carries (one or none); the plan card names it. */ export function sealedPackages(profile: Pick<ExecutionProfileDefinition, 'adapter' | 'parameters'>) {
  const parsed = profile.adapter.id === NATIVE_CLI_WORKER_ADAPTER_ID ? nativeCliWorkerWrapperSchema.safeParse(profile.parameters).data : undefined; return parsed?.schemaVersion === 2 && parsed.dependencies.state === 'sealed' ? [parsed.dependencies] : [];
}
/** One producer renderer for all approval observers; derived only from the input and basis the authority decision seals.
 * `askedAtExecution`: tasks whose task restriction requires approval; TaskApprovalAdmission asks each once, when it runs (g4-cift-onay).
 * F2-12 (owner: a short plan card): the head says each task's title, its worker and the mode ceiling with one note; the rest follows under "Details". */
export function renderRunCreateApprovalSummary(command: BoundRunAdmission, create: RunCreate, verdict: PolicyDecision,
  locale: Locale = 'en', known?: KnownSecretSnapshot, registry?: WorkClassRegistry, askedAtExecution: readonly string[] = [], previous?: { members: string[]; display: PreviousWork[]; info: PreviousWork | undefined; shown: string[] }): string {
  // A proposal's checked set is system-derived from the graph; its own list is advisory only (live 2026-10-18) and shown as such.
  const tasks = create.graph.tasks, permissions = command.proposal ? advisoryProposalPermissions(command.proposal.requiredPermissions, command.graph) : undefined;
  const aiProposal = !!command.proposal && isWorkloadPrincipalRef(create.actor);
  const unknown = t('approval.plan.undeclared', {}, locale), executionOf = (id: string) => create.execution.tasks.find(row => row.taskId === id);
  const taskTitle = (task: (typeof tasks)[number]) => field(task.workInput?.title ?? task.workInput?.task ?? task.id, limits.titleChars, known), assigned = tasks.slice(0, limits.taskRows).map(task => ({ task, rows: assignmentRows(executionOf(task.id)?.assignment, locale, known, executionOf(task.id)?.agent) }));
  const taskRows = assigned.map(({ task, rows }) => {
    const profile = executionOf(task.id)?.profile;
    const label = profile ? field(profile.id, limits.assignmentChars, known).replace(/[0-9a-f]{32,}/giu, shortId) : '';
    const boundary = profile && create.execution.workerMode ? profile.adapter.id === NATIVE_CLI_WORKER_ADAPTER_ID
      ? t('approval.plan.workerMode.native', {}, locale)
      : t('approval.plan.workerMode.profile', { profile: label }, locale) : undefined;
    return [t('approval.plan.task', { title: taskTitle(task) }, locale), ...rows.head,
      ...(boundary ? [boundary] : [])].join('\n');
  });
  const taskDetailRows = assigned.map(({ task, rows }, index) => [t('approval.plan.taskDetail', { n: index + 1, kind: field(task.kind, limits.taskKindChars, known),
    workClass: field(executionOf(task.id)?.acceptance?.workClass ?? task.workClass ?? task.workInput?.workClass ?? unknown, limits.workClassChars, known) }, locale), ...rows.detail].join('\n'));
  const catalog = runProposalPermissionCatalog(registry); // accept_mark (owner 2026-10-18): an unrecognised model entry is marked, never refused.
  const permissionRows = (permissions ?? []).slice(0, limits.permissionRows).map(permission => {
    const params = { kind: field(permission.kind, limits.permissionKindChars, known), action: field(permission.action, limits.permissionActionChars, known), resource: field(permission.resourceId, limits.permissionResourceChars, known) };
    return isRecognisedProposalPermission(permission, catalog) ? t('approval.plan.permission', params, locale) : t('approval.plan.permission.unrecognised', params, locale);
  });
  // D7a: the system's order edges are part of what the human approves (sealed in the admission input digest); always counted, rows bounded.
  const edges = tasks.flatMap(task => task.dependencies.filter(isConflictEdge).map(edge => ({ task: task.id, after: dependencyTaskId(edge) })));
  const edgeRows = edges.slice(0, limits.edgeRows).map(edge => t('approval.plan.conflictEdge', { task: field(edge.task, limits.titleChars, known), after: field(edge.after, limits.titleChars, known) }, locale));
  const ceiling = command.proposal?.budgetCeiling, metered = command.proposal?.admission?.budgetSemantics !== 'not-metered';
  const title = (id: string) => { const task = tasks.find(row => row.id === id); return field(task?.workInput?.title ?? task?.workInput?.task ?? id, limits.titleChars, known); };
  // g4-cift-onay (owner-approved card text 2026-10-18): a task approval is asked once, when that task runs; the plan card says so instead of asking it here.
  const asked = askedAtExecution.length ? [t('approval.plan.askedAtExecution', { tasks: askedAtExecution.slice(0, limits.taskRows).map(title).join(', ')
    + (askedAtExecution.length > limits.taskRows ? ' ' + t('approval.plan.moreTasks', { count: askedAtExecution.length - limits.taskRows }, locale) : '') }, locale)] : [];
  const checked = command.proposal ? [t('approval.plan.checked', { count: command.graph.tasks.length }, locale)] : [], mode = create.execution.workerMode ? [t('approval.plan.workerMode', { mode: create.execution.workerMode.mode === 'full-auto' ? aiProposal && create.execution.workerMode.askEdits ? t('approval.plan.workerMode.full-auto-ask-edits', {}, locale) : t('approval.plan.workerMode.full-auto', {}, locale) : create.execution.workerMode.askEdits ? t('approval.plan.workerMode.ask-edits', {}, locale) : t('approval.plan.workerMode.standart', {}, locale) }, locale)] : []; // R9/C3 worker ceiling
  const rule = verdict.ruleId ? field(verdict.ruleId, limits.ruleChars, known) : t('approval.plan.registryGate', {}, locale), required = t('approval.plan.required', {}, locale); // the plain requirement needs no code beside its words
  const decision = verdict.reason === 'APPROVAL_REQUIRED' ? t('approval.plan.decisionRule', { decision: required, rule }, locale) : t('approval.plan.decision', { decision: required, rule, reason: field(verdict.reason, limits.reasonChars, known) }, locale);
  const inputs = create.execution.tasks.flatMap(({ profile }) => sealedPackages(profile))[0];
  const packageLines = (width: number) => inputs ? [t('coding.dependencies.reference', { project: field(inputs.project, width, known),
    target: field(inputs.workTarget, width, known), platform: inputs.platform, layout: inputs.layout, lockfile: NATIVE_NODE_DEPENDENCY_LAYOUT.lockfile,
    listDigest: inputs.listDigest, lockfileDigest: inputs.lockfileDigest, mount: NATIVE_NODE_DEPENDENCY_LAYOUT.mount }, locale),
    inputs.allowance ? t('coding.dependencies.allowance.runCard', {}, locale) : t('coding.dependencies.approval', {}, locale)] : [];
  const prior = previousLines(command.scopeId, previous, locale, known);
  const packages = packageLines(limits.assignmentChars);
  const { permit, permitOmitted } = command.proposal ?? {}, permitted = (compact: boolean) => permit ? permitLines({ graph: command.graph, runId: command.runId, permit }, compact && !!inputs, locale, known) : permitOmitted ? [t('approval.plan.permit.omitted', { count: limits.permitPaths }, locale)] : [];
  const render = (compact = false) => [...prior.lines(), t('approval.plan.tasks', { count: tasks.length }, locale), ...taskRows,
    ...(!compact && tasks.length > taskRows.length ? [t('approval.plan.moreTasks', { count: tasks.length - taskRows.length }, locale)] : []),
    ...mode, ...(aiProposal ? [t('approval.plan.aiAuthorityNotice', {}, locale)] : []), ...(compact ? packageLines(limits.runChars) : packages),
    ...(!compact && command.proposal ? asked : []), ...(command.proposal?.delivery ? [t('approval.plan.delivery', { target: field(command.proposal.delivery.target.id, limits.runChars, known) }, locale)] : []), ...permitted(compact),
    ...(metered ? [t('approval.plan.budget', { ceiling: ceiling ? currencyAmountText(ceiling.limitMinorUnits, ceiling.currency, locale) : unknown }, locale)] : []),
    ...(compact ? [t('approval.plan.compactDetails', { tasks: tasks.length, edges: edges.length, asks: askedAtExecution.length,
      permissions: permissions?.length ?? unknown }, locale)] : [
    ...(edges.length ? [t('approval.plan.conflictEdges', { count: edges.length }, locale), ...edgeRows] : []),
    ...(edges.length > edgeRows.length ? [t('approval.plan.moreConflictEdges', { count: edges.length - edgeRows.length }, locale)] : []),
    t('approval.plan.authorityNotice', {}, locale), t('approval.plan.details', {}, locale), ...taskDetailRows, ...checked,
    t('approval.plan.permissions', { count: permissions?.length ?? unknown }, locale), ...permissionRows,
    ...(permissions && permissions.length > permissionRows.length ? [t('approval.plan.morePermissions', { count: permissions.length - permissionRows.length }, locale)] : [])]),
    ...(metered ? [t('approval.plan.budgetNotice', {}, locale)] : [t('proposal.budget.notMetered', {}, locale)]) /* R9d: no API ceiling to name */,
    decision, t('approval.plan.run', { run: field(shortId(command.runId), limits.runChars, known) }, locale)].join('\n');
  // Preserve the budget/decision and explicit omitted counts even with unusually long catalog text. Task titles are
  // proposer-authored, so they are dropped before declared permissions: long titles cannot push permissions off the card.
  while (render().length > limits.summaryChars) {
    if (prior.shorten(taskRows.length <= 1)) continue;
    // A package reference plus a delivery intent can fill the card even after all optional rows are gone.
    if (!taskRows.length && !edgeRows.length && !permissionRows.length) return render(true);
    if (taskRows.length) { taskRows.pop(); taskDetailRows.pop(); } else if (edgeRows.length) edgeRows.pop(); else permissionRows.pop();
  }
  return render();
}

type PermitCard = Readonly<{ graph: Pick<BoundRunAdmission['graph'], 'tasks'>; runId: string; permit: RunWorkPermit }>; const permitPaths = ({ graph, permit }: PermitCard) => [...new Set(graph.tasks.filter(task => permit.tasks.includes(task.id)).flatMap(task => task.workInput?.scope.paths ?? []))].sort();
/** Owner 373: whether the plan card states this permit whole: every covered path, uncut, in both languages, in the room it always has (less beside sealed packages). If not, there is no permit. */
export function permitFitsCard(card: PermitCard, packages: boolean, known?: KnownSecretSnapshot): boolean { const paths = permitPaths(card); return paths.length <= limits.permitPaths && paths.every(path => field(path, limits.permitPathChars, known) === path && !/[\p{Cc}\p{Cf}]/u.test(path)) && (['en', 'tr'] as const).every(locale => permitLines(card, packages, locale, known).join('\n').length < (packages ? limits.permitPackageCardChars : limits.permitCardChars));
}
/** What the same yes lets deckent deliver, from the sealed permit and graph; in every render, never dropped to make room. `brief` = one line beside a package list. */
function permitLines(card: PermitCard, brief: boolean, locale: Locale, known?: KnownSecretSnapshot): readonly string[] {
  const { permit, graph, runId } = card, params = { classes: permit.workClasses.join(', '), covered: permit.tasks.length, total: graph.tasks.length, target: field(permit.target.id.replace(/^refs\/heads\//u, ''), limits.assignmentChars, known), files: permit.maxFiles, lines: permit.maxLines, size: new Intl.NumberFormat(locale).format(permit.maxBytes), paths: permitPaths(card).join(', '), until: new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(permit.expiresAt), run: terminalSafeText(runId) }; return brief ? [t('approval.plan.permit.brief', params, locale)] : [t('approval.plan.permit', params, locale), t('approval.plan.permit.paths', params, locale), t('approval.plan.permit.sensitive', {}, locale), t('approval.plan.permit.money', {}, locale), t('approval.plan.permit.until', params, locale)];
}

/** The existing bounded approval expansion stores every row, or no card opens. */
export function renderPackageApprovalPreview(rows: readonly PackageApprovalRow[] | undefined, basisDigest: string, locale: Locale = 'en', known?: KnownSecretSnapshot) {
  const safe = rows?.every(({ path, rule, digest }) => /^[a-f0-9]{64}$/u.test(digest) && /^pattern:[a-z0-9-]+$/u.test(rule) &&
    path !== '' && !/[\p{Cc}\p{Cf}]/u.test(path) && redactForRecord(path, known) === path && terminalSafeText(path) === path);
  if (!safe) throw ErrorRegistry.createError('NATIVE_WORKER_DEPENDENCIES_REFUSED');
  const text = [t('coding.dependencies.patternRisk', {}, locale), t('coding.dependencies.patternCount', { count: rows!.length }, locale),
    ...rows!.map(row => t('coding.dependencies.pattern', row, locale))].join('\n');
  if (redactForRecord(text, known) !== text) throw ErrorRegistry.createError('NATIVE_WORKER_DEPENDENCIES_REFUSED');
  const preview = approvalPreviewSchema.safeParse({ schemaVersion: 1, argsDigest: basisDigest, text, cut: null });
  if (!preview.success) throw ErrorRegistry.createError('NATIVE_WORKER_DEPENDENCIES_REFUSED', { params: { preview: 'over-limit' } });
  return preview.data;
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
      ...(total > rows.length ? [t('approval.plan.otherWork', { count: total - rows.length }, locale)] : []), ...(info ? [info] : [])],
    shorten(minimal: boolean) {
      if (info && info !== brief) { info = brief; return true; }
      if (info && minimal) { info = ''; return true; }
      if (rows.length && (minimal || rows.length > 1)) { rows.pop(); shown.pop(); return true; }
      return false;
    },
  };
}
