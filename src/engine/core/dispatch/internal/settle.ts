import { AttemptError, requestAttemptCancellation, applyAttemptObservation, sameAttemptIdentity, type AttemptSnapshot } from '#domain/index.js';
import { DispatchError, type DispatchClaim, type DispatchTerminal } from './port.js';

/** Application-owned evidence projection, evaluated inside the store's atomic settlement transaction.
 * A process exit is not Task acceptance. Cancellation intent remains independent of observed exit.
 */
export function projectDispatchTerminal(current: AttemptSnapshot, claim: DispatchClaim, terminal: DispatchTerminal): AttemptSnapshot {
  if (!sameAttemptIdentity(current.identity, claim.request.identity)) throw new DispatchError('DISPATCH_CONFLICT');
  // A late exit proves process termination, not the disposition of a lost worker's effects.
  // Keep the durable unknown for Run projection/reconciliation; the journal retains the exit separately.
  if (current.lastObservation?.result.kind === 'unknown') return current;
  try { return applyAttemptObservation(current, { protocolVersion: 1, identity: current.identity,
    sequence: (current.lastObservation?.sequence ?? 0) + 1, eventId: 'dispatch-terminal',
    result: { kind: 'exited', exitCode: terminal.exitCode, ...(terminal.signal === undefined ? {} : { signal: terminal.signal }) } }, current.revision); } catch (error) {
    if (error instanceof AttemptError) throw new DispatchError('DISPATCH_CONFLICT');
    throw error;
  }
}

/** Monotone evidence enrichment: an unknown transport interruption may become known;
 * neither process exit identity nor a known interruption fact can be overwritten.
 */
export function mergeDispatchTerminal(existing: DispatchTerminal, incoming: DispatchTerminal): DispatchTerminal {
  if (existing.handle !== incoming.handle || existing.exitCode !== incoming.exitCode || existing.signal !== incoming.signal ||
    (existing.interrupted !== null && incoming.interrupted !== null && existing.interrupted !== incoming.interrupted) ||
    (existing.failureCode && incoming.failureCode && existing.failureCode !== incoming.failureCode) ||
    (existing.interruptCause && incoming.interruptCause && existing.interruptCause !== incoming.interruptCause) ||
    (existing.workerApprovalExpiry && incoming.workerApprovalExpiry && JSON.stringify(existing.workerApprovalExpiry) !== JSON.stringify(incoming.workerApprovalExpiry)) ||
    (existing.container && incoming.container && JSON.stringify(existing.container) !== JSON.stringify(incoming.container))) {
    throw new DispatchError('DISPATCH_CONFLICT');
  }
  const interrupted = existing.interrupted ?? incoming.interrupted, container = existing.container ?? incoming.container;
  // Late inspection metadata must not replace the original interruption decision or make a task retryable: a known cause or code
  // is never replaced (a different one conflicts above); only a missing one is filled.
  const failureCode = existing.failureCode ?? incoming.failureCode;
  const interruptCause = existing.interruptCause ?? incoming.interruptCause;
  const workerApprovalExpiry = existing.workerApprovalExpiry ?? incoming.workerApprovalExpiry;
  if (workerApprovalExpiry && interrupted === true) throw new DispatchError('DISPATCH_CONFLICT');
  if (interrupted === existing.interrupted && container === existing.container && workerApprovalExpiry === existing.workerApprovalExpiry
    && failureCode === existing.failureCode && (!interruptCause || interruptCause === existing.interruptCause)) return existing;
  return { ...existing, interrupted, ...(failureCode ? { failureCode } : {}), ...(container ? { container } : {}), ...(interruptCause ? { interruptCause } : {}),
    ...(workerApprovalExpiry ? { workerApprovalExpiry } : {}) };
}

export function projectDispatchCancellation(current: AttemptSnapshot, claim: DispatchClaim): AttemptSnapshot {
  if (!sameAttemptIdentity(current.identity, claim.request.identity)) throw new DispatchError('DISPATCH_CONFLICT');
  return requestAttemptCancellation(current, current.revision);
}
