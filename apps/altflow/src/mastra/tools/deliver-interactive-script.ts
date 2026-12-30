import { toolIdentity } from '@mastra/altflow-tools';
import { createTool } from '@mastra/core/tools';
import { z } from 'zod';
import { creatorFileId } from '../creator-file-id';
import type { ConversationFiles } from '../services/conversation-files';
import { projectDocumentPath } from '../services/project-documents';
import { formatPunctuation } from '../services/punctuation';
import { formatLineChanges, summarizeLineChanges } from '../services/text-change-summary';
import { formatTextLength, measureText, targetLengthSchema } from '../services/text-length';
import { buildBranchGraph, branchGraphOutputSchema, branchGraphNodeLimit } from './branch-graph';
import { consumeDraft } from './consume-draft';
import { analyzeScriptGraph } from './script-graph';
import { validateScriptFormat } from './validate-script-format';

export const interactiveScriptInstructions = [
  '默认交付影视剧本 Markdown：## **EP01 集名**；场景头 **1-1 夜 内 地点 人物**；△动作；人物（表演提示）：台词。',
  '互动用 **【1-1 互动1】 问题**，随后单列 A. / B. 选项；每个选项必须在 **【1-1 互动1A】 标题** 等独立段落里演出选择本身的行动、过程和即时回应。',
  '选项清单只供选择，不能代替分支正文。不得只有标签、结果摘要、占位符或跳转；不要把尚未演出的选择直接当成后续场景已发生的事实。',
  '各路线写完后，用 **（1-1 互动1A、互动1B 闭合）** 接下一个编号场景；闭合列表仅包含实际汇合的路线。分支独立结束用【失败结局】或【结局：名称】并写出结局正文，不得把失败路线强行汇回主线。',
  '每个场景最多一个互动，互动编号和分支编号必须一致。每集以 **本集结束** 收尾。旧版箭头选项格式仅供读取分析，新写、续写和改写交付都用样稿格式。网状或循环仍可在完整分支正文之后显式写（跳转 → 场景ID），不省略选项对应剧情。',
  '下面是完整短样段，正文长度按剧情需要决定，不照抄情节或台词：',
].join('\n');

export const interactiveScriptFormat = `## **EP01 雨夜来客**

**1-1 夜 内 老宅门厅 林川、来客**
△门铃响起。林川端着茶走到门边，把杯子搁在鞋柜上。
来客（门外）：是我。上回落在你这儿的钥匙，还在吗？

**【1-1 互动1】 怎么回应来客？**
**A. 隔门确认：让来客说出钥匙的特征。**
**B. 开门查看：先挂上防盗链，再拉开门。**

**【1-1 互动1A】 隔门确认**
△林川把手从门锁上移开，从鞋柜抽屉里摸出一把钥匙，攥在掌心。
林川：挂着什么？
来客（门外）：一条红绳。快断了，你还说要替我换。
△林川摊开手。红绳只剩两根线连着。他摘下防盗链，把门拉开。
来客：这回带了新的。
△来客举起一截红绳。林川侧身，让出门口。

**【识别成功】**

**【1-1 互动1B】 开门查看**
△林川挂上防盗链，门只开了一掌宽。来客抬脚，鞋尖碰在门槛上，停住了。
林川：先别进。
△来客收回脚，从口袋里取出一截红绳，递进门缝。
来客：给那把钥匙换的。你拿来比比。
△林川打开抽屉，把两截红绳并在一起，才松开防盗链。

**（1-1 互动1A、互动1B 闭合）**

**1-2 夜 内 老宅门厅 林川、来客**
△来客脱下湿外套。林川把钥匙放在鞋柜上，推过去。
林川：先擦干手。
△来客接过毛巾，蹲下换鞋。门在他身后合上。
**本集结束**`;

const scriptContent = z.string().trim().min(1).max(200_000);

