import { FIRST_RUN_CURRENT_UPGRADE_RULE_IDS, policyGrantSchema } from '#domain/index.js';
import { policyExecutionLines, policyExecutionScopeList, standingTarget, type StandingReview, type StandingGrantView as StandingGrantRow } from '#engine/index.js';
import { createInterface } from 'node:readline/promises';
import type { PolicyTemplateUpgradePort, PolicyUpgradeView } from '#surfaces/core/cli-terminal/index.js';
import { optionalField, ErrorRegistry, EXIT_CODES, FatalErrorWithDetails, isCodedError, emit, getConfigKnownSecrets, hasSecret, loadConfig, shellCommand, shellWord, t, type ExitCode, type Locale } from '#platform/index.js';
import { askCliCard, cliMode, executionGrantDecision } from '#surfaces/core/cli-human/index.js';
import { cells, graphemes } from '#surfaces/core/terminal-render/index.js';
import { commandLocale } from '#surfaces/core/cli-kit/index.js';
import type { ApprovalCommandContext } from './context.js';
import { policyMcpCommand } from './policy-mcp.js';
import { policyDelegationsCommand } from './policy-delegations.js';
import { policyStatusCommand } from './policy-summary.js';
import { policyGrantsAll } from './policy-grants-all.js';
import { policyRecoveryCommand } from './recovery.js';

export type StandingGrantsHandler = (root: string, scopeId: string, options: { readonly env: NodeJS.ProcessEnv }) => Promise<readonly StandingGrantRow[]>;
export type StandingRevokeHandler = (root: string, input: { readonly scopeId: string; readonly id: string; readonly reason: string;
  readonly review?: StandingReview; readonly confirm: (grant: StandingGrantRow) => Promise<boolean> },
  options: { readonly env: NodeJS.ProcessEnv }) => Promise<{ readonly revoked: boolean; readonly grant: StandingGrantRow | null }>;

/** The governed current first-run upgrade: the engine's result, which the surface only words (one shape with `/policy`'s AI proposals row). */
export type PolicyUpgradeHandler = (...args: [...Parameters<PolicyTemplateUpgradePort>, reviewedRules?: readonly unknown[]]) => ReturnType<PolicyTemplateUpgradePort>;

// Quote names containing separators so a single scope cannot look like two scopes.
const displayName = (value: string) => /^[\p{L}\p{N}_.@:-]+$/u.test(value) ? value : JSON.stringify(value);
function targetLine(key: string, locale: Locale) {
  const { tool, kind, text } = standingTarget(key);
  if (kind === 'unknown') return t('cli.policy.grants.literal', { key }, locale);
  const params = { tool: displayName(tool), pattern: text && text.trim() === text && !text.startsWith('"') ? text : JSON.stringify(text) };
  return kind === 'command' ? t('cli.policy.grants.command', params, locale) : t('cli.policy.grants.directory', params, locale);
}

/**
 * `deckent policy grants [--mine] [--scope <id>] [--json]` lists the caller's own persisted standing approvals (read-only); `--all [--after <mark>]` everyone's (CA-1);
 * `deckent policy revoke <id> [--scope <id>] [--yes]` removes one through the same `policy.administer@1` operation that created it.
 * `--yes` skips the ordinary question only. `--review` requires a person and a fingerprint after the final page.
 */
