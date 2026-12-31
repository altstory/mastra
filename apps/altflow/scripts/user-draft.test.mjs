import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Agent } from '@mastra/core/agent';
import { Workspace } from '@mastra/core/workspace';
import { ConversationFiles } from '../src/mastra/services/conversation-files.ts';
import { editLengthProcessor } from '../src/mastra/services/edit-length.ts';
import { formatTextLength, measureText, textStats } from '../src/mastra/services/text-length.ts';
import { pastedDraft } from '../src/mastra/services/user-draft.ts';
import {
  createDeliverInteractiveScriptTool,
  interactiveScriptFormat,
} from '../src/mastra/tools/deliver-interactive-script.ts';
import { createSaveProjectDocumentTool } from '../src/mastra/tools/save-project-document.ts';
import { UserFilesystem } from '../src/mastra/user-filesystem.ts';
import { setup } from './storage-fixture.mjs';
import { context, fixture as agentFixture } from './tool-fixture.mjs';

const user = text => ({
  id: 'u' + Math.random(),
  role: 'user',
  createdAt: new Date(),
  content: { format: 2, parts: [{ type: 'text', text }] },
});
const signal = text => ({
  ...user(text),
  role: 'signal',
  content: { ...user(text).content, metadata: { signal: { type: 'user' } } },
});
const answer = (text, toolName = 'ask_user') => ({
  id: 'a',
  role: 'assistant',
  content: {
    format: 2,
    parts: [
      {
        type: 'tool-invocation',
        toolInvocation: { state: 'result', toolCallId: 'c', toolName, args: {}, result: { answer: text } },
      },
    ],
  },
});
const options = (...messages) => ({
  requestContext: context('alice'),
  agent: { agentId: 'creator-agent', threadId: 't', toolCallId: 'save', getMessages: () => messages },
});
const ep = (n, body) => `## **EP0${n} 第${n}夜**\n\n**${n}-1 夜 内 走廊 甲**\n${body}\n**本集结束**`;

async function workspace(t, action) {
  const fixture = await setup(t);
  const files = new ConversationFiles(fixture.store);
  await files.run({ owner: 'alice', root: 'pasted' }, () => action(files, createSaveProjectDocumentTool(files)));
}

test('draft reads finish in save order and a failed draft leaves later saves usable', async t => {
  const fixture = await setup(t);
  const files = new ConversationFiles(fixture.store);
  await files.run({ owner: 'alice', root: 'ordered-drafts' }, async () => {
    await files.write('alice', '/drafts/first.md', Buffer.from('第一份正文'));
    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    fixture.beforeRead(async () => {
      entered.resolve();
      await release.promise;
    });
    const save = createSaveProjectDocumentTool(files);
    const first = save.execute(
      { path: '/projects/验收/甲.md', sourcePath: '/drafts/first.md', purpose: 'document' },
      options(),
    );
    await entered.promise;
    const second = save.execute(
      { path: '/projects/验收/乙.md', content: '第二份正文', purpose: 'document' },
      options(),
    );
    release.resolve();
    const results = await Promise.all([first, second]);
    assert.deepEqual(
      results.map(file => file.name),
      ['00-甲.md', '01-乙.md'],
    );
    fixture.beforeRead(undefined);
    await assert.rejects(
      save.execute({ path: '/projects/验收/丙.md', sourcePath: '/drafts/missing.md', purpose: 'document' }, options()),
    );
    const next = await save.execute(
      { path: '/projects/验收/丁.md', content: '第四份正文', purpose: 'document' },
      options(),
    );
    assert.equal(next.name, '02-丁.md');
    assert.equal((await files.read('alice', results[0].path)).toString(), '第一份正文');
    assert.equal(
      (await files.list('alice')).some(file => file.path === '/drafts/first.md'),
      false,
    );
  });
});

test('a pasted manuscript is stored byte for byte in the original file, without the surrounding instructions', async t => {
  await workspace(t, async (files, save) => {
    const first = await save.execute(
      { path: 'projects/雨夜/正文.md', content: ep(1, '△灯灭了。\n甲：别动。\n△他像一尊雕像。'), purpose: 'script' },
      options(),
    );
    const mine = ep(1, '△灯灭了。\n甲：“别动”，听见没  有？');
    const result = await save.execute(
      { path: first.path, purpose: 'script', fromUser: { start: '## **EP01 第1夜**', end: '**本集结束**' } },
      options(user('这是我改过的：\n' + mine.replace(/\n/g, '\r\n') + '\n严格按这个来，润色第二场。')),
    );
    assert.equal(result.saved, true);
    assert.equal(result.path, first.path);
    assert.equal((await files.read('alice', first.path)).toString(), mine + '\n');
    assert.match(result.changes, /用户改稿相对上一版[\s\S]*不要加回[\s\S]*换个说法/);
    assert.match(result.changes, /他像一尊雕像/);
    assert.equal((await files.list('alice')).length, 1);
  });
});

