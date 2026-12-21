import { createHash } from 'node:crypto';
import { toolIdentity } from '@mastra/altflow-tools';
import { createTool } from '@mastra/core/tools';
import { toStandardSchema } from '@mastra/schema-compat/schema';
import { z } from 'zod/v4';
import { projectDocumentPath } from '../services/project-documents';
import { decodeJsonText, isRecord, withInputNormalizer, withAdvertisedSchema } from './encoded-json';

const shortText = z.string().trim().min(1).max(500);
const heading = z.string().trim().min(1).max(100);
const common = { title: heading, summary: shortText.optional() };

export const creativeWorkSchema = z
  .discriminatedUnion('kind', [
    z.object({
      ...common,
      kind: z.literal('directions'),
      directions: z
        .array(
          z.object({
            title: heading.describe(
              '方案名称。保留已有编号。摘要或提问用 A、B 等编号指代方案时，在对应标题开头写同一个编号',
            ),
            premise: shortText,
            appeal: shortText,
            tradeoff: shortText,
          }),
        )
        .min(2)
        .max(4),
    }),
    z.object({
      ...common,
      kind: z.literal('characters'),
      characters: z
        .array(z.object({ name: heading, role: shortText, desire: shortText, obstacle: shortText, change: shortText }))
        .min(1)
        .max(6),
      relationships: z
        .array(z.object({ from: heading, to: heading, label: heading, tension: shortText }))
        .max(12)
        .optional()
        .describe('from/to 使用人物的精确 name；label 是关系，tension 是具体矛盾'),
    }),
    z.object({
      ...common,
      kind: z.literal('outline'),
      beats: z
        .array(
          z.object({
            title: heading.describe(
              '必填：这一节点的简短标题。每个 beat 都必须同时包含 title 和 summary，details 不能代替 title',
            ),
            summary: shortText,
            choice: shortText.optional(),
            hook: shortText.optional(),
            emotion: heading.optional(),
            details: z.string().trim().min(1).max(3000).optional(),
          }),
        )
        .min(1)
        .max(12),
    }),
    z.object({
      ...common,
      kind: z.literal('document'),
      markdown: z.string().max(524288).optional(),
      sourcePath: z.string().optional(),
      sourceDigest: z.string().optional(),
      sections: z
        .array(z.object({ title: heading, content: z.string().trim().min(1).max(3000) }))
        .max(8)
        .default([]),
    }),
    z
      .object({
        ...common,
        kind: z.literal('script'),
        start: heading,
        scenes: z
          .array(
            z.object({
              id: heading,
              title: heading,
              blocks: z
                .array(
                  z.discriminatedUnion('type', [
                    z.object({ type: z.literal('action'), text: shortText }),
                    z.object({ type: z.literal('dialogue'), speaker: heading, text: shortText }),
                  ]),
                )
                .min(1)
                .max(20),
              choices: z
                .array(z.object({ label: heading, to: heading, consequence: shortText.optional() }))
                .min(1)
                .max(4)
                .optional(),
              ending: shortText.optional(),
            }),
          )
          .min(2)
          .max(20),
      })
      .describe(
        '可试玩的无状态短样段：从 start 出发，每个场景必须以 choices 或 ending 收束，没有分支的过渡场景并入上一场景或只给一个选项；不能用它冒充支持状态变量的完整剧本运行器',
      ),
    z.object({
      ...common,
      kind: z.literal('revision'),
      before: z.string().max(12000),
      after: z.string().max(12000),
      reason: shortText,
    }),
    z.object({ ...common, kind: z.literal('excerpt'), text: z.string().trim().min(1).max(8000) }),
  ])
  .superRefine((work, ctx) => {
    const issue = (path: (string | number)[], message: string) => ctx.addIssue({ code: 'custom', path, message });
    const quote = (names: Iterable<string>) => [...names].map(name => `「${name}」`).join('、');
    const duplicates = (values: string[]) => new Set(values.filter((value, i) => values.indexOf(value) !== i));
    if (work.kind === 'characters') {
      const names = new Set(work.characters.map(person => person.name));
      const repeated = duplicates(work.characters.map(person => person.name));
      if (repeated.size) issue(['characters'], `人物 name 不能重复，重复的有：${quote(repeated)}`);
      work.relationships?.forEach((relation, i) => {
        const missing = (['from', 'to'] as const).filter(end => !names.has(relation[end]));
        for (const end of missing)
          issue(
            ['relationships', i, end],
            `人物表里没有「${relation[end]}」，${end} 必须用 characters 里的精确 name（现有：${quote(names)}）`,
          );
        if (!missing.length && relation.from === relation.to)
          issue(['relationships', i], `关系两端不能是同一个人物「${relation.from}」，from 和 to 必须是两个不同的人物`);
      });
    }
    if (work.kind === 'revision' && !work.before.trim() && !work.after.trim())
      issue(['after'], 'before 和 after 不能同时为空，请提供要对比的内容');
    if (work.kind !== 'script') return;
    const scenes = new Map(work.scenes.map(scene => [scene.id, scene]));
    const repeatedScenes = duplicates(work.scenes.map(scene => scene.id));
    if (repeatedScenes.size) issue(['scenes'], `场景 id 不能重复，重复的有：${quote(repeatedScenes)}`);
    if (!scenes.has(work.start))
      issue(['start'], `start 指向的场景「${work.start}」不存在，必须是 scenes 里某个场景的 id`);
    work.scenes.forEach((scene, i) => {
      const hasChoices = Boolean(scene.choices?.length);
      if (hasChoices && scene.ending) issue(['scenes', i], `场景「${scene.id}」同时有 choices 和 ending，只能保留一个`);
      else if (!hasChoices && !scene.ending)
        issue(
          ['scenes', i],
          `场景「${scene.id}」既没有 choices 也没有 ending，每个场景必须二选一（只是过渡的场景，并入上一场景，或给它一个单选项 choices）`,
        );
      scene.choices?.forEach((choice, j) => {
        if (!scenes.has(choice.to))
          issue(
            ['scenes', i, 'choices', j, 'to'],
            `场景「${scene.id}」的选项「${choice.label}」指向不存在的场景「${choice.to}」，to 必须是 scenes 里已有的 id`,
          );
      });
      const repeatedLabels = duplicates(scene.choices?.map(choice => choice.label) ?? []);
      if (repeatedLabels.size)
        issue(['scenes', i, 'choices'], `场景「${scene.id}」的选项文字不能重复，重复的有：${quote(repeatedLabels)}`);
    });
    const visited = new Set<string>();
    const visit = (id: string): void => {
      if (visited.has(id) || !scenes.has(id)) return;
      visited.add(id);
      scenes.get(id)?.choices?.forEach(choice => visit(choice.to));
    };
    const canEnd = new Set(work.scenes.filter(scene => scene.ending).map(scene => scene.id));
    let changed = true;
    while (changed) {
      changed = false;
      for (const scene of work.scenes) {
        if (!canEnd.has(scene.id) && scene.choices?.some(choice => canEnd.has(choice.to))) {
          canEnd.add(scene.id);
          changed = true;
        }
      }
    }
    const stuck = [...scenes.keys()].filter(id => !canEnd.has(id));
    if (stuck.length)
      issue(['scenes'], `这些场景走不到任何结局：${quote(stuck)}，请让它们的选项最终通向带 ending 的场景`);
    visit(work.start);
    const orphaned = [...scenes.keys()].filter(id => !visited.has(id));
    if (orphaned.length)
      issue(['scenes'], `这些场景从 start 出发无法到达：${quote(orphaned)}，请让某个选项指向它们，或删除它们`);
  });

