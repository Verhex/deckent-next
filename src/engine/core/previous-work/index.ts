import { ApprovalError, approvalSubject, type ApprovalRecord } from '#domain/index.js';
import { sha256, redactForRecord, terminalSafeText, t, type IntegrityAuthority, type KnownSecretSnapshot, type Locale } from '#platform/index.js';
import { decidedRefusal, verifyApproval, witnessedPersonDecision, type ApprovalStore } from '#engine/core/approval/index.js';

export type PreviousWork = Readonly<{ commandId: string; runId: string; direct?: true; informational?: true; status: 'accepted' | 'running' | 'parked' | 'unknown' }>;
export type PreviousApprovalStore = ApprovalStore & {
  workMembers(scopeId: string, digest: string): readonly string[];
  shownWork(scope: string, command: string, member: string): ApprovalRecord | null };

export const workMember = (scope: string, row: PreviousWork) => sha256(JSON.stringify([1, scope, row.commandId, row.runId, row.status]));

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
    find(scope: string, command: string) {
      const stored = store.findRunCreate(scope, command);
      return stored && verifyApproval(stored, integrity);
    },
    unseen(scope: string, command: string, rows: readonly PreviousWork[]) {
      return rows.filter(row => {
        const member = workMember(scope, row), stored = store.shownWork(scope, command, member);
        if (!stored) return true;
        const record = verifyApproval(stored, integrity), subject = approvalSubject(record.request);
        return !(subject.kind === 'run-create' && subject.commandId !== command && record.request.schemaVersion === 3
          && record.request.previousWork?.shown.includes(member) && !decidedRefusal(record, null, witnessedPersonDecision(record, false)));
      });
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
