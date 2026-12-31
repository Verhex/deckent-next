import { deliveryAskClient, type EffectConfirmationView } from '#engine/index.js';
import type { DeliveryAnswer, DeliveryFileDiff, DeliveryPreview, TerminalDeliveryPort, VerificationCandidate } from '#surfaces/core/delivery-port/index.js';

export const BASE = 'b'.repeat(40), COMMIT = 'c'.repeat(40), REF = `refs/deckent/deliveries/${'d'.repeat(64)}`;
// As `unpermittedAsk` (delivery-ask.ts), made here: a plain-Node fixture loads this file by its .ts name and could not resolve a relative .js import.
const never = async () => { throw new Error('a job without a permit reaches neither the service nor the record'); };
export type PortOptions = { diffs?: readonly DeliveryFileDiff[]; targets?: readonly string[]; failFirst?: { code: string; message: string }; failAdopt?: { code: string; message: string }; viewFiles?: readonly string[];
  /** Y1: the installation's verification bar, the candidates each read returns (in order; the last repeats), and refusals by verification Run. */
  verification?: { kind: string; required: boolean }; candidates?: (readonly VerificationCandidate[])[]; unbound?: boolean; refuseRun?: Readonly<Record<string, string>>; dismissable?: boolean; failPreview?: { code: string; message: string }; workingTree?: boolean;
  /** M1: how many person checks pass before the terminal is refused (a marked terminal: 0), and the stored-delivery read of an already delivered result. */
  personChecks?: number; previewDelivered?: boolean;
  /** M1: the delivery is durable, then its port call fails (as a receipt write failing after the Git publication); DW: the same for an adoption's branch move. */
  failAfterPublish?: { code: string; message: string }; failAfterAdopt?: { code: string; message: string };
  /** DW round 2: one refusal of the next delivery call by the engine's checks after its replay check (an open record whose reference is gone stays
   * open), one refusal of the next resumed open adoption (its repository or target changed), branches the adoption finds missing (before any claim),
   * and the record read (`record`, shown only): failing, or not readable for this Attempt. */
  refuseEngine?: { code: string; message: string }; refuseResume?: { code: string; message: string }; missingTargets?: readonly string[]; recordRead?: 'unreadable';
  /** DW round 4: the next delivery fails after its card was answered yes, before any record; the commit of the plan the engine builds next. */
  failAfterYes?: { code: string; message: string }; planCommit?: string };
type Recorded<T> = { state: 'open' | 'applied'; outcome: T; attemptId: string; kind?: string | undefined };
/** Records every step; `answer` is asked where the production port asks it, with the card the engine would build. The engine part keeps a durable
 * record per command, claimed (open) before its effect and applied after it, as the delivery and adoption journals do. */
