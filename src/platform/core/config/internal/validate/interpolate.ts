import { snapshotKnownSecrets, type KnownSecretSnapshot } from '#platform/core/redaction/index.js';
import { isRecord } from '#platform/core/utils/index.js';
import { DeckentError } from '#platform/core/errors/index.js';

/** Composition supplies the authorized secret backend; no file-format or keyring policy lives here. */
export type SecretResolver = ((reference: string) => Promise<string | undefined>) & {
  readMany?(names: readonly string[]): Promise<readonly string[]>;
};
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export interface SecretResolution<T> { readonly config: T; readonly secretPaths: readonly string[]; readonly references: readonly string[]; readonly knownSecrets: KnownSecretSnapshot }
/** One exact grammar shared by interpolation and the pre-resolution section guard. */
export function parseSecretReference(value: unknown): string | undefined {
  return typeof value === 'string' ? value.match(/^\$DECK:([A-Z_][A-Z0-9_]*)$/)?.[1] : undefined;
}
/** References are resolved once per load and never retained in the effective-config cache. */
export async function resolveConfigSecrets<T>(config: T, resolver: SecretResolver, missing: (key: string) => void = () => {}): Promise<SecretResolution<T>> {
  const resolved = new Map<string, string | undefined>(), secretPaths: string[] = [];
  async function visit(value: unknown, path: string): Promise<unknown> {
    if (typeof value === 'string') {
      const key = parseSecretReference(value);
      if (!key) return value;
      if (!resolved.has(key)) {
        let secret: string | undefined;
        // A backend's typed refusal (SECRET_STORE_*: unsafe, corrupt, unavailable) keeps its code so the owner sees why; any other failure
        // stays the generic, content-free error (a foreign backend's message may carry private context).
        let failed = false, failure: unknown;
        try { secret = await resolver(key); } catch (error) { failed = true; failure = error; }
        if (failed) {
          if (failure instanceof DeckentError && failure.code.startsWith('SECRET_STORE_')) throw failure;
          throw new Error('SECRET_RESOLUTION_FAILED');
        }
        if (secret !== undefined && typeof secret !== 'string') throw new Error('SECRET_RESOLVER_RESULT_INVALID');
        resolved.set(key, secret);
      }
      const secret = resolved.get(key);
      if (secret === undefined || secret === '') { missing(key); return value; }
      secretPaths.push(path); return secret;
    }
    if (Array.isArray(value)) {
      const result: unknown[] = [];
      for (let i = 0; i < value.length; i++) result.push(await visit(value[i], `${path}/${i}`));
      return result;
    }
    if (isRecord(value)) {
      const result: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
      for (const [key, child] of Object.entries(value)) result[key] = await visit(child, `${path}/${key.replace(/~/g, '~0').replace(/\//g, '~1')}`);
      return result;
    }
    return value;
  }
  const output = await visit(config, '') as T;
  return { config: output, secretPaths: Object.freeze(secretPaths), references: Object.freeze([...resolved.keys()]),
    knownSecrets: snapshotKnownSecrets([...resolved].flatMap(([name, value]) => typeof value === 'string' ? [{ name, value }] : [])) };
}
