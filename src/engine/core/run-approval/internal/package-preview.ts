import { approvalPreviewSchema } from '#domain/index.js';
import { ErrorRegistry, redactForRecord, t, terminalSafeText, type KnownSecretSnapshot, type Locale } from '#platform/index.js';

export type PackageApprovalRow = Readonly<{ path: string; rule: string; digest: string }>;
/** The existing bounded approval expansion stores every row, or no card opens. */
export function renderPackageApprovalPreview(rows: readonly PackageApprovalRow[] | undefined, basisDigest: string, locale: Locale = 'en', known?: KnownSecretSnapshot) {
  const safe = rows?.every(({ path, rule, digest }) => /^[a-f0-9]{64}$/u.test(digest) && /^pattern:[a-z0-9-]+$/u.test(rule) &&
    path !== '' && !/[\p{Cc}\p{Cf}]/u.test(path) && redactForRecord(path, known) === path && terminalSafeText(path) === path);
  if (!safe) throw ErrorRegistry.createError('NATIVE_WORKER_DEPENDENCIES_REFUSED');
  const text = [t('coding.dependencies.patternRisk', {}, locale), t('coding.dependencies.patternCount', { count: rows!.length }, locale),
    ...rows!.map(row => t('coding.dependencies.pattern', row, locale))].join('\n');
  if (redactForRecord(text, known) !== text) throw ErrorRegistry.createError('NATIVE_WORKER_DEPENDENCIES_REFUSED');
  const preview = approvalPreviewSchema.safeParse({ schemaVersion: 1, argsDigest: basisDigest, text, cut: null });
  if (!preview.success) throw ErrorRegistry.createError('NATIVE_WORKER_DEPENDENCIES_REFUSED', { params: { preview: 'over-limit' } });
  return preview.data;
}
