import type { IterationCompleteContext } from '@mastra/core/agent';
import { isUserAuthoredMessage } from '@mastra/core/agent';
import type { MastraStorage, TaskRecord } from '@mastra/core/storage';
import { TASK_STATE_TYPE } from '@mastra/core/tools';
import { z } from 'zod';
import { finishSuggestedReplies } from '../tools/suggest-replies';
import { continueOutputRecovery } from './output-recovery';

const marker = '[altflow-task-finalization]';
const finalizationState = z.object({ runId: z.string(), attempts: z.number().int().nonnegative() });

export function taskFinalization(storage: MastraStorage) {
  return async (context: IterationCompleteContext) => {
    const recovery = continueOutputRecovery(context);
    if (recovery) return recovery;
    const suggestions = finishSuggestedReplies(context);
    if (
      !context.threadId ||
      (!suggestions && (!context.isFinal || context.finishReason !== 'stop')) ||
      context.toolCalls.some(call => call.name === 'ask_user' || call.name === 'submit_plan')
    )
      return suggestions;
    const first = context.messages.findLastIndex(isUserAuthoredMessage);
    if (first < 0) return suggestions;
    const currentMessages = context.messages.slice(first);
    const tracksWork = currentMessages.some(message =>
      message.content.parts.some(
        part =>
          part.type === 'tool-invocation' && /^task_(write|update|complete|check)$/.test(part.toolInvocation.toolName),
      ),
    );
    if (!tracksWork) return suggestions;
    const store = await storage.getStore('threadState');
    if (!store) return suggestions;
    const saved = finalizationState.safeParse(
      await store.getState({ threadId: context.threadId, type: 'altflow-task-finalization' }),
    );
    const attempts = saved.success && saved.data.runId === context.runId ? saved.data.attempts : 0;
    if (attempts >= 2) return suggestions;
    const tasks = await store.getState<TaskRecord[]>({ threadId: context.threadId, type: TASK_STATE_TYPE });
    const incomplete = tasks?.filter(task => task.status !== 'completed') ?? [];
    if (!incomplete.length) return suggestions;
    await store.setState({
      threadId: context.threadId,
      type: 'altflow-task-finalization',
      value: { runId: context.runId, attempts: attempts + 1 },
    });
    return {
      continue: true,
      feedback: `${marker} Reconcile the task list before ending this run. Use the existing task_check, task_complete or task_update tools. The durable list still contains: ${JSON.stringify(incomplete)}. Compare it with successful tool results and saved files from this run. Mark only work actually completed as completed. Successful file writes are already saved; never repeat a successful write, regenerate a delivered manuscript, or ask the user to save it manually just to fix task bookkeeping. If a task is genuinely unfinished, blocked, deferred or awaiting the user's decision, keep it incomplete, update its description with that reason and tell the user what remains. Do not invent completion or expand the authorized scope. Do not repeat the delivered content. This is reconciliation ${attempts + 1} of 2.`,
    };
  };
}
