import { withRuntimeGlobalFolder } from '#engine/index.js';
import { globalConfigOptions, readGlobalFolder } from '#platform/index.js';

/** A raw frame's input as the configured client sends it (v35): with the global folder of `env`. */
export async function withGlobalFolder(input: unknown, env: NodeJS.ProcessEnv = process.env): Promise<unknown> {
  return withRuntimeGlobalFolder(input, await readGlobalFolder((await globalConfigOptions({ env })).env));
}
