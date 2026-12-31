import type { ModelConnectResult } from '#domain/index.js';
import { terminalSafeText, messageText, t, type Locale } from '#platform/index.js';

export type InstallationRegistrationDetail = Readonly<{ status: 'registered' | 'kept' }> | Readonly<{ status: 'unproven'; nextCommand?: string; reason?: 'target' }>
  | Readonly<{ status: 'witness-required'; nextCommand: string }>;
/** Owner 355: the first setup's global folder is unproven, so nothing was written to it on its own; the person gets the folder and commands. */
export type GlobalFolderCause = 'device' | 'unrecorded' | 'folder' | 'unsafe';
export type UnprovenGlobalFolder = Readonly<{ folder: string; cause: GlobalFolderCause; keptRecord?: boolean; skipped: readonly ('secretStore' | 'registration' | 'language')[];
  registers: boolean; command?: string; commands: Readonly<{ secretStore?: string; language?: string }> }>;
/** What a person approves before the folder is accepted (the register command's preview while the first setup is held). */
export type GlobalFolderApproval = Readonly<{ folder: string; cause: GlobalFolderCause; keptRecord?: boolean; registrations: readonly Readonly<{ projectRoot: string; scopeId: string }>[];
  registeredHere: boolean; originVerified: boolean; creates?: boolean; writes: Readonly<{ registration: boolean; secretStore: boolean; language: string | null }> }>;
const causeLine = (cause: GlobalFolderCause, locale: Locale) => ({ device: t('setup.globalFolder.cause.device', {}, locale), unrecorded: t('setup.globalFolder.cause.unrecorded', {}, locale),
  folder: t('setup.globalFolder.cause.folder', {}, locale), unsafe: t('setup.globalFolder.cause.unsafe', {}, locale) })[cause];
