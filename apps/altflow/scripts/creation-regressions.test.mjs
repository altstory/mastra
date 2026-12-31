import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateToolInput } from '@mastra/core/tools';
import { creatorFileId } from '../src/mastra/creator-file-id.ts';
import { ConversationFiles } from '../src/mastra/services/conversation-files.ts';
import { fileStructure } from '../src/mastra/services/file-structure.ts';
import { createCreativeWorkTool } from '../src/mastra/tools/creative-work.ts';
import { createDeliverInteractiveScriptTool } from '../src/mastra/tools/deliver-interactive-script.ts';
import { createSaveProjectDocumentTool } from '../src/mastra/tools/save-project-document.ts';
import { setup } from './storage-fixture.mjs';
import { context, fixture as agentFixture } from './tool-fixture.mjs';

test('displayed documents read the saved manuscript instead of a separately generated summary', async t => {
  const fixture = await setup(t);
  const files = new ConversationFiles(fixture.store);
  await files.run({ owner: 'alice', root: 'document-preview' }, async () => {
    const markdown = '# 完整诊断\n\n## 两个方向\n\n正文保留每一个修改位置与原因。';
    const execution = {
      requestContext: context('alice'),
      agent: { agentId: 'creator-agent', threadId: 't', toolCallId: 'saved-preview' },
    };
    assert.ok(
      validateToolInput(
        createSaveProjectDocumentTool(files).inputSchema,
        { path: 'projects/雨夜/诊断.md', content: markdown },
        'save_project_document',
      ).error,
    );
    const save = await createSaveProjectDocumentTool(files).execute(
      { path: 'projects/雨夜/诊断.md', content: markdown, purpose: 'document' },
      execution,
    );
    const tool = createCreativeWorkTool(files);
    const work = { kind: 'document', title: '诊断', sections: [{ title: '摘要', content: '另一份摘要' }] };
    const invalid = validateToolInput(tool.inputSchema, { work }, tool.id);
    assert.ok(invalid.error);
    const fromFile = validateToolInput(
      tool.inputSchema,
      { work: { kind: 'document', title: '诊断' }, sourcePath: save.path },
      tool.id,
    );
    assert.equal(fromFile.error, undefined);
    assert.deepEqual(fromFile.data.work.sections, []);
    const nested = validateToolInput(
      tool.inputSchema,
      {
        work: { kind: 'document', title: '诊断', sourcePath: save.path, markdown: '不能用这份摘要代替原文' },
      },
      tool.id,
    );
    assert.equal(nested.error, undefined);
    const nestedResult = await tool.execute(nested.data, execution);
    assert.equal(nestedResult.work.markdown, markdown);
    assert.equal(nestedResult.work.sourcePath, save.path);
    assert.ok(
      validateToolInput(
        tool.inputSchema,
        {
          sourcePath: save.path,
          work: { kind: 'document', title: '诊断', sourcePath: '/projects/别处/不同.md' },
        },
        tool.id,
      ).error,
      'conflicting paths must not silently select a file',
    );

    assert.ok(validateToolInput(tool.inputSchema, { work, sourcePath: '/private/notes.md' }, tool.id).error);
    assert.ok(
      validateToolInput(
        tool.inputSchema,
        { work: { kind: 'excerpt', title: '节选', text: '内容' }, sourcePath: save.path },
        tool.id,
      ).error,
    );
    const result = await tool.execute({ work, sourcePath: save.path }, execution);
    assert.equal(result.work.markdown, markdown);
    assert.equal(result.work.sourcePath, save.path);
    assert.match(result.work.sourceDigest, /^[a-f0-9]{64}$/);
    assert.equal((await files.read('alice', save.path)).toString(), result.work.markdown);
  });
});