export function recordingPort(options: PortOptions = {}) {
  const calls: string[] = [], views: EffectConfirmationView[] = [], adoptions: { commandId: string; verificationRunId: string | undefined; targetRef: string; attemptId: string }[] = [], recordReads: string[] = [];
  let reads = 0; const aside = new Set<string>(), deliveries = new Map<string, Recorded<{ ref: string; commit: string; commandId: string }>>(),
    moved = new Map<string, Recorded<{ targetRef: string; fromCommit: string; toCommit: string; commandId: string; verifiedBy: string | null }>>();
  const refuse = (key: 'refuseEngine' | 'refuseResume' | 'failAfterYes') => { const failure = options[key]; if (failure) { delete options[key]; throw Object.assign(new Error(failure.message), { code: failure.code }); } };
  const card = (preview: DeliveryPreview, commandId: string, extra: Partial<EffectConfirmationView>): EffectConfirmationView => ({ operation: 'deliver-integration',
    scopeId: preview.identity.scopeId, commandId, actor: { id: 'owner', issuer: 'host', subject: '1000' }, resource: REF, from: BASE, to: options.planCommit ?? COMMIT,
    runId: preview.identity.runId, taskId: preview.identity.taskId, title: 'Ship order', files: options.viewFiles ?? ['note.txt'], added: 1, removed: 1, ...extra });
  const ask = async (answer: DeliveryAnswer, view: EffectConfirmationView) => {
    views.push(view);
    const said = await answer(view); if (said !== 'yes') throw Object.assign(new Error(said === 'no' ? 'declined' : 'unanswered'), { code: said === 'no' ? 'DELIVERY_CONFIRMATION_DECLINED' : 'DELIVERY_CONFIRMATION_UNANSWERED' });
  };
  const port: TerminalDeliveryPort = {
    async assertAvailable() {
      if (options.personChecks !== undefined && options.personChecks-- <= 0) throw Object.assign(new Error('Delivery/adoption requires a verified human terminal.'), { code: 'DELIVERY_INTERACTIVE_REQUIRED' });
    },
    async preview(target) {
      calls.push(`preview:${target.runId}`);
      if (options.failPreview) throw Object.assign(new Error(options.failPreview.message), { code: options.failPreview.code });
      return { target, identity: { scopeId: target.scopeId, runId: target.runId, taskId: target.taskId, attemptId: 'a', layoutRevision: 'l', generation: 1 },
        files: options.diffs ? options.diffs.map(diff => ({ path: diff.path, added: 1, removed: 1 })) : [{ path: 'note.txt', added: 1, removed: 1 }], ...(options.diffs ? { diffs: options.diffs } : {}), added: 1, removed: 1, source: 'SOURCE-FINGERPRINT', base: BASE, proposal: 'P'.repeat(20), outOfScope: [],
        adoptionTargets: options.targets ?? [], verification: options.verification ?? null };
    },
    // As the real port's stored-delivery read: the delivered result's files, no integration check (no base or source).
    ...(options.previewDelivered ? { async previewDelivered(target: { scopeId: string; runId: string; taskId: string }) {
      return { target, identity: { scopeId: target.scopeId, runId: target.runId, taskId: target.taskId, attemptId: 'a', layoutRevision: 'l', generation: 1 }, files: [{ path: 'note.txt', added: 1, removed: 1 }],
        added: 1, removed: 1, source: '', base: '', proposal: '', outOfScope: [], adoptionTargets: options.targets ?? [], verification: null } as never; } } : {}),
    async deliver(preview, ids, answer) {
      // As the production port: the person check, then the candidate preparation (skipped for an already prepared candidate), then the engine.
      calls.push('available'); await port.assertAvailable();
      if (!preview.target.candidateCommandId) {
        if (options.failFirst) { const failure = options.failFirst; delete options.failFirst; throw Object.assign(new Error(failure.message), { code: failure.code }); }
        calls.push('prepare');
      }
      // As the engine: an applied command replays its durable result; its checks come next (an open record whose reference is gone is refused and stays open); an open record whose reference is published only settles (no card, no second effect).
      const record = deliveries.get(ids.delivery); if (record?.state === 'applied') { calls.push('replay'); return record.outcome; }
      refuse('refuseEngine');
      if (record) { record.state = 'applied'; calls.push('replay'); return record.outcome; }
      await ask(answer, card(preview, ids.delivery, {})); refuse('failAfterYes');
      const outcome = { ref: REF, commit: options.planCommit ?? COMMIT, commandId: ids.delivery }; deliveries.set(ids.delivery, { state: 'open', outcome, attemptId: preview.identity.attemptId }); calls.push('publish'); // claimed, then published
      if (options.failAfterPublish) { const failure = options.failAfterPublish; delete options.failAfterPublish; throw Object.assign(new Error(failure.message), { code: failure.code }); }
      deliveries.get(ids.delivery)!.state = 'applied'; return outcome;
    },
    ask: deliveryAskClient({ carriesPermit: async () => false, interactive: never, direct: never, carries: async () => null, call: never }),
    async adopt(preview, delivery, targetRef, commandId, answer, verificationRunId, send) {
      calls.push('available'); adoptions.push({ commandId, verificationRunId, targetRef, attemptId: preview.identity.attemptId });
      // As the production port: the verification kind (configured on a first send, held on a repeat) is named before the person check; then the engine checks the allow-list before `resume`.
      const kind = verificationRunId === undefined ? undefined : send?.kind ?? options.verification?.kind;
      if (verificationRunId !== undefined && kind === undefined) throw Object.assign(new Error('no verification configured'), { code: 'ADOPTION_VERIFICATION_NOT_CONFIGURED' });
      send?.sent?.(kind); await port.assertAvailable();
      if (!(options.targets ?? []).includes(targetRef)) throw Object.assign(new Error(`target ${targetRef} denied`), { code: 'ADOPTION_TARGET_DENIED' });
      // As the engine's `resume`: the same id with another whole command (its verification kind) conflicts; an applied command replays its durable result; an open one whose branch moved only settles (no card, no second move), unless its repository or target changed.
      const record = moved.get(commandId); if (record && record.kind !== kind) throw Object.assign(new Error('ADOPTION-CONFLICT'), { code: 'ADOPTION_CONFLICT' });
      if (record?.state === 'applied') { calls.push('adopt-replay'); return record.outcome; }
      if (record) { refuse('refuseResume'); record.state = 'applied'; calls.push('adopt-replay'); return record.outcome; }
      // As the engine: a named verification Run is checked (kind, commit, bar, phase) before the branch card is asked.
      const refused = verificationRunId === undefined ? undefined : options.refuseRun?.[verificationRunId];
      if (refused) throw Object.assign(new Error(`verification ${verificationRunId} refused`), { code: refused });
      if (options.verification?.required && verificationRunId === undefined) throw Object.assign(new Error('verification required'), { code: 'ADOPTION_NOT_VERIFIED' });
      // As the engine: a required verification is checked before the branch card is asked (no answer, no move); a missing branch before any claim.
      if (options.failAdopt) throw Object.assign(new Error(options.failAdopt.message), { code: options.failAdopt.code });
      if (options.missingTargets?.includes(targetRef)) throw Object.assign(new Error(`BRANCH-MISSING ${targetRef}`), { code: 'ADOPTION_TARGET_MISSING' });
      await ask(answer, card(preview, commandId, { operation: 'adopt-integration', resource: targetRef, from: BASE, to: delivery.commit, files: [] }));
      // As the engine: the open record is claimed, then the branch moves.
      const outcome = { targetRef, fromCommit: BASE, toCommit: delivery.commit, commandId, verifiedBy: verificationRunId ?? null }; moved.set(commandId, { state: 'open', outcome, attemptId: preview.identity.attemptId, kind });
      calls.push(`adopt:${targetRef}`);
      if (options.failAfterAdopt) { const failure = options.failAfterAdopt; delete options.failAfterAdopt; throw Object.assign(new Error(failure.message), { code: failure.code }); }
      moved.get(commandId)!.state = 'applied'; return outcome;
    },
    // As the production record read (the Run view's receipts of this Attempt): only a command applied as exactly this kind for this Attempt is listed.
    async record(identity, kind, commandId) {
      recordReads.push(commandId);
      if (options.recordRead === 'unreadable') return null;
      const found = (kind === 'delivery' ? deliveries : moved).get(commandId);
      if (found?.state !== 'applied' || found.attemptId !== identity.attemptId) return null;
      return 'ref' in found.outcome ? { ref: found.outcome.ref, commit: found.outcome.commit } : { ref: found.outcome.targetRef, commit: found.outcome.toCommit };
    },
    async verificationRuns() {
      calls.push('verification-runs'); const all = options.candidates ?? [[]];
      const runs = all[Math.min(reads++, all.length - 1)]!, preferred = options.unbound ? undefined : runs[0]?.runId; // the first is recorded for this delivery, unless `unbound`
      return { kind: options.verification?.kind ?? 'verify', runs, ...(preferred ? { preferred } : {}) };
    },
    // BeUser M-32: the retained patch alone (read-only), offered when the check refused.
    ...(options.failPreview ? { async patchOnly(target: { scopeId: string; runId: string; taskId: string }) { calls.push('patch-only');
      return { target, identity: { scopeId: target.scopeId, runId: target.runId, taskId: target.taskId, attemptId: 'a', layoutRevision: 'l', generation: 1 }, files: [{ path: 'src.js', added: 1, removed: 1 }],
        diffs: [{ path: 'src.js', lines: ['@@ -1 +1 @@', '-old line', '+WORKER LINE'], hidden: 0, unavailable: null }], added: 1, removed: 1, source: '', base: BASE, proposal: '', outOfScope: [], adoptionTargets: [], verification: null, ...(options.workingTree ? { workingTree: true } : {}) } as never; } } : {}),
    // BeUser M-33: the person's set-aside records; the harness Run view then says `set-aside`, as inspection does.
    ...(options.dismissable ? { async dismiss(target: { runId: string; taskId: string }, action: 'dismiss' | 'restore') { calls.push(`${action}:${target.runId}/${target.taskId}`);
      if (action === 'dismiss') aside.add(`${target.runId}/${target.taskId}`); else aside.delete(`${target.runId}/${target.taskId}`); } } : {}),
  };
  return { port, calls, views, adoptions, aside, recordReads };
}
