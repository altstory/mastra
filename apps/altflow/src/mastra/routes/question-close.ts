type QuestionCall = { toolCallId: string; toolName: string; state: string };
type MessagePart = { type: string; toolInvocation?: QuestionCall };

/**
 * Turns every still-open tool call in a message that `matches` into an answered one, and reports how many it
 * closed. Callers use the count to tell a real close apart from a check that found nothing to close.
 */
export function closeOpenQuestionParts<P extends MessagePart>(
  parts: P[],
  matches: (call: { toolCallId: string; toolName: string }) => boolean,
  result: unknown,
): { parts: P[]; closed: number } {
  let closed = 0;
  const next = parts.map(part => {
    const call = part.type === 'tool-invocation' ? part.toolInvocation : undefined;
    if (!call || call.state !== 'call' || !matches(call)) return part;
    closed++;
    return { ...part, toolInvocation: { ...call, state: 'result' as const, result } } as P;
  });
  return { parts: closed ? next : parts, closed };
}
