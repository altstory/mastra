import { Agent } from '@mastra/core/agent';
import { z } from 'zod';
import { REVIEW_DIMENSIONS, reviewIssueSchema } from '../workflows/script-qa';
import type { ReviewFunction } from '../workflows/script-qa';
import { scriptEvidencePolicy } from './script-evidence-policy';

const MAX_SCRIPT_CHARACTERS = 80_000;

const instructions = `你是互动剧本审查员。只依据给出的剧本判断，指出真实存在的问题，不编造，不重复结构检查已经覆盖的格式问题。
每个问题给出：位置（场景编号，如 1-2-A）、问题及原文依据、修改建议。会让故事无法成立的已证实矛盾为 error；有依据、实质影响理解或体验的其他问题为 warn。未交代但不影响当前情节的细节不列问题，不为凑齐审查维度报缺口。
没有问题就返回空列表。用中文回答。
${scriptEvidencePolicy}`;

export function createScriptReviewer(model: ConstructorParameters<typeof Agent>[0]['model']) {
  const agent = new Agent({ id: 'script-reviewer', name: '剧本审查员', instructions, model });
  const review: ReviewFunction = async ({ dimension, script, coreExperience, principles }) => {
    const truncated = script.length > MAX_SCRIPT_CHARACTERS;
    const prompt = [
      `审查维度：${dimension.title}`,
      `关注点：${dimension.focus}`,
      coreExperience ? `核心体验：${coreExperience}` : '',
      principles?.length ? `创作原则：\n${principles.map((item, i) => `${i + 1}. ${item}`).join('\n')}` : '',
      truncated ? `（剧本过长，只提供前 ${MAX_SCRIPT_CHARACTERS} 个字符。）` : '',
      '剧本：',
      script.slice(0, MAX_SCRIPT_CHARACTERS),
    ]
      .filter(Boolean)
      .join('\n\n');
    const result = await agent.generate(prompt, {
      structuredOutput: { schema: z.object({ issues: z.array(reviewIssueSchema) }) },
      modelSettings: { temperature: 0 },
    });
    return result.object?.issues ?? [];
  };
  return { agent, review, dimensions: REVIEW_DIMENSIONS };
}