export function globalFolderNotice(value: UnprovenGlobalFolder | undefined, locale: Locale): string | undefined {
  if (!value) return;
  const command = (text: string) => ({ command: terminalSafeText(text) });
  const item = { secretStore: t('setup.globalFolder.item.secretStore', {}, locale), registration: t('setup.globalFolder.item.registration', {}, locale),
    language: t('setup.globalFolder.item.language', {}, locale) };
  return [t('setup.globalFolder.unproven', { folder: terminalSafeText(value.folder) }, locale), causeLine(value.cause, locale),
    t('setup.globalFolder.skipped', { items: [...value.skipped.map(name => item[name]), t('setup.globalFolder.item.instructions', {}, locale)].join(', ') }, locale),
    ...(value.command ? [t('setup.globalFolder.command', command(value.command), locale)] : []),
    ...(value.command && value.keptRecord ? [t('setup.globalFolder.approve.kept', {}, locale)] : []),
    ...(value.command && !value.registers && !value.keptRecord ? [t('setup.globalFolder.approve.unverified', {}, locale)] : []),
    ...(value.commands.secretStore ? [t('setup.globalFolder.secretStore', command(value.commands.secretStore), locale)] : []),
    ...(value.commands.language ? [t('setup.globalFolder.language', command(value.commands.language), locale)] : [])].join('\n');
}
export function globalFolderApprovalText(value: GlobalFolderApproval, locale: Locale): string {
  if (value.creates) return [t('setup.globalFolder.approve.intro', { folder: terminalSafeText(value.folder) }, locale), causeLine(value.cause, locale),
    t('setup.globalFolder.approve.create', {}, locale)].join('\n');
  const list = value.registrations.map(row => t('setup.globalFolder.approve.entry', { root: terminalSafeText(row.projectRoot), scope: terminalSafeText(row.scopeId) }, locale)).join(', ');
  const writes = [...(value.writes.registration ? [t('setup.globalFolder.approve.write.registration', {}, locale)] : []),
    ...(value.writes.secretStore ? [t('setup.globalFolder.approve.write.secretStore', {}, locale)] : []),
    ...(value.writes.language ? [t('setup.globalFolder.approve.write.language', { language: value.writes.language }, locale)] : [])];
  return [t('setup.globalFolder.approve.intro', { folder: terminalSafeText(value.folder) }, locale), causeLine(value.cause, locale),
    list ? t('setup.globalFolder.approve.registered', { list }, locale) : t('setup.globalFolder.approve.registeredNone', {}, locale),
    ...(list && !value.registeredHere ? [t('setup.globalFolder.approve.other', {}, locale)] : []),
    ...(value.originVerified ? [] : [t('setup.globalFolder.approve.unverified', {}, locale)]),
    ...(value.keptRecord ? [t('setup.globalFolder.approve.kept', {}, locale)] : []),
    writes.length ? t('setup.globalFolder.approve.writes', { items: writes.join(', ') }, locale) : t('setup.globalFolder.approve.writesNone', {}, locale)].join('\n');
}
/** The first answer for a missing folder: it exists now, and the same command shows the card that approves it. */
export function globalFolderCreatedText(value: Readonly<{ globalFolder: string; command: string }>, locale: Locale): string {
  return t('setup.globalFolder.created', { folder: terminalSafeText(value.globalFolder), command: terminalSafeText(value.command) }, locale);
}
export function globalFolderApprovedText(value: Readonly<{ globalFolder: string; secretStore: 'set' | 'kept' | 'platform' | 'not-set'; registration: 'registered' | 'kept' | 'other' | 'unverified' | 'preserved'; storeCommand?: string }>, locale: Locale): string {
  const registration = { registered: t('setup.globalFolder.approved.registration.registered', {}, locale), kept: t('setup.globalFolder.approved.registration.kept', {}, locale),
    other: t('setup.globalFolder.approved.registration.other', {}, locale), preserved: t('setup.globalFolder.approve.kept', {}, locale), unverified: t('setup.globalFolder.approve.unverified', {}, locale) }[value.registration];
  return [t('setup.globalFolder.approved', { folder: terminalSafeText(value.globalFolder) }, locale), registration,
    ({ set: t('setup.globalFolder.approved.secretStore.set', {}, locale), kept: t('setup.globalFolder.approved.secretStore.kept', {}, locale),
      platform: t('setup.globalFolder.approved.secretStore.platform', {}, locale), 'not-set': t('setup.globalFolder.approved.secretStore.notSet', { command: terminalSafeText(value.storeCommand ?? '') }, locale) })[value.secretStore]].join('\n');
}
/** The folder statement already carries the one next step of these outcomes. */
const statedByFolder = (registration: InstallationRegistrationDetail | undefined, folder: UnprovenGlobalFolder | undefined) =>
  !!folder && (registration?.status === 'witness-required' || (registration?.status === 'unproven' && registration.reason === 'target'));
/** JSON says what the text says: where the folder cannot be approved, no registration field offers the approval command. */
export function installationRegistrationFields<T extends InstallationRegistrationDetail>(registration: T, folder: UnprovenGlobalFolder | undefined): T {
  if (folder?.command || !statedByFolder(registration, folder)) return registration;
  const { nextCommand, ...rest } = registration as T & { nextCommand?: string }; void nextCommand;
  return rest as unknown as T;
}
export function installationRegistrationNotice(registration: InstallationRegistrationDetail | undefined, locale: Locale, folder?: UnprovenGlobalFolder): string | undefined {
  if (statedByFolder(registration, folder)) return;
  if (registration?.status === 'witness-required') return t('setup.registration.witnessRequired', { command: terminalSafeText(registration.nextCommand) }, locale);
  if (registration?.status === 'unproven') {
    if (registration.reason === 'target' && registration.nextCommand)
      return t('setup.registration.target', { command: terminalSafeText(registration.nextCommand) }, locale);
    const warning = t('setup.registration.unproven', {}, locale);
    return registration.nextCommand ? `${warning} ${t('setup.registration.preview', { command: terminalSafeText(registration.nextCommand) }, locale)}` : warning;
  }
}

