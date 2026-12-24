export interface InstallationStartabilityView { readonly status: 'ready' | 'blocked'; readonly endpoint: string | null; readonly checks: readonly { readonly code: string; readonly message: string }[] }
import { renderAuditStatus, renderAuditReason } from './audit.js';
import { t, messageText, type Locale } from '#platform/index.js';
import { ENCRYPTED_FILE_SECRET_STORE_ID, ENV_SECRET_STORE_ID, FILE_SECRET_STORE_ID, type ToolchainCurrencyReport } from '#engine/index.js';

/** One realm resolution as doctor shows it (the adapter's `ShellRealmReport` shape; surfaces keep their own view). */
interface ShellRealmSelection { readonly selected: string | null; readonly marker: string | null; readonly notice: string | null; readonly code: string | null;
  readonly rejected: readonly { readonly kind: string; readonly reason: string }[] }
export interface ShellRealmDoctorView extends ShellRealmSelection { readonly mode: string; readonly preferSandbox: ShellRealmSelection | null;
  /** SANDBOX-SPAWN (2026-10-18): one real command through the selected sandbox with a turn's own layout (absent from an older service). */
  readonly selfTest?: { readonly status: 'ok' | 'failed' | 'not-run'; readonly detail: string | null; readonly durationMs: number | null } }
/** The worker image refresh status as doctor shows it (WORKER-AUTO-REFRESH). */
interface ImageRefreshDoctorView { readonly status: string; readonly reason: string | null; readonly imageVersion: string | null }
/** Doctor's installation binding view: strength and source kind only, never a machine value, digest or configured path. */
export interface InstallationBindingReport { readonly auditMissing?: true; readonly auditIncomplete?: true; readonly capability: 'supported' | 'unsupported' | 'source-invalid'; readonly strength?: 'machine' | 'weak' | null; readonly source?: string | null; readonly required?: boolean;
  readonly filesystemIdentity?: Readonly<{ status: 'available'; kind: string } | { status: 'unavailable'; reason: string }> }
/** The installation's secret store as doctor shows it (SECRET-K1): backend id, status and typed code only; never a value. */
interface SecretStoreDoctorLine { readonly weakDisk?: true; readonly reason?: string; readonly scope?: string; readonly installation?: string; readonly backend: string; readonly status: string; readonly code?: string | null;
  readonly envGuard?: Readonly<Record<string, Readonly<{ names: readonly string[]; code: string | null }>>>;
  readonly leftover?: { readonly backends: readonly string[]; readonly entries: number; readonly unverified?: readonly string[] };
  readonly globalRoot?: { readonly path: string; readonly mode: string } | null;
  /** FIX8b: ChatGPT sign-in custody preflight (Linux); `refused` carries the reason and, for an open folder, its path and mode. */
  readonly personalCustody?: Readonly<{ status: 'ready' | 'store' | 'untested' | 'refused'; reason?: string; path?: string; mode?: string; folder?: 'root' | 'parent' }> }

/** Recovery files an interrupted backup restore left behind (S1 D4); absolute paths of this user's own installation. */
export interface RecoveryFilesDoctorView { readonly leftovers: readonly string[]; readonly installationDirectory?: { readonly path: string; readonly mode: string } | null }

