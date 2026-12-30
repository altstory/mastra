import { posix } from 'node:path';
import { toolIdentity } from '@mastra/altflow-tools';
import { createTool } from '@mastra/core/tools';
import { z } from 'zod';
import { nextProjectDocumentNumber, projectDocumentNumber, projectDocumentPath } from '../services/project-documents';
import { partitionFacts } from '../services/story-ledger';
import type { LedgerEntryInput } from '../services/story-ledger';

export interface ProjectLedger {
  read(owner: string, project: string): Promise<Array<Pick<LedgerEntryInput, 'source' | 'revealedEpisode' | 'kind'>>>;
}

type ProjectFile = { path: string; updatedAt: string; source?: 'generated' | 'upload' };

export interface ProjectFiles {
  ledgerProject?(owner: string, project: string): string;
  list(owner: string): Promise<ProjectFile[]>;
}

const PROJECT_ROOT = '/projects/';

export function describeProjects(files: ProjectFile[], project?: string) {
  const projects = new Map<string, ProjectFile[]>();
  for (const file of files) {
    if (!file.path.startsWith(PROJECT_ROOT)) continue;
    const [name, ...rest] = file.path.slice(PROJECT_ROOT.length).split('/');
    if (!name || rest.length === 0) continue;
    projects.set(name, [...(projects.get(name) ?? []), file]);
  }
  if (!project) return { projects: [...projects.keys()].sort() };
  const own = projects.get(project) ?? [];
  const documents = own
    .filter(file => file.source !== 'upload' && projectDocumentPath.safeParse(file.path).success)
    .map(({ path, updatedAt }) => ({ path, updatedAt, name: posix.basename(path) }))
    .sort((a, b) => {
      const aNumber = projectDocumentNumber(a.name) ?? Infinity;
      const bNumber = projectDocumentNumber(b.name) ?? Infinity;
      return aNumber === bNumber ? a.path.localeCompare(b.path) : aNumber - bNumber;
    });
  return {
    project,
    exists: own.length > 0,
    documents,
    nextNumber: nextProjectDocumentNumber(
      files
        .filter(file => file.source !== 'upload' && projectDocumentPath.safeParse(file.path).success)
        .map(file => posix.basename(file.path)),
    ),
  };
}

export function createProjectStatusTool(options: { files: ProjectFiles; ledger?: ProjectLedger }) {
  return createTool({
    id: 'project_status',
    description:
      '查看当前会话的项目文档。指定项目时列出实际保存的文档、下一个可用编号、设定与伏笔台账统计。不传项目名时列出项目。要判断是否需要补充设定或大纲，请读取相关文件，按当前创作需要判断。',
    inputSchema: z.object({ project: z.string().min(1).optional().describe('项目名，即 projects 下的目录名') }),
    outputSchema: z.object({
      projects: z.array(z.string()).optional(),
      project: z.string().optional(),
      exists: z.boolean().optional(),
      documents: z.array(z.object({ name: z.string(), path: z.string(), updatedAt: z.string() })).optional(),
      nextNumber: z.string().optional(),
      ledger: z
        .object({
          counts: z.record(z.string(), z.number()),
          openForeshadows: z.number(),
        })
        .optional(),
    }),
    execute: async ({ project }, context) => {
      const identity = toolIdentity(context);
      const files = await options.files.list(identity.userId);
      const status = describeProjects(files, project);
      if (!project || !options.ledger) return status;
      const scope = options.files.ledgerProject?.(identity.userId, project) ?? project;
      const { entries } = partitionFacts(await options.ledger.read(identity.userId, scope), files);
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
