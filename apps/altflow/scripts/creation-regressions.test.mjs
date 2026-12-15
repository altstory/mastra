import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setup } from './storage-fixture.mjs';
import { ConversationFiles } from '../src/mastra/services/conversation-files.ts';
import { creatorFileId } from '../src/mastra/creator-file-id.ts';
import { createSaveProjectDocumentTool } from '../src/mastra/tools/save-project-document.ts';
import { createDeliverInteractiveScriptTool } from '../src/mastra/tools/deliver-interactive-script.ts';
import { context } from './tool-fixture.mjs';
import { fileStructure } from '../src/mastra/services/file-structure.ts';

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
      { path: 'projects/雨夜/互动剧本.md', content: script },
      options,
    );
    assert.equal(draft.validation.valid, false);
    assert.ok(draft.validation.issues.some(issue => issue.rule === '孤立场景'));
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
