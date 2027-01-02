import { expect, it } from 'vitest';
import { parseModelInvocationReceipt, modelInvocationRequestEvidence, encodeModelInvocationRequest, encodeModelInvocationProfile,
  resolveModelBindingDefinition, encodeModelBindingDefinition, type RunProposal } from '#domain/index.js';
import { assertRunProposalSource } from '#engine/index.js';
import { sha256 } from '#platform/index.js';
import { brainOutputDigest } from '#capabilities/index.js';
import { proposalFixture } from '../support/run-proposal.js';
const reference = { providerId: 'test-provider', providerVersion: 1, modelId: 'test-model', modelVersion: 1 };
const definition = resolveModelBindingDefinition({ schemaVersion: 1, revision: 'catalog', providers: [{ id: reference.providerId, version: 1,
  models: [{ id: reference.modelId, version: 1, nativeId: 'test-native', protocols: [{ family: 'chat', version: '1', capabilities: [] }] }] }] }, reference)!;
const binding = { encodingVersion: 1 as const, algorithm: 'sha256' as const, digest: sha256(encodeModelBindingDefinition(definition)) };
const command = { schemaVersion: 1 as const, commandId: 'planning-command', scopeId: 's', reference, catalogRevision: 'catalog', expectedBinding: binding, nativeRequest: {} };
const profile = { schemaVersion: 1 as const, id: 'profile', version: 1, scopeId: 's', reference, bindingDigest: binding.digest,
  protocol: { family: 'chat', version: '1' }, adapter: { id: 'test-adapter', version: 1, definition: {} },
  allocation: { id: 'test-allocation', maxCalls: 1, maxInFlight: 1 }, limits: { requestMaxBytes: 1024, responseMaxBytes: 2048, timeoutMs: 1000 } };
const proposal = proposalFixture(), requestDigest = sha256(encodeModelInvocationRequest(command)), profileDigest = sha256(encodeModelInvocationProfile(profile));
const responseDigest = sha256('retained-test-model-response');
const receipt = parseModelInvocationReceipt({ schemaVersion: 4, request: modelInvocationRequestEvidence(command, requestDigest),
  actor: { ...proposal.proposer, assurance: 'os-user' }, authorization: { revision: 'policy', ruleId: 'rule' }, definition, activationRevision: 1, profile, profileDigest,
  claim: { scopeId: 's', commandId: command.commandId, invocationId: 'planning-invocation', requestDigest, profileDigest }, claimedAtMs: 1,
  outcome: { schemaVersion: 4, state: 'responded', content: { schemaVersion: 1, kind: 'native-response', encoding: 'canonical-json', digest: responseDigest, byteLength: 1 }, observedAtMs: 2 } });
const modelProposal: RunProposal = { ...proposal, source: { kind: 'model', receipt: { commandId: command.commandId,
  invocationId: receipt.claim.invocationId, reference, responseDigest } } };
