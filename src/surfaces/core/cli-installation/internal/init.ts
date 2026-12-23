import { policyGrantDescription, policyExecutionLines } from '#engine/index.js';
import { ownerBaselineCommand, parseBaseline } from './owner-baseline.js';
import { identityCommand } from './identity.js';
import { initRegistryCommand } from './registry.js';
import { isAbsolute } from 'node:path';
import { shellWord, optionalField, ErrorRegistry, emit, formatValue, loadConfigLanguage, resolveLocale, t, terminalSafeText, type ExitCode, type Locale, type ConfigLoadOptions } from '#platform/index.js';
import { policyPreviewText } from './policy-preview.js';
import { parseModes, policyModesCommand, typedMode } from './policy-modes.js';
import { globalFolderNotice, installationRegistrationFields, installationRegistrationNotice, type InstallationRegistrationDetail } from '#surfaces/core/cli-human/index.js';
import type { InstallationPreview, InstallationEvidencePreview, InstallationPublicationApplication } from '#engine/index.js';
import type { InstallationCommandContext } from './context.js';

interface InstallationPreviewInput { readonly profilePath: string; readonly allowShutdown: boolean }
export type InstallationPreviewHandler = (projectRoot: string, input: InstallationPreviewInput) => Promise<InstallationPreview>;
export type InstallationInspectionHandler = (projectRoot: string, input: InstallationPreviewInput & { readonly dockerExecutable: string }) => Promise<InstallationEvidencePreview>;
interface InstallationApplyInput extends InstallationPreviewInput {
  readonly profilePath: string; readonly dockerExecutable: string; readonly proposalDigest: string; readonly acceptCustom: true;
}
interface InstallationResumeInput {
  readonly allowShutdown: boolean; readonly dockerExecutable: string; readonly proposalDigest: string; readonly acceptCustom: true;
}
type InstallationPublicationResult = Awaited<ReturnType<InstallationPublicationApplication['apply']>>;
export type InstallationApplyHandler = (projectRoot: string, input: InstallationApplyInput) => Promise<InstallationPublicationResult>;
export type InstallationResumeHandler = (projectRoot: string, input: InstallationResumeInput) => Promise<InstallationPublicationResult>;
// SCR-B (owner 2026-09-28, checkpoint option B): a Docker/pool-free installation of just policy.json + bindings.json,
// journaled the same way as the resources above, for a fresh, terminal-only project. No supplied profile: the
// versioned default template is product-fixed (proof/SCR-B-2026-09-28/review.md), the only input is which scope
// it is granted for.
export type PolicyTemplatePreviewHandler = (projectRoot: string, scopeId: string) => Promise<unknown>;
export type PolicyTemplateApplyHandler = (projectRoot: string, scopeId: string, interaction?: { readonly json: boolean }) => Promise<{ readonly status: string; readonly registration?: InstallationRegistrationDetail }>;
type Person = { readonly issuer: string; readonly subject: string };
/** Owner 2026-10-07: the first-run v4 → v5 migration (`--upgrade`); `apply: false` reads only. `person` (lead 2026-10-08): the person a hand-built
 * policy's file owner names (`--person <issuer>/<subject>`). */
