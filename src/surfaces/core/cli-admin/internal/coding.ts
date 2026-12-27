import { resolve } from 'node:path';
import { isCodedError, ErrorRegistry, shellCommand, shellWord, activationLine, emit, headlessGovernedUseText, loadConfig, t, terminalSafeText, type ConfigLoadOptions, type DeckentConfig, type ExitCode, type Locale } from '#platform/index.js';
import { NATIVE_CLI_HEADLESS_ADAPTER_ID, NATIVE_CLI_WORKER_ADAPTER_ID, NATIVE_NODE_DEPENDENCY_LAYOUT, nativeCliWorkerWrapperSchema, executionProfileDefinitionSchema, executionRegistrySchema, resolveTaskWorkClass, type ExecutionProfileDefinition, type WorkClassRegistry } from '#domain/index.js';
import { ModelBindingApplication, affectedToolchainProfiles, configWriteOperation, configuredInvocationProfiles, modelInvocationProfileDigest, permitKinds } from '#engine/index.js';
import { commandLocale, readJsonInput } from '#surfaces/core/cli-kit/index.js';
import { reviewVerificationInput, askCliCard, cliMode, cliTableStyle, renderCliTable, type CliCardOption } from '#surfaces/core/cli-human/index.js';
import type { AdminCommandContext } from './context.js';
import { codingInstructionsCommand } from './worker-instructions.js';
import { assessPoolReadiness } from './pool.js';

export type CodingProfilePreparationHandler = (input: unknown) => Readonly<{
  schemaVersion: 1; profile: ExecutionProfileDefinition; activation: 'not-activated';
}>;

/** Flags of one `coding` call: switches once each, valued flags once each with a value; anything else is a usage error. */
function readFlags(argv: readonly string[], from: number, allowed: readonly string[]) {
  const values = new Map<string, string>(), flags = new Set<string>();
  for (let i = from; i < argv.length; i++) {
    const flag = argv[i]!;
    if (['--json', '--preview', '--apply', '--docker', '--node-dependencies', '--inspect-dependencies', '--produce-dependencies', '--allow-dependencies', '--withdraw-dependencies'].includes(flag) && allowed.includes(flag) && !flags.has(flag)) { flags.add(flag); continue; }
    if (!allowed.includes(flag) || values.has(flag) || flags.has(flag)) throw ErrorRegistry.createError('CLI_USAGE');
    const value = argv[++i];
    if (!value || value.startsWith('--')) throw ErrorRegistry.createError('CLI_USAGE');
    values.set(flag, value);
  }
  return { values, flags };
}
const sinksOf = (context: AdminCommandContext) => ({ ...(context.stdout ? { stdout: context.stdout } : {}), ...(context.stderr ? { stderr: context.stderr } : {}) });
const shortImage = (image: string | null | undefined) => image ? image.replace(/^sha256:/u, '').slice(0, 12) : '-';
const runtimeLabel = (subscription: boolean, locale: Locale) => subscription ? t('coding.runtime.subscription', {}, locale) : t('coding.runtime.docker', {}, locale);
type Pins = ReturnType<typeof affectedToolchainProfiles>;
type Connection = ReturnType<typeof configuredInvocationProfiles>[number];
/** R8b/R8c: a connection's CLI comes from the native agent registry through the host (the engine still checks it); the subscription list also shows the reusable scoped id. */
type CliOf = (row: Connection) => string | null;
const cliOf = (context: AdminCommandContext): CliOf => row => context.workerCliOf?.(row.protocol.family) ?? null;
const connectionLabel = (cli: CliOf, row: Connection | undefined) => row ? `${cli(row) ?? row.reference.providerId} · ${row.reference.modelId}` : '-';

export async function codingCommand(argv: readonly string[], context: AdminCommandContext): Promise<void | ExitCode> {
  if (argv[1] === 'template') return codingTemplateCommand(argv, context);
  if (argv[1] === 'instructions') return codingInstructionsCommand(argv, context);
  const help = argv.length === 2 && (argv[1] === '--help' || argv[1] === '-h');
  // C-SETUP (review §coding): bare `deckent coding` reads this installation's coding profiles; it is never a usage error.
  if (!help && (argv[1] === undefined || argv[1].startsWith('--'))) return codingList(argv, context);
  if (!help && argv[1] !== 'prepare') throw ErrorRegistry.createError('CLI_USAGE');
  const { values, flags } = help ? { values: new Map<string, string>(), flags: new Set<string>() } : readFlags(argv, 2, ['--json', '--input', '--lang']);
  const locale = commandLocale(context, values.get('--lang')), source = values.get('--input'), sinks = sinksOf(context);
  if (help) { emit(t('coding.help', {}, locale), sinks); return; }
  if (!source || !context.prepareCodingProfile) throw ErrorRegistry.createError('CLI_USAGE');
  const root = context.root ?? process.cwd();
  const config = await loadConfig(root, { env: context.env ?? process.env });
  const input = await readJsonInput(source === '-' ? source : resolve(root, source), config.installation.profileMaxBytes,
    { limit: 'CLI_CODING_INPUT_LIMIT', invalid: 'CLI_CODING_INPUT_INVALID', tty: 'CLI_CODING_INPUT_TTY', unavailable: 'CLI_CODING_INPUT_UNAVAILABLE' }, context.stdin);
  preparationShape(input, locale);
  const result = context.prepareCodingProfile(input);
  // The output is a preparation artifact, never evidence that a worker was started.
  emit(result, { ...sinks, json: flags.has('--json'), render: value => JSON.stringify(value, null, 2) });
}