it('model attribution consumes an existing response receipt, projecting the actor without treating assurance as identity', () => {
  expect(() => assertRunProposalSource(modelProposal, receipt)).not.toThrow();
  expect(() => assertRunProposalSource(proposal, null)).not.toThrow();
});
it.each(['missing', 'pending', 'actor', 'scope', 'command', 'invocation', 'digest', 'model'] as const)('refuses %s receipt substitution without a model call', kind => {
  const source = modelProposal.source;
  if (source.kind !== 'model') throw new Error('fixture');
  const changed = kind === 'actor' ? { ...receipt, actor: { ...receipt.actor, subject: 'foreign' } }
    : kind === 'scope' ? { ...receipt, request: { ...receipt.request, scopeId: 'foreign' } }
      : kind === 'pending' ? { ...receipt, outcome: null } : kind === 'missing' ? null : receipt;
  const refs = { ...source.receipt, ...(kind === 'command' ? { commandId: 'foreign' } : kind === 'invocation' ? { invocationId: 'foreign' }
    : kind === 'digest' ? { responseDigest: sha256('foreign') } : kind === 'model' ? { reference: { ...reference, modelVersion: 2 } } : {}) };
  expect(() => assertRunProposalSource({ ...modelProposal, source: { ...source, receipt: refs } }, changed)).toThrow(expect.objectContaining({ code: 'RUN_PROPOSAL_SOURCE_INVALID' }));
});
it('binds a Brain graph to the retained model output, invocation request, binding and activation before Run admission', () => {
  const draft = { graph: modelProposal.graph, budgetCeiling: modelProposal.budgetCeiling, requiredPermissions: modelProposal.requiredPermissions };
  if (modelProposal.source.kind !== 'model') throw new Error('fixture');
  const contribution = { schemaVersion: 1 as const, template: { id: 'fixture', version: 1, digest: sha256('template') },
    inputDigest: sha256('input'), contextDigest: sha256('context'), outputDigest: brainOutputDigest(draft), requestDigest,
    activationRevision: 1, bindingDigest: binding.digest, inputSummary: 'Plan a purchase', outputSummary: 'Readback', usage: null };
  const brain: RunProposal = { ...modelProposal, source: { ...modelProposal.source, contribution } }, text = JSON.stringify(draft);
  expect(() => assertRunProposalSource(brain, receipt, text)).not.toThrow();
  for (const altered of [{ ...brain, graph: { ...brain.graph, revision: 2 } },
    { ...brain, source: { ...brain.source, contribution: { ...contribution, requestDigest: sha256('foreign') } } },
    { ...brain, source: { ...brain.source, contribution: { ...contribution, activationRevision: 2 } } },
    { ...brain, source: { ...brain.source, contribution: { ...contribution, bindingDigest: sha256('foreign') } } }] as RunProposal[]) {
    expect(() => assertRunProposalSource(altered, receipt, text)).toThrow(expect.objectContaining({ code: 'RUN_PROPOSAL_SOURCE_INVALID' }));
  }
  expect(() => assertRunProposalSource(brain, receipt, null)).toThrow(expect.objectContaining({ code: 'RUN_PROPOSAL_SOURCE_INVALID' }));
});
it('verifies an older contribution whose locale example was masked at planning time', () => {
  if (modelProposal.source.kind !== 'model') throw new Error('fixture');
  const graph = { ...modelProposal.graph, criterionDefinitions: [{ ...modelProposal.graph.criterionDefinitions[0]!, description: 'Check [REDACTED]' }] };
  const draft = { graph, budgetCeiling: modelProposal.budgetCeiling, requiredPermissions: modelProposal.requiredPermissions };
  const contribution = { schemaVersion: 1 as const, template: { id: 'fixture', version: 1, digest: sha256('template') },
    inputDigest: sha256('input'), contextDigest: sha256('context'), outputDigest: brainOutputDigest(draft), requestDigest,
    activationRevision: 1, bindingDigest: binding.digest, inputSummary: 'Plan', outputSummary: 'Readback', usage: null };
  const text = JSON.stringify(draft).replace('[REDACTED]', ['sk', 'SK'].join('-'));
  expect(() => assertRunProposalSource({ ...modelProposal, graph, source: { ...modelProposal.source, contribution } }, receipt, text)).not.toThrow();
});
it('keeps verifying a stored model contribution whose valid graph is an older version (pending proposal survives an upgrade)', () => {
  const older = { ...modelProposal, graph: { ...modelProposal.graph, schemaVersion: 3 as const } };
  const draft = { graph: older.graph, budgetCeiling: older.budgetCeiling, requiredPermissions: older.requiredPermissions };
  if (older.source.kind !== 'model') throw new Error('fixture');
  const contribution = { schemaVersion: 1 as const, template: { id: 'fixture', version: 1, digest: sha256('template') },
    inputDigest: sha256('input'), contextDigest: sha256('context'), outputDigest: brainOutputDigest(draft), requestDigest,
    activationRevision: 1, bindingDigest: binding.digest, inputSummary: 'Plan a purchase', outputSummary: 'Readback', usage: null };
  expect(() => assertRunProposalSource({ ...older, source: { ...older.source, contribution } }, receipt, JSON.stringify(draft))).not.toThrow();
});

