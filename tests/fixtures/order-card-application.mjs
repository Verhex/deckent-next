// Compiled Workline and queue host on the same controlling terminal. The planner starts
// the fixture's admitted Docker job. A scripted chat turn requests the actual order.
import { execFileSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { withoutActiveWorkNote } from '#surfaces/core/terminal-work/index.js';
import { setTimeout as delay } from 'node:timers/promises';
import { runTerminalWorkline, resolveWorklinePalette } from '#surfaces/core/terminal/index.js';
import { worklineLabels, slashWindowLabels } from '#surfaces/core/terminal-labels/index.js';
import { terminalDeliveryPort } from '#surfaces/core/delivery-port/index.js';
import { deliveryWindowLabels } from '#surfaces/core/work-labels/index.js';
import { checkConfiguredWorkspaceIntegration, interactiveDeliveryHandlers, prepareConfiguredWorkspaceIntegration, previewConfiguredWorkspacePatch, prepareConfiguredWorkspacePatch } from '#composition/core/workspace-patch/index.js';
import { inspectConfiguredInventory } from '#composition/core/inventory/index.js';
import { inspectConfiguredRun, reserveConfiguredRunTasks, evaluateConfiguredTask } from '#composition/core/runs/index.js';
import { executeConfiguredTask } from '#composition/core/execution/index.js';
import { deliveryAskClient, sensitiveDeliveryClient, queueTicketCommandIds, RUNTIME_SERVICE_SCHEMA_VERSION } from '#engine/index.js';
import { readLocalOsIdentity } from '#adapters/index.js';
import { unifiedDiff } from '#adapters/core/workspace-write/index.js';
import { personWitness } from '#composition/core/scoped-request/index.js';
// Same in-process host as the delivery sentence integration suite, without a listening service.
// eslint-disable-next-line no-restricted-imports
import { createTargetQueueHost } from '#composition/core/runtime-service/internal/queue-host.js';

const root = process.cwd(), options = { env: process.env }, scopeId = 's', runId = 'ship';
const person = { ...readLocalOsIdentity(), scopeIds: [scopeId] };
const peer = { pid: process.pid, uid: process.getuid(), gid: process.getgid(), assurance: 'linux-so-peercred' };
const host = await createTargetQueueHost(root, 'pty', options, async () => [runId]);
const call = (operation, input) => host.execute({ schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: operation, operation, input,
  delivery: { maxResultBytes: 65536 } }, peer, 131072);
const inspect = async id => (await inspectConfiguredRun(root, { schemaVersion: 1, scopeId, runId: id }, options)).run;
async function execute(id) {
  // Hold completion until the driver has actually seen the automatic live window.
  while (id === runId && !existsSync('../live-visible')) await delay(50);
  const identity = (await reserveConfiguredRunTasks(root, { schemaVersion: 1, scopeId, runId: id, commandId: 'reserve-' + id, expectedRevision: 0 }, options)).reservation.identities[0];
  await executeConfiguredTask(root, identity, options);
  if (id === runId) await prepareConfiguredWorkspacePatch(root, identity, options);
  const result = await evaluateConfiguredTask(root, { schemaVersion: 1, commandId: 'evaluate-' + id, identity, expectedRevision: (await inspect(id)).revision }, options);
  if (result.evaluation.run.tasks[0].phase !== 'accepted') throw new Error(JSON.stringify(result.evaluation.run.tasks[0]));
}
const witness = personWitness(root, options);
const interactive = async () => { if (!await witness.attest()) throw new Error('A witnessed terminal is required'); };
const askDelivery = deliveryAskClient({ carriesPermit: async () => false, carries: async () => null, queued: async () => true, call, interactive });
const sensitiveDelivery = sensitiveDeliveryClient(call, interactive);
const port = terminalDeliveryPort(root, { askDelivery, inspectInventory: inspectConfiguredInventory, previewWorkspacePatch: previewConfiguredWorkspacePatch,
  checkWorkspaceIntegration: checkConfiguredWorkspaceIntegration, prepareWorkspaceIntegration: prepareConfiguredWorkspaceIntegration, renderUnifiedDiff: unifiedDiff,
  interactiveDelivery: answer => interactiveDeliveryHandlers(answer, witness, askDelivery), inspectRun: inspectConfiguredRun,
  deliveryQueue: { inspectTargetQueue: input => call('inspectTargetQueue', input), enqueueTargetQueue: input => call('enqueueTargetQueue', input) },
  confirmDeliveryQueue: async () => { throw new Error('Unexpected individual confirmation'); },
  async sensitiveDelivery(scope) {
    const card = await sensitiveDelivery(scope);
    return card && { view: card.view, async answer(value) {
      if (!existsSync('../reconfirmed')) throw new Error('Premature answer');
      writeFileSync('../before-answer', execFileSync('/usr/bin/git', ['-C', '../target', 'rev-parse', 'refs/heads/dogfood/adopted'], { encoding: 'utf8' }).trim(), { flag: 'wx' });
      const result = await card.answer(value);
      if (result.queued.includes(runId)) void progress();
      return result;
    } };
  } }, options);
async function progress() {
  await delay(200);
  await host.tick();
  const ticket = (await inspect(runId)).targetQueue.records[0];
  if (ticket.state === 'verifying') await execute(queueTicketCommandIds(scopeId, ticket.commandId).verificationRun);
  await host.tick();
  await host.tick();
  process.stdout.write('QUEUE-' + (await inspect(runId)).targetQueue.records[0].state);
}
const labels = { ...worklineLabels('en', ''), windows: slashWindowLabels('en'), delivery: deliveryWindowLabels('en'), statusReady: 'READY' };
await runTerminalWorkline({ labels, palette: resolveWorklinePalette('none'), context: { installationId: 'i', projectId: 'p', scopeId }, target: scopeId,
  systemPrompt: 'SYSTEM', historyMessages: 40, maxTrackedRuns: 4, pollMs: 100, delivery: { port, confirmTimeoutMs: 60_000 },
  ledger: { scopeId, workerHeartbeatMs: 60000, listRunIds: async () => [runId], inspectRun: inspect,
    listWorkers: async () => ({ schemaVersion: 1, scopeId, sources: [] }), listApprovalPage: async () => ({ items: [], nextAfter: null }) },
  errorText: error => 'ERR ' + error?.code + ' ' + error?.message, completeTurn: async () => 'unused',
  async *streamTurn(messages, signal, input) {
    if (!input.cardWindows?.typedDelivery) throw new Error('Missing typed delivery');
    await interactive();
    const order = await host.deliverySentence(scopeId, peer, person, withoutActiveWorkNote(messages.at(-1).content), 'turn');
    yield { kind: 'text', text: JSON.stringify(await order([runId], signal)) }; yield { kind: 'done', finish: 'stop' };
  },
  doPlan: { planning: 'PLANNING', cancelHint: 'CANCEL', requestHint: 'REQUEST', lines: () => ['WORK-STARTED', 'PLAN-RESULT'],
    async plan() {
      const run = await inspect(runId);
      void execute(runId);
      return { schemaVersion: 1, run, proposal: { status: 'accepted', approval: null } };
    } } });
