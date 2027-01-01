/** Built-in protocol vocabulary, not grants or configurable business policy.
 * Extensions may use other identifiers in generic policy documents; this catalog advertises only core operations (the v13 template's new actions
 * land with their alpha.48 consumers: until a consumer decides one, its grant allows nothing).
 */
export const policyResources = Object.freeze({
  beuserTranscript: Object.freeze({ kind: 'beuser-transcript' as const, actions: Object.freeze(['inspect'] as const) }),
  beuserSandbox: Object.freeze({ kind: 'beuser-sandbox' as const, actions: Object.freeze(['create', 'destroy'] as const) }),
  backup: Object.freeze({ kind: 'backup' as const, actions: Object.freeze(['create', 'verify', 'restore'] as const) }),
  config: Object.freeze({ kind: 'config' as const, actions: Object.freeze(['write'] as const) }),
  decision: Object.freeze({kind:'decision' as const, actions:Object.freeze(['prepare','ask','record','outcome','inspect'] as const)}),
  // S4 memory journal v1: the resource id is the scope. `inspect` reads (list, search, one entry with history); propose/verify/retire are the
  // application's transitions (no surface writes in v1). Verify additionally needs a human or an independent evaluation record (domain rule).
  // S4B-1: `contest` (narrowing: an entry withdrawn from model context until a person resolves it; S4B-3) and `purge` (a person's tombstone of the
  // content; S4B-4, A11). Until their consumers land a grant of either allows nothing; both are on the AI floor.
  memory: Object.freeze({ kind: 'memory' as const, actions: Object.freeze(['inspect', 'propose', 'verify', 'retire', 'contest', 'purge'] as const) }),
  // S7 agent/skill catalog core: the resource id is the scope. `inspect` reads agents and skills; `define` creates or revises an agent or a person's
  // own skill; `import` brings a skill from elsewhere (always also behind the pinned + signed floor, which no grant relaxes). S8-3/S8-4: the standing cards
  // (promote/demote/restore/retire: resource id `<scopeId>/<workClass>`), `dismiss` of a suggestion; `suggest`/`narrow` are the aggregator's only (AI floor).
  hub: Object.freeze({ kind: 'hub' as const, actions: Object.freeze(['inspect', 'sources.add', 'sources.remove', 'install', 'update', 'uninstall', 'export', 'refresh', 'search', 'publish', 'yank', 'revoke'] as const) }),
  agentCatalog: Object.freeze({ kind: 'agent-catalog' as const, actions: Object.freeze(['inspect', 'define', 'import', 'promote', 'demote', 'restore', 'retire', 'dismiss', 'suggest', 'narrow'] as const) }),
  // S8-5 signer keys: the resource id is the scope. `inspect` lists public rows; enrol/add/revoke/repair are a person's terminal cards (AI floor).
  skillSigner: Object.freeze({ kind: 'skill-signer' as const, actions: Object.freeze(['inspect', 'enrol', 'add', 'revoke', 'repair'] as const) }),
  approval: Object.freeze({ kind: 'approval' as const, actions: Object.freeze(['inspect', 'decide', 'renew'] as const) }),
  task: Object.freeze({ kind: 'task' as const, actions: Object.freeze(['execute'] as const) }),
  attempt: Object.freeze({ kind: 'attempt' as const, actions: Object.freeze(['execute', 'release', 'reconcile', 'recover-output', 'cancel', 'evaluate', 'read-output', 'prepare-integration', 'deliver-integration', 'adopt-integration', 'rollback-integration', 'deliver-working-tree'] as const) }),
  // `declare` closes an unknown effect by a person's answer. Only a rule that names it grants it (`namedActionOnly`), and never to an AI (floor).
  operation: Object.freeze({ kind: 'operation' as const, actions: Object.freeze(['execute', 'compensate', 'inspect', 'declare'] as const) }),
  scope: Object.freeze({ kind: 'scope' as const, actions: Object.freeze(['inspect'] as const) }),
  // `use` at Run admission and reservation. K5 typed hold (owner 2026-09-30): `hold`/`resume` stop and restart new reservations of the
  // whole installation-wide pool (installation-level authority: the scoped decision and a delegation over scopes 'all'), `inspect` reads it.
  // `release-quota` clears channel waits, separately from hold/resume/capacity; every affected pool needs installation authority.
  pool: Object.freeze({ kind: 'pool' as const, actions: Object.freeze(['use', 'hold', 'resume', 'inspect', 'set-capacity', 'release-quota'] as const) }),
  run: Object.freeze({ kind: 'run' as const, actions: Object.freeze(['create', 'inspect', 'cancel', 'reserve'] as const) }),
  taskDecision: Object.freeze({ kind: 'task-decision' as const, actions: Object.freeze(['accept', 'reject', 'answer'] as const) }),
  runDecision: Object.freeze({ kind: 'run-decision' as const, actions: Object.freeze(['resume', 'close'] as const) }),
  service: Object.freeze({ kind: 'service' as const, actions: Object.freeze(['shutdown'] as const) }),
  modelActivation: Object.freeze({ kind: 'model-activation' as const, actions: Object.freeze(['follow-family', 'activate', 'deactivate', 'inspect'] as const) }),
  modelInvocation: Object.freeze({ kind: 'model-invocation' as const, actions: Object.freeze(['invoke', 'inspect', 'inspect-content', 'purge-content', 'cancel-invocation'] as const) }),
  providerSpendAccount: Object.freeze({ kind: 'provider-spend-account' as const, actions: Object.freeze(['inspect', 'audit', 'reconcile', 'budget-revision'] as const) }),
  // Terminal agent tools (T-L3): the resource id is the tool name; every call of the loop is authorized with action invoke.
  agentTool: Object.freeze({ kind: 'agent-tool' as const, actions: Object.freeze(['invoke'] as const) }),
  // An MCP server (owner 2026-10-07, Jev 04f75210): the resource id is the server's registry name and `invoke` covers exactly that server's pinned
  // tools (trust pins them; an unpinned or drifted tool is never offered). It replaces the `agent-tool` side for MCP tools; the trust approval
  // writes it per server inside the approver's own authority (I2), and the first-run template's owner holds it for every server.
  mcpServer: Object.freeze({ kind: 'mcp-server' as const, actions: Object.freeze(['invoke'] as const) }),
  // A person setting their own terminal permission mode (T-L4 slice 4c): the resource id is the target mode; the rule never names
  // whose entry — only the caller's own entry is ever written. The mode itself creates no authority.
  permissionMode: Object.freeze({ kind: 'permission-mode' as const, actions: Object.freeze(['set'] as const) }),
  // A person's standing approval of one call pattern (PERSISTENT-APPROVALS G6): the resource id is the pattern key. It only lowers an approval.
  agentToolCall: Object.freeze({ kind: 'agent-tool-call' as const, actions: Object.freeze(['invoke'] as const) }),
  // A change of one stored secret of the installation's secret store (SECRET-WRITE, owner 2026-09-29 option A): the resource id is the secret's
  // name (the `$DECK:NAME` grammar). Reading a secret is not a policy action: references resolve for the configuration that names them.
  // `switch` (SECRET-STORE-SWITCH, owner 2026-10-08): move every secret into another registered store and select it.
  secret: Object.freeze({ kind: 'secret' as const, actions: Object.freeze(['set', 'delete', 'switch'] as const) }),
  // A configured work target (WORK-TARGETS, owner 2026-09-30 K2 = A): the resource id is the target id of `execution.workTargets`.
  // `use` is checked at Run admission and reservation (like pool use), `adopt` when an adoption or rollback moves the target's branch.
  workTarget: Object.freeze({ kind: 'work-target' as const, actions: Object.freeze(['use', 'adopt'] as const) }),
  // v13 (owner A48-D3a, INIT D2): installing one host execution environment (the resource id is its execution-environment registry id, e.g.
  // `docker`). Installation-wide; the consumer offers it only to a person at a real terminal, never to the MCP actor or an agent.
  executionEnvironment: Object.freeze({ kind: 'execution-environment' as const, actions: Object.freeze(['install'] as const) }),
  // v13 (owner A48-D3b, C-DOCTOR C2): a doctor repair of the installation itself (e.g. making its folder private); the resource id is the repair id.
  installation: Object.freeze({ kind: 'installation' as const, actions: Object.freeze(['repair', 'rebind', 'inspect', 'uninstall', 'purge'] as const) }),
  // v13 (owner 2026-10-19, MON-NAMES): the monitor names refused and failed scopes (id and reason) to a viewer holding this; others see counts.
  monitor: Object.freeze({ kind: 'monitor' as const, actions: Object.freeze(['inspect-scope-diagnostics'] as const) }),
  // v13 (owner 2026-10-19, CA-1): reading every principal's standing approvals (`deckent policy grants --all`); a person's own need no action.
  policy: Object.freeze({ kind: 'policy' as const, actions: Object.freeze(['inspect-standing-grants'] as const) }),
  // S6R-3 (owner K-B 2026-10-23; lead on s6 Q3): the owner's standing approval of one Nervous stop-list action (the resource id is the action);
  // the recovery broker applies a sealed proposal only under it. A person's grant only: the AI floor refuses it for every AI principal.
  recoveryAction: Object.freeze({ kind: 'recovery-action' as const, actions: Object.freeze(['apply'] as const) }),
  // alpha.56 G2 (owner Q-A1): a person's promotion of one measured Nervous rule (the resource id is `<ruleId>@<version>`): the broker treats only that
  // exact rule and version as `live`. A person's grant only: the AI floor refuses it for every AI principal; the shipped seed never changes.
  nervousRule: Object.freeze({ kind: 'nervous-rule' as const, actions: Object.freeze(['promote'] as const) }),
  // Owner 373: a Run's work permit (the resource id is the Run). A company narrows it here: a deny, a restriction or a require-approval of `use`
  // makes every delivery ask; no grant is needed and none widens it. The AI floor refuses it for every AI principal.
  workPermit: Object.freeze({ kind: 'work-permit' as const, actions: Object.freeze(['use'] as const) }),
});
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export type CorePolicyResource = keyof typeof policyResources;
export type CorePolicyAction<R extends CorePolicyResource> = typeof policyResources[R]['actions'][number];
const vocabulary = Object.freeze({ schemaVersion: 1 as const, resources: Object.freeze(Object.values(policyResources)) });
/** Public metadata only. Catalog inclusion never grants an action or authenticates a principal. */
export function getPolicyVocabulary() { return vocabulary; }
