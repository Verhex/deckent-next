// L-KIT: one CLI toolkit for human output. Ink-free at import (CLI start must not reach ink/react: startup-graph test), so every command may
// use it; only askCliCard loads its Ink view (./internal/card-view.js) lazily, after the TTY gate.
export { AGENT_ENVIRONMENT, cliMode, detectCliMode } from './internal/mode.js';
export { formatResourceBreakdown, formatResourceGaps, formatAgo, formatBytes, formatClock, formatDecimal, formatDuration, formatKnown, formatUsd, modelActivateCommand, modelConnectRows, orderPendingFirst, runTitle, untitledWorkName } from './internal/format.js';
export { cliTableStyle, renderCliTable, safeCell, textCells, type CliTableStyle } from './internal/table.js';
export { displayId, listRunIds, matchIdPrefix, requireIdPrefix, runIdsLike } from './internal/short-id.js';
export { resolveCommandScope, scopeLister, scopeNotice, type ScopeResolution } from './internal/scope.js';
export { askAnswerLine, earlyKeysNote } from './internal/answer-line.js';
export { holdTerminalInput, lendHeldInput } from './internal/input-hold.js';
export { answerRanOut, askCliCard, executionGrantDecision, cardCopyLabels, decisionArmLabels, cliCardGate, standingCardOptions, type CliCardIo, type CliCardOption, type CliCardRequest } from './internal/card.js';
export { assertInputFields, renderInputSchema, schemaRequested, type InputSchema } from './internal/schema.js';
export { acceptanceEvidenceQualifier, acceptanceEvidenceText } from './internal/acceptance.js';
export { withFounderStep } from './internal/refusal.js';
export { heldPoolId, runStatusKey } from './internal/run-status.js';
export { reopenRetiredFolder } from './internal/reopen.js';
export { directoryPermissionCard } from './internal/card.js';
export { cliRecordText } from './internal/table.js';
export { globalFolderApprovalText, globalFolderApprovedText, globalFolderCreatedText, globalFolderNotice, installationRegistrationFields, installationRegistrationNotice, type GlobalFolderApproval, type InstallationRegistrationDetail, type UnprovenGlobalFolder } from './internal/format.js';
export { offerSetupVerification, reviewVerificationInput, type VerificationInputHandler } from './internal/verification.js';
export { requestTargetPermission, type TargetPermission, type TargetPermissionHost } from './internal/target-permission.js';
