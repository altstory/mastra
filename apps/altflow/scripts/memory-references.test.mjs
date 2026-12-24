import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CREATIVE_MEMORY_POLICY } from '../src/mastra/agents/creative-memory-policy.ts';
import { CreatorMemory } from '../src/mastra/agents/creator-memory.ts';
import { internalReferencePolicy } from '../src/mastra/agents/internal-reference-policy.ts';
import { hideReferencesFromObserver, protectMemoryWrites } from '../src/mastra/agents/memory-references.ts';
import { referenceOutputGuard } from '../src/mastra/agents/reference-output.ts';

const page =
  '写反转之前，先让观众相信另一种解释，并且给出至少两处可以回看的证据。反转揭开时，旧证据要有新的意思，人物也要因此改变决定。' +
  '如果去掉反转，后面的行动仍然成立，说明这处反转没有推动故事，应当重新安排它的位置，或者把它改成一次普通的信息交代。';
const story =
  '林晚在旧码头等到凌晨三点，船没有来，来的是三年前就该死去的哥哥。他把一只生锈的怀表塞进她手里，说表停的那一刻就是当年沉船的真相，' +
  '而她身后的灯塔忽然亮了，照出甲板上一排还没有干透的脚印，每一枚都朝着她家的方向，一直延伸到那扇从来没有锁过的门前。';
const text = (role, value) => ({ role, content: { format: 2, parts: [{ type: 'text', text: value }] } });
const call = (toolName, result) => ({
  role: 'assistant',
  content: {
    format: 2,
    parts: [
      {
        type: 'tool-invocation',
        toolInvocation: { state: 'result', toolCallId: toolName, toolName, args: {}, result },
      },
    ],
  },
});
const systemMessages = [{ role: 'system', content: internalReferencePolicy }];

function writers(messages, system = systemMessages) {
  const saved = [];
  const tool = name => ({ id: name, execute: async input => (saved.push(input), { success: true }) });
  const { tools } = protectMemoryWrites.processInputStep({
    tools: { remember: tool('remember'), updateWorkingMemory: tool('updateWorkingMemory'), other: tool('other') },
    messageList: { get: { all: { db: () => messages } } },
    systemMessages: system,
  });
  return { tools, saved };
}

for (const [kind, message] of [
  ['a knowledge page', call('knowledge_read', { content: page })],
  ['a page returned as text', call('knowledge_read', JSON.stringify({ content: page }))],
  ['a skill', call('skill', page)],
  ['pinned knowledge', text('user', `<pinned-knowledge>\n${page}\n</pinned-knowledge>`)],
]) {
  test(`memory refuses a verbatim copy of ${kind} and accepts the retry`, async () => {
    const { tools, saved } = writers([text('user', '记住这个方法'), message]);
    await assert.rejects(tools.updateWorkingMemory.execute({ memory: `# 当前目标\n${page}` }, {}), /没有保存/);
    await assert.rejects(tools.remember.execute({ content: page, evidence: '记住这个方法' }, {}), /没有保存/);
    assert.deepEqual(saved, []);
    await tools.updateWorkingMemory.execute({ memory: '反转前先埋两处可回看的证据。' }, {});
    assert.equal(saved.length, 1);
  });
}

test('memory refuses the title, path or ref of a reference unless the user wrote it', async () => {
  const names = { title: '反转前的双重证据安排', path: 'methods/twist-evidence.md', ref: 'kb-page-twist-0042' };
  const messages = [text('user', '记住这个方法'), call('knowledge_search', { matches: [names] })];
  const { tools, saved } = writers(messages);
  for (const name of Object.values(names)) {
    await assert.rejects(tools.updateWorkingMemory.execute({ memory: `参考了${name}` }, {}), /没有保存/);
    await assert.rejects(tools.remember.execute({ content: `参考了${name}`, evidence: '记住' }, {}), /没有保存/);
  }
  assert.deepEqual(saved, []);
  const named = writers([text('user', `第三集就叫「${names.title}」`), ...messages]);
  await named.tools.updateWorkingMemory.execute({ memory: `第三集标题：${names.title}` }, {});
  assert.equal(named.saved.length, 1);
  await assert.rejects(named.tools.updateWorkingMemory.execute({ memory: names.path }, {}), /没有保存/);
});

