import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rubricMetricIds, scriptRubric } from '../src/mastra/scorers/script-rubric.ts';
import { createScriptQualityScorer } from '../src/mastra/scorers/script-quality-scorer.ts';
import { modelServer } from './tool-fixture.mjs';

const full = `第1集 雨夜来客
1-1 老宅门口（夜）
△雨声里，门被敲响。
1-1-互动 门外的人说是旧识，开不开门？
1-1-A：隔着门问清来意 → 1-2-A
1-1-B：直接拉开门 → 1-2-B
1-2-A 门内
林川：你先说名字。
（合流 → 1-3）
1-2-B 门口
△来人一把按住门框。
（合流 → 1-3）
1-3 堂屋（夜）
△两人对坐，茶已凉。
1-3-互动 来人递来一封信，拆不拆？
1-3-A：当面拆开 → 1-4-A
1-3-B：烧掉不看 → 1-4-B
1-4-A 信里
△信上只有一个名字。
（结局：平安夜）
1-4-B 火盆边
△灰烬里还剩半个字。
（结局：血夜）
本集结束
`;

const linear = `第1集 雨夜来客
1-1 老宅门口（夜）
△雨声里，门被敲响。
1-2 堂屋（夜）
△两人对坐。
（结局：平安夜）
本集结束
`;

const deadEnd = full.replace('（合流 → 1-3）\n1-2-B', '\n1-2-B');

const ratings = (ids, scoreOf) => ({
  ratings: ids.map(id => ({ id, score: scoreOf(id), evidence: `1-1：${id} 的依据` })),
});
const structureIds = new Set(scriptRubric.find(dimension => dimension.id === 'structure').metrics.map(metric => metric.id));
const characterIds = new Set(scriptRubric.find(dimension => dimension.id === 'character').metrics.map(metric => metric.id));
const structureHigh = id => (structureIds.has(id) ? 5 : 1);

async function runScorer(t, script, reply) {
  const edge = await modelServer(t);
  edge.setHandler(body => ({ text: JSON.stringify(reply(body)) }));
  const scorer = createScriptQualityScorer(edge.model);
  return { edge, scorer, run: () => scorer.run({ input: script, output: '' }) };
}

const asked = body => rubricMetricIds.filter(id => JSON.stringify(body.messages).includes(`- ${id}｜`));
const reply = scoreOf => body => ratings(asked(body), scoreOf);
const promptOf = edge => JSON.stringify(edge.requests[0].messages);

test('the rubric keeps 29 unique sub-metrics whose dimension weights add up to 100', () => {
  assert.equal(rubricMetricIds.length, 29);
  assert.equal(new Set(rubricMetricIds).size, 29);
  assert.equal(scriptRubric.reduce((sum, dimension) => sum + dimension.weight, 0), 100);
});

test('a branching script is scored from the judge ratings with the dimension weights applied by code', async t => {
  const { edge, run } = await runScorer(t, full, reply(structureHigh));
  const result = await run();
  // structure (weight 20) at 5, everything else at 1: (5*20 + 1*80) / 100 = 1.8 -> (1.8 - 1) / 4
  assert.equal(result.score, 0.2);
  assert.match(result.reason, /结构与完整性 5\.00/);
  assert.match(result.reason, /得分最低的 3 个子指标/);
  assert.match(promptOf(edge), /1-2-B/);
});

test('a script with a dead end reaches the judge with the structure findings', async t => {
  const { edge, run } = await runScorer(t, deadEnd, reply(() => 3));
  await run();
  assert.match(promptOf(edge), /死路/);
});

test('a linear single-ending script is not asked about merges or ending variety, and they are not counted as 1', async t => {
  const { edge, run } = await runScorer(t, linear, reply(structureHigh));
  const result = await run();
  const prompt = promptOf(edge);
  assert.doesNotMatch(prompt, /- branch-trace｜/);
  assert.doesNotMatch(prompt, /- ending-distinct｜/);
  assert.equal(result.score, 0.2);
  assert.match(result.reason, /N\/A 2 项/);
  assert.match(result.reason, /只有 1 个结局/);
});

test('a judge that skips a sub-metric makes the run fail instead of scoring a partial rubric', async t => {
  const { run } = await runScorer(t, full, body => ratings(asked(body).slice(1), () => 3));
  await assert.rejects(run, /漏评了子指标/);
});

test('a judge that rates the same sub-metric twice makes the run fail', async t => {
  const { run } = await runScorer(t, full, body => ratings([...asked(body), asked(body)[0]], () => 3));
  await assert.rejects(run, /重复评分/);
});

test('N/A on a sub-metric that cannot be N/A is scored as 1 and flagged', async t => {
  const { run } = await runScorer(t, full, reply(id => (id === 'dialogue' ? null : 5)));
  const result = await run();
  assert.match(result.reason, /N\/A 被按 1 分处理：对白/);
});

test('a judge N/A for an absent romance line is excluded from the dimension mean', async t => {
  const { run } = await runScorer(t, full, reply(id => (id === 'romance-progress' ? null : characterIds.has(id) ? 5 : 1)));
  const result = await run();
  assert.match(result.reason, /人物与情感 5\.00/);
  assert.match(result.reason, /N\/A 1 项/);
});

test('an input without script text is not scored and costs no model call', async t => {
  const { edge, scorer } = await runScorer(t, '', reply(() => 3));
  const result = await scorer.run({ input: '   ', output: '' });
  assert.equal(edge.requests.length, 0);
  assert.equal(result.score, undefined);
});
