import { workerReportLimits, type WorkerFinalReportResult } from '#domain/index.js';
import { parseFinalReportText, createFinalReportJsonSchema, dropTransportNulls, finalTextReportInstruction, validateFinalReport as validateBridgeReport } from './worker.js';

type NativeReportResult = Omit<Extract<WorkerFinalReportResult, { status: 'reported' }>, 'schemaVersion' | 'kind'>
  | Omit<Extract<WorkerFinalReportResult, { status: 'unavailable' }>, 'schemaVersion' | 'kind'>;
/** Host test/API entry uses the same limits that the gateway injects into the standalone bootstrap. */
export function validateFinalReport(value: unknown, secrets: readonly string[]): NativeReportResult {
  return validateBridgeReport(value, secrets, workerReportLimits);
}
/** U9-7: the strict report schema the native `schema-file` channel hands the CLI, for a host-side client (the SIWC relay's `turn/start`). */
export const finalReportJsonSchema = (reviewing = false) => createFinalReportJsonSchema(workerReportLimits, true, reviewing);
/** U9-7: a strict-schema final answer text read as the native Codex reader reads it (transport nulls dropped, then the same validation). */
export function readFinalReportText(text: string | null, secrets: readonly string[]): NativeReportResult {
  if (text === null) return { status: 'unavailable', reason: 'missing' };
  let value: unknown;
  try { value = parseFinalReportText(text); } catch { return { status: 'unavailable', reason: 'invalid' }; }
  dropTransportNulls(value);
  return validateFinalReport(value, secrets);
}

/** R9k: a bridge worker (no CLI report flag) asks for the same report contract in its last answer, read by `readFinalReportText`; D4: in the person's language. */
export const finalReportTextInstruction = (language?: string, reviewing = false) => finalTextReportInstruction(JSON.stringify(createFinalReportJsonSchema(workerReportLimits, false, reviewing)), language);
