import { reviewStep, AGENT_CATALOG_LIMITS, executionRegistrySchema, resolveTaskWorkClass, taskAgentSealSchema, WorkerEffortError, type AgentDefinition, type AgentPromptParts, type ReadableSkillDefinition,
  type TaskAgentSelection, type TaskAgentSeal, type TaskGraph, type WorkClassRegistry } from '#domain/index.js';
import { AgentCatalogStoreError, type AgentCatalogStore, type CatalogUpstream } from './contract.js';
import { skillContentV2Digest } from '#engine/core/hub/index.js';
import { personaDigest, skillContentDigest, skillSetDigest } from './digests.js';

type SelectionStore = Pick<AgentCatalogStore, 'eligibleAgents' | 'loadSkill' | 'upstream'>;
/** A person's explicit choice is context only. Admission still owns policy, model, consent and effects. */
type AgentUsePin = Pick<TaskAgentSeal, 'agentId' | 'revision' | 'personaDigest' | 'skillSetDigest' | 'skills'>;
const corrupt = () => new AgentCatalogStoreError('AGENT_CATALOG_CORRUPT');

export const agentPromptParts = (agent: AgentDefinition, skills: readonly ReadableSkillDefinition[]): AgentPromptParts => Object.freeze({
  persona: Object.freeze({ id: agent.agentId, version: agent.revision, text: agent.content.persona }),
  skills: Object.freeze(skills.map(row => Object.freeze({ id: row.skillId, version: row.revision, text: row.content.text }))) });
/** The bytes the parts add to a native prompt composition, whose bound is measured over its JSON (define-time check, S8-DESIGN §5). */
export const agentPromptBytes = (parts: AgentPromptParts) => Buffer.byteLength(JSON.stringify(parts), 'utf8');

/** The exact pinned skill revisions of an agent revision, each re-digested from its stored content, and the persona and skill-set digests
 * recomputed: any mismatch is a corrupt catalog (N17), never a Run with other text than the one pinned. */
export async function pinnedAgentSkills(store: Pick<AgentCatalogStore, 'loadSkill'>, agent: AgentDefinition): Promise<readonly ReadableSkillDefinition[]> {
  if (personaDigest(agent.content.persona) !== agent.personaDigest || skillSetDigest(agent.content.skills) !== agent.skillSetDigest) throw corrupt();
  const skills: ReadableSkillDefinition[] = [];
  for (const ref of agent.content.skills) {
    const skill = await store.loadSkill(agent.scopeId, ref.skillId, ref.revision);
    if (!skill || skill.scopeId !== agent.scopeId || skill.skillId !== ref.skillId || skill.revision !== ref.revision || skill.contentDigest !== ref.digest
      || (skill.schemaVersion === 2 ? skillContentV2Digest(skill.content) : skillContentDigest(skill.content)) !== ref.digest) throw corrupt();
    skills.push(skill);
  }
  return skills;
}

// Static profiles have no compiled task prompt. Reopen only the exact admitted revision for their read-only input.
export async function pinnedTaskAgent(store: Pick<AgentCatalogStore, 'loadAgent' | 'loadSkill'>, scopeId: string, seal: TaskAgentSeal) {
  const agent = await store.loadAgent(scopeId, seal.agentId, seal.revision);
  if (!agent || agent.scopeId !== scopeId || agent.agentId !== seal.agentId || agent.revision !== seal.revision
    || !agent.content.workClasses.includes(seal.workClass) || agent.personaDigest !== seal.personaDigest || agent.skillSetDigest !== seal.skillSetDigest
    || skillSetDigest(seal.skills) !== seal.skillSetDigest) throw corrupt();
  return agentPromptParts(agent, await pinnedAgentSkills(store, agent));
}

/** Whether the agent revision or a skill revision it pins was withdrawn at its source: no new job takes it, whatever its standing says. */
export async function agentWithdrawn(agent: AgentDefinition, upstream: (kind: 'agent' | 'skill', id: string, revision: number) => Promise<CatalogUpstream>): Promise<boolean> {
  const states = await Promise.all([upstream('agent', agent.agentId, agent.revision), ...agent.content.skills.map(ref => upstream('skill', ref.skillId, ref.revision))]);
  return states.some(state => state === 'withdrawn' || state === 'revoked');
}

