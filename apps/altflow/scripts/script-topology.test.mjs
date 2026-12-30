import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildBranchGraph } from '../src/mastra/tools/branch-graph.ts';
import { analyzeScriptGraph } from '../src/mastra/tools/script-graph.ts';
import { validateScriptFormat } from '../src/mastra/tools/validate-script-format.ts';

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
△林川举起灯，检查暗室的墙面。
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
      { path, script: productionLoop },
      { requestContext: context('alice'), agent: { agentId: 'creator-agent' } },
    );
    assert.equal(result.delivered, true);
    assert.equal(result.file.name, '00-script.md');
    assert.equal(result.graph.stats.pathCount, null);
    assert.equal((await files.read('alice', result.file.path)).toString(), productionLoop + '\n');
    const trap = productionLoop.replace('（跳转 → 1-2）', '（跳转 → 1-1）');
    const rejected = await tool.execute(
      { path, script: trap },
      { requestContext: context('alice'), agent: { agentId: 'creator-agent' } },
    );
    assert.equal(rejected.delivered, false);
    assert.ok(rejected.issues.some(issue => issue.rule === '无法结束'));
    assert.equal((await files.read('alice', result.file.path)).toString(), productionLoop + '\n');
  });
});

test('script delivery validates a draft by path and never replaces the saved script with an invalid draft', async t => {
  const { setup } = await import('./storage-fixture.mjs');
  const { ConversationFiles } = await import('../src/mastra/services/conversation-files.ts');
  const { createDeliverInteractiveScriptTool } = await import('../src/mastra/tools/deliver-interactive-script.ts');
  const { context } = await import('./tool-fixture.mjs');
  const { store } = await setup(t);
  const files = new ConversationFiles(store);
  const tool = createDeliverInteractiveScriptTool(files);
  const ctx = { requestContext: context('alice'), agent: { agentId: 'creator-agent' } };
  await files.run({ owner: 'alice', root: 'draft-script' }, async () => {
    const input = { path: '/projects/story/script.md', sourcePath: '/drafts/script.md' };
    await files.write('alice', input.sourcePath, Buffer.from(productionLoop));
    const result = await tool.execute(input, ctx);
    assert.equal(result.delivered, true);
    assert.equal((await files.read('alice', result.file.path)).toString(), productionLoop + '\n');
    await assert.rejects(() => files.read('alice', input.sourcePath), 'delivered draft is consumed');
    await files.write('alice', input.sourcePath, Buffer.from(productionLoop.replace('→ 1-2', '→ 1-99')));
    const invalid = await tool.execute(input, ctx);
    assert.equal(invalid.delivered, false);
    assert.equal((await files.read('alice', result.file.path)).toString(), productionLoop + '\n');
    assert.ok((await files.read('alice', input.sourcePath)).length, 'draft is kept when delivery fails');
    // Only drafts are consumed; a source outside /drafts/ and a failing delete must not matter.
    const elsewhere = { path: '/projects/story/other.md', sourcePath: '/notes/script.md' };
    await files.write('alice', elsewhere.sourcePath, Buffer.from(productionLoop));
    assert.equal((await tool.execute(elsewhere, ctx)).delivered, true);
    assert.ok((await files.read('alice', elsewhere.sourcePath)).length, 'non-draft source is never deleted');
    await files.write('alice', input.sourcePath, Buffer.from(productionLoop));
    const failing = createDeliverInteractiveScriptTool({
      snapshot: files.snapshot.bind(files),
      saveProjectDocument: files.saveProjectDocument.bind(files),
      remove: async () => {
        throw new Error('delete failed');
      },
    });
    assert.equal((await failing.execute(input, ctx)).delivered, true);
  });
});

const production = `## **EP01 门外的人**
**1\\-1 夜 内 门厅 林川、来客**
△林川把茶杯放在鞋柜上。
**【1\\-1 互动1】 怎么回应？**
**A\\. 隔门确认：问清来意。**
**B\\. 开门查看：先挂防盗链。**
**【1\\-1 互动1A】 隔门确认**
林川：你找谁？
△来客报出姓名，林川打开门。
**【谨慎】**
**【1\\-1 互动1B】 开门查看**
△林川挂上防盗链，把门拉开一掌宽，看清来客后摘下链子。
**（1\\-1 互动1A、互动1B 闭合）**
**1\\-2 夜 内 门厅 林川、来客**
△来客进门，收好湿伞。
**本集结束**`;

const productionLoop = production
  .replace('**【谨慎】**', '（跳转 → 1-2）')
  .replace(/\*\*（1\\-1 互动1A、互动1B 闭合）\*\*/, '（跳转 → 1-1）');

test('production Markdown keeps both option scenes before their shared continuation', () => {
  assert.deepEqual(validateScriptFormat(production).issues, []);
  const graph = buildBranchGraph(production);
  assert.deepEqual(
    graph.edges.map(e => [e.from, e.to]),
    [
      ['1-1', '1-1-A'],
      ['1-1', '1-1-B'],
      ['1-1-A', '1-2'],
      ['1-1-B', '1-2'],
    ],
  );
  assert.match(graph.nodes.find(n => n.id === '1-1-A').summary, /你找谁/);
  assert.match(graph.nodes.find(n => n.id === '1-1-B').summary, /防盗链/);
  assert.deepEqual(analyzeScriptGraph(production).issues, []);
});

