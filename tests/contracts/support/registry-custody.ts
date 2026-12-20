import type * as fs from 'node:fs/promises';
import { expect, vi } from 'vitest';
import { productResourcePath, restoreHoldPath, type ProductLayout } from '#platform/index.js';

/** Observe the registry at the first and last publication without delaying the restore. */
export async function checkSharedRestore(rename: typeof fs.rename, root: string, global: ProductLayout, layout: ProductLayout, restore: () => Promise<unknown>) {
  const lock = productResourcePath(global, 'installationRegistration') + '.write-lock';
  const checked: string[] = [], actual = await vi.importActual<typeof fs>('node:fs/promises');
  vi.mocked(rename).mockImplementation(async (from, to) => {
    if (to === restoreHoldPath(root) || to === productResourcePath(layout, 'ledger')) {
      checked.push(await actual.lstat(lock).then(() => 'locked', () => 'unlocked'));
    }
    return actual.rename(from, to);
  });
  try { await restore(); } finally { vi.mocked(rename).mockReset().mockImplementation(actual.rename); }
  expect(checked).toEqual(['locked', 'locked']);
}
