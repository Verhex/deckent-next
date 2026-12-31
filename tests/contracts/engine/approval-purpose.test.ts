import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { approvalRecordSchema, approvalRequestSchema, mcpPrincipalRef, type ApprovalRecord, type VerifiedPrincipal } from '#domain/index.js';
import * as engine from '#engine/index.js';
import { openSqliteApprovalStore } from '#adapters/core/approval-store/index.js';
import { createHmacIntegrity } from '#platform/core/integrity/index.js';
import { SQLITE_STORAGE_OPTIONS } from '#platform/core/config-fields/index.js';

const hash = 'd'.repeat(64), requester = { id: 'person', issuer: 'host', subject: 'uid:1' };
const base = { approvalId: 'card', scopeId: 'scope', requester, policyRevision: 'policy', summary: 'asked', createdAt: 1000, expiresAt: 5000 };
const call = { kind: 'agent-tool-call', turnId: 'turn', round: 1, index: 0, tool: 'shell', toolVersion: 1, resource: '/work', argsDigest: hash } as const;
const operation = { kind: 'operation', operation: { id: 'invoice.post', version: 1 }, target: { kind: 'erp', id: 'INV-1' }, commandId: 'command', inputDigest: hash,
  targetBinding: hash, expectedVersion: null, compensates: null } as const;
const facts = { risk: { source: 'cell', cell: 'shell' }, reversibility: null, onExpiry: 'nothing-runs', requiredAssurance: 'peer-session' } as const;
const result = { ...call, purpose: 'show-result', resultDigest: 'a'.repeat(64), shownDigest: 'b'.repeat(64), displayRule: 1 } as const;
const declare = { kind: 'operation', purpose: 'declare', operation: operation.operation, target: operation.target, commandId: 'command', sequence: 3, recordDigest: hash,
  location: { installationId: 'installation', projectId: 'project' }, answer: 'absent', outcome: 'applied', reasonDigest: 'a'.repeat(64), artifactDigest: 'b'.repeat(64) } as const;
const declareFacts = { ...facts, risk: { source: 'effect-class', effectClass: 'write', authority: false } } as const;

it('keeps the bytes and digests of every card sealed before purposes existed', () => {
  // Digests taken with the code of ledger 81 (b9db049a8).
  const requests = [{ schemaVersion: 2, ...base, subject: call, actionDigest: engine.agentToolCallActionDigest('scope', call) },
    { schemaVersion: 3, ...base, subject: call, actionDigest: engine.agentToolCallActionDigest('scope', call), facts },
    { schemaVersion: 3, ...base, subject: operation, actionDigest: engine.operationApprovalActionDigest('scope', operation, requester), facts: declareFacts }];
  expect(requests.map(request => { const parsed = approvalRequestSchema.parse(JSON.parse(JSON.stringify(request)));
    return [parsed.actionDigest, engine.approvalRequestDigest(parsed), createHash('sha256').update(JSON.stringify(parsed)).digest('hex')]; })).toEqual([
    ['f1d04a09c978a2d4b527ae6147bf7a60797c1b19d52e3b03d85294819ef1003a', '3d4db557edefb7d364ee144439252e931f1975df0aa5dfb5313c97b43a0e1d12', 'e0229b53fde3039188d9d2c0cf5676c2be5bdf3fd082b75b92a02b1ae9e676ef'],
    ['f1d04a09c978a2d4b527ae6147bf7a60797c1b19d52e3b03d85294819ef1003a', '9eae797f0759509fad83df48d74c8d61ce128b71f6833d045315e8f960fa6577', '037af6e39846f7fca21530e7b844778d050ed2ba8fabcd6635fc8e2f2476d5fb'],
    ['2b72b14b3a8f58801b3265b399bf65ce8146925d70ab914e3f40ad6d114d4c78', '0830a8493414818d90b7cde99edf2a55c5619500432d270d3bb48696708f180c', '3d73341af571f710afc799a0dbe2535418227b488176f91675574313895b0d6f'],
  ]);
});

