import { z } from 'zod';
import { scriptEvidencePolicy } from '../agents/script-evidence-policy';
import { analyzeScript } from '../tools/script-analysis';
import { parseScenes, sceneEdges } from '../tools/script-graph';
import type { GraphReport } from '../tools/script-graph';
import { anchorRule, notApplicableRule, rubricMetricIds, rubricMetrics, scriptRubric } from './script-rubric';
import type { RubricMetric } from './script-rubric';

export const MAX_SCRIPT_CHARACTERS = 80_000;
export const COVERAGE_WARNING_THRESHOLD = 3;
const MIN_NOT_APPLICABLE_EVIDENCE = 6;

export const ratingSchema = z.object({
  id: z.enum(rubricMetricIds as [string, ...string[]]),
  score: z.number().int().min(1).max(5).nullable(),
  evidence: z.string(),
});
export const ratingsSchema = z.object({ ratings: z.array(ratingSchema) });
export type Rating = z.infer<typeof ratingSchema>;

export type CodeNotApplicable = { id: string; reason: string };

export type MetricResult = {
  id: string;
  name: string;
  dimensionId: string;
  score: number | null;
  evidence: string;
  source: 'judge' | 'code';
  downgraded?: boolean;
};

export type ScriptSignals = {
  report: GraphReport;
  sceneCount: number;
  codeNotApplicable: CodeNotApplicable[];
};

export function textOf(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(textOf).filter(Boolean).join('\n');
  if (!value || typeof value !== 'object') return '';
  const record = value as Record<string, unknown>;
  if (record.inputMessages) return textOf(record.inputMessages);
  if (record.role === 'system') return '';
  if (typeof record.content === 'string') return record.content;
  if (record.content && typeof record.content === 'object') {
    const content = record.content as Record<string, unknown>;
    if (typeof content.content === 'string' && content.content) return content.content;
    if (Array.isArray(content.parts)) {
      return content.parts
        .map(part =>
          part && typeof part === 'object' && (part as { type?: string }).type === 'text'
            ? (part as { text?: string }).text
            : '',
        )
        .filter(Boolean)
        .join('\n');
    }
  }
  if (Array.isArray(record.parts)) return textOf({ content: { parts: record.parts } });
  return '';
}

export function scriptOf(input: unknown, output: unknown): string {
  return (textOf(input).trim() || textOf(output).trim()).trim();
}

export function collectSignals(script: string): ScriptSignals {
  const report = analyzeScript(script);
  const scenes = parseScenes(script);
  const codeNotApplicable: CodeNotApplicable[] = [];
  if (scenes.length > 0) {
    const incoming = new Map<string, number>();
    for (const targets of sceneEdges(scenes).values())
      for (const target of targets) incoming.set(target, (incoming.get(target) ?? 0) + 1);
    if (![...incoming.values()].some(count => count > 1)) {
      codeNotApplicable.push({ id: 'branch-trace', reason: '结构检查：没有被多条路径指向的汇合场景' });
    }
    if (report.stats.endings === 1) {
      codeNotApplicable.push({ id: 'ending-distinct', reason: '结构检查：剧本只有 1 个结局' });
    }
  }
  return { report, sceneCount: scenes.length, codeNotApplicable };
}

export function judgedMetrics(signals: ScriptSignals): RubricMetric[] {
  const skipped = new Set(signals.codeNotApplicable.map(item => item.id));
  return rubricMetrics.filter(metric => !skipped.has(metric.id));
}

function describeMetric(metric: RubricMetric) {
  const { 1: one, 3: three, 5: five } = metric.anchors;
  const lines = [`- ${metric.id}｜${metric.name}：${metric.question}`, `  1=${one}；3=${three}；5=${five}`];
  if (metric.note) lines.push(`  补充：${metric.note}`);
  if (metric.notApplicable?.decidedBy === 'judge') {
    lines.push(`  可给 N/A（score 填 null）的条件：${metric.notApplicable.when}`);
  }
  return lines.join('\n');
}

