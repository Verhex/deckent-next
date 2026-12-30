import { shellCommand, shellWord, DeckentError, didHeadlessLoginReturn, ErrorRegistry, t, type ConfigLoadOptions, type Locale } from '#platform/index.js';
import { blockingLoginCleanup, renderHeadlessLogin } from '#surfaces/core/cli-models/index.js';
import type { ModelConnectCommand, ModelConnectResult } from '#domain/index.js';
import type { ModelOffer, PanelLine, ProviderModelOutcome } from '#surfaces/core/terminal-panels/index.js';
import { type ProviderConnectHost, type ProviderDelegateClass, type ProviderPanelHost, type ProviderSubscriptionPort } from './context.js';

type Connect = (kind: string, cli: ModelConnectCommand['cli'] | null, delegate: readonly ProviderDelegateClass[] | undefined, offer?: ModelOffer) =>
  Promise<Readonly<{ outcome: ProviderModelOutcome; result: ModelConnectResult | null; observationFailed?: true; failureState?: 'not-applied' | 'applied-unverified' | 'unknown' }>>;

/** Display only: the same authored profile layers as ModelConnectApplication; submit still decides every write. */
async function delegationBlocked(root: string, scopeId: string, host: ProviderPanelHost, options: ConfigLoadOptions, locale: Locale): Promise<string | null> {
  const unread = t('tui.provider.login.policyUnread', {}, locale);
  if (!host.inspectDelegationPermission) return unread;
  try {
    const permission = await host.inspectDelegationPermission(root, scopeId, options);
    if (!permission || !permission.layers.length) return unread;
    const decisions = permission.layers.map(layer => permission.decisions.find(row => row.layer === layer));
    const denied = decisions.find(row => row?.decision === 'deny' || row?.decision === 'refused');
    if (denied) return t('tui.provider.login.policyBlocked', { policy: denied.ruleId ?? t('tui.provider.login.policyUnnamed', {}, locale), layer: denied.layer }, locale);
    return decisions.every(row => row?.decision === 'allow' || row?.decision === 'require-approval') ? null : unread;
  } catch { return unread; }
}

/**
 * PV 3: the `/provider` side of `models login` + `models connect` for a CLI subscription. The sign-in, its person check, realm seal and time bound
 * are the composition's existing `models login` path; this port only words what it reported. The consent the person gives is sent as the same
 * typed `delegate` field the CLI twin's `--delegate` sends.
 */
