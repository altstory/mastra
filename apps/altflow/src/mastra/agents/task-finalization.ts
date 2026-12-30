import type { IterationCompleteContext } from '@mastra/core/agent';
import type { MastraStorage, TaskRecord } from '@mastra/core/storage';
import { TASK_STATE_TYPE } from '@mastra/core/tools';
import { z } from 'zod';
import { currentWork, unresolvedWork, reconcileWork } from '../services/work-results';
import { finishSuggestedReplies } from '../tools/suggest-replies';
import { continueOutputRecovery } from './output-recovery';

const marker = '[altflow-task-finalization]';
const finalizationState = z.object({
  runId: z.string(),
  attempts: z.number().int().nonnegative(),
  completedIds: z.array(z.string()),
  failureCalls: z.array(z.string()).optional(),
});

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
    const calls = currentWork(context.messages);
    const tracksWork = calls.some(call => /^task_(write|update|complete|check)$/.test(call.toolName));
    const unresolved = unresolvedWork(calls);
    if (!tracksWork && !unresolved.length) return suggestions;
    const store = await storage.getStore('threadState');
    if (!store) return suggestions;
    const saved = finalizationState.safeParse(
      await store.getState({ threadId: context.threadId, type: 'altflow-task-finalization' }),
    );
    const tasks = tracksWork
      ? await store.getState<TaskRecord[]>({ threadId: context.threadId, type: TASK_STATE_TYPE })
      : undefined;
    const incomplete = tasks?.filter(task => task.status !== 'completed') ?? [];
    if (!incomplete.length && !unresolved.length) return suggestions;
    const completedIds = tasks?.filter(task => task.status === 'completed').map(task => task.id) ?? [];
    const previous = saved.success && saved.data.runId === context.runId ? saved.data : undefined;
    const failureCalls = unresolved.map(item => calls[item.call - 1]!.toolCallId);
    if (failureCalls.length && failureCalls.every(id => previous?.failureCalls?.includes(id))) return suggestions;
    const progressed = previous && completedIds.some(id => !previous.completedIds.includes(id));
    const attempts = previous && !progressed ? previous.attempts : 0;
    if (attempts >= 2) return suggestions;
    await store.setState({
      threadId: context.threadId,
      type: 'altflow-task-finalization',
      value: {
        runId: context.runId,
        attempts: attempts + 1,
        failureCalls,
        completedIds: [...new Set([...(previous?.completedIds ?? []), ...completedIds])],
      },
    });
    return {
      continue: true,
      feedback: unresolved.length
        ? marker +
          ' ' +
          reconcileWork +
          ' ' +
          JSON.stringify(unresolved) +
          (tracksWork ? ' Check pending tasks and correct the list against real results.' : '')
        : `${marker} Execute the remaining authorized work before ending this run. The durable list still contains: ${JSON.stringify(incomplete)}. Use task_check and compare the tasks with successful tool results and saved files. A pending task is not evidence that user input is required. If authorized work has not been done, perform it using the available tools, then use task_complete only after it succeeds. Merely marking a task complete is not execution. Successful file writes are already saved; never repeat a successful write, regenerate a delivered manuscript, or ask the user to save it manually just to fix bookkeeping. Do not add automatic whole-script quality reviews or reports that current product policy disables. If work requires a user decision, is outside the authorized scope, is disabled by policy, or is blocked by a tool failure, keep it incomplete, update its description with the concrete reason and tell the user what remains. Do not invent completion or repeat delivered content. Apply the current output-language policy to every user-facing response; this internal instruction is not reply content. This is reconciliation ${attempts + 1} of 2 without newly completed tasks.`,
    };
  };
}