/** The preparation document's envelope (`schemaVersion`, `template`, `invocation`): the first field that does not fit is named before the
 * preparation runs; the invocation's own details stay with the preparation (its typed error). */
function preparationShape(input: unknown, locale: Locale): void {
  const fail = (field: string): never => { throw ErrorRegistry.createError('CLI_CODING_PREPARE_FIELD_INVALID', { params: { field }, locale }); };
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('schemaVersion');
  const document = input as Record<string, unknown>;
  const extra = Object.keys(document).find(key => !['schemaVersion', 'template', 'invocation'].includes(key));
  if (extra) fail(extra);
  if (document['schemaVersion'] !== 1) fail('schemaVersion');
  const template = executionProfileDefinitionSchema.safeParse(document['template']);
  if (!template.success) fail(['template', ...template.error.issues[0]?.path ?? []].join('.'));
  if (!document['invocation'] || typeof document['invocation'] !== 'object' || Array.isArray(document['invocation'])) fail('invocation');
}

/** The connection binding a coding profile names (a v2 template's `worker`, a connected worker's wrapper `binding`): one reader for list and template. */
const workerBinding = (profile: ExecutionProfileDefinition | undefined) => (profile?.adapter.id === NATIVE_CLI_WORKER_ADAPTER_ID
  ? nativeCliWorkerWrapperSchema.safeParse(profile.parameters).data?.binding : profile?.parameters['worker']) as { profileDigest?: string; connectionId?: string; protocolFamily?: string;
    definition?: { ownerUid?: unknown; configDir?: unknown; executable?: unknown; sourceBinding?: { scopeId?: unknown } } } | undefined;
/** The login a binding or profile runs on (owner uid, login dir, executable): the rule a Run's pin uses to find the login's current profile. */
const loginOf = (definition: unknown) => { const value = definition as { ownerUid?: unknown; configDir?: unknown; executable?: unknown } | null | undefined;
  return value ? JSON.stringify([value.ownerUid, value.configDir, value.executable]) : null; };
/** The coding profiles task kinds run on: kind, profile, provider and CLI pin, image. Read from the admission registry only. */
/** The connected profiles whose catalog binding is the current declared one (the resolver's catalog check), read once for a listing. */
/** A profile's identity is the pair (scope, id). */
const scopedKey = (row: Pick<Connection, 'scopeId' | 'id'>) => JSON.stringify([row.scopeId, row.id]);
async function currentlyBound(config: DeckentConfig, connections: readonly Connection[]): Promise<ReadonlySet<string>> {
  const catalog = new ModelBindingApplication({ read: async () => config.provider_catalog });
  const bound = await Promise.all(connections.map(row => catalog.inspect(row.reference).then(found => found.status === 'declared' && found.binding.digest === row.bindingDigest, () => false)));
  return new Set(connections.filter((_, index) => bound[index]).map(scopedKey));
}
/** `labels` (optional): each kind's connection as people see it: the resolved profile's CLI · model, or only the login (CLI · login dir) when no
 * single profile is provable; never another scope's profile picked by its id alone. */