/** What the human rendering reads from the collected doctor report; the pool readiness lines arrive already rendered. */
export interface DoctorRenderInput {
  readonly modelInvocationDelivery?: readonly { readonly scopeId: string; readonly profileId: string;
    readonly reference: { readonly providerId: string; readonly providerVersion: number; readonly modelId: string; readonly modelVersion: number };
    readonly surface: 'runtime-service' | 'mcp'; readonly requiredBytes: number; readonly availableBytes: number }[];
  readonly policyAdministration?: { readonly usableAdminCount: number; readonly bootstrapRequired: boolean; readonly recoveryRequired: boolean } | null;
  readonly startability?: InstallationStartabilityView | null;
  readonly auditIntegrity?: import('#domain/index.js').AuditVerification | null;
  readonly platform: string;
  /** The overall verdict the JSON carries; the human text states it first so a degraded installation is never hidden. */
  readonly status?: 'ready' | 'degraded';
  readonly node?: { readonly version: string; readonly floor: string | null; readonly status: 'supported' | 'unsupported' | 'unknown' };
  readonly host: { readonly cpuCores: number; readonly totalMemMB: number; readonly recommendedMaxWorkers: number;
    readonly workerBasis?: { readonly cpuBased: number; readonly memoryBased: number; readonly workerMemoryEstimateMB: number } };
  readonly company: { readonly companyId: string };
  readonly principal: { readonly id: string };
  readonly toolchains?: ToolchainCurrencyReport;
  readonly secretStore: SecretStoreDoctorLine | null;
  readonly imageRefresh: ImageRefreshDoctorView | null;
  readonly installationBinding: InstallationBindingReport | null;
  readonly shellRealm: ShellRealmDoctorView | null;
  readonly recoveryFiles?: RecoveryFilesDoctorView | null;
  /** Running service vs. the restart-apply configuration now in effect; absent/null when not asked. */
  readonly serviceConfig?: 'current' | 'stale' | 'unknown' | 'stopped' | null; readonly imageBuilding?: boolean; // D-01: a worker image build runs in the service
}

/** PRE-34: a refresh that built nothing names no image version; the configured worker image is then the evidence (short id), never "(-)". */
export const shortImageId = (imageId: string | null | undefined) => imageId ? imageId.replace(/^(sha256:)?([0-9a-f]{12})[0-9a-f]+$/u, '$1$2') : null;
function imageRefreshText(view: ImageRefreshDoctorView, locale: Locale, imageId?: string | null): string {
  const params = { reason: view.reason ?? '-', version: view.imageVersion ?? shortImageId(imageId) ?? '-' };
  return view.status === 'updating' ? t('doctor.imageRefresh.updating', params, locale) : view.status === 'failed' ? t('doctor.imageRefresh.failed', params, locale) : t('doctor.imageRefresh.current', params, locale);
}
const installationBindingLines = (r: InstallationBindingReport, platform: string, locale: Locale): string[] => [r.capability === 'source-invalid' ? t('doctor.installationBinding.sourceInvalid', {}, locale)
  : r.capability === 'unsupported' ? t('doctor.installationBinding.unsupported', { platform }, locale) : r.strength === 'weak' ? t('doctor.installationBinding.weak', {}, locale)
    : t('doctor.installationBinding.machine', { source: r.source === 'configured' ? t('doctor.installationBinding.source.configured', {}, locale) : t('doctor.installationBinding.source.platform', {}, locale) }, locale),
  ...(r.auditMissing ? [t('doctor.installationBinding.auditMissing', {}, locale)] : r.auditIncomplete ? [t('cli.identity.auditIncomplete', {}, locale)] : []),
  ...(r.filesystemIdentity ? [filesystemIdentityText(r.filesystemIdentity, locale)] : []), ...(r.required && r.strength !== 'machine' ? [t('doctor.installationBinding.required', {}, locale)] : [])];
