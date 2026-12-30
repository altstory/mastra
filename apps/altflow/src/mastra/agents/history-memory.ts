import type { MastraDBMessage } from '@mastra/core/agent/message-list';
import type { MemoryConfigInternal } from '@mastra/core/memory';
import { isObservationalMemoryEnabled } from '@mastra/core/memory';
import { Memory, recallTool } from '@mastra/memory';
import { creatorGatewayContextKey } from '../creator-gateway-auth';
import { mayReadReferences, projectConversation } from './reference-visibility';

function redactMessages<T extends { messages: MastraDBMessage[] }>(result: T): T {
  return { ...result, messages: projectConversation(result.messages) as MastraDBMessage[] };
}

/** Apply the same reference visibility policy to history browsing in either memory mode. */
export class HistoryMemory extends Memory {
  override listTools(config?: MemoryConfigInternal) {
    const tools = super.listTools(config);
    const effective = this.getMergedThreadConfig(config);
    if (effective.lastMessages === false) {
      delete tools.recall;
      return tools;
    }
    const recall: (typeof tools)[string] = isObservationalMemoryEnabled(effective.observationalMemory)
      ? tools.recall
      : recallTool(effective, { retrievalScope: 'resource', searchEnabled: false });
    const currentThreadRecall = recallTool(effective, { retrievalScope: 'thread', searchEnabled: false });
    if (recall?.execute && currentThreadRecall?.execute) {
      const browse = recall.execute;
      const browseCurrentThread = currentThreadRecall.execute;
      recall.execute = async (input, context) => {
        if (!context || mayReadReferences(context.requestContext)) return browse(input, context);
        // Product authors have not authorized references across conversations, so only the current one is readable.
        const product = Boolean(context.requestContext?.getRaw(creatorGatewayContextKey));
        const { threadId } = input as { threadId?: string };
        if (product && threadId && threadId !== 'current' && threadId !== context.agent?.threadId)
          throw new Error('只能回看当前会话。需要其他会话的内容时，请用户把那段内容贴过来。');
        const execute = product ? browseCurrentThread : browse;
        const memory = {
          getThreadById: this.getThreadById.bind(this),
          listThreads: this.listThreads.bind(this),
          recall: async (args: Parameters<Memory['recall']>[0]) => redactMessages(await this.recall(args)),
          getMemoryStore: async () => {
            const store = await this.getMemoryStore();
            return {
              listMessagesById: async (args: Parameters<typeof store.listMessagesById>[0]) =>
                redactMessages(await store.listMessagesById(args)),
            };
          },
        };
        const projectedContext = { ...context, memory };
        return execute(input, projectedContext);
      };
      tools.recall = recall;
    }
    return tools;
  }
}
