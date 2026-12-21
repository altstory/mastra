import { toolIdentity } from '@mastra/altflow-tools';
import { askUserTool, createTool, validateToolInput } from '@mastra/core/tools';
import { toStandardSchema } from '@mastra/schema-compat/schema';
import { z } from 'zod/v4';
import { creatorLanguagePolicy, internalCreativeIdentifier } from '../agents/creator-language';
import { questionRetryKey, recoveryEvent } from '../agents/tool-input-recovery';

import { creativeWorkSchema, normalizeCreativeWork } from './creative-work';
import { decodeJsonText, withAdvertisedSchema, withInputNormalizer } from './encoded-json';

const nativeImageTypes = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const imageCacheLimit = 16;

const answerAttachmentSchema = z.object({
  id: z.string().regex(/^[a-f0-9]{64}$/),
  name: z.string(),
  path: z.string(),
  mediaType: z.string().optional(),
});
/** Free text may carry uploaded files; the gateway resolves ids to these entries before resuming. */
const answerWithAttachmentsSchema = z.object({
  answer: z.string(),
  attachments: z.array(answerAttachmentSchema).min(1).max(8),
});
const resumeSchema = z.union([z.string(), z.array(z.string()), answerWithAttachmentsSchema]);

type ModelImage = { mediaType: string; data: string };

const questionFields = z.object({
  previewId: z
    .string()
    .regex(/^work-[a-z0-9]{1,16}$/)
    .optional()
    .describe('需要评阅时，填写刚用 show_creative_work 展示过的作品 id（形如 work-ab12cd34）'),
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
    .describe(
      'JSON 数组，不要编码成字符串。通常提供 2 到 3 个简短方向，必要时最多 8 个；详细取舍放在 description，无合适选项时省略',
    ),
  selectionMode: z.enum(['single_select', 'multi_select']).optional(),
  title: z.string().trim().min(1).max(60).optional().describe('简短的创作主题，如「悬念方向」；不填步骤编号或技能名称'),
  context: z.string().trim().min(1).max(400).optional().describe('一句话说明已有信息和这个决定会影响什么，不重复问题'),
});

// `preview` is no longer offered to the model (it must call show_creative_work and pass previewId), but runs that were
// suspended or recorded earlier replay arguments with an inline preview, so it is still accepted, validated and shown.
const questionSchema = questionFields.extend({ preview: creativeWorkSchema.optional() });

