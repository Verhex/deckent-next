import { userInfo } from 'node:os';
import { lstat } from 'node:fs/promises';
import { dirname } from 'node:path';
import { getConfigKnownSecrets, CONFIG_FIELDS, resolveLocale, createDefaultConfig, envValue, inspectProductDirectory, inspectProductFile, loadGlobalConfig, productResourcePath, readJsonFile, resolveGlobalConfigReadPath,
  resolveProductLayout, type Environment, type Locale, type ResolvedConfig } from '#platform/index.js';
import { fullAutoGrant, isAiPrincipal, sameAttemptIdentity, executionRegistrySchema, workerEventSchema, type AttemptIdentity, type WorkerEvent, type RunSnapshot } from '#domain/index.js';
import { readLocalOsIdentity } from '#adapters/core/local-principal/index.js';
import { extractFirstFailure, extractFailedTests, MonitorApplication, parseRetainedOutputEnvelope, type MonitorWorkerContent, type MonitorEvent, type MonitorLedgerIndex, type MonitorLedgerReading, type MonitorMap, type MonitorFailedTests, type MonitorReadScope, type WorkerSidecars, recoveryGrantState, recoveryModeState, type RecoveryGrantState } from '#engine/index.js';
import { FileArtifactStore } from '#adapters/core/file-artifacts/index.js';
import { FilePolicySource } from '#adapters/core/file-policy/index.js';
import { readWorkerEventTail, readWorkerSidecars } from '#adapters/core/worker-observation/index.js';
import { emptyWorkerContent, readMonitorWorkerContent, summarizeMonitorWorkerEvent } from './worker-content.js';
import { refusalPaths } from './secret-refusal.js';
import { monitorRecoveryRollout } from './recovery.js';
import { indexMonitorLedger, readPastFailureLogs, scanMonitorLedger, type MonitorAttemptFiles } from './reader.js';
import { rollbackEvidence } from './rollback.js';
import { authorizeMonitorDelivery } from './receipt-observation.js';
import limits from './display-limits.json' with { type: 'json' };

/** MONITOR v1.1 bounds: recorded outputs larger than this are not parsed for a first failure; events kept per attempt; live tail bytes. */
const MONITOR_OUTPUT_MAX_BYTES = 8 * 1024 * 1024, MONITOR_RECENT_EVENTS = 10, MONITOR_EVENT_TAIL_BYTES = 65_536, MONITOR_FAILED_TESTS = limits.maxFailedTests;
// Content-addressed outputs never change, so a first failure is computed once per bound output and kept in a small bounded cache.
const failures = new Map<string, { readonly line: string | null; readonly failedTests: MonitorFailedTests | null }>();
const code = (error: unknown) => error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' ? error.code : 'UNKNOWN';
const recent = (events: readonly { readonly atMs: number | null; readonly event: WorkerEvent }[], locale: Locale): readonly MonitorEvent[] =>
  Object.freeze(events.slice(-MONITOR_RECENT_EVENTS).map(({ atMs, event }) => Object.freeze({ atMs, ...summarizeMonitorWorkerEvent(event, locale) })));

const scanLimits = (config: ResolvedConfig) => ({ busyTimeoutMs: config.storage.sqlite.busyTimeoutMs, maxRuns: config.inspection.maxPageSize,
  maxObservationAttempts: config.inspection.workers.maxEntries, maxDeliveries: config.cancellation?.maxAttempts });

/* The same admitted page and output decisions as the monitor, without its installation map and worker content. */
export async function readMonitorStatus(config: ResolvedConfig, scope: MonitorReadScope, scopeId: string, readOutput: (identity: AttemptIdentity) => Promise<boolean>) {
  const path = await inspectProductFile(config.productLayout, 'ledger', ['-wal', '-shm', '-journal']);
  const { reading } = scanMonitorLedger(path, { ...scanLimits(config), scope }, undefined, scopeId, await rollbackEvidence(config));
  return authorizeMonitorDelivery(reading, readOutput);
}

/** Capture one read-only ledger transaction and its file identities. Content is deferred until readShown:
 * only exact selected identities pass through read-output, then artifact/sidecar reads outside the transaction.
 * No product files, state or policy are created or healed. */