test('file purposes survive restart and a branch gets independent saved files without filename guessing', async t => {
  const fixture = await setup(t);
  const agent = await agentFixture(t);
  let files = new ConversationFiles(fixture.store, agent.storage);
  const manuscript = '第1集\n场1-1 日 外 门口 甲\n△甲停下。\n甲：等一下。\n本集结束\n';
  await files.run({ owner: 'alice', root: 'A' }, async () => {
    await files.write('alice', '/projects/p/新稿.md', Buffer.from(manuscript));
    await files.setPurpose('alice', '/projects/p/新稿.md', 'script');
    await files.write('alice', '/projects/p/含样例的报告.md', Buffer.from('诊断报告\n' + manuscript));
    await files.write('alice', '/projects/p/剧本体检.md', Buffer.from('诊断与改法'));
    await files.setPurpose('alice', '/projects/p/剧本体检.md', 'document');
    const listed = await files.listed('alice');
    assert.equal(listed.find(file => file.name === '新稿.md').purpose, 'script');
    assert.equal(listed.find(file => file.name === '含样例的报告.md').category, 'unclassified');
    assert.equal(listed.find(file => file.name === '剧本体检.md').category, 'documents');
  });
  files = new ConversationFiles(await fixture.reopen(), agent.storage);
  await files.copyForBranch('alice', 'A', 'B', new Set());
  await files.run({ owner: 'alice', root: 'B' }, async () => {
    assert.equal((await files.read('alice', '/projects/p/新稿.md')).toString(), manuscript);
    assert.equal((await files.listed('alice')).find(file => file.name === '剧本体检.md').purpose, 'document');
    await files.write('alice', '/projects/p/新稿.md', Buffer.from('B 的改稿'));
  });
  await files.run({ owner: 'alice', root: 'A' }, async () =>
    assert.equal((await files.read('alice', '/projects/p/新稿.md')).toString(), manuscript),
  );
  await files.copyForBranch('alice', 'B', 'C', new Set());
  await files.run({ owner: 'alice', root: 'C' }, async () => {
    assert.equal((await files.read('alice', '/projects/p/新稿.md')).toString(), 'B 的改稿');
    assert.equal((await files.listed('alice')).find(file => file.name === '新稿.md').purpose, 'script');
    await files.remove('alice', '/projects/p/新稿.md');
  });
  assert.equal(
    (await files.run({ owner: 'alice', root: 'B' }, () => files.read('alice', '/projects/p/新稿.md'))).toString(),
    'B 的改稿',
  );
  const used = (await fixture.store.summary('alice')).usedBytes;
  fixture.store.quota = used + Buffer.byteLength(manuscript);
  await assert.rejects(() => files.copyForBranch('alice', 'A', 'failed-copy', new Set()));
  assert.deepEqual(await files.run({ owner: 'alice', root: 'failed-copy' }, () => files.list('alice')), []);
  assert.deepEqual(await files.run({ owner: 'bob', root: 'B' }, () => files.list('bob')), []);
});

test('same-name documents saved in the same millisecond have distinct editable versions across conversations', async t => {
  const fixture = await setup(t);
  const files = new ConversationFiles(fixture.store);
  const now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const first = await files.run({ owner: 'alice', root: 'first' }, () =>
    files.write('alice', '/drafts/script.md', Buffer.from('first conversation')),
  );
  const second = await files.run({ owner: 'alice', root: 'second' }, () =>
    files.write('alice', '/drafts/script.md', Buffer.from('second conversation')),
  );
  const versionOf = file => file.editId ?? creatorFileId(file.path, file.updatedAt);
  assert.notEqual(versionOf(first), versionOf(second));
  for (const [root, file, text] of [
    ['first', first, 'first conversation'],
    ['second', second, 'second conversation'],
  ])
    await files.run({ owner: 'alice', root }, async () => {
      assert.equal((await files.resolveId('alice', versionOf(file))).id, file.id);
      assert.equal((await files.resolveId('alice', creatorFileId(file.path, file.updatedAt)))?.id, file.id);
      assert.equal((await files.read('alice', file.path)).toString(), text);
    });
});

test('rename advances the edit version even when consecutive writes run ahead of the clock', async t => {
  const fixture = await setup(t);
  const files = new ConversationFiles(fixture.store);
  const now = Date.now();
  t.mock.method(Date, 'now', () => now);
  await files.run({ owner: 'alice', root: 'rapid-rename' }, async () => {
    await files.write('alice', '/drafts/script.md', Buffer.from('one'));
    await files.write('alice', '/drafts/script.md', Buffer.from('two'));
    const previous = await files.write('alice', '/drafts/script.md', Buffer.from('three'));
    await files.move('alice', previous.path, '/drafts/renamed.md');
    const renamed = await files.info('alice', '/drafts/renamed.md');
    assert.ok(new Date(renamed.updatedAt) > new Date(previous.updatedAt));
    assert.notEqual(renamed.editId, previous.editId);
    assert.equal((await files.resolveId('alice', previous.editId)).id, renamed.id);
    await files.remove('alice', renamed.path);
    const replacement = await files.write('alice', renamed.path, Buffer.from('replacement'));
    assert.notEqual(replacement.editId, renamed.editId);
    assert.equal(await files.resolveId('alice', renamed.editId), undefined);
    assert.equal((await files.resolveId('alice', replacement.editId)).id, replacement.id);
  });
});