export function subscriptionPort(input: Readonly<{ root: string; policy: ProviderPanelHost; scopeId: string; options: ConfigLoadOptions; locale: Locale; errorText: (error: unknown) => string;
  connect: ProviderConnectHost & Required<Pick<ProviderConnectHost, 'login' | 'loginDir'>>; kindLabel: (id: string) => string; refusal: () => unknown; measure: () => Promise<unknown>; connectModel: Connect }>): ProviderSubscriptionPort {
  const { scopeId, locale, errorText, connect } = input, owned = new Map<string, string>();
  const words: ProviderSubscriptionPort['words'] = { action: t('tui.provider.login.action', {}, locale), existingAction: t('tui.provider.login.existingAction', {}, locale),
    existingQuestion: t('tui.provider.login.existingQuestion', {}, locale), existingKeys: t('tui.provider.login.existingKeys', {}, locale), dirTitle: t('tui.provider.login.dirTitle', {}, locale),
    dirOwned: t('tui.provider.login.dirOwned', {}, locale), dirOther: t('tui.provider.login.dirOther', {}, locale), otherTitle: t('tui.provider.login.otherTitle', {}, locale),
    otherHint: t('tui.provider.login.otherHint', {}, locale), otherAbsolute: t('tui.provider.login.otherAbsolute', {}, locale), banner: t('tui.provider.login.banner', {}, locale),
    retryKeys: t('tui.provider.login.retryKeys', {}, locale), consentTitle: t('tui.provider.login.consentTitle', {}, locale), consentNow: t('tui.provider.login.consentNow', {}, locale),
    aiSharedPartial: t('tui.provider.login.aiSharedPartial', {}, locale), revokeCompatible: t('tui.provider.login.revokeCompatible', {}, locale),
    consentConfirm: t('tui.provider.login.consentConfirm', {}, locale), configPolicy: t('tui.provider.login.configPolicy', {}, locale), onlyYou: t('tui.provider.login.onlyYou', {}, locale), youAnd: t('tui.provider.login.youAnd', {}, locale),
    system: t('tui.provider.login.system', {}, locale), ai: t('tui.provider.login.ai', {}, locale), aiShared: t('tui.provider.login.aiShared', {}, locale), mcp: t('tui.provider.login.mcp', {}, locale),
    mcpBlocked: t('tui.provider.login.mcpBlocked', {}, locale), question: t('tui.provider.login.question', {}, locale), questionKeys: t('tui.provider.login.questionKeys', {}, locale),
    methodTitle: t('headless.agent.login.methodTitle', {}, locale), methodHint: t('headless.agent.login.methodHint', {}, locale) };
  const twin = (kind: string, configDir: string | null) => shellCommand(['deckent', 'models', 'login', '--connection', kind, ...(configDir ? ['--config-dir', configDir] : [])]);
  return {
    kinds: connect.kinds.filter(kind => kind.headlessLogin && kind.available).map(kind => kind.id), words,
    methods: (kind, configDir) => (connect.loginMethods?.(kind) ?? []).map(id => ({ id, label: id === 'browser' ? t('headless.agent.login.method.browser', {}, locale)
      : id === 'device-auth' ? t('headless.agent.login.method.device-auth', {}, locale) : t('headless.agent.login.method.claudeai', {}, locale),
      command: `${twin(kind, configDir ?? null)} --login-method ${shellWord(id)}` })),
    refusal(kind, usable) {
      const failure = input.refusal();
      const check = failure instanceof DeckentError && failure.code === 'HEADLESS_ISOLATION_UNAVAILABLE' ? failure.params : undefined;
      const unavailable = check?.['check'] === 'user-namespace' || check?.['check'] === 'launcher' && check['reason'] === 'platform';
      const params = { kind: input.kindLabel(kind) };
      const title = unavailable ? t('tui.provider.isolation.title', params, locale) : t('tui.provider.isolation.unverifiedTitle', params, locale);
      return { title, lines: [
        { label: t('tui.provider.field.check', {}, locale), text: errorText(failure), tone: 'warning' },
        { label: t('tui.provider.isolation.usableLabel', {}, locale), text: usable.length ? usable.join(', ') : t('tui.provider.isolation.noneUsable', {}, locale) },
        { label: t('tui.provider.field.next', {}, locale), text: t('tui.provider.isolation.next', {}, locale), tone: 'muted' }] };
    },
    isolated: async () => !await input.measure(),
    async prepare(kind, existing = false) {
      const dir = await connect.loginDir(kind, input.options).catch((error: unknown) => error as Error);
      if (dir instanceof Error) return { owned: null, title: t('tui.provider.login.refusedTitle', { kind: input.kindLabel(kind) }, locale), lines: [{ label: '', text: errorText(dir), tone: 'warning' }] };
      // A missing program is said before any choice, with what to do; the same window looks again. An existing sign-in is checked by its connect.
      const program = existing ? null : await connect.loginProgram?.(kind, input.options).catch(() => null);
      if (program?.problem) return { owned: null, retry: true, title: t('tui.provider.login.programTitle', { kind: input.kindLabel(kind), program: program.name }, locale), lines: [
        { label: t('tui.provider.field.next', {}, locale), text: t('tui.provider.login.programNext', { program: program.name }, locale) },
        { label: t('tui.provider.field.check', {}, locale), text: errorText(program.problem), tone: 'muted' }] };
      owned.set(kind, dir.owned);
      // The shell twin is what the chosen action really runs: an existing sign-in is only connected (no `models login`, no browser).
      const connectTwin = `deckent models connect --connection ${shellWord(kind)} --scope ${shellWord(scopeId)}`;
      return { owned: dir.owned, lines: [{ label: '', text: existing ? t('tui.provider.login.existingWhat', { kind: input.kindLabel(kind) }, locale) : t('tui.provider.login.what', { kind: input.kindLabel(kind) }, locale) },
        { label: t('tui.provider.login.twinLabel', {}, locale), text: existing ? connectTwin : `${twin(kind, null)} && ${connectTwin}`, tone: 'muted' }] };
    },
    async login(kind, configDir, method) {
      const label = input.kindLabel(kind);
      try {
        if (method !== undefined && !connect.loginMethods?.(kind).includes(method)) throw ErrorRegistry.createError('CLI_USAGE');
        const view = await connect.login({ connection: kind, ...(configDir ? { configDir } : {}), ...(method ? { loginMethod: method } : {}) }, input.options);
        if (!view) return { signedIn: false, refused: true, title: t('tui.provider.login.refusedTitle', { kind: label }, locale), lines: [] };
        const blocked = blockingLoginCleanup(view), refused = !!blocked || view.followUpFailed === true;
        const signedIn = view.signedIn && view.exit === 'completed' && !blocked;
        const title = blocked ? t('tui.provider.login.startedTitle', { kind: label }, locale)
          : signedIn && !view.statusIssue ? t('tui.provider.login.doneTitle', { kind: label }, locale)
          : view.exit === 'completed' && view.statusIssue ? t('tui.provider.login.completedUnverifiedTitle', { kind: label }, locale)
            : t('tui.provider.login.failedTitle', { kind: label }, locale);
        const followUp = !refused && view.cleanupIssue;
        return { signedIn, refused, title,
          lines: [...(signedIn && view.statusIssue ? [{ label: '', text: title, tone: 'warning' as const }] : []),
            ...renderHeadlessLogin(view, locale, kind, process.stdin.isTTY && process.stdout.isTTY, true).split('\n').map((text, index) => ({ label: '', text, ...(index === 0 ? { tone: 'muted' as const } : signedIn ? {} : { tone: 'warning' as const }) })),
            ...(followUp ? [{ label: '', tone: 'warning' as const, text: followUp.params?.['check'] === 'realm-gateway-close'
              ? t('headless.login.gatewayDirectoryCleanup', {}, locale) : followUp.localize?.(locale).message ?? followUp.message },
              { label: '', tone: 'warning' as const, text: t('headless.login.followUpCleanupNext', {}, locale) }] : [])] };
      } catch (error) {
        const known = error instanceof DeckentError && ErrorRegistry.has(error.code);
        const title = didHeadlessLoginReturn(error) ? t('tui.provider.login.startedTitle', { kind: label }, locale)
          : known ? t('tui.provider.login.refusedTitle', { kind: label }, locale) : t('tui.provider.login.unverifiedTitle', { kind: label }, locale);
        const text = known ? errorText(error) : t('headless.login.operationUnverified', {}, locale);
        return { signedIn: false, refused: true, title, lines: [{ label: '', text, tone: 'warning' }] };
      }
    },
    async connect(kind, configDir, delegate, offer) {
      const cli = configDir && configDir !== owned.get(kind) ? { configDir } : null;
      const { outcome, result, observationFailed, failureState } = await input.connectModel(kind, cli, delegate, offer).catch((error: unknown) => ({ result: null, observationFailed: false, failureState: 'unknown' as const,
        outcome: { connected: false, title: input.kindLabel(kind), summary: '', approvalId: null,
          lines: [{ label: t('tui.provider.field.check', {}, locale), text: errorText(error), tone: 'warning' as const }] } }));
      const blocked = await delegationBlocked(input.root, scopeId, input.policy, input.options, locale);
      if (!result) {
        const state = failureState ?? 'unknown';
        const summary = state === 'not-applied' ? t('tui.provider.login.notApplied', {}, locale)
          : state === 'applied-unverified' ? t('tui.provider.login.appliedUnverified', {}, locale) : t('tui.provider.login.unknown', {}, locale);
        // Walk B2 (R2): the summary is said once (its line), under the provider's name as the title, then its cause.
        return { ...outcome, delegationBlocked: blocked, title: outcome.title, summary, state, delegate: null,
          lines: [{ label: '', text: summary, tone: 'warning' }, ...outcome.lines, ...(blocked ? [{ label: words.configPolicy, text: blocked, tone: 'warning' as const }] : [])] };
      }
      if (result.status === 'approval-pending') return { ...outcome, delegationBlocked: blocked, state: 'approval-pending', delegate: null };
      if (observationFailed) return { ...outcome, delegationBlocked: blocked, state: 'applied-unverified', delegate: null };
      const classes = (result.cli?.delegate ?? []) as readonly ProviderDelegateClass[];
      const mixed = result.models?.some(row => row.state === 'connected' && row.delegate);
      const skipped = result.models?.some(row => row.state !== 'connected');
      if (mixed || skipped) {
        const summary = mixed ? t('headless.connect.mixed', {}, locale) : t('tui.provider.login.partial', {}, locale);
        return { ...outcome, settled: false, title: summary, summary: skipped ? `${outcome.summary} ${summary}` : summary, delegationBlocked: blocked, state: 'applied', delegate: classes,
          partial: { lines: outcome.lines.filter(line => !line.label && line.tone === 'warning').map(line => line.text),
            common: classes.filter(id => result.models!.every(row => row.state !== 'connected' || !row.delegate || row.delegate.includes(id))) } };
      }
      const lines: PanelLine[] = [...outcome.lines, ...(result?.cli ? [{ label: t('tui.provider.login.field.delegate', {}, locale),
        text: classes.length ? t('headless.connect.delegated', { classes: classes.map(id => words[id]).join('; ') }, locale) : t('tui.provider.login.personOnly', {}, locale) }] : [])];
      return { ...outcome, delegationBlocked: blocked, state: 'applied', lines, delegate: classes };
    },
  };
}