async function choose(store: SelectionStore, scopeId: string, workClass: string, pin?: AgentUsePin, exclude?: string): Promise<TaskAgentSelection | null> {
  const rows = await store.eligibleAgents(scopeId, workClass, AGENT_CATALOG_LIMITS.agentsPerScopeMax + 1);
  if (rows.length > AGENT_CATALOG_LIMITS.agentsPerScopeMax) throw new AgentCatalogStoreError('AGENT_CATALOG_LIMIT');
  const ordered = [...rows].sort((a, b) => a.agent.agentId < b.agent.agentId ? -1 : a.agent.agentId > b.agent.agentId ? 1 : 0);
  if (new Set(ordered.map(row => row.agent.agentId)).size !== ordered.length || ordered.some(({ agent, standing }) => agent.scopeId !== scopeId || standing.scopeId !== scopeId
    || standing.agentId !== agent.agentId || standing.revision !== agent.revision || standing.workClass !== workClass || !agent.content.workClasses.includes(workClass)
    || (standing.standing !== 'active' && standing.standing !== 'candidate'))) throw corrupt();
  // At most one promoted agent per (scope, WorkClass) among current revisions: two is a corrupt catalog, never a silent choice between them.
  const allowed = [];
  for (const row of ordered) {
    if (!await agentWithdrawn(row.agent, async (kind, id, revision) => store.upstream?.(scopeId, kind, id, revision) ?? 'clear')) allowed.push(row);
  }
  const active = allowed.filter(row => row.standing.standing === 'active');
  if (active.length > 1) throw corrupt();
  const eligible = allowed.filter(row => row.agent.agentId !== exclude);
  const pick = pin ? eligible.find(row => row.agent.agentId === pin.agentId) : eligible.find(row => row.standing.standing === 'active') ?? eligible[0];
  if (pin && (!pick || pick.agent.revision !== pin.revision || pick.agent.personaDigest !== pin.personaDigest || pick.agent.skillSetDigest !== pin.skillSetDigest
    || skillSetDigest(pin.skills) !== pin.skillSetDigest)) throw new AgentCatalogStoreError('AGENT_USE_PIN_MISMATCH');
  if (!pick) return null;
  const ranked = exclude ? eligible : ordered;
  const { agent, standing } = pick, parts = agentPromptParts(agent, await pinnedAgentSkills(store, agent));
  const seal = taskAgentSealSchema.parse({ schemaVersion: 1, agentId: agent.agentId, revision: agent.revision, workClass, personaDigest: agent.personaDigest,
    skillSetDigest: agent.skillSetDigest, skills: agent.content.skills, standing: standing.standing, standingRevision: standing.standingRevision,
    // For an explicit choice the eligible set is narrowed to that one id; the v1 seal keeps its existing vocabulary.
    selection: { eligible: pin ? 1 : ranked.length, position: pin ? 0 : ranked.indexOf(pick), reason: standing.standing === 'active' ? 'active-agent' : 'first-candidate' },
    name: agent.content.name });
  return Object.freeze({ seal, parts });
}

/**
 * S8-1b (S8-DESIGN §5; owner Q-S1): the system — never the Brain or a model — selects at most one agent per classified task from the scope's
 * catalog: the WorkClass's single `active` agent, else its candidates by agent id; `redesign-required` and `retired` never. The persona and pinned
 * skills are read from the exact revisions and re-digested. A task without a WorkClass, or a WorkClass with no eligible agent, gets nothing and runs
 * exactly as before. Reads only (bounded by the catalog's agent bound); no model id is read or written. The same call serves proposal and admission.
 */
