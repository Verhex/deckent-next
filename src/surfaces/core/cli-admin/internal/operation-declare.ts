import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { ErrorRegistry, EXIT_CODES, emit, isCodedError, loadConfig, t, type ConfigLoadOptions, type ExitCode, type Locale } from '#platform/index.js';
import { effectStatementSchema, type ApprovalRecord, type EffectStatement } from '#domain/index.js';
import type { EffectOutcome } from '#engine/index.js';
import { withFounderStep } from '#surfaces/core/cli-human/index.js';
import { answerOnCard, cardIo } from '#surfaces/core/cli-approval/index.js';
import type { AdminCommandContext } from './context.js';
import { adminSinks } from './io.js';
import { requirePersonTerminal } from './secret-project.js';
export type OperationDeclareHandler = (root: string, statement: EffectStatement, options: ConfigLoadOptions, answered?: string, language?: Locale) => Promise<EffectOutcome | null>;

/** `deckent operation declare`: only the evidence file's name and digest are recorded; the file stays with the person. Exit 0 only once the command is closed. */
export async function declareOperation(context: AdminCommandContext, root: string, options: ConfigLoadOptions, values: ReadonlyMap<string, string>, locale: Locale, closed: (outcome: EffectOutcome) => string): Promise<ExitCode | void> {
  requirePersonTerminal(context, 'declareOperation');
  const { declareOperation: declare, inspectApproval } = context, file = values.get('--evidence'), scope = values.get('--scope'), command = values.get('--command-id');
  if (!declare || !file || !scope || !command) throw ErrorRegistry.createError('CLI_USAGE');
  const path = resolve(root, file), hash = createHash('sha256');
  try { const seen = await stat(path); if (!seen.isFile() || !seen.size) throw new Error(); for await (const part of createReadStream(path)) hash.update(part as Buffer); }
  catch (cause) { throw ErrorRegistry.createError('CLI_OPERATION_EVIDENCE_INVALID', { params: { file }, locale, cause }); }
  const statement = effectStatementSchema.safeParse({ scopeId: scope, commandId: command, outcome: values.get('--outcome'), reason: values.get('--reason'), artifact: { reference: basename(path), digest: hash.digest('hex') } });
  if (!statement.success) throw ErrorRegistry.createError('CLI_USAGE'); const say = (text: string) => { emit(text, adminSinks(context)); }, send = (answered?: string) => declare(root, statement.data, options, answered, locale);
  let outcome = await send().catch((error: unknown) => { throw withFounderStep(error, { cell: 'operation/declare', scope, family: 'operation-declare' }); });
  const waiting = ({ approvalId, expiresAt }: { approvalId: string; expiresAt: number }) => { say(t('cli.operation.declare.pending', { approvalId, expiresAt: new Date(expiresAt).toISOString() }, locale)); return EXIT_CODES.error; };
  const asked = outcome?.status === 'approval-pending' ? outcome.approval : null; // answered through the runtime service; without it the request stays open
  const card = asked && await inspectApproval?.({ schemaVersion: 1, scopeId: scope, approvalId: asked.approvalId }).catch((error: unknown) => { waiting(asked); throw error; }) as ApprovalRecord | undefined;
  if (card) {
    say(await answerOnCard(card, statement.data.reason, scope, context, cardIo(context, locale, (await loadConfig(root, options)).approvals.sessionTtlMs).ask, locale));
    try { outcome = await send(card.request.approvalId); }
    catch (error) { if (!isCodedError(error, 'APPROVAL_DENIED')) throw error; say(t('cli.operation.declare.denied', { command }, locale)); return EXIT_CODES.error; }
  }
  if (!outcome) throw ErrorRegistry.createError('CLI_OPERATION_NOT_FOUND', { params: { command, scope }, locale });
  if (outcome.status === 'approval-pending') return waiting(outcome.approval);
  say(outcome.status === 'declared' ? closed(outcome) : t('cli.operation.declare.settled', { command }, locale));
}
