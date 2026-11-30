import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateScriptFormat } from '../src/mastra/tools/validate-script-format.ts';
import { analyzeScriptGraph } from '../src/mastra/tools/script-graph.ts';
import { buildBranchGraph } from '../src/mastra/tools/branch-graph.ts';

const hub = `第1集 调查
1-1 大厅
1-1-互动 去哪里？
1-1-A：调查书房 → 1-2-A
1-1-B：离开 → 1-3
1-2-A 书房
1-2-A-互动 下一步？
1-2-A-A：回大厅 → 1-1
1-2-A-B：进入暗室 → 1-2-B
1-2-B 暗室
（跳转 → 1-1）
1-3 门外
（结局：离开古宅）
本集结束`;

test('hub, nested choices and back edges survive validation and graph delivery', () => {
  assert.deepEqual(validateScriptFormat(hub).issues, []);
  const graph = buildBranchGraph(hub);
  assert.deepEqual(
    graph.edges.map(e => [e.from, e.to]),
    [
      ['1-1', '1-2-A'],
      ['1-1', '1-3'],
      ['1-2-A', '1-1'],
      ['1-2-A', '1-2-B'],
      ['1-2-B', '1-1'],
    ],
  );
  assert.equal(graph.stats.pathCount, null);
  assert.equal(graph.stats.maxPathScenes, null);
  assert.equal(graph.stats.minPathScenes, 2);
  assert.deepEqual(analyzeScriptGraph(hub).issues, []);
});

test('tree branches may branch again and terminate without a mandatory merge', () => {
  const tree = hub.replace('回大厅 → 1-1', '到门外 → 1-3').replace('（跳转 → 1-1）', '（结局：找到证据）');
  assert.deepEqual(validateScriptFormat(tree).issues, []);
  assert.equal(analyzeScriptGraph(tree).stats.pathCount, 3);
  assert.equal(analyzeScriptGraph(tree).stats.endings, 2);
});

test('a reachable loop without an exit is rejected even if another branch has an ending', () => {
  const trap = hub.replace('回大厅 → 1-1', '继续搜查 → 1-2-B').replace('（跳转 → 1-1）', '（跳转 → 1-2-A）');
  assert.ok(analyzeScriptGraph(trap).issues.some(i => i.severity === 'error' && i.rule === '无法结束'));
});

test('conflicting exits and missing jump targets cannot silently change the story', () => {
  assert.equal(validateScriptFormat(hub.replace('（跳转 → 1-1）', '（跳转 → 1-9）')).valid, false);
  assert.equal(validateScriptFormat(hub.replace('1-2-A 书房', '（跳转 → 1-3）\n1-2-A 书房')).valid, false);
});

test('delivery persists an exit-bearing loop and refuses a trapped loop without writing', async t => {
  const { setup } = await import('./storage-fixture.mjs');
  const { ConversationFiles } = await import('../src/mastra/services/conversation-files.ts');
  const { createDeliverInteractiveScriptTool } = await import('../src/mastra/tools/deliver-interactive-script.ts');
  const { context } = await import('./tool-fixture.mjs');
  const { store } = await setup(t);
  const files = new ConversationFiles(store);
  const tool = createDeliverInteractiveScriptTool(files);
  await files.run({ owner: 'alice', root: 'topology' }, async () => {
    const path = '/projects/investigation/script.md';
    const result = await tool.execute(
      { path, script: hub },
      { requestContext: context('alice'), agent: { agentId: 'creator-agent' } },
    );
    assert.equal(result.delivered, true);
    assert.equal(result.graph.stats.pathCount, null);
    assert.equal((await files.read('alice', path)).toString(), hub + '\n');
    const trap = hub.replace('回大厅 → 1-1', '继续搜查 → 1-2-B').replace('（跳转 → 1-1）', '（跳转 → 1-2-A）');
    const rejected = await tool.execute(
      { path, script: trap },
      { requestContext: context('alice'), agent: { agentId: 'creator-agent' } },
    );
    assert.equal(rejected.delivered, false);
    assert.ok(rejected.issues.some(issue => issue.rule === '无法结束'));
    assert.equal((await files.read('alice', path)).toString(), hub + '\n');
  });
});