test('pasting one episode never wipes the others; replace swaps only that episode', async t => {
  await workspace(t, async (files, save) => {
    const old = [ep(1, '△一。'), ep(2, '△二。'), ep(3, '△三。')].join('\n\n') + '\n';
    const first = await save.execute({ path: 'projects/雨夜/正文.md', content: old, purpose: 'script' }, options());
    const mine = ep(2, '△我改过的二。');
    const input = {
      path: first.path,
      purpose: 'script',
      fromUser: { start: '## **EP02 第2夜**', end: '**本集结束**' },
    };
    const blocked = await save.execute(input, options(user(mine)));
    assert.equal(blocked.saved, false);
    assert.match(blocked.reason, /EP1、EP3/);
    assert.equal((await files.read('alice', first.path)).toString(), old);

    const ambiguous = await save.execute(
      { ...input, replace: { start: '本集结束', end: '本集结束' } },
      options(user(mine)),
    );
    assert.equal(ambiguous.saved, false);
    assert.equal((await files.read('alice', first.path)).toString(), old);

    const swapped = await save.execute(
      { ...input, replace: { start: '## **EP02 第2夜**', end: '△二。\n**本集结束**' } },
      options(user(mine)),
    );
    assert.equal(swapped.saved, true);
    assert.equal((await files.read('alice', first.path)).toString(), old.replace('△二。', '△我改过的二。'));

    const confirmed = await save.execute({ ...input, allowRemovedSections: true }, options(user(mine)));
    assert.equal(confirmed.saved, true);
    assert.equal((await files.read('alice', first.path)).toString(), mine + '\n');
  });
});

test('only text the user wrote counts, newest first; model text and attachments do not', async t => {
  const range = { start: '开头这一句', end: '结尾这一句' };
  const body = n => `开头这一句\n第${n}版\n结尾这一句`;
  assert.equal(pastedDraft([user(body(1)), signal(body(2)), user('继续')], range).text, body(2));
  assert.equal(pastedDraft([user(body(1)), answer(body(3))], range).text, body(3));
  assert.throws(() => pastedDraft([answer(body(4), 'read_file')], range), /没有保存/);
  assert.throws(() => pastedDraft([user('<attachment>\n' + body(5))], range), /没有保存/);
  assert.equal(pastedDraft([user(body(6) + '\n' + body(6))], range).repeated, true);

  await workspace(t, async (files, save) => {
    const missing = await save.execute(
      { path: 'projects/雨夜/正文.md', purpose: 'script', fromUser: range },
      options(user('没有稿子')),
    );
    assert.equal(missing.saved, false);
    assert.deepEqual(await files.list('alice'), []);
    assert.equal(
      save.inputSchema.safeParse({ path: 'projects/雨夜/正文.md', purpose: 'script', content: 'x', fromUser: range })
        .success,
      false,
    );
    assert.equal(
      save.inputSchema.safeParse({ path: 'projects/雨夜/正文.md', purpose: 'script', content: 'x', replace: range })
        .success,
      false,
    );
  });
});

test('novel chapters are protected the same way', async t => {
  await workspace(t, async (_files, save) => {
    const first = await save.execute(
      { path: 'projects/雨夜/小说.md', content: '第一章 雨\n雨下了。\n第二章 门\n门开了。', purpose: 'script' },
      options(),
    );
    const result = await save.execute(
      { path: first.path, purpose: 'script', fromUser: { start: '第一章 雨', end: '雨停了。' } },
      options(user('第一章 雨\n雨停了。')),
    );
    assert.equal(result.saved, false);
    assert.match(result.reason, /第二章/);
  });
});