const validatedQuestionSchema = {
  '~standard': questionSchema.superRefine((input, ctx) => {
    for (const field of ['question', 'title', 'context'] as const) {
      if (/^\s*string\s*=\s*["'](?:true|false)["']\s*>/u.test(input[field] ?? '')) {
        ctx.addIssue({
          code: 'custom',
          path: [field],
          message: '文字以序列化类型标记开头，请重新生成纯文本，不要把 string="true"> 作为正文',
        });
      }
      if (internalCreativeIdentifier.test(input[field] ?? '')) {
        ctx.addIssue({ code: 'custom', path: [field], message: creatorLanguagePolicy });
      }
    }
    input.options?.forEach((option, index) => {
      for (const field of ['label', 'description'] as const) {
        if (internalCreativeIdentifier.test(option[field] ?? '')) {
          ctx.addIssue({ code: 'custom', path: ['options', index, field], message: creatorLanguagePolicy });
        }
      }
    });
    if (input.preview && input.previewId)
      ctx.addIssue({ code: 'custom', path: ['previewId'], message: 'Provide either preview or previewId, not both' });
    if (input.selectionMode && !input.options)
      ctx.addIssue({ code: 'custom', path: ['selectionMode'], message: 'Selection mode requires options' });
    if ((input.options?.filter(option => option.recommended).length ?? 0) > 1)
      ctx.addIssue({ code: 'custom', path: ['options'], message: 'Recommend at most one option' });
  })['~standard'],
};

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

const questionInputSchema = withAdvertisedSchema(
  withInputNormalizer(validatedQuestionSchema, normalizeQuestion),
  toStandardSchema(questionFields),
);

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

/**
 * `files` is only needed to deliver image attachments to the model. Image bytes are read
 * while the tool executes (it runs inside the conversation's file scope) and are kept out
 * of the stored tool result: `toModelOutput`, which has no file scope, picks them up from a
 * small per-process cache keyed by attachment id. A cache miss degrades to text, so the
 * answer and `<attachment>` path markers always reach the model.
 */
export function createCreatorQuestionTool(files?: { read(owner: string, path: string): Promise<Buffer> }) {
  const images = new Map<string, ModelImage>();
  const remember = (id: string, image: ModelImage) => {
    images.delete(id);
    images.set(id, image);
    for (const key of images.keys()) {
      if (images.size <= imageCacheLimit) break;
      images.delete(key);
    }
  };
  const loadImages = async <TSuspend, TResume>(
    attachments: z.infer<typeof answerAttachmentSchema>[],
    context: Parameters<typeof toolIdentity<TSuspend, TResume>>[0],
  ) => {
    if (!files) return;
    for (const item of attachments) {
      if (!item.mediaType || !nativeImageTypes.has(item.mediaType)) continue;
      try {
        const data = await files.read(toolIdentity(context).userId, item.path);
        remember(item.id, { mediaType: item.mediaType, data: data.toString('base64') });
      } catch {
        // The path marker still reaches the model; a missing image must not fail the answer.
      }
    }
  };
  return createTool({
    id: 'ask_user',
    description:
      '在对话中自然提问并挂起等待回复，适用时机与授权范围遵循系统的「协作与授权规则」。创作取舍或评审先用 show_creative_work 展示具体方案或样例，再通过 previewId 引用其 id。展示本身不要求确认，不默认分阶段审批，不用本工具结束每轮回复、列下一步建议或重复正文。可选下一步用 suggest_replies。用 title 和 context 说明主题和取舍。通常提供 2 到 3 个简短选项，必要时最多 8 个，description 放供悬停阅读的完整写法、影响与代价，有依据时标一个 recommended；选项只填入主输入框，用户可修改、补充或自由追问，不添加「其他」选项，不要求填写表单。无合适选项时只提问。每次只调用一次。回复可能是追问、否定、暂缓或换话题，不能因收到回复就视为用户已确认某个方向；先回应其真实意图，未决事项保持未决。用户跳过当前问题时按该范围继续，不扩大授权，不问满固定题数。文本里需要引号时用「」，不要用英文双引号。',
    inputSchema: questionInputSchema,
    suspendSchema: questionSchema,
    resumeSchema,
    execute: async (input, context) => {
      // Resume replays the original model arguments and skips the normal input validation.
      if (context?.agent?.resumeData !== undefined) {
        const validated = validateToolInput(questionInputSchema, input, 'ask_user');
        if (validated.error) return validated.error;
        input = questionSchema.parse(validated.data);
      }
      if (input.previewId) {
        const shown = findShownWork(context?.agent, input.previewId);
        if (!shown) {
          return {
            code: 'INVALID_TOOL_REFERENCE',
            content: `找不到 id 为 ${input.previewId} 的已展示作品。请先调用 show_creative_work 展示作品，再用它返回的 id 作为 previewId 提问。`,
            isError: true,
          };
        }
        input = { ...input, preview: shown };
      }
      const { title, context: reason, preview, previewId: _previewId, ...question } = input;
      const agent = context?.agent;
      const resumed = agent?.resumeData;
      const withAttachments = answerWithAttachmentsSchema.safeParse(resumed);
      const plainAnswer =
        typeof resumed === 'string' || Array.isArray(resumed) ? resumed : withAttachments.data?.answer;
      const result = await askUserTool.execute!(
        question,
        context && {
          requestContext: context.requestContext,
          observe: context.observe,
          agent: agent && {
            ...agent,
            resumeData: plainAnswer,
            suspend: async (payload, options) => {
              const suspended = await agent.suspend({ ...payload, title, context: reason, preview }, options);
              const retry = context.requestContext?.getRaw(questionRetryKey) as
                | { runId: string; failure: Parameters<typeof recoveryEvent>[1] }
                | undefined;
              if (retry && retry.runId === agent.runId && context.writer) {
                context.requestContext?.delete(questionRetryKey);
                await context.writer.custom(recoveryEvent(retry.runId, retry.failure, 'recovered', agent.toolCallId));
              }
              return suspended;
            },
          },
        },
      );
      const response = z.object({ content: z.string(), isError: z.boolean() }).safeParse(result);
      if (response.success && !response.data.isError && resumed !== undefined) {
        if (!withAttachments.success) return { ...response.data, ...input, answer: resumed };
        const { answer, attachments } = withAttachments.data;
        await loadImages(attachments, context);
        const lead = answer ? response.data.content : 'User attached files without text.';
        return {
          ...response.data,
          ...input,
          content: [lead, ...attachments.map(item => `<attachment>\n${item.path}\n</attachment>`)].join('\n'),
          answer,
          attachments: attachments.map(({ id, name, path }) => ({ id, name, path })),
        };
      }
      return result;
    },
    toModelOutput: output => {
      const attachments = (output as { attachments?: { id?: string }[] } | undefined)?.attachments;
      const found = (attachments ?? []).flatMap(item => (item.id && images.get(item.id)) || []);
      // Plain answers (and documents, which travel as path markers) keep the default JSON output.
      if (!found.length) return undefined;
      return {
        type: 'content' as const,
        value: [
          { type: 'text' as const, text: JSON.stringify(output) },
          ...found.map(image => ({ type: 'image-data' as const, data: image.data, mediaType: image.mediaType })),
        ],
      };
    },
  });
}

export const creatorQuestionTool = createCreatorQuestionTool();
