import { randomUUID } from 'node:crypto';
import type { StartPermit, StartPermitAsk, StartPermitStatus, StartPermitTerms } from '#engine/index.js';
import { runQuerySchema, sensitivePlaces } from '#engine/index.js';
import { cliMode, formatBytes, formatClock } from '#surfaces/core/cli-human/index.js';
import { ErrorRegistry, EXIT_CODES, emit, shortId, t, terminalSafeText, type ExitCode, type Locale } from '#platform/index.js';
import type { RunCommandContext } from './context.js';
import { familyScope, runHumanIo, type RunHumanIo } from './run-human.js';

const COUNTS = ['--total', '--day', '--at-once', '--tasks'] as const;
const FLAGS: Readonly<Record<string, readonly string[]>> = { draw: ['--class', '--path', ...COUNTS, '--until', '--timezone', '--scope', '--lang'], status: ['--scope', '--lang'], withdraw: ['--keep', '--scope', '--lang'] };
const jobs = (ids: readonly string[]) => ids.map(shortId).join(', ');

/** The limit in words: the same lines on the card and in the status. */
function termLines(terms: StartPermitTerms | StartPermit, locale: Locale): string[] {
  const { delivery, folders, check } = terms;
  return [t('cli.permit.draw.classes', { classes: terms.workClasses.join(', ') }, locale), t('cli.permit.draw.counts', { total: terms.maxJobs, day: terms.maxJobsPerDay, once: terms.maxJobsAtOnce, tasks: terms.tasksPerJob }, locale),
    t('cli.permit.draw.until', { until: formatClock(terms.endsAt, locale, terms.timeZone), zone: terms.timeZone }, locale),
    ...(folders ? [t('cli.permit.draw.folders', {}, locale), ...folders.paths.map(path => `- ${path}`)] : []), // one line each: a name may hold a comma
    ...(check ? [t('cli.permit.draw.check', { id: terminalSafeText(check.id), version: check.version, command: terminalSafeText(check.command) }, locale)] : []),
    delivery ? t('cli.permit.draw.delivery', { target: delivery.target, classes: delivery.workClasses.join(', '), files: delivery.maxFiles, lines: delivery.maxLines, bytes: formatBytes(delivery.maxBytes, locale), reattempts: delivery.reattempts }, locale) : t('cli.permit.draw.noDelivery', {}, locale),
    ...(delivery ? [t('approval.plan.permit.sensitive', { places: sensitivePlaces(locale) }, locale), ...(delivery.addedPlaces ? [t('approval.plan.permit.added', { count: delivery.addedPlaces }, locale)] : [])] : [])];
}
function statusText(scope: string, view: Readonly<{ enabled: boolean; status: StartPermitStatus | null }>, otherService: boolean, locale: Locale): string {
  const { status } = view, service = otherService ? [t('cli.permit.status.otherService', {}, locale)] : []; if (!status) return [...service, ...(view.enabled ? [] : [t('cli.permit.status.off', {}, locale)]), t('cli.permit.status.none', { scope }, locale)].join('\n');
  const { permit, state } = status, who = { scope, person: permit.grantedBy.id };
  return [...service, ...(view.enabled ? [] : [t('cli.permit.status.off', {}, locale)]), state === 'active' ? t('cli.permit.status.active', who, locale) : state === 'withdrawn' ? t('cli.permit.status.withdrawn', who, locale) : state === 'restored' ? t('cli.permit.status.restored', who, locale) : state === 'no-folders' ? t('cli.permit.status.noFolders', who, locale) : t('cli.permit.status.expired', who, locale),
    ...(status.changed ?? []).map(what => what === 'registry' ? t('cli.permit.status.registryChanged', {}, locale) : t('cli.permit.status.deliveryChanged', {}, locale)),
    ...(status.asking ? [t('cli.permit.status.deliveryNarrowed', { classes: status.asking.join(', ') }, locale)] : []), ...termLines(permit, locale), t('cli.permit.status.used', { total: status.started, totalMax: permit.maxJobs, day: status.today, dayMax: permit.maxJobsPerDay, once: status.open.length, onceMax: permit.maxJobsAtOnce }, locale),
    ...(status.open.length ? [t('cli.permit.status.open', { runs: jobs(status.open) }, locale)] : [])].join('\n');
}
/** Owner 63: the limit's open jobs go to a safe stop through the ordinary cancellation, each at the revision it has now. One that cannot is named, never passed over. */
async function stopJobs(context: RunCommandContext, io: RunHumanIo, scopeId: string, runIds: readonly string[]): Promise<boolean> {
  let all = true;
  for (const runId of runIds) try {
    const { run } = await context.inspectRun!(io.root, runQuerySchema.parse({ schemaVersion: 1, scopeId, runId }), io.options);
    if (run?.state.kind === 'terminal') continue;
    if (!run) throw ErrorRegistry.createError('RUN_NOT_FOUND', { params: { run: runId } });
    await context.deliverRunCancellation!(io.root, { schemaVersion: 1, commandId: `cli-permit-withdraw-${randomUUID()}`, scopeId, runId, action: 'cancel', expectedRevision: run.revision }, io.options);
    io.print(t('cli.permit.withdraw.stopping', { run: runId }, io.locale));
  } catch (error) {
    all = false; const code = (error as { code?: unknown } | null)?.code;
    io.print(t('cli.permit.withdraw.notStopped', { scope: scopeId, run: runId, code: typeof code === 'string' ? code : 'UNKNOWN' }, io.locale));
  }
  return all;
}
/** Owner 375: `deckent permit draw|status|withdraw`. Only a person at a terminal draws or takes back; the composition checks that witness again before it seals. */
export async function startPermitCommand(argv: readonly string[], context: RunCommandContext, locale: Locale, usage: (flag?: string) => Error): Promise<void | ExitCode> {
  const typed = argv[1]?.startsWith('-') ? undefined : argv[1], action = typed ?? 'status', allowed = FLAGS[action]!, paths: string[] = [], values = new Map<string, string>(), set = new Set<string>();
  for (let i = typed ? 2 : 1; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--no-color') continue;
    if (arg === '--json' && action === 'status' || arg === '--delivery' && action === 'draw') { if (set.has(arg)) throw usage(arg); set.add(arg); continue; }
    if (!allowed.includes(arg)) throw usage();
    const value = argv[++i];
    if (arg === '--path') { if (!value || value.startsWith('--')) throw usage(arg); paths.push(value); continue; }
    if (values.has(arg) || !value || value.startsWith('--')) throw usage(arg); values.set(arg, value);
  }
  const root = context.root ?? process.cwd(), options = { env: context.env ?? process.env }, port = context.startPermit, person = cliMode(context).mode === 'interactive', json = set.has('--json');
  if (action !== 'status' && !person) throw ErrorRegistry.createError('AUTHORITY_WITNESS_REQUIRED', { params: { operation: argv.slice(0, 2).join(' ') } });
  if (!port) throw ErrorRegistry.createError('INVENTORY_UNAVAILABLE');
  let ask: StartPermitAsk | undefined;
  if (action === 'draw') {
    const [maxJobs, maxJobsPerDay, maxJobsAtOnce, tasksPerJob] = COUNTS.map(flag => { const value = values.get(flag); if (!value || !/^[1-9]\d{0,5}$/u.test(value)) throw usage(flag); return Number(value); }) as [number, number, number, number];
    const workClasses = values.get('--class')?.split(',').map(id => id.trim()) ?? [], until = values.get('--until');
    if (!workClasses.length || workClasses.some(id => !id)) throw usage('--class');
    if (!until) throw usage('--until');
    if (!paths.length) throw usage('--path');
    ask = { workClasses, paths, maxJobs, maxJobsPerDay, maxJobsAtOnce, tasksPerJob, until, timeZone: values.get('--timezone') ?? new Intl.DateTimeFormat().resolvedOptions().timeZone, delivery: set.has('--delivery') };
  }
  const io = person && !json ? await runHumanIo(context, locale) : undefined;
  const scope = await familyScope(context, { command: `deckent permit ${action}`, locale, explicit: values.get('--scope'), mutating: action !== 'status', interactive: !!io, ...(io ? { ask: io.ask } : {}) });
  // As with a job's own permit (F5): a closed or unanswered scope question says that nothing changed.
  if (!scope) { if (action !== 'status') io?.print(t('cli.permit.unchanged', {}, locale)); return EXIT_CODES.error; }
  const { scopeId } = scope;
  if (action === 'status') {
    const [view, build] = await Promise.all([port.status(root, scopeId, options), port.serviceBuild(root, options)]), mayUseEarlierPermits = build === 'other' || build === 'unknown';
    emit({ schemaVersion: 1, scopeId, ...view, service: { build, mayUseEarlierPermits } }, { json, ...(context.stdout ? { stdout: context.stdout } : {}), render: () => terminalSafeText(statusText(scopeId, view, mayUseEarlierPermits, locale)) });
    return;
  }
  const human = io!, card = async (title: string, body: readonly string[], yes: string, no: string, reviewToEnd = false) => await human.ask({ title, ...(reviewToEnd ? { reviewToEnd } : {}), body: body.map(line => terminalSafeText(line)), options: [{ id: 'yes', label: yes, role: 'yes' }, { id: 'no', label: no, role: 'no' }] }) === 'yes';
  if (ask) {
    const shown = await port.preview(root, { scopeId, ask }, options);
    if (!await card(t('cli.permit.draw.title', {}, locale), [t('cli.permit.draw.who', { scope: scopeId }, locale), ...termLines(shown, locale), t('cli.permit.draw.rest', {}, locale)], t('cli.permit.draw.yes', {}, locale), t('cli.permit.draw.no', {}, locale), true)) { human.print(t('cli.permit.unchanged', {}, locale)); return EXIT_CODES.error; }
    await port.draw(root, { scopeId, ask, shown }, options);
    human.print(t('cli.permit.draw.done', {}, locale));
    return;
  }
  if (!context.inspectRun || !context.deliverRunCancellation) throw ErrorRegistry.createError('INVENTORY_UNAVAILABLE');
  const { status } = await port.status(root, scopeId, options), named = values.get('--keep');
  if (!status) throw ErrorRegistry.createError('START_PERMIT_REFUSED', { locale, params: { reason: t('startPermit.reason.none', {}, locale) } });
  const { open, permit } = status;
  // A job to keep must be one of the open ones: a mistyped id would stop the job the person meant to keep.
  const keep = named === undefined ? undefined : open.filter(id => id === named || shortId(id) === named);
  if (keep && keep.length !== 1) throw ErrorRegistry.createError('RUN_NOT_FOUND', { params: { run: named! } });
  const stops = (ids: readonly string[]) => ids.filter(id => id !== keep?.[0]), stopping = stops(open);
  if (!await card(t('cli.permit.withdraw.title', {}, locale), [...termLines(permit, locale), t('cli.permit.withdraw.starts', {}, locale), ...(stopping.length ? [t('cli.permit.withdraw.cancels', { runs: jobs(stopping) }, locale)] : []), ...(keep ? [t('cli.permit.withdraw.keeps', { run: shortId(keep[0]!) }, locale)] : [])],
    t('cli.permit.withdraw.yes', {}, locale), t('cli.permit.withdraw.no', {}, locale))) { human.print(t('cli.permit.unchanged', {}, locale)); return EXIT_CODES.error; }
  // Exactly the limit on the card, or nothing. Its jobs are read after it is taken back: one that started while the card was open is stopped as well, as the card says.
  const left = stops(await port.withdraw(root, { scopeId, shown: { permitId: permit.permitId, digest: permit.digest } }, options).catch((error: unknown) => {
    if ((error as { code?: unknown } | null)?.code === 'APPROVAL_STALE') human.print(t('cli.permit.withdraw.stale', {}, locale));
    throw error;
  }));
  human.print(t('cli.permit.withdraw.done', {}, locale));
  return await stopJobs(context, human, scopeId, left) ? undefined : EXIT_CODES.error;
}
