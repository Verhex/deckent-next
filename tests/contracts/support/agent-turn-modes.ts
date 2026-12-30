import { terminalRequest } from './approval-terminal.js';
import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { hostname, tmpdir, userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { encodeModelBindingDefinition } from '#domain/core/provider-catalog/index.js';
import type { AgentTurnStreamEvent } from '#domain/index.js';
import { openSqliteModelActivationStore, type ShellSandboxFactory } from '#adapters/index.js';
import { loadProposalViews } from '#surfaces/index.js';
import { ModelActivationApplication, ModelBindingApplication, modelInvocationTargetId } from '#engine/index.js';
import { createConfiguredRuntimeClient, startConfiguredRuntimeService } from '#composition/core/runtime-service/index.js';
import type { CreateChatOperations, PlanServiceRun } from '#composition/core/agent-turn/index.js';
import { ensureConfiguredTerminalIdentity } from '#composition/core/scoped-request/index.js';
import { clearConfigCache, ErrorRegistry, prepareProductFile, resolveGlobalConfigReadPath, resolveProductLayout } from '#platform/index.js';
import { fixtureBudget } from '../../fixtures/priced-provider.js';
import { businessWorkClasses, fixtureDockerRegistry } from './execution-registry.js';
import { openConfiguredAttemptStore } from './configured-open.js';

/**
 * Real runtime service (in process) for the permission-mode matrix (T-L4 slice 4a): a local OpenAI-chat fixture answers each round
 * with the next scripted tool call, and the company policy (v2) and the person's bindings (v2, `modes`) are real layout files read
 * through the file policy source, as in production.
 */
const roots: string[] = [], servers: Server[] = [], services: Awaited<ReturnType<typeof startConfiguredRuntimeService>>[] = [];
export async function closeModeRuntimes() {
  for (const service of services.splice(0)) { await service.stop().catch(() => undefined); await service.done.catch(() => undefined); }
  for (const server of servers.splice(0)) { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
  clearConfigCache(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
}
export const reference = { providerId: 'local-openai', providerVersion: 1, modelId: 'chat', modelVersion: 1 };
const model = { id: 'chat', version: 1, nativeId: 'native-chat', protocols: [{ family: 'openai-chat-completions', version: 'v1',
  capabilities: [{ id: 'tool-calls', version: 1, state: 'supported' }] }] };
const catalog = { schemaVersion: 1 as const, revision: 'catalog-1', providers: [{ id: 'local-openai', version: 1, models: [model] }] };
const tariff = { kind: 'operator-static', version: 1, currency: 'USD', inputMinorUnitsPerMillionTokens: 0, outputMinorUnitsPerMillionTokens: 0 } as const;
const sqlite = { busyTimeoutMs: 1_000, journalMode: 'delete' as const, durability: 'full' as const };
export const principal = { id: `os:${userInfo().uid}`, issuer: hostname(), subject: String(userInfo().uid), assurance: 'os-user' as const, scopeIds: ['scope'] };
export const me = [{ issuer: principal.issuer, subject: principal.subject }];
/** A bindings v2 mode name (read through the v3 mapping since MODES-3), or a v3 entry. */
export type Mode = 'ask' | 'auto-edit' | 'full-auto' | { readonly mode: 'standart' | 'full-auto' | 'full-access'; readonly askEdits?: true };
type Effect = 'allow' | 'deny' | 'require-approval';

/** One company rule; `eligible` sets the policy v2 `modeEligible` flag (only meaningful on require-approval). */
export const rule = (id: string, kind: string, ids: string[], effect: Effect, eligible = false, actions = kind === 'operation' ? ['execute'] : ['invoke']) =>
  ({ id, effect, actions, scopes: ['scope'], principals: me, resource: { kind, ids }, ...(eligible ? { modeEligible: true } : {}) });
const FULL_AUTO_GRANT = { id: 'full-auto-set', effect: 'allow', actions: ['set'], scopes: ['scope'], principals: me, resource: { kind: 'permission-mode', ids: ['full-auto'] } };
const baseGrants = [
  { id: 'invoke', effect: 'allow', actions: ['invoke', 'inspect', 'inspect-content', 'cancel-invocation'], scopes: ['scope'], principals: me,
    resource: { kind: 'model-invocation', ids: [modelInvocationTargetId(reference)] } },
  { id: 'scope', effect: 'allow', actions: ['inspect'], scopes: ['scope'], principals: me, resource: { kind: 'scope', ids: ['scope'] } },
  { id: 'decide', effect: 'allow', actions: ['inspect', 'decide'], scopes: ['scope'], principals: me, resource: { kind: 'approval', ids: 'all' } }];

export async function modeRuntime(input: { grants: Record<string, unknown>[]; mode: Mode | null;
  /** SHELL-AUTONOMY: the `terminal.shell` section (realm) and the sandbox providers (code-only port) when a test pins them. */
  shell?: Record<string, unknown>; sandboxes?: ShellSandboxFactory; dataRoot?: string; /** alpha.64 B: the service's plan port `propose_work` runs. */ planWork?: PlanServiceRun; /** Owner 379: `false` closes direct work (`terminal.directWork`). */ directWork?: false; /** Owner 379: the `deckent` tool's operations (absent: not offered). */ chatOperations?: CreateChatOperations;
  /** alpha.64 B: the fixture model is also the Brain (a `brain` role row); every non-streamed request (a planning call) is answered with this content. */ brain?: string; reply?: string }) {
  const root = await mkdtemp(join(tmpdir(), 'deckent-modes-')); roots.push(root);
  const project = join(root, 'project'), data = input.dataRoot ? join(project, input.dataRoot) : join(root, 'data'), home = join(root, 'home');
  await Promise.all([mkdir(join(project, '.deckent'), { recursive: true, mode: 0o700 }), mkdir(join(project, 'src'), { recursive: true }),
    mkdir(home, { mode: 0o700 })]);
  await mkdir(data, { recursive: true, mode: 0o700 });
  await writeFile(join(project, 'src', 'a.ts'), 'export const a = 1;\n');
  // `sent`: every request body the model endpoint received, in order (PROMPT-POSTURE reads the sent system prompt).
  const state = { requests: 0, script: [] as { name: string; arguments: string; also?: readonly { name: string; arguments: string }[] }[],
    /** One turn's rounds (`version: '$version'`: the last file token this call's own messages show, as a model would copy it; none shown, none sent): `before` runs while the model writes the round's calls (what happens to the project meanwhile). */ rounds: null as { before?: () => Promise<void>; calls: [string, Record<string, unknown>][] }[] | null, sent: [] as { messages: { role: string; content: string }[] }[] };
  const chunk = (delta: Record<string, unknown>, finish: string | null = null) => `data: ${JSON.stringify({ id: 'chatcmpl-turn',
    object: 'chat.completion.chunk', created: 1, model: 'native-chat', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
  const usage = `data: ${JSON.stringify({ id: 'chatcmpl-turn', object: 'chat.completion.chunk', created: 1, model: 'native-chat', choices: [],
    usage: { prompt_tokens: 20, completion_tokens: 8, total_tokens: 28 } })}\n\n`;
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const body: Buffer[] = []; req.on('data', (part: Buffer) => body.push(part));
    req.on('end', async () => {
      const sent = JSON.parse(Buffer.concat(body).toString('utf8')) as (typeof state.sent)[number] & { stream?: boolean };
      state.sent.push(sent);
      if (input.brain !== undefined && sent.stream !== true) { // a planning call is one JSON answer, never a turn round
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ id: 'chatcmpl-brain', object: 'chat.completion', created: 1, model: 'native-chat', choices: [{ index: 0, finish_reason: 'stop',
          message: { role: 'assistant', content: input.brain } }], usage: { prompt_tokens: 20, completion_tokens: 8, total_tokens: 28 } })); return;
      }
      if (state.rounds) {
        const round = state.rounds.shift(), n = state.sent.length; await round?.before?.(); if (!round) state.rounds = null;
        const token = sent.messages.flatMap(message => message.role === 'tool' ? [...message.content.matchAll(/version=(fv1-[0-9a-f]{16})/gu)].map(found => found[1]) : []).at(-1);
        const written = (args: Record<string, unknown>) => JSON.stringify(args['version'] === '$version' ? { ...args, version: token } : args);
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end([...(round ? [chunk({ role: 'assistant', content: '' }), ...round.calls.map(([name, args], index) => chunk({ tool_calls: [{ index, id: `call_${n}_${index}`, type: 'function', function: { name, arguments: written(args) } }] })), chunk({}, 'tool_calls')]
          : [chunk({ role: 'assistant', content: 'Ok.' }), chunk({}, 'stop')]), usage, 'data: [DONE]\n\n'].join('')); return;
      }
      // Odd requests are the call round of a turn, even ones its closing round.
      const call = state.requests++ % 2 === 0 ? state.script.shift() : undefined;
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const parts = call
        ? [chunk({ role: 'assistant', content: '' }), chunk({ tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: call.name, arguments: '' } }] }),
          chunk({ tool_calls: [{ index: 0, function: { arguments: call.arguments } }] }),
          ...(call.also ?? []).map((next, at) => chunk({ tool_calls: [{ index: at + 1, id: `call_${at + 2}`, type: 'function', function: next }] })), chunk({}, 'tool_calls'), usage, 'data: [DONE]\n\n']
        : [chunk({ role: 'assistant', content: input.reply ?? 'Ok.' }), chunk({}, 'stop'), usage, 'data: [DONE]\n\n'];
      res.end(parts.join(''));
    });
  });
  servers.push(server); await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('FIXTURE_ADDRESS');
  const definition = { encodingVersion: 1 as const, provider: { id: 'local-openai', version: 1 }, model };
  const binding = { encodingVersion: 1 as const, algorithm: 'sha256' as const, digest: createHash('sha256').update(encodeModelBindingDefinition(definition)).digest('hex') };
  const profile = { schemaVersion: 1, id: 'local', version: 1, scopeId: 'scope', reference, bindingDigest: binding.digest,
    protocol: { family: 'openai-chat-completions', version: 'v1' }, adapter: { id: 'openai-chat-http', version: 4,
      definition: { endpoint: `http://127.0.0.1:${address.port}/v1/chat/completions`, maxOutputTokens: 256, authentication: { type: 'none' }, tariff } },
    allocation: { id: 'allocation', maxCalls: null, maxInFlight: 2 }, limits: { requestMaxBytes: 262144, responseMaxBytes: 65536, timeoutMs: 5000 } };
  await writeFile(join(project, '.deckent/config.json'), JSON.stringify({ layout: { root: data }, storage: { driver: 'sqlite', sqlite },
    provider_catalog: catalog, provider_invocation_profiles: { schemaVersion: 1, profiles: [profile] }, provider_spending: fixtureBudget(),
    terminal: { chat: { schemaVersion: 1, reference, maxCompletionTokens: 128 }, ...(input.shell ? { shell: input.shell } : {}), ...(input.directWork === false ? { directWork: false } : {}) },
    // alpha.64 B: with a plan port, a proposal admission (pool `p`, the `business` WorkClass) so `propose_work` reaches real run admission.
    ...(input.planWork ? { admission: { poolId: 'p', executionSlots: 1, inFlightSlots: 2, ordering: 'input-order', registry: { ...fixtureDockerRegistry(['purchase']), workClasses: businessWorkClasses() } } } : {}),
    cancellation: { maxConcurrentDeliveries: 1, recoveryPageSize: 1, maxAttempts: 1, retryDelayMs: 10, claimTtlMs: 100 },
    cancellationRuntime: { scopeIds: ['scope'], pollIntervalMs: 1000, failureBackoffMs: 1000 },
    service: { inputMaxBytes: 262144, responseMaxBytes: 65536, maxConnections: 8, maxConcurrentRequests: 4,
      maxConcurrentExecutions: 2, headerTimeoutMs: 1000, responseTimeoutMs: 1000, shutdownGraceMs: 50 } }), { mode: 0o600 });
  const ledger = await prepareProductFile(resolveProductLayout({ projectRoot: project, root: data }), 'ledger', ['-wal', '-shm', '-journal']);
  await new ModelActivationApplication({ async verify() { return principal; } }, { async authorize() { return { revision: 'seed', ruleId: 'seed' }; } },
    new ModelBindingApplication({ async read() { return catalog; } }), async () => openSqliteModelActivationStore(ledger, sqlite), () => 1)
    .admit({ schemaVersion: 1, action: 'activate', commandId: 'activate', scopeId: 'scope', reference, expectedRevision: 0,
      catalogRevision: 'catalog-1', expectedBinding: binding });
  const writeAuthority = async (grants: Record<string, unknown>[], mode: Mode | null, revision = 'r1') => {
    // PRE-9 (b): a stored full-auto counts only while the company grant allows it (re-checked on every call), so a fixture in full-auto holds it.
    const fullAuto = mode === 'full-auto' || (typeof mode === 'object' && mode?.mode === 'full-auto') ? [FULL_AUTO_GRANT] : [];
    await writeFile(join(data, 'policy.json'), JSON.stringify({ schemaVersion: 2, revision: `p-${revision}`, roles: [], separationOfDuties: [],
      restrictions: [], grants: [...baseGrants, ...fullAuto, ...grants] }), { mode: 0o600 });
    await writeFile(join(data, 'bindings.json'), JSON.stringify(mode === null ? { schemaVersion: 1, revision: `b-${revision}`, bindings: [] }
      : typeof mode === 'string' ? { schemaVersion: 2, revision: `b-${revision}`, bindings: [], modes: [{ id: 'me-mode', principal: me[0], scopes: ['scope'], mode }] }
        : { schemaVersion: 3, revision: `b-${revision}`, bindings: [], modes: [{ id: 'me-mode', principal: me[0], scopes: ['scope'], ...mode }] }), { mode: 0o600 });
  };
  await writeAuthority(input.grants, input.mode);
  const env = { HOME: home, USERPROFILE: home, PATH: process.env.PATH ?? '/usr/bin:/bin' };
  if (input.brain !== undefined) { const global = await resolveGlobalConfigReadPath(env); await mkdir(dirname(global), { recursive: true });
    await writeFile(global, JSON.stringify({ model_roles: { schemaVersion: 1, overlays: [{ schemaVersion: 1, revision: 'fixture-roles', roles: [],
      models: [{ channelId: reference.providerId, modelId: model.nativeId, version: 1, tier: 'frontier', roles: ['brain'] }], exceptions: [] }] } })); }
  await ensureConfiguredTerminalIdentity(project, 'scope', { env });
  if (input.planWork) { const { store } = await openConfiguredAttemptStore(project, { env }); try { await store.createExecutionPool({ schemaVersion: 1, poolId: 'p', capacity: { executionSlots: 1, inFlightSlots: 2 } }); } finally { store.close(); } }
  const service = await startConfiguredRuntimeService(project, { async onPage() {}, async onError() {} }, { env }, { ...(input.sandboxes ? { shellSandboxes: input.sandboxes } : {}), ...(input.planWork ? { planWork: input.planWork } : {}), ...(input.chatOperations ? { chatOperations: input.chatOperations } : {}),
    // The CLI host lends the proposal card and choice views (composition never imports surfaces); the fixture lends the same ones.
    proposalViews: () => loadProposalViews().then(([planning, config]) => ({ cardLines: planning.brainProposalCardLines, schemaChoices: config.configSchemaChoices })) });
  services.push(service);
  // LIVENESS-EINTR: what a failed status assertion needs to tell the turn's abort sources apart (service shutdown vs. a turn-level abort
  // with the service still running), without any runtime field: the service's own settlement and the last turn's decision responses.
  let serviceState = 'running', decisions: unknown[] = [];
  service.done.then(() => { serviceState = 'stopped'; }, (error: unknown) => { serviceState = `failed:${String((error as { code?: unknown } | null)?.code ?? 'unknown')}`; });
  const rows = (sql: string) => { const db = new DatabaseSync(ledger, { readOnly: true }); try { return db.prepare(sql).all(); } finally { db.close(); } };
  const exec = (sql: string) => { const db = new DatabaseSync(ledger); try { db.exec(sql); } finally { db.close(); } };
  const client = createConfiguredRuntimeClient(project, { env });
  let turns = 0;
  /** One turn with one tool call; an approval card is answered with `decision` (default deny) so a card never runs anything. `fullAccess`:
   * the turn is launched in full access (MODES-3, v17 `chatTurn.fullAccess`). */
  const call = async (name: string, args: Record<string, unknown>, decision: 'allow' | 'deny' = 'deny', options: { readonly fullAccess?: boolean; readonly language?: string; readonly content?: string; readonly sessionId?: string; /** v36: a terminal that opens windows for the person. */ readonly personSteps?: true; readonly cardWindows?: { version: 1; approvals?: true; deliveries?: true }; /** More calls of the same tool in the same round. */ readonly also?: readonly Record<string, unknown>[]; readonly rounds?: NonNullable<typeof state.rounds>;
    /** The same turn reads the call's file first: a whole-file write names the version it replaces (REV-376). */ readonly seen?: boolean; /** What the conversation's earlier turns left in the client's history. */ readonly history?: readonly unknown[] } = {}) => {
    if (options.seen) state.rounds = [{ calls: [['read_file', { path: args['path'] }]] }, { calls: [[name, { ...args, version: '$version' }]] }];
    else if (options.rounds) state.rounds = [...options.rounds]; else state.script.push({ name, arguments: JSON.stringify(args), ...(options.also ? { also: options.also.map(more => ({ name, arguments: JSON.stringify(more) })) } : {}) });
    const turnId = `turn-${++turns}`;
    const answer = await terminalRequest({ project, data, env }, 'chatTurn', { schemaVersion: 1, scopeId: 'scope', turnId,
      messages: [...options.history ?? [], { role: 'user', content: options.content ?? 'go' }], ...(options.fullAccess ? { fullAccess: true as const } : {}), ...(options.language ? { language: options.language } : {}), ...(options.sessionId ? { sessionId: options.sessionId } : {}), ...(options.cardWindows ? { cardWindows: options.cardWindows } : {}), ...(options.personSteps ? { personSteps: true as const } : {}) }, decision);
    // The wire error keeps its typed code and params (createError takes the params inside its options object).
    decisions = answer.decisions;
    if (!answer.response.ok) throw ErrorRegistry.createError(answer.response.error!.code, answer.response.error!.params ? { params: answer.response.error!.params } : {});
    const events = answer.events as AgentTurnStreamEvent[];
    const finished = events.filter(event => event.kind === 'tool.finished').at(options.seen ? -1 : 0);
    const text = events.flatMap(event => event.kind === 'message' && event.message.role === 'tool' ? [event.message.content] : []).at(options.seen ? -1 : 0) ?? '';
    return { result: answer.response.result, events, card: events.some(event => event.kind === 'approval.requested'), status: finished?.kind === 'tool.finished' ? finished.status : null, text, turnId };
  };
  /** Per-call decision audit events; `inventory` adds the D1 producer-inventory events that precede each composed decision (documented). The
   * turn-level `policy-turn` record (S5 D1: every refusal and plain allow of a turn, one row per turn) is read with `policyTurns`. */
  const audit = (inventory = false) => rows(`SELECT record FROM audit_events WHERE kind <> 'policy-turn'${inventory ? '' : " AND kind <> 'approval-assurance-registration'"} ORDER BY sequence`).map(row => JSON.parse(String((row as { record: string }).record)) as
    { event: { eventId: string; policyRevision: string; principal: unknown; subject: Record<string, unknown> & { call: Record<string, unknown> } } });
  const policyTurns = () => rows("SELECT record FROM audit_events WHERE kind = 'policy-turn' ORDER BY sequence").map(row => (JSON.parse(String((row as { record: string }).record)) as
    { event: { subject: { turnId: string; ceiling: boolean; refused: { count: number; calls: readonly Record<string, unknown>[] }; allowed: { count: number; calls: readonly Record<string, unknown>[] } } } }).event.subject);
  const counters = () => Object.fromEntries(rows('SELECT counter, count FROM audit_counters').map(row => [(row as { counter: string }).counter, (row as { count: number }).count]));
  /** The failure message for a turn assertion: the full event stream (with the `done` finish and note), the decision responses and the
   * service's settlement, e.g. `expect(result, f.evidence(result)).toMatchObject(...)`. */
  const evidence = (result: { readonly turnId: string; readonly events: readonly unknown[] }) =>
    JSON.stringify({ turnId: result.turnId, service: serviceState, events: result.events, decisions });
  return { service, project, data, ledger, rows, exec, call, audit, policyTurns, counters, writeAuthority, sent: state.sent, client, env, evidence,
    /** Queues the next turn's one tool call (for a test that drives `client.chatTurn` itself). */
    script: (name: string, args: Record<string, unknown>) => { state.script.push({ name, arguments: JSON.stringify(args) }); },
    /** Stops the fixture model endpoint (later rounds find nothing listening at its address). */
    stopModel: () => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }) };
}
