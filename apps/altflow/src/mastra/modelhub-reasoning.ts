/**
 * DeepSeek rejects a request when an assistant tool-call message after the last user message has no
 * `reasoning_content`, and accepts an empty string. It thinks even at the `off` level. The
 * OpenAI-compatible adapter omits the field whenever a step carried no reasoning, so resuming such a
 * turn (answering ask_user) failed with a 400. The other catalog models accept the empty field.
 */
export function fillToolCallReasoning(messages: unknown) {
  if (!Array.isArray(messages)) return messages;
  return messages.map(message =>
    typeof message === 'object' &&
    message !== null &&
    message.role === 'assistant' &&
    Array.isArray(message.tool_calls) &&
    message.tool_calls.length > 0 &&
    typeof message.reasoning_content !== 'string'
      ? { ...message, reasoning_content: '' }
      : message,
  );
}
