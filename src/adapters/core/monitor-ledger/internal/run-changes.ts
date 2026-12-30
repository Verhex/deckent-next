import { openSqliteLedgerReadOnly, type SqliteLedgerOptions } from '#adapters/core/sqlite-ledger/index.js';

type Selection = { page: readonly string[] } | { failures: true; maxEntries: number };
type Change = { revision: number; failed: boolean; at: number | null };
/** Only ids admitted for both readers. The list stamp groups incomplete and failed jobs together, so check the actual outcome. */
export function readRunChanges(path: string, options: SqliteLedgerOptions, scopeId: string, selection: Selection, visible: (id: string) => boolean, receiptLimit: number, signal: AbortSignal) {
  const changes = new Map<string, Change>();
  let partial = false;
  const db = openSqliteLedgerReadOnly(path, options);
  try {
    const current = db.prepare(`SELECT revision, json_extract(snapshot,'$.state.outcome') AS outcome
      FROM runs WHERE scope_id=? AND run_id=?`);
    const include = (id: string) => {
      const row = current.get(scopeId, id);
      if (!row || ('failures' in selection && row.outcome !== 'failed' && row.outcome !== 'incomplete')) { partial = true; return; }
      const failed = row.outcome === 'failed';
      if ('page' in selection || failed) changes.set(id, { revision: Number(row.revision), failed, at: null });
    };
    if ('page' in selection) {
      for (const id of selection.page) if (visible(id)) include(id);
    } else {
      const candidates = db.prepare(`SELECT run_id,substr(list_v1,1,instr(list_v1,':')-1) AS kind
        FROM runs INDEXED BY runs_list WHERE scope_id=? ORDER BY list_order DESC LIMIT ?`);
      let seen = 0;
      for (const row of candidates.iterate(scopeId, selection.maxEntries + 1)) {
        signal.throwIfAborted();
        if (++seen > selection.maxEntries) { partial = true; break; }
        const id = String(row.run_id);
        if (!visible(id)) continue;
        if (row.kind === 'failed') include(id);
        else if (!row.kind || row.kind === '!') partial = true;
      }
    }
    if (!changes.size) return { changes, partial };
    // No per-job lifecycle index. Walk one bounded tail, never one history per job.
    const pending = new Set(changes.keys());
    const receipts = db.prepare(`SELECT command_id, command, json_extract(snapshot,'$.identity.runId') AS id,
      json_extract(snapshot,'$.revision') AS revision, json_extract(snapshot,'$.state.outcome') AS outcome
      FROM (SELECT scope_id,command_id,command,snapshot FROM run_receipts NOT INDEXED ORDER BY rowid DESC LIMIT ?)
      WHERE scope_id=? AND json_valid(snapshot) AND json_extract(snapshot,'$.identity.scopeId')=?`);
    for (const row of receipts.iterate(receiptLimit, scopeId, scopeId)) {
      signal.throwIfAborted();
      const id = String(row.id), change = changes.get(id);
      if (!change || !pending.has(id) || typeof row.revision !== 'number' || row.revision > change.revision) continue;
      // Cancellation can add a revision after failure. Only close/expire made the transition to failed.
      if (change.failed ? row.outcome !== 'failed' : row.revision !== change.revision) continue;
      let command: Record<string, unknown> | null;
      try { command = JSON.parse(String(row.command)); } catch { continue; }
      if (!command || command.commandId !== row.command_id) continue;
      if (change.failed && (command.operation !== 'run-lifecycle' || command.scopeId !== scopeId || command.runId !== id
        || command.expectedRevision !== row.revision - 1 || (command.action !== 'expire' && command.action !== 'close'))) continue;
      pending.delete(id);
      const at = command.now;
      if (typeof at === 'number' && Number.isSafeInteger(at) && at >= 0 && Number.isFinite(new Date(at).getTime())) change.at = at;
      if (!pending.size) break;
    }
    return { changes, partial: partial || [...changes.values()].some(change => change.at === null) };
  } finally { db.close(); }
}
