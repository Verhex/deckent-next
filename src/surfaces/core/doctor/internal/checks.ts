import { DeckentError, shellWord, ErrorRegistry, clockText, headlessGovernedUseText, readFailureReasonText, messageText, t, terminalSafeText, type Locale } from '#platform/index.js';
import type { DoctorRenderInput } from './report.js';
import { describeDiagnostics } from '#surfaces/core/monitor-view/index.js';
import { renderAuditReason, renderAuditStatus } from './audit.js';
import { shortImageId, filesystemIdentityText } from './report.js';
import registry from './doctor.json' with { type: 'json' };
export const DOCTOR_NATIVE_PLUGIN_SCAN = Object.freeze(registry.nativePluginScan);
import { workerReadinessText, workerReadinessNext, firstJobKind, firstJobStages, firstJobSteps, firstJobTitle, onboardingNext } from './first-job.js';
import { isWorkerActivationGap } from '#domain/index.js';
import { permitCoverageRows, activeModelNames, imageProvidersBehind, type RecoveryModeState, type ProviderSpendAccountInspection } from '#engine/index.js';
import type { RecoveryRolloutView } from '#domain/index.js';
import { mismatchedAttachments } from '#domain/index.js';
import { runProgressionLines, readRunProgressionDiagnostic, recoveryRolloutSummary, recoveryStateLines } from '#surfaces/core/recovery-text/index.js';
import { profileName } from '#surfaces/core/cli-identity/index.js';

/** The four groups of the owner-accepted doctor view (CLI review 2026-10-19 §doctor): Kurulum / Güvenlik / Çalışma / Araçlar. */
type DoctorGroup = 'setup' | 'security' | 'work' | 'tools' | 'data';
/** A row's verdict as a word, never colour alone: tamam / uyarı / hata / sınanmadı. */
type DoctorCheckState = 'ok' | 'warning' | 'error' | 'untested';
/** One row: what was measured in plain words, and for a warning or error the one next command (or step) that resolves it. `fix` names a
 * registry fix the interactive doctor may offer on a terminal; it is offered only when its port is wired and it is not a hard-floor item. */
export type DoctorCheck = Readonly<{ group: DoctorGroup; id: string; state: DoctorCheckState; text: string; next?: string; fix?: string;
  /** Unverified health needs attention even when there is no installation error. */
  needsAttention?: true; /** The one job the row is about, so a reader with narrower rights than the person can be shown it or not. */ run?: DoctorRun }>;
type DoctorRun = Readonly<{ runId: string; scopeId?: string }>;

/** Facts the grouped view reads besides the collected report; each is null when it was not measured (the row then says "not tested"). */
export interface DoctorCheckFacts {
  readonly attachmentFolders?: Readonly<{ record: Parameters<typeof mismatchedAttachments>[0]; projectRoot: string;
    observations: Parameters<typeof mismatchedAttachments>[2] }> | null;
  readonly nativePlugins?: Awaited<ReturnType<import('#engine/index.js').ModelInvocationInspectionApplication['inspectNativePlugins']>> | null;
  readonly executionPermission?: Readonly<{ actor: string; total: number; allowed: number; restricted: boolean }> | null;
  /** True only when the configured policy path was observed missing. */
  readonly policyFileAbsent?: boolean;
  readonly workerReadiness?: import('#domain/index.js').WorkerReadiness | null;
  readonly workerKinds?: readonly import('#engine/index.js').WorkerKindAvailability[] | null;
  readonly codingRepository?: ExecutionEnvironmentDoctorView | null;
  readonly providerSpending?: ProviderSpendAccountInspection | null;
  readonly budgetPeriodText?: string | null;
  readonly catalogDiagnostics?: readonly string[] | null;
  readonly scopeId: string | null;
  readonly toolchainsRequested: boolean;
  /** `missing` when the configuration selects no identity profile (solo / team / enterprise / custom). */
  readonly identityProfile: Readonly<{ state: 'selected'; id: string } | { state: 'missing' }> | null;
  /** True when the backup passphrase is kept in this installation's own secret store (names only, never the value). */
  readonly backupPassphraseStored: boolean | null;
  /** Active models whose catalog lifecycle is past `active` (registry `retirementStates`); null when the catalog could not be read. */
  readonly retiringModels: readonly Readonly<{ modelId: string; channelId: string; state: string; date: string | null }>[] | null;
  /** M2: catalog models no tier/role row names (every role refuses them until a person assigns one); null or absent when not read. */
  readonly pendingRoleModels?: readonly Readonly<{ modelId: string; channelId: string }>[] | null;
  /** S3-3: each subscription Brain connection of the scope (from its profile and last preflight record; no spawn): login kind, plan, directory,
   * channel state and consent; `state: unknown` when no check ran yet. Absent or null when not read. */
  readonly siwcConnections?: readonly import('#domain/index.js').SubscriptionConnectionInspection[] | null;
  readonly modelConnections?: readonly Readonly<{ profile: string; tools: 'available' | 'none' | 'unknown'; stale: boolean }>[] | null;
  readonly showLocalHeadlessPaths?: boolean;
  readonly headlessLogins?: readonly Readonly<{ state: 'open' | 'closed' | 'unknown'; authMethod: string | null; subscriptionType: string | null; configDir: string;
    /** s3c: the Brain's own login dir (true), another one sealed before (false: the doctor suggests the move), or not read. */
    diagnostic?: { localize?: ((locale: Locale) => { message: string }) | undefined }; egressUnreadable?: boolean;
    cliUpdated?: Readonly<{ cli: string; from: string; to: string }> | null;
    owned?: boolean; connection?: string; profileId?: string; governedUse?: 'outside-installation'; consent: readonly string[]; isolation?: Readonly<{ launcher: string; version: string }> | 'unavailable' | null;
    /** f5: the realm gateway's cumulative refusals (host names most refused first, `other` without a valid name); null: none recorded. */
    egress?: Readonly<{ refused: number; hosts: readonly string[]; other: number }> | null }>[] | null;
  /** The task kinds the turned-on job delivery permit reaches; null: off or not read. */
  readonly permitCoverage?: import('#engine/index.js').PermitCoverage | null;
  /** `missing`: the admission names a pool whose ledger row does not exist yet (`deckent init pool` provisions it). */
  readonly poolStatus: 'ready' | 'drift' | 'unavailable' | 'unconfigured' | 'missing'; /** Unavailable because a record in the ledger is damaged. */ readonly poolDamaged?: boolean;
  readonly poolHeld?: boolean | undefined;
  readonly poolHasRoom?: boolean | undefined;
  /** A4: approvals waiting for the person in this scope (monitor), so a full pool held by them names /approvals, not a pool wait. */
  readonly approvalsWaiting?: number | undefined;
  /** The scope's active worker models (`channel/model`), the /setup coding card's reading; null when the catalog was not read. */
  readonly workerModels?: readonly string[] | null | undefined;
  readonly firstWorkerImage?: 'configured' | 'kind' | 'unmeasured' | null;
  /** I-S7: whether an execution section (worker image) and an admission registry are configured; absent → the pool status alone decides. */
  /** `connection` (R8b): execution is configured without Docker, so work runs on a connected subscription. */
  readonly firstJob?: Readonly<{ execution: boolean; registry: boolean; connection?: boolean }> | null;
  readonly toolchainUpdateEnabled: boolean;
  /** Owner 114: the toolchain pins whose kind runs its image (the refresh's own view); absent or null when not read. */
  readonly toolchainImagePins?: readonly Readonly<{ provider: string; cliVersion: string }>[] | null;
  /** PRE-34: the configured worker image (evidence when the refresh marker names no version); null when no execution section sets one. */
  readonly imageId?: string | null;
  /** BR1 1c: whether the daemon has the configured image (read-only `image inspect`); null when not checked (no image, Docker not ready). */
  readonly workerImage?: 'present' | 'missing' | 'unknown' | null;
  /** PRE-34: the execution environment as `deckent init` decides it (same detection and setup decision; read-only); null when it could not be asked. */
  readonly executionEnvironment?: ExecutionEnvironmentDoctorView | null;
  /** S6R-6: lost-worker recovery modes and the owner's standing continuation grant in this scope; null or absent when not read. */
  readonly recoveryMode?: RecoveryModeState | null;
  /** alpha.56 G4: the scope's rollout view when recovery is not off (null: not read). */
  readonly recoveryRollout?: RecoveryRolloutView | null;
  /** PRE-8 v2: keys this project's profiles use that cannot be read here (no grant, not declared, not stored); names only, never a value. */
  readonly secretUse?: readonly DoctorSecretUse[] | null;
  /** BeUser D-05: this install's Runs parked after a failure, with the typed failure code (monitor snapshot); null or absent when not read. */
  readonly progressionRuns?: { run: Pick<import('#engine/index.js').RunView, 'runId' | 'scopeId' | 'revision'> & Partial<Pick<import('#engine/index.js').RunView, 'state' | 'cancellationRequested'>>; progression?: import('#engine/index.js').RunProgressionDiagnostic }[] | null;
  /** Open Runs whose own record could not be read, with the typed code; the other Runs' rows stay. */
  readonly unreadableRuns?: readonly Readonly<{ runId: string; code: string }>[];
  readonly stuckRuns?: readonly (DoctorRun & Readonly<{ code: string; unknownAttempt?: boolean }>)[] | null;
  /** F-R1: the chat model's tool surface (`deckent terminal status`); null: no chat model or unreadable. */ readonly chatTools?: 'available' | 'none' | 'unknown' | 'unverified' | null;
  /** F7-5 (NF-7): with `unverified` only because the last verification passed its age, when it was recorded (each turn still checks again). */ readonly chatToolsVerifiedAtMs?: number;
  /** Law 5: Runs whose tasks hold a pool slot, named when the first worker waits for one. */ readonly slotHolders?: readonly string[] | null;
  /** 246a: Runs whose attempt slot the person's cancel freed on a machine proof; the outcome stays unknown. */ readonly releasedRuns?: readonly DoctorRun[] | null;
  /** BeUser S-11: where data can leave this machine, read from configuration (hosts and names only, never a path, key or value). */
  readonly egress?: DoctorEgress | null;
}
type DoctorEgress = Readonly<{ models: readonly Readonly<{ name: string; host: string | null; local: boolean }>[]; fetch: Readonly<{ mode: string; hosts: readonly string[] }>;
  toolchainCheck: string | null; mcp: readonly Readonly<{ name: string; host: string | null; realm: string | null }>[] | null }>;