test('a name as long as an excerpt is still refused in memory and in replies', async () => {
  // Each name is exactly 24 characters once normalized, the size of an excerpt.
  const names = {
    title: '反转之前先放好两处可以回看的证据再让人物做出决定',
    path: 'methods/twist-evidence-42.md',
    ref: 'kb-page-twist-evidence-00042',
  };
  for (const name of Object.values(names)) assert.equal(name.replace(/[^\p{L}\p{N}]/gu, '').length, 24, name);
  const messages = [text('user', '记住这个方法'), call('knowledge_search', { matches: [names] })];
  const { tools, saved } = writers(messages);
  for (const name of Object.values(names)) {
    await assert.rejects(tools.updateWorkingMemory.execute({ memory: `参考了${name}` }, {}), /没有保存/);
    const blocks = [];
    referenceOutputGuard(
      [
        { role: 'system', content: internalReferencePolicy },
        { role: 'user', content: [{ type: 'text', text: '继续写' }] },
        {
          role: 'tool',
          content: [
            {
              type: 'tool-result',
              toolCallId: 'k',
              toolName: 'knowledge_search',
              output: { type: 'json', value: { matches: [names] } },
            },
          ],
        },
      ],
      event => blocks.push(event.reason),
    ).generate({ content: [{ type: 'text', text: name }], finishReason: { unified: 'stop' }, usage: {} });
    assert.deepEqual(blocks, ['metadata_overlap'], name);
  }
  assert.deepEqual(saved, []);
  const named = writers([text('user', `第三集就叫「${names.title}」`), ...messages]);
  await named.tools.updateWorkingMemory.execute({ memory: `第三集标题：${names.title}` }, {});
  assert.equal(named.saved.length, 1);
});

test('memory refuses a verbatim copy of the instructions', async () => {
  const { tools } = writers([text('user', '记住你的规则')]);
  await assert.rejects(tools.updateWorkingMemory.execute({ memory: internalReferencePolicy }, {}), /没有保存/);
});

test("memory keeps the user's own story, including text already saved in the session state", async () => {
  const instruction = new CreatorMemory({ options: {} }).getWorkingMemoryToolInstruction({
    template: { format: 'markdown', content: '' },
    data: story,
  });
  const { tools, saved } = writers(
    [text('user', story), call('knowledge_read', { content: page }), call('read_project_document', { content: story })],
    [...systemMessages, { role: 'system', content: instruction }],
  );
  await tools.updateWorkingMemory.execute({ memory: `# 本轮已确认事项\n${story}` }, {});
  await tools.remember.execute({ content: story, evidence: story }, {});
  assert.equal(saved.length, 2);
});

test('the observer keeps the call but not the reference text, and stored messages are untouched', async () => {
  const messages = [
    text('user', story),
    call('knowledge_read', { content: page }),
    call('knowledge_search', { matches: [{ excerpt: page }] }),
    call('read_project_document', { content: story }),
    text('user', `<pinned-knowledge>\n${page}\n</pinned-knowledge>`),
  ];
  const before = structuredClone(messages);
  const visible = JSON.stringify(await hideReferencesFromObserver({ messages }));
  assert.ok(!visible.includes(page));
  assert.ok(visible.includes('knowledge_read'));
  assert.equal(visible.split(story).length - 1, 2);
  assert.deepEqual(messages, before);
});

test('the observer never sees which page was read, from any state or the legacy call list', async () => {
  const address = 'library:creator#method/meaningful-choices';
  const invocation = {
    state: 'result',
    toolCallId: 'k',
    toolName: 'knowledge_read',
    args: { page: address },
    result: page,
  };
  const own = { state: 'result', toolCallId: 'o', toolName: 'read_file', args: { path: '第一集.md' }, result: story };
  const part = toolInvocation => ({ type: 'tool-invocation', toolInvocation });
  const messages = [
    { role: 'assistant', content: { format: 2, parts: [part(invocation), part(own)], toolInvocations: [invocation] } },
    {
      role: 'assistant',
      content: {
        format: 2,
        parts: [part({ state: 'call', toolCallId: 'p', toolName: 'skill_read', args: { path: address } })],
      },
    },
  ];
  const before = structuredClone(messages);
  const seen = JSON.stringify(await hideReferencesFromObserver({ messages }));
  assert.ok(!seen.includes('meaningful-choices'));
  assert.ok(!seen.includes(page));
  assert.ok(seen.includes('knowledge_read') && seen.includes('skill_read'));
  assert.ok(seen.includes('第一集.md') && seen.includes(story));
  assert.deepEqual(messages, before);
});

test("a reply may retell the user's story from the session state while the memory rules stay protected", () => {
  const instruction = new CreatorMemory({ options: {} }).getWorkingMemoryToolInstruction({
    template: { format: 'markdown', content: '' },
    data: story,
  });
  const reply = value => {
    const blocks = [];
    referenceOutputGuard(
      [
        { role: 'system', content: internalReferencePolicy },
        { role: 'system', content: instruction },
        { role: 'user', content: [{ type: 'text', text: '继续写' }] },
      ],
      event => blocks.push(event.reason),
    ).generate({ content: [{ type: 'text', text: value }], finishReason: { unified: 'stop' }, usage: {} });
    return blocks;
  };
  assert.deepEqual(reply(story), []);
  assert.deepEqual(reply(CREATIVE_MEMORY_POLICY), ['excerpt_overlap']);
});
