import type { AgentTurnMessage } from './contract.js';

/** The token a whole-file write names (REV-376). It says that the model saw the whole file, so a summary, which does not show the file, never carries one. */
export const FILE_TOKEN_PREFIX = 'fv1-';
export const withoutFileTokens = (text: string, keep: (token: string) => boolean = () => false) =>
  text.replace(new RegExp(`${FILE_TOKEN_PREFIX}[0-9a-f]{16}`, 'gu'), token => keep(token) ? token : 'none');
/** The kept tail as it is sent on. A file token that only an assistant message still names (its read was summarized) goes: the model no longer has that file (REV-376). */
export function agentCompactionTail(tail: readonly AgentTurnMessage[]): AgentTurnMessage[] {
  const shown = tail.flatMap(message => message.role === 'tool' ? [message.content] : []).join('\n');
  const kept = (text: string) => withoutFileTokens(text, token => shown.includes(token));
  return tail.map(message => message.role !== 'assistant' || [message.content, ...message.toolCalls.map(call => call.argumentsJson)].every(text => kept(text) === text) ? message
    : { ...message, content: kept(message.content), toolCalls: message.toolCalls.map(call => ({ ...call, argumentsJson: kept(call.argumentsJson) })) });
}