type DoctorSecretUse = Readonly<{ kind: 'grant-required' | 'undeclared-project-key' | 'declared-missing' | 'not-stored'; name: string; /** KER-17: MCP servers naming it */ servers?: string }>;
/** The setup family's decision for the execution environment: its state and its reason (a `setup.execution.*` key and parameters). */
export type ExecutionEnvironmentDoctorView = Readonly<{ state: string; reason: Readonly<{ code: string; params: Readonly<Record<string, string | number>> }> }>;

const ENCRYPTED_STORE = 'core.secret-store.encrypted-file@1';
/** Core secret store backends in plain words; another backend shows its id. */
function secretBackendWord(backend: string, l: Locale): string {
  if (backend === ENCRYPTED_STORE) return t('doctor.check.secretStore.backend.encryptedFile', {}, l);
  if (backend === 'core.secret-store.file@1') return t('doctor.check.secretStore.backend.file', {}, l);
  return backend === 'core.secret-store.env@1' ? t('doctor.check.secretStore.backend.env', {}, l) : backend;
}
const row = (group: DoctorGroup, id: string, state: DoctorCheckState, text: string, next?: string, fix?: string): DoctorCheck =>
  Object.freeze({ group, id, state, text, ...(next ? { next } : {}), ...(fix ? { fix } : {}) });
const scoped = (command: string, facts: DoctorCheckFacts) => facts.scopeId ? `${command} --scope ${shellWord(facts.scopeId)}` : command;
const gigabytes = (mb: number) => (Math.round(mb / 102.4) / 10).toString();

function setupChecks(r: DoctorRenderInput, f: DoctorCheckFacts, l: Locale): DoctorCheck[] {
  const rows: DoctorCheck[] = [];
  const node = r.node;
  if (node) rows.push(node.status === 'supported' ? row('setup', 'setup.node', 'ok', t('doctor.check.node.ok', { version: node.version, floor: node.floor ?? '-' }, l))
    : node.status === 'unsupported' ? row('setup', 'setup.node', 'error', t('doctor.check.node.old', { version: node.version, floor: node.floor ?? '-' }, l), t('doctor.check.node.next', { floor: node.floor ?? '-' }, l))
      : row('setup', 'setup.node', 'untested', t('doctor.check.node.unknown', { version: node.version }, l)));
  rows.push(row('setup', 'setup.host', 'ok', t('doctor.check.host', { platform: r.platform, cpu: r.host.cpuCores, memory: gigabytes(r.host.totalMemMB), workers: r.host.recommendedMaxWorkers }, l)));
  const healable = r.startability?.status === 'ready' ? r.startability.checks.find(check => check.code === 'DOCTOR_SOCKET_HEALABLE') : undefined;
  if (healable) rows.push(row('setup', 'setup.startability', 'warning', healable.message, 'deckent runtime serve'));
  else if (r.startability) rows.push(r.startability.status === 'ready' ? row('setup', 'setup.startability', 'ok', t('doctor.check.startability.ok', {}, l))
    : row('setup', 'setup.startability', 'error', t('doctor.check.startability.blocked', { reason: r.startability.checks[0]?.message ?? '-' }, l), 'deckent doctor --verbose'));
  if (r.serviceConfig === 'stale') rows.push(r.imageBuilding ? row('setup', 'setup.service', 'warning', t('doctor.check.service.staleBuilding', {}, l), '/setup') // D-01: never prescribe a restart that stops the build
    : row('setup', 'setup.service', 'warning', t('doctor.check.service.stale', {}, l), 'deckent runtime restart'));
  else if (r.serviceConfig === 'current') rows.push(row('setup', 'setup.service', 'ok', t('doctor.check.service.current', {}, l)));
  else if (r.serviceConfig === 'stopped') rows.push(row('setup', 'setup.service', 'ok', t('doctor.check.service.stopped', {}, l)));
  else if (r.serviceConfig === 'unknown') rows.push(row('setup', 'setup.service', 'untested', t('doctor.check.service.unknown', {}, l)));
  if (f.identityProfile) rows.push(f.identityProfile.state === 'selected' ? row('setup', 'setup.identity', 'ok', t('doctor.check.identity.ok', { profile: profileName(f.identityProfile.id, l) }, l))
    : row('setup', 'setup.identity', 'warning', t('doctor.check.identity.missing', {}, l), 'deckent config'));
  const admin = r.policyAdministration;
  if (admin) rows.push(admin.recoveryRequired ? row('setup', 'setup.policy', 'error', t('doctor.check.policy.recovery', {}, l), scoped('deckent policy status', f))
    : admin.bootstrapRequired ? row('setup', 'setup.policy', 'warning', t('doctor.check.policy.bootstrap', {}, l), 'deckent init')
      : row('setup', 'setup.policy', 'ok', t('doctor.check.policy.ok', { count: admin.usableAdminCount }, l)));
  else if (admin === null) rows.push(row('setup', 'setup.policy', 'untested', t('doctor.check.policy.unavailable', {}, l)));
  const binding = r.installationBinding;
  if (binding) rows.push(binding.capability === 'source-invalid' ? row('setup', 'setup.binding', 'error', t('doctor.check.binding.invalid', {}, l), 'deckent config get installation')
    : binding.required && binding.strength !== 'machine' ? row('setup', 'setup.binding', 'error', t('doctor.check.binding.required', {}, l), 'deckent config get installation')
      : binding.capability === 'unsupported' ? row('setup', 'setup.binding', 'untested', t('doctor.check.binding.unsupported', { platform: r.platform }, l))
        : row('setup', 'setup.binding', 'ok', binding.strength === 'weak' ? t('doctor.check.binding.weak', {}, l) : t('doctor.check.binding.machine', {}, l)));
  if (binding?.auditMissing || binding?.auditIncomplete) rows.push(row('setup', 'setup.rebindAudit', 'warning',
    binding.auditMissing ? t('doctor.installationBinding.auditMissing', {}, l) : t('cli.identity.auditIncomplete', {}, l)));
  if (binding?.filesystemIdentity) rows.push(row('setup', 'setup.filesystemIdentity', binding.filesystemIdentity.status === 'available' ? 'ok' : 'untested', filesystemIdentityText(binding.filesystemIdentity, l)));
  if (r.recoveryFiles?.leftovers.length) rows.push(row('setup', 'setup.recovery', 'warning', t('doctor.check.recovery', { count: r.recoveryFiles.leftovers.length }, l), 'deckent doctor --verbose'));
  return rows;
}

