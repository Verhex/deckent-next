// The CLI approval card of one stored approval on this process's own terminal; BODY sets the summary's line count, CARDS how many cards follow each other. The parent test is the person.
import { answerOnCard, cardIo } from '#surfaces/core/cli-approval/index.js';

const digest = 'a'.repeat(64), requester = { id: 'u', issuer: 'host', subject: '1000' }, createdAt = Date.now();
const record = { revision: 0, status: 'pending', decision: null, keyId: 'k', mac: digest, request: { schemaVersion: 3, approvalId: 'wait-1', scopeId: 'live',
  subject: { kind: 'task', runId: 'run-1', taskId: 'task-1' }, requester, actionDigest: digest, policyRevision: 'p1', createdAt, expiresAt: createdAt + 600_000,
  summary: Array.from({ length: Number(process.env.BODY) }, (_, index) => `line ${index + 1}.`).join('\n'),
  facts: { risk: { source: 'effect-class', effectClass: 'write', authority: false }, reversibility: { kind: 'none' }, onExpiry: 'nothing-runs', requiredAssurance: 'peer-session' } } };
const context = { stdin: process.stdin, stdout: process.stdout, env: process.env, decideApproval: async input => { process.stdout.write(`DECIDED ${input.decision}\n`); return null; } };
for (let card = 1; card <= Number(process.env.CARDS ?? 1); card++) {
  process.stdout.write(`CARD ${card}\n`);
  process.stdout.write(`${await answerOnCard(record, undefined, 'live', context, cardIo(context, 'tr', 60_000).ask, 'tr')}\nCLOSED\n`);
}
