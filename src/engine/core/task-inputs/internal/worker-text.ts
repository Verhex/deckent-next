import { ErrorRegistry, secretRule, type KnownSecretSnapshot } from '#platform/index.js';

export interface WorkerTextGuard {
  readonly known: KnownSecretSnapshot;
  refuse(finding: { path: string; rule: string }): Promise<void>;
}
/** Inspect unmasked work before generating any handoff artifact. Configured execution records the normal tree refusal. */
export async function checkWorkerText(path: string, text: string | undefined, guard?: WorkerTextGuard) {
  if (!text) return;
  const rule = secretRule(text, guard?.known, 'work');
  if (!rule) return;
  await guard?.refuse({ path, rule });
  throw ErrorRegistry.createError('WORKER_TREE_SECRET_REFUSED', { params: { count: 1, paths: path + ' (' + rule + ')', omitted: 0 } });
}