it('never reads a run card as another purpose, nor the reverse', () => {
  const parse = (request: object) => approvalRequestSchema.safeParse({ ...base, actionDigest: hash, ...request }).success;
  expect(parse({ schemaVersion: 5, subject: result, facts: { ...facts, onExpiry: 'result-not-shown' } })).toBe(true);
  expect(parse({ schemaVersion: 5, subject: declare, facts: declareFacts })).toBe(true);
  expect(parse({ schemaVersion: 5, subject: { ...declare, location: null }, facts: declareFacts })).toBe(true);
  // A purpose needs v5, v5 needs a purpose, and each card says its own consequence of silence.
  for (const wrong of [{ schemaVersion: 3, subject: result, facts }, { schemaVersion: 2, subject: declare }, { schemaVersion: 5, subject: call, facts }, { schemaVersion: 5, subject: operation, facts },
    { schemaVersion: 5, subject: result, facts }, { schemaVersion: 5, subject: declare, facts: { ...declareFacts, onExpiry: 'result-not-shown' } },
    { schemaVersion: 3, subject: call, facts: { ...facts, onExpiry: 'result-not-shown' } }, { schemaVersion: 5, subject: { ...result, shownDigest: undefined }, facts: { ...facts, onExpiry: 'result-not-shown' } },
    { schemaVersion: 5, subject: result, facts: { ...facts, onExpiry: 'result-not-shown' }, preview: { schemaVersion: 1, argsDigest: hash, text: 'x', cut: null } }]) expect(parse(wrong), JSON.stringify(wrong)).toBe(false);
  const run = engine.agentToolCallActionDigest('scope', call), shown = engine.agentToolResultActionDigest('scope', result);
  expect(new Set([run, shown, engine.agentToolResultActionDigest('scope', { ...result, shownDigest: hash }), engine.agentToolResultActionDigest('scope', { ...result, resultDigest: hash }),
    engine.agentToolResultActionDigest('scope', { ...result, displayRule: 2 })]).size).toBe(5);
  const statements = [declare, { ...declare, outcome: 'not-applied' as const }, { ...declare, sequence: 4 }, { ...declare, recordDigest: 'e'.repeat(64) }, { ...declare, reasonDigest: hash }, { ...declare, artifactDigest: hash }, { ...declare, location: null }];
  expect(new Set([engine.operationApprovalActionDigest('scope', operation, requester), ...statements.map(subject => engine.effectDeclarationActionDigest('scope', subject, requester))]).size).toBe(8);
});

