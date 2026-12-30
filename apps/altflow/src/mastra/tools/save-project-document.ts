import { toolIdentity } from '@mastra/altflow-tools';
import { createTool } from '@mastra/core/tools';
import { z } from 'zod';
import type { ConversationFiles } from '../services/conversation-files';
import { documentPurpose } from '../services/conversation-files';
import { fileStructure } from '../services/file-structure';
import { projectDocumentPath } from '../services/project-documents';
import { formatPunctuation } from '../services/punctuation';
import { formatLineChanges, summarizeLineChanges } from '../services/text-change-summary';
import { formatTextLength, measureText, targetLengthSchema } from '../services/text-length';
import { mergeDraft, pastedDraft, UserDraftNotSaved } from '../services/user-draft';
import { consumeDraft } from './consume-draft';

const anchor = z.string().trim().min(4).max(300);
const range = z.object({ start: anchor, end: anchor });

export function createSaveProjectDocumentTool(
  files: Pick<ConversationFiles, 'saveProjectDocument' | 'snapshot' | 'remove'> &
    Partial<Pick<ConversationFiles, 'setPurpose'>>,
) {
  return createTool({
    id: 'save_project_document',
    description:
      '保存项目创作文档，同时按你刚生成的内容指定 purpose：document 设定、构思、诊断、方案和报告；outline 剧情大纲；script 剧本正文。报告即使含剧本示例仍属于 document，不根据文件名分类。参考文件由上传入口归类，drafts/ 内文件自动属于草稿。新文档路径只填 projects/项目名/文档标题.md，工具在当前会话的全部项目文档中从 00 起连续编号，复制会话后接续已有最大编号。多份文档按用户指定顺序逐份调用，每份返回成功后再调用下一份，不在同一批调用中并行保存。修改已有文档用读取到的文件路径，沿用原编号；只改几句时改用 edit_file 片段替换，不要整份重发。返回的 changes 是相对上一版的真实改动，向用户说明改了什么以它为准。保存后用返回的 path 调用 present。长文先分段写入 drafts/ 草稿，完成后用 sourcePath 引用草稿，不要再次发送全文。用户在对话里贴出自己写的或改过的稿子时，用 fromUser 指明开头和结尾，工具从用户原消息逐字取出保存，不要用 content 重打；已有原文件时 path 填原文件路径。互动剧本的用户稿也这样存。用户明确要求逐字、原样保存时，不额外添加标题、引言、分隔符或格式；每份指定正文都用 fromUser 引用原话，不用 content 重打。content、sourcePath、fromUser 只能填一个。你自己写的互动剧本用 deliver_interactive_script。返回 saved=false 表示没有写入。verified=false 表示回读未确认，先核对现稿，不重复写入。fromUser 默认补末尾换行，用户明确要求不换行时填 trailingNewline=false，并以返回的 endsWithNewline 核对，不自行声称。返回的 length 是实测字数，punctuation 是程序数出的标点和括号，只作提醒。保存只代表草稿已写入；返回 validation.valid=false 时，必须说明结构未通过及未接通的路线，不得声称完整交付。',
    inputSchema: z
      .object({
        path: projectDocumentPath,
        purpose: documentPurpose.describe(
          '文档用途：document 设定、诊断、方案和报告；outline 大纲；script 剧本正文。每次保存明确指定，不根据标题或正文样例猜测',
        ),
        content: z.string().min(1).optional(),
        sourcePath: z.string().min(1).max(1024).optional().describe('已完成的草稿文件路径，按当前对话权限读取'),
        fromUser: range
          .optional()
          .describe(
            '用户贴在消息里的稿子：start 是稿子第一句、end 是最后一句，都从用户消息逐字照抄，不含用户另写的说明',
          ),
        trailingNewline: z
          .boolean()
          .optional()
          .describe(
            '仅 fromUser 整稿保存使用。默认在正文后补一个换行；用户明确要求末尾不换行时填 false，片段替换不使用此项',
          ),
        replace: range
          .optional()
          .describe('只和 fromUser 一起用。用户只贴了一部分时，指明替换原文件从哪句到哪句（含首尾），原文逐字照抄'),
        allowRemovedSections: z
          .boolean()
          .optional()
          .describe('只和 fromUser 一起用。用户明确确认要删掉原文件中的整集或整章时填 true'),
        targetLength: targetLengthSchema.optional().describe('用户提过字数要求时填写，结果会给出实测字数与要求的差距'),
      })
      .refine(
        input => [input.content, input.sourcePath, input.fromUser].filter(value => value !== undefined).length === 1,
        'content、sourcePath、fromUser 必须且只能填一个',
      )
      .refine(
        input => input.trailingNewline === undefined || (input.fromUser !== undefined && input.replace === undefined),
        'trailingNewline 只能用于 fromUser 整稿保存',
      )
      .refine(
        input => input.fromUser !== undefined || (input.replace === undefined && !input.allowRemovedSections),
        'replace 和 allowRemovedSections 只能和 fromUser 一起用',
      ),
    outputSchema: z.object({
      saved: z.boolean(),
      verified: z.boolean().optional(),
      updatedAt: z.string().optional(),
      reason: z.string().optional(),
      name: z.string().optional(),
      path: z.string().optional(),
      changes: z.string().optional(),
      length: z.string().optional(),
      endsWithNewline: z.boolean().optional().describe('已核对正文是否以换行结尾，向用户说明须以此为准'),
      punctuation: z.string().optional(),
      validation: z
        .object({ valid: z.boolean(), issues: z.array(z.object({ rule: z.string(), message: z.string() })) })
        .optional(),
    }),
    execute: async (input, context) => {
      const { path, content, sourcePath, fromUser, purpose, targetLength } = input;
      const { userId } = toolIdentity(context);
      let source: { path: string; updatedAt: string } | undefined;
      let text = '';
      let repeated = false;
      let file: Awaited<ReturnType<typeof files.saveProjectDocument>>;
      if (fromUser) {
        try {
          const draft = pastedDraft(context?.agent?.getMessages?.() ?? [], fromUser);
          repeated = draft.repeated;
          file = await files.saveProjectDocument(userId, path, previous => {
            text = mergeDraft(previous, draft.text, input);
            return Buffer.from(text);
          });
        } catch (error) {
          if (error instanceof UserDraftNotSaved) return { saved: false, reason: error.message };
          throw error;
        }
      } else {
        file = await files.saveProjectDocument(
          userId,
          path,
          async () => {
            const draft = sourcePath !== undefined ? await files.snapshot(userId, sourcePath) : undefined;
            source = draft?.file;
            const data = draft?.data ?? Buffer.from(content!);
            text = z.string().min(1).parse(data.toString('utf8'));
            return data;
          },
          { requiresPreviousText: false },
        );
      }
      if (!file.verified)
        return {
          saved: true,
          verified: false,
          path: file.path,
          name: file.name,
          updatedAt: file.updatedAt,
          reason: '写入已提交，回读未能确认同一版内容。请先核对现稿，不要重复写入或声称已经交付。',
        };
      await files.setPurpose?.(userId, file.path, purpose);
      await consumeDraft(files, userId, source);
      const previous = 'previousText' in file && typeof file.previousText === 'string' ? file.previousText : undefined;
      const changes = [
        previous === undefined
          ? undefined
          : formatLineChanges(summarizeLineChanges(previous, text), { author: fromUser ? 'user' : 'model' }),
        repeated ? '用户消息里稿子的开头出现了不止一次，可能重复粘贴了一段。已原样保存，请提醒用户核对。' : undefined,
      ]
        .filter(Boolean)
        .join('\n');
      const structure = fileStructure(text);
      // Reports and settings are full of tables and lists; only manuscripts and outlines are read for punctuation.
      const punctuation = purpose === 'document' ? '' : formatPunctuation(text);
      return {
        saved: true,
        verified: true,
        endsWithNewline: text.endsWith('\n'),
        updatedAt: file.updatedAt,
        name: file.name,
        path: file.path,
        ...(changes ? { changes } : {}),
        length: formatTextLength(measureText(text), targetLength),
        ...(punctuation ? { punctuation } : {}),
        ...('validation' in structure ? { validation: structure.validation } : {}),
      };
    },
  });
}
