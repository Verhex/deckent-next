import { z } from 'zod';
import { persistedString } from '#domain/index.js';
import { isRecord, type GlobalFolder } from '#platform/index.js';
import type { RuntimeServiceOperation } from './service-protocol.js';

/**
 * v35: which operations can write the installation's global settings or secrets, or decide such a write. The socket is found from the project, so
 * the service that answers may run on another global folder than the one the person was shown. A `global` request therefore carries the caller's
 * folder, and the service compares it with its own before any store, audit record or secret is touched. Every new operation must be placed here.
 * - `setSecret`, `deleteSecret`, `switchSecretStore`: the secret store and its selection.
 * - `chatTurn`, `steerChatTurn`: a turn can propose and apply a global setting; its model call can renew a stored sign-in.
 * - `decideApproval`, `renewApproval`: the approval can be a global setting change.
 * - `invokeModel`, `invokeModelStream`, `executeTask`: the model call or worker can renew a stored sign-in.
 * - `checkGlobalFolder`: writes nothing; asks for the comparison alone, before a surface selects a store or reads a key.
 * `describeService` and `shutdownService` stay `project`: the restart that cures a mismatch needs them.
 */
const WRITES: Readonly<Record<RuntimeServiceOperation, 'global' | 'project'>> = Object.freeze({
  setSecret: 'global', deleteSecret: 'global', switchSecretStore: 'global', chatTurn: 'global', steerChatTurn: 'global', decideApproval: 'global', renewApproval: 'global',
  invokeModel: 'global', invokeModelStream: 'global', executeTask: 'global', checkGlobalFolder: 'global',
  describeService: 'project', shutdownService: 'project', listApprovals: 'project', inspectApproval: 'project', clearSessionStanding: 'project',
  createRun: 'project', proposeRun: 'project', inspectRunProposal: 'project', reserveRunTasks: 'project', evaluateTask: 'project', inspectRun: 'project', listRuns: 'project',
  inspectInventory: 'project', requestRunCancellation: 'project', deliverRunCancellation: 'project', reconcileAttempt: 'project', recoverCancellations: 'project',
  inspectModelInvocation: 'project', purgeModelInvocationContent: 'project', cancelModelInvocation: 'project', cancelChatTurn: 'project',
  inspectProviderSpendAccount: 'project', auditProviderSpendAccount: 'project', manageProviderSpend: 'project', findWorkspaceFiles: 'project', attachWorkspaceFile: 'project',
  executeOperation: 'project', compensateOperation: 'project', inspectOperation: 'project', inspectPermissionMode: 'project', setPermissionMode: 'project',
  inspectScratch: 'project', clearScratch: 'project', enqueueTargetQueueRollback: 'project', enqueueTargetQueue: 'project', inspectTargetQueue: 'project', listTargetQueue: 'project',
  challengeTargetQueue: 'project', answerTargetQueue: 'project', executeTargetQueue: 'project', listProjects: 'project', inspectWorkers: 'project', followSurfaceEvents: 'project',
});
export const isRuntimeServiceGlobalFolderOperation = (operation: RuntimeServiceOperation): boolean => WRITES[operation] === 'global';

const globalFolderSchema = z.strictObject({ path: persistedString(z.string().min(1).max(4096)), file: persistedString(z.string().regex(/^\d+:\d+$/)).nullable() }).nullable();
/** The folder travels inside `input`, not as an envelope member: a service of an older version checks the envelope strictly and would close the
 * connection instead of answering its typed version refusal. */
export const withRuntimeGlobalFolder = (input: unknown, globalFolder: GlobalFolder | null): unknown => isRecord(input) ? { ...input, globalFolder } : input;
/** The operation's own input, and the caller's folder: null when the caller has none, undefined when it sent none or an unreadable one. */
export function splitRuntimeGlobalFolder(value: unknown): { readonly input: unknown; readonly globalFolder: GlobalFolder | null | undefined } {
  if (!isRecord(value)) return { input: value, globalFolder: undefined };
  const { globalFolder, ...input } = value;
  return { input, globalFolder: globalFolderSchema.safeParse(globalFolder).data };
}
