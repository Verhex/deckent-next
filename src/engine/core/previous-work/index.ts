import { approvalSubject, type ApprovalRecord } from '#domain/index.js';
import { LOCALES, redactForRecord, terminalSafeText, t, type IntegrityAuthority, type KnownSecretSnapshot, type Locale } from '#platform/index.js';
import { decidedRefusal, verifyApproval, witnessedPersonDecision, type ApprovalStore } from '#engine/core/approval/index.js';

export type PreviousWork = Readonly<{ commandId: string; runId: string; direct?: true; informational?: true; status: 'accepted' | 'running' | 'parked' | 'unknown' }>;
export type PreviousApprovalStore = ApprovalStore & { allowedRunCreates(scopeId: string): Iterable<ApprovalRecord> };

/** Acknowledgement is historical. It cannot admit a command or replace its own still-required approval. */
export function previousWorkHistory(store: PreviousApprovalStore, integrity: IntegrityAuthority) {
  function* acknowledgedCards(scopeId: string, commandId: string) {
    for (const stored of store.allowedRunCreates(scopeId)) {
      const record = verifyApproval(stored, integrity), subject = approvalSubject(record.request);
      if (subject.kind === 'run-create' && subject.commandId !== commandId && !decidedRefusal(record, null, witnessedPersonDecision(record, false))) {
        yield record.request.summary;
      }
    }
  }
  return {
    find(scope: string, command: string) {
      const stored = store.findRunCreate(scope, command);
      return stored && verifyApproval(stored, integrity);
    },
    unseen(scope: string, command: string, rows: readonly PreviousWork[], known?: KnownSecretSnapshot) {
      return unseenWork(scope, rows, acknowledgedCards(scope, command), known);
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

/** Match only complete, system-rendered lines above the plan. Never search proposer-authored text for an id. */
function unseenWork(scope: string, rows: readonly PreviousWork[], cards: Iterable<string>, known?: KnownSecretSnapshot) {
  const byLine = new Map<string, string>(), remaining = new Set(rows.map(row => row.commandId));
  for (const row of rows) for (const locale of LOCALES) {
    // A finished job may have been shown while running. New uncertainty needs its own explicit acknowledgement.
    const statuses: PreviousWork['status'][] = row.status === 'unknown' ? ['unknown'] : ['accepted', 'running', 'parked', 'unknown'];
    for (const status of statuses) {
      const line = previousLine(scope, { ...row, status }, locale, known);
      if (line) byLine.set(line, row.commandId);
    }
  }
  for (const card of cards) {
    const lines = card.split('\n');
    if (LOCALES.some(locale => lines[0] === t('approval.plan.second', {}, locale))) lines.shift();
    for (const line of lines) {
      const id = byLine.get(line);
      if (id) remaining.delete(id);
      else if (!line.includes('--command-id ')) break;
    }
    if (!remaining.size) break;
  }
  return rows.filter(row => remaining.has(row.commandId));
}