export function modelConnectRows(result: ModelConnectResult, locale: Locale, subscription = false) {
  const lines: { label: string; text: string; tone?: 'warning' }[] = [], models = result.models ?? [];
  const skipped = models.filter(row => row.state !== 'connected').length;
  if (skipped && result.status === 'connected') lines.push({ label: '', tone: 'warning', text: t('models.connect.pull.partial',
    { count: models.filter(row => row.state === 'connected').length, skipped }, locale) });
  for (const row of models) {
    const model = terminalSafeText(row.nativeId);
    if (row.state === 'cliTooOld' || row.state === 'inactive') {
      lines.push({ label: '', tone: 'warning', text: row.state === 'inactive' ? t('models.connect.pull.inactive', { model }, locale)
        : t('models.connect.pull.cliTooOld', { model, version: row.version, minimum: row.minimum }, locale) });
      if (row.remainingDelegate?.length) lines.push({ label: '', tone: 'warning',
        text: t('headless.connect.remaining', { model, classes: row.remainingDelegate.join(', ') }, locale) });
    } else if (row.state === 'connected' && row.delegate) lines.push({ label: '', tone: 'warning',
      text: t('headless.connect.perModel', { model, classes: row.delegate.join(', ') || t('headless.connect.none', {}, locale) }, locale) });
    else lines.push({ label: '', text: row.state === 'connected' ? t('models.connect.pull.connected', { model }, locale)
      : row.state === 'unpriced' ? t('models.connect.pull.unpriced', { model }, locale)
        : row.state === 'notOnKey' ? t('models.connect.pull.notOnKey', { model }, locale)
          : subscription ? t('models.connect.pull.notInCatalogSubscription', { model }, locale) : t('models.connect.pull.notInCatalog', { model }, locale) });
  }
  if (models.some(row => row.state === 'cliTooOld')) lines.push({ label: '', tone: 'warning', text: t('models.connect.pull.updateCli', {}, locale) });
  // Only bundled messages keyed by an exact connected reference can supply a notice.
  const refs = result.status !== 'connected' ? [] : result.models ? models.flatMap(row => row.state === 'connected' && row.reference ? [row.reference] : []) : [result.reference];
  for (const ref of refs) {
    const text = messageText(`models.connect.notice.${ref.providerId}.${ref.modelId}`, locale);
    if (text) lines.push({ label: '', tone: 'warning', text });
  }
  return lines;
}

/** Binary multiples after the plain byte count; symbols are language-neutral (the byte word itself is translated). */
const BYTE_UNITS = Object.freeze(['KB', 'MB', 'GB', 'TB', 'PB']);
const STEP = 1024, SECOND = 1000, MINUTE = 60, HOUR = 3600, DAY = 86_400;

/** A number without float noise in the locale's own separators (`0.49022299999999996` → `0,49` in Turkish). */
export function formatDecimal(value: number, locale: Locale, digits = 2): string {
  if (!Number.isFinite(value)) return t('cli.human.unknown', {}, locale);
  try { return new Intl.NumberFormat(t('cli.human.numberLocale', {}, locale), { maximumFractionDigits: Math.max(0, digits) }).format(value); }
  catch { return String(Number(value.toFixed(Math.max(0, digits)))); }
}

/** `583852032` → `557 MB`; three significant figures at most; below one kilobyte the translated byte word. */
export function formatBytes(bytes: number | null | undefined, locale: Locale): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return t('cli.human.unknown', {}, locale);
  if (bytes < STEP) return t('cli.human.bytes', { n: formatDecimal(bytes, locale, 0) }, locale);
  let value = bytes / STEP, unit = 0;
  while (value >= STEP && unit < BYTE_UNITS.length - 1) { value /= STEP; unit++; }
  return `${formatDecimal(value, locale, value >= 100 ? 0 : 1)} ${BYTE_UNITS[unit]}`;
}

