export * from './internal/error.js';
export { headlessDiagnostic, refuseHeadlessDiagnostic, markHeadlessLoginReturned, didHeadlessLoginReturn, readHeadlessDiagnosticRecord,
  workerDiagnosticText, readFailureReasonText, isSandboxViewDiagnostic } from './internal/headless-error.js';
export { headlessDiagnosticCases, isHeadlessDiagnosticCode, headlessDiagnosticIdentifier, isHeadlessVersionGap, isHeadlessDiagnosticIdentifier, readHeadlessDiagnosticIdentifier,
  readHeadlessDiagnosticCase } from './internal/headless-diagnostics.js';
export type { HeadlessDiagnosticArgs, HeadlessDiagnosticIdentifier, HeadlessPreflightParams, NpmCheckReason } from './internal/headless-diagnostics.js';
export * from './internal/exit-codes.js';
export * from './internal/lint.js';
export * from './internal/registry.js';
export * from './internal/redact.js';
export type { AuthorizationRefusal, ErrorDefinition, ErrorDefinitions } from './internal/definition.js';
export { PERSON_AUTHORIZATION_REFUSALS } from './internal/definition.js';
export { mergeErrorDefinitions } from './internal/merge.js';
export { ERROR_DEFINITION_FRAGMENTS } from './internal/defs/index.js';
export * from './internal/coded-error.js';
export { initPolicyArgv, setupInitCommand } from './internal/setup-step.js';
