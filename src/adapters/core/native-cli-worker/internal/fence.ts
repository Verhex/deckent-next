import { readRunHold, sameAttemptIdentity, type AttemptIdentity, type AttemptSnapshot, type RunSnapshot } from '#domain/index.js';
import { dispatchFenceReceiptId, type DispatchRecord } from '#engine/index.js';

/** Read-only custody inputs; a fence/unknown identity never grants work, including before the CLI is spawned. */
export interface NativeCliWorkerFenceReader {
  loadRun(scopeId: string, runId: string): Promise<(Pick<RunSnapshot, 'state' | 'cancelRequested'> & Partial<Pick<RunSnapshot, 'bindings'>>) | null>;
  load(scopeId: string, attemptId: string): Promise<Pick<AttemptSnapshot, 'identity' | 'cancelRequested'> | null>;
  loadBoundDispatch(identity: AttemptIdentity): Promise<DispatchRecord | null>;
  loadRunReceipt(scopeId: string, commandId: string): Promise<unknown>;
}
export async function nativeCliWorkerFence(reader: NativeCliWorkerFenceReader, identity: AttemptIdentity, receipt?: RunSnapshot['bindings'][number]['restartReceipt'], started = false): Promise<boolean> {
  const [run, attempt, dispatch] = await Promise.all([reader.loadRun(identity.scopeId, identity.runId), reader.load(identity.scopeId, identity.attemptId), reader.loadBoundDispatch(identity)]);
  if (!run || run.cancelRequested || !attempt || attempt.cancelRequested || !sameAttemptIdentity(attempt.identity, identity)
    || dispatch?.cancellation || dispatch?.terminal) return false;
  const binding = run.bindings?.find(b => sameAttemptIdentity(b.identity, identity));
  // A restart receipt expires at launch. Its exact binding must still match on every tool call.
  if (receipt && JSON.stringify(binding?.restartReceipt) !== JSON.stringify(receipt)) return false;
  if (started && (!binding || dispatch?.launch !== 'granted' || !sameAttemptIdentity(dispatch.request.identity, identity))) return false;
  if (dispatch && await reader.loadRunReceipt(identity.scopeId, dispatchFenceReceiptId(identity, dispatch.owner))) return false;
  const { state } = run;
  return state.kind === 'running' || (started && state.kind === 'parked' && state.reason === 'operator-hold'
    && readRunHold(state)?.source === 'operator' && state.deadline > Date.now());
}
