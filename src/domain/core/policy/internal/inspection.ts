import type { PolicyDecision } from './evaluate.js';

/** Run inspection has no approval broker. Every non-allow decision removes the Run from the readable set. */
export const policyRefusals = Object.freeze({
  deny: 'POLICY_DENIED', 'require-approval': 'POLICY_APPROVAL_UNSUPPORTED',
} as const satisfies Record<Exclude<PolicyDecision['decision'], 'allow'>, string>);

const inspectionRefusals = new Set<string>(Object.values(policyRefusals));
export function isRunInspectionRefusal(code: unknown): boolean {
  return typeof code === 'string' && inspectionRefusals.has(code);
}
