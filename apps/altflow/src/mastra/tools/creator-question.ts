import { askUserTool, createTool, validateToolInput } from '@mastra/core/tools';
import { toStandardSchema } from '@mastra/schema-compat/schema';
import { z } from 'zod/v4';
import { creatorLanguagePolicy, internalCreativeIdentifier } from '../agents/creator-language';

import { creativeWorkSchema, normalizeCreativeWork } from './creative-work';
import { decodeJsonText, withInputNormalizer } from './encoded-json';

const questionSchema = z.object({
  preview: creativeWorkSchema
    .optional()
    .describe('仅在没有先调用 show_creative_work 时使用：内嵌实际方案、人物、大纲或试写片段；必须包含 kind、title 和对应内容字段'),
  previewId: z
    .string()
    .regex(/^work-[a-z0-9]{1,16}$/)
    .optional()
    .describe('引用刚用 show_creative_work 展示过的作品 id（形如 work-ab12cd34）；优先使用，不要同时再写 preview'),
  question: z.string().trim().min(1).max(1000),
  options: z
    .array(
      z.object({
        label: z.string().trim().min(1).max(120),
        description: z.string().trim().max(500).optional(),
        recommended: z.boolean().optional(),
      }),
    )
    .min(2)
    .max(8)
    .optional()
    .describe('JSON 数组，不要编码成字符串。通常提供 2 到 4 个方向，必要时最多 8 个；不丢弃有意义的选项'),
  selectionMode: z.enum(['single_select', 'multi_select']).optional(),
  title: z.string().trim().min(1).max(60).optional().describe('简短的创作主题，如「悬念方向」；不填步骤编号或技能名称'),
  context: z.string().trim().min(1).max(400).optional().describe('一句话说明已有信息和这个决定会影响什么，不重复问题'),
});

const validatedQuestionSchema = toStandardSchema(
  questionSchema.superRefine((input, ctx) => {
    const fields = [
      input.question,
      input.title,
      input.context,
      ...(input.options ?? []).flatMap(option => [option.label, option.description]),
    ];
    if (fields.some(value => value && internalCreativeIdentifier.test(value)))
      ctx.addIssue({ code: 'custom', message: creatorLanguagePolicy });
    if (input.preview && input.previewId)
      ctx.addIssue({ code: 'custom', path: ['previewId'], message: 'Provide either preview or previewId, not both' });
    if (input.selectionMode && !input.options)
      ctx.addIssue({ code: 'custom', path: ['selectionMode'], message: 'Selection mode requires options' });
    if ((input.options?.filter(option => option.recommended).length ?? 0) > 1)
      ctx.addIssue({ code: 'custom', path: ['options'], message: 'Recommend at most one option' });
  }),
);

function normalizeQuestion(input: unknown): unknown {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return input;
  const question = { ...(input as Record<string, unknown>) };
  question.options = decodeJsonText(question.options, '[');
  if (question.preview && typeof question.preview === 'object' && !Array.isArray(question.preview)) {
    question.preview = normalizeCreativeWork(question.preview);
    const preview = question.preview as Record<string, unknown>;
    const title = typeof question.title === 'string' && question.title.trim() ? question.title : question.question;
    if (preview.title == null && typeof title === 'string' && title.trim())
      question.preview = { ...preview, title: title.trim().slice(0, 100) };
  }
  return question;
}

const questionInputSchema = withInputNormalizer(validatedQuestionSchema, normalizeQuestion);

function findShownWork(
  agent: { getMessages?: () => readonly any[]; messages?: readonly any[] } | undefined,
  previewId: string,
) {
  const messages = agent?.getMessages?.() ?? agent?.messages ?? [];
  for (const message of [...messages].reverse()) {
    for (const part of message?.content?.parts ?? []) {
      if (part.type !== 'tool-invocation' || part.toolInvocation.toolName !== 'show_creative_work') continue;
      if (part.toolInvocation.state !== 'result') continue;
      const result = part.toolInvocation.result as { id?: unknown; work?: unknown } | undefined;
      if (result?.id === previewId) return creativeWorkSchema.safeParse(result.work).data;
    }
  }
}

export const creatorQuestionTool = createTool({
  id: 'ask_user',
  description:
    '向用户提出当前最重要的一个创作问题并等待回答。创作过程中需要反馈时，先用 show_creative_work 展示刚生成的具体成果，再用 previewId 引用它的 id 提问影响后续创作的取舍（不要把同一份内容再写进 ask_user；只有没展示过时才内嵌 preview）；不要只在开头提问。先复用已有答案，只问影响当前任务的决定。用 title 和 context 说明主题和取舍。通常提供 2 到 4 个选项，必要时最多 8 个，description 说明各自影响，有依据时标一个 recommended；界面自带自由输入，不添加「其他」选项。每次只调用一次，收到回答再决定下一题；用户要跳过就继续，不问满固定题数。',
  inputSchema: questionInputSchema,
  suspendSchema: questionSchema,
  resumeSchema: askUserTool.resumeSchema,
  execute: async (input, context) => {
    // Resume replays the original model arguments and skips the normal input validation.
    if (context?.agent?.resumeData !== undefined) {
      const validated = validateToolInput(questionInputSchema, input, 'ask_user');
      if (validated.error) return validated.error;
      input = validated.data;
    }
    if (input.previewId) {
      const shown = findShownWork(context?.agent, input.previewId);
      if (!shown) {
        return {
          content: `找不到 id 为 ${input.previewId} 的已展示作品。请先调用 show_creative_work，或在 preview 中直接提供完整内容。`,
          isError: true,
        };
      }
      input = { ...input, preview: shown };
    }
    const { title, context: reason, preview, previewId: _previewId, ...question } = input;
    const suspend = context?.agent?.suspend;
    const result = await askUserTool.execute!(question, {
      ...context,
      ...(context?.agent && {
        agent: {
          ...context.agent,
          ...(suspend && {
            suspend: (payload, options) => suspend({ ...payload, title, context: reason, preview }, options),
          }),
        },
      }),
    });
    const response = z.object({ content: z.string(), isError: z.boolean() }).safeParse(result);
    if (response.success && !response.data.isError && context?.agent?.resumeData !== undefined) {
      return { ...response.data, ...input, answer: context.agent.resumeData };
    }
    return result;
  },
});