/** The ChatGPT sign-in custody row (security.siwcCustody): one source for `deckent doctor` and the terminal's /doctor (B2). An open root
 * folder is named once, by the secrets-root row. */
export function personalCustodyCheck(store: NonNullable<DoctorRenderInput['secretStore']>, l: Locale): DoctorCheck | null {
  const custody = store.personalCustody, backend = secretBackendWord(store.backend, l);
  const open = store.globalRoot && (parseInt(store.globalRoot.mode, 8) & 0o077) ? store.globalRoot : null;
  if (store.code === 'SECRET_STORE_TRUST_REQUIRED') return row('security', 'security.siwcCustody', 'error',
    ErrorRegistry.createError(store.code, { locale: l, params: { path: store.globalRoot?.path ?? '-', reason: store.reason ?? '', scope: store.scope ?? '', installation: store.installation ?? '' } }).message);
  if (custody?.status === 'ready') return row('security', 'security.siwcCustody', 'ok', t('siwc.doctor.custodyReady', {}, l));
  if (custody?.status === 'store') return row('security', 'security.siwcCustody', 'warning', t('siwc.doctor.custodyStore', { backend }, l), `deckent secret store --to ${shellWord(ENCRYPTED_STORE)}`);
  if (custody?.status === 'untested') return row('security', 'security.siwcCustody', 'untested', t('siwc.doctor.custodyUntested', { reason: custody.reason ?? '-' }, l));
  if (custody?.status !== 'refused' || open && custody.folder === 'root') return null;
  return row('security', 'security.siwcCustody', 'warning',
    ErrorRegistry.createError('SIWC_STORE_NOT_PERSONAL', { params: Object.fromEntries(Object.entries({ reason: custody.reason, path: custody.path, mode: custody.mode, folder: custody.folder })
      .filter((entry): entry is [string, string] => typeof entry[1] === 'string')) }).localize?.(l).message ?? custody.reason ?? '',
    custody.folder === 'root' && custody.path ? `chmod 700 ${shellWord(custody.path)}` : t('doctor.check.custody.next', {}, l));
}
function securityChecks(r: DoctorRenderInput, f: DoctorCheckFacts, l: Locale): DoctorCheck[] {
  const rows: DoctorCheck[] = [], fix = (check: string) => registry.fixes.find(entry => entry.checks.includes(check))?.id;
  for (const diagnostic of describeDiagnostics(f.catalogDiagnostics ?? [], l).filter(item => item.code === 'catalog-aggregator-unsigned')) rows.push(row('security', 'security.catalogSigner', 'warning', diagnostic.text, diagnostic.action));
  // HAF-37 (F4): an unreadable catalog monitor is "not tested", never a silent absence of the signer row.
  if (f.catalogDiagnostics === null) rows.push(row('security', 'security.catalogSigner', 'untested', t('agentstats.signer.unavailable', {}, l)));
  const audit = r.auditIntegrity;
  if (audit) rows.push(audit.status === 'match' ? row('security', 'security.audit', 'ok', t('doctor.check.audit.ok', {}, l))
    // A fresh scope cannot prove integrity yet, but has no checkpoint failure that blocks installation.
    : audit.status === 'unknown' && audit.reason === 'no-checkpoint-yet' ? { ...row('security', 'security.audit', 'untested', t('doctor.check.audit.noCheckpoint', {}, l), t('doctor.check.audit.firstCheckpoint.next', { verify: scoped('deckent audit verify', f) }, l)), needsAttention: true }
    : row('security', 'security.audit', 'error', t('doctor.check.audit.problem', { status: renderAuditStatus(audit.status, l), reason: renderAuditReason(audit.reason, l) }, l), scoped('deckent audit verify', f), fix('security.audit')));
  const directory = r.recoveryFiles?.installationDirectory;
  if (directory) rows.push((parseInt(directory.mode, 8) & 0o077)
    ? row('security', 'security.directory', 'warning', t('doctor.check.directory.open', { mode: directory.mode }, l), `chmod 700 ${shellWord(directory.path)}`, fix('security.directory'))
    : row('security', 'security.directory', 'ok', t('doctor.check.directory.private', {}, l)));
  const store = r.secretStore;
  if (store) {
    const backend = secretBackendWord(store.backend, l);
    rows.push(store.status === 'ready' ? row('security', 'security.secrets', 'ok', t('doctor.check.secretStore.ok', { backend }, l))
      : row('security', 'security.secrets', 'error', t('doctor.check.secretStore.problem', { backend, code: store.code ?? store.status }, l), 'deckent secret store'));
    // A person allowed it, so it is no fault to repair; the row keeps the weaker check visible.
    if (store.weakDisk) rows.push(row('security', 'security.secretsDisk', 'untested', t('doctor.secretStore.weakDisk', {}, l)));
    const missing = Object.values(store.envGuard ?? {}).some(guard => guard.code || guard.names.length);
    if (missing || store.leftover?.entries || store.leftover?.unverified?.length) rows.push(row('security', 'security.secretsLeftover', 'warning', t('doctor.check.secretStore.leftover', {}, l), 'deckent secret store'));
    // E01 (ssh-style): an open installation secret folder is named with its mode and the exact fix; Deckent never changes it.
    const open = store.globalRoot && (parseInt(store.globalRoot.mode, 8) & 0o077) ? store.globalRoot : null;
    if (open) rows.push(row('security', 'security.secretsRoot', 'warning', t('doctor.secretStore.globalRootUnsafe', { path: open.path, mode: open.mode }, l), `chmod 700 ${shellWord(open.path)}`));
    const custody = personalCustodyCheck(store, l);
    if (custody) rows.push(custody);
  }
  // PRE-8 v2: one row per key a profile uses that this project cannot read now, with the exact next command (names only).
  for (const use of f.secretUse ?? []) {
    const params = { name: use.name, servers: use.servers ?? '' };
    rows.push(use.kind === 'grant-required' ? row('security', 'security.secretUse', 'warning', (use.servers ? t('doctor.check.secretUse.grantMcp', params, l) : t('doctor.check.secretUse.grant', params, l)), scoped(`deckent secret grant ${shellWord(use.name)}`, f))
      : use.kind === 'undeclared-project-key' ? row('security', 'security.secretUse', 'warning', t('doctor.check.secretUse.undeclared', params, l), t('doctor.check.secretUse.undeclared.next', params, l))
      : use.kind === 'declared-missing' ? row('security', 'security.secretUse', 'warning', t('doctor.check.secretUse.declaredMissing', params, l), scoped(`deckent secret set ${shellWord(use.name)} --project`, f))
      : row('security', 'security.secretUse', 'warning', t('doctor.check.secretUse.notStored', params, l), scoped(`deckent secret set ${shellWord(use.name)} --main`, f)));
  }
  if (f.backupPassphraseStored) rows.push(row('security', 'security.backupPassphrase', 'warning', t('doctor.check.backupPassphrase', {}, l), t('doctor.check.backupPassphrase.next', {}, l)));
  const self = r.shellRealm?.selfTest;
  if (self && self.status !== 'not-run') rows.push(self.status === 'ok' ? row('security', 'security.sandbox', 'ok', t('doctor.check.sandbox.ok', {}, l))
    : row('security', 'security.sandbox', 'error', t('doctor.check.sandbox.failed', {}, l), 'deckent doctor --verbose'));
  else if (r.shellRealm) rows.push(r.shellRealm.selected === 'host' ? row('security', 'security.sandbox', 'warning', t('doctor.check.sandbox.host', {}, l), 'deckent doctor --verbose')
    : row('security', 'security.sandbox', 'untested', t('doctor.check.sandbox.notRun', {}, l)));
  return rows;
}