test('production options cannot skip their branch bodies or refer to a different interaction', () => {
  const empty = production.replace('林川：你找谁？\n△来客报出姓名，林川打开门。', '【等待】');
  assert.ok(validateScriptFormat(empty).issues.some(i => i.rule === '分支正文' && i.lineNumber === 7));
  const missing = production.replace(/\*\*【1\\-1 互动1B】 开门查看\*\*\n△[^\n]*\n/, '');
  assert.ok(
    validateScriptFormat(missing).issues.some(i => i.message.includes('1-1-B') || i.message.includes('互动1B')),
  );
  const mismatched = production.replace('互动1B】', '互动2B】');
  assert.ok(validateScriptFormat(mismatched).issues.some(i => i.rule === '互动正文'));
  const duplicate = production.replace('互动1A、互动1B 闭合', '互动1A、互动1A 闭合');
  assert.ok(validateScriptFormat(duplicate).issues.some(i => i.rule === '互动正文'));
});

test('production branches may end separately while other routes converge', () => {
  const separate = production
    .replace('**【谨慎】**', '（结局：谢绝来客）')
    .replace('互动1A、互动1B 闭合', '互动1B 闭合');
  assert.deepEqual(validateScriptFormat(separate).issues, []);
  assert.deepEqual(
    buildBranchGraph(separate).edges.map(e => [e.from, e.to]),
    [
      ['1-1', '1-1-A'],
      ['1-1', '1-1-B'],
      ['1-1-B', '1-2'],
    ],
  );
  assert.deepEqual(analyzeScriptGraph(separate).issues, []);
});

test('delivery saves the original production Markdown and refuses to replace it with an empty branch', async t => {
  const { setup } = await import('./storage-fixture.mjs');
  const { ConversationFiles } = await import('../src/mastra/services/conversation-files.ts');
  const { createDeliverInteractiveScriptTool } = await import('../src/mastra/tools/deliver-interactive-script.ts');
  const { context } = await import('./tool-fixture.mjs');
  const { store } = await setup(t);
  const files = new ConversationFiles(store);
  const tool = createDeliverInteractiveScriptTool(files);
  await files.run({ owner: 'alice', root: 'production-script' }, async () => {
    const ctx = { requestContext: context('alice'), agent: { agentId: 'creator-agent' } };
    await files.write('alice', '/drafts/script.md', Buffer.from(production));
    const result = await tool.execute({ path: '/projects/story/剧本.md', sourcePath: '/drafts/script.md' }, ctx);
    assert.equal(result.delivered, true, JSON.stringify(result));
    assert.equal((await files.read('alice', result.file.path)).toString(), production + '\n');
    const rejected = await tool.execute(
      { path: result.file.path, script: production.replace('林川：你找谁？\n△来客报出姓名，林川打开门。', '') },
      ctx,
    );
    assert.equal(rejected.delivered, false);
    assert.ok(rejected.issues.some(i => i.rule === '分支正文'));
    assert.equal((await files.read('alice', result.file.path)).toString(), production + '\n');
  });
});

test('the writing skill and the model tool both provide a deliverable sample with performed branches', async () => {
  const { readFile } = await import('node:fs/promises');
  const { interactiveScriptFormat } = await import('../src/mastra/tools/deliver-interactive-script.ts');
  const sample = await readFile(
    new URL('../skills/interactive-script-writing/references/format-example.md', import.meta.url),
    'utf8',
  );
  for (const script of [sample, interactiveScriptFormat]) {
    assert.deepEqual(validateScriptFormat(script, { production: true }).issues, []);
    assert.deepEqual(
      analyzeScriptGraph(script).issues.filter(i => i.severity === 'error'),
      [],
    );
    assert.equal(buildBranchGraph(script).edges.length, 4);
  }
});

test('new deliveries reject the old arrow format while historical analysis remains available', async t => {
  const { setup } = await import('./storage-fixture.mjs');
  const { ConversationFiles } = await import('../src/mastra/services/conversation-files.ts');
  const { createDeliverInteractiveScriptTool } = await import('../src/mastra/tools/deliver-interactive-script.ts');
  const { context } = await import('./tool-fixture.mjs');
  const { store } = await setup(t);
  const files = new ConversationFiles(store);
  await files.run({ owner: 'alice', root: 'legacy-script' }, async () => {
    assert.equal(validateScriptFormat(hub).valid, true);
    const result = await createDeliverInteractiveScriptTool(files).execute(
      { path: '/projects/story/old.md', script: hub },
      { requestContext: context('alice'), agent: { agentId: 'creator-agent' } },
    );
    assert.equal(result.delivered, false);
    assert.ok(result.issues.some(i => i.rule === '交付格式'));
  });
});

test('sample-style failure endings keep their acted ending and never fall into the surviving branch', () => {
  const script = production
    .replace('**【谨慎】**', '**【失败结局】**\n△林川关上门，屋内的灯熄了。\n**【结局文字】**\n来客离去。')
    .replace('互动1B】 开门查看', '互动1B 开门查看】')
    .replace('互动1A、互动1B 闭合', '互动1B 闭合');
  assert.deepEqual(validateScriptFormat(script, { production: true }).issues, []);
  const graph = buildBranchGraph(script);
  assert.equal(graph.nodes.find(n => n.id === '1-1-A').kind, 'ending');
  assert.ok(!graph.edges.some(e => e.from === '1-1-A'));
  assert.ok(graph.edges.some(e => e.from === '1-1-B' && e.to === '1-2'));
});

test('the sample can end one choice and let its surviving choice continue to the next scene', () => {
  const script = production
    .replace('**【谨慎】**', '**【失败结局】**\n△林川把门关紧。')
    .replace(/\*\*（1\\-1 互动1A、互动1B 闭合）\*\*/, '');
  assert.deepEqual(validateScriptFormat(script, { production: true }).issues, []);
  assert.deepEqual(
    buildBranchGraph(script).edges.map(e => [e.from, e.to]),
    [
      ['1-1', '1-1-A'],
      ['1-1', '1-1-B'],
      ['1-1-B', '1-2'],
    ],
  );
});
