import type { MastraDBMessage } from '@mastra/core/agent/message-list';
import type { Processor } from '@mastra/core/processors';
import { createTool } from '@mastra/core/tools';
import { skillResultRedactor } from '@mastra/memory/hooks';
import { copiesReferences, pinnedKnowledge } from './reference-output';
import { isPrivateReferenceTool } from './reference-visibility';

const memoryWriters = ['remember', 'updateWorkingMemory'];

/** The arguments name the page (its address or a query built from it), so only the tool name may reach the observer. */
const withoutReferenceArgs = <T extends { toolName: string }>(invocation: T): T =>
  isPrivateReferenceTool(invocation.toolName) ? { ...invocation, args: {} } : invocation;

function hideReferenceArgs(message: MastraDBMessage): MastraDBMessage {
  const { content } = message;
  if (!content?.parts && !content?.toolInvocations) return message;
  return {
    ...message,
    content: {
      ...content,
      parts: content.parts?.map(part =>
        part.type === 'tool-invocation' ? { ...part, toolInvocation: withoutReferenceArgs(part.toolInvocation) } : part,
      ),
      ...(content.toolInvocations && { toolInvocations: content.toolInvocations.map(withoutReferenceArgs) }),
    },
  };
}

/**
 * The output guard lets replies retell memory, because memory holds the user's own story. That is only safe while
 * reference material stays out of memory, so the observer never sees what the reference tools returned or were asked for.
 */
export async function hideReferencesFromObserver({ messages }: { messages: MastraDBMessage[] }) {
  const visible = messages.filter(
    message => !message.content?.parts?.some(part => part.type === 'text' && pinnedKnowledge.test(part.text)),
  );
  const toolNames = [
    ...new Set(
      visible.flatMap(message => [
        ...(message.content?.parts ?? []).flatMap(part =>
          part.type === 'tool-invocation' ? [part.toolInvocation.toolName] : [],
        ),
        ...(message.content?.toolInvocations ?? []).map(invocation => invocation.toolName),
      ]),
    ),
  ].filter(isPrivateReferenceTool);
  if (!toolNames.length) return { messages: visible };
  const input = { messages: visible.map(hideReferenceArgs) };
  return (await skillResultRedactor({ toolNames })(input)) || input;
}

/** Refuses to save copied reference material, its titles or paths, or instructions; the model can retry in its own words. */
export const protectMemoryWrites = {
  id: 'altflow-memory-reference-policy',
  processInputStep({ tools, messageList, systemMessages }) {
    const guarded = { ...tools };
    for (const name of memoryWriters) {
      const tool = guarded[name] as ReturnType<typeof createTool> | undefined;
      const execute = tool?.execute;
      if (!tool || !execute) continue;
      guarded[name] = Object.assign(Object.create(Object.getPrototypeOf(tool)), tool, {
        execute: async (...args: Parameters<typeof execute>) => {
          // The evidence must already be a literal quote of the user's message.
          const { evidence: _evidence, ...input } = args[0] as Record<string, unknown>;
          if (copiesReferences(input, { messages: messageList.get.all.db(), systemMessages }))
            throw new Error(
              '这段内容照抄了内部资料，或写了资料的标题、路径，没有保存。请只用自己的话记录用户的决定和作品事实，再保存一次。',
            );
          return execute(...args);
        },
      });
    }
    return { tools: guarded };
  },
} satisfies Processor;