const modelWorkSchema = z.union([
  ...creativeWorkSchema.options.filter(option => option.shape.kind.value !== 'document'),
  z.object({ ...common, kind: z.literal('document') }),
]);
const advertisedDisplaySchema = z.object({
  sourcePath: projectDocumentPath
    .optional()
    .describe('document 必填，使用 save_project_document 返回的 path；放在 work 外层'),
  work: modelWorkSchema,
});

const displaySchema = z.object({
  sourcePath: projectDocumentPath
    .optional()
    .describe('展示已保存文档时必须传保存工具返回的路径；正文直接读取文件，不另写摘要冒充原稿'),
  work: creativeWorkSchema.describe(
    '必填的成果对象，包含 kind、title 及对应内容字段。大纲示例：{"kind":"outline","title":"故事大纲","beats":[{"title":"开场","summary":"主角发现线索"}]}',
  ),
});
const shownWorkSchema = displaySchema.extend({ id: z.string() });

const encodedArrayKeys = new Set([
  'directions',
  'characters',
  'relationships',
  'beats',
  'sections',
  'scenes',
  'blocks',
  'choices',
]);

function decodeEncodedArrays(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(decodeEncodedArrays);
  if (!isRecord(value)) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      decodeEncodedArrays(encodedArrayKeys.has(key) ? decodeJsonText(item, '[') : item),
    ]),
  );
}

