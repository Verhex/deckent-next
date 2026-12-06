import { t, type Locale } from '#platform/index.js';
import { executionRegistrySchema, nativeCliWorkerWrapperSchema, NATIVE_CLI_WORKER_ADAPTER_ID, type ModelConnectResult } from '#domain/index.js';
/** Whether a registered work kind runs on this login dir (a coding template's `worker` binding or a connected worker's wrapper `binding`). */
export function workerKindOnLogin(config: Readonly<Record<string, unknown>>, configDir: string): boolean {
  const registry = executionRegistrySchema.safeParse((config['admission'] as { registry?: unknown } | undefined)?.registry);
  if (!registry.success) return false;
  return registry.data.kinds.some(kind => {
    const profile = registry.data.profiles.find(row => row.id === kind.profile.id && row.version === kind.profile.version);
    const binding = (profile?.adapter.id === NATIVE_CLI_WORKER_ADAPTER_ID ? nativeCliWorkerWrapperSchema.safeParse(profile.parameters).data?.binding : profile?.parameters['worker']) as
      { definition?: { configDir?: unknown } } | undefined;
    return binding?.definition?.configDir === configDir;
  });
}
/** What a subscription connect means for workers: one-shot only until a work kind uses it (and, without AI actors in the login's consent, the
 * consent step too), or a bound kind its consent now refuses. `bound`: a work kind runs on the connected login (`workerKindOnLogin`); its pinned CLI
 * version then decides the activation, as before. */
export function connectWorkerNote(result: ModelConnectResult, bound: boolean, locale: Locale): string | null {
  const delegate = result.cli?.delegate, consent = delegate && !delegate.includes('ai')
    ? t('headless.connect.workerConsent', { connection: result.connection, delegate: ['ai', ...delegate].join(',') }, locale) : null;
  if (result.worker === 'image-required') return [bound ? t('models.connect.workerImageRequired', {}, locale) : t('headless.connect.workerKindRequired', {}, locale), consent].filter(Boolean).join(' ');
  return bound && consent ? `${t('headless.connect.workerRefused', {}, locale)} ${consent}` : null;
}
