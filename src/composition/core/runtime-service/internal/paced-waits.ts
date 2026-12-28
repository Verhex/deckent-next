import { statSync } from 'node:fs';
import type { openServiceLedgerAnchor } from '#adapters/index.js';
import { createPacedWait, type PacedWait } from '#engine/index.js';
import { productResourcePath, type ResolvedConfig } from '#platform/index.js';
import { abortableRuntimeWait } from '#composition/core/runtime/index.js';

/** One wait per service loop. What a loop would act on is the ledger, the project's configuration and its policy: a write to any of them, by this
 * service or another process, is seen at the loop's own interval; anything else (the shared configuration, a target's branch) at the idle bound. */
export function pacedServiceWaits(config: ResolvedConfig, anchor: Readonly<{ db?: ReturnType<typeof openServiceLedgerAnchor> }>): () => PacedWait {
  const { productLayout: layout } = config, files = [layout.root, productResourcePath(layout, 'config'), productResourcePath(layout, 'policy')];
  const stamp = (path: string) => { const file = statSync(path, { bigint: true, throwIfNoEntry: false }); return file ? `${file.ino}:${file.size}:${file.mtimeNs}:${file.ctimeNs}` : '-'; };
  return () => createPacedWait(() => {
    const ledger = anchor.db?.activity(Date.now());
    if (!ledger) return null;
    try { return { open: ledger.open, mark: [ledger.version, ...files.map(stamp)].join('|') }; } catch { return null; }
  }, abortableRuntimeWait);
}
