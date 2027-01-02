import { authorizeApproval, verifyApproval, catalogWorkAccess, RunPolicyAuthorization, configuredWorkClassIds, verifiedPrincipal, AgentCatalogPolicyAuthorization, AgentStandingApplication, PolicyAuthorizationError, catalogAggregatorFor, CatalogEvolutionApplication, agentStatsQuerySchema, catalogModelFacts, composeModelRolePolicy, memoryCatalogFacts, memoryCatalogKey,
  type AgentStatsView, type CatalogEvolutionDependencies } from '#engine/index.js';
import { rollbackEvidence, localIntegrityKeyAbsent, openLocalIntegrityAuthority, openSqliteAgentCatalogStore, openSqliteCatalogEvolutionStore, openSqliteModelCatalogReader } from '#adapters/index.js';
import { workTextProtection } from '#composition/core/secrets/index.js';
import { displayWorkText, getConfigKnownSecrets, isCodedError, type ConfigLoadOptions } from '#platform/index.js';
import { loadConfiguredScopeContext } from '#composition/core/scoped-request/index.js';
import { contextDispatchAuthorization, contextPolicySource } from '#composition/core/policy/index.js';
import { queryFailure } from '#composition/core/query-errors/index.js';
import { memoryJournalFor } from '#composition/core/memory/index.js';
import { catalogDependencies } from './application.js';

type Context = Awaited<ReturnType<typeof loadConfiguredScopeContext>>;
const application = (c: Context, path: string, options: ConfigLoadOptions, aggregator: Pick<CatalogEvolutionDependencies, 'writer' | 'lessons'> = {}) => {
  let key: ReturnType<typeof openLocalIntegrityAuthority> | undefined;
  const integrity = () => key ??= openLocalIntegrityAuthority(c.layout, c.config.approvals.keyFile, false);
  return new CatalogEvolutionApplication({ ...aggregator, verifier: verifiedPrincipal(c.principal),
    authorize: (...args) => new AgentCatalogPolicyAuthorization(contextPolicySource(c, aggregator.writer ? undefined : c.document)).authorize(...args),
    workClasses: () => configuredWorkClassIds(c.config.admission?.registry),
    workAccess: async (scopeId, principal) => {
      const grants = await catalogWorkAccess(c.document, scopeId, principal);
      const { config, hidden } = await workTextProtection(c, options), known = getConfigKnownSecrets(config);
      const access = { ...grants, workTitle: (text: string) => hidden ? '[REDACTED]' : displayWorkText(text, known) };
      const authority = await integrity().catch((error: unknown) => { if (isCodedError(error, 'INTEGRITY_KEY_UNAVAILABLE')) return null; throw error; });
      const rollback = await rollbackEvidence(c.config, authority);
      try { authorizeApproval(c.document, 'inspect', scopeId, scopeId, principal); }
      catch (error) {
        if (isCodedError(error, 'APPROVAL_DENIED') || error instanceof PolicyAuthorizationError) return { ...access, ...rollback };
        throw error;
      }
      return { ...access, ...rollback, approvals: (input: unknown) => authority ? verifyApproval(input, authority) : null };
    },
    catalogKeyAbsent: () => localIntegrityKeyAbsent(c.layout, c.config.approvals.keyFile).catch(() => false),
    openCatalog: async () => openSqliteAgentCatalogStore(path, c.config.storage.sqlite, await integrity(), 'read'),
    openStore: async access => openSqliteCatalogEvolutionStore(path, c.config.storage.sqlite, access, identity =>
      new RunPolicyAuthorization({ load: async () => c.document }).mayInspect(identity, c.principal).then(visible =>
        visible && contextDispatchAuthorization(c, c.document).authorizeIdentity('read-output', identity, c.principal).then(() => true, () => false))),
    overlay: c.config.catalogEvolution.overlay,
    modelFacts: async () => {
      const reader = await openSqliteModelCatalogReader(path, { busyTimeoutMs: c.config.storage.sqlite.busyTimeoutMs });
      try { return catalogModelFacts(await memoryCatalogFacts(reader), memoryCatalogKey, composeModelRolePolicy(c.config['model_roles']).models); } finally { reader.close(); }
    }, mode: c.config.catalogEvolution.mode, now: Date.now });
};

/** S8-2 `deckent agents stats` / MCP `inspect_agent_stats`: the catalog's `inspect` read; never creates a key, database or migration. */
export async function inspectConfiguredAgentStats(root: string, input: unknown, options: ConfigLoadOptions = {}): Promise<AgentStatsView> {
  try {
    const query = agentStatsQuerySchema.parse(input), c = await loadConfiguredScopeContext(root, query.scopeId, { ...options, heal: false }, 'read');
    return await application(c, await c.path(), options).inspectStats(query);
  } catch (error) { throw queryFailure(error); }
}
/** Off: no loads; shadow/on: one bounded page off the hot path, no model call. The loop reports failures; Runs never read this record. */
export function prepareConfiguredCatalogAggregation(projectRoot: string, options: ConfigLoadOptions, mode: string) {
  if (mode !== 'shadow' && mode !== 'on') return null;
  return Object.freeze({ async run(scopeId: string) {
    try { const c = await loadConfiguredScopeContext(projectRoot, scopeId, options, 'write', undefined, undefined, 'require'); return await application(c, await c.path(), options, aggregatorOf(c, scopeId)).runPass(scopeId, mode); }
    catch (error) { throw queryFailure(error); }
  } });
}
/** The aggregator uses its own workload principal, enrolled key and memory read filter; no key means no write, refused/held lessons count none. */
function aggregatorOf(c: Context, scopeId: string): Pick<CatalogEvolutionDependencies, 'writer' | 'lessons'> {
  const principal = catalogAggregatorFor(c.principal, scopeId), standing = new AgentStandingApplication(catalogDependencies(c, principal));
  return { writer: { producer: { issuer: principal.issuer, subject: principal.subject }, ready: id => standing.ready(id), record: (id, change) => standing.record(id, change) },
    lessons: async id => {
      // Its `memory`/`inspect` refused (not granted) or a held read: no lesson counts, never a pass failure.
      const read = await (await memoryJournalFor({ ...c, principal }, 'read')).lessonRefs(id).catch((error: unknown) => { if (error instanceof PolicyAuthorizationError) return null; throw error; });
      return read?.status === 'ok' ? read.items : [];
    } };
}