export type PolicyTemplateUpgradeHandler = (projectRoot: string, scopeId: string, apply: boolean, expect?: string, person?: Person, options?: ConfigLoadOptions, baselineOnly?: boolean) => Promise<{ readonly status: string;
  readonly publications?: readonly number[]; readonly publicationsAtomic?: false; readonly baselineRevision?: string;
  readonly executionStatus?: 'added' | 'not-added' | 'unknown'; readonly publicationStatus?: 'unknown'; readonly publicationKey?: string;
  readonly reason?: string | null; readonly revision?: string | null; readonly rules?: readonly unknown[]; readonly executionContext?: readonly unknown[]; readonly executionScopes?: readonly string[]; readonly conflicts?: readonly string[]; readonly wireRules?: readonly string[]; readonly covered?: readonly { readonly ruleId: string; readonly heldBy: string }[];
  readonly systemRows?: { readonly status: string; readonly packageDigest: string; readonly reason: string | null; readonly conflicts: readonly string[]; readonly withheld: readonly string[] };
  readonly basis?: string | null; readonly person?: Person | null; readonly people?: readonly Person[];
  /** v12 (owner 2026-10-16): what happened to `service.identity` (written/planned/kept/other-scope/skipped/not-set). */
  readonly serviceIdentity?: { readonly status: string; readonly identity: { readonly scopeId: string; readonly serviceId: string } | null; readonly code?: string };
  /** v12 (Astra 2596): the `--expect` token binding the policy revision and the runtime service identity the plan names. */
  readonly expect?: string | null }>;
/** `<issuer>/<subject>`, split at the last `/` (an issuer may itself contain one); both parts non-empty. Identity rules are the engine's. */
function parsePerson(value: string | undefined): Person {
  const at = value?.lastIndexOf('/') ?? -1;
  if (!value || value.startsWith('-') || at <= 0 || at === value.length - 1) throw ErrorRegistry.createError('CLI_USAGE');
  return { issuer: value.slice(0, at), subject: value.slice(at + 1) };
}