function codingProfiles(config: DeckentConfig, pins: Pins, connections: readonly Connection[], bound: ReadonlySet<string> = new Set(),
  labels?: Readonly<{ cli: CliOf; into: Map<string, string> }>) {
  const registry = executionRegistrySchema.safeParse(config.admission?.registry);
  if (!registry.success) return [];
  const byDigest = new Map(connections.map(row => [modelInvocationProfileDigest(row), row]));
  return registry.data.kinds.map(kind => {
    const profile = registry.data.profiles.find(row => row.id === kind.profile.id && row.version === kind.profile.version);
    const worker = workerBinding(profile);
    // A binding older than its login's current profile still runs on that login (the Run pins it). It names that profile only when exactly one
    // is provable: the binding's scope, the headless adapter, its family and login, and a current catalog binding; else only the login identity.
    const scope = worker?.definition?.sourceBinding?.scopeId;
    const sameLogin = worker ? connections.filter(row => bound.has(scopedKey(row)) && row.scopeId === scope && row.adapter.id === NATIVE_CLI_HEADLESS_ADAPTER_ID
      && row.protocol.family === worker.protocolFamily && loginOf(row.adapter.definition) === loginOf(worker.definition)) : [];
    const resolved = worker ? (worker.profileDigest ? byDigest.get(worker.profileDigest) : undefined) ?? (sameLogin.length === 1 ? sameLogin[0] : undefined) : undefined;
    const connection = worker ? resolved?.id ?? worker.connectionId ?? null : null;
    const pin = pins.find(item => item.profile.id === kind.profile.id && item.profile.version === kind.profile.version);
    const login = typeof worker?.definition?.configDir === 'string' ? worker.definition.configDir : null;
    // The CLI only: its model is the binding's anchor, not what workers run on (the scope's active worker models, listed under the table).
    if (labels && worker) labels.into.set(kind.kind, resolved ? labels.cli(resolved) ?? resolved.reference.providerId : login ? `${pin?.provider ?? '-'} · ${login}` : '-');
    return { kind: kind.kind, profile: { id: kind.profile.id, version: kind.profile.version }, provider: pin?.provider ?? null, cliVersion: pin?.cliVersion ?? null,
      imageId: worker ? null : pin?.imageId ?? null, runtime: worker ? 'subscription' as const : 'container' as const, connection };
  });
}
async function codingList(argv: readonly string[], context: AdminCommandContext): Promise<void> {
  const { values, flags } = readFlags(argv, 1, ['--json', '--lang']);
  const locale = commandLocale(context, values.get('--lang'));
  const root = context.root ?? process.cwd(), options = { env: context.env ?? process.env, heal: false };
  const config = await loadConfig(root, options);
  const workerKinds = await context.inspectWorkerKinds?.(root, options);
  const all = configuredInvocationProfiles(config), labels = new Map<string, string>();
  const profiles = codingProfiles(config, affectedToolchainProfiles(config), all, await currentlyBound(config, all), { cli: cliOf(context), into: labels }), configured = config.execution?.docker?.imageId ?? null;
  const scopeId = (config['terminal'] as { scopeId?: string } | undefined)?.scopeId;
  const pool = await assessPoolReadiness(root, context, options, config.admission, scopeId);
  // The same source and wording as the /setup coding card: the scope's allowed channels' active models, the activation worker admission enforces.
  const catalog = scopeId ? await context.inspectModelCatalog?.(root, { schemaVersion: 1, scopeId }, options).catch(() => null) : null;
  const activeWorkerModels = catalog ? catalog.channels.filter(channel => channel.access === 'allowed')
    .flatMap(channel => channel.activation?.state !== 'active' ? [] : channel.models.filter(model => model.activation?.state === 'active').map(model => `${channel.channelId}/${model.modelId}`)) : null;
  // The configured image runs none of the admitted CLIs: `coding template` without `--image` would find no toolchain there.
  const subscriptions: { profile: Connection; governedUse: 'outside-installation' | 'unverified' | undefined }[] = [];
  for (const profile of all.filter(row => row.adapter.id === NATIVE_CLI_HEADLESS_ADAPTER_ID)) {
    const { scopeId, reference } = profile;
    const observed = await context.inspectModelActivation?.(root, { schemaVersion: 1, scopeId, reference }, options).catch(() => null);
    subscriptions.push({ profile, governedUse: observed ? observed.governedUse : 'unverified' });
  }
  const connections = subscriptions.map(({ profile, governedUse }) => ({ id: profile.id, scopeId: profile.scopeId, protocolFamily: profile.protocol.family,
    ...(governedUse ? { governedUse } : {}) }));
  const missingPool = pool.status === 'missing' || pool.status === 'unconfigured';
  const unused = configured !== null && profiles.some(row => row.runtime === 'container' && row.provider) && !profiles.some(row => row.imageId === configured);
  emit({ schemaVersion: 1 as const, profiles, connections, configuredImageId: configured, workerKinds: workerKinds ?? null,
    ...(missingPool ? { poolStatus: pool.status } : {}) }, { ...sinksOf(context), json: flags.has('--json'), render: data => {
    const available = t('coding.connections', { connections: subscriptions.map(({ profile }) =>
      `${connectionLabel(cliOf(context), profile)} · ${shellCommand(['--scope', profile.scopeId, '--connection', profile.id])}`).join('\n') || '-' }, locale);
    const limits = subscriptions.flatMap(({ profile, governedUse }) => {
      if (!governedUse) return [];
      const connection = connectionLabel(cliOf(context), profile);
      if (governedUse === 'unverified') return [`${connection} · ${t('coding.connections.unverified', { scope: profile.scopeId }, locale)}`];
      const limit = headlessGovernedUseText(locale, profile.reference.providerId);
      return [`${connection} (${profile.scopeId}) · ${limit.text}`, limit.next];
    });
    if (missingPool) limits.push(t('doctor.firstWorker.pool', {}, locale), pool.status === 'missing' && scopeId ? `deckent init pool --scope ${shellWord(scopeId)} --preview` : t('doctor.firstWorker.poolNext', {}, locale));
    if (!data.profiles.length) return [t('clisetup.coding.none', {}, locale), available, ...limits].join('\n');
    const columns = t('coding.columns', {}, locale).split('|').map((header, index) => ({ header, shrink: index === 1 }));
    return [t('clisetup.coding.title', { count: data.profiles.length }, locale),
      renderCliTable(columns, data.profiles.map(row => [row.kind, `${row.profile.id}@${row.profile.version}`, row.provider ?? '-', row.cliVersion ?? '-', shortImage(row.imageId), runtimeLabel(row.runtime === 'subscription', locale), labels.get(row.kind) ?? '-']),
        cliTableStyle(context)),
      ...(activeWorkerModels && data.profiles.some(row => row.runtime === 'subscription') ? [t('setup.work.kindSubscription', { active: activeWorkerModels.join(', ') || '—' }, locale)] : []),
      t('clisetup.coding.configuredImage', { image: shortImage(configured) }, locale), ...(unused ? [t('clisetup.coding.imageUnused', {}, locale)] : []),
      ...(data.workerKinds ?? []).flatMap(row => row.notRunnable ? [t('worker.kind.docker-login-closed', { kind: row.kind }, locale), ...(row.rebind ? [t('worker.kind.rebind', { kind: row.kind }, locale)] : [])] // owner 114, as doctor
        : row.reason ? [row.reason === 'image-missing' ? t('worker.kind.image-missing', { kind: row.kind }, locale) : t('worker.kind.image-unverified', { kind: row.kind }, locale),
        row.rebind ? t('worker.kind.rebind', { kind: row.kind }, locale) : t('worker.kind.restore', { kind: row.kind }, locale)] : []),
      available, ...limits, t('clisetup.coding.next', {}, locale)].join('\n');
  } });
}

