import { open } from 'node:fs/promises';
import { resolve } from 'node:path';
import { auditListQuerySchema, auditVerifyQuerySchema, auditRefusalMatchesPolicy, modelInvocationQuerySchema, type AuditEvent, type AuditListView, type AuditVerifyQuery, type AuditVerification } from '#domain/index.js';
import { renderAuditStatus, renderAuditReason } from '#surfaces/core/doctor/index.js';
import { optionalField, emit, ErrorRegistry, EXIT_CODES, loadConfig, t, terminalSafeText, type ConfigLoadOptions, type ExitCode, type Locale } from '#platform/index.js';
import { commandLocale, readJsonInput } from '#surfaces/core/cli-kit/index.js';
import { formatAgo, formatClock } from '#surfaces/core/cli-human/index.js';
import type { AdminCommandContext } from './context.js';
import { adminSinks, askAdminCard } from './io.js';
export type AuditVerifyHandler = (root: string, query: AuditVerifyQuery, options: ConfigLoadOptions) => Promise<AuditVerification>;
const refusalCandidateSchema = modelInvocationQuerySchema.unwrap().pick({ invocationId: true, reference: true });
type RefusalCandidate = ReturnType<typeof refusalCandidateSchema.parse>;
type TargetResolution = 'verified-match' | 'not-resolvable';
type AuditCandidateView = AuditListView['records'][number] & Pick<AuditListView, 'related' | 'correlationLimited'> & { readonly targetResolution: TargetResolution };
export type AuditCandidateHandler = (root: string, input: { sequence: number; scopeId: string; candidate: RefusalCandidate }, options: ConfigLoadOptions) => Promise<AuditCandidateView | null>;
export type AuditRebaselineView = AuditVerification & { readonly policyDigest: string; readonly producersDigest: string };
export type AuditRebaselineHandler = (root: string, input: unknown, options: ConfigLoadOptions, confirm: (current: AuditRebaselineView) => Promise<boolean>) => Promise<AuditVerification | null>;

/** Owner CLI review 2026-10-19 (`audit`): the result, the last checkpoint in human time, and what this check can and cannot show. */
function renderVerification(result: AuditVerification, locale: Locale, now: number): string {
  const checkpoint = result.checkpoint?.checkpoint;
  return [t('cli.audit.result', { scope: terminalSafeText(result.scopeId), status: renderAuditStatus(result.status, locale), reason: renderAuditReason(result.reason, locale) }, locale),
    checkpoint ? t('cli.audit.lastCheckpoint', { ago: formatAgo(checkpoint.atMs, now, locale), sequence: checkpoint.sequence }, locale) : t('cli.audit.noCheckpoint', {}, locale),
    t('cli.audit.limit', {}, locale)].join('\n');
}
/** The witness into a new private file the person named; an existing file is never overwritten. */
async function exportCheckpoint(path: string, witness: AuditVerification['checkpoint']): Promise<string> {
  if (!witness) throw ErrorRegistry.createError('AUDIT_CHECKPOINT_EXPORT_EMPTY');
  const target = resolve(path);
  const handle = await open(target, 'wx', 0o600).catch((error: NodeJS.ErrnoException) => {
    throw ErrorRegistry.createError(error.code === 'EEXIST' ? 'AUDIT_CHECKPOINT_EXPORT_EXISTS' : 'AUDIT_CHECKPOINT_EXPORT_FAILED', { params: { path: terminalSafeText(target) } }); });
  try { await handle.writeFile(`${JSON.stringify(witness)}\n`); await handle.sync(); } finally { await handle.close(); }
  return target;
}
/**
 * `deckent audit verify [--scope <id>] [--checkpoint <file|->] [--export-checkpoint [<file>]] [--json]`: read-only verification. A pull export
 * without a file is stdout JSON (the caller owns custody, as before); with a file it is written there (0600, never over an existing file) and
 * the path is reported. Anything but `match` exits non-zero.
 */