function workerKindCheck(kind: import('#engine/index.js').WorkerKindAvailability, l: Locale): DoctorCheck {
  // Owner 114: the true reason wins over the image; a prepared profile has no rebind and its removal is not decided, so no step is invented.
  if (kind.notRunnable) return row('work', 'work.kind', 'warning', t('worker.kind.docker-login-closed', { kind: kind.kind }, l), kind.rebind ? t('worker.kind.rebind', { kind: kind.kind }, l) : undefined);
  return row('work', 'work.kind', 'warning', kind.reason === 'image-missing'
    ? t('worker.kind.image-missing', { kind: kind.kind }, l) : t('worker.kind.image-unverified', { kind: kind.kind }, l),
  kind.rebind ? t('worker.kind.rebind', { kind: kind.kind }, l) : t('worker.kind.restore', { kind: kind.kind }, l));
}

/** With only a recorded version the line says how to check the installed one; the person may have updated it already. */
const cliGapText = ({ check, ...gap }: NonNullable<import('#domain/index.js').WorkerReadiness['cliGap']>, l: Locale) =>
  check ? t('setup.work.cliGapUnchecked', { ...gap, check }, l) : t('setup.work.cliGap', gap, l);
function workChecks(r: DoctorRenderInput, f: DoctorCheckFacts, l: Locale): DoctorCheck[] {
  const rows: DoctorCheck[] = [];
  for (const kind of f.workerKinds ?? []) if (kind.reason || kind.notRunnable) rows.push(workerKindCheck(kind, l));
  for (const entry of f.permitCoverage ? permitCoverageRows(f.permitCoverage, l) : []) rows.push(row('work', `work.permit.${entry.id}`, entry.id === 'target' || entry.id === 'unbound' ? 'warning' : 'ok', entry.text, entry.next));
  if (f.budgetPeriodText) rows.push(row('work', 'work.budgetPeriod', f.providerSpending?.checkpoint ? 'ok' : 'warning', f.budgetPeriodText, f.providerSpending?.checkpoint ? undefined : scoped('deckent models create-budget --usd <amount>', f)));
  const first = firstJobSteps(firstJobStages({ execution: f.firstJob?.execution ?? true, registry: f.firstJob?.registry ?? f.poolStatus !== 'unconfigured', pool: false }, f.scopeId))[0];
  rows.push(f.poolStatus === 'unconfigured' && f.codingRepository && f.codingRepository.state !== 'done' ? row('work', 'work.pool', f.codingRepository.state === 'skipped' ? 'ok' : 'untested', messageText(f.codingRepository.reason.code, l, f.codingRepository.reason.params) ?? f.codingRepository.reason.code)
    : f.poolStatus === 'ready' && f.workerReadiness?.cliGap ? { ...row('work', 'work.pool', 'warning', cliGapText(f.workerReadiness.cliGap, l)), ...(!f.workerReadiness.ready && { needsAttention: true as const }) }
    : f.poolStatus === 'ready' && f.workerReadiness?.ready === false ? { ...row('work', 'work.pool', 'warning', workerReadinessText(f.workerReadiness.code, l, f.workerReadiness.cli[0]), workerReadinessNext(f.workerReadiness, l)), needsAttention: true }
    : f.poolStatus === 'ready' && f.workerReadiness === null ? { ...row('work', 'work.pool', 'untested', t('setup.work.workerUnknown', {}, l), 'deckent doctor'), needsAttention: true }
    : f.poolStatus === 'ready' ? row('work', 'work.pool', 'ok', t('doctor.check.pool.ok', {}, l))
    : (f.poolStatus === 'unconfigured' || f.poolStatus === 'missing') && first ? row('work', 'work.pool', 'warning',
      f.poolStatus === 'missing' ? t('doctor.check.pool.missing', {}, l) : t('doctor.check.pool.unconfigured', {}, l), onboardingNext(firstJobTitle(first, l), l))
      : row('work', 'work.pool', 'error', f.poolStatus === 'drift' ? t('doctor.check.pool.drift', {}, l) : f.poolDamaged ? t('doctor.check.pool.damaged', {}, l) : t('doctor.check.pool.unavailable', {}, l),
      // `pool status` counts the same records and refuses. The damaged Run has its own row; the pool's row names none, since its reader may not be allowed to see that Run.
      f.poolDamaged && f.poolStatus === 'unavailable' ? f.unreadableRuns?.length ? scoped('deckent run list', f) : 'deckent backup' : scoped('deckent pool status', f)));
  // BeUser D-05: a Run the crash-loop breaker or the bounded failure path parked waits for the person; DISPATCH_PREPARATION_ABORTED means the
  // runtime service stopped repeatedly while starting its work. Each names the inspect step; resume follows once the cause is fixed.
  const about = (check: DoctorCheck, { runId, scopeId }: { runId: string; scopeId?: string | undefined }): DoctorCheck => ({ ...check, run: { runId, ...(scopeId === undefined ? {} : { scopeId }) } });
  for (const { runId, scopeId, code, unknownAttempt } of f.stuckRuns ?? []) {
    const run = runId, diagnosis = readFailureReasonText(code, l);
    // 246a: an attempt whose outcome is unknown keeps the pool slot until the person's cancel proves its worker ended; the row names that step.
    if (unknownAttempt) { rows.push(about(row('work', 'work.stuckRun', 'warning', t('doctor.check.run.unknownAttempt', { run, code }, l), `${scoped('deckent run cancel', f)} --id ${shellWord(run)}`), { runId, scopeId })); continue; }
    const text = code === 'DISPATCH_PREPARATION_ABORTED' ? t('doctor.check.run.crashLoop', { run, code }, l)
      : t('doctor.check.run.parked', { run, code }, l) + (diagnosis ? ' ' + diagnosis : '');
    rows.push(about(row('work', 'work.stuckRun', 'warning', text, scoped(`deckent run inspect --id ${shellWord(run)}`, f)), { runId, scopeId }));
  }
  // F-R1: doctor does not say all is well while the chat cannot verify its tools: the chat tool surface is its own row.
  if (f.chatTools === 'available') rows.push(row('tools', 'tools.chat', 'ok', t('doctor.check.chatTools.verified', {}, l)));
  else if (f.chatTools === 'unverified' && f.chatToolsVerifiedAtMs !== undefined) rows.push(row('tools', 'tools.chat', 'ok', t('doctor.check.chatTools.earlier', { time: clockText(f.chatToolsVerifiedAtMs) }, l)));
  else if (f.chatTools === 'unverified') rows.push(row('tools', 'tools.chat', 'untested', t('doctor.check.chatTools.unverified', {}, l), 'deckent'));
  else if (f.chatTools === 'none') rows.push(row('tools', 'tools.chat', 'warning', t('doctor.check.chatTools.none', {}, l), '/do in deckent'));
  for (const { runId, scopeId } of f.releasedRuns ?? []) rows.push(about(row('work', 'work.stuckRun', 'warning', t('doctor.check.run.releasedUnknown', { run: runId }, l), `${scoped('deckent run inspect', f)} --id ${shellWord(runId)}`), { runId, scopeId }));
  if (f.progressionRuns === null) rows.push(row('work', 'work.progression', 'untested', t('run.progression.unknown', {}, l), 'deckent run list'));
  const unreadable = f.unreadableRuns ?? [];
  for (const code of new Set(unreadable.map(item => item.code))) {
    const runs = unreadable.filter(item => item.code === code);
    const damaged = row('work', 'work.unreadableRun', 'warning', t('doctor.check.run.unreadable', { runs: runs.map(item => terminalSafeText(item.runId)).join(', '), code: terminalSafeText(code) }, l),
      scoped(`deckent run inspect --id ${shellWord(runs[0]!.runId)}`, f));
    rows.push(runs.length === 1 ? about(damaged, { runId: runs[0]!.runId, scopeId: f.scopeId ?? undefined }) : damaged);
  }
  for (const entry of f.progressionRuns ?? []) {
    const diagnostic = readRunProgressionDiagnostic(entry.run, entry.progression);
    const lines = runProgressionLines(entry.run, entry.progression, l); // a stale diagnosis stays "unknown"; none given is no row
    if (lines.length) rows.push(about(row('work', 'work.progression', !diagnostic || diagnostic.state === 'unknown' ? 'untested' : diagnostic.state === 'eligible' ? 'ok' : 'warning',
      lines.join(' ')), entry.run));
  }
  const image = r.imageRefresh;
  // Owner 114: a failed refresh names its code, offers no step (`toolchains update` re-pins nothing, a restart is not known to rerun it) and is not "ready".
  if (image && image.status !== 'unknown') rows.push(image.status === 'failed'
    ? { ...row('work', 'work.image', 'warning', t('doctor.check.image.failed', { reason: terminalSafeText(image.reason ?? '-') }, l)), needsAttention: true }
    : row('work', 'work.image', 'ok', image.status === 'updating' ? t('doctor.check.image.updating', {}, l)
      : image.imageVersion || shortImageId(f.imageId) ? t('doctor.check.image.current', { version: image.imageVersion ?? shortImageId(f.imageId)! }, l) : t('doctor.check.image.currentUnnamed', {}, l)));
  rows.push(executionRow(f, l));
  const worker = f.workerImage && f.imageId ? { image: shortImageId(f.imageId) ?? '-' } : null;
  if (worker) rows.push(f.workerImage === 'present' ? row('work', 'work.workerImage', 'ok', t('doctor.check.workerImage.ok', worker, l))
    : f.workerImage === 'missing' ? row('work', 'work.workerImage', 'error', t('doctor.check.workerImage.missing', worker, l), onboardingNext(t('setup.execution.workerTitle', {}, l), l))
      : row('work', 'work.workerImage', 'untested', t('doctor.check.workerImage.unknown', worker, l)));
  for (const finding of r.modelInvocationDelivery ?? []) rows.push(row('work', 'work.delivery', 'warning', t('doctor.check.delivery', { profile: finding.profileId, model: finding.reference.modelId }, l),
    finding.surface === 'mcp' ? 'deckent config set mcp.responseMaxBytes' : 'deckent config set service.responseMaxBytes'));
  if (f.retiringModels === null) rows.push(row('work', 'work.models', 'untested', t('doctor.check.models.unknown', {}, l)));
  else if (!f.retiringModels.length) rows.push(row('work', 'work.models', 'ok', t('doctor.check.models.ok', {}, l)));
  else for (const model of f.retiringModels) rows.push(row('work', 'work.models', 'warning', t('doctor.check.models.retiring', { model: model.modelId, channel: model.channelId, state: model.state === 'retired' ? t('doctor.check.models.state.retired', {}, l) : t('doctor.check.models.state.deprecated', {}, l), date: model.date ?? '-' }, l),
    scoped('deckent models', f)));
  // M2: a new catalog model fails closed until a person gives it a tier and roles; shown up to the registry bound, then counted.
  const pending = f.pendingRoleModels ?? [], shown = pending.slice(0, registry.pendingRoleRowsShown);
  for (const model of shown) rows.push(row('work', 'work.modelRoles', 'warning', t('doctor.check.roles.pending', { model: terminalSafeText(model.modelId), channel: terminalSafeText(model.channelId) }, l),
    scoped(`deckent models roles set --channel ${shellWord(model.channelId)} --model ${shellWord(model.modelId)} --tier <tier> --roles <roles>`, f)));
  if (pending.length > shown.length) rows.push(row('work', 'work.modelRoles', 'warning', t('doctor.check.roles.more', { count: pending.length - shown.length }, l), scoped('deckent models roles', f)));
  const attached = f.attachmentFolders, mismatched = attached ? mismatchedAttachments(attached.record, attached.projectRoot, attached.observations) : [];
  if (mismatched.length) rows.push(row('work', 'work.attachments', 'warning', t('doctor.check.attachments.mismatch', { count: mismatched.length }, l),
    mismatched.map(({ attachment }) => t('doctor.check.attachments.next', {
      path: terminalSafeText(attachment.location.canonicalRoot).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' '), scope: attachment.scopeId,
    }, l)).join('\n')));
  const plugins = f.nativePlugins;
  if (plugins === null) rows.push(row('work', 'work.nativePlugins', 'untested', t('doctor.check.plugins.unavailable', {}, l)));
  else if (plugins) {
    const shown = plugins.names.slice(0, registry.nativePluginRowsShown);
    const singleLine = (value: string) => terminalSafeText(value).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '');
    for (const item of shown) rows.push(row('work', 'work.nativePlugins', 'ok', t('doctor.check.plugins.name', { name: singleLine(item.name), version: singleLine(item.cliVersion ?? '?') }, l)));
    const more = BigInt(plugins.names.length - shown.length) + BigInt(plugins.omitted);
    if (more > 0n) rows.push(row('work', 'work.nativePlugins', 'ok', t('doctor.check.plugins.more', { count: more.toString() }, l)));
    if (plugins.hiddenCalls) rows.push(row('work', 'work.nativePlugins', 'ok', t('doctor.check.plugins.count', { count: plugins.hiddenCalls }, l)));
    if (!plugins.complete) rows.push(row('work', 'work.nativePlugins', 'untested', t('doctor.check.plugins.incomplete', {}, l)));
    else if (!plugins.calls) rows.push(row('work', 'work.nativePlugins', 'ok', t('doctor.check.plugins.none', {}, l)));
  }
  // S3-3 doctor line "Brain girişi: hesap türü, dizin": which login the subscription Brain uses and whether its channel is open.
  for (const connection of f.siwcConnections ?? []) {
    const state = connection.code ? ErrorRegistry.get(connection.code, l, { reason: connection.reason ?? '' })?.message ?? connection.code
      : connection.planUse ? t('siwc.status.usingPlan', {}, l) : t('siwc.doctor.disabled', {}, l);
    const custodyUnverified = connection.code === 'SIWC_STORE_NOT_PERSONAL'
      && (!connection.reason || connection.reason === 'binding-changed' || connection.reason === 'unbound-store');
    rows.push(row('work', 'work.chatgptConnection', connection.planUse ? 'ok' : 'warning',
      t('siwc.doctor.connection', { model: terminalSafeText(connection.reference.modelId), state }, l),
      custodyUnverified ? undefined : scoped(`deckent models connect --connection ${shellWord(connection.connection)}`, f)));
  }
  for (const connection of f.modelConnections ?? []) if (connection.stale || connection.tools !== 'available') rows.push(row('work', 'work.modelConnection', 'warning',
    `${terminalSafeText(connection.profile)} · ${connection.stale ? ErrorRegistry.get('MODEL_INVOCATION_PROFILE_CONFLICT', l)?.message : connection.tools === 'none' ? t('terminal.admin.model.toolsUnsupported', {}, l) : t('terminal.admin.model.toolsUnknown', {}, l)}`, scoped('deckent models connect', f)));
  for (const login of f.headlessLogins ?? []) {
    if (login.cliUpdated) rows.push(row('work', 'work.cliUpdated', 'ok', setupReasonText('doctor.headless.updated', { cli: terminalSafeText(login.cliUpdated.cli), from: terminalSafeText(login.cliUpdated.from), to: terminalSafeText(login.cliUpdated.to) }, l)));
    const dir = terminalSafeText(login.configDir), consent = login.consent.length ? login.consent.join(', ') : t('doctor.headless.none', {}, l);
    // S3-5: the realm the last passing check ran in, or that the realm itself closed the channel.
    const isolated = !login.isolation ? '' : login.isolation === 'unavailable' ? t('doctor.headless.isolationUnavailable', {}, l)
      : t('doctor.headless.isolated', { version: terminalSafeText(login.isolation.version), launcher: terminalSafeText(login.isolation.launcher) }, l);
    // f5: what the isolated CLI tried to reach outside the provider allowlist (counts and host names only).
    const shownHosts = login.egress?.hosts.slice(0, registry.headlessRefusedHostsShown).map(host => terminalSafeText(host)) ?? [];
    const refused = !login.egress ? '' : t('doctor.headless.egressRefused', { count: login.egress.refused, hosts: shownHosts.length ? shownHosts.join(', ') : '-',
      more: login.egress.hosts.length > shownHosts.length ? t('doctor.headless.egressMore', { count: login.egress.hosts.length - shownHosts.length }, l) : '' }, l);
    const own = login.owned === true ? t('doctor.headless.owned', {}, l) : login.owned === false && login.governedUse ? ''
      : login.state === 'open' && login.owned === false ? t('doctor.headless.notOwned', {}, l)
      : login.owned === false ? t('doctor.headless.externalDirectory', {}, l) : '';
    const limit = login.governedUse ? headlessGovernedUseText(l, login.connection) : null;
    const signIn = login.connection && login.diagnostic instanceof DeckentError && login.diagnostic.code === 'HEADLESS_LOGIN_REQUIRED'
      ? `deckent models login --connection ${shellWord(login.connection)}` : undefined;
    const next = limit && login.connection ? limit.next : signIn;
    const diagnosis = login.diagnostic?.localize?.(l).message;
    const pathDetail = f.showLocalHeadlessPaths ? ErrorRegistry.localHeadlessPathDetail(login.diagnostic, l) : undefined;
    const detail = (limit ? ` · ${limit.text}` : '') + (diagnosis ? ' ' + diagnosis : '') + (pathDetail ? '\n' + pathDetail : '');
    const gateway = login.egressUnreadable ? ' ' + t('doctor.headless.egressUnreadable', {}, l) : '';
    rows.push(login.state === 'unknown' ? row('work', 'work.brainLogin', limit ? 'warning' : 'untested', t('doctor.headless.loginUnknown', { dir }, l) + own + detail + gateway, next)
      : row('work', 'work.brainLogin', login.state === 'open' && !limit ? 'ok' : 'warning', t('doctor.headless.login', { method: terminalSafeText(login.authMethod ?? '-'),
        plan: login.subscriptionType ? ` (${terminalSafeText(login.subscriptionType)})` : '', dir, state: login.state === 'open' ? t('doctor.headless.open', {}, l) : t('doctor.headless.closed', {}, l), consent }, l) + own + isolated + refused + detail + gateway,
      next));
  }
  // S6R-6: lost-worker recovery — the protected modes and the owner's standing grant; live without the grant sends every case to a person.
  const recovery = f.recoveryMode;
  if (recovery) {
    // alpha.56 G4: the exit progress in one line (blind counts) and the next step: the person's review first, else the recovery policy card (F-e).
    const view = f.recoveryRollout, text = [...recoveryStateLines(recovery, l), ...(view ? [recoveryRolloutSummary({ rulesMet: view.rules.filter(rule => rule.met).length,
      rules: view.rules.length, decided: view.decisions.decided, agreements: view.decisions.agreements, waiting: view.decisions.waiting, complete: view.complete }, l)] : [])].join(' ');
    const next = view && view.decisions.waiting > 0 ? scoped('deckent recovery review', f) : scoped('deckent policy recovery', f);
    rows.push(recovery.recovery !== 'live' || recovery.continuation === 'automatic' ? row('work', 'work.recovery', 'ok', text, view?.decisions.waiting ? next : undefined)
      : recovery.continuation === 'unknown' ? row('work', 'work.recovery', 'untested', text) : row('work', 'work.recovery', 'warning', text, next));
  }
  return rows;
}