type TemplateRequest = { provider: string; kind: string; image?: string; connection?: string; detach?: boolean; discovery?: string; nodeDependencies?: true; workClass?: string; apply: boolean; digest?: string };
export type CodingTemplateHandler = (root: string, input: TemplateRequest,
  options: ConfigLoadOptions) => Promise<{ status: 'preview' | 'applied' | 'unchanged'; profile: ExecutionProfileDefinition; kind: unknown;
    registry: { revision: string; workClasses?: WorkClassRegistry | undefined }; workClass?: Readonly<{ classId: string | null; previousClassId: string | null }>; expect: string | null; connection?: string | null; digest: string; write: unknown; execution?: { git: { gitExecutable: string } }; workerActivation?: import('#platform/index.js').WorkerActivationOutcome }>;
type TemplateResult = Awaited<ReturnType<CodingTemplateHandler>>;
type DependencyDigests = Readonly<{ listDigest: string; lockfileDigest: string }>;
type PreparedDependencies = { kind: 'prepared'; written?: string; project: string; workTarget: string; platform: string; layout: typeof NATIVE_NODE_DEPENDENCY_LAYOUT;
  manifest: { entries: readonly Readonly<{ path: string; kind: string; size: number; mode: number; digest: string | null; target?: string; rules?: readonly string[] }>[] } } & DependencyDigests;
export type CodingDependenciesHandler = (root: string, scopeId: string, options: ConfigLoadOptions, runId?: string) => Promise<PreparedDependencies |
  { kind: 'run'; rows: readonly (Readonly<{ taskId: string; checkoutMount: string | null;
    decision?: { person: string; decidedAt: number; decisionId: string; version: number; retirement?: { reason: 'version-changed'; at: number } } }> & DependencyDigests)[] }>;
export type ProduceCodingDependenciesHandler = (root: string, scopeId: string, options: ConfigLoadOptions, cache?: string) => Promise<PreparedDependencies>;

async function inspectDependencies(root: string, config: DeckentConfig, values: Map<string, string>, flags: Set<string>, context: AdminCommandContext, locale: Locale) {
  const producing = flags.has('--produce-dependencies'), mode = producing ? '--produce-dependencies' : '--inspect-dependencies';
  const handler = producing ? context.produceCodingDependencies : context.inspectCodingDependencies, flag = producing ? '--npm-cache' : '--run';
  if (!handler || [...values.keys()].some(key => !['--scope', flag, '--lang'].includes(key)) || [...flags].some(key => !['--json', mode].includes(key)))
    throw ErrorRegistry.createError('CLI_USAGE');
  const scope = values.get('--scope') ?? config.service.identity?.scopeId ?? (config['terminal'] as { scopeId?: string } | undefined)?.scopeId;
  if (!scope) throw ErrorRegistry.createError('TERMINAL_SCOPE_REQUIRED', { locale });
  const result = await handler(root, scope, { env: context.env ?? process.env, heal: false }, values.get(flag));
  emit(result, { ...sinksOf(context), json: flags.has('--json'), render: data => terminalSafeText((data.kind === 'run' ?
    (data.rows.length ? data.rows.flatMap(({ decision, ...row }) => [t('coding.dependencies.run', { ...row, checkoutMount: row.checkoutMount ?? t('coding.dependencies.mountPending', {}, locale) }, locale),
      ...(decision ? [t('coding.dependencies.allowance.status', { decisionId: decision.decisionId, person: decision.person, version: decision.version,
        decidedAt: new Date(decision.decidedAt).toISOString() }, locale)] : []),
      ...(decision?.retirement ? [t('coding.dependencies.allowance.retired', { at: new Date(decision.retirement.at).toISOString() }, locale)] : [])]) : [t('coding.dependencies.empty', {}, locale)])
    : [...(data.written ? [t('coding.dependencies.written', { fileList: data.written }, locale)] : []),
    t('coding.dependencies.reference', { project: data.project, target: data.workTarget, platform: data.platform, layout: data.layout.id,
      lockfile: data.layout.lockfile, listDigest: data.listDigest, lockfileDigest: data.lockfileDigest, mount: data.layout.mount }, locale),
    t('coding.dependencies.patternRisk', {}, locale),
    ...data.manifest.entries.flatMap(({ path, kind, size, mode, digest, target, rules }) => [
      t('coding.dependencies.entry', { path, kind, size, mode: mode.toString(8), digest: digest ?? '-', target: target ?? '-' }, locale),
      ...(rules ?? []).map(rule => t('coding.dependencies.pattern', { path, rule, digest: digest ?? '-' }, locale))])]).join('\n')) });
}

