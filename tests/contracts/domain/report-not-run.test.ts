import { expect, it } from 'vitest';
import { workerReportEvidence, workerReportHold, workerReportRefusal, workerReportEvidenceSchema, TASK_NOT_ACCEPTED_REASONS, taskProgressSchema } from '#domain/index.js';
// PRE-7 goal 2: an acceptance check the worker reports as not run keeps refusing the task, under its own observed reason. It is never
// labelled an environment defect (a worker claim is not proof, Law 1); only Deckent's own preflight evidence carries that label.
const check = (checkId: string, outcome: string, role = 'acceptance') => ({ command: 'npm test', outcome, checkId, role });
const evidence = (...checks: unknown[]) => workerReportEvidence({ schemaVersion: 1, kind: 'native-worker-report', status: 'reported',
  report: { schemaVersion: 1, summary: 's', changedFiles: [], checks, openIssues: [] } } as Parameters<typeof workerReportEvidence>[0]);
const refusal = (...checks: unknown[]) => workerReportRefusal(evidence(...checks));

it('the last outcome per acceptance check decides: failed > not-run > unknown; only an unknown alone holds the task for a person', () => {
  expect(refusal(check('lint', 'not-run'))).toBe('acceptance-check-not-run');
  expect(refusal(check('lint', 'failed'), check('lint', 'not-run'))).toBe('acceptance-check-not-run');
  expect(refusal(check('lint', 'not-run'), check('lint', 'passed'))).toBeNull();
  // `unknown` (owner 266): the worker could not confirm its check; it refuses nothing by itself and holds the task for a person's decision.
  expect(refusal(check('lint', 'unknown'))).toBeNull();
  expect(workerReportHold(evidence(check('lint', 'unknown')))).toBe('worker-check-unknown');
  expect(evidence(check('lint', 'unknown'))).toEqual({ status: 'reported', acceptanceChecks: 'unknown' });
  // A check that ran and did not pass outranks one that could not run: the work itself is shown as not passing.
  expect(refusal(check('lint', 'not-run'), check('test', 'failed'))).toBe('declared-check-not-passed');
  // A failed or not-run check keeps precedence over an unknown one and still refuses (266); no hold is left behind.
  expect(refusal(check('lint', 'failed'), check('test', 'unknown'))).toBe('declared-check-not-passed');
  expect(refusal(check('lint', 'not-run'), check('test', 'unknown'))).toBe('acceptance-check-not-run');
  expect(workerReportHold(evidence(check('lint', 'not-run'), check('test', 'unknown')))).toBeNull();
  expect(refusal({ command: 'x', outcome: 'not-run', role: 'acceptance' })).toBe('acceptance-check-not-run');
});

it('negative: exploratory and untyped not-run checks stay claims; the stored evidence and task reason vocabularies are additive', () => {
  expect(refusal(check('lint', 'not-run', 'exploratory'))).toBeNull();
  expect(refusal({ command: 'x', outcome: 'not-run' })).toBeNull();
  expect(workerReportEvidenceSchema.parse({ status: 'reported', acceptanceChecks: 'not-run' })).toEqual({ status: 'reported', acceptanceChecks: 'not-run' });
  expect(workerReportEvidenceSchema.safeParse({ status: 'missing', acceptanceChecks: 'not-run' }).success).toBe(false);
  expect(TASK_NOT_ACCEPTED_REASONS).toContain('acceptance-check-not-run');
  expect(TASK_NOT_ACCEPTED_REASONS).toContain('worker-check-unknown');
  expect(workerReportEvidenceSchema.safeParse({ status: 'missing', acceptanceChecks: 'unknown' }).success).toBe(false);
  expect(taskProgressSchema.parse({ taskId: 't', phase: 'failed', unresolvedEffects: false, eligibility: { kind: 'immediate' }, notAcceptedReason: 'acceptance-check-not-run' }).notAcceptedReason).toBe('acceptance-check-not-run');
});