export function filesystemIdentityText(view: NonNullable<InstallationBindingReport['filesystemIdentity']>, locale: Locale): string {
  return view.status === 'available' ? t('doctor.filesystemIdentity.available', { kind: view.kind }, locale)
    : t('doctor.filesystemIdentity.unavailable', { reason: messageText(`doctor.filesystemIdentity.reason.${view.reason}`, locale) ?? view.reason }, locale);
}
/** The realm lines in the product's own sandbox words (the result marker, then the notice the live stream shows); no catalog text. */
function shellRealmLines(report: ShellRealmDoctorView, locale: Locale): string[] {
  const lines = (view: ShellRealmSelection, label: string) => [`${view.selected === 'host' ? t('doctor.sandbox.host', {}, locale) : view.selected ? t('doctor.sandbox.selected', { realm: view.selected }, locale) : t('doctor.sandbox.refused', { code: view.code ?? '-' }, locale)} [${label}]`,
    ...(view.notice ? [view.notice] : view.rejected.length ? [view.rejected.map(item => `${item.kind}: ${item.reason}`).join('; ')] : [])];
  return [...lines(report, `terminal.shell.realm ${report.mode}`), ...(report.preferSandbox ? lines(report.preferSandbox, t('doctor.sandbox.mcp', {}, locale)) : [])];
}

/** SANDBOX-SPAWN (2026-10-18): the sandbox self-test in the owner's words — a failure names its reason once, here, instead of every call failing silently. */
function shellSelfTestLines(report: ShellRealmDoctorView, locale: Locale): string[] {
  const test = report.selfTest;
  if (!test || test.status === 'not-run') return [];
  return [test.status === 'ok' ? t('doctor.sandboxSelfTest.ok', { ms: test.durationMs ?? '-' }, locale)
    : t('doctor.sandboxSelfTest.failed', { detail: test.detail ?? '-' }, locale)];
}

/** SECRET-AT-REST transparency (owner 2026-10-08): who can read the keys in each Core backend, in plain words; another backend has its own. */
function secretStoreCustodyLine(backend: string, locale: Locale): readonly string[] {
  if (backend === ENV_SECRET_STORE_ID) return [t('doctor.secretStore.custody.env', {}, locale)];
  if (backend === FILE_SECRET_STORE_ID) return [t('doctor.secretStore.custody.file', {}, locale)];
  if (backend === ENCRYPTED_FILE_SECRET_STORE_ID) return [t('doctor.secretStore.custody.encryptedFile', {}, locale)];
  return [];
}

/** The human `doctor` text; `poolLines` are the pool readiness lines the caller (which owns the pool port) already rendered.
 * `status: false` leaves out the old ready/degraded line where the grouped summary already states the status (`--verbose`). */
