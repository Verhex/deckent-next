import { chmod, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bindChatOperations } from '#composition/core/chat-operations/index.js';
import type { PlanServiceRun } from '#composition/core/agent-turn/index.js';
import { proposeConfiguredRun } from '#composition/core/runs/index.js';
import { loadConfiguredScopeContext } from '#composition/core/scoped-request/index.js';
import { DECKENT_OPERATIONS, type DeckentOperationId } from '#engine/index.js';
import { firstRunProposalRules, mcpPrincipalRef } from '#domain/index.js';
import { withMcpPrincipal } from '#adapters/index.js';
import { shortId } from '#platform/index.js';
import { closeModeRuntimes, me, modeRuntime, rule } from '../support/agent-turn-modes.js';
import { proposalFixture } from '../support/run-proposal.js';

// Owner 379: the model answers "which jobs wait?" from deckent's real state through one read tool, inside BOTH the AI actor's and the person's authority.
afterEach(async () => { await closeModeRuntimes(); vi.restoreAllMocks(); });
const AI = mcpPrincipalRef(me[0]!), SECRET = 'ghp_0123456789abcdefghijklmnopqrstuvwxyzAB';
const grant = (id: string, kind: string, actions: string[], principals: readonly object[], effect = 'allow') => ({ id, effect, actions, scopes: ['scope'], principals, resource: { kind, ids: 'all' } });
const OBSERVE = [['run', 'inspect'], ['attempt', 'read-output'], ['approval', 'inspect'], ['provider-spend-account', 'inspect'], ['model-invocation', 'inspect'], ['scope', 'inspect']] as const;
const grants = (without: { ai?: string; person?: string } = {}) => OBSERVE.flatMap(([kind, action]) => [...(without.ai === kind ? [] : [grant(`ai-${kind}`, kind, [action], [AI])]),
  ...(without.person === kind ? [] : [grant(`person-${kind}`, kind, [action], me)])]);
const V20 = firstRunProposalRules([], me[0]!, ['scope']).wanted as unknown as Record<string, unknown>[];
const RUN = '3f2b8c1e-1111-4222-8333-444455556666';
/** The real Run proposal and admission with a fixed plan: one job that waits for the person's approval. */
const plan: PlanServiceRun = async (root, command, options) => {
  const { principal } = await loadConfiguredScopeContext(root, command.scopeId, options, 'write');
  const draft = proposalFixture('business', { id: principal.id, issuer: principal.issuer, subject: principal.subject });
  return proposeConfiguredRun(root, { ...draft, scopeId: command.scopeId, commandId: command.commandId, proposalId: command.commandId, runId: command.commandId === 'second' ? '9a9a9a9a-1111-4222-8333-444455556666' : RUN }, options);
};
const doctor = vi.fn(async () => ({ state: 'warnings' as const, rows: [{ id: 'docker', state: 'warning', text: `Docker is not running ${SECRET}`, next: 'Start Docker' }] }));
const start = (extra: Record<string, unknown>[] = [], without: Parameters<typeof grants>[0] = {}) =>
  modeRuntime({ grants: [...grants(without), ...V20, ...extra], mode: null, planWork: plan, chatOperations: bindChatOperations(doctor) });
type Fixture = Awaited<ReturnType<typeof modeRuntime>>;
const offered = (f: Fixture) => (f.sent.at(-1) as unknown as { tools?: { function: { name: string; parameters: { properties: { operation: { enum: string[] } } } } }[] }).tools?.find(tool => tool.function.name === 'deckent')?.function.parameters.properties.operation.enum;
const ask = (f: Fixture, operation: string, input?: object) => f.call('deckent', { operation, ...(input ? { input } : {}) });
const durable = (f: Fixture) => JSON.stringify(['runs', 'run_receipts', 'approvals'].map(table => f.rows(`SELECT * FROM ${table}`)));

