import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Agent } from '@mastra/core/agent';
import { Mastra } from '@mastra/core/mastra';
import { LibSQLStore } from '@mastra/libsql';
import { HistoryMemory } from '../src/mastra/agents/history-memory.ts';
import { scriptReviewProcessor } from '../src/mastra/agents/script-review.ts';
import { ModelHubGateway } from '../src/mastra/modelhub-gateway.ts';
import { OfficeReader } from '../src/mastra/services/office.ts';
import { createDocumentTools } from '../src/mastra/tools/read-document.ts';
import { modelHubFixture } from './modelhub-fixture.mjs';
import { setup } from './storage-fixture.mjs';
import { context } from './tool-fixture.mjs';

const draft = '1-1 录音棚\n△高远把试音文件发给何青。\n1-2 演播厅\n△何青拿起话筒，向观众鞠躬。';
const review =
  '请审读下面的稿件，看看事实、人物知情和情节承接方面有没有问题。请根据原文给出判断和依据。这一轮只讨论，不改写、不保存文件。';
const clear = { findings: [], basis: ['高远把试音文件发给何青。', '何青拿起话筒，向观众鞠躬。'] };
async function fixture(t, respond, docs) {
  const hub = await modelHubFixture();
  t.after(hub.close);
  hub.state.onRequest = body => {
    const content = respond(body, hub.state.requests.length);
    hub.state.replyParts = [typeof content === 'string' ? content : JSON.stringify(content)];
  };
  const storage = new LibSQLStore({ id: 'review', url: ':memory:' });
  await storage.init();
  t.after(() => storage.close());
  const gateway = new ModelHubGateway({ apiKey: 'test', baseURL: hub.baseURL });
  const agent = new Agent({
    id: 'creator-agent',
    name: 'Creator',
    instructions: 'Assist the author.',
    model: 'altflow/deepseek-v4-pro',
    memory: new HistoryMemory({ storage }),
    tools: docs?.tools,
    inputProcessors: [...(docs ? [docs.processor] : []), scriptReviewProcessor(gateway)],
  });
  new Mastra({ agents: { creator: agent }, gateways: { altflow: gateway }, storage });
  return { agent, storage, hub, requests: hub.state.requests };
}
for (const mode of ['generate', 'stream'])
  test(mode + ' does not publish an invented receipt in the reply or history', async t => {
    const { agent, storage } = await fixture(t, body =>
      body.messages.some(m => m.content?.includes('findings')) ? clear : '未发现。何青确已收到文件。',
    );
    const r = await agent[mode](review + '\n\n' + draft, { memory: { thread: 'review', resource: 'author' } });
    if (mode === 'stream') await r.consumeStream();
    const reply = await r.text;
    assert.doesNotMatch(reply, /确已收到|findings/);
    assert.match(reply, /未发现/);
    assert.match(reply, /拿起话筒/);
    const history = await (await storage.getStore('memory')).listMessages({ threadId: 'review', perPage: false });
    assert.equal(
      history.messages
        .filter(m => m.role === 'assistant')
        .flatMap(m => m.content.parts)
        .filter(p => p.type === 'text')
        .map(p => p.text)
        .join(''),
      reply,
    );
  });

const first = '孟雨从未读过这份病历。';
const second = '她回忆起昨天在这份病历上读到的日期。';
const chart = '1-1 医务室\n△孟雨接过病历，放进布袋。\n1-2 次日\n△' + first + second;
const pair = { first, second };
const edit = { before: first, after: '孟雨昨天翻过病历。' };
const confirmed = {
  ...pair,
  decision: 'confirmed',
  reason: '从未阅读与昨天读过冲突。',
  counterEvidence: '',
  executable: true,
  resolves: true,
  preserves: true,
  noNewConflict: true,
};
const ask = review + '请给出修改建议。\n\n';
for (const ok of [true, false])
  test('an edit is offered only after the actual revised script resolves the contradiction: ' + ok, async t => {
    const { agent, requests } = await fixture(t, (_, n) =>
      n === 1
        ? { basis: [], findings: [{ kind: 'conflict', ...pair, edit }] }
        : { checks: [{ ...confirmed, resolves: ok }] },
    );
    const result = await agent.generate(ask + chart);
    assert.equal(requests.length, 2);
    const verify = JSON.parse(requests[1].body.messages.at(-1).content);
    assert.equal(verify.script, chart);
    assert.equal(verify.trial, chart.replace(first, edit.after));
    assert.match(result.text, /事实冲突/);
    assert.equal(result.text.includes(edit.after), ok);
    assert.equal(result.usage.inputTokens, 2);
  });