export function createDeliverInteractiveScriptTool(
  files: Pick<ConversationFiles, 'saveProjectDocument' | 'snapshot' | 'remove'> &
    Partial<Pick<ConversationFiles, 'setPurpose'>>,
) {
  return createTool({
    id: 'deliver_interactive_script',
    description:
      '交付新写或整体重写的互动剧本；只改几句、补一段时用 edit_file 对已有文件做片段替换，不要用本工具重发整份。填入使用标准集号、场景、互动选项、跳转、结局和本集结束的正文；支持树状、合流、网状、枢纽和有出口的循环。工具先校验，再保存文件并把同一稿的分支图展示给用户。校验未通过时按行号修正并重试。长文先分段写入 drafts/ 草稿，再用 sourcePath 引用完整草稿；script 与 sourcePath 只能填一个。',
    inputSchema: z
      .object({
        path: projectDocumentPath.describe('新剧本填不带编号的标题，修改剧本填已有文件路径'),
        script: scriptContent.optional().describe(interactiveScriptInstructions + '\n' + interactiveScriptFormat),
        sourcePath: z
          .string()
          .min(1)
          .max(1024)
          .optional()
          .describe('完整剧本草稿的文件路径，读取后执行相同的校验与交付'),
        targetLength: targetLengthSchema.optional().describe('用户提过字数要求时填写，结果会给出实测字数与要求的差距'),
      })
      .refine(
        input => (input.script !== undefined) !== (input.sourcePath !== undefined),
        'script 和 sourcePath 必须且只能填一个',
      ),
    outputSchema: z.discriminatedUnion('delivered', [
      z.object({
        delivered: z.literal(false),
        saved: z.literal(true).optional(),
        verified: z.literal(false).optional(),
        path: z.string().optional(),
        issues: z.array(z.object({ rule: z.string(), message: z.string(), lineNumber: z.number() })),
      }),
      z.object({
        delivered: z.literal(true),
        file: z.object({ id: z.string(), name: z.string(), path: z.string() }),
        graph: branchGraphOutputSchema,
        changes: z.string().optional(),
        length: z.string(),
        punctuation: z.string().optional(),
      }),
    ]),
    execute: async ({ path, script: inlineScript, sourcePath, targetLength }, context) => {
      const { userId } = toolIdentity(context);
      const draft = sourcePath !== undefined ? await files.snapshot(userId, sourcePath) : undefined;
      const source = draft?.file;
      const script = scriptContent.parse(draft?.data.toString('utf8') ?? inlineScript);
      const checked = validateScriptFormat(script, { production: true });
      if (!checked.valid) return { delivered: false as const, issues: checked.issues };
      if (!checked.stats.interactions || checked.stats.scenes > branchGraphNodeLimit) {
        return {
          delivered: false as const,
          issues: [
            {
              rule: '分支结构',
              message: '剧本需包含互动点，超过 300 个场景请按集交付。',
              lineNumber: -1,
            },
          ],
        };
      }
      const structuralErrors = analyzeScriptGraph(script).issues.filter(issue => issue.severity === 'error');
      if (structuralErrors.length)
        return {
          delivered: false as const,
          issues: structuralErrors.map(({ rule, message }) => ({ rule, message, lineNumber: -1 })),
        };
      const graph = buildBranchGraph(script);
      const stored = await files.saveProjectDocument(userId, path, Buffer.from(script + '\n'));
      if (!stored.verified)
        return {
          delivered: false as const,
          saved: true as const,
          verified: false as const,
          path: stored.path,
          issues: [
            {
              rule: '保存核对',
              message:
                '写入已提交，回读未能确认同一版内容。请核对现稿 ' + stored.path + '，不要重复写入或声称已经交付。',
              lineNumber: -1,
            },
          ],
        };
      await files.setPurpose?.(userId, stored.path, 'script');
      await consumeDraft(files, userId, source);
      const previous =
        'previousText' in stored && typeof stored.previousText === 'string' ? stored.previousText : undefined;
      const changes =
        previous === undefined ? undefined : formatLineChanges(summarizeLineChanges(previous, script + '\n'));
      const punctuation = formatPunctuation(script);
      return {
        delivered: true as const,
        file: { id: stored.id ?? creatorFileId(stored.path, stored.updatedAt), name: stored.name, path: stored.path },
        graph,
        ...(changes ? { changes } : {}),
        length: formatTextLength(measureText(script), targetLength),
        ...(punctuation ? { punctuation } : {}),
      };
    },
    toModelOutput: output => ({
      type: 'text',
      value: output.delivered
        ? `剧本已保存：${output.file.path}。分支图已展示给用户。${output.changes ? '\n' + output.changes : ''}\n${output.length}${output.punctuation ? '\n' + output.punctuation : ''}`
        : JSON.stringify(output.issues),
    }),
  });
}