export async function prepareMonitorInstall(config: ResolvedConfig, env: Environment | undefined, readOutput: (identity: AttemptIdentity) => Promise<boolean>, run?: { scopeId: string; runId: string }, retained?: RunSnapshot,
  expected?: { revision: number; layoutRevision: string }, scope?: MonitorReadScope) {
  const layout = config.productLayout, locale = resolveLocale(undefined, env, config.language);
  const ledger = await inspectProductFile(layout, 'ledger', ['-wal', '-shm', '-journal']);
  const scan = scanMonitorLedger(ledger,
    { ...scanLimits(config), ...(run ? { run } : {}), ...(scope ? { scope } : {}) }, retained, undefined, await rollbackEvidence(config));
  // Reject stale/future result views before any output decision or read, including receipt observations.
  const scoped = expected ? { ...scan.reading, runs: scan.reading.runs.filter(value => value.snapshot.revision === expected.revision
    && value.snapshot.identity.layoutRevision === expected.layoutRevision) } : scan.reading;
  const diagnostics = [...scan.reading.diagnostics];
  const artifacts = FileArtifactStore.reader(() => inspectProductDirectory(layout, 'artifacts'), config.artifacts.maxBytes);
  const contentNamespace = JSON.stringify([productResourcePath(layout, 'artifacts'), config.artifacts.maxBytes]);
  const map = run ? scan.reading.map ?? null : await installMap(config, env ?? process.env, scan.reading.map ?? null, diagnostics, scan.reading.scopeIds);
  const reading = await authorizeMonitorDelivery(Object.freeze({ ...scoped, map, diagnostics: Object.freeze([...diagnostics]) }), readOutput);
  // PRE-34: `failures` are failed tasks' attempts beyond the shown workers: only their first failing line is read (same read-output gate).
  return { reading, async readShown(identities: readonly AttemptIdentity[], failures: readonly AttemptIdentity[] = []): Promise<MonitorLedgerReading> {
    const among = (list: readonly AttemptIdentity[], files: MonitorAttemptFiles) => list.some(identity => sameAttemptIdentity(identity, files.identity));
    const selected = scan.files.filter(files => among(identities, files) || (files.failed && among(failures, files)));
    type SelectedContent = { secretRefusal?: { code: 'WORKER_TREE_SECRET_REFUSED'; paths: string }; signal?: { receivedAt: number | null; freshness: WorkerSidecars['heartbeat']['freshness'] }; content?: MonitorWorkerContent; firstFailure?: string | null; failedTests?: MonitorFailedTests; recentEvents?: readonly MonitorEvent[]; diagnostics?: readonly string[]; observedEndAtMs?: number | null };
    // Each call reports into its own list: the shared one stays the capture's, and a frozen result list is never pushed to again.
    const extra = new Map<string, SelectedContent>(), notes = [...diagnostics];
    for (const files of selected) {
      const key = MonitorApplication.attemptKey(files.identity);
      try {
        // Security: recorded output and worker events are content of the attempt — read only after its read-output decision (workers list/transcript).
        const needsEnd = files.finished && !files.sealed && !!files.workspace;
        if (!(await readOutput(files.identity))) { extra.set(key, { content: emptyWorkerContent('denied'), firstFailure: null, diagnostics: ['output-denied'] }); continue; }
        if (!among(identities, files)) { const failure = await failureEvidence(artifacts, files);
          extra.set(key, { firstFailure: failure.line, ...(failure.failedTests ? { failedTests: failure.failedTests } : {}) }); continue; }
        const found: SelectedContent = { content: await readMonitorWorkerContent(artifacts, files, contentNamespace, locale, getConfigKnownSecrets(config)) };
        if (files.secretRefused) {
          const paths = await refusalPaths(config, files.identity).catch(error => { notes.push(code(error)); return ''; });
          found.secretRefusal = { code: 'WORKER_TREE_SECRET_REFUSED', paths };
        }
        if (files.failed) {
          const failure = await failureEvidence(artifacts, files);
          Object.assign(found, { firstFailure: failure.line, ...(failure.failedTests ? { failedTests: failure.failedTests } : {}), ...(files.events ? { recentEvents: await sealedEvents(artifacts, files, locale) } : {}) });
        }
        else if (files.open && files.workspace) found.recentEvents = recent((await readWorkerEventTail(dirname(files.workspace), 'worker', MONITOR_EVENT_TAIL_BYTES))
          .map(line => ({ atMs: line.receivedAt, event: line.event })), locale);
        const sidecars = files.workspace && (!run || needsEnd || files.open)
          ? await readWorkerSidecars(dirname(files.workspace), 'worker', config.inspection.workers, undefined, files.identity, !run).catch(() => null) : null;
        if (run && files.open && sidecars?.heartbeat.state === 'available')
          found.signal = { receivedAt: sidecars.activity?.receivedAt ?? null, freshness: sidecars.heartbeat.freshness };
        if (sidecars?.refusalAuditLoss) found.diagnostics = [sidecars.refusalAuditLoss];
        if (needsEnd) found.observedEndAtMs = observedEnd(files, sidecars);
        if (Object.keys(found).length) extra.set(key, found);
      } catch (error) { extra.set(key, { content: emptyWorkerContent('unavailable') }); notes.push(`attempt-files-unavailable:${files.identity.scopeId}/${files.identity.attemptId}:${code(error)}`); }
    }
    // A shown past Attempt (`previousBindings`) carries only its not-verified label. Shown identities are matched through a keyed
    // set; each read-output decision (and its failure) is per identity; the admitted ones are read in chunks of the monitor page size in one read-only
    // transaction, and an SQL failure is reported only for the identities sent to it. Each failure is this stage's existing per-attempt diagnostic.
    const shown = new Set(identities.map(identity => MonitorApplication.attemptKey(identity))), permitted: AttemptIdentity[] = [];
    const unavailable = (identity: AttemptIdentity, error: unknown) => notes.push(`attempt-files-unavailable:${identity.scopeId}/${identity.attemptId}:${code(error)}`);
    // `delete` admits each identity once, so none can land in two chunks and get both a label and a read error.
    for (const run of reading.runs) for (const { identity } of run.snapshot.previousBindings ?? []) if (shown.delete(MonitorApplication.attemptKey(identity))) {
      try { if (await readOutput(identity)) permitted.push(identity); } catch (error) { unavailable(identity, error); }
    }
    // A failed chunk names its own identities; chunks never sent (the transaction stopped answering) and a read that could not run at all name theirs.
    let failed = new Set<string>();
    try {
      const read = readPastFailureLogs(ledger, config.storage.sqlite.busyTimeoutMs, permitted, config.inspection.maxPageSize);
      failed = new Set(read.unverified.map(identity => MonitorApplication.attemptKey(identity)));
      for (const unread of read.unread) for (const identity of unread.identities) unavailable(identity, unread.error);
    } catch (error) { for (const identity of permitted) unavailable(identity, error); }
    // The ledger reader projects each attempt from the binding at the same index.
    const runs = reading.runs.map(run => {
      const previousTranscripts = (run.snapshot.previousBindings ?? []).flatMap(({ identity }) => failed.has(MonitorApplication.attemptKey(identity))
        ? [Object.freeze({ identity, transcript: Object.freeze({ state: 'unverified' as const, excerpt: [], truncated: false }) })] : []);
      return Object.freeze({ ...run, ...(previousTranscripts.length ? { previousTranscripts: Object.freeze(previousTranscripts) } : {}), attempts: Object.freeze(run.attempts.map((value, index) => {
        const identity = run.snapshot.bindings[index]?.identity;
        const found = identity && extra.get(MonitorApplication.attemptKey(identity));
        return found ? Object.freeze({ ...value, ...found }) : value;
      })) });
    });
    return authorizeMonitorDelivery(Object.freeze({ ...reading, runs: Object.freeze(runs), map: reading.map, diagnostics: Object.freeze(notes) }), readOutput);
  } };
}
/** M-VIS: the ledger's scope and pool ids (no Run, occupancy or holder), read before the monitor decides admission. */
export async function indexMonitorInstall(config: ResolvedConfig): Promise<MonitorLedgerIndex> {
  return indexMonitorLedger(await inspectProductFile(config.productLayout, 'ledger', ['-wal', '-shm', '-journal']), { busyTimeoutMs: config.storage.sqlite.busyTimeoutMs });
}
/** MON-CPU-FIX: the viewer and the stat identity of the install's ledger (database and WAL), policy, bindings and both config layer files (the
 * paths the config loader stamps) — nothing is opened or read. The config files stand in for the composed config object: a forced config read
 * (the role and config-file readers) replaces that object without any change, so its identity is no source stamp.
 * `changedAtMs` is the newest change; a caller trusts the stamp only once that change is older than the file timestamp granularity. */
