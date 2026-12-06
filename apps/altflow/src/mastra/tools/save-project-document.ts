import { toolIdentity } from '@mastra/altflow-tools';
import { createTool } from '@mastra/core/tools';
import { z } from 'zod';
import type { ConversationFiles } from '../services/conversation-files';
import { projectDocumentPath } from '../services/project-documents';
import { formatLineChanges, summarizeLineChanges } from '../services/text-change-summary';

export function createSaveProjectDocumentTool(files: Pick<ConversationFiles, 'saveProjectDocument' | 'read'>) {
  return createTool({
    id: 'save_project_document',
    description:
      '保存项目创作文档。新文档路径只填 projects/项目名/文档标题.md，工具从 00 起按保存顺序自动编号。修改已有文档用读取到的文件路径，沿用原编号；只改几句时改用 edit_file 片段替换，不要整份重发。返回的 changes 是相对上一版的真实改动，向用户说明改了什么以它为准。保存后用返回的 path 调用 present。长文先分段写入 drafts/ 草稿，完成后用 sourcePath 引用草稿，不要再次发送全文。content 和 sourcePath 只能填一个。互动剧本用 deliver_interactive_script。',
    inputSchema: z
      .object({
        path: projectDocumentPath,
        content: z.string().min(1).optional(),
        sourcePath: z.string().min(1).max(1024).optional().describe('已完成的草稿文件路径，按当前对话权限读取'),
      })
      .refine(
        input => (input.content !== undefined) !== (input.sourcePath !== undefined),
        'content 和 sourcePath 必须且只能填一个',
      ),
    outputSchema: z.object({ name: z.string(), path: z.string(), changes: z.string().optional() }),
    execute: async ({ path, content, sourcePath }, context) => {
      const { userId } = toolIdentity(context);
      const data = sourcePath !== undefined ? await files.read(userId, sourcePath) : Buffer.from(content!);
      z.string().min(1).parse(data.toString('utf8'));
      const file = await files.saveProjectDocument(userId, path, data);
      const previous = 'previousText' in file && typeof file.previousText === 'string' ? file.previousText : undefined;
      const changes =
        previous === undefined ? undefined : formatLineChanges(summarizeLineChanges(previous, data.toString('utf8')));
      return { name: file.name, path: file.path, ...(changes ? { changes } : {}) };
    },
  });
}
