export type { ProviderPanelHost } from '#surfaces/core/terminal-provider/index.js';
import { lazyFunction } from '#surfaces/core/cli-kit/index.js';
export { dispatch, main } from '#surfaces/core/cli/index.js';
export type { ExitCode } from '#surfaces/core/cli/index.js';
export type { McpApplications, McpLimits } from '#surfaces/core/mcp/index.js';
// The MCP server surface loads the whole server SDK (~105 ms); processes that never serve MCP (CLI, runtime service, SDK) must not pay for it
// at import time, so the barrel offers a lazy loader instead of a static `createMcpServer` export (STARTUP-COST).
export function loadMcpSurface(): Promise<typeof import('#surfaces/core/mcp/index.js')> { return import('#surfaces/core/mcp/index.js'); }
export type { ToolResultSummary, TurnDelta, WorklineStreamTurn } from '#surfaces/core/terminal/index.js';
export type { PanelTurnBinding } from '#surfaces/core/terminal-kit/index.js';
// COLDSTART: the terminal turn, doctor's verdict and the CLI families reach the engine barrel; the CLI entry loads them on their first call,
// so `--version` and help never evaluate that graph. Each lazy export keeps its module's signature.
const terminalTurn = () => import('#surfaces/core/terminal-turn/index.js');
export const attachTerminalMentions = lazyFunction(terminalTurn, 'attachTerminalMentions'), findTerminalMentions = lazyFunction(terminalTurn, 'findTerminalMentions');
export async function* streamTerminalAgentTurn(...args: Parameters<typeof import('#surfaces/core/terminal-turn/index.js')['streamTerminalAgentTurn']>) {
  return yield* (await terminalTurn()).streamTerminalAgentTurn(...args);
}
export type { ConfigChoiceList, ConfigChoiceSourcePort, ConfigValueChoice } from '#surfaces/core/config/index.js';
export function loadRunResults() { return import('#surfaces/core/run-result/index.js'); }
// alpha.64 B + C: the plan card's lines and a setting's closed choices for the chat turn's proposals (loaded on the first proposal call).
export function loadProposalViews() { return Promise.all([import('#surfaces/core/run-planning/index.js'), import('#surfaces/core/config/index.js')]); }
export { askDeliveryConfirmation, askQueueConfirmation } from '#surfaces/core/effect-confirmation/index.js';
export { resolveCliLocale } from '#surfaces/core/cli-kit/index.js';
export { openConfigWindow } from '#surfaces/core/config-window/index.js';
export { directoryPermissionCard, askCliCard, cliMode, cliCardGate, type CliCardIo } from '#surfaces/core/cli-human/index.js';
// I-S3: `deckent init`'s setup reader (loads the setup surface lazily, as `init` does) and doctor's own measurement for the final check.
export function loadSetupSurface(): Promise<typeof import('#surfaces/core/setup/index.js')> { return import('#surfaces/core/setup/index.js'); }
/** The launch shell keeps input while its package loads the Workline groups, before the CLI host also loads the adapters. */
export async function prepareTerminalSurface(yieldToInput: () => Promise<void>): Promise<void> {
  for (const load of [() => import('#surfaces/core/terminal-ledger/index.js'), () => import('#surfaces/core/terminal-work/index.js'),
    () => import('#surfaces/core/terminal/index.js')]) { await load(); await yieldToInput(); }
}
export const doctorVerdict = lazyFunction(() => import('#surfaces/core/cli-observe/index.js'), 'doctorVerdict');
export type { ScorecardPort, ScorecardResult, ScorecardState } from '#surfaces/core/cli-agents/index.js';
export type { KernelCommandContext } from '#surfaces/core/cli-observe/index.js';
export type { HubHttpAuth, HubMcpOptions } from '#surfaces/core/hub-mcp/index.js';
export function loadHubHttpSurface(): Promise<typeof import('#surfaces/core/hub-mcp/index.js')> { return import('#surfaces/core/hub-mcp/index.js'); }

// U4B onboarding budget choices: loaded on use, so help/--version never reach the models surface (and through it the engine barrel; COLDSTART).
export function loadModelsSurface(): Promise<typeof import('#surfaces/core/cli-models/index.js')> { return import('#surfaces/core/cli-models/index.js'); }
export type { TerminalLaunchContext } from '#surfaces/core/cli-terminal/index.js';
// BeUser report validation reaches the engine; opt in as for the other CLI families.
/** @deprecated Tur 2 Q17: no Core importer; the surfaces barrel keeps this loader for one release. */
export function loadBeuserSurface(): Promise<typeof import('#surfaces/core/cli-beuser/index.js')> { return import('#surfaces/core/cli-beuser/index.js'); }
export type { BeuserCommandContext } from '#surfaces/core/cli-beuser/index.js';