export async function policyGrantsCommand(argv: readonly string[], context: ApprovalCommandContext): Promise<void | ExitCode> {
  if (['delegations', 'delegate', 'undelegate'].includes(argv[1] ?? '')) return policyDelegationsCommand(argv, context);
  if (argv[1] === 'status' || argv[1] === 'show') return policyStatusCommand(argv, context);
  if (argv[1] === 'mcp') return policyMcpCommand(argv, context);
  if (argv[1] === 'upgrade') return policyUpgradeCommand(argv, context);
  if (argv[1] === 'recovery') return policyRecoveryCommand(argv, context);
  const action = argv[1]; let json = false, mine = false, all = false, yes = false, review = false, scope: string | undefined, language: string | undefined, id: string | undefined, after: string | undefined;
  if (action !== 'grants' && action !== 'revoke') throw ErrorRegistry.createError('CLI_USAGE');
  for (let i = 2; i < argv.length; i++) {
    const flag = argv[i]!;
    if (flag === '--json' && !json) json = true;
    else if (flag === '--mine' && !mine && !all && action === 'grants') mine = true;
    else if (flag === '--all' && !all && !mine && action === 'grants') all = true;
    else if (flag === '--review' && !review && action === 'revoke') review = true;
    else if (flag === '--yes' && !yes && action === 'revoke') yes = true;
    else if ((flag === '--scope' || flag === '--lang' || (flag === '--after' && action === 'grants')) && (flag === '--scope' ? scope : flag === '--lang' ? language : after) === undefined) {
      const value = argv[++i]; if (!value || value.startsWith('-')) throw ErrorRegistry.createError('CLI_USAGE');
      if (flag === '--scope') scope = value; else if (flag === '--lang') language = value; else after = value;
    } else if (!flag.startsWith('-') && action === 'revoke' && id === undefined) id = flag;
    else throw ErrorRegistry.createError('CLI_USAGE');
  }
  // C-APPROVE: `grants` lists the caller's own grants by default (`--mine` kept). CA-1: everyone's grants (`--all`) need the grantable read action
  // `policy inspect-standing-grants` (v13 first-run: the founding admin); the policy decides, never a hard-coded admin check. `--after` pages `--all`.
  const locale = commandLocale(context, language);
  if (review && yes) throw ErrorRegistry.createError('STANDING_REVIEW_CONFLICT');
  if ((review && json) || (action === 'revoke' && !id) || (after !== undefined && !all)) throw ErrorRegistry.createError('CLI_USAGE');
  const root = context.root ?? process.cwd(), env = context.env ?? process.env, options = { env };
  const config = await loadConfig(root, options);
  const sinks = { ...(context.stdout ? { stdout: context.stdout } : {}), ...(context.stderr ? { stderr: context.stderr } : {}) };
  const configured = (config['terminal'] as { scopeId?: unknown } | undefined)?.scopeId;
  const scopeId = scope ?? (typeof configured === 'string' ? configured : undefined);
  if (!scopeId) throw ErrorRegistry.createError('TERMINAL_SCOPE_REQUIRED');
  if (all) return policyGrantsAll(context, { root, scopeId, flagged: scope !== undefined, json, locale, env, ...optionalField('after', after) });
  const managesPolicy = async () => await context.isPolicyAdministrator?.(root, scopeId, options).catch(() => false) === true;
  const guidance = (grant: StandingGrantRow, admin: boolean, outcome = '') => {
    const canReview = grant.reviewable && admin && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(scopeId) && !hasSecret(scopeId, getConfigKnownSecrets(config));
    const nextStep = canReview ? shellCommand(['deckent', 'policy', 'revoke', grant.id, '--scope', scopeId, '--review', ...(language ? ['--lang', locale] : [])])
      : t('cli.policy.grants.review', {}, locale);
    const params = { id: displayName(grant.id), outcome };
    const message = canReview ? t('cli.policy.grants.large', params, locale) : t('cli.policy.grants.incomplete', params, locale);
    return { code: grant.reviewable ? 'STANDING_REVIEW_REQUIRED' : 'STANDING_REVIEW_UNSAFE', message, nextStep };
  };
  const row = (grant: StandingGrantRow, admin = false) => {
    const { id, rule } = grant;
    if (!rule) {
      const { message, nextStep } = guidance(grant, admin);
      return message + '\n  ' + nextStep;
    }
    const targets = rule.resource.ids === 'all' ? t('cli.policy.grants.allTargets', {}, locale)
      : rule.resource.ids.map(key => targetLine(key, locale)).join('\n    • ');
    const separator = review ? ',\n    ' : ', ';
    const actions = rule.actions === 'all' ? t('cli.policy.grants.allActions', {}, locale) : rule.actions.map(displayName).join(separator);
    const scopes = rule.scopes === 'all' ? t('cli.policy.grantsAll.allScopes', {}, locale) : rule.scopes.map(displayName).join(separator);
    const effect = rule.effect === 'allow' ? t('cli.init.policyPreview.effect.allow', {}, locale)
      : rule.effect === 'deny' ? t('cli.init.policyPreview.effect.deny', {}, locale) : t('cli.init.policyPreview.effect.requireApproval', {}, locale);
    const mode = rule.modeEligible ? t('cli.init.policyPreview.modeEligible', {}, locale) : '';
    const owner = rule.principals === 'all' ? t('cli.policy.grantsAll.everyone', {}, locale)
      : rule.principals.map(person => `${displayName(person.issuer)} / ${displayName(person.subject)}`).join(', ');
    return t('cli.policy.grants.row', { id: displayName(id), effect, mode, resource: rule.resource.kind, targets, scopes, actions, owner }, locale);
  };
  if (action === 'grants') {
    if (!context.listStandingGrants) throw ErrorRegistry.createError('CLI_USAGE');
    const grants = await context.listStandingGrants(root, scopeId, options);
    const admin = !json && grants.some(grant => !grant.rule) && await managesPolicy();
    emit(grants, { ...sinks, json, render: data => data.length === 0 ? t('cli.policy.grants.none', {}, locale) : [t('cli.policy.grants.header', { count: data.length }, locale), ...data.map(grant => row(grant, admin))].join('\n') });
    return;
  }
  if (!context.revokeStandingGrant) throw ErrorRegistry.createError('CLI_USAGE');
  const stdin = context.stdin ?? process.stdin;
  const confirm = async (grant: StandingGrantRow) => {
    if (!grant.rule || (!yes && !stdin.isTTY)) return false;
    (context.stderr ?? process.stderr).write(`${row(grant)}\n`);
    if (yes) return true;
    const rl = createInterface({ input: stdin, output: process.stderr });
    try { return /^y(es)?$/iu.test((await rl.question(t('cli.policy.revoke.confirm', {}, locale))).trim()); } finally { rl.close(); }
  };
  if (review && cliMode(context).mode !== 'interactive') throw ErrorRegistry.createError('AUTHORITY_WITNESS_REQUIRED');
  const width = process.stdout.columns;
  const inspect: StandingReview = {
    render: grant => reviewText(row(grant), process.stdout.columns),
    ask: (text, fingerprint) => reviewStandingRule(text, fingerprint, width, stdin, locale, context.signal),
  };
  let result;
  try { result = await context.revokeStandingGrant(root, { scopeId, id: id!, reason: t('cli.policy.revoke.reason', {}, locale), confirm, ...(review ? { review: inspect } : {}) }, options); }
  catch (error) {
    if (json || !isCodedError(error, 'EFFECT_PRECONDITION_CHANGED')) throw error;
    // A full unpaged rule would scroll the refusal and retry instructions off the screen.
    if (review) throw new FatalErrorWithDetails(error, [t('cli.policy.revoke.mismatch', {}, locale)]);
    if (!context.listStandingGrants) throw error;
    const latest = await context.listStandingGrants(root, scopeId, options).catch(() => []);
    const current = latest.find(grant => grant.id === id);
    if (!current) throw error;
    throw new FatalErrorWithDetails(error, [t('cli.policy.revoke.changed', {}, locale), row(current, !current.rule && await managesPolicy())]);
  }
  if (result.grant?.rule === null) {
    const detail = guidance(result.grant, await managesPolicy(), ' ' + t('cli.policy.revoke.incomplete', {}, locale));
    emit({ ...result, ...detail }, { ...sinks, json, render: data => data.message + '\n  ' + data.nextStep });
    return EXIT_CODES.error;
  }
  emit(result, { ...sinks, json, render: data => {
    if (!data.grant) return t('cli.policy.revoke.notFound', { id: id! }, locale);
    if (data.revoked) return t('cli.policy.revoke.done', { id: id! }, locale);
    return stdin.isTTY ? t('cli.policy.revoke.declined', { id: id! }, locale) : t('cli.policy.revoke.kept', { id: id! }, locale);
  } });
  return result.revoked ? EXIT_CODES.success : EXIT_CODES.error;
}