export async function stampMonitorInstall(config: ResolvedConfig, options: { readonly env?: Environment; readonly platform?: string } = {}) {
  const layout = config.productLayout, ledger = await inspectProductFile(layout, 'ledger', ['-wal', '-shm', '-journal']), platform = options.platform ?? process.platform;
  const configs = [await resolveGlobalConfigReadPath(options.env, platform), productResourcePath(resolveProductLayout({ projectRoot: config.projectRoot, platform: platform === 'win32' ? 'win32' : 'posix' }), 'config')];
  const stats = await Promise.all([ledger, `${ledger}-wal`, productResourcePath(layout, 'policy'), productResourcePath(layout, 'bindings'), ...configs]
    .map(path => lstat(path, { bigint: true }).catch((error: { code?: unknown }) => { if (error?.code === 'ENOENT') return null; throw error; })));
  return Object.freeze({ stamp: JSON.stringify([readLocalOsIdentity(), ...stats.map(stat => stat && `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`)]),
    changedAtMs: Math.max(...stats.map(stat => stat ? Number(stat.ctimeNs / 1_000_000n) : 0)) });
}
/** Metadata only. Artifact reads are explicitly deferred until the application selects its visible worker set. */
export async function readMonitorInstall(config: ResolvedConfig, env: Environment | undefined, readOutput: (identity: AttemptIdentity) => Promise<boolean>) {
  return (await prepareMonitorInstall(config, env, readOutput)).reading;
}