/** The setup family's reason in the catalogs' words (the same `setup.execution.*` text `deckent init` shows); an unknown key stays visible as itself. */
function setupReasonText(key: string, params: Readonly<Record<string, string | number>>, l: Locale): string {
  return messageText(key, l, Object.fromEntries(Object.entries(params).map(([name, value]) => [name, terminalSafeText(String(value))]))) ?? key;
}
/** PRE-34: Docker (the execution environment) through the same detection and decision `deckent init` uses: ready is ok; not reachable is an
 * error when work is configured to run in it, else a warning; no answer in time is "not tested". The reason text is the setup's own. */
function executionRow(f: DoctorCheckFacts, l: Locale): DoctorCheck {
  if (f.firstJob?.connection) return row('work', 'work.docker', 'ok', t('doctor.check.docker.notNeeded', {}, l));
  const view = f.executionEnvironment;
  if (!view) return row('work', 'work.docker', 'untested', t('doctor.check.docker.unknown', {}, l));
  const text = setupReasonText(view.reason.code, view.reason.params, l);
  if (view.state === 'done') return row('work', 'work.docker', 'ok', text);
  if (view.reason.code === 'setup.execution.unknown' || view.reason.code === 'setup.execution.unavailable') return row('work', 'work.docker', 'untested', text);
  // The execution environment is an onboarding stage (U3-1a): it is set up on the first open, never by `deckent init`.
  return row('work', 'work.docker', f.firstJob?.execution ? 'error' : 'warning', text, onboardingNext(t('setup.execution.title', {}, l), l));
}