test('lengths are measured per episode and compared with the requested range', async t => {
  const length = measureText('# 剧名\n' + ep(1, '甲：好，走。') + '\n' + ep(2, '△门开。'));
  assert.deepEqual(
    length.episodes.map(item => item.label),
    ['EP01', 'EP02'],
  );
  assert.deepEqual(measureText('**甲**：好，\n 走。'), { all: 6, han: 3, episodes: [] });
  const text = formatTextLength(length, { min: 1000, per: 'episode', unit: 'all' });
  assert.match(text, new RegExp('EP01 .*比下限少 ' + (1000 - length.episodes[0].all)));
  assert.match(formatTextLength(measureText('一二三四'), { max: 3, per: 'episode', unit: 'han' }), /比上限多 1/);
  assert.match(
    formatTextLength(measureText('一二三四'), { min: 2, max: 5, per: 'whole', unit: 'all' }),
    /在要求范围内/,
  );

  await workspace(t, async files => {
    const tool = createDeliverInteractiveScriptTool(files);
    const result = await tool.execute(
      {
        path: 'projects/雨夜/互动剧本.md',
        script: interactiveScriptFormat,
        targetLength: { min: 9000, per: 'episode', unit: 'all' },
      },
      options(),
    );
    assert.equal(result.delivered, true);
    assert.match(tool.toModelOutput(result).value, /程序实测篇幅[\s\S]*EP01[\s\S]*比下限少[\s\S]*程序实测标点/);
    assert.doesNotMatch(result.punctuation, /可能有问题/);
  });
});

test('saved manuscripts carry punctuation facts, reports do not, and nothing blocks the save', async t => {
  await workspace(t, async (_files, save) => {
    const content = ep(1, '甲：走，。\n△他推开门（没有出声。');
    const script = await save.execute({ path: 'projects/雨夜/正文.md', content, purpose: 'script' }, options());
    assert.equal(script.saved, true);
    assert.match(script.punctuation, /「，。」[\s\S]*用户写的或改过的原样保留|没有配对[\s\S]*「，。」/);
    const report = await save.execute({ path: 'projects/雨夜/诊断.md', content, purpose: 'document' }, options());
    assert.equal(report.punctuation, undefined);
  });
});

for (const purpose of ['document', 'outline', 'script'])
  test(purpose + ' fragments are saved without claiming complete-episode validation', async t => {
    await workspace(t, async (files, save) => {
      const content = '1-1 岔路口\n△林夏带走地图，朋友留在岔路口。';
      const result = await save.execute({ path: 'projects/片段/材料.md', content, purpose }, options());
      assert.equal(result.saved, true);
      assert.equal(result.verified, true);
      assert.equal((await files.read('alice', result.path)).toString(), content);
      assert.equal(result.validation, undefined);
    });
  });

test('text passed in directly is counted like a saved file', () => {
  const text = '## **EP01 夜**\r\n\r\n**甲**：好，走。';
  const saved = measureText(text);
  assert.deepEqual(textStats(text), { characters: 27, nonWhitespace: saved.all, han: saved.han, paragraphs: 2 });
});

test('edit_file results carry the measured length of the saved file; failed edits and other files are untouched', async t => {
  const runtime = await agentFixture(t);
  await workspace(t, async (files, save) => {
    const first = await save.execute(
      { path: 'projects/雨夜/正文.md', content: ep(1, '△一。') + '\n\n' + ep(2, '△二。'), purpose: 'script' },
      options(),
    );
    await files.write('alice', 'projects/雨夜/data.json', Buffer.from('{"a":1}'));
    const edit = (path, old_string, new_string) => ({
      name: 'mastra_workspace_edit_file',
      args: { path, old_string, new_string },
    });
    runtime.responses.push(
      { calls: [edit(first.path, '△一。', '△灯灭了，又亮。')] },
      { calls: [edit(first.path, '没有这句', '甲')] },
      { calls: [edit('projects/雨夜/data.json', '1', '2')] },
      { text: '改好了。' },
    );
    const agent = new Agent({
      id: 'creator-agent',
      name: 'Creator',
      instructions: 'Use the requested tool.',
      model: runtime.model,
      workspace: new Workspace({ filesystem: new UserFilesystem(files, 'alice') }),
      inputProcessors: [editLengthProcessor(files)],
    });
    const result = await agent.generate('扩写第一集', { requestContext: context('alice'), maxSteps: 4 });
    const outputs = result.steps.flatMap(step => step.toolResults).map(item => item.payload.result);
    const text = (await files.read('alice', first.path)).toString();
    assert.match(text, /灯灭了，又亮/);
    assert.match(outputs[0], /^Replaced 1 occurrence/);
    assert.ok(outputs[0].includes(formatTextLength(measureText(text))));
    assert.match(outputs[0], /有 1 行原文被删掉或改写[\s\S]*「△一。」/);
    assert.equal(outputs.length, 3);
    assert.doesNotMatch(outputs[1], /实测/);
    assert.match(outputs[2], /^Replaced 1 occurrence/);
    assert.doesNotMatch(outputs[2], /实测/);
  });
});

