import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatLineChanges, formatMissingLines, missingLines, summarizeLineChanges } from '../src/mastra/services/text-change-summary.ts';

const base = ['**1-1 夜 内 走廊 甲**', '△灯灭了。', '甲：先别动。', '**【1-1 互动1】 怎么办？**', '**A. 等。**', '**【失败结局】**', '△门关上。'].join('\n');

test('a one-line edit is reported as exactly one change, so "nothing else changed" can be checked', () => {
  const after = base.replace('甲：先别动。', '甲：别乱动。');
  const summary = summarizeLineChanges(base, after);
  assert.equal(summary.hunks.length, 1);
  assert.deepEqual([summary.removedLines, summary.addedLines], [1, 1]);
  assert.equal(summary.hunks[0].beforeLine, 3);
  assert.deepEqual(summary.changedMarkers, []);
  assert.match(formatLineChanges(summary), /共 1 处改动[\s\S]*原第3行/);
});

test('identical content says so', () => {
  assert.equal(summarizeLineChanges(base, base + '\n').identical, true);
  assert.match(formatLineChanges(summarizeLineChanges(base, base)), /完全相同/);
});

test('inserting a scene before a label and renumbering are flagged as marker changes', () => {
  const after = base.replace('**【失败结局】**', '**1-2 夜 内 走廊 甲**\n△新场景。\n**【失败结局】**').replace('**1-1 夜', '**1-4 夜');
  const summary = summarizeLineChanges(base, after);
  assert.ok(summary.hunks.length >= 2);
  assert.ok(summary.changedMarkers.some(line => line.includes('1-1 夜 内 走廊')));
  assert.match(formatLineChanges(summary), /结构标记行被删除或改写/);
});

test('only original lines that are gone or rewritten are listed; insertions, moves and blank lines are not', () => {
  const missing = after => missingLines(summarizeLineChanges(base, after)).map(item => item.text);
  assert.deepEqual(missing(base.replace('甲：先别动。', '\n△风停了。\n甲：先别动。\n△没人应。')), []);
  assert.match(formatMissingLines(summarizeLineChanges(base, base + '\n△完。')), /原有各行都还在/);
  const [scene, dark, line, ...rest] = base.split('\n');
  assert.deepEqual(missing([scene, line, dark, ...rest].join('\n')), []);
  assert.deepEqual(missing(base.replace('甲：先别动。', '甲：（没起身）先别动。')), ['甲：先别动。']);
  const twice = '甲：走。\n△停。\n甲：走。';
  assert.equal(missingLines(summarizeLineChanges(twice, '甲：走。\n△停。')).length, 1);
  const many = formatMissingLines(summarizeLineChanges(Array.from({ length: 30 }, (_, i) => `旧${i}`).join('\n'), '新'));
  assert.match(many, /有 30 行[\s\S]*原第1行「旧0」[\s\S]*另有 18 行/);
});

test('huge unrelated rewrites still return without throwing', () => {
  const a = Array.from({ length: 3000 }, (_, i) => `a${i}`).join('\n');
  const b = Array.from({ length: 3000 }, (_, i) => `b${i}`).join('\n');
  const summary = summarizeLineChanges(a, b);
  assert.equal(summary.removedLines, 3000);
  assert.ok(formatLineChanges(summary).length < 3000);
});