/** Preview is deliberately non-mutating. No surface invents profile data or policy grants. */
export async function initCommand(argv: readonly string[], context: InstallationCommandContext): Promise<void | ExitCode> {
  if (argv[1] === 'registry') return initRegistryCommand(argv, context);
  // Bare init and its flags render the setup plan (I-S4), where the bridges are one stage; `--preview` keeps the bridges preview JSON.
  if (argv[1] === undefined || (argv[1].startsWith('--') && argv[1] !== '--help')) {
    if (argv.slice(1).some(flag => flag.startsWith('--preview'))) return (await import('#surfaces/core/project-instructions/index.js')).instructionInitCommand(argv, context);
    return (await import('#surfaces/core/setup/index.js')).setupInitCommand(argv, context);
  }
  if (argv[1] === 'identity') return identityCommand(argv, context);
  const action = argv[1]; let profilePath: string | undefined, language: string | undefined, dockerExecutable: string | undefined;
  let proposalDigest: string | undefined, json = false, allowShutdown = false, acceptCustom = false;
  let scopeId: string | undefined, policyPreview = false, policyApply = false, policyUpgrade = false, expect: string | undefined, person: Person | undefined;
  let families: readonly string[] | undefined;
  let modes: readonly string[] | undefined, modesText: string | undefined;
  if (!['preview', 'inspect', 'apply', 'resume', 'policy', 'pool', '--help', '-h'].includes(action ?? '')) throw ErrorRegistry.createError('CLI_USAGE');
  for (let i = 2; i < argv.length; i++) {
    const flag = argv[i];
    if (flag === '--json' && !json) { json = true; continue; }
    if (flag === '--allow-shutdown' && !allowShutdown) { allowShutdown = true; continue; }
    if (flag === '--no-color') continue;
    if (flag === '--preview' && ['policy', 'pool'].includes(action) && !policyPreview && !policyApply) { policyPreview = true; continue; }
    if (flag === '--apply' && ['policy', 'pool'].includes(action) && !policyApply && !policyPreview) { policyApply = true; continue; }
    if (flag === '--upgrade' && action === 'policy' && !policyUpgrade) { policyUpgrade = true; continue; }
    if (flag === '--expect' && action === 'policy' && expect === undefined) {
      expect = argv[++i];
      if (!expect || expect.startsWith('-')) throw ErrorRegistry.createError('CLI_USAGE');
      continue;
    }
    if (flag === '--person' && action === 'policy' && person === undefined) { person = parsePerson(argv[++i]); continue; }
    if (flag === '--owner-baseline' && action === 'policy' && families === undefined) { families = parseBaseline(argv[++i]); continue; }
    if (flag === '--modes' && action === 'policy' && modes === undefined && families === undefined) { modesText = argv[++i]; modes = parseModes(modesText); continue; }
    if (flag === '--scope' && ['policy', 'pool'].includes(action) && scopeId === undefined) {
      scopeId = argv[++i];
      if (!scopeId || scopeId.startsWith('-')) throw ErrorRegistry.createError('CLI_USAGE');
      continue;
    }
    if (flag === '--docker-executable' && ['inspect', 'apply', 'resume'].includes(action ?? '') && dockerExecutable === undefined) {
      dockerExecutable = argv[++i];
      if (!dockerExecutable || dockerExecutable.startsWith('-') || !isAbsolute(dockerExecutable)) throw ErrorRegistry.createError('CLI_USAGE');
      continue;
    }
    if (flag === '--proposal' && ['apply', 'resume'].includes(action ?? '') && proposalDigest === undefined) {
      proposalDigest = argv[++i];
      if (!proposalDigest || !/^[a-f0-9]{64}$/.test(proposalDigest)) throw ErrorRegistry.createError('CLI_USAGE');
      continue;
    }
    if (flag === '--accept-custom' && ['apply', 'resume'].includes(action ?? '') && !acceptCustom) { acceptCustom = true; continue; }
    if (flag === '--profile' && action !== 'resume' && profilePath === undefined) {
      profilePath = argv[++i];
      if (!profilePath || profilePath.startsWith('-')) throw ErrorRegistry.createError('CLI_USAGE');
      continue;
    }
    if (flag === '--lang' && language === undefined) {
      language = argv[++i];
      if (!language || language.startsWith('-')) throw ErrorRegistry.createError('CLI_USAGE');
      continue;
    }
    throw ErrorRegistry.createError('CLI_USAGE');
  }
  // The host's resolved locale (config language included) is the config-level fallback; a direct call without one keeps the config read for the actions that print.
  const locale = resolveLocale(language, context.env, context.locale ?? ((policyUpgrade || families !== undefined || modes !== undefined || action === 'pool') && language === undefined
    ? await loadConfigLanguage(context.root, { ...(context.env ? { env: context.env } : {}) }) : undefined)); context.onLocale?.(locale);
  const sinks = { ...(context.stdout ? { stdout: context.stdout } : {}), ...(context.stderr ? { stderr: context.stderr } : {}) };
  if (action === '--help' || action === '-h') {
    if (profilePath || dockerExecutable || proposalDigest || acceptCustom || allowShutdown || json) throw ErrorRegistry.createError('CLI_USAGE');
    emit(t('cli.help.initPreview', {}, locale), sinks); return;
  }
  const root = context.root ?? process.cwd();
  if (action === 'pool') {
    if (!scopeId || policyPreview === policyApply || profilePath || allowShutdown || !context.installConfiguredExecutionPool) throw ErrorRegistry.createError('CLI_USAGE');
    const result = await context.installConfiguredExecutionPool(root, scopeId, policyApply);
    emit(result, { ...sinks, json, render: value => {
      const pool = value.configured;
      const params = { scope: terminalSafeText(scopeId!), pool: terminalSafeText(pool?.poolId ?? '-'),
        execution: pool?.capacity.executionSlots ?? '-', inFlight: pool?.capacity.inFlightSlots ?? '-',
        storedExecution: value.stored?.capacity.executionSlots ?? '-', storedInFlight: value.stored?.capacity.inFlightSlots ?? '-',
        reason: value.reason ?? '-', version: value.ledgerVersion ?? '-' };
      return value.reason === 'not-owner' ? t('cli.init.pool.notOwner', params, locale)
        : value.reason === 'ledger-version' ? t('cli.init.pool.ledgerVersion', params, locale)
        : value.status === 'preview' ? t('cli.init.pool.preview', params, locale)
        : value.status === 'created' ? t('cli.init.pool.created', params, locale)
        : value.status === 'current' ? t('cli.init.pool.current', params, locale)
        : value.status === 'conflict' ? t('cli.init.pool.conflict', params, locale)
        : value.reason === 'invalid-admission' ? t('cli.init.pool.noAdmission', params, locale) // BeUser re-walk: the field and the managed first step
        : t('cli.init.pool.unavailable', params, locale);
    } });
    if (policyApply && (result.status === 'conflict' || result.status === 'unavailable')) return 1;
    return;
  }
  if (action === 'resume') {
    if (!dockerExecutable || !proposalDigest || !acceptCustom || !context.resumeInstallation) throw ErrorRegistry.createError('CLI_USAGE');
    const result = await context.resumeInstallation(root, { allowShutdown, dockerExecutable, proposalDigest, acceptCustom: true });
    emit(result, { ...sinks, json, render: value => `${t('cli.init.applied', {}, locale)}\n${formatValue(value)}` });
    return;
  }
  if (action === 'policy') {
    // PRE-9: `--modes` is its own installer change; never together with `--upgrade`.
    if (families !== undefined && (modes !== undefined || policyUpgrade)) throw ErrorRegistry.createError('CLI_USAGE');
    if (modes !== undefined && policyUpgrade) throw ErrorRegistry.createError('CLI_USAGE');
    if ((expect !== undefined || person !== undefined) && !policyUpgrade && modes === undefined && families === undefined) throw ErrorRegistry.createError('CLI_USAGE');
    if (policyPreview === policyApply || profilePath || dockerExecutable || proposalDigest || acceptCustom || allowShutdown) {
      throw ErrorRegistry.createError('CLI_USAGE');
    }
    if (!policyUpgrade && !families && !modes && (scopeId || policyApply) && context.inspectRestoredInstallation
      && await (await import('#surfaces/core/setup/index.js')).reportRestoredInstallation(context, locale, json)) return;
    if (!scopeId) throw ErrorRegistry.createError('CLI_USAGE');
    if (families !== undefined) return ownerBaselineCommand(context, { root, scopeId, families, apply: policyApply, json, locale, sinks,
      ...optionalField('expect', expect), ...optionalField('person', person) });
    if (modes !== undefined) {
      return policyModesCommand(context, { root, scopeId, modes, modesText: modesText!, apply: policyApply, json, locale, sinks,
        ...optionalField('expect', expect), ...optionalField('person', person) });
    }
    if (policyUpgrade) {
      if (!context.upgradePolicyTemplateInstallation || (expect !== undefined && !policyApply)) throw ErrorRegistry.createError('CLI_USAGE');
      const result = await context.upgradePolicyTemplateInstallation(root, scopeId, policyApply, expect, person, { env: context.env ?? process.env });
      emit(result, { ...sinks, json, render: value => policyUpgradeText(value, scopeId!, locale, typedMode(policyApply, expect)) });
      if (policyApply && ((result.status !== 'upgraded' && result.status !== 'current')
        || result.publicationStatus === 'unknown' || result.executionStatus === 'not-added' || result.executionStatus === 'unknown')) return 1;
      return;
    }
    if (policyApply) {
      if (!context.applyPolicyTemplateInstallation) throw ErrorRegistry.createError('CLI_USAGE');
      const result = await context.applyPolicyTemplateInstallation(root, scopeId, { json });
      const globalFolder = await context.inspectSetupGlobalFolder?.(root, { env: context.env ?? process.env, language: locale });
      const { registration } = result, notice = installationRegistrationNotice(registration, locale, globalFolder), skipped = globalFolderNotice(globalFolder, locale), fields = registration && installationRegistrationFields(registration, globalFolder);
      const output = json ? { ...result, ...(fields !== registration ? { registration: fields } : registration?.status === 'unproven' ? { registration: { ...registration, message: installationRegistrationNotice(registration, locale) } } : {}),
        ...(globalFolder ? { globalFolder: { ...globalFolder, message: skipped } } : {}) } : result;
      emit(output, { ...sinks, json, render: value => [formatValue(value), notice, skipped].filter(Boolean).join('\n') });
      return;
    }
    if (!context.previewPolicyTemplateInstallation) throw ErrorRegistry.createError('CLI_USAGE');
    const result = await context.previewPolicyTemplateInstallation(root, scopeId);
    emit(result, { ...sinks, json, render: value => [policyPreviewText(value, locale),
      ...serviceIdentityText((value as { serviceIdentity?: Parameters<typeof serviceIdentityText>[0] }).serviceIdentity, locale)].join('\n') });
    return;
  }
  if (!profilePath) throw ErrorRegistry.createError('INSTALL_PROFILE_REQUIRED');
  if (action === 'apply') {
    if (!dockerExecutable || !proposalDigest || !acceptCustom || !context.applyInstallation) throw ErrorRegistry.createError('CLI_USAGE');
    const result = await context.applyInstallation(root, { profilePath, allowShutdown, dockerExecutable, proposalDigest, acceptCustom: true });
    emit(result, { ...sinks, json, render: value => `${t('cli.init.applied', {}, locale)}\n${formatValue(value)}` });
    return;
  }
  if (action === 'inspect') {
    if (!dockerExecutable) throw ErrorRegistry.createError('INSTALL_INSPECTION_CONTROL_REQUIRED');
    if (!context.inspectInstallation) throw ErrorRegistry.createError('INSTALL_INSPECTION_UNAVAILABLE');
    const result = await context.inspectInstallation(root, { profilePath, allowShutdown, dockerExecutable });
    emit(result, { ...sinks, json, render: value => `${t('cli.init.evidenceOnly', {}, locale)}\n${formatValue(value)}` });
    return;
  }
  if (!context.previewInstallation) throw ErrorRegistry.createError('INSTALL_PREVIEW_UNAVAILABLE');
  const result = await context.previewInstallation(root, { profilePath, allowShutdown });
  emit(result, { ...sinks, json, render: value => `${t('cli.init.previewOnly', {}, locale)}\n${formatValue(value)}` });
}