// Word wrapping drops whitespace. Bind the literal rule, including every displayed line break.
function reviewText(rule: string, width: number) {
  if (!(width >= 2)) return '';
  let text = '';
  for (const line of rule.split('\n')) {
    let used = 0;
    for (const cluster of graphemes(line)) {
      const size = cells(cluster);
      if (used + size > width) { text += '\n'; used = 0; }
      text += cluster;
      used += size;
    }
    text += '\n';
  }
  return text;
}

// Keep the fingerprint off the terminal until every page has been presented.
async function reviewStandingRule(text: string, fingerprint: string, width: number, input: NonNullable<ApprovalCommandContext['stdin']>, locale: Locale, signal?: AbortSignal) {
  const output = process.stdout;
  const more = t('cli.policy.revoke.more', {}, locale), confirm = t('cli.policy.revoke.fingerprint', { fingerprint }, locale);
  const reserve = Math.max(cells(more) + 1, cells(confirm) + cells(fingerprint));
  const height = output.rows - Math.ceil((reserve + 1) / width);
  const stop = () => { output.write(t('cli.policy.revoke.resize', {}, locale) + '\n'); return ''; };
  if (!text || width !== output.columns || !(height >= 1)) return stop();
  const rl = createInterface({ input, output, terminal: false, ...(signal ? { signal } : {}) });
  const closed = new AbortController();
  rl.once('close', () => closed.abort());
  const ask = (question: string) => rl.question(question, { signal: closed.signal }).catch((error: unknown) => {
    if (closed.signal.aborted) return undefined;
    throw error;
  });
  let resized = false;
  const resize = () => { resized = true; closed.abort(); };
  output.once('resize', resize);
  try {
    const lines = text.match(/[^\n]*\n/gu) ?? [];
    for (let start = 0; start < lines.length; start += height) {
      output.write(lines.slice(start, start + height).join(''));
      const last = start + height >= lines.length;
      const answer = await ask(last ? confirm : more);
      if (resized) return stop();
      if (last) return answer?.trim() ?? '';
      if (answer !== '') return '';
    }
    return '';
  } finally { output.off('resize', resize); rl.close(); }
}