export function normalizeCreativeWork(work: unknown) {
  return decodeEncodedArrays(decodeJsonText(work, '{'));
}

const displayInputSchema = withInputNormalizer({ '~standard': displaySchema['~standard'] }, input =>
  isRecord(input) ? { ...input, work: normalizeCreativeWork(input.work) } : input,
);

export function shownWorkId(toolCallId: string) {
  return (
    'work-' +
    toolCallId
      .replace(/[^a-z0-9]/gi, '')
      .slice(-8)
      .toLowerCase()
  );
}

export function createCreativeWorkTool(files?: { read(owner: string, path: string): Promise<Buffer> }) {
  const inputSchema = files
    ? withInputNormalizer(
        {
          '~standard': displaySchema.superRefine((input, ctx) => {
            if (input.work.kind === 'document' && input.work.sourcePath && input.sourcePath !== input.work.sourcePath)
              ctx.addIssue({
                code: 'custom',
                path: ['sourcePath'],
                message: '内外层文档路径不一致，请使用保存工具返回的同一个路径',
              });
            if (input.sourcePath && input.work.kind !== 'document')
              ctx.addIssue({ code: 'custom', path: ['sourcePath'], message: 'sourcePath 只能用于 document 文档' });
            if (input.work.kind === 'document' && !input.sourcePath)
              ctx.addIssue({
                code: 'custom',
                path: ['sourcePath'],
                message:
                  '文档必须先保存；使用 {sourcePath: 保存返回的path, work: {kind: document, title: 标题}} 展示原文',
              });
          })['~standard'],
        },
        input => {
          if (!isRecord(input)) return input;
          const work = normalizeCreativeWork(input.work);
          return {
            ...input,
            work,
            sourcePath: input.sourcePath ?? (isRecord(work) && work.kind === 'document' ? work.sourcePath : undefined),
          };
        },
      )
    : displayInputSchema;
  return createTool({
    id: 'show_creative_work',
    description:
      '把刚生成的实际创作成果及时展示在对话里，返回可被 ask_user.previewId 引用的 id。按内容选择 directions 方案对比（2–4 个）、characters 人物（1–6 个）及 relationships 关系图（最多 12 条）、outline 可展开的情节时间轴（1–12 个 beats，每个 summary 最多 500 字，details 最多 3000 字，emotion 与 details 可选）、script 可试玩的无状态分支样段（2–20 个场景，每个场景 1–20 个 blocks、最多 4 个 choices；每个场景必须以 choices 或 ending 结尾，没有分支的过渡场景并入上一场景或只给一个选项）、revision 修改前后对照（真实 before/after 与 reason）、excerpt 普通试写片段（最多 8000 字；剧本里的场景、每个 △ 动作、每位人物的每次发言、每个选项及跳转都各占一行）、document 已保存文档的完整正文（先用 save_project_document 保存，再传 sourcePath；work 只需 kind=document 和 title，sections 可省略，由服务端读取正文）；每份新创作文档与重要修订都应有实际内容展示，不能只展示其中一份。内容超出上述数量或字数时，挑最值得讨论的部分，或拆成多次调用，不要硬塞进一次。directions、characters、beats、sections、scenes 等必须是 JSON 数组，不要编码成字符串。只放当前可讨论的精简成果，不放执行日志或内部资料。是否需要用户决定遵循系统的「协作与授权规则」；需要提问时调用 ask_user 并用 previewId 引用这里返回的 id，不重复展示两遍，也不要把同一份内容再写进 ask_user。展示不等于用户确认，也不替代文件保存。',
    inputSchema: files ? withAdvertisedSchema(inputSchema, toStandardSchema(advertisedDisplaySchema)) : inputSchema,
    outputSchema: shownWorkSchema,
    execute: async (input, context) => {
      let work = input.work;
      if (input.sourcePath !== undefined) {
        if (!files || work.kind !== 'document') throw new Error('sourcePath 只能用于读取已保存的 document 文档');
        const data = await files.read(toolIdentity(context).userId, input.sourcePath);
        if (data.length > 524288) throw new Error('文档超过展示上限，请使用 present 打开原文件');
        work = {
          ...work,
          summary: undefined,
          markdown: data.toString('utf8'),
          sourcePath: input.sourcePath,
          sourceDigest: createHash('sha256').update(data).digest('hex'),
        };
      }
      return {
        id: shownWorkId(context?.agent?.toolCallId ?? crypto.randomUUID()),
        work,
      };
    },
  });
}
export const creativeWorkTool = createCreativeWorkTool();
