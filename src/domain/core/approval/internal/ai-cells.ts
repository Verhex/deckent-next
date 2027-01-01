import { approvalFacts, approvalPurpose, approvalSubject, type ApprovalFacts, type ApprovalRequest, type ApprovalSubject } from './contract.js';
import { AI_PROPOSAL_REGISTRY } from '#domain/core/agent-tool/index.js';
/** KG3 F2 (S1-D2): the card cells no AI principal allows, by card answer or by tool call (write floor, authority files, the pinned MCP floor).
 * Its own set, never merged with `HARD_FLOOR_CARD_CELLS`: a hard-floor cell outside it (`shell-destructive`) stays an AI-answerable card. */
export const AI_NON_DELEGABLE_CARD_CELLS = Object.freeze(['edit-floor', 'edit-authority', 'mcp-floor'] as const);
/** A Run's read-only input authority needs a person at the terminal, including the person who prepared it. */
export function requiresPersonRunInputDecision(request: ApprovalRequest): boolean {
  const risk = approvalFacts(request)?.risk;
  return approvalSubject(request).kind === 'run-create' && risk?.source === 'effect-class' && risk.effectClass === 'read' && risk.authority;
}
export function requiresPersonPackageConsent(request: ApprovalRequest): boolean {
  const subject = approvalSubject(request), risk = approvalFacts(request)?.risk;
  return subject.kind === 'config-change' && subject.layer === 'project' && subject.action === 'set' && subject.keyPath === 'toolchains.packageAllowances'
    && risk?.source === 'effect-class' && risk.effectClass === 'write' && risk.authority;
}
/** Showing a finished result to the model and declaring how an uncertain operation ended: only a person at the terminal answers, the one who
 * asked included. No delegated grant, session answer or standing permit covers either. */
export const requiresPersonPurposeDecision = (request: ApprovalRequest): boolean => approvalPurpose(approvalSubject(request)) !== 'execute';
/** Owner S4–S6: an AI proposal needs the person's decision, regardless of delegated approval grants. */
export function requiresPersonProposalDecision(request: ApprovalRequest): boolean {
  const subject = approvalSubject(request), risk = approvalFacts(request)?.risk;
  if (requiresPersonPurposeDecision(request)) return false; // Its own rule, above.
  return subject.kind === 'agent-tool-call' ? [AI_PROPOSAL_REGISTRY.tools.mcp, AI_PROPOSAL_REGISTRY.tools.work, AI_PROPOSAL_REGISTRY.tools.setting].some(tool => tool === subject.tool)
    : (subject.kind === 'config-change' && !requiresPersonPackageConsent(request) || subject.kind === 'run-create' && !requiresPersonRunInputDecision(request))
      && risk?.source === 'effect-class' && risk.authority;
}
/** KG4 F4: the cards neither an AI principal nor an unwitnessed decider allows: no facts (a legacy card cannot prove its risk), a cell above, an
 * authority effect class, or a tool call whose risk is undeclared. */
export function aiMayNotAllow(facts: ApprovalFacts | null, subject: ApprovalSubject): boolean {
  const risk = facts?.risk ?? null;
  return facts === null || approvalPurpose(subject) !== 'execute' || risk?.source === 'cell' && AI_NON_DELEGABLE_CARD_CELLS.some(cell => cell === risk.cell)
    || risk?.source === 'effect-class' && risk.authority || subject.kind === 'agent-tool-call' && risk === null;
}