export async function auditCommand(argv: readonly string[], context: AdminCommandContext): Promise<ExitCode> {
  if (argv[1] === 'rebaseline') return rebaselineCommand(argv, context);
  if (argv[1] === 'list' || argv[1] === 'show') return auditListCommand(argv, context);
  if (argv[1] !== 'verify' || !context.verifyAudit) throw ErrorRegistry.createError('CLI_USAGE');
  const values = new Map<string, string>(); let json = false, exporting = false, exportFile: string | undefined;
  for (let i = 2; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--json' && !json) { json = true; continue; }
    if (arg === '--export-checkpoint' && !exporting) { exporting = true; const file = argv[i + 1]; if (file !== undefined && !file.startsWith('-')) { exportFile = file; i++; } continue; }
    if (arg === '--no-color') continue;
    if (!['--scope', '--lang', '--checkpoint'].includes(arg) || values.has(arg)) throw ErrorRegistry.createError('CLI_USAGE');
    const value = argv[++i]; if (!value || value.startsWith('--')) throw ErrorRegistry.createError('CLI_USAGE'); values.set(arg, value);
  }
  if (exporting && values.has('--checkpoint')) throw ErrorRegistry.createError('CLI_USAGE');
  const root = context.root ?? process.cwd(), env = context.env ?? process.env, config = await loadConfig(root, { env });
  const locale = commandLocale(context, values.get('--lang'));
  const scopeId = values.get('--scope') ?? (config.terminal as { scopeId?: string } | undefined)?.scopeId;
  if (!scopeId) throw ErrorRegistry.createError('TERMINAL_SCOPE_REQUIRED');
  const source = values.get('--checkpoint'), witness = source ? await readJsonInput(source, config.cli.graphInputMaxBytes,
    { limit: 'CLI_USAGE', invalid: 'CLI_USAGE', tty: 'CLI_USAGE', unavailable: 'CLI_USAGE' }, context.stdin) : undefined;
  const parsed = auditVerifyQuerySchema.safeParse({ schemaVersion: 1, scopeId, ...(source ? { witness } : {}) });
  if (!parsed.success) throw ErrorRegistry.createError('CLI_USAGE');
  const result = await context.verifyAudit(root, parsed.data, { env });
  if (exportFile !== undefined) {
    const saved = await exportCheckpoint(exportFile, result.checkpoint);
    emit({ schemaVersion: 1, exported: saved, sequence: result.checkpoint!.checkpoint.sequence }, { json, ...adminSinks(context),
      render: () => t('cli.audit.exported', { path: terminalSafeText(saved), sequence: result.checkpoint!.checkpoint.sequence }, locale) });
  } else emit(exporting ? result.checkpoint : result, { json: exporting || json, ...adminSinks(context), render: () => renderVerification(result, locale, Date.now()) });
  return result.status === 'match' ? EXIT_CODES.success : EXIT_CODES.error;
}

/** `deckent audit rebaseline --scope <id> --reason <text>`: one card shows the current state, the reason and what becomes the new baseline;
 * only an explicit "apply" writes. Composition refuses MCP, socket peers and any caller that is not an attested local terminal first. */