export type CodingAllowanceHandler = (root: string, request: { scopeId: string; kind: string; action: 'grant' | 'withdraw'; locale: Locale; commandId?: string },
  options: ConfigLoadOptions, confirm: (card: { title: string; lines: readonly string[]; action: 'grant' | 'withdraw' | 'clean' }) => Promise<boolean>) =>
    Promise<{ status: 'active' | 'withdrawn' | 'historical' | 'cleaned'; decisionId: string; version: number } | { status: 'declined' | 'absent' }>;

async function changeDependencies(root: string, config: DeckentConfig, values: Map<string, string>, flags: Set<string>, context: AdminCommandContext, locale: Locale) {
  const operation = flags.has('--allow-dependencies') ? 'grant' : 'withdraw';
  const kind = values.get('--kind'), scopeId = values.get('--scope') ?? config.service.identity?.scopeId;
  if (!kind || !scopeId || !context.changeCodingAllowance || flags.size !== 1 || [...values.keys()].some(key => !['--kind', '--scope', '--lang', '--command-id'].includes(key)))
    throw ErrorRegistry.createError('CLI_USAGE');
  const env = context.env ?? process.env, io = { locale, env,
    ...(context.stdin ? { stdin: context.stdin } : {}), ...(context.stdout ? { stdout: context.stdout } : {}),
    agentEnvironment: context.agentEnvironment, ...(context.signal ? { signal: context.signal } : {}) };
  const commandId = values.get('--command-id'), sinks = sinksOf(context);
  const result = await context.changeCodingAllowance(root, { scopeId, kind, action: operation, locale, ...(commandId ? { commandId } : {}) }, { env, heal: false }, async ({ title, lines, action: step }) => {
    if (operation === 'grant') emit(lines.join('\n'), sinks);
    const label = step === 'clean' ? t('coding.dependencies.allowance.clean', {}, locale)
      : step === 'grant' ? t('coding.dependencies.allowance.grant', {}, locale) : t('coding.dependencies.allowance.withdraw', {}, locale);
    const chosen = await askCliCard({ title, body: lines, exactBody: operation === 'grant', options: [
      { id: 'yes', role: 'yes', label },
      { id: 'no', role: 'no', label: t('clisetup.coding.card.cancel', {}, locale) },
    ] }, io);
    return chosen === 'yes';
  });
  switch (result.status) {
    case 'active': emit(t('coding.dependencies.allowance.active', result, locale), sinks); break;
    case 'historical': emit(t('coding.dependencies.allowance.historical', result, locale), sinks); break;
    case 'cleaned': emit(t('coding.dependencies.allowance.cleaned', result, locale), sinks); break;
    case 'withdrawn': emit(t('coding.dependencies.allowance.withdrawn', result, locale), sinks); break;
    case 'absent': emit(t('coding.dependencies.allowance.absent', {}, locale), sinks); break;
    // Owner decision 155: a declined card is not a success; only the allowance is promised unchanged (the write-scope open may already have bound the scope or upgraded a binding).
    case 'declined': emit(t('coding.dependencies.allowance.declined', {}, locale), sinks); return 1;
  }
}

/**
 * `coding template`: on a person's terminal each missing choice is asked (admitted provider → task kind → admitted image), then the preview
 * card, and only "apply" writes; off a terminal a missing `--provider`/`--kind` lists the admitted choices and `--preview`/`--apply` stays required.
 */