/**
 * `deckent policy upgrade --template current`: preview writes nothing; apply and rollback use
 * `policy.administer@1` (I2, audit, archive). The deprecated `v5` selector uses the same current plan.
 */
async function policyUpgradeCommand(argv: readonly string[], context: ApprovalCommandContext): Promise<ExitCode> {
  let json = false, template: string | undefined, scope: string | undefined, language: string | undefined, expect: string | undefined, mode: 'preview' | 'apply' | 'rollback' | undefined, previewRollback = false, only: string | undefined;
  for (let i = 2; i < argv.length; i++) {
    const flag = argv[i]!;
    if (flag === '--json' && !json) json = true;
    else if (!previewRollback && (flag === '--preview' && mode === 'rollback' || flag === '--rollback' && mode === 'preview')) { mode = 'preview'; previewRollback = true; }
    else if ((flag === '--preview' || flag === '--apply' || flag === '--rollback') && mode === undefined) mode = flag.slice(2) as 'preview' | 'apply' | 'rollback';
    else if (['--template', '--scope', '--lang', '--expect', '--only'].includes(flag)) {
      const value = argv[++i]; if (!value || value.startsWith('-')) throw ErrorRegistry.createError('CLI_USAGE');
      if (flag === '--template' && template === undefined) template = value; else if (flag === '--scope' && scope === undefined) scope = value;
      else if (flag === '--lang' && language === undefined) language = value; else if (flag === '--expect' && expect === undefined) expect = value;
      else if (flag === '--only' && only === undefined) only = value;
      else throw ErrorRegistry.createError('CLI_USAGE');
    } else throw ErrorRegistry.createError('CLI_USAGE');
  }
  // The proposal family remains v20 for preview, apply and rollback; the default rollback selects v21 execution.
  if ((template !== 'current' && template !== 'v5') || (expect !== undefined && mode !== 'apply' && mode !== 'rollback') || (only !== undefined && only !== 'ai-proposals' && only !== 'ai-execution') || !context.upgradePolicyTemplate) throw ErrorRegistry.createError('CLI_USAGE');
  const root = context.root ?? process.cwd(), env = context.env ?? process.env, config = await loadConfig(root, { env });
  const locale = commandLocale(context, language);
  const configured = (config['terminal'] as { scopeId?: unknown } | undefined)?.scopeId;
  const scopeId = scope ?? (typeof configured === 'string' ? configured : undefined);
  if (!scopeId) throw ErrorRegistry.createError('TERMINAL_SCOPE_REQUIRED');
  if (template === 'v5') (context.stderr ?? process.stderr).write(`${t('cli.policy.upgrade.deprecated', { scope: scopeId }, locale)}\n`);
  const request = { reason: t('cli.policy.upgrade.reason', {}, locale), ...(expect ? { expect } : {}), ...(only ? { only: only as 'ai-proposals' | 'ai-execution' } : {}) };
  const invoke = async () => {
    if (mode === 'apply' && only !== 'ai-proposals' && !json && cliMode(context).mode === 'interactive') {
      const read = context.previewPersonPolicyUpgrade ?? context.upgradePolicyTemplate!;
      const preview = await read(root, scopeId, { ...request, mode: 'preview' }, { env });
      if (expect && expect !== preview.revision) return { ...preview, status: 'conflict', reason: 'revision-changed', rules: [], summary: null, conflicts: [], covered: [] };
      if (preview.status !== 'preview') return preview;
      const rules = preview.rules ?? [], execution = rules.filter(rule => FIRST_RUN_CURRENT_UPGRADE_RULE_IDS.some(id => id === rule.id));
      if (!rules.length) return { ...preview, status: 'current' };
      if (execution.length) {
        if (preview.missing.length) return { ...preview, status: 'refused' };
        const mixed = execution.length !== rules.length, decision = executionGrantDecision(preview.executionHistory, locale, mixed);
        const selections = rules.flatMap(rule => {
          const grant = policyGrantSchema.safeParse(rule);
          return grant.success ? [grant.data.scopes] : [];
        });
        const scopes = [...new Set(selections.flatMap(selection => selection === 'all' ? [] : selection))];
        const held = [...(preview.covered ?? []).map(item => `${item.ruleId}: ${item.heldBy}`),
          ...(preview.executionContext ?? []).flatMap(rule => typeof rule === 'object' && rule !== null && 'id' in rule &&
            typeof rule.id === 'string' && !preview.conflicts?.includes(rule.id) && FIRST_RUN_CURRENT_UPGRADE_RULE_IDS.some(id => id === rule.id) ? [rule.id] : [])];
        const answer = await askCliCard({
          title: mixed ? t('policy.aiExecution.applyTitle', {}, locale) : t('setup.aiExecution.title', {}, locale), initial: decision.initial,
          body: [...(decision.reason ? [decision.reason] : []),
            ...policyExecutionLines(rules, scopeId, locale, preview.executionContext, 'card', preview.executionScopes),
            ...(preview.summary ?? '').split('\n'), ...policyExecutionScopeList(selections.length ? scopes : preview.executionScopes ?? [scopeId], selections.includes('all'), locale).split('\n'),
            ...(held.length ? [t('policy.aiExecution.covered', { grants: held.join(', ') }, locale)] : []),
            ...(preview.conflicts?.length ? [t('cli.policy.upgrade.conflicts', { ids: preview.conflicts.join(', ') }, locale)] : []),
            preview.revision, `deckent policy upgrade --template current --scope ${shellWord(scopeId)}${only ? ` --only ${shellWord(only)}` : ''} --preview`],
          hints: t('policy.aiExecution.applyHints', {}, locale), options: [
            { id: 'grant', label: mixed ? t('policy.aiExecution.applyYes', {}, locale) : t('setup.aiExecution.grant', {}, locale), role: 'yes' },
            { id: 'not-now', label: mixed ? t('policy.aiExecution.applyNo', {}, locale) : t('setup.aiExecution.notNow', {}, locale), role: 'no' }] },
        { ...context, locale, env, agentEnvironment: context.agentEnvironment });
        if (answer !== 'grant') return { ...preview, status: 'cancelled', rules: [], summary: null, covered: [], conflicts: [] };
      }
      // Bind the write to the ordered additions even when the preview did not need a card.
      return context.upgradePolicyTemplate!(root, scopeId, { ...request, mode, expect: preview.revision }, { env }, rules);
    }
    if (mode === 'rollback' && !json && cliMode(context).mode === 'interactive') {
      const preview = await context.upgradePolicyTemplate!(root, scopeId, { ...request, mode: 'preview', previewRollback: true }, { env });
      if (preview.status !== 'preview') return preview;
      const scopes = preview.executionScopeSelection?.ids ?? preview.executionScopes ?? [];
      (context.stdout ?? process.stdout).write(`${policyExecutionScopeList(scopes, preview.executionScopeSelection?.all === true, locale)}\n`);
      const answer = await askCliCard({ title: t('policy.aiExecution.rollbackTitle', {}, locale), body: (preview.summary ?? '').split('\n'),
        initial: 'no', options: [{ id: 'yes', label: t('policy.aiExecution.rollbackYes', {}, locale), role: 'yes' },
          { id: 'no', label: t('policy.aiExecution.rollbackNo', {}, locale), role: 'no' }] },
      { locale, env, stdin: context.stdin ?? process.stdin, stdout: context.stdout ?? process.stdout, agentEnvironment: context.agentEnvironment, ...(context.signal ? { signal: context.signal } : {}) });
      if (answer !== 'yes') return { ...preview, status: 'cancelled', summary: null, rules: [] };
      return context.upgradePolicyTemplate!(root, scopeId, { ...request, mode: 'rollback', expect: preview.revision }, { env });
    }
    return context.upgradePolicyTemplate!(root, scopeId, { ...request, mode: mode ?? 'preview', ...(previewRollback ? { previewRollback: true } : {}) }, { env });
  };
  const result = await invoke();
  const sinks = { ...(context.stdout ? { stdout: context.stdout } : {}), ...(context.stderr ? { stderr: context.stderr } : {}) };
  const missing = (view: PolicyUpgradeView) => view.missing.map(item => item === 'policy-administer' ? t('cli.policy.upgrade.missing.policyAdminister', {}, locale)
    : item === 'approval-decide' ? t('cli.policy.upgrade.missing.approvalDecide', {}, locale) : item === 'lockout' ? t('cli.policy.upgrade.missing.lockout', {}, locale)
    : t('cli.policy.upgrade.missing.delegation', {}, locale));
  emit(result, { ...sinks, json, render: view => {
    const head = view.status === 'cancelled' ? (mode === 'apply' ? t('cli.init.policyModes.cancelled', {}, locale) : t('policy.aiExecution.rollbackKept', {}, locale)) : view.status === 'preview' && previewRollback ? t('policy.aiExecution.rollbackPreview', { revision: view.revision }, locale) : view.status === 'preview' ? t('policy.aiExecution.upgradePreview', { revision: view.revision, scope: scopeId, selector: only ? ` --only ${shellWord(only)}` : '' }, locale)
      : view.status === 'upgraded' ? t('cli.policy.upgrade.upgraded', { scope: scopeId }, locale) : view.status === 'current' ? t('cli.policy.upgrade.current', {}, locale)
      : view.status === 'refused' ? t('cli.policy.upgrade.refused', {}, locale) : view.status === 'conflict' ? (view.reason === 'plan-changed' ? t('cli.policy.upgrade.planConflict', { revision: view.revision }, locale) : t('cli.policy.upgrade.conflict', { revision: view.revision }, locale))
      : view.status === 'rolled-back' ? t('cli.policy.upgrade.rolledBack', { ids: view.reason ?? '-' }, locale)
      // J3: a fresh first-run install has no upgrade to undo; a rollback without archived history is refused — neither is "not a first-run policy".
      : view.status === 'nothing-to-roll-back' ? view.reason === 'no-upgrade-recorded' ? t('cli.policy.upgrade.noUpgradeRecorded', { scope: scopeId }, locale) : t('cli.policy.upgrade.nothing', {}, locale)
      : view.reason === 'history-unavailable' ? t('cli.policy.upgrade.historyMissing', { scope: scopeId }, locale)
      : t('cli.policy.upgrade.unavailable', { reason: upgradeReason(view.reason, locale) }, locale);
    // A preview that would be refused says so before anything is tried.
    const lacking = missing(view), lack = view.status === 'preview' && lacking.length ? [t('cli.policy.upgrade.wouldRefuse', {}, locale), ...lacking] : view.status === 'refused' ? lacking : [];
    return [head, ...((view.status === 'rolled-back' || previewRollback) && view.executionScopes ? [policyExecutionScopeList(view.executionScopeSelection?.ids ?? view.executionScopes, view.executionScopeSelection?.all === true, locale)] : []), ...(previewRollback ? [] : policyExecutionLines(view.rules ?? [], scopeId, locale, view.executionContext, 'full', view.executionScopes)), ...(view.covered?.length ? [t('policy.aiExecution.covered', { grants: [...new Set(view.covered.map(item => item.heldBy))].join(', ') }, locale)] : []), ...(view.conflicts?.length ? [t('cli.policy.upgrade.conflicts', { ids: view.conflicts.join(', ') }, locale)] : []), ...(view.summary ? [view.summary] : []), ...lack].join('\n');
  } });
  if ((mode === 'apply' || mode === 'rollback') && ['conflict', 'refused', 'cancelled', 'unavailable'].includes(result.status)) {
    return EXIT_CODES.error;
  }
  return EXIT_CODES.success;
}

/** The engine's reason id for an unavailable first-run upgrade, in words (`not-first-run` → "elle kurulmuş politika"); an unknown id stays visible. */
const upgradeReason = (reason: string | null, locale: Locale) => reason === 'not-first-run' ? t('cli.policy.upgrade.reason.notFirstRun', {}, locale)
  : reason === 'not-this-person' ? t('cli.policy.upgrade.reason.notThisPerson', {}, locale) : reason === 'invalid' ? t('cli.policy.upgrade.reason.invalid', {}, locale) : reason ?? '-';