function toolChecks(r: DoctorRenderInput, f: DoctorCheckFacts, l: Locale): DoctorCheck[] {
  if (!f.toolchainsRequested || !r.toolchains) return [row('tools', 'tools.toolchains', 'untested', t('doctor.check.toolchains.notRequested', {}, l), 'deckent doctor --toolchains')];
  const fix = registry.fixes.find(entry => entry.checks.includes('tools.toolchains'))?.id;
  // Owner 114: the image update (step and card) is offered only with the update policy on and an image pin of the provider behind (what the refresh
  // builds); update.mode=off returns `disabled`, a connected or login-closed pin alone is never rebuilt, and pins not read offer nothing.
  const behind = f.toolchainUpdateEnabled && f.toolchainImagePins ? imageProvidersBehind(f.toolchainImagePins, r.toolchains) : [];
  return r.toolchains.providers.map(entry => {
    const params = { provider: entry.provider, latest: entry.latest?.version ?? '-', reason: entry.reason ?? entry.status }, image = behind.includes(entry.provider);
    if (entry.status === 'fresh' || entry.status === 'ahead') return row('tools', 'tools.toolchains', 'ok', t('doctor.check.toolchains.fresh', params, l));
    if (entry.status === 'stale') return row('tools', 'tools.toolchains', 'warning', t('doctor.check.toolchains.stale', params, l), image ? 'deckent toolchains update' : undefined, image ? fix : undefined);
    if (entry.status === 'unparsed' || entry.status === 'unsupported') return row('tools', 'tools.toolchains', 'warning', t('doctor.check.toolchains.unreadable', params, l),
      image ? 'deckent toolchains update' : 'deckent doctor --toolchains --verbose', image ? fix : undefined);
    if (entry.status === 'not-admitted') return row('tools', 'tools.toolchains', 'untested', t('doctor.check.toolchains.notAdmitted', params, l));
    if (entry.status === 'disabled') return row('tools', 'tools.toolchains', 'untested', t('doctor.check.toolchains.disabled', params, l));
    return row('tools', 'tools.toolchains', 'untested', t('doctor.check.toolchains.unknown', params, l));
  });
}

