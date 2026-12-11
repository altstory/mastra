import { createScorer, notScorable } from '@mastra/core/evals';
import type { MastraModelConfig } from '@mastra/core/llm';
import {
  MAX_SCRIPT_CHARACTERS,
  buildJudgePrompt,
  buildReason,
  collectSignals,
  computeScore,
  judgeInstructions,
  ratingsSchema,
  resolveRatings,
  scriptOf,
} from './script-quality-scoring';
import type { Rating, ScriptSignals } from './script-quality-scoring';

export const SCRIPT_QUALITY_SCORER_ID = 'script-quality-code';
const defaultModel = process.env.ALTFLOW_SCORER_MODEL ?? 'altflow/qwen3.8-max';

type Prepared = { script: string; truncated: boolean; signals: ScriptSignals };

function evaluate(prepared: Prepared, ratings: Rating[]) {
  const results = resolveRatings(ratings, prepared.signals);
  return { results, scored: computeScore(results) };
}

export function createScriptQualityScorer(model: MastraModelConfig = defaultModel) {
  return createScorer({
    id: SCRIPT_QUALITY_SCORER_ID,
    name: 'script-quality-互动剧本评分（代码计分）',
    description:
      '评委只给 29 个子指标打 1–5 分并写依据，N/A 判定、加权、归一化由代码完成，分数范围 0–1。只评剧本，不评演员、画质、剪辑、翻译、配乐。',
    judge: { model, instructions: judgeInstructions, modelSettings: { temperature: 0 } },
  })
    .preprocess(({ run }) => {
      const full = scriptOf(run.input, run.output);
      if (!full) return notScorable('输入里没有剧本文本');
      const script = full.slice(0, MAX_SCRIPT_CHARACTERS);
      return { script, truncated: full.length > MAX_SCRIPT_CHARACTERS, signals: collectSignals(script) };
    })
    .analyze({
      description: '逐一给子指标评分并写依据',
      outputSchema: ratingsSchema,
      createPrompt: ({ results }) => {
        const { script, truncated, signals } = results.preprocessStepResult as Prepared;
        return buildJudgePrompt(script, signals, truncated);
      },
    })
    .generateScore(({ results }) => {
      const prepared = results.preprocessStepResult as Prepared;
      return evaluate(prepared, results.analyzeStepResult.ratings).scored.score;
    })
    .generateReason(({ results }) => {
      const prepared = results.preprocessStepResult as Prepared;
      const { results: metrics, scored } = evaluate(prepared, results.analyzeStepResult.ratings);
      return buildReason(scored, metrics, prepared.truncated);
    });
}

export const scriptQualityScorer = createScriptQualityScorer();
