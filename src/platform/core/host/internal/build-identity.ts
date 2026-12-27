import { existsSync, readFileSync } from 'node:fs';
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). Identity of the compiled tree written by the build (`dist/build-identity.json`); null when running from source or when the file is
 * absent or malformed. Lets an operator see exactly which source tree and commit a running binary came from. */
export interface BuildIdentity { readonly sourceTreeSha256: string; readonly sourceCommit: string | null; readonly sourceDirty: boolean | null;
  readonly sourceCommonDir?: string }
export function readBuildIdentity(): BuildIdentity | null {
  try {
    const value: unknown = JSON.parse(readFileSync(new URL('../../../../build-identity.json', import.meta.url), 'utf8'));
    if (!value || typeof value !== 'object') return null;
    const record = value as Record<string, unknown>;
    if (record['schemaVersion'] !== 1 || typeof record['sourceTreeSha256'] !== 'string' || !/^[0-9a-f]{64}$/.test(record['sourceTreeSha256'])) return null;
    const commit = typeof record['sourceCommit'] === 'string' && /^[0-9a-f]{40,64}$/.test(record['sourceCommit']) ? record['sourceCommit'] : null;
    const commonDir = typeof record['sourceCommonDir'] === 'string' && record['sourceCommonDir'].length > 0 ? record['sourceCommonDir'] : undefined;
    return { sourceTreeSha256: record['sourceTreeSha256'], sourceCommit: commit, sourceDirty: typeof record['sourceDirty'] === 'boolean' ? record['sourceDirty'] : null,
      ...(commonDir ? { sourceCommonDir: commonDir } : {}) };
  } catch { return null; }
}
/** Whether a service runs this program's own build. `unknown`: one side does not name its build, so nothing it does unasked may be relied on. Only two
 * runs straight from TypeScript source, which have no build at all, count as the same without naming one. */
export type RuntimeBuildMatch = 'same' | 'other' | 'unknown';
export const matchRuntimeBuild = (own: Pick<BuildIdentity, 'sourceTreeSha256'> | null, service: Pick<BuildIdentity, 'sourceTreeSha256'> | null | undefined,
  compiled = !import.meta.url.endsWith('.ts')): RuntimeBuildMatch =>
  own && service ? own.sourceTreeSha256 === service.sourceTreeSha256 ? 'same' : 'other' : !own && !service && !compiled ? 'same' : 'unknown';
/** A developer checkout (a `.git` beside the built package), not an installed package: only there does `--version` name the source repository
 * folder (FIX9: a packaged binary never prints developer paths; the identity file itself keeps it for the self-source floor). */
export const isSourceCheckout = (): boolean => existsSync(new URL('../../../../../.git', import.meta.url));
