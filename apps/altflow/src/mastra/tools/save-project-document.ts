import { toolIdentity } from '@mastra/altflow-tools';
import { createTool } from '@mastra/core/tools';
import { z } from 'zod';
import type { ConversationFiles } from '../services/conversation-files';
import { documentPurpose } from '../services/conversation-files';
import { fileStructure } from '../services/file-structure';
import { projectDocumentPath } from '../services/project-documents';
import { formatLineChanges, summarizeLineChanges } from '../services/text-change-summary';
import { consumeDraft } from './consume-draft';

export function createSaveProjectDocumentTool(
  files: Pick<ConversationFiles, 'saveProjectDocument' | 'read' | 'remove'> &
    Partial<Pick<ConversationFiles, 'setPurpose'>>,
) {
  return createTool({
    id: 'save_project_document',
    description:
      '保存项目创作文档，同时按你刚生成的内容指定 purpose：document 设定、构思、诊断、方案和报告；outline 剧情大纲；script 剧本正文。报告即使含剧本示例仍属于 document，不根据文件名分类。参考文件由上传入口归类，drafts/ 内文件自动属于草稿。新文档路径只填 projects/项目名/文档标题.md，工具从 00 起按保存顺序自动编号。修改已有文档用读取到的文件路径，沿用原编号；只改几句时改用 edit_file 片段替换，不要整份重发。返回的 changes 是相对上一版的真实改动，向用户说明改了什么以它为准。保存后用返回的 path 调用 present。长文先分段写入 drafts/ 草稿，完成后用 sourcePath 引用草稿，不要再次发送全文。content 和 sourcePath 只能填一个。互动剧本用 deliver_interactive_script。保存只代表草稿已写入；返回 validation.valid=false 时，必须说明结构未通过及未接通的路线，不得声称完整交付。',
    inputSchema: z
      .object({
        path: projectDocumentPath,
        purpose: documentPurpose.describe(
          '文档用途：document 设定、诊断、方案和报告；outline 大纲；script 剧本正文。每次保存明确指定，不根据标题或正文样例猜测',
        ),
        content: z.string().min(1).optional(),
        sourcePath: z.string().min(1).max(1024).optional().describe('已完成的草稿文件路径，按当前对话权限读取'),
      })
      .refine(
        input => (input.content !== undefined) !== (input.sourcePath !== undefined),
        'content 和 sourcePath 必须且只能填一个',
      ),
    outputSchema: z.object({
      name: z.string(),
      path: z.string(),
      changes: z.string().optional(),
      validation: z
        .object({ valid: z.boolean(), issues: z.array(z.object({ rule: z.string(), message: z.string() })) })
        .optional(),
    }),
    execute: async ({ path, content, sourcePath, purpose }, context) => {
      const { userId } = toolIdentity(context);
      const data = sourcePath !== undefined ? await files.read(userId, sourcePath) : Buffer.from(content!);
      z.string().min(1).parse(data.toString('utf8'));
      const file = await files.saveProjectDocument(userId, path, data);
      await files.setPurpose?.(userId, file.path, purpose);
      await consumeDraft(files, userId, sourcePath);
      const previous = 'previousText' in file && typeof file.previousText === 'string' ? file.previousText : undefined;
      const changes =
        previous === undefined ? undefined : formatLineChanges(summarizeLineChanges(previous, data.toString('utf8')));
      const structure = fileStructure(data.toString('utf8'));
      return {
        name: file.name,
        path: file.path,
        ...(changes ? { changes } : {}),
        ...('validation' in structure ? { validation: structure.validation } : {}),
      };
    },
  });
}
