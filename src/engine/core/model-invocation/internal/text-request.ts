import type { JsonObject } from '#domain/index.js';
import FRAME from './text-request.json' with { type: 'json' };

/** A text-only transport accepts one system prompt and one user transcript. Preserve every history entry and its role;
 * existing single-user role prompts keep their contents; a longer history ends with the person's new message as the request (v2). Previous tool messages remain context, never native tool calls or authority. The native port still validates and bounds the request. */
export function textOnlyModelInvocationRequest(request: JsonObject): JsonObject {
  const messages = request['messages'] as readonly JsonObject[], history = messages.filter(message => message['role'] !== 'system');
  return { model: request['model']!, max_completion_tokens: request['max_completion_tokens']!, stream: false,
    messages: [{ role: 'system', content: messages.filter(message => message['role'] === 'system').map(message => message['content']).join('\n\n') },
      { role: 'user', content: history.length === 1 && history[0]!['role'] === 'user' ? history[0]!['content']! : framed(history) }] };
}

/** v2 (B10): when the history ends with the person's message, that message is this turn's request, after the earlier messages as labelled JSON context. */
function framed(history: readonly JsonObject[]): string {
  const last = history.at(-1);
  return last?.['role'] === 'user' && typeof last['content'] === 'string'
    ? `${FRAME.earlier}\n${JSON.stringify(history.slice(0, -1))}\n\n${FRAME.current}\n${last['content']}` : JSON.stringify(history);
}