test('a fabricated alternative account cannot dismiss the original conflict', async t => {
  const first = '该文件一直未送达何青的账号。',
    second = '何青从这个账号下载了该文件。';
  const { agent } = await fixture(t, (_, n) =>
    n === 1
      ? { basis: [], findings: [{ kind: 'conflict', first, second }] }
      : { checks: [{ ...confirmed, first, second, decision: 'rejected', counterEvidence: '高远的账号' }] },
  );
  const result = await agent.generate(review + '\n1-1 录音棚\n△' + first + second);
  assert.doesNotMatch(result.text, /高远的账号|未发现/);
  assert.match(result.text, /一直未送达/);
});
test('missing or duplicated source text cannot yield an all-clear or become a proposed edit', async t => {
  const { agent, requests } = await fixture(t, () => ({
    basis: [first],
    findings: [{ ...pair, kind: 'conflict', edit }],
  }));
  for (const script of [chart + first, chart.replace(first, '她没有看过病历。')]) {
    const { text } = await agent.generate(ask + script);
    assert.match(text, /未能完成核实/);
    assert.doesNotMatch(text, /未发现|昨天翻过/);
  }
  assert.equal(requests.length, 4);
});
test('a merge is attributed to the next scene, and editing its destination is blocked', async t => {
  const first = 'B 路线没有签字。',
    second = '两条路线都签过。';
  const script = '1-1 码头\n' + first + '\n（合流 → 1-2）\n合流 1-2 次晨\n△' + second;
  const { agent, requests } = await fixture(t, (_, n) =>
    n === 1
      ? {
          basis: [],
          findings: [
            {
              kind: 'conflict',
              first,
              second,
              edit: { before: first + '\n（合流 → 1-2）', after: 'B 线签字。\n（合流 → 1-3）' },
            },
          ],
        }
      : { checks: [{ ...confirmed, first, second, reason: 'B 线签字状态矛盾。' }] },
  );
  const result = await agent.generate(ask + script);
  assert.match(result.text, /1-2 · 第5行/);
  assert.doesNotMatch(result.text, /1-3|建议把/);
  assert.equal(JSON.parse(requests[1].body.messages.at(-1).content).trial, undefined);
});
test('writing, multi-task and follow-up requests still use the creator with the conversation context', async t => {
  const { agent } = await fixture(t, b => (b.response_format ? 'wrong route' : '保留作者安排。'));
  for (const prompt of [
    '检查前后矛盾，直接改好并保存。',
    '检查逻辑后续写下一场。',
    '分析剧情逻辑和节奏。',
    '审读台词的逻辑，给出创作方向。',
    '只续写这场戏。',
    '不要检查矛盾，帮我改稿。',
  ]) {
    const { text } = await agent.generate(prompt + '\n' + draft);
    assert.equal(text, '保留作者安排。', prompt);
  }
});
for (const changed of [false, true])
  test('only same-version complete document pages are reviewed together (changed=' + changed + ')', async t => {
    const { store } = await setup(t);
    const path = '/uploads/draft.md';
    await store.write('alice', path, Buffer.from(draft));
    const docs = createDocumentTools(new OfficeReader(store));
    const { agent, hub, requests } = await fixture(t, body => (body.response_format ? clear : '需要重新读稿。'), docs);
    let page = 0;
    hub.state.nextToolCall = () =>
      ++page <= 2
        ? { name: 'read_document', id: 'read-' + page, args: { path, offset: page === 1 ? 1 : 3, limit: 2 } }
        : undefined;
    const callback = hub.state.onRequest;
    hub.state.onRequest = async body => {
      if (changed && page === 1) await store.write('alice', path, Buffer.from(draft.replace('高远', '陈印')));
      return callback(body);
    };
    const result = await agent.generate('请审读附件剧本的情节承接和事实矛盾。', {
      requestContext: context('alice'),
      memory: { resource: 'altflow:alice', thread: 'doc' },
      maxSteps: 4,
    });
    if (changed) assert.equal(result.text, '需要重新读稿。');
    else {
      assert.match(result.text, /未发现/);
      assert.equal(JSON.parse(requests.at(-1).body.messages.at(-1).content).script, draft);
    }
  });
