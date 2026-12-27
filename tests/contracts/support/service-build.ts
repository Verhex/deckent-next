import { readFileSync } from 'node:fs';

/** The build a service started inside the test process names. The commands and the terminal these tests drive come from `dist`, so the service is of the same
 * build only when it names that one. No adapter or platform import here: a test's `vi.mock('#platform/index.js')` factory loads this file. */
export const OTHER_BUILD = 'b'.repeat(64);
export const service = { /** undefined: the build in `dist`; null: a service that names none. */ build: undefined as string | null | undefined };
export const withServiceBuild = async (original: () => Promise<object>) => ({ ...await original(), readBuildIdentity: () => {
  const sourceTreeSha256 = service.build === undefined ? (JSON.parse(readFileSync('dist/build-identity.json', 'utf8')) as { sourceTreeSha256: string }).sourceTreeSha256 : service.build;
  return sourceTreeSha256 === null ? null : { sourceTreeSha256, sourceCommit: null, sourceDirty: null };
} });