async function rebaselineCommand(argv: readonly string[], context: AdminCommandContext): Promise<ExitCode> {
  if (!context.rebaselineAudit) throw ErrorRegistry.createError('CLI_USAGE');
  const values = new Map<string, string>(); let json = false;
  for (let i = 2; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--json' && !json) { json = true; continue; }
    if (arg === '--no-color') continue;
    if (!['--scope', '--lang', '--reason'].includes(arg) || values.has(arg)) throw ErrorRegistry.createError('CLI_USAGE');
    const value = argv[++i]; if (!value || value.startsWith('--')) throw ErrorRegistry.createError('CLI_USAGE'); values.set(arg, value);
  }
  const root = context.root ?? process.cwd(), env = context.env ?? process.env, config = await loadConfig(root, { env });
  const locale = commandLocale(context, values.get('--lang'));
  const scopeId = values.get('--scope') ?? (config.terminal as { scopeId?: string } | undefined)?.scopeId, reason = values.get('--reason');
  if (!scopeId) throw ErrorRegistry.createError('TERMINAL_SCOPE_REQUIRED');
  if (!reason?.trim()) throw ErrorRegistry.createError('CLI_USAGE');
  const result = await context.rebaselineAudit(root, { schemaVersion: 1, scopeId, reason }, { env }, async current => {
    const [title, ...body] = t('cli.audit.rebaseline.card', { scope: terminalSafeText(scopeId), status: renderAuditStatus(current.status, locale), reason: renderAuditReason(current.reason, locale),
      text: terminalSafeText(reason), head: current.head?.sequence ?? 0, headDigest: current.head?.digest.slice(0, 12) ?? '—', policy: current.policyDigest.slice(0, 12),
      producers: current.producersDigest.slice(0, 12) }, locale).split('\n');
    return await askAdminCard(context, locale, { title: title!, body, options: [{ id: 'apply', label: t('cli.audit.rebaseline.apply', {}, locale), role: 'yes' },
      { id: 'cancel', label: t('cli.admin.card.cancel', {}, locale), role: 'no' }] }) === 'apply';
  });
  if (!result) { emit(t('cli.audit.rebaseline.declined', {}, locale), { level: 'error', ...adminSinks(context) }); return EXIT_CODES.error; }
  emit(result, { json, ...adminSinks(context), render: () => t('cli.audit.rebaseline.done', { scope: terminalSafeText(result.scopeId), sequence: result.checkpoint?.checkpoint.sequence ?? 0,
    head: result.head?.sequence ?? 0 }, locale) });
  return result.status === 'match' ? EXIT_CODES.success : EXIT_CODES.error;
}

function refusalSource(source: 'deckent-decision' | 'cli-reported' | 'adapter-reported', locale: Locale): string {
  return { 'deckent-decision': t('cli.audit.refusal.source.deckent-decision', {}, locale),
    'cli-reported': t('cli.audit.refusal.source.cli-reported', {}, locale), 'adapter-reported': t('cli.audit.refusal.source.adapter-reported', {}, locale) }[source];
}
function refusalOperation(operation: 'read' | 'write' | 'execute' | 'invoke' | 'connect' | 'authority', locale: Locale): string {
  return { read: t('cli.audit.refusal.operation.read', {}, locale), write: t('cli.audit.refusal.operation.write', {}, locale),
    execute: t('cli.audit.refusal.operation.execute', {}, locale), invoke: t('cli.audit.refusal.operation.invoke', {}, locale),
    connect: t('cli.audit.refusal.operation.connect', {}, locale), authority: t('cli.audit.refusal.operation.authority', {}, locale) }[operation];
}
type RebindSubject = Extract<AuditEvent['subject'], { kind: 'installation-rebind' }>;
function rebindRow(subject: RebindSubject, locale: Locale): string {
  const part = { source: t('cli.audit.rebind.part.source', {}, locale), target: t('cli.audit.rebind.part.target', {}, locale) }[subject.part];
  const phase = { intent: t('cli.audit.rebind.phase.intent', {}, locale), succeeded: t('cli.audit.rebind.phase.succeeded', {}, locale),
    failed: t('cli.audit.rebind.phase.failed', {}, locale), uncertain: t('cli.audit.rebind.phase.uncertain', {}, locale) }[subject.phase];
  if (subject.transition === 'new') return [subject.kind, part, phase, t('cli.audit.rebind.transition.new', {}, locale)].join(' · ');
  const change = subject.class === null ? t('cli.audit.rebind.class.none', {}, locale) : {
    'device-only': t('cli.audit.rebind.class.device-only', {}, locale), moved: t('cli.audit.rebind.class.moved', {}, locale) }[subject.class];
  const basis = subject.admission === null ? t('cli.audit.rebind.noBasis', {}, locale) : {
    'open-class': t('cli.identity.basis.open-class', {}, locale), 'human-tty': t('cli.identity.basis.human-tty', {}, locale),
    'macos-plain': t('cli.identity.basis.macos-plain', {}, locale), 'ai-policy': t('cli.identity.basis.ai-policy', {}, locale) }[subject.admission.basis];
  return t('cli.audit.rebind.row', { kind: subject.kind, part, phase, class: change, basis }, locale);
}
function rebindDetails(subject: RebindSubject, locale: Locale): string[] {
  return [...(subject.admission?.basis === 'ai-policy' ? [t('cli.audit.rebind.policy', { rule: subject.admission.ruleId, revision: subject.admission.policyRevision }, locale)] : []),
    ...(subject.failure === null ? [] : [t('cli.audit.rebind.failure', { code: subject.failure }, locale)]),
    ...(subject.projectId === null ? [] : [t('cli.audit.rebind.project', { id: subject.projectId }, locale)]),
    t('cli.audit.rebind.opaque', {}, locale)].map(terminalSafeText);
}
/** BeUser S-04: one audit record in words: its number, local time, who, what (the subject kind and its action when it names one) and the policy revision. */
function auditLine(record: AuditListView['records'][number], locale: Locale, peers: AuditListView['records'] = []): string {
  const subject = record.event.subject, { kind, action: named } = subject as { kind: string; action?: unknown };
  let what = typeof named === 'string' ? `${kind} (${named})` : kind;
  if (subject.kind === 'access-refusal-summary') what = t('cli.audit.refusal.row', { kind, operation: refusalOperation(subject.operationClass, locale),
    source: refusalSource(subject.decisionSource, locale), role: subject.target.role }, locale);
  if (subject.kind === 'installation-rebind') {
    what = rebindRow(subject, locale);
    if (subject.transition === 'keep') what += ` · ${t('cli.audit.rebind.transition.keep', {}, locale)}`;
    if (subject.attachments) what += ` · ${t('cli.audit.rebind.waiting', { count: subject.attachments.waiting }, locale)}`;
    else if (subject.changedFields.some(field => field.startsWith('source.'))) what += ` · ${t('cli.audit.rebind.unrecorded', {}, locale)}`;
  }
  const joined = [...new Map(peers.map(peer => [peer.sequence, peer])).values()].filter(peer => auditRefusalMatchesPolicy(record.event, peer.event) || auditRefusalMatchesPolicy(peer.event, record.event));
  if (joined.length) what += ` · ${t('cli.audit.refusal.joined', { sequences: joined.map(peer => `#${peer.sequence}`).join(', ') }, locale)}`;
  return t('cli.audit.list.row', { sequence: record.sequence, at: formatClock(record.event.atMs, locale), who: terminalSafeText(`${record.event.principal.issuer}/${record.event.principal.subject}`),
    what: terminalSafeText(what), policy: terminalSafeText(record.event.policyRevision) }, locale);
}
/**
 * `deckent audit list [--scope <id>] [--after <n>] [--limit <n>] [--json]` and `deckent audit show <n>` (BeUser S-04): read the scope's sealed audit
 * log (who did what, when), verified page by page; `--json` is the export (every field of each sealed event). Read only, the `approval/inspect` cell.
 */