test('a saved document keeps its identity across updates and restart, but not deletion and recreation', async t => {
  const fixture = await setup(t);
  let files = new ConversationFiles(fixture.store);
  const scope = { owner: 'alice', root: 'creation-regression' };
  let original;
  await files.run(scope, async () => {
    original = await files.write('alice', '/drafts/script.md', Buffer.from('old'));
    assert.match(original.id, /^[a-f0-9]{64}$/);
    const updated = await files.write('alice', original.path, Buffer.from('new'));
    assert.equal(updated.id, original.id);
    const oldId = creatorFileId(original.path, original.updatedAt);
    assert.equal((await files.resolveId('alice', oldId)).id, original.id);
    await assert.rejects(
      files.write('alice', original.path, Buffer.from('stale'), {
        expectedMtime: new Date(original.updatedAt),
      }),
      error => error.status === 409,
    );
  });
  files = new ConversationFiles(await fixture.reopen());
  await files.run(scope, async () => {
    assert.equal((await files.resolveId('alice', original.id)).id, original.id);
    await files.move('alice', original.path, '/drafts/renamed.md');
    assert.equal((await files.resolveId('alice', original.id)).path, '/drafts/renamed.md');
    const renamed = await files.info('alice', '/drafts/renamed.md');
    assert.equal((await files.resolveId('alice', creatorFileId(renamed.path, renamed.updatedAt))).id, original.id);
    await files.remove('alice', '/drafts/renamed.md');
    await files.write('alice', '/drafts/renamed.md', Buffer.from('replacement'));
    assert.equal(await files.resolveId('alice', original.id), undefined);
  });
  await files.run({ owner: 'alice', root: 'another-conversation' }, async () => {
    assert.equal(await files.resolveId('alice', original.id), undefined);
  });
});

test('structure and excerpts refer to one exact CRLF manuscript including production branch headings', () => {
  const script = [
    '## **EP01 雨夜**',
    '**1-1 夜 内 门厅 甲、乙**',
    '△雨声。😀',
    '**【1-1 互动1】 开门吗？**',
    '**A. 开门**',
    '**B. 等待**',
    '**【1-1 互动1A】 开门**',
    '△甲开门。',
    '**【失败结局】**',
    '△门外无人。',
    '**【1-1 互动1B】 等待**',
    '△甲等候。',
    '**（1-1 互动1B 闭合）**',
    '**本集结束**',
    '## **EP02 清晨**',
    '**2-1 日 外 街道 甲**',
    '△甲出门。',
    '**本集结束**',
  ].join('\r\n');
  const result = fileStructure(script);
  assert.equal(result.source, script);
  const range = result.graph.nodes.find(n => n.id === '1-1-A').sourceRange;
  assert.match(script.slice(range.start, range.end), /互动1A/);
  const episode = result.episodes.find(e => e.episode === 2);
  assert.equal(script.slice(episode.start, episode.end), script.slice(script.indexOf('## **EP02')));
  assert.equal(result.validation.valid, false);
  assert.ok(result.validation.issues.some(issue => issue.rule === '孤立场景'));
});

test('a structurally invalid draft remains readable but cannot be reported as a delivered interactive script', async t => {
  const fixture = await setup(t);
  const files = new ConversationFiles(fixture.store);
  const script = [
    '## **EP01 雨夜**',
    '**1-1 夜 内 门厅 甲、乙**',
    '△雨声。',
    '**【1-1 互动1】 开门吗？**',
    '**A. 开门**',
    '**B. 等待**',
    '**【1-1 互动1A】 开门**',
    '△甲开门。',
    '**【失败结局】**',
    '△门外无人。',
    '**【1-1 互动1B】 等待**',
    '△甲等候。',
    '**（1-1 互动1B 闭合）**',
    '**本集结束**',
    '## **EP02 清晨**',
    '**2-1 日 外 街道 甲**',
    '△甲出门。',
    '**本集结束**',
  ].join('\n');
  await files.run({ owner: 'alice', root: 'validation' }, async () => {
    const options = { requestContext: context('alice'), agent: { agentId: 'creator' } };
    const draft = await createSaveProjectDocumentTool(files).execute(
      { path: 'projects/雨夜/互动剧本.md', content: script, purpose: 'script' },
      options,
    );
    assert.equal(draft.saved, true);
    assert.equal(draft.validation, undefined, 'saving a draft does not claim complete-script validation');
    assert.equal((await files.read('alice', draft.path)).toString(), script);
    const delivery = await createDeliverInteractiveScriptTool(files).execute(
      { path: draft.path, script: script + '\n△新结尾。' },
      options,
    );
    assert.equal(delivery.delivered, false);
    assert.ok(delivery.issues.length > 0);
    assert.equal((await files.read('alice', draft.path)).toString(), script);
  });
});

test('example episode and scene headings inside fenced code never become manuscript scenes', () => {
  const script = [
    '```markdown',
    '## **EP99 示例**',
    '**99-1 日 内 示例 甲**',
    '```',
    '## **EP01 正文**',
    '**1-1 日 内 房间 甲**',
    '△甲等候。',
    '**本集结束**',
  ].join('\n');
  const result = fileStructure(script);
  assert.deepEqual(
    result.episodes.map(e => e.episode),
    [1],
  );
  assert.ok(result.graph.nodes.every(n => n.episode === 1));
  assert.equal(result.source, script);
});