/** `490.2` → `0,49 sn`, `20900` → `20,9 sn`, then `3 dk 12 sn`, `2 sa 18 dk`, `3 g 4 sa`. */
export function formatDuration(ms: number | null | undefined, locale: Locale): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms < 0) return t('cli.human.unknown', {}, locale);
  const seconds = ms / SECOND;
  if (seconds < MINUTE) return t('cli.human.seconds', { n: formatDecimal(seconds, locale, seconds < 10 ? 2 : 1) }, locale);
  const whole = Math.floor(seconds);
  if (whole < HOUR) return t('cli.human.minutes', { m: Math.floor(whole / MINUTE), s: whole % MINUTE }, locale);
  if (whole < DAY) return t('cli.human.hours', { h: Math.floor(whole / HOUR), m: Math.floor(whole % HOUR / MINUTE) }, locale);
  return t('cli.human.days', { d: Math.floor(whole / DAY), h: Math.floor(whole % DAY / HOUR) }, locale);
}

/** `12 sa önce`: the coarsest whole unit between `then` and `now` (host clock); a future instant reads as now. */
export function formatAgo(thenMs: number | null | undefined, nowMs: number, locale: Locale): string {
  if (thenMs === null || thenMs === undefined || !Number.isFinite(thenMs) || !Number.isFinite(nowMs)) return t('cli.human.unknown', {}, locale);
  const seconds = Math.max(0, Math.floor((nowMs - thenMs) / SECOND));
  if (seconds < MINUTE) return t('cli.human.ago.now', {}, locale);
  if (seconds < HOUR) return t('cli.human.ago.minutes', { n: Math.floor(seconds / MINUTE) }, locale);
  if (seconds < DAY) return t('cli.human.ago.hours', { n: Math.floor(seconds / HOUR) }, locale);
  return t('cli.human.ago.days', { n: Math.floor(seconds / DAY) }, locale);
}

/** Epoch milliseconds as local wall time `2026-10-19 01:26` (the host's zone unless one is given); one unambiguous form in every language. */
export function formatClock(epochMs: number | null | undefined, locale: Locale, timeZone?: string): string {
  if (epochMs === null || epochMs === undefined || !Number.isFinite(epochMs)) return t('cli.human.unknown', {}, locale);
  const parts = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    ...(timeZone ? { timeZone } : {}) }).formatToParts(new Date(epochMs));
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find(entry => entry.type === type)?.value ?? '--';
  return `${part('year')}-${part('month')}-${part('day')} ${part('hour')}:${part('minute')}`;
}

/** A US-dollar amount in the locale's own separators (`$0.1075`, `0,1075 USD`); unknown reads as the unknown word, never `$—` or `bilinmiyor USD`. */
export function formatUsd(amount: number | null | undefined, locale: Locale, digits = 4): string {
  if (amount === null || amount === undefined || !Number.isFinite(amount)) return t('cli.human.unknown', {}, locale);
  return t('cli.human.usd', { n: formatDecimal(amount, locale, digits) }, locale);
}

/** A worker-reported or engine word that may be absent: empty or the engine's `unknown` sentinel reads in the person's language. */
export function formatKnown(value: string | null | undefined, locale: Locale): string {
  return value === null || value === undefined || value === '' || value === 'unknown' ? t('cli.human.unknown', {}, locale) : value;
}

/** A Run or worker that recorded no title (a delivery-queue verify Run records none): its task and kind, never "untitled work". */
export function untitledWorkName(taskId: string, kind: string, locale: Locale): string {
  return t('cli.human.untitledWork', { task: taskId, kind }, locale);
}

/** A Run as a person names it on every surface: its first titled task, else the first line of a task request, else its first task and kind; the
 * untitled word only for a Run without tasks. */
