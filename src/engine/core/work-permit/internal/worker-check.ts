import { evaluatePolicy, policyResources, type AgentToolSpec, type Policy, type VerifiedPrincipal } from '#domain/index.js';
import { redactForRecord, type KnownSecretSnapshot } from '#platform/index.js';
import type { AuditApplication } from '#engine/core/audit/index.js';
import { startPermitCheck } from './start-permit.js';
import data from './worker-check.json' with { type: 'json' };

/** The one tool with which a worker runs the check its job's limit names; the model gives no command, only the check's own id. */
export const workerCheckTool = (id: string): AgentToolSpec => ({ name: data.tool.name, version: data.tool.version, toolClass: 'deckent',
  description: `Run the registered check "${id}" on a copy of your current changes and read its output. It cannot change your files, and it does not replace the check before delivery.`,
  inputSchema: { type: 'object', required: ['check'], additionalProperties: false, properties: { check: { type: 'string', description: `The registered check: ${id}` } } } });
/** The person's limit stands in for a missing grant; a rule that names the tool, and a limit taken back, still refuse. */
export function workerCheckAllowed(audit: Pick<AuditApplication, 'load'>, policy: Policy, use: Readonly<{ scopeId: string; permitId: string; principal: VerifiedPrincipal }>): boolean {
  const { decision, reason } = evaluatePolicy(policy, { principal: use.principal, scopeId: use.scopeId, action: 'invoke', resource: { kind: policyResources.agentTool.kind, id: data.tool.name } });
  return (decision === 'allow' || reason === 'NO_GRANT') && startPermitCheck(audit, use.scopeId, use.permitId) !== null;
}
/** The start of the command as the card shows it and the limit seals it: one line, without secrets. */
export function workerCheckCommand(argv: readonly string[], known?: KnownSecretSnapshot): string {
  const line = redactForRecord(argv.join(' '), known).replace(/[\p{C}\s]+/gu, ' ').trim();
  return line.length > data.commandShown ? `${line.slice(0, data.commandShown).trim()}…` : line;
}
