import { isRuntimeServiceGlobalFolderOperation, splitRuntimeGlobalFolder, type RuntimeServiceRequest } from '#engine/index.js';
import { ErrorRegistry, globalConfigOptions, readGlobalFolder, sameGlobalFolder, type ConfigLoadOptions } from '#platform/index.js';

/** v35: a request that can write global settings or secrets runs only when this service writes to the caller's global folder. The admitted options
 * keep the compared folder selected, so the operation writes to the folder that was checked. Nothing is opened or recorded before this. */
export async function admitGlobalFolder(request: RuntimeServiceRequest, options: ConfigLoadOptions): Promise<{ readonly request: RuntimeServiceRequest; readonly options: ConfigLoadOptions }> {
  if (!isRuntimeServiceGlobalFolderOperation(request.operation)) return { request, options };
  const { input, globalFolder: caller } = splitRuntimeGlobalFolder(request.input);
  const selected = await globalConfigOptions(options), own = await readGlobalFolder(selected.env, selected.platform);
  if (caller === undefined || !sameGlobalFolder(caller, own)) throw ErrorRegistry.createError('RUNTIME_SERVICE_GLOBAL_FOLDER_MISMATCH', { params: { client: caller?.path ?? '-', service: own?.path ?? '-' } });
  return { request: { ...request, input }, options: selected };
}
