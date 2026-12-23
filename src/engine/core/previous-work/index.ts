import { ApprovalError, approvalSubject, type ApprovalRecord } from '#domain/index.js';
import { sha256, redactForRecord, terminalSafeText, t, type IntegrityAuthority, type KnownSecretSnapshot, type Locale } from '#platform/index.js';
import { approvalRequestDigest, decidedRefusal, verifyApproval, witnessedPersonDecision, type ApprovalStore } from '#engine/core/approval/index.js';

export class PreviousWorkChanged extends Error {}
type Sample = { members: readonly string[]; unchanged: (() => boolean) | undefined };

export type PreviousWork = Readonly<{ commandId: string; runId: string; occurrence: readonly (string | number)[]; unlinked?: true; direct?: true; informational?: true; status: 'accepted' | 'running' | 'parked' | 'unknown' }>;
export type PreviousApprovalStore = ApprovalStore & {
  workMembers(scopeId: string, digest: string): readonly string[];
  shownWork(scope: string, command: string, member: string): ApprovalRecord | null };

export const workMember = (scope: string, row: Pick<PreviousWork, 'commandId' | 'runId' | 'occurrence'>) =>
  sha256(JSON.stringify([2, scope, row.commandId, row.runId, row.occurrence]));

// The person may decide the current card before its ID reaches the proposal.
export function personDeniedWork(store: Pick<ApprovalStore, 'findRunCreate'>, integrity: IntegrityAuthority,
  scope: string, command: string, runId: string) {
  const stored = store.findRunCreate(scope, command);
  if (!stored) return false;
  const record = verifyApproval(stored, integrity), subject = approvalSubject(record.request);
  return record.request.scopeId === scope && subject.kind === 'run-create' && subject.commandId === command && subject.runId === runId
    && record.status === 'decided' && record.decision?.decision === 'deny' && witnessedPersonDecision(record, false)
    && record.decision.requestDigest === approvalRequestDigest(record.request);
}

/** An index hit is only a hint. Verify both the signed presentation and the person's decision. */
export function previousWorkHistory(store: PreviousApprovalStore, integrity: IntegrityAuthority) {
  return {
    /** Membership is private. Only a set whose digest matches the sealed request can cover a strict subset. */
    covers(record: ApprovalRecord, members: readonly string[]) {
      if (!members.length) return true;
      const r = record.request, held = r.schemaVersion === 3 && r.previousWork;
      if (!held) return false;
      if (held.digest === sha256(JSON.stringify(members))) return true;
      const previous = store.workMembers(r.scopeId, held.digest);
      if (!previous || sha256(JSON.stringify(previous)) !== held.digest) throw new ApprovalError('APPROVAL_INTEGRITY');
      const set = new Set(previous);
      return members.every(member => set.has(member));
    },
    // One verified request can be checked again inside the writer without reading the set twice.
    coverage(members: readonly string[]) {
      let covered: string | undefined;
      return (record: ApprovalRecord) => {
        const r = record.request, digest = r.schemaVersion === 3 && r.previousWork?.digest;
        if (digest && digest === covered) return true;
        if (!this.covers(record, members)) return false;
        if (digest) covered = digest;
        return true;
      };
    },
    // A changed sample is recomputed outside the transaction. A competing writer may
    // win the lock once. Only repeat a check that aborted before the first Run write.
    guard({ scopeId, commandId }: { scopeId: string; commandId: string }, sample: Sample, approvalId: string | undefined, read: () => Sample) {
      return async <T>(write: (check: () => void) => Promise<T>) => {
        const stale = () => sample.unchanged && !sample.unchanged();
        for (let attempt = 0; ; attempt++) {
          if (stale()) {
            sample = read();
            const held = approvalId && this.find(scopeId, commandId);
            if (approvalId && (!held || held.request.approvalId !== approvalId)
              || sample.members.length && (!held || !this.covers(held, sample.members))) throw new PreviousWorkChanged();
          }
          const conflict = new PreviousWorkChanged();
          try { return await write(() => { if (stale()) throw conflict; }); }
          catch (error) { if (error !== conflict || attempt) throw error; }
        }
      };
    },
    find(scope: string, command: string) {
      const stored = store.findRunCreate(scope, command);
      return stored && verifyApproval(stored, integrity);
    },
    denied(scope: string, row: PreviousWork) {
      return row.unlinked && personDeniedWork(store, integrity, scope, row.commandId, row.runId);
    },
    seen(scope: string, command: string, member: string) {
      const stored = store.shownWork(scope, command, member);
      if (!stored) return false;
      const record = verifyApproval(stored, integrity), subject = approvalSubject(record.request);
      return subject.kind === 'run-create' && subject.commandId !== command && record.request.schemaVersion === 3
        && !!record.request.previousWork?.shown.includes(member) && !decidedRefusal(record, null, witnessedPersonDecision(record, false));
    },
  };
}

export function previousLine(scope: string, row: PreviousWork, locale: Locale, known?: KnownSecretSnapshot) {
  const status = { accepted: t('approval.plan.previous.accepted', {}, locale), running: t('approval.plan.previous.running', {}, locale),
    parked: t('approval.plan.previous.parked', {}, locale), unknown: t('approval.plan.previous.unknown', {}, locale) }[row.status];
  // Never collapse spaces or offer a redacted value as a command argument.
  if ([scope, row.commandId, row.runId].some(id => terminalSafeText(id) !== id || redactForRecord(id, known) !== id || /[\p{Cf}\p{Zl}\p{Zp}]/u.test(id))) return '';
  const params = { status, scope, command: row.commandId, run: row.runId };
  return row.direct ? t('approval.plan.previousDirect', params, locale) : t('approval.plan.previous', params, locale);
}