test('lost original lines add up over the turn and clear once restored; a later save starts over', async t => {
  const runtime = await agentFixture(t);
  await workspace(t, async (files, save) => {
    const old = ep(1, '△一。\n甲：走。');
    const { path } = await save.execute({ path: 'projects/雨夜/正文.md', content: old, purpose: 'script' }, options());
    const edit = (old_string, new_string) => ({
      name: 'mastra_workspace_edit_file',
      args: { path, old_string, new_string },
    });
    const run = async (...calls) => {
      runtime.responses.push(...calls.map(call => ({ calls: [call].flat() })), { text: '好。' });
      const agent = new Agent({
        id: 'creator-agent',
        name: 'Creator',
        instructions: 'Use the requested tool.',
        model: runtime.model,
        workspace: new Workspace({ filesystem: new UserFilesystem(files, 'alice') }),
        tools: { save_project_document: save },
        inputProcessors: [editLengthProcessor(files)],
      });
      const result = await agent.generate('扩写', { requestContext: context('alice'), maxSteps: calls.length + 1 });
      return result.steps.flatMap(step => step.toolResults).map(item => item.payload.result);
    };
    const outputs = await run(
      edit('△一。', '△一盏灯。'),
      edit('甲：走。', '甲：快走。'),
      edit('△一盏灯。', '△一。\n△灯晃了晃。'),
      edit('甲：快走。', '甲：走。'),
      { name: 'save_project_document', args: { path, content: ep(1, '△新稿。\n甲：走。'), purpose: 'script' } },
      edit('甲：走。', '甲：走。\n△门关上。'),
    );
    assert.match(outputs[0], /有 1 行原文/);
    assert.match(outputs[1], /有 2 行原文[\s\S]*△一。[\s\S]*甲：走。/);
    assert.match(outputs[2], /有 1 行原文[\s\S]*甲：走。/);
    assert.match(outputs[3], /原有各行都还在/);
    assert.match(outputs[5], /原有各行都还在/);

    const typo = await run(
      edit('△新稿。', '△新稿，。'),
      edit('△门关上。', '△门关了。'),
      edit('△新稿，。', '△新稿。'),
      edit('△门关了。', '△门关上。'),
    );
    assert.match(typo[0], /标点连用「，。」/);
    assert.doesNotMatch(typo[3], /标点连用/);

    const next = await run(edit('△新稿。', '△改稿。'));
    assert.match(next[0], /有 1 行原文[\s\S]*△新稿。/);

    const together = await run([edit('△改稿。', '△甲。'), edit('△门关上。', '△乙。')]);
    assert.ok(together.some(output => /有 2 行原文/.test(output)));
  });
});

test('long runs of blank lines are measured quickly', () => {
  for (const blank of ['\n', '\r\n', '\u2028', ' ']) {
    const started = performance.now();
    assert.equal(measureText(`## 标题${blank.repeat(100_000)}完`).all, 3);
    assert.ok(performance.now() - started < 2000, `slow on ${JSON.stringify(blank)}`);
  }
});

test('a real agent run hands the tool the message the user actually sent', async t => {
  const runtime = await agentFixture(t);
  await workspace(t, async (files, save) => {
    const mine = ep(1, '甲：我自己改的，“一字”不动。');
    runtime.responses.push(
      {
        calls: [
          {
            name: 'save_project_document',
            args: {
              path: 'projects/雨夜/正文.md',
              purpose: 'script',
              fromUser: { start: '## **EP01 第1夜**', end: '**本集结束**' },
              targetLength: { min: 500, per: 'episode' },
            },
          },
        ],
      },
      { text: '已按你的稿子存好。' },
    );
    const agent = new Agent({
      id: 'creator-agent',
      name: 'Creator',
      instructions: 'Use the requested tool.',
      model: runtime.model,
      tools: { save_project_document: save },
    });
    await agent.generate('以这版为准：\n' + mine + '\n别改别的。', { requestContext: context('alice'), maxSteps: 3 });
    const [file] = await files.list('alice');
    assert.equal((await files.read('alice', file.path)).toString(), mine + '\n');
    assert.match(JSON.stringify(runtime.requests.at(-1).messages), /程序实测篇幅[\s\S]*比下限少/);
  });
});

