import { toolIdentity } from '@mastra/altflow-tools';
import { createTool } from '@mastra/core/tools';
import { z } from 'zod';
import {
  evidenceFields,
  ledgerRoute,
  partitionFacts,
  LEDGER_KINDS,
  ledgerSaveEntrySchema,
  StoryLedgerConflict,
} from '../services/story-ledger';
import type { LedgerEntry, StoryLedgerStore } from '../services/story-ledger';
import type { ProjectFiles } from './project-status';

const project = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(/^[^/]+$/, '项目名不能包含 /')
  .describe('项目名，即 projects 下的目录名');

const entryOutput = z.object({
  ...evidenceFields,
  kind: z.enum(LEDGER_KINDS),
  key: z.string(),
  episode: z.number(),
  content: z.string(),
  status: z.enum(['alive', 'dead', 'missing']).optional(),
  plannedRevealEpisode: z.number().optional(),
  revealedEpisode: z.number().optional(),
  revision: z.number(),
  updatedAt: z.string(),
});

export function openForeshadows(entries: LedgerEntry[]) {
  return entries
    .filter(entry => entry.kind === 'foreshadow' && !entry.revealedEpisode)
    .map(entry => ({
      key: entry.key,
      plantedEpisode: entry.episode,
      plannedRevealEpisode: entry.plannedRevealEpisode,
      ...(entry.route ? { route: entry.route } : {}),
    }));
}

export function createStoryLedgerTools(options: { store: StoryLedgerStore; files?: ProjectFiles }) {
  const scope = (owner: string, project: string) => options.files?.ledgerProject?.(owner, project) ?? project;
  const currentFacts = async (owner: string, entries: LedgerEntry[]) =>
    partitionFacts(entries, entries.some(entry => entry.source) ? ((await options.files?.list(owner)) ?? []) : []);
  const story_ledger_read = createTool({
    id: 'story_ledger_read',
    description:
      '读取创作项目的设定与伏笔台账：角色当前状态、关系、时间线事件、伏笔（埋设与回收）和已确认设定。写某一集之前先读，保证与前面各集一致。填写 route 时只返回该路线和共通事实。needsReview 的出处已更新或移除，核对原稿前不能沿用。更正时带上 revision。',
    inputSchema: z.object({
      project,
      route: ledgerRoute.optional(),
      kind: z.enum(LEDGER_KINDS).optional().describe('只读某一类；不传则读全部'),
    }),
    outputSchema: z.object({
      project: z.string(),
      entries: z.array(entryOutput),
      needsReview: z.array(entryOutput),
      openForeshadows: z.array(
        z.object({
          key: z.string(),
          route: ledgerRoute.optional(),
          plantedEpisode: z.number(),
          plannedRevealEpisode: z.number().optional(),
        }),
      ),
    }),
    execute: async (input, context) => {
      const owner = toolIdentity(context).userId;
      const all = await options.store.read(owner, scope(owner, input.project), input.kind);
      const relevant = all.filter(entry => !input.route || !entry.route || entry.route === input.route);
      const { entries, needsReview } = await currentFacts(owner, relevant);
      return { project: input.project, entries, needsReview, openForeshadows: openForeshadows(entries) };
    },
  });

  const story_ledger_save = createTool({
    id: 'story_ledger_save',
    description:
      '把用户已认可的一集的设定变化写入台账：新增或更正条目，或删除已无用的条目。只记录已经写进被用户认可的剧本里的内容，不记录计划、候选或未确认的想法。先把要写入的条目告诉用户，用户同意后再调用。同一次调用要么全部成功，要么全部失败。',
    inputSchema: z
      .object({
        project,
        entries: z.array(ledgerSaveEntrySchema).max(30).optional(),
        remove: z
          .array(
            z
              .object({ kind: z.enum(LEDGER_KINDS), key: z.string().trim().min(1), revision: z.number().int().min(0) })
              .strict(),
          )
          .max(30)
          .optional(),
      })
      .strict()
      .refine(input => (input.entries?.length ?? 0) + (input.remove?.length ?? 0) > 0, '没有要保存或删除的条目'),
    outputSchema: z.union([
      z.object({ saved: z.array(entryOutput), removed: z.number() }),
      z.object({
        isError: z.literal(true),
        code: z.literal('LEDGER_CONFLICT'),
        content: z.string(),
        entries: z.array(entryOutput),
        needsReview: z.array(entryOutput),
      }),
    ]),
    execute: async (input, context) => {
      const owner = toolIdentity(context).userId;
      const target = scope(owner, input.project);
      try {
        if (input.entries?.some(entry => entry.source)) {
          const documents = ((await options.files?.list(owner)) ?? []).filter(
            file => file.path.startsWith('/projects/' + input.project + '/') && file.source !== 'upload',
          );
          if (partitionFacts(input.entries, documents).needsReview.length)
            throw new StoryLedgerConflict(
              '稿件不属于当前项目、已移除或版本已变化，请先用 project_status 查明版本并重读当前稿',
            );
        }
        const saved = await options.store.apply(owner, target, {
          upserts: input.entries,
          removals: input.remove,
        });
        return { saved, removed: input.remove?.length ?? 0 };
      } catch (error) {
        if (!(error instanceof StoryLedgerConflict)) throw error;
        return {
          isError: true as const,
          code: 'LEDGER_CONFLICT' as const,
          content:
            error.message +
            '。本次整批未写入。下面是当前台账；逐条核对已有内容，保留其他已确认信息，needsReview 需先回查采用稿，用对应 revision 重建本批输入后单独重试。不得原样重发旧版本，不得覆盖其他已确认改动。',
          ...(await currentFacts(owner, await options.store.read(owner, target))),
        };
      }
    },
  });

  return { story_ledger_read, story_ledger_save };
}