// An exited attempt's sidecar log no longer changes: its observed end is kept once found.
const ends = new Map<string, number>();
/** The host's own exit observation (`worker.log` `exited` event, host clock) in the attempt's sidecar directory, identity-bound through the
 * sidecar result; null when the sidecars are gone (custody released), unreadable or bound to another attempt. */
function observedEnd(files: MonitorAttemptFiles, sidecars: WorkerSidecars | null): number | null {
  // Include the sidecar workspace so another installation cannot reuse this observation.
  const key = JSON.stringify([files.workspace, MonitorApplication.attemptKey(files.identity)]); if (ends.has(key)) return ends.get(key)!;
  if (!sidecars || sidecars.result.state !== 'available') return null;
  const exit = sidecars.log.events.filter(event => event.process === 'exited').at(-1)?.observedAt ?? null;
  if (exit !== null) { if (ends.size >= 1024) ends.delete(ends.keys().next().value!); ends.set(key, exit); }
  return exit;
}
/** First failing line and failed tests of one bound output, bounded by MONITOR_OUTPUT_MAX_BYTES. */
async function failureEvidence(artifacts: ReturnType<typeof FileArtifactStore.reader>, files: MonitorAttemptFiles) {
  const output = files.output; if (!output || output.byteLength > MONITOR_OUTPUT_MAX_BYTES) return { line: null, failedTests: null };
  const key = JSON.stringify([MonitorApplication.attemptKey(files.identity), output.scopeId, output.digest]);
  const known = failures.get(key); if (known) return known;
  const envelope = parseRetainedOutputEnvelope(await artifacts.read(files.identity.scopeId, output), files.identity);
  const found = { line: extractFirstFailure(envelope.stdout, envelope.stderr), failedTests: extractFailedTests(envelope.stdout, MONITOR_FAILED_TESTS, envelope.completeness === 'complete') };
  if (failures.size >= 256) failures.delete(failures.keys().next().value!);
  failures.set(key, found); return found;
}
/** The sealed (host-redacted) event log's last events; `atMs` is the worker's own clock there (untrusted, like the events). */
async function sealedEvents(artifacts: ReturnType<typeof FileArtifactStore.reader>, files: MonitorAttemptFiles, locale: Locale) {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(await artifacts.read(files.identity.scopeId, files.events!));
  return recent(text.split('\n').filter(Boolean).map(line => { const event = workerEventSchema.parse(JSON.parse(line)); return { atMs: event.atMs, event }; }), locale);
}

