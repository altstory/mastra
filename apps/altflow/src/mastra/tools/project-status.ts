import { toolIdentity } from '@mastra/altflow-tools';
import { createTool } from '@mastra/core/tools';
import { z } from 'zod';

export interface ProjectLedger {
  read(owner: string, project: string): Promise<Array<{ kind: string; revealedEpisode?: number }>>;
}

export interface ProjectFiles {
  list(owner: string): Promise<Array<{ path: string; updatedAt: string }>>;
}

export const PROJECT_STAGES = [
  { id: '00', title: '需求确认', requiredForScript: false },
  { id: '01', title: '创意构思', requiredForScript: true },
  { id: '02', title: '世界观设定', requiredForScript: false },
  { id: '03', title: '人物设计', requiredForScript: true },
  { id: '04', title: '故事架构', requiredForScript: false },
  { id: '05', title: '互动设计', requiredForScript: true },
  { id: '06', title: '分集大纲', requiredForScript: true },
  { id: '07', title: '互动剧本', requiredForScript: false },
  { id: '09', title: '迭代优化记录', requiredForScript: false },
] as const;

const PROJECT_ROOT = '/projects/';

export function describeProjects(files: Array<{ path: string; updatedAt: string }>, project?: string) {
  const projects = new Map<string, Array<{ path: string; updatedAt: string }>>();
  for (const file of files) {
    if (!file.path.startsWith(PROJECT_ROOT)) continue;
    const [name, ...rest] = file.path.slice(PROJECT_ROOT.length).split('/');
    if (!name || rest.length === 0) continue;
    projects.set(name, [...(projects.get(name) ?? []), file]);
  }
  if (!project) return { projects: [...projects.keys()].sort() };
  const own = projects.get(project) ?? [];
  const stages = PROJECT_STAGES.map(stage => {
    const found = own.filter(file => file.path.slice(`${PROJECT_ROOT}${project}/`.length).startsWith(`${stage.id}-`));
    return {
      id: stage.id,
      title: stage.title,
      done: found.length > 0,
      requiredForScript: stage.requiredForScript,
      documentStatus: found.length > 0 ? ('saved' as const) : ('not-created' as const),
      files: found.map(file => ({ path: file.path, updatedAt: file.updatedAt })),
    };
  });
  const missingForScript = stages
    .filter((stage, i) => PROJECT_STAGES[i].requiredForScript && !stage.done)
    .map(stage => stage.title);
  const nextStage =
    stages.find(stage => !stage.done && stage.requiredForScript)?.title ??
    stages.find(stage => stage.id === '07' && !stage.done)?.title;
  return {
    project,
    exists: own.length > 0,
    stages,
    readyForScript: missingForScript.length === 0,
    missingForScript,
    nextStage,
  };
}

export function createProjectStatusTool(options: { files: ProjectFiles; ledger?: ProjectLedger }) {
  return createTool({
    id: 'project_status',
    description:
      '查看创作项目的进度：各环节的产出文件是否已存在，写剧本前还缺哪些。指定项目时还会给出设定与伏笔台账的条目数和未回收伏笔数。文件仅在当前会话工作区 projects/<项目名>/ 下，文件名以环节序号开头（00 需求确认、01 创意构思、02 世界观设定、03 人物设计、04 故事架构、05 互动设计、06 分集大纲、07 互动剧本、09 迭代优化记录）。序号是固定分类，不是连续计数；没有文件仅表示未单独建档，不证明该环节没做或已跳过。02 世界观可合并到其他文档，说明依据与所在文件，不能捏造已完成。不要从进度里省略未建档环节。不传项目名则只列出当前会话的项目，不读取账号的其他会话。',
    inputSchema: z.object({ project: z.string().min(1).optional().describe('项目名，即 projects 下的目录名') }),
    outputSchema: z.object({
      projects: z.array(z.string()).optional(),
      project: z.string().optional(),
      exists: z.boolean().optional(),
      stages: z
        .array(
          z.object({
            id: z.string(),
            title: z.string(),
            done: z.boolean(),
            requiredForScript: z.boolean(),
            documentStatus: z.enum(['saved', 'not-created']),
            files: z.array(z.object({ path: z.string(), updatedAt: z.string() })),
          }),
        )
        .optional(),
      readyForScript: z.boolean().optional(),
      missingForScript: z.array(z.string()).optional(),
      nextStage: z.string().optional(),
      ledger: z
        .object({
          counts: z.record(z.string(), z.number()),
          openForeshadows: z.number(),
        })
        .optional(),
    }),
    execute: async ({ project }, context) => {
      const identity = toolIdentity(context);
      const status = describeProjects(await options.files.list(identity.userId), project);
      if (!project || !options.ledger) return status;
      const entries = await options.ledger.read(identity.userId, project);
      const counts: Record<string, number> = {};
      for (const entry of entries) counts[entry.kind] = (counts[entry.kind] ?? 0) + 1;
      return {
        ...status,
        ledger: {
          counts,
          openForeshadows: entries.filter(entry => entry.kind === 'foreshadow' && !entry.revealedEpisode).length,
        },
      };
    },
  });
}
