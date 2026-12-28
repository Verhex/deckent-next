import { posix } from 'node:path';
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
export function decideWorkerCheck(audit: Pick<AuditApplication, 'load'>, policy: Policy, use: Readonly<{ scopeId: string; permitId: string; principal: VerifiedPrincipal }>): Readonly<{ decision: 'allow' | 'deny'; revision: string }> {
  const { decision, reason, revision } = evaluatePolicy(policy, { principal: use.principal, scopeId: use.scopeId, action: 'invoke', resource: { kind: policyResources.agentTool.kind, id: data.tool.name } });
  return { decision: (decision === 'allow' || reason === 'NO_GRANT') && startPermitCheck(audit, use.scopeId, use.permitId) !== null ? 'allow' : 'deny', revision };
}
/** The start of the command as the card shows it and the limit seals it: one line, without secrets. */
export function workerCheckCommand(argv: readonly string[], known?: KnownSecretSnapshot): string {
  const line = redactForRecord(argv.join(' '), known).replace(/[\p{C}\s]+/gu, ' ').trim();
  return line.length > data.commandShown ? `${line.slice(0, data.commandShown).trim()}…` : line;
}
/** The changed files that are the check's own code: the first project file its command names, what lies beside or below it, and `package.json`. What that
 * code loads from elsewhere is not known here, so an empty answer is no proof. */
export function workerCheckChanged(argv: readonly string[], changed: readonly string[], inBase: (path: string) => boolean): readonly string[] {
  const script = argv.map(word => posix.relative(data.workdir, posix.resolve(data.workdir, word))).find(path => inBase(path)), folder = script === undefined ? '.' : posix.dirname(script);
  return changed.filter(path => path === script || data.alwaysCode.includes(path) || folder !== '.' && path.startsWith(`${folder}/`)).slice(0, data.changedShown);
}