/** Every doctor row in group order (pure: the same report and facts always give the same rows). */
/** BeUser S-11: "Where your data can go", a truthful read-only inventory of the configured outbound routes (no new behaviour); each row is a fact. */
function dataChecks(f: DoctorCheckFacts, l: Locale): DoctorCheck[] {
  const e = f.egress; if (!e) return [];
  const info = (text: string, next?: string) => row('data', 'data.egress', 'ok', text, next);
  return [...(e.models.length ? e.models.map(model => info(model.host === null ? t('doctor.data.modelCli', { name: model.name }, l)
    : model.local ? t('doctor.data.modelLocal', { name: model.name, host: model.host }, l) : t('doctor.data.modelRemote', { name: model.name, host: model.host }, l)))
    : [info(t('doctor.data.noModels', {}, l))]),
  info(e.fetch.mode === 'none' ? t('doctor.data.fetchOff', {}, l) : e.fetch.mode === 'approval' ? t('doctor.data.fetchApproval', { hosts: e.fetch.hosts.join(', ') || '-' }, l)
    : t('doctor.data.fetchAllowlist', { hosts: e.fetch.hosts.join(', ') || '-' }, l)),
  ...(e.mcp === null ? [] : e.mcp.length ? e.mcp.map(server => info(server.host ? t('doctor.data.mcpHttp', { name: server.name, host: server.host }, l)
    : t('doctor.data.mcpLocal', { name: server.name, realm: server.realm ?? '-' }, l))) : [info(t('doctor.data.noMcp', {}, l))]),
  info(e.toolchainCheck ? t('doctor.data.toolchains', { host: e.toolchainCheck }, l) : t('doctor.data.toolchainsOff', {}, l)),
  info(t('doctor.data.workers', {}, l)), info(t('doctor.data.hub', {}, l)), info(t('doctor.data.telemetry', {}, l))];
}
export function doctorChecks(report: DoctorRenderInput, facts: DoctorCheckFacts, locale: Locale): readonly DoctorCheck[] {
  return Object.freeze([...setupChecks(report, facts, locale), ...securityChecks(report, facts, locale), ...workChecks(report, facts, locale), ...toolChecks(report, facts, locale),
    ...dataChecks(facts, locale)]);
}

/** The registry fixes, in order; a hard-floor item is listed so the rule is data, and is never offered. */
export const DOCTOR_FIXES: readonly Readonly<{ id: string; checks: readonly string[]; port: string; hardFloor: boolean; policyAction?: string }>[] = Object.freeze(registry.fixes);
export const DOCTOR_RETIREMENT_STATES: readonly string[] = Object.freeze(registry.retirementStates);
/** Walk B7 F5: counted checks a person need not act on right after setup, with who settles them (registry data). */
export const DOCTOR_SETTLES_LATER: readonly Readonly<{ check: string; by: 'first-open' | 'self'; label: string }>[] = Object.freeze(registry.settlesLater as { check: string; by: 'first-open' | 'self'; label: string }[]);
/** The secret NAME the scheduled backup reads. The registry key says "Name", never "secret": the S6 gate refuses a `*secret*` key with a literal-looking value in any config file, and this is a reference, not a value. */
export const DOCTOR_BACKUP_PASSPHRASE_SECRET: string = registry.backupPassphraseName;

const markWord = (state: DoctorCheckState, l: Locale) => state === 'ok' ? t('doctor.mark.ok', {}, l) : state === 'warning' ? t('doctor.mark.warning', {}, l)
  : state === 'error' ? t('doctor.mark.error', {}, l) : t('doctor.mark.untested', {}, l);
const groupWord = (group: DoctorGroup, l: Locale) => group === 'setup' ? t('doctor.group.setup', {}, l) : group === 'security' ? t('doctor.group.security', {}, l)
  : group === 'work' ? t('doctor.group.work', {}, l) : group === 'data' ? t('doctor.group.data', {}, l) : t('doctor.group.tools', {}, l);