async function codingTemplateCommand(argv: readonly string[], context: AdminCommandContext): Promise<void | ExitCode> {
  if (argv[2] === '--approve-verification') {
    const { values, flags } = readFlags(argv, 3, ['--lang', '--json']);
    if (cliMode(context, flags.has('--json')).mode !== 'interactive')
      throw ErrorRegistry.createError('AUTHORITY_WITNESS_REQUIRED', { params: { operation: configWriteOperation('set', 'admission.registry') } });
    const locale = commandLocale(context, values.get('--lang'));
    const status = await reviewVerificationInput(context.approveVerificationInput, context.root ?? process.cwd(), { ...context, locale, agentEnvironment: context.agentEnvironment });
    emit(status === 'declined' ? t('clisetup.coding.card.cancelled', {}, locale) : t('coding.verification.ready', {}, locale), sinksOf(context));
    return status === 'declined' ? 1 : undefined;
  }
  const { values, flags } = readFlags(argv, 2, ['--preview', '--apply', '--json', '--provider', '--kind', '--work-class', '--image', '--connection', '--docker', '--discovery', '--node-dependencies', '--inspect-dependencies', '--produce-dependencies', '--npm-cache', '--scope', '--run', '--lang', '--allow-dependencies', '--withdraw-dependencies', '--command-id']);
  if (flags.has('--preview') && flags.has('--apply') || values.has('--connection') && flags.has('--docker') || !context.configureCodingTemplate) throw ErrorRegistry.createError('CLI_USAGE');
  // alpha.55.1: `--apply` writes the protected `admission.registry` — a person's act at a terminal, refused off one before anything is read.
  if (flags.has('--apply') && cliMode(context, flags.has('--json')).mode !== 'interactive') throw ErrorRegistry.createError('AUTHORITY_WITNESS_REQUIRED', { params: { operation: configWriteOperation('set', 'admission.registry') } });
  const packageAction = ['--allow-dependencies', '--withdraw-dependencies'].find(flag => flags.has(flag));
  if (packageAction && cliMode(context, flags.has('--json')).mode !== 'interactive')
    throw ErrorRegistry.createError('AUTHORITY_WITNESS_REQUIRED', { params: { operation: packageAction } });
  const root = context.root ?? process.cwd(), env = context.env ?? process.env, locale = commandLocale(context, values.get('--lang'));
  const config = await loadConfig(root, { env, heal: false }), pins = affectedToolchainProfiles(config);
  if (packageAction) return changeDependencies(root, config, values, flags, context, locale);
  if (flags.has('--inspect-dependencies') || flags.has('--produce-dependencies')) return inspectDependencies(root, config, values, flags, context, locale);
  if (values.has('--scope') || values.has('--run') || values.has('--npm-cache') || values.has('--command-id')) throw ErrorRegistry.createError('CLI_USAGE');
  const providers = [...new Set(pins.map(pin => pin.provider))];
  const io = { locale, env, ...(context.stdin ? { stdin: context.stdin } : {}), ...(context.stdout ? { stdout: context.stdout } : {}),
    agentEnvironment: context.agentEnvironment, ...(context.signal ? { signal: context.signal } : {}) };
  const person = cliMode(context, flags.has('--json')).mode === 'interactive';
  const ask = async (title: string, options: readonly CliCardOption[]) => options.length === 1 ? options[0]!.id : await askCliCard({ title, options }, io) ?? undefined;
  const sinks = { json: flags.has('--json'), ...sinksOf(context) };
  const cancelled = (): ExitCode => {
    emit(t('clisetup.coding.card.cancelled', {}, locale), { ...sinks, json: false });
    return 1;
  };
  const missing = (flag: string, choices: readonly string[]) => ErrorRegistry.createError('CLI_CODING_TEMPLATE_CHOICE_MISSING',
    { params: { flag, values: choices.length ? choices.join(', ') : t('clisetup.coding.noChoices', {}, locale) }, locale });
  const connected = values.has('--connection') ? configuredInvocationProfiles(config).find(row => row.id === values.get('--connection')) : undefined;
  // A registered kind asked only for its class keeps its own profile: nothing about the template is asked.
  const workClass = values.get('--work-class'), registered = workClass !== undefined && !['--image', '--connection', '--docker', '--discovery', '--node-dependencies'].some(flag => values.has(flag) || flags.has(flag))
    ? codingProfiles(config, pins, configuredInvocationProfiles(config)).find(row => row.kind === values.get('--kind') && row.provider) : undefined;
  let provider = values.get('--provider') ?? registered?.provider ?? (connected && cliOf(context)(connected) || undefined);
  if (!provider && !person) throw missing('--provider <id>', providers);
  if (!provider) {
    if (!providers.length) {
      let subscription: boolean | undefined;
      try {
        subscription = flags.has('--docker') ? false : await context.hasInstalledSubscriptionWorkerCli?.(env, context.signal);
      } catch {
        // The optional probe informs the guidance; the missing-toolchain refusal owns the result.
      }
      const message = subscription === undefined ? t('clisetup.coding.toolchainMissing.unknown', {}, locale)
        : subscription ? t('clisetup.coding.toolchainMissing.subscription', {}, locale)
        : t('clisetup.coding.toolchainMissing.docker', {}, locale);
      throw ErrorRegistry.createError('CODING_TEMPLATE_TOOLCHAIN_REQUIRED', { locale, message });
    }
    provider = await ask(t('clisetup.coding.ask.provider', {}, locale), providers.map(id => ({ id, label: id })));
    if (!provider) return cancelled();
  }
  const kinds = templateKinds(config, pins, provider);
  let kind = values.get('--kind');
  if (!kind && !person) throw missing('--kind <id>', kinds);
  if (!kind) { kind = await ask(t('clisetup.coding.ask.kind', { provider }, locale), kinds.map(id => ({ id, label: id }))); if (!kind) return cancelled(); }
  let image = values.get('--image');
  const images = [...new Set(pins.filter(pin => pin.provider === provider && pin.imageId).map(pin => pin.imageId!))];
  if (!image && person && images.length && !values.has('--connection') && !registered) {
    const chosen = provider;
    image = await ask(t('clisetup.coding.ask.image', { provider }, locale), images.map(id => ({ id, label: imageLabel(id, pins, chosen) })));
    if (!image) return cancelled();
  }
  // Off a terminal the write intent stays explicit: `--preview` or `--apply` (the flag contract AI callers already use).
  if (!person && !flags.has('--preview') && !flags.has('--apply')) throw ErrorRegistry.createError('CLI_USAGE');
  const discovery = values.get('--discovery');
  const request = { provider, kind, ...(workClass === undefined ? {} : { workClass }), ...(values.has('--connection') ? { connection: values.get('--connection')! } : {}), ...(flags.has('--docker') ? { detach: true } : {}), ...(image ? { image } : {}), ...(discovery ? { discovery } : {}), ...(flags.has('--node-dependencies') ? { nodeDependencies: true as const } : {}) };
  const run = (decision: Pick<TemplateRequest, 'apply' | 'digest'>) => template(context, root, env, config, { ...request, ...decision }, locale);
  const show = (result: TemplateResult, guidedApply = false) => emit(output(result), { ...sinks,
    render: value => renderTemplate(value, locale, config, cliOf(context), guidedApply, result.registry.workClasses) });
  if (!person || flags.has('--preview') || flags.has('--apply') && workClass === undefined) { show(await run({ apply: flags.has('--apply') })); return; }
  const preview = await run({ apply: false });
  if (preview.status !== 'preview') { show(preview); return; }
  const change = classChange(preview);
  // `--apply` skips the card for the template only: a class decides what standing permits reach, so a person sees it first.
  if (flags.has('--apply') && !change) { show(await run({ apply: true })); return; }
  const answer = await askCliCard({ reviewToEnd: true, title: t('clisetup.coding.card.title', {}, locale), body: templateLines(output(preview), locale, config, cliOf(context), preview.registry.workClasses),
    options: [{ id: 'apply', label: change?.previousClassId ? t('clisetup.coding.card.applyClass', { previous: change.previousClassId, workClass: change.classId! }, locale) : t('clisetup.coding.card.apply', {}, locale), role: 'yes' },
      { id: 'no', label: t('clisetup.coding.card.cancel', {}, locale), role: 'no' }] }, io);
  if (answer !== 'apply') return cancelled();
  show(await run({ apply: true, digest: preview.digest }), true);
}
/** Kinds a template can bind for `provider`: the kinds already on its admitted profiles, then the conventional new ones still free. */
function templateKinds(config: DeckentConfig, pins: Pins, provider: string): string[] {
  const rows = codingProfiles(config, pins, configuredInvocationProfiles(config)), taken = new Set(rows.map(row => row.kind));
  return [...new Set([...rows.filter(row => row.provider === provider).map(row => row.kind), ...['coding', `${provider}-coding`].filter(kind => !taken.has(kind))])];
}
const imageLabel = (image: string, pins: Pins, provider: string) =>
  `${shortImage(image)} · ${pins.filter(pin => pin.provider === provider && pin.imageId === image).map(pin => pin.cliVersion).join(', ')}`;