export function renderRubric(metrics: RubricMetric[]) {
  const included = new Set(metrics.map(metric => metric.id));
  return scriptRubric
    .map(dimension => {
      const items = dimension.metrics.filter(metric => included.has(metric.id));
      return items.length ? `【${dimension.name}】\n${items.map(describeMetric).join('\n')}` : '';
    })
    .filter(Boolean)
    .join('\n\n');
}

export function renderEvidence(signals: ScriptSignals) {
  const { report, sceneCount } = signals;
  if (sceneCount === 0) return '结构检查：没有识别出符合格式的场景，以下不提供结构证据。';
  const stats = report.stats;
  const lines = [
    `场景数 ${stats.scenes}；结局数 ${stats.endings}；路径数 ${stats.pathCount ?? '含循环，不固定'}；最短 ${stats.minPathScenes} 个场景，最长 ${stats.maxPathScenes ?? '不固定'} 个场景。`,
  ];
  const issues = report.issues.slice(0, 30);
  if (issues.length === 0) lines.push('结构检查未发现问题。');
  else
    lines.push(
      ...issues.map(
        issue => `[${issue.severity}] ${issue.rule}｜${issue.message}｜场景 ${issue.scenes.join('、') || '—'}`,
      ),
    );
  if (report.issues.length > issues.length) lines.push(`另有 ${report.issues.length - issues.length} 条问题未列出。`);
  if (signals.codeNotApplicable.length) {
    lines.push(
      `已由结构检查判定 N/A、不需要你评分：${signals.codeNotApplicable.map(item => `${item.id}（${item.reason}）`).join('；')}`,
    );
  }
  return lines.join('\n');
}

export const judgeInstructions = [
  '你是互动剧本评审员。只评剧本本身（含选择点和分支结构），不评演员表现、画质、剪辑、翻译、配乐、玩梗风格偏好。以交付的剧本为准，不追究为什么不完整。题材新意属于偏好，不计入分数。',
  scriptEvidencePolicy,
  anchorRule,
  notApplicableRule,
  '每个子指标必须写 evidence：剧本中的具体位置（场景编号，如 1-2-A）加一句原文或概括。找不到位置就按锚点低分处理，并说明缺什么。不得编造剧本里没有的内容。给 N/A 时，evidence 写理由和原文依据。',
  '只输出各子指标的 id、score、evidence，不要计算维度分或总分。',
].join('\n');

export function buildJudgePrompt(script: string, signals: ScriptSignals, truncated: boolean) {
  return [
    `请对下面 ${judgedMetrics(signals).length} 个子指标逐一评分，每个 id 恰好出现一次。`,
    renderRubric(judgedMetrics(signals)),
    `结构检查证据（来自代码，关于路线、结局、死路的事实以它为准）：\n${renderEvidence(signals)}`,
    truncated ? `（剧本过长，只提供前 ${MAX_SCRIPT_CHARACTERS} 个字符。）` : '',
    `剧本：\n${script.slice(0, MAX_SCRIPT_CHARACTERS)}`,
  ]
    .filter(Boolean)
    .join('\n\n');
}

