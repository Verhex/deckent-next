import type { AgentTurnMessage } from './contract.js';

/** The token a whole-file write names (REV-376). It says that the model saw the whole file, so a summary, which does not show the file, never carries one. */
export const FILE_TOKEN_PREFIX = 'fv1-';
export const withoutFileTokens = (text: string, keep: (token: string) => boolean = () => false) =>
  text.replace(new RegExp(`${FILE_TOKEN_PREFIX}[0-9a-f]{16}`, 'gu'), token => keep(token) ? token : 'none');
/** A message without its file tokens (assistant text and call arguments too). A provider continuation that names one goes whole: its parts are not ours to change. */
export function messageWithoutFileTokens<T extends AgentTurnMessage>(message: T, keep?: (token: string) => boolean): T {
  const clean = (text: string) => withoutFileTokens(text, keep), content = clean(message.content);
  if (message.role !== 'assistant') return content === message.content ? message : { ...message, content };
  const { continuation, ...rest } = message, native = JSON.stringify(continuation ?? null), whole = clean(native) === native;
  if (whole && content === message.content && message.toolCalls.every(call => clean(call.argumentsJson) === call.argumentsJson)) return message;
  return { ...rest, ...(continuation && whole ? { continuation } : {}), content, toolCalls: message.toolCalls.map(call => ({ ...call, argumentsJson: clean(call.argumentsJson) })) } as unknown as T;
}
/** The kept tail as it is sent on. A file token that only an assistant message still names (its read was summarized) goes: the model no longer has that file (REV-376). */
export function agentCompactionTail(tail: readonly AgentTurnMessage[]): AgentTurnMessage[] {
  const shown = tail.flatMap(message => message.role === 'tool' ? [message.content] : []).join('\n');
  return tail.map(message => message.role === 'assistant' ? messageWithoutFileTokens(message, token => shown.includes(token)) : message);
}