export async function selectTaskAgents(graph: TaskGraph, registry: WorkClassRegistry | undefined, scopeId: string, store: SelectionStore,
  pins: ReadonlyMap<string, AgentUsePin> = new Map()): Promise<ReadonlyMap<string, TaskAgentSelection>> {
  const selected = new Map<string, TaskAgentSelection>(), byClass = new Map<string, TaskAgentSelection | null>();
  const reviews = graph.tasks.flatMap(task => reviewStep(graph, task.id) ?? []);
  const classified = (task: TaskGraph['tasks'][number]) => task.workInput || reviews.some(step => step.authorId === task.id || step.task === task);
  for (const taskId of pins.keys()) if (!graph.tasks.some(task => task.id === taskId && classified(task))) throw new AgentCatalogStoreError('AGENT_USE_TASK_UNAVAILABLE');
  // Graph order is not execution order. Select authors first, then exclude each author across all revisions.
  for (const task of graph.tasks) {
    if (!classified(task) || reviews.some(row => row.task === task)) continue;
    let workClass: string | undefined;
    // An unresolvable WorkClass is refused, typed, by the worker assignment and effort path of the same admission; selection never decides it.
    try { workClass = resolveTaskWorkClass(task.kind, task.workClass ?? task.workInput?.workClass, registry).workClass?.id; } catch (error) { if (error instanceof WorkerEffortError && !pins.has(task.id)) continue; throw error; }
    if (!workClass) { if (pins.has(task.id)) throw new AgentCatalogStoreError('AGENT_USE_WORK_CLASS_REQUIRED'); continue; }
    const pin = pins.get(task.id);
    if (pin) { selected.set(task.id, (await choose(store, scopeId, workClass, pin))!); continue; }
    if (!byClass.has(workClass)) byClass.set(workClass, await choose(store, scopeId, workClass));
    const chosen = byClass.get(workClass);
    if (chosen) selected.set(task.id, chosen);
  }
  for (const { task, authorId } of reviews) {
    const author = selected.get(authorId)?.seal.agentId;
    const workClass = resolveTaskWorkClass(task.kind, task.workClass ?? task.workInput?.workClass, registry).workClass?.id;
    if (!author || workClass !== 'review' || pins.get(task.id)?.agentId === author) throw new AgentCatalogStoreError('AGENT_REVIEW_UNAVAILABLE');
    const reviewer = await choose(store, scopeId, workClass, pins.get(task.id), author);
    if (!reviewer) throw new AgentCatalogStoreError('AGENT_REVIEW_UNAVAILABLE');
    selected.set(task.id, reviewer);
  }
  return selected;
}
/** The proposal-time record of a selection (binding `admission.agents`): which agent revision under which standing, per task. */
export const agentSelectionSummary = (selection: ReadonlyMap<string, TaskAgentSelection>) =>
  new Map([...selection].map(([taskId, row]) => [taskId, { agentId: row.seal.agentId, revision: row.seal.revision, standing: row.seal.standing }] as const));
/** Opens the catalog for one selection and closes it (admission/proposal composition); no opener = no catalog = no agent. */
export async function selectTaskAgentsFrom(open: (() => Promise<SelectionStore & { close(): void }>) | undefined, graph: TaskGraph, registryInput: unknown, scopeId: string,
  pins: ReadonlyMap<string, AgentUsePin> = new Map()) {
  if (pins.size && !open) throw new AgentCatalogStoreError('AGENT_USE_CATALOG_UNAVAILABLE');
  const reviewing = graph.tasks.some(task => reviewStep(graph, task.id)), selectable = reviewing || graph.tasks.some(task => task.workInput);
  if (pins.size && !selectable) throw new AgentCatalogStoreError('AGENT_USE_TASK_UNAVAILABLE');
  if (!open && reviewing) throw new AgentCatalogStoreError('AGENT_REVIEW_UNAVAILABLE');
  if (!open || !selectable) return new Map<string, TaskAgentSelection>();
  const registry = executionRegistrySchema.parse(registryInput).workClasses;
  const store = await open();
  try { return await selectTaskAgents(graph, registry, scopeId, store, pins); } finally { store.close(); }
}