export function resolveRatings(ratings: Rating[], signals: ScriptSignals): MetricResult[] {
  const expected = judgedMetrics(signals);
  const expectedIds = new Set(expected.map(metric => metric.id));
  const seen = new Set<string>();
  for (const rating of ratings) {
    if (!expectedIds.has(rating.id)) throw new Error(`评委返回了不需要评分的子指标：${rating.id}`);
    if (seen.has(rating.id)) throw new Error(`评委重复评分了子指标：${rating.id}`);
    seen.add(rating.id);
  }
  const missing = expected.filter(metric => !seen.has(metric.id)).map(metric => metric.id);
  if (missing.length) throw new Error(`评委漏评了子指标：${missing.join('、')}`);

  const byId = new Map(ratings.map(rating => [rating.id, rating]));
  const results: MetricResult[] = expected.map(metric => {
    const rating = byId.get(metric.id)!;
    const base = {
      id: metric.id,
      name: metric.name,
      dimensionId: dimensionOf(metric.id),
      evidence: rating.evidence.trim(),
    };
    if (rating.score !== null) return { ...base, score: rating.score, source: 'judge' as const };
    const allowed = metric.notApplicable?.decidedBy === 'judge';
    if (allowed && base.evidence.length >= MIN_NOT_APPLICABLE_EVIDENCE)
      return { ...base, score: null, source: 'judge' as const };
    return {
      ...base,
      score: 1,
      source: 'judge' as const,
      downgraded: true,
      evidence: `${base.evidence}（N/A ${allowed ? '依据不足' : '不被允许'}，按 1 分处理）`.trim(),
    };
  });
  for (const item of signals.codeNotApplicable) {
    const metric = rubricMetrics.find(candidate => candidate.id === item.id)!;
    results.push({
      id: metric.id,
      name: metric.name,
      dimensionId: metric.dimensionId,
      score: null,
      evidence: item.reason,
      source: 'code',
    });
  }
  return results;
}

function dimensionOf(metricId: string) {
  return rubricMetrics.find(metric => metric.id === metricId)!.dimensionId;
}

export type DimensionResult = { id: string; name: string; weight: number; score: number | null };
export type ScriptScore = {
  score: number;
  weighted: number;
  dimensions: DimensionResult[];
  notApplicable: MetricResult[];
  excludedDimensions: string[];
};

export function computeScore(results: MetricResult[]): ScriptScore {
  const dimensions: DimensionResult[] = scriptRubric.map(dimension => {
    const scored = results.filter(result => result.dimensionId === dimension.id && result.score !== null);
    const score = scored.length
      ? scored.reduce((sum, result) => sum + (result.score as number), 0) / scored.length
      : null;
    return { id: dimension.id, name: dimension.name, weight: dimension.weight, score };
  });
  const active = dimensions.filter(dimension => dimension.score !== null);
  if (active.length === 0) throw new Error('没有任何可计分的子指标');
  const totalWeight = active.reduce((sum, dimension) => sum + dimension.weight, 0);
  const weighted =
    active.reduce((sum, dimension) => sum + (dimension.score as number) * dimension.weight, 0) / totalWeight;
  return {
    score: Math.round(((weighted - 1) / 4) * 10_000) / 10_000,
    weighted,
    dimensions,
    notApplicable: results.filter(result => result.score === null),
    excludedDimensions: dimensions.filter(dimension => dimension.score === null).map(dimension => dimension.name),
  };
}

export function buildReason(result: ScriptScore, results: MetricResult[], truncated: boolean) {
  const lines = [
    `各维度得分：${result.dimensions.map(d => `${d.name} ${d.score === null ? 'N/A' : d.score.toFixed(2)}`).join('；')}`,
  ];
  const lowest = results
    .filter(item => item.score !== null)
    .sort((a, b) => (a.score as number) - (b.score as number))
    .slice(0, 3);
  lines.push(
    `得分最低的 3 个子指标：\n${lowest.map(item => `- ${item.name} ${item.score} 分：${item.evidence}`).join('\n')}`,
  );
  if (result.notApplicable.length) {
    const tag = result.notApplicable.length > COVERAGE_WARNING_THRESHOLD ? '（分数覆盖不全）' : '';
    lines.push(
      `N/A ${result.notApplicable.length} 项${tag}：${result.notApplicable.map(item => `${item.name}（${item.evidence}）`).join('；')}`,
    );
  }
  if (result.excludedDimensions.length) lines.push(`未计入的维度：${result.excludedDimensions.join('、')}`);
  const downgraded = results.filter(item => item.downgraded);
  if (downgraded.length) lines.push(`N/A 被按 1 分处理：${downgraded.map(item => item.name).join('、')}`);
  if (truncated) lines.push(`剧本超过 ${MAX_SCRIPT_CHARACTERS} 字符，只评了前 ${MAX_SCRIPT_CHARACTERS} 个字符。`);
  return lines.join('\n');
}