async function auditListCommand(argv: readonly string[], context: AdminCommandContext): Promise<ExitCode> {
  const { listAudit } = context;
  if (!listAudit) throw ErrorRegistry.createError('CLI_USAGE');
  const show = argv[1] === 'show', values = new Map<string, string>(); let json = false, start = 2;
  if (show) { if (!/^[1-9]\d{0,15}$/u.test(argv[2] ?? '')) throw ErrorRegistry.createError('CLI_USAGE', { params: { command: t('cli.audit.list.command', { action: argv[1]! }, commandLocale(context)), flag: '<n>' } }); start = 3; }
  for (let i = start; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--json' && !json) { json = true; continue; }
    if (arg === '--no-color') continue;
    if (!['--scope', '--lang', ...(show ? ['--candidate'] : ['--after', '--limit'])].includes(arg) || values.has(arg)) throw ErrorRegistry.createError('CLI_USAGE');
    const value = argv[++i]; if (!value || value.startsWith('--')) throw ErrorRegistry.createError('CLI_USAGE'); values.set(arg, value);
  }
  const root = context.root ?? process.cwd(), env = context.env ?? process.env, config = await loadConfig(root, { env }), locale = commandLocale(context, values.get('--lang'));
  const source = values.get('--candidate'), explicitScope = values.get('--scope'), sequence = Number(argv[2]);
  if (source !== undefined && (!context.showAuditCandidate || !auditListQuerySchema.safeParse({ schemaVersion: 1, scopeId: explicitScope }).success
    || !Number.isSafeInteger(sequence))) throw ErrorRegistry.createError('CLI_USAGE');
  const scopeId = explicitScope ?? (config.terminal as { scopeId?: string } | undefined)?.scopeId;
  if (!scopeId) throw ErrorRegistry.createError('TERMINAL_SCOPE_REQUIRED');
  const number = (flag: string) => { const raw = values.get(flag); if (raw === undefined) return undefined; if (!/^\d{1,15}$/u.test(raw)) throw ErrorRegistry.createError('CLI_USAGE', { params: { command: t('cli.audit.list.command', { action: 'list' }, locale), flag } }); return Number(raw); };
  const after = show ? sequence - 1 : number('--after') ?? 0, limit = show ? 1 : number('--limit');
  const list = () => listAudit(root, { schemaVersion: 1, scopeId, after, ...optionalField('limit', limit) }, { env });
  if (show) {
    let candidateView: AuditCandidateView | null | undefined;
    if (source !== undefined) {
      const raw = await readJsonInput(source === '-' ? source : resolve(root, source), config.cli.invocationInputMaxBytes,
        { limit: 'CLI_USAGE', invalid: 'CLI_USAGE', tty: 'CLI_USAGE', unavailable: 'CLI_USAGE' }, context.stdin);
      const locator = refusalCandidateSchema.safeParse(raw);
      if (!locator.success) throw ErrorRegistry.createError('CLI_USAGE');
      candidateView = await context.showAuditCandidate!(root, { sequence, scopeId, candidate: locator.data }, { env });
    }
    const view = candidateView === undefined ? await list() : candidateView;
    const record = view && ('records' in view ? view.records[0] : { sequence: view.sequence, event: view.event });
    if (!record || record.sequence !== sequence) throw ErrorRegistry.createError('AUDIT_RECORD_NOT_FOUND', { params: { sequence: argv[2]!, scope: terminalSafeText(scopeId) } });
    const related = view?.related, limited = view?.correlationLimited, resolution = candidateView?.targetResolution;
    emit({ ...record, ...optionalField('related', related), ...optionalField('correlationLimited', limited), ...optionalField('targetResolution', resolution) },
      { json, ...adminSinks(context), render: () => {
        const subject = record.event.subject;
        return [auditLine(record, locale, related),
          ...(subject.kind === 'installation-rebind' ? rebindDetails(subject, locale) : []),
          ...(subject.kind === 'access-refusal-summary' ? [subject.countBasis === 'at-least' ? t('cli.audit.refusal.countAtLeast', { count: subject.count }, locale) : t('cli.audit.refusal.countExact', { count: subject.count }, locale),
            ...(resolution === undefined && subject.target.identity === null ? [t('cli.audit.refusal.unresolved', {}, locale)] : []),
            refusalSource(subject.decisionSource, locale)] : []),
          ...(resolution === undefined ? [] : [resolution === 'verified-match'
            ? t('cli.audit.refusal.verifiedMatch', {}, locale) : t('cli.audit.refusal.unresolved', {}, locale)]),
          terminalSafeText(JSON.stringify(record, null, 2)),
          ...(related ?? []).flatMap(peer => [auditLine(peer, locale, [record]), terminalSafeText(JSON.stringify(peer, null, 2))]),
          ...(limited ? [t('cli.audit.refusal.correlationLimited', {}, locale)] : [])].join('\n');
      } });
    return EXIT_CODES.success;
  }
  const view = await list();
  emit(view, { json, ...adminSinks(context), render: () => [t('cli.audit.list.head', { scope: terminalSafeText(scopeId) }, locale),
    ...(view.records.length ? view.records.map(record => auditLine(record, locale, [...view.records, ...(view.related ?? [])])) : [t('cli.audit.list.none', {}, locale)]),
    ...(view.correlationLimited ? [t('cli.audit.refusal.correlationLimited', {}, locale)] : []),
    view.next === null ? t('cli.audit.list.end', {}, locale) : t('cli.audit.list.next', { scope: terminalSafeText(scopeId), after: view.next }, locale)].join('\n') });
  return EXIT_CODES.success;
}