/** Two first-page observations, independent of the installation health verdict and its counts. */
export function doctorReadinessChecks(f: DoctorCheckFacts, checks: readonly DoctorCheck[], locale: Locale): readonly DoctorCheck[] {
  const pool = checks.find(check => check.id === 'work.pool');
  const worker = f.workerReadiness, kind = f.workerKinds?.find(value => value.kind === firstJobKind);
  const kindCheck = kind?.reason || kind?.notRunnable ? workerKindCheck(kind, locale) : undefined;
  const startupBlock = checks.find(check => check.id === 'setup.startability' && check.state === 'error');
  const docker = f.firstWorkerImage ? checks.find(check => check.id === 'work.docker') : undefined;
  const image = f.firstWorkerImage === 'configured' ? checks.find(check => check.id === 'work.workerImage') : undefined;
  const firstRow = (state: DoctorCheckState, text: string, next?: string) => row('work', 'work.firstWorker', state, text, next);
  const workerRow = worker?.cliGap ? firstRow('warning', cliGapText(worker.cliGap, locale)) : worker?.ready === false ? firstRow('warning', workerReadinessText(worker.code, locale, worker.cli[0]), workerReadinessNext(worker, locale)) : null;
  const blocked = (reason: string, next?: string) => firstRow('warning', t('doctor.firstWorker.blocked', { reason }, locale), next);
  const unknown = (next?: string) => firstRow('untested', t('doctor.firstWorker.unmeasured', {}, locale), next ?? 'deckent doctor');
  const poolStatus = scoped('deckent pool status', f);
  const poolMissing = f.poolStatus === 'unconfigured' || f.poolStatus === 'missing';
  const setupPool = poolMissing && f.poolStatus === 'missing' && f.firstJob && firstJobStages({ ...f.firstJob, pool: false }, f.scopeId)
    .find(step => step.id === 'work:pool' && step.state === 'ready')?.cli;
  // Owner 139: a subscription worker whose models (or consent) block it names that /provider repair before the pool step.
  const first = workerRow && worker && isWorkerActivationGap(worker.code) ? workerRow : poolMissing ? firstRow('warning', t('doctor.firstWorker.pool', {}, locale),
    setupPool ? setupPool.join(' ') : t('doctor.firstWorker.poolNext', {}, locale))
    : f.poolHeld ? blocked(t('monitor.blocker.poolHeld', {}, locale), poolStatus)
    : f.poolStatus === 'drift' && pool ? blocked(pool.text, pool.next)
    : f.poolHasRoom === false && (f.approvalsWaiting ?? 0) > 0 ? blocked(f.approvalsWaiting === 1 ? t('doctor.firstWorker.approvalWaitingOne', {}, locale) : t('doctor.firstWorker.approvalWaiting', { count: f.approvalsWaiting! }, locale), t('doctor.firstWorker.approvalNext', {}, locale))
    : f.poolHasRoom === false && f.slotHolders?.length ? blocked(t('doctor.firstWorker.slotHeldBy', { runs: f.slotHolders.join(', ') }, locale),
      `${scoped('deckent run cancel', f)} --id ${shellWord(f.slotHolders[0]!)}`)
    : f.poolHasRoom === false ? blocked(t('monitor.blocker.waitingPoolSlot', {}, locale), poolStatus)
    : image?.state === 'error' ? blocked(image.text, image.next)
    : (kind?.reason === 'image-missing' || kind?.notRunnable) && kindCheck ? blocked(kindCheck.text, kindCheck.next)
    : docker && (docker.state === 'error' || docker.state === 'warning') ? blocked(docker.text, docker.next)
    : startupBlock ? blocked(startupBlock.text, startupBlock.next)
    : workerRow ? workerRow
    : f.poolStatus !== 'ready' || f.poolHeld !== false || f.poolHasRoom !== true ? unknown(poolStatus)
    : kindCheck ? firstRow('untested', kindCheck.text, kindCheck.next)
    : f.firstWorkerImage && (docker?.state !== 'ok' || (f.firstWorkerImage === 'configured' ? image?.state !== 'ok' : f.firstWorkerImage !== 'kind' || !kind))
      ? unknown(docker?.next ?? image?.next)
    : worker?.ready ? firstRow('ok', t('doctor.firstWorker.ready', {}, locale)) : unknown();
  const permission = f.scopeId ? f.executionPermission : null, scope = terminalSafeText(f.scopeId ?? '-');
  const complete = !!permission && permission.allowed === permission.total && !permission.restricted;
  const params = { scope, actor: terminalSafeText(permission?.actor ?? '-'), allowed: permission?.allowed ?? 0, total: permission?.total ?? 0 };
  const text = !f.scopeId
    ? f.policyFileAbsent ? t('doctor.aiExecution.noScope', {}, locale) : t('doctor.aiExecution.noDefaultScope', {}, locale)
    : !permission ? t('doctor.aiExecution.unknown', { scope }, locale) : complete ? t('doctor.aiExecution.present', params, locale)
    : permission.restricted ? t('doctor.aiExecution.restricted', params, locale) : permission.allowed ? t('doctor.aiExecution.partial', params, locale)
    // Lane E handoff: the absent row says what it gates (the setup card's own meaning), so "Status: ready" beside a warning reads as optional, not broken.
    : `${t('doctor.aiExecution.absent', params, locale)} ${t('doctor.aiExecution.absentMeaning', {}, locale)}`;
  const external = new Set(f.headlessLogins?.filter(login => login.governedUse).map(login => login.connection));
  if (first === workerRow && worker?.code === 'HEADLESS_STATE_OUTSIDE_INSTALLATION') external.delete(worker.cli.at(-1));
  // Lane E handoff: doctor names the scope's active worker models, as the /setup coding card does (no per-work-class choice is claimed).
  const models = f.workerModels?.length ? [row('work', 'work.workerModels', 'ok', t('doctor.workerModels', { models: terminalSafeText(activeModelNames(f.workerModels)) }, locale))] : [];
  return [first, ...models, row('work', 'work.aiExecution', complete ? 'ok' : permission ? 'warning' : 'untested', text,
    complete ? undefined : f.scopeId ? `deckent policy upgrade --template current --only ai-execution --scope ${shellWord(scope)} --preview` : f.policyFileAbsent ? 'deckent init' : undefined),
  ...[...external].map(connection => { const limit = headlessGovernedUseText(locale, connection); return row('work', 'work.governedSubscription', 'warning', limit.text, limit.next); })];
}

/** One health verdict for JSON and the human summary; unverified health is never ready. */
export function doctorNeedsAttention(checks: readonly DoctorCheck[]): boolean {
  return checks.some(check => check.state === 'error' || check.needsAttention === true);
}

/** Counts shared by the CLI and the terminal window; sections are presentation, not health checks. */
export function doctorCounts(checks: readonly DoctorCheck[]) {
  const count = (state: DoctorCheckState) => checks.filter(check => check.state === state).length;
  return { ok: count('ok'), check: count('warning'), failed: count('error'), untested: count('untested') };
}

export function doctorHealthText(attention: boolean, locale: Locale, nameInstallation = false): string {
  if (nameInstallation) return attention ? t('doctor.summary.installationAttention', {}, locale) : t('doctor.summary.installationReady', {}, locale);
  return attention ? t('doctor.summary.attention', {}, locale) : t('doctor.summary.ready', {}, locale);
}

/** B2: a first worker that cannot start is never summarised as "ready" next to it (JSON status keeps its own rule). */
export const doctorWorkerBlocked = (readiness: readonly Readonly<{ id?: string; state?: string }>[]) => readiness.some(check => check.id === 'work.firstWorker' && check.state !== 'ok');
export function doctorSummary(checks: readonly DoctorCheck[], locale: Locale, nameInstallation = false, readiness: readonly DoctorCheck[] = []): string {
  const { failed: errors, check: warnings, untested } = doctorCounts(checks);
  return [doctorHealthText(doctorNeedsAttention(checks) || doctorWorkerBlocked(readiness), locale, nameInstallation),
    ...(errors ? [t('doctor.summary.errors', { n: errors }, locale)] : []), ...(warnings ? [t('doctor.summary.warnings', { n: warnings }, locale)] : []),
    ...(untested ? [t('doctor.summary.untested', { n: untested }, locale)] : []), ...(!errors && !warnings ? [t('doctor.summary.clean', {}, locale)] : [])].join(' · ');
}

/** The grouped human view: summary, then each group with a word marker per row and its next step on the line below. */
export function renderDoctorChecks(checks: readonly DoctorCheck[], locale: Locale, readiness: readonly DoctorCheck[] = [], nameInstallation = false): string {
  const marks = { ok: markWord('ok', locale), warning: markWord('warning', locale), error: markWord('error', locale), untested: markWord('untested', locale) };
  const width = Math.max(...Object.values(marks).map(mark => mark.length));
  const lines = [doctorSummary(checks, locale, nameInstallation, readiness), ...readiness.map(check => [check.text, check.next].filter(Boolean).join(' · '))];
  for (const group of registry.groups as DoctorGroup[]) {
    const rows = checks.filter(check => check.group === group);
    if (!rows.length) continue;
    lines.push('', groupWord(group, locale));
    const rendered = new Map<string, { line: string; next: string; count: number }>();
    for (const check of rows) {
      const line = `  ${marks[check.state].padEnd(width)}  ${check.text}`;
      const next = check.next ? `  ${' '.repeat(width)}  ${t('doctor.next', { step: check.next }, locale)}` : '';
      const key = JSON.stringify([line, next]), previous = rendered.get(key);
      if (previous) previous.count++;
      else rendered.set(key, { line, next, count: 1 });
    }
    for (const { line, next, count } of rendered.values()) {
      lines.push(count > 1 ? t('doctor.repeated', { text: line, count }, locale) : line);
      if (next) lines.push(next);
    }
  }
  return lines.join('\n');
}