test('a newer pasted revision with a different ending never silently restores the earlier draft', async t => {
  await workspace(t, async (files, save) => {
    const path = 'projects/雨夜/正文.md';
    const old = '走廊里没人。\n甲推开门。';
    const latest = '走廊里没人。\n甲转身离开。';
    const first = await save.execute({ path, content: '作者保留的现场稿', purpose: 'script' }, options());
    const result = await save.execute(
      { path: first.path, purpose: 'script', fromUser: { start: '走廊里没人。', end: '甲推开门。' } },
      options(user(old), signal(latest), user('按刚发的版本保存')),
    );
    assert.equal(result.saved, false);
    assert.equal((await files.read('alice', first.path)).toString(), '作者保留的现场稿');
  });
});

test('a failed readback keeps the source draft and reports the committed path for recovery', async t => {
  const f = await setup(t);
  const files = new ConversationFiles(f.store);
  await files.run({ owner: 'alice', root: 'verify' }, async () => {
    const sourcePath = '/drafts/正文.md';
    await files.write('alice', sourcePath, Buffer.from('原始稿件'));
    let reads = 0;
    f.beforeRead(key => {
      if (++reads === 2) f.objects.set(key, Buffer.from('存储内容不完整'));
    });
    const result = await createSaveProjectDocumentTool(files).execute(
      { path: 'projects/雨夜/正文.md', sourcePath, purpose: 'document' },
      options(),
    );
    assert.equal(result.verified, false);
    assert.equal(result.saved, true);
    assert.equal(result.path, '/projects/雨夜/00-正文.md');
    assert.equal((await files.read('alice', sourcePath)).toString(), '原始稿件');
  });
});

test('a newer draft created during project readback is not consumed with the previous version', async t => {
  const f = await setup(t);
  const files = new ConversationFiles(f.store);
  await files.run({ owner: 'alice', root: 'draft-race' }, async () => {
    const sourcePath = '/drafts/new.md';
    const draft = await files.write('alice', sourcePath, Buffer.from('第一版'));
    let reads = 0;
    f.beforeRead(async () => {
      if (++reads === 2) await f.store.write('alice', draft.storagePath, Buffer.from('第二版'));
    });
    const result = await createSaveProjectDocumentTool(files).execute(
      { path: 'projects/雨夜/原稿.md', sourcePath, purpose: 'document' },
      options(),
    );
    assert.equal(result.verified, true);
    assert.equal((await files.read('alice', result.path)).toString(), '第一版');
    assert.equal((await files.read('alice', sourcePath)).toString(), '第二版');
  });
});

for (const [body, start, end] of [
  ['## 第一场 门口\n甲：开门。\n**本场结束**', '第一场 门口', '本场结束'],
  ['**第一场 门口**\n甲：开门。\n__本场结束__', '第一场 门口', '本场结束'],
]) {
  test('saving a pasted manuscript keeps the Markdown around its boundary anchors: ' + body.slice(0, 3), async t => {
    await workspace(t, async (files, save) => {
      const result = await save.execute(
        { path: 'projects/门口/原稿.md', purpose: 'document', fromUser: { start, end } },
        options(signal('请原样保存下面这份稿。\n\n' + body + '\n\n不要补写。')),
      );
      assert.equal(result.saved, true);
      assert.equal((await files.read('alice', result.path)).toString(), body + '\n');
    });
  });
}

test('a heading anchor starting inside its Markdown prefix keeps the full original heading', async t => {
  await workspace(t, async (files, save) => {
    const body = '## 门口\n甲：等一下。\n乙：我不走。';
    const result = await save.execute(
      { path: 'projects/精确/原稿.md', purpose: 'script', fromUser: { start: '# 门口', end: '乙：我不走。' } },
      options(user('请保存原稿。\n\n' + body)),
    );
    assert.equal(result.saved, true);
    assert.equal((await files.read('alice', result.path)).toString(), body + '\n');
  });
});

test('an explicitly requested file without a final newline ends at the original final character', async t => {
  await workspace(t, async (files, save) => {
    const body = '## 门口\n甲：等一下。\n乙：我不走。';
    const result = await save.execute(
      {
        path: 'projects/精确/原稿.md',
        purpose: 'script',
        fromUser: { start: '## 门口', end: '乙：我不走。' },
        trailingNewline: false,
      },
      options(user('逐字保存，末尾不要换行。\n\n' + body)),
    );
    assert.equal(result.saved, true);
    assert.equal((await files.read('alice', result.path)).toString(), body);
    assert.equal(result.endsWithNewline, false);
  });
});
