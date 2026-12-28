import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatPunctuation, punctuationDensity, punctuationIssues } from '../src/mastra/services/punctuation.ts';

const texts = source => punctuationIssues(source).map(issue => issue.text);
const prose = (sentence, times = 120) => (sentence + '\n').repeat(times);

test('unpaired marks are reported with their line', () => {
  assert.deepEqual(texts('甲：“走。”\n甲（低声：走。\n他说：”走。“'), [
    '第2行「甲（低声：走。」的「（」没有配对',
    '第3行「他说：”走。“」的「”」没有配对',
    '第3行「他说：”走。“」的「“」没有配对',
  ]);
});

test('ordinary manuscript notation is not reported', () => {
  for (const fine of [
    '“门上写着“请勿入内”……”',
    '“第一段。\n“第二段。\n“第三段。”',
    '（他想起那年\n雨一直下\n没有停）',
    '1）开场\na) 对峙',
    '林川(低声）：走。',
    '**（1-1 互动1A、互动1B 闭合）**\n（状态：SV_trust+10；FLAG_know=真）',
    '什么？！……真的？',
    '10,000 元，A,B 两组。Hello, world',
  ])
    assert.deepEqual(texts(fine), [], fine);
});

test('a mark left open does not swallow a later section', () => {
  assert.equal(texts('第一章 雨\n（雨停了。\n第二章 门\n门开了）。').length, 2);
});

test('doubled and half-width marks are reported once per line', () => {
  assert.deepEqual(texts('他走了，。\n他走了,又回来,坐下。'), [
    '第1行「他走了，。」标点连用「，。」',
    '第2行「他走了,又回来,坐下。」中文里用了半角标点「,」',
  ]);
});

test('sections with almost no commas or many asides stand out; normal ones do not', () => {
  const normal = '第一章 雨\n' + prose('他推开门看见走廊的灯还亮着，站了一会儿没有出声。');
  const sparse = '第二章 门\n' + prose('他推开门。灯还亮着。他没有出声。');
  const asides = '第三章 灯\n' + prose('他推开门看见走廊的灯还亮着，没有出声。\n（以下是他的内心。）');
  const report = formatPunctuation(normal + sparse + asides);
  assert.match(report, /第二章逗号极少，每千汉字 0 个/);
  assert.match(report, /第三章括号很多/);
  assert.doesNotMatch(report, /第一章/);
  assert.match(formatPunctuation(prose('他，推，开，门，走，了，出，去。')), /全文逗号很密/);
  assert.deepEqual(punctuationDensity('他推开门。'), []);
});

test('performance notes and structure marks do not count as asides', () => {
  const script = prose('林川（压低声音）：先别进，等我一下。\n（状态：SV_trust+1）\n**（1-1 互动1A 闭合）**');
  assert.match(formatPunctuation(script), /括号 0 处/);
});

test('an edit lists only new problems; short clean text says nothing', () => {
  const before = prose('他推开门，灯还亮着。') + '他走了，。\n';
  assert.match(formatPunctuation(before), /他走了，。/);
  const after = formatPunctuation(before + '甲（低声：走。', before);
  assert.match(after, /甲（低声：走。/);
  assert.doesNotMatch(after, /他走了，。/);
  assert.doesNotMatch(formatPunctuation(before, before), /可能有问题/);
  assert.equal(formatPunctuation('甲：走。'), '');
});

test('long lists are cut and extreme input stays fast', () => {
  assert.match(formatPunctuation(Array.from({ length: 30 }, (_, i) => `第${i}句，。`).join('\n')), /另有 22 处未列出/);
  for (const text of [
    '（'.repeat(200_000) + '”'.repeat(200_000),
    '（\n'.repeat(100_000),
    ' '.repeat(200_000) + '，',
    '，'.repeat(200_000),
    '甲'.repeat(200_000),
  ]) {
    const started = performance.now();
    formatPunctuation(text);
    assert.ok(
      performance.now() - started < 2000,
      `slow on ${JSON.stringify(text.slice(0, 3))}: ${performance.now() - started}`,
    );
  }
});