describe.skipIf(process.platform !== 'linux')('the deckent tool over the real service', () => {
  it('every operation answers from the real state, with short numbers, no secret, no card and no write', async () => {
    const f = await start();
    expect(JSON.parse((await ask(f, 'runs.list')).text), 'an empty scope says zero').toMatchObject({ total: 0, awaitingApproval: 0, runs: [] });
    const proposed = await f.call('propose_work', { request: 'Buy paper' }, 'allow');
    expect(f.rows('SELECT * FROM runs'), proposed.text).toHaveLength(1);
    // A second proposal by the AI actor outside the chat leaves its card waiting for the person.
    const waiting = await withMcpPrincipal(() => plan(f.project, { scopeId: 'scope', commandId: 'second' } as never, { env: f.env }, undefined as never, undefined as never)).catch((error: unknown) => error);
    expect(f.rows("SELECT * FROM approvals").length, JSON.stringify(waiting)).toBe(2);
    const before = durable(f);
    const read = async (id: DeckentOperationId, input?: object) => {
      const answer = await ask(f, id, input);
      expect(answer, `${id}: ${answer.text}`).toMatchObject({ status: 'ok', card: false });
      expect(answer.text).not.toContain(RUN); expect(answer.text).not.toContain(SECRET);
      return JSON.parse(answer.text) as Record<string, unknown>;
    };
    // The second request is not a job before its yes: the list says that something waits there too, so "which jobs wait?" never answers "none".
    expect(await read('runs.list')).toMatchObject({ total: 1, awaitingApproval: 1, runs: [{ run: shortId(RUN), state: expect.any(String), tasks: { total: 1, done: 0 } }] });
    expect(await read('runs.show', { run: shortId(RUN) })).toMatchObject({ run: shortId(RUN), total: 1, tasks: [{ phase: expect.any(String) }] });
    expect(await read('workers.list')).toMatchObject({ total: 0, workers: [] });
    expect(await read('approvals.list')).toMatchObject({ total: 1, approvals: [{ about: expect.any(String), summary: expect.any(String), minutesLeft: expect.any(Number) }] });
    expect(await read('deliveries.list')).toMatchObject({ total: 0, deliveries: [] });
    expect(await read('models.list')).toMatchObject({ total: 1, models: [{ model: 'native-chat', connection: 'local-openai', ready: false, thisChat: true, problem: 'MODEL_INVOCATION_RESULT_LIMIT' }] });
    expect(await read('spending.show')).toMatchObject({ operation: 'spending.show', budget: 'not-recorded' }); // as `models spending`: no account snapshot, which never means zero spend
    expect(await read('installation.check')).toMatchObject({ total: 1, state: 'warnings', problems: [{ check: 'docker', next: 'Start Docker' }] });
    expect(offered(f)).toEqual(Object.keys(DECKENT_OPERATIONS));
    expect(durable(f)).toBe(before);
    // A key that is there but cannot be trusted hides a waiting card: that is a failed read, never "no approvals".
    const keys = join(f.data, 'approvals'), key = join(keys, (await readdir(keys)).find(name => name.endsWith('.key') && !name.includes('salt'))!);
    await chmod(key, 0o644);
    expect(await ask(f, 'approvals.list')).toMatchObject({ status: 'error', text: expect.stringContaining('not an empty list') });
    await chmod(key, 0o600);
    expect(await ask(f, 'runs.show', { run: 'ffffffff' })).toMatchObject({ status: 'error', text: expect.stringContaining('job-not-found') });
    expect(await ask(f, 'runs.show', {})).toMatchObject({ status: 'error', text: expect.stringContaining('input schema') });
  }, 60_000);

  it.each([['the AI actor', { ai: 'run' }], ['the person', { person: 'run' }]] as const)('a grant %s lacks removes the operation from the offer and refuses its call; the rest stays', async (_who, without) => {
    const f = await start([], without), refused = await ask(f, 'runs.list');
    expect(offered(f)).toEqual(['approvals.list', 'models.list', 'spending.show']);
    expect(refused.status).not.toBe('ok'); expect(refused.text).not.toContain('"total"');
    expect(await ask(f, 'approvals.list')).toMatchObject({ status: 'ok' });
  }, 60_000);

  it('an explicit rule against the tool closes it whole', async () => {
    const f = await start([rule('no-deckent', 'agent-tool', ['deckent'], 'deny')]);
    expect((await ask(f, 'approvals.list')).status).not.toBe('ok');
    expect(offered(f)).toBeUndefined();
  }, 60_000);

  it('a revocation after the offer applies to the next call, and a failed read is never told as an empty list', async () => {
    const f = await start();
    doctor.mockRejectedValueOnce(new Error('probe broke'));
    const failed = await ask(f, 'installation.check');
    expect(failed).toMatchObject({ status: 'error', text: expect.stringContaining('not an empty list') }); expect(failed.text).not.toContain('probe broke');
    await f.writeAuthority([...grants(), grant('person-no-approvals', 'approval', ['inspect'], me, 'deny')], null, 'r2');
    expect((await ask(f, 'approvals.list')).status).not.toBe('ok');
  }, 60_000);
});