async function template(context: AdminCommandContext, root: string, env: NodeJS.ProcessEnv, config: DeckentConfig,
  request: TemplateRequest, locale: Locale): Promise<TemplateResult> {
  try { return await context.configureCodingTemplate!(root, request, { env, heal: false }); }
  catch (error) {
    if (isCodedError(error, 'EXECUTION_NOT_CONFIGURED') && error.params?.['reason'] === 'git-missing')
      throw ErrorRegistry.createError(error.code, { cause: error, locale, suggestion: t('setup.execution.gitMissingNext', {}, locale) });
    if (isCodedError(error, 'CONFIG_CONCURRENT_REVISION_HOLD') && error.params?.['reason'] === 'coding-template-proposal-changed') {
      throw ErrorRegistry.createError(error.code, { cause: error, locale, suggestion: t('clisetup.coding.card.changed', {}, locale) });
    }
    throw unadmittedImage(error, config, request, locale) ?? error;
  }
}
/** Root cause of CODING_TEMPLATE_TOOLCHAIN_REQUIRED on a working installation (review §coding open question): without `--image` the template
 * looks for an admitted CLI on `execution.docker.imageId`, but the admitted profiles run on other images. Named with those images and a command. */
function unadmittedImage(error: unknown, config: DeckentConfig, request: { provider: string; kind: string; image?: string }, locale: Locale) {
  if (!isCodedError(error, 'CODING_TEMPLATE_TOOLCHAIN_REQUIRED')) return null;
  const used = request.image ?? config.execution?.docker?.imageId ?? null;
  const pins = affectedToolchainProfiles(config).filter(pin => pin.provider === request.provider && pin.imageId), images = [...new Set(pins.map(pin => pin.imageId!))];
  if (!images.length || (used && images.includes(used))) return null;
  return ErrorRegistry.createError('CLI_CODING_TEMPLATE_IMAGE_UNADMITTED', { cause: error, locale, params: { provider: request.provider, image: shortImage(used),
    images: images.map(image => imageLabel(image, pins, request.provider)).join('; '), kind: request.kind, admitted: images[0]! } });
}
const classChange = (value: Pick<TemplateResult, 'workClass'>) => value.workClass && value.workClass.classId !== value.workClass.previousClassId ? value.workClass : undefined;
/** The kind's work class, what else could be chosen, and what a change does to the standing permits and to work without a class of its own. */
function classLines(value: ReturnType<typeof output>, locale: Locale, config: DeckentConfig, classes: WorkClassRegistry | undefined): string[] {
  const kind = String((value.kind as { kind?: unknown } | null)?.kind ?? ''), setting = config.execution?.adoption.workPermit, change = classChange(value);
  if (!value.workClass) return [];
  const state = permitKinds(setting, classes, [kind])[0]!.state, known = [t('clisetup.coding.class.registered', { classes: resolveTaskWorkClass(kind, undefined, classes).policy.classes.map(row => row.id).join(', ') }, locale)];
  if (value.workClass.classId === null) return [t('clisetup.coding.class.none', { kind }, locale), ...known];
  if (!change) return [t('clisetup.coding.class.current', { workClass: value.workClass.classId }, locale)];
  return [t('clisetup.coding.class.change', { previous: value.workClass.previousClassId ?? t('clisetup.coding.class.noneWord', {}, locale), workClass: value.workClass.classId }, locale), ...known,
    ...(value.status === 'preview' ? [!setting?.enabled ? t('clisetup.coding.class.permitOff', {}, locale) : state === 'covered' ? t('clisetup.coding.class.covered', {}, locale) : t('clisetup.coding.class.outside', {}, locale),
      t('clisetup.coding.class.work', {}, locale), ...(config.approvals.startPermit?.enabled ? [t('clisetup.coding.class.start', {}, locale)] : [])] : [])];
}
const output = (result: TemplateResult) => ({ schemaVersion: 1 as const, status: result.status, profile: result.profile, kind: result.kind,
  registryRevision: result.registry.revision, connection: result.connection ?? null, ...(result.workClass ? { workClass: result.workClass } : {}), expect: result.expect, write: result.write, ...(result.execution ? { execution: result.execution } : {}), ...(result.workerActivation ? { workerActivation: result.workerActivation } : {}) });
