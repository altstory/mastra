import type { IterationCompleteContext, IterationCompleteResult } from '@mastra/core/agent';
import { createTool } from '@mastra/core/tools';
import { z } from 'zod/v4';
import { creatorLanguagePolicy, internalCreativeIdentifier } from '../agents/creator-language';

export const suggestedRepliesSchema = z.object({
  replies: z
    .array(
      z
        .string()
        .trim()
        .min(1)
        .max(80)
        .describe(
          '用户点击后填入输入框的文字，用户可以修改或补充后手动发送，必须是字符串，不是含 label/description 的对象',
        ),
    )
    .min(1)
    .max(3)
    .describe('字符串数组，例如 {"replies":["展开人物关系","换一个结局"]}。不要使用 ask_user 的选项对象格式')
    .superRefine((replies, ctx) => {
      if (new Set(replies).size !== replies.length)
        ctx.addIssue({ code: 'custom', message: 'Replies must be distinct' });
      if (replies.some(reply => internalCreativeIdentifier.test(reply)))
        ctx.addIssue({ code: 'custom', message: creatorLanguagePolicy });
    }),
});

export const suggestRepliesTool = createTool({
  id: 'suggest_replies',
  description:
    '当前请求已完成、成果已展示且没有等待的任务时，可选地给出 1–3 条下一步建议，通常 2 条。每条是可填入输入框的普通消息草稿，用户可修改、补充后手动发送，简短、具体、互不重复；不用隐藏指令，不重复正文，不充当确认或授权。不要每轮强行给建议。先输出完整正文并完成所有工具工作，最后单独调用本工具；不要和其他工具同批调用。调用成功即结束当前回复，不挂起、不等待用户、不再追加总结。',
  inputSchema: suggestedRepliesSchema,
  outputSchema: suggestedRepliesSchema,
  execute: async input => input,
});

function failedResult(result: unknown) {
  const fields = z.record(z.string(), z.unknown()).safeParse(result);
  return fields.success && Boolean(fields.data.isError || fields.data.error || fields.data.delivered === false);
}

export function finishSuggestedReplies(context: IterationCompleteContext): IterationCompleteResult | undefined {
  const [call] = context.toolCalls;
  if (context.toolCalls.length !== 1 || call?.name !== 'suggest_replies') return;
  const result = context.toolResults.find(item => item.id === call.id);
  if (!result || result.error || !suggestedRepliesSchema.safeParse(result.result).success) return;
  const index = context.messages.findLastIndex(message =>
    message.content.parts.some(part => part.type === 'tool-invocation' && part.toolInvocation.toolCallId === call.id),
  );
  if (
    index < 0 ||
    context.messages.slice(index + 1).some(message => message.role === 'user' || message.role === 'signal')
  )
    return;
  const parts = context.messages.flatMap(message => message.content.parts);
  // Only an in_progress task means the agent is mid-work; pending tasks are future steps waiting on the user.
  const tasks = parts.findLast(
    part =>
      part.type === 'tool-invocation' &&
      part.toolInvocation.state === 'result' &&
      /^task_(write|update|complete|check)$/.test(part.toolInvocation.toolName) &&
      !failedResult(part.toolInvocation.result),
  );
  if (tasks?.type === 'tool-invocation' && tasks.toolInvocation.state === 'result') {
    const snapshot = z
      .object({ tasks: z.array(z.object({ status: z.string() })) })
      .safeParse(tasks.toolInvocation.result);
    if (snapshot.success && snapshot.data.tasks.some(task => task.status === 'in_progress')) return;
  }
  const user = context.messages.findLastIndex(
    message =>
      message.role === 'user' ||
      (message.role === 'signal' &&
        ['user', 'user-message'].includes(
          String(z.object({ type: z.string() }).safeParse(message.content.metadata?.signal).data?.type),
        )),
  );
  const delivered = context.messages
    .slice(user + 1)
    .some(
      message =>
        message.role === 'assistant' &&
        message.content.parts.some(
          part =>
            (part.type === 'text' && Boolean(part.text.trim())) ||
            (part.type === 'tool-invocation' &&
              part.toolInvocation.state === 'result' &&
              !failedResult(part.toolInvocation.result) &&
              ['show_creative_work', 'show_creative_brief', 'present', 'deliver_interactive_script'].includes(
                part.toolInvocation.toolName,
              )),
        ),
    );
  if (delivered) return { continue: false };
}