it('lets only a person at the terminal answer a card with a purpose, the requester included, and never for a session', async () => {
  const root = await mkdtemp(join(tmpdir(), 'deckent-purpose-'));
  const journal = openSqliteApprovalStore(join(root, 'ledger.db'), SQLITE_STORAGE_OPTIONS.parse({ busyTimeoutMs: 2000, journalMode: 'wal', durability: 'full' }), 'allow');
  try {
    const integrity = createHmacIntegrity('key', randomBytes(32)), person = { ...requester, assurance: 'os-user', scopeIds: ['scope'] } as unknown as VerifiedPrincipal;
    const ai = { ...person, ...mcpPrincipalRef(person), assurance: 'workload-verified' } as VerifiedPrincipal;
    let actor = person, witnessed = true;
    const session = () => ({ schemaVersion: 1, sessionId: 'session', authorityRef: 'authority', principalRef: { id: actor.id, issuer: actor.issuer, subject: actor.subject }, kind: actor.assurance, scopeIds: ['scope'], authenticatedAt: 0, expiresAt: 9000 });
    const sessions = { verifySession: async () => ({ principal: actor, session: session() }), isSessionActive: async () => true, revoke: async () => {} };
    const capabilities = engine.createTurnDecisionCapabilities();
    // Everything a company can grant is granted: the purpose rule stands on its own.
    const policy = { schemaVersion: 1, revision: 'policy', restrictions: [], grants: [{ id: 'g', effect: 'allow', principals: 'all', scopes: 'all', actions: 'all', resource: { kind: 'approval', ids: 'all' } },
      { id: 'ai', effect: 'allow', principals: [{ issuer: ai.issuer, subject: ai.subject }], scopes: ['scope'], actions: ['decide'], resource: { kind: 'approval', ids: 'all' } }] };
    const app = new engine.ApprovalApplication(journal.store, { verify: async () => actor }, sessions as never, { load: async () => policy as never }, integrity,
      { sample: () => ({ wallMs: 2000, monotonicMs: 0 }) }, 'local-sdk', 20, undefined, undefined, { interactive: async () => witnessed, producers: [capabilities], peerPid: process.pid });
    for (const [subject, cardFacts, actionDigest] of [[result, { ...facts, onExpiry: 'result-not-shown' }, engine.agentToolResultActionDigest('scope', result)],
      [declare, declareFacts, engine.effectDeclarationActionDigest('scope', declare, requester)]] as const) {
      const id = subject.purpose, command = { schemaVersion: 1, scopeId: 'scope', approvalId: id, commandId: `${id}-1`, expectedRevision: 0, decision: 'allow', reason: 'ok' };
      const card = journal.store.create(engine.sealApproval({ request: approvalRequestSchema.parse({ ...base, schemaVersion: 5, approvalId: id, subject, actionDigest, facts: cardFacts }), revision: 0, status: 'pending', decision: null }, integrity));
      for (const decision of ['allow', 'deny']) {
        actor = ai; witnessed = true; await expect(app.decide({ ...command, decision })).rejects.toMatchObject({ code: 'AI_AUTHORITY_NON_DELEGABLE' });
        actor = person; witnessed = false; await expect(app.decide({ ...command, decision })).rejects.toMatchObject({ code: 'APPROVAL_DENIED' });
      }
      witnessed = true;
      await expect(app.decide({ ...command, standing: 'session' })).rejects.toMatchObject({ code: 'APPROVAL_INVALID' });
      await expect(app.renew({ schemaVersion: 1, scopeId: 'scope', approvalId: id, commandId: `${id}-again`, expectedRevision: 0, reason: 'again' }, 1000)).rejects.toMatchObject({ code: 'APPROVAL_CONFLICT' });
      expect(journal.store.load('scope', id)).toEqual(card);
      // Showing a result takes the key of the turn's own card, whatever risk its producer wrote: another terminal of the same person may only decline.
      if (subject === result) await expect(app.decide(command)).rejects.toMatchObject({ code: 'APPROVAL_ASSURANCE_INSUFFICIENT' });
      const decisionCapability = capabilities.mint({ scopeId: 'scope', approvalId: id, principal: person, peerPid: process.pid, expiresAt: 5000 }, 2000);
      const decided = await app.decide(subject === result ? { ...command, decisionCapability } : command);
      expect(engine.decidedRefusal(decided, null)).toBeNull();
      // The same allow recorded without a person's evidence admits nothing.
      const forged = engine.sealApproval({ request: decided.request, revision: decided.revision, status: 'decided', decision: { ...decided.decision!, deciderClass: 'ai-policy', assurance: 'ai-policy' } as ApprovalRecord['decision'] }, integrity);
      expect(engine.decidedRefusal(approvalRecordSchema.parse(forged), null)).toBe('APPROVAL_DENIED');
    }
    // The same result finds its own answer again; other content, or the same content shown differently, asks anew. The undeclared risk keeps the allow to the turn's card.
    const again = (subject: typeof result | Omit<typeof result, 'shownDigest'> & { shownDigest: string }) => engine.requestToolResultApproval(journal.store, integrity, { scopeId: 'scope', requester, policyRevision: 'policy', summary: 'asked',
      createdAt: 1000, expiresAt: 5000, subject, facts: engine.undeclaredAgentToolApprovalFacts('scope') });
    expect(again(result)).toMatchObject({ status: 'decided', request: { approvalId: 'show-result' } });
    const other = again({ ...result, shownDigest: hash });
    expect(other).toMatchObject({ status: 'pending', revision: 0, request: { schemaVersion: 5, facts: { risk: null, onExpiry: 'result-not-shown', requiredAssurance: 'turn-bound' } } });
    expect(again({ ...result, shownDigest: hash })).toEqual(other);
    // A service start closes a result card whose turn is gone, like a call's own card.
    expect(engine.expireOrphanedToolCallApprovals(journal.store, integrity, 10)).toEqual({ expired: 1, failed: 0 }); expect(again({ ...result, shownDigest: hash })).toMatchObject({ status: 'expired', request: { approvalId: other.request.approvalId } });
    // An answer about the result is not found as an answer to run the call, and the reverse.
    expect(journal.store.findToolCall('scope', engine.agentToolCallActionDigest('scope', call))).toBeNull();
    expect(journal.store.findOperation('scope', engine.operationApprovalActionDigest('scope', operation, requester))).toBeNull();
  } finally { journal.close(); await rm(root, { recursive: true, force: true }); }
});