export function runTitle(run: Readonly<{ tasks: readonly Readonly<{ id: string; kind: string; taskBrief?: Readonly<{ title?: string | null | undefined; task?: string | null | undefined }> | undefined }>[] }>, locale: Locale): string {
  const titled = run.tasks.find(task => task.taskBrief?.title)?.taskBrief?.title;
  if (titled) return titled;
  const task = run.tasks.find(item => item.taskBrief?.task?.trim())?.taskBrief?.task;
  if (task) return task.trim().split(/\r?\n/u)[0]!.replace(/\s+/gu, ' ').trim();
  const first = run.tasks[0];
  return first ? untitledWorkName(first.id, first.kind, locale) : t('terminal.jobs.runFallback', {}, locale);
}

/** Lists a person reads: items that wait for someone first, then newest to oldest; stable for equal keys. */
export function orderPendingFirst<T>(items: readonly T[], key: { readonly pending: (item: T) => boolean; readonly time: (item: T) => number | null | undefined }): T[] {
  const time = (item: T) => { const value = key.time(item); return value === null || value === undefined || !Number.isFinite(value) ? -Infinity : value; };
  return items.map((item, index) => ({ item, index })).sort((a, b) => Number(key.pending(b.item)) - Number(key.pending(a.item))
    || time(b.item) - time(a.item) || a.index - b.index).map(entry => entry.item);
}
/** `deckent models activate` for one activation (the `/model` panel, `models connect` and its window): each value stays one shell word. */
export function modelActivateCommand(reference: Readonly<{ providerId: string; providerVersion: number; modelId: string; modelVersion: number }>,
  values: Readonly<{ scope: string; revision: number; digest: string; catalog: string }>, locale: Locale): string {
  return t('tui.model.command.activate', { scope: values.scope, provider: reference.providerId, providerVersion: reference.providerVersion, model: reference.modelId,
    modelVersion: reference.modelVersion, revision: values.revision, digest: values.digest, catalog: values.catalog }, locale);
}

type ResourcePart = { peakMemoryBytes: number | null; durationMs: number | null }
  & ({ cpuUsec: number | null } | { userCpuUsec: number | null; systemCpuUsec: number | null });
export function formatResourceBreakdown(parts: { model: ResourcePart; tools: ResourcePart & {
  commands: number; edits: number; unmeasured: number; pending?: number } }, locale: Locale) {
  const missing = t('resource.notMeasured', {}, locale);
  const part = (value: ResourcePart) => {
    const cpu = 'cpuUsec' in value ? value.cpuUsec : value.userCpuUsec === null || value.systemCpuUsec === null ? null : value.userCpuUsec + value.systemCpuUsec;
    return t('resource.part', { cpu: cpu === null ? missing : formatDuration(cpu / SECOND, locale),
      memory: value.peakMemoryBytes === null ? missing : formatBytes(value.peakMemoryBytes, locale),
      duration: value.durationMs === null ? missing : formatDuration(value.durationMs, locale) }, locale);
  };
  return t('resource.breakdown', { model: part(parts.model), tools: part(parts.tools), commands: parts.tools.commands,
    edits: parts.tools.edits, missing: parts.tools.unmeasured + (parts.tools.pending ?? 0) }, locale);
}

/** Qualify the subtotal on the same line, including older receipts without a breakdown. */
export function formatResourceGaps(use: { tailGapMs?: number | null | undefined; incomplete?: boolean; missingModelCpu?: number;
  breakdown?: { model: ResourcePart } | undefined }, locale: Locale) {
  const model = use.breakdown?.model;
  const missing = use.missingModelCpu ?? (model && 'userCpuUsec' in model && (model.userCpuUsec === null || model.systemCpuUsec === null) ? 1 : 0);
  return [
    use.incomplete ? t('resource.incomplete', {}, locale) : '',
    missing ? t('resource.missingModel', { n: missing }, locale) : '',
    !use.tailGapMs ? '' : use.tailGapMs < SECOND ? t('resource.tail', { ms: use.tailGapMs }, locale)
      : t('resource.tailDuration', { duration: formatDuration(use.tailGapMs, locale) }, locale),
  ].filter(Boolean).join(' · ');
}