it('binds a v2 Brain billing axis to the invocation profile while continuing to read v1 contributions', () => {
  const draft = { graph: modelProposal.graph, budgetCeiling: modelProposal.budgetCeiling, requiredPermissions: modelProposal.requiredPermissions };
  if (modelProposal.source.kind !== 'model') throw new Error('fixture');
  const contribution = { schemaVersion: 2 as const, billingAxis: 'metered' as const, template: { id: 'fixture', version: 1, digest: sha256('template') },
    inputDigest: sha256('input'), contextDigest: sha256('context'), outputDigest: brainOutputDigest(draft), requestDigest,
    activationRevision: 1, bindingDigest: binding.digest, inputSummary: 'Plan a purchase', outputSummary: 'Readback', usage: null };
  const source = { ...modelProposal.source, contribution };
  expect(() => assertRunProposalSource({ ...modelProposal, source }, receipt, JSON.stringify(draft))).not.toThrow();
  expect(() => assertRunProposalSource({ ...modelProposal, source: { ...source, contribution: { ...contribution, billingAxis: 'subscription' } } }, receipt, JSON.stringify(draft)))
    .toThrow(expect.objectContaining({ code: 'RUN_PROPOSAL_SOURCE_INVALID' }));
});

it('accepts a system-narrowed Brain ceiling and refuses one the model never authored as wider, in another currency or with a changed graph', () => {
  const draft = { graph: modelProposal.graph, budgetCeiling: { currency: 'USD', limitMinorUnits: 10_000 }, requiredPermissions: modelProposal.requiredPermissions };
  if (modelProposal.source.kind !== 'model') throw new Error('fixture');
  const contribution = { schemaVersion: 2 as const, billingAxis: 'metered' as const, template: { id: 'fixture', version: 1, digest: sha256('template') },
    inputDigest: sha256('input'), contextDigest: sha256('context'), outputDigest: brainOutputDigest(draft), requestDigest,
    activationRevision: 1, bindingDigest: binding.digest, inputSummary: 'Plan a purchase', outputSummary: 'Readback', usage: null };
  const brain = (limitMinorUnits: number, currency = 'USD'): RunProposal => ({ ...modelProposal, budgetCeiling: { currency, limitMinorUnits },
    source: { ...modelProposal.source as Extract<RunProposal['source'], { kind: 'model' }>, contribution } });
  for (const limit of [10_000, 8_783, 0]) expect(() => assertRunProposalSource(brain(limit), receipt, JSON.stringify(draft))).not.toThrow();
  for (const altered of [brain(10_001), brain(100, 'EUR'), { ...brain(100), graph: { ...modelProposal.graph, revision: 2 } }])
    expect(() => assertRunProposalSource(altered, receipt, JSON.stringify(draft))).toThrow(expect.objectContaining({ code: 'RUN_PROPOSAL_SOURCE_INVALID' }));
});

it('keeps the same-turn response receipt distinct from the validated brain-output projection and refuses framing in the stored draft', () => {
  const draft = { graph: modelProposal.graph, budgetCeiling: modelProposal.budgetCeiling, requiredPermissions: modelProposal.requiredPermissions };
  if (modelProposal.source.kind !== 'model') throw new Error('fixture');
  const D = ' \n' + JSON.stringify(draft) + '\t\n';
  const contribution = { schemaVersion: 2 as const, billingAxis: 'metered' as const, template: { id: 'fixture', version: 1, digest: sha256('template') },
    inputDigest: sha256('input'), contextDigest: sha256('planning context'), outputDigest: brainOutputDigest(draft), requestDigest,
    activationRevision: 1, bindingDigest: binding.digest, inputSummary: 'Plan a purchase', outputSummary: 'Readback', usage: null };
  const brain = { ...modelProposal, source: { ...modelProposal.source, contribution } };
  expect(contribution.outputDigest).not.toBe(sha256(D)); expect(contribution.outputDigest).not.toBe(responseDigest);
  expect(() => assertRunProposalSource(brain, receipt, D)).not.toThrow();
  expect(() => assertRunProposalSource(brain, receipt, 'DECKENT-PLAN-CHALLENGE/1 ' + 'aa'.repeat(32) + '\n' + D))
    .toThrow(expect.objectContaining({ code: 'BRAIN_OUTPUT_INVALID' }));
});