function templateLines(value: ReturnType<typeof output>, locale: Locale, config: DeckentConfig, cli: CliOf, classes?: WorkClassRegistry): string[] {
  const parameters = value.profile.parameters as { docker?: { imageId?: string }; invocation?: { provider?: string; cliVersion?: string; discovery?: { mode?: string } } };
  const worker = workerBinding(value.profile);
  const discovery = parameters.invocation?.discovery?.mode;
  const connection = configuredInvocationProfiles(config).find(row => row.id === value.connection || !!worker && modelInvocationProfileDigest(row) === worker.profileDigest);
  const dependencies = value.profile.parameters['dependencyLayout'] === NATIVE_NODE_DEPENDENCY_LAYOUT.id;
  return [t('coding.result.runtime', { runtime: runtimeLabel(!!worker, locale), connection: worker ? connectionLabel(cli, connection) : '-' }, locale),
    t('clisetup.coding.result.profile', { profile: `${value.profile.id}@${value.profile.version}` }, locale),
    t('clisetup.coding.result.kind', { kind: String((value.kind as { kind?: unknown } | null)?.kind ?? '-') }, locale), ...classLines(value, locale, config, classes),
    t('clisetup.coding.result.toolchain', { provider: parameters.invocation?.provider ?? '-', cli: parameters.invocation?.cliVersion ?? '-',
      image: shortImage(parameters.docker?.imageId) }, locale),
    ...(discovery === 'disabled' ? [t('clisetup.coding.result.discovery.disabled', {}, locale)]
      : discovery === 'repository' ? [t('clisetup.coding.result.discovery.repository', {}, locale)] : []),
    ...(dependencies ? [t('coding.dependencies.template', { ...NATIVE_NODE_DEPENDENCY_LAYOUT, target: config.execution?.workTargets?.targets[0]?.path ?? '.' }, locale)] : []),
    t('clisetup.coding.result.registry', { revision: value.registryRevision }, locale),
    ...(value.execution ? [t('setup.execution.connectionSettings', { git: value.execution.git.gitExecutable }, locale)] : []),
    ...(value.workerActivation && value.workerActivation.status !== 'written' && value.workerActivation.status !== 'present' ? [activationLine(value.workerActivation, locale)] : [])];
}
function renderTemplate(value: ReturnType<typeof output>, locale: Locale, config: DeckentConfig, cli: CliOf, guidedApply: boolean, classes?: WorkClassRegistry): string {
  const head = value.status === 'preview' ? t('cli.coding.template.preview', {}, locale)
    : value.status === 'applied' ? t('cli.coding.template.applied', {}, locale)
    : guidedApply ? t('clisetup.coding.card.unchanged', {}, locale) : t('cli.coding.template.unchanged', {}, locale);
  return [head, ...templateLines(value, locale, config, cli, classes), ...(value.status === 'preview' ? [t('clisetup.coding.applyHint', {}, locale)] : [])].join('\n');
}