/** `init policy --upgrade` in the person's words: what happened, the exact next command, the rules added, and what is kept as it is. */
function policyUpgradeText(value: Awaited<ReturnType<PolicyTemplateUpgradeHandler>>, scope: string, locale: Locale, typed: string): string {
  const revision = value.revision ?? '-', who = (item: Person) => terminalSafeText(`${item.issuer}/${item.subject}`), named = value.person ? who(value.person) : '-';
  // The next command repeats `--person` whenever it was given: without it the apply could be refused or name another person.
  const person = value.person ? ` --person ${shellWord(named)}` : '', handBuilt = value.basis === 'named-person';
  const people = (value.people ?? []).map(who).join(', ') || '-';
  const expect = value.expect ?? revision; // the apply must repeat exactly this token (policy revision + service identity)
  const command = value.executionStatus === 'not-added' ? `deckent init policy --scope ${shellWord(terminalSafeText(scope))} --upgrade --preview${person}` : `deckent policy status --scope ${shellWord(terminalSafeText(scope))}`;
  // A proven refusal and an unverified publication have different next steps; neither inherits "nothing was written".
  const head = value.executionStatus === 'added' ? t('cli.init.policyUpgrade.executionAdded', { revision: terminalSafeText(revision) }, locale)
    : value.executionStatus === 'not-added' ? t('cli.init.policyUpgrade.executionNotAdded', { command }, locale)
    : value.executionStatus === 'unknown' ? t('cli.init.policyUpgrade.executionUnknown', { key: terminalSafeText(value.publicationKey ?? '-'), command }, locale)
    : value.publicationStatus === 'unknown' ? t('cli.init.policyUpgrade.publicationUnknown', { key: terminalSafeText(value.publicationKey ?? '-'), command }, locale)
    : value.status === 'preview' ? handBuilt ? t('cli.init.policyUpgrade.previewPerson', { scope, revision: expect, person }, locale) : t('cli.init.policyUpgrade.preview', { scope, revision: expect, person }, locale)
    : value.status === 'upgraded' ? handBuilt ? t('cli.init.policyUpgrade.upgradedPerson', {}, locale) : t('cli.init.policyUpgrade.upgraded', {}, locale)
    : value.status === 'current' ? handBuilt ? t('cli.init.policyUpgrade.currentPerson', {}, locale) : t('cli.init.policyUpgrade.current', {}, locale)
    : value.reason === 'service-identity-changed' ? t('cli.init.policyUpgrade.serviceIdentityChanged', { scope }, locale)
    : value.reason === 'service-identity-unbound' ? t('cli.init.policyUpgrade.serviceIdentityUnbound', { scope }, locale)
    : value.status === 'conflict' ? t('cli.init.policyUpgrade.conflict', { revision }, locale)
    : value.reason === 'not-owner' ? t('cli.init.policyUpgrade.notOwner', { scope }, locale)
    : value.reason === 'not-first-run' ? t('cli.init.policyUpgrade.handBuilt', { scope, people, typed }, locale)
    : value.reason === 'person-not-named' ? t('cli.init.policyUpgrade.personNotNamed', { scope, person: named, people }, locale)
    : t('cli.init.policyUpgrade.unavailable', {}, locale);
  const description = policyGrantDescription(value.rules ?? []);
  const rules = description ? [description] : [];
  const kept = (value.conflicts ?? []).length ? [t('cli.init.policyUpgrade.conflicts', { ids: value.conflicts!.join(', ') }, locale)] : [];
  const wire = (value.wireRules ?? []).length ? [t('cli.init.policyUpgrade.wireRules', { ids: value.wireRules!.join(', ') }, locale)] : [];
  const rows = value.systemRows ? [t('beuser.installation.systemRows', { status: value.systemRows.status, digest: value.systemRows.packageDigest, reason: value.systemRows.reason ?? '-', conflicts: value.systemRows.conflicts.join(', ') || '-', withheld: value.systemRows.withheld.join(', ') || '-' }, locale)] : [];
  return [...(value.baselineRevision ? [t('cli.init.policyUpgrade.baselineUpdated', { baselineRevision: terminalSafeText(value.baselineRevision) }, locale)] : []), head,
    ...(value.publications?.length ? [t('cli.init.policyUpgrade.publications', { versions: value.publications.join(' → ') }, locale)] : []),
    ...policyExecutionLines(value.rules ?? [], scope, locale, value.executionContext, 'full', value.executionScopes), ...rules, ...kept, ...(value.covered?.length ? [t('policy.aiExecution.covered', { grants: [...new Set(value.covered.map(item => item.heldBy))].join(', ') }, locale)] : []), ...wire, ...rows, ...serviceIdentityText(value.serviceIdentity, locale)].join('\n');
}
/** The `service.identity` line (v12): only when something was written, is planned, names another scope or was refused; kept/skipped say nothing. */
function serviceIdentityText(value: Awaited<ReturnType<PolicyTemplateUpgradeHandler>>['serviceIdentity'], locale: Locale): string[] {
  if (!value) return [];
  const params = { scope: terminalSafeText(value.identity?.scopeId ?? '-'), service: terminalSafeText(value.identity?.serviceId ?? '-'), code: terminalSafeText(value.code ?? '-') };
  return value.status === 'written' ? [t('cli.init.policyUpgrade.serviceIdentityWritten', params, locale)]
    : value.status === 'planned' ? [t('cli.init.policyUpgrade.serviceIdentityPlanned', params, locale)]
    : value.status === 'other-scope' ? [t('cli.init.policyUpgrade.serviceIdentityOtherScope', params, locale)]
    : value.status === 'not-set' ? [t('cli.init.policyUpgrade.serviceIdentityNotSet', params, locale)] : [];
}
