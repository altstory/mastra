import { isUserAuthoredMessage } from '@mastra/core/agent';
import type { Processor, ProcessInputStepArgs } from '@mastra/core/processors';

const tag = 'altflow-knowledge-read-reminder';
const scriptSkills = new Set(['interactive-script-writing', 'screenplay-polish']);
const knowledgeTools = new Set(['knowledge_read', 'knowledge_search']);

export const knowledgeReadReminder = `本轮已加载剧本写作 Skill，但还没读取任何知识页。写正文前，按当前场景的实际问题，从 Skill 列出的标题里选 1–3 页用 knowledge_read 读取，再动笔；本轮只改一两句时可跳过。读取与否都不必向用户说明。`;

function currentRunCalls(args: Pick<ProcessInputStepArgs, 'messageList'>) {
  const messages = args.messageList.get.all.db();
  const start = messages.findLastIndex(isUserAuthoredMessage);
  const calls: { tool: string; skill?: string }[] = [];
  for (const message of messages.slice(start + 1)) {
    for (const part of message.content?.parts ?? []) {
      if (part?.type !== 'tool-invocation' || !part.toolInvocation) continue;
      const { toolName, args: input } = part.toolInvocation as { toolName?: unknown; args?: unknown };
      if (typeof toolName !== 'string') continue;
      const record = input && typeof input === 'object' ? (input as Record<string, unknown>) : {};
      const skill = typeof record.name === 'string' ? record.name : record.skillName;
      calls.push({ tool: toolName, skill: typeof skill === 'string' ? skill : undefined });
    }
  }
  return calls;
}

/**
 * Only calls after the first script skill load count: a page read earlier in the same run (for an outline, say,
 * before an ask_user answer resumed it) was read for another purpose and must not suppress the reminder.
 */
export function needsKnowledgeReadReminder(args: Pick<ProcessInputStepArgs, 'messageList'>) {
  const calls = currentRunCalls(args);
  const loaded = calls.findIndex(
    call => (call.tool === 'skill' || call.tool === 'skill_read') && scriptSkills.has(call.skill ?? ''),
  );
  return (
    loaded >= 0 &&
    !calls.slice(loaded + 1).some(call => knowledgeTools.has(call.tool) || call.tool === 'deliver_interactive_script')
  );
}

/** Soft nudge only: never blocks, never forces a tool, and does nothing on unexpected message shapes. */
export const knowledgeReadReminderProcessor = {
  id: tag,
  processInputStep(args) {
    try {
      const needed = needsKnowledgeReadReminder(args);
      args.messageList.clearSystemMessages(tag);
      if (needed) args.messageList.addSystem(knowledgeReadReminder, tag);
    } catch {
      // Quality hints must never fail a run.
    }
  },
} satisfies Processor;
