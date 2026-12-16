import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileStructure } from '../src/mastra/services/file-structure.ts';

const clean = `第1集 开场
1-1 门口
△雨声。
1-1-互动 开门吗？
1-1-A：开门 → 1-2-A
1-1-B：不开 → 1-2-B
1-2-A 屋内
（结局：相见）
1-2-B 门外
（闭合）
本集结束
`;

test('a well-formed script returns its branch graph', () => {
  const result = fileStructure(clean);
  assert.ok(result.graph);
  assert.equal(result.graph.stats.scenes, 3);
  assert.equal(result.graph.stats.endings, 2);
  assert.equal('issues' in result, false);
});

test('text without scenes has no graph', () => {
  assert.deepEqual(fileStructure('只是一段普通的设定文字。\n'), { graph: null, reason: 'no-scenes' });
});

test('existing scene headings prefixed with 场 remain readable without rewriting the manuscript', () => {
  const source = '第53集\n场53-1 日 外 比武场 苏意\n△落雨。\n场53-2 夜 内 厢房 苏意\n△合门。\n本集结束\n';
  const result = fileStructure(source);
  assert.deepEqual(
    result.graph.nodes.map(node => node.id),
    ['53-1', '53-2'],
  );
  assert.equal(result.source, source);
  assert.match(source.slice(result.graph.nodes[0].sourceRange.start, result.graph.nodes[0].sourceRange.end), /^场53-1/);
});

test('scripts over the node limit are refused', () => {
  const big = Array.from({ length: 301 }, (_, i) => `1-${i + 1} 场景${i + 1}\n△内容。`).join('\n');
  assert.deepEqual(fileStructure(big), { graph: null, reason: 'too-large' });
});
