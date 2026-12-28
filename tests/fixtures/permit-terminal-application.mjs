// Owner 373 host proof: the built Workline on its own PTY over the production ports (real service, queue, Run views and the terminal's own permit wiring).
// Only the plan is given: `/do` answers with the job the test already had approved. argv: <beat of the permit watch in ms> [off: the permit setting is off | on] [time to answer a card in ms]. cwd: the fixture project.
import { runTerminalWorkline, resolveWorklinePalette } from '#surfaces/core/terminal/index.js';
import { permitTerminal } from '#surfaces/core/cli-terminal/index.js';
import { terminalDeliveryPort } from '#surfaces/core/delivery-port/index.js';
import { deliveryWindowLabels, workSurfaceLabels } from '#surfaces/core/work-labels/index.js';
import { terminalComposerLabels, terminalRenderLabels } from '#surfaces/core/terminal-labels/index.js';
import { checkConfiguredWorkspaceIntegration, interactiveDeliveryHandlers, prepareConfiguredWorkspaceIntegration, previewConfiguredWorkspacePatch } from '#composition/core/workspace-patch/index.js';
import { inspectConfiguredInventory } from '#composition/core/inventory/index.js';
import { inspectConfiguredRun } from '#composition/core/runs/index.js';
import { configuredTargetQueueTerminal } from '#composition/core/runtime-service/index.js';
import { personWitness } from '#composition/core/scoped-request/index.js';
import { errorCauseCodes } from '#composition/core/query-errors/index.js';
import { unifiedDiff } from '#adapters/core/workspace-write/index.js';

const root = process.cwd(), options = { env: process.env }, person = personWitness(root, options);
// The card names its own refusal only; a failed journey also needs what caused it (codes, never a message).
const errorText = error => `ERR ${error?.code ?? ''}: ${error?.message ?? error} [${errorCauseCodes(error)}]`;
const queue = configuredTargetQueueTerminal(root, options, person);
const context = { ...queue, inspectInventory: inspectConfiguredInventory, previewWorkspacePatch: previewConfiguredWorkspacePatch, checkWorkspaceIntegration: checkConfiguredWorkspaceIntegration,
  prepareWorkspaceIntegration: prepareConfiguredWorkspaceIntegration, renderUnifiedDiff: unifiedDiff, inspectRun: inspectConfiguredRun,
  interactiveDelivery: answer => interactiveDeliveryHandlers(answer, person, queue.askDelivery) };
const permits = permitTerminal(context, terminalDeliveryPort(root, context, options), { scopeId: 's', pageSize: 16, armed: process.argv[3] !== 'off', enabled: async () => process.argv[3] !== 'off', queued: async () => true, locale: 'en', errorText, beatMs: Number(process.argv[2]) });
const run = async () => (await inspectConfiguredRun(root, { schemaVersion: 1, scopeId: 's', runId: 'r1' }, options)).run;
const labels = { banner: 'BANNER', prompt: '', statusReady: 'READY', statusBusy: 'BUSY', statusCancelling: 'CANCELLING', hint: 'HINT', focus: { composer: 'INPUT-FOCUS', window: 'WINDOW-FOCUS' },
  roleUser: 'you', roleAssistant: 'bot', runCard: 'Run', workerCard: 'Worker', watchFailed: 'WATCH-FAILED', commandUnavailable: 'NO-PORT {part}', ledgerUnavailable: 'NO-LEDGER', runNotFound: 'NO-RUN',
  workersEmpty: 'NO-WORKERS', runsEmpty: 'NO-RUNS', serviceRestartUnavailable: 'NO-RESTART', queued: 'QUEUED', runUsage: 'USAGE', statusLine: 'STATUS-LINE', unknownCommand: 'UNKNOWN',
  render: terminalRenderLabels('en'), composer: terminalComposerLabels('en'), work: workSurfaceLabels('en'), delivery: deliveryWindowLabels('en') };
await runTerminalWorkline({ labels, palette: resolveWorklinePalette('none'), context: { installationId: 'i', projectId: 'p', scopeId: 's' }, target: 's', systemPrompt: 'SYSTEM', historyMessages: 40, maxTrackedRuns: 4,
  pollMs: 100, completeTurn: async () => 'unused', errorText, delivery: { port: permits.port, confirmTimeoutMs: Number(process.argv[4] ?? 60_000) }, permitDelivered: permits.subscribe,
  ledger: { scopeId: 's', workerHeartbeatMs: 60_000, listRunIds: async () => ['r1'], inspectRun: run, listWorkers: async () => ({ schemaVersion: 1, scopeId: 's', sources: [] }), listApprovalPage: async () => ({ items: [], nextAfter: null }) },
  doPlan: { planning: 'PLANNING', cancelHint: 'CANCEL', requestHint: 'REQUEST', lines: () => ['PLAN-RESULT'], plan: async () => ({ schemaVersion: 1, run: await run(), proposal: { status: 'accepted', approval: null } }) } });
permits.stop(); // as the CLI: the process ends by itself once a no the closing terminal sent has its answer