test('only ambiguity that affects a subsequent result is presented', async t => {
  const first = '他刷卡进门。',
    second = '只有刷卡者能获救。';
  const { agent } = await fixture(t, (_, n) =>
    n === 1
      ? {
          basis: [],
          findings: [
            { kind: 'ambiguity', first: '两人在不同的站台等到天亮。', second: '三人围坐。' },
            { kind: 'ambiguity', first, second },
          ],
        }
      : { checks: [{ ...confirmed, first, second, reason: '刷卡人决定获救结果。' }] },
  );
  const result = await agent.generate(
    review + '\n1-1 站台\n△三人围坐。' + first + second + '两人在不同的站台等到天亮。',
  );
  assert.match(result.text, /指代歧义/);
  assert.doesNotMatch(result.text, /站台等到天亮/);
});

test('an empty assessment gets one fresh reading, not an all-clear', async t => {
  const { agent } = await fixture(t, (_, n) => (n === 1 ? { basis: [], findings: [] } : clear));
  const result = await agent.generate(review + '\n' + draft);
  assert.match(result.text, /拿起话筒/);
  assert.equal(result.usage.inputTokens, 2);
});
test('a combined trial is withheld if one route still needs an unavailable prop', async t => {
  const other = { first: '老梁烧掉了协议。', second: '老梁出示了完好的协议。' };
  const extra = { before: other.second, after: '老梁出示了协议。' };
  const script = chart + '\n' + other.first + other.second;
  const { agent, requests } = await fixture(t, (_, n) =>
    n === 1
      ? {
          basis: [],
          findings: [
            { kind: 'conflict', ...pair, edit },
            { kind: 'conflict', ...other, edit: extra },
          ],
        }
      : { checks: [confirmed, { ...confirmed, ...other, reason: '协议已被销毁。', executable: false }] },
  );
  const result = await agent.generate(ask + script);
  assert.equal(requests.length, 2);
  assert.equal(
    JSON.parse(requests[1].body.messages.at(-1).content).trial,
    script.replace(first, edit.after).replace(extra.before, extra.after),
  );
  assert.match(result.text, /协议已被销毁/);
  assert.doesNotMatch(result.text, /建议把|老梁出示了协议|孟雨昨天翻过/);
});
test('missing actor in a consequence rule is independently checked even when omitted by the first reader', async t => {
  const first = '△甲和乙进入升降梯。她按下红键。',
    second = '△按键者可以离开，另一人留在梯内。';
  const { agent } = await fixture(t, (_, n) =>
    n === 1
      ? { basis: [second], findings: [] }
      : { checks: [{ ...confirmed, first, second, reason: '谁按键决定了谁能离开。' }] },
  );
  const { text } = await agent.generate(review + '\n1-1 楼道\n' + first + '\n' + second);
  assert.match(text, /指代歧义/);
  assert.doesNotMatch(text, /未发现/);
});

test('a single verdict binds to the original evidence without retyping the quotes', async t => {
  const { agent } = await fixture(t, (_, n) =>
    n === 1
      ? { basis: [], findings: [{ kind: 'conflict', ...pair }] }
      : { checks: [{ decision: 'confirmed', reason: '读过与从未读过不能并存。' }] },
  );
  const result = await agent.generate(review + '\n' + chart);
  assert.match(result.text, /事实冲突/);
  assert.ok(result.text.includes(first) && result.text.includes(second));
});

test('a redundant re-quotation cannot change the attributed source of the single check', async t => {
  const { agent } = await fixture(t, (_, n) =>
    n === 1
      ? { basis: [], findings: [{ kind: 'conflict', ...pair }] }
      : { checks: [{ ...confirmed, first: '△' + first }] },
  );
  const result = await agent.generate(review + '\n' + chart);
  assert.match(result.text, /事实冲突/);
  assert.ok(result.text.includes('「' + first + '」'));
});