/** Install map: config layers (top-level section names only, never values), execution registry, model catalog, policy summary, memory. */
async function installMap(config: ResolvedConfig, env: Environment, ledger: MonitorMap | null, diagnostics: string[], scopeIds: readonly string[]): Promise<MonitorMap> {
  const keys = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value) ? Object.keys(value).sort() : [];
  const projectPath = productResourcePath(resolveProductLayout({ projectRoot: config.projectRoot, platform: 'posix' }), 'config');
  const project = await readJsonFile(projectPath); const globalPath = await resolveGlobalConfigReadPath(env);
  const global = await loadGlobalConfig({ env }).catch(() => { diagnostics.push('map-config-global-unavailable'); return null; });
  const environment = Object.entries(CONFIG_FIELDS).filter(([, field]) => field.environment.some(binding => binding.names.some(name => envValue(env, name) !== undefined)))
    .map(([key]) => key).sort();
  const registry = executionRegistrySchema.safeParse((config as unknown as { admission?: { registry?: unknown } | null }).admission?.registry);
  let policy: MonitorMap['policy'] = null, grant: RecoveryGrantState = 'unknown';
  try {
    const document = await new FilePolicySource({ path: productResourcePath(config.productLayout, 'policy'), bindingsPath: productResourcePath(config.productLayout, 'bindings'),
      ownerUid: userInfo().uid, maxBytes: config.inspection.policyMaxBytes }).load();
    const byResourceKind: Record<string, number> = {};
    for (const grant of document.grants) byResourceKind[grant.resource.kind] = (byResourceKind[grant.resource.kind] ?? 0) + 1;
    // Like `inspectPermissionMode`, only the caller's own modes are shown; other persons' modes stay in the authority document.
    const self = readLocalOsIdentity();
    const modes = (document.schemaVersion === 2 ? document.bindings.modes ?? [] : []).filter(entry => entry.principal.issuer === self.issuer && entry.principal.subject === self.subject);
    policy = Object.freeze({ grants: document.grants.length, byResourceKind: Object.freeze(byResourceKind), separationOfDuties: document.schemaVersion === 2 ? document.separationOfDuties.length : 0,
      // PRE-9 (b): a stored full-auto reads as full-auto only where its grant allows it now (the decision's reading); otherwise it is not in effect.
      permissionModes: Object.freeze(modes.map(entry => Object.freeze({ principal: `${entry.principal.issuer}/${entry.principal.subject}`,
        mode: entry.mode === 'full-auto' && entry.scopes.some(scopeId => fullAutoGrant(document, { ...self, scopeIds: [scopeId] }, scopeId).decision !== 'allow') ? 'standart' : entry.mode }))) });
    // S6R-6: the owner's standing continuation grant in every ledger scope (read for the local person only; an AI caller's view says "not read").
    grant = isAiPrincipal(self) ? 'unknown' : recoveryGrantState(document, { ...self, scopeIds: [...scopeIds] }, scopeIds, Date.now());
  } catch (error) { diagnostics.push('map-policy-unavailable:' + code(error)); }
  const recovery = recoveryModeState({ nervous: config.runRuntime.nervous.mode, recovery: config.runRuntime.recovery.mode }, grant);
  const rollout = recovery.recovery === 'off' ? null : await monitorRecoveryRollout(config, scopeIds).catch(error => { diagnostics.push('map-recovery-unavailable:' + code(error)); return null; });
  return Object.freeze({ models: ledger?.models ?? [], memory: { available: false }, recovery, ...(rollout ? { recoveryRollout: rollout } : {}),
    config: Object.freeze([{ layer: 'default' as const, path: null, sections: keys(createDefaultConfig()) },
      { layer: 'global' as const, path: globalPath, sections: keys(global) },
      { layer: 'project' as const, path: projectPath, sections: project.kind === 'ready' ? keys(project.value) : [] },
      { layer: 'environment' as const, path: null, sections: environment }]),
    registry: registry.success ? Object.freeze({ profiles: registry.data.profiles.map(value => ({ id: value.id, version: value.version, adapter: `${value.adapter.id}@${value.adapter.version}` })),
      kinds: registry.data.kinds.map(value => ({ kind: value.kind, profile: `${value.profile.id}@${value.profile.version}` })) }) : { profiles: [], kinds: [] },
    policy });
}