export function renderDoctorReport(result: DoctorRenderInput, poolLines: readonly string[], locale: Locale, options: { readonly status?: boolean; readonly imageId?: string | null } = {}): string {
  return [...(result.status && options.status !== false ? [(result.status === 'degraded' ? t('doctor.status.degraded', {}, locale) : t('doctor.status.ready', {}, locale))] : []),
    t('doctor.host', { platform: result.platform, cpu: result.host.cpuCores, memory: result.host.totalMemMB,
    workers: result.host.recommendedMaxWorkers + (result.host.workerBasis ? t('doctor.workerBasis', { cpu: result.host.workerBasis.cpuBased, memory: result.host.workerBasis.memoryBased,
      estimate: result.host.workerBasis.workerMemoryEstimateMB }, locale) : ''), company: result.company.companyId, principal: result.principal.id }, locale),
  ...(result.node?.status === 'unsupported' ? [t('doctor.nodeUnsupported', { version: result.node.version, floor: result.node.floor ?? '-' }, locale)] : []),
  ...(result.auditIntegrity ? [t('doctor.auditIntegrity', { status: renderAuditStatus(result.auditIntegrity.status, locale),
    reason: renderAuditReason(result.auditIntegrity.reason, locale) }, locale)] : []),
  ...(result.startability ? [t('doctor.startability', { status: result.startability.status, endpoint: result.startability.endpoint ?? '-' }, locale),
    ...result.startability.checks.map(check => `[${check.code}] ${check.message}`)] : []),
  ...(result.toolchains ? [t('doctor.toolchains.header', { mode: result.toolchains.mode, endpoint: result.toolchains.registryEndpoint ?? '-' }, locale),
    ...result.toolchains.providers.map(entry => t('doctor.toolchains.entry', { provider: entry.provider, status: entry.reason ? `${entry.status} (${entry.reason})` : entry.status,
      admitted: entry.admitted.length ? entry.admitted.map(item => item.version ?? item.cliVersion).join(', ') : '-', latest: entry.latest?.version ?? '-' }, locale))] : []),
  // SECRET-K1: the selected secret store and whether it can be read now (backend id, status and typed code only; never a value).
  ...(result.secretStore ? [t('doctor.secretStore', { backend: result.secretStore.backend, status: result.secretStore.status,
    codeSuffix: result.secretStore.code ? `, ${result.secretStore.code}` : '' }, locale), ...secretStoreCustodyLine(result.secretStore.backend, locale),
    ...(result.secretStore.weakDisk ? [t('doctor.secretStore.weakDisk', {}, locale)] : []),
    ...Object.entries(result.secretStore.envGuard ?? {}).flatMap(([to, guard]) => guard.code
      ? [t('doctor.secretStore.envUnverified', { to, code: guard.code }, locale)]
      : guard.names.length ? [t('doctor.secretStore.envMissing', { to, names: guard.names.join(', ') }, locale)] : []),
    ...(result.secretStore.leftover?.entries ? [t('doctor.secretStore.leftover', { entries: result.secretStore.leftover.entries, backends: result.secretStore.leftover.backends.join(', ') }, locale)] : []),
    ...(result.secretStore.leftover?.unverified?.length ? [t('doctor.secretStore.leftoverUnverified', { backends: result.secretStore.leftover.unverified.join(', ') }, locale)] : [])] : []),
  ...(result.recoveryFiles?.installationDirectory && (parseInt(result.recoveryFiles.installationDirectory.mode, 8) & 0o077)
    ? [t('doctor.installationDirectoryOpen', result.recoveryFiles.installationDirectory, locale)] : []),
  ...(result.recoveryFiles?.leftovers.length ? [t('doctor.recoveryLeftovers', { paths: result.recoveryFiles.leftovers.join(', ') }, locale)] : []),
  ...(result.imageRefresh && result.imageRefresh.status !== 'unknown' ? [t('doctor.imageRefresh', { status: imageRefreshText(result.imageRefresh, locale, options.imageId) }, locale)] : []),
  ...(result.serviceConfig === 'stale' ? [result.imageBuilding ? t('doctor.check.service.staleBuilding', {}, locale) : t('doctor.serviceConfigStale', {}, locale)] : []),
  ...(result.installationBinding ? installationBindingLines(result.installationBinding, result.platform, locale) : []),
  ...(result.policyAdministration ? [t('doctor.policyAdministration', { count: result.policyAdministration.usableAdminCount,
    status: result.policyAdministration.bootstrapRequired ? t('cli.policy.status.bootstrap', {}, locale) : result.policyAdministration.recoveryRequired ? t('cli.policy.status.recovery', {}, locale) : t('cli.policy.status.ready', {}, locale) }, locale)] : result.policyAdministration === null ? [t('doctor.policyAdministration.unavailable', {}, locale)] : []),
  ...poolLines,
  ...(result.modelInvocationDelivery ?? []).map(finding => t('doctor.modelInvocationDelivery', { profile: finding.profileId,
    model: `${finding.reference.providerId}@${finding.reference.providerVersion}/${finding.reference.modelId}@${finding.reference.modelVersion}`,
    scope: finding.scopeId, surface: finding.surface, required: finding.requiredBytes, available: finding.availableBytes,
    setting: finding.surface === 'mcp' ? t('doctor.modelInvocationDelivery.config.mcp', {}, locale) : t('doctor.modelInvocationDelivery.config.runtime-service', {}, locale) }, locale)),
  ...(result.shellRealm ? shellRealmLines(result.shellRealm, locale) : []), ...(result.shellRealm ? shellSelfTestLines(result.shellRealm, locale) : [])].join('\n');
}
