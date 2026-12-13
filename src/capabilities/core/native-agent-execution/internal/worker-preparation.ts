import { toolSessionSchema, type ToolSessionPort } from './session.js';
import type { NativeAgentReadinessReason } from './contract.js';
import { DeckentError, headlessDiagnostic, headlessDiagnosticIdentifier, isHeadlessDiagnosticCode, refuseHeadlessDiagnostic, type HeadlessDiagnosticIdentifier } from '#platform/index.js';
import type { NativeWorkerEvidenceFile } from './worker-verification.js';
import { nativeAgentPreflightReason } from './readiness.js';

/** The execution owner prepares only unknown observations. A refusal is never refreshed into a pass. */
export async function prepareNativeWorkerObservation(ports: {
  read(diagnose: (error: DeckentError) => void): Promise<unknown | null | undefined>;
  claim: NativeWorkerEvidenceFile['claim'];
  preflight(): Promise<unknown>;
}): Promise<NativeAgentReadinessReason | 'NATIVE_WORKER_PREPARATION_BUSY' | HeadlessDiagnosticIdentifier | null> {
  let observed: HeadlessDiagnosticIdentifier | undefined;
  try {
    if (await ports.read(error => { observed = headlessDiagnosticIdentifier(error.code, error.params ?? {}); })) return null;
    const claim = await ports.claim();
    if (!claim) {
      // A contender may still hold the lock after publishing the seal.
      if (await ports.read(error => { observed = headlessDiagnosticIdentifier(error.code, error.params ?? {}); })) return null;
      return observed ?? 'NATIVE_WORKER_PREPARATION_BUSY';
    }
    let failed = false;
    try { if (!await ports.read(() => undefined)) await ports.preflight(); }
    catch (error) { failed = true; throw error; }
    finally {
      await Promise.resolve().then(() => claim.release()).catch((error: unknown) => {
        if (failed) return;
        if (error instanceof DeckentError && isHeadlessDiagnosticCode(error.code)) throw error;
        refuseHeadlessDiagnostic('HEADLESS_PREFLIGHT_FAILED', { check: 'worker-preparation-release' });
      });
    }
    return null;
  } catch (error) {
    const diagnostic = error instanceof DeckentError ? headlessDiagnosticIdentifier(error.code, error.params ?? {}) : undefined;
    return diagnostic ?? nativeAgentPreflightReason(error);
  }
}

/** The login stop applies only before launch. Tool use still needs the live fence and authority after launch. */
export async function prepareWorkerTools(combined: AbortSignal, ports: {
  fence(): Promise<boolean>; recheck(): Promise<void>; open(): Promise<ToolSessionPort>;
  started(): boolean; stopped(): boolean; abort(): void; cancelled(): Error;
}) {
  const check = async (tools?: ToolSessionPort) => {
    try {
      if (combined.aborted || !await ports.fence()) throw ports.cancelled();
      await ports.recheck();
      if (!ports.started() && ports.stopped()) throw headlessDiagnostic('HEADLESS_LOGIN_REQUIRED', { reason: 'worker-stopped' });
    } catch (error) { if (tools) { try { await tools.revoke(); } finally { ports.abort(); } } throw error; }
  };
  await check();
  const tools = await ports.open();
  const guard = () => check(tools);
  let session;
  try { session = toolSessionSchema.parse(tools.session); }
  catch (error) { await tools.cancel(); throw error; }
  const guarded: ToolSessionPort = { ...tools, session, terminalFailure: () => tools.terminalFailure?.() ?? null, async propose(call, correlation, signal) {
    if (!ports.started()) throw ports.cancelled();
    await guard(); if (signal.aborted) throw ports.cancelled();
    return tools.propose(call, correlation, AbortSignal.any([combined, signal]));
  }, cancel: () => tools.cancel(), revoke: () => tools.revoke() };
  return { tools, guarded, guard, session };
}
