import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Agent, createSignal } from '@mastra/core/agent';
import { Mastra } from '@mastra/core/mastra';
import { TracingEventType } from '@mastra/core/observability';
import { LibSQLStore } from '@mastra/libsql';
import { Observability } from '@mastra/observability';
import { creatorFilePolicy, creatorWorkflowPolicy } from '../src/mastra/agents/creator-workflow.ts';
import { HistoryMemory } from '../src/mastra/agents/history-memory.ts';
import { scriptReviewProcessor } from '../src/mastra/agents/script-review.ts';
import { ModelHubGateway } from '../src/mastra/modelhub-gateway.ts';
import { OfficeReader } from '../src/mastra/services/office.ts';
import { createDocumentTools } from '../src/mastra/tools/read-document.ts';
import { suggestRepliesTool } from '../src/mastra/tools/suggest-replies.ts';
import { modelHubFixture } from './modelhub-fixture.mjs';
import { setup } from './storage-fixture.mjs';
import { context } from './tool-fixture.mjs';

const draft = '1-1 录音棚\n△高远把试音文件发给何青。\n1-2 演播厅\n△何青拿起话筒，向观众鞠躬。';
const review =
  '请审读下面的稿件，看看事实、人物知情和情节承接方面有没有问题。请根据原文给出判断和依据。这一轮只讨论，不改写、不保存文件。';
const clear = { findings: [], basis: ['高远把试音文件发给何青。', '何青拿起话筒，向观众鞠躬。'] };
async function fixture(t, respond, docs, continuationRespond, spans) {
  const hub = await modelHubFixture();
  t.after(hub.close);
  hub.state.onRequest = body => {
    const payload = body.response_format && JSON.parse(body.messages.at(-1).content);
    const content = payload?.continuation
      ? (continuationRespond?.(payload, body) ?? { acceptable: true, supported: true, issues: [] })
      : respond(body, hub.state.requests.length);
    hub.state.replyParts = [typeof content === 'string' ? content : JSON.stringify(content)];
  };
  const storage = new LibSQLStore({ id: 'review', url: ':memory:' });
  await storage.init();
  t.after(() => storage.close());
  const gateway = new ModelHubGateway({ apiKey: 'test', baseURL: hub.baseURL });
  const agent = new Agent({
    id: 'creator-agent',
    name: 'Creator',
    instructions: docs?.instructions ?? 'Assist the author.',
    model: 'altflow/deepseek-v4-pro',
    memory: new HistoryMemory({ storage }),
    tools: docs?.tools,
    inputProcessors: [...(docs ? [docs.processor] : []), scriptReviewProcessor(gateway)],
  });
  const observability =
    spans &&
    new Observability({
      configs: {
        default: {
          serviceName: 'script-review-test',
          exporters: [
            {
              name: 'capture',
              exportTracingEvent: async event => {
                if (event.type === TracingEventType.SPAN_ENDED) spans.push(event.exportedSpan);
              },
              flush: async () => {},
              shutdown: async () => {},
            },
          ],
        },
      },
    });
  new Mastra({ agents: { creator: agent }, gateways: { altflow: gateway }, storage, observability });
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
  prerequisites: [second],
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
    if (prompt.includes('后续写')) assert.match(text, /未能完成核实。\s+保留作者安排。$/);
    else assert.equal(text, '保留作者安排。', prompt);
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
test('a safe subset is rechecked alone if another route still needs an unavailable prop', async t => {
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
  assert.equal(requests.length, 3);
  assert.equal(
    JSON.parse(requests[1].body.messages.at(-1).content).trial,
    script.replace(first, edit.after).replace(extra.before, extra.after),
  );
  assert.match(result.text, /协议已被销毁/);
  assert.equal(JSON.parse(requests[2].body.messages.at(-1).content).trial, script.replace(first, edit.after));
  assert.match(result.text, /孟雨昨天翻过/);
  assert.doesNotMatch(result.text, /老梁出示了协议/);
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

test('a misplaced edit is verified and can be shown, but never bypasses the verifier', async t => {
  const { agent, requests } = await fixture(t, (_, n) =>
    n === 1 ? { basis: [], findings: [{ kind: 'conflict', ...pair, ...edit }] } : { checks: [confirmed] },
  );
  const result = await agent.generate(ask + chart);
  assert.equal(JSON.parse(requests[1].body.messages.at(-1).content).trial, chart.replace(first, edit.after));
  assert.ok(result.text.includes(edit.after));
});
test('a failed proposal is replaced once, checked against the unchanged source and only then published', async t => {
  const bad = { before: first, after: '孟雨从未打开过病历。' };
  const { agent, requests } = await fixture(
    t,
    (_, n) =>
      [
        { basis: [], findings: [{ kind: 'conflict', ...pair, edit: bad }] },
        { checks: [{ ...confirmed, resolves: false }], replacement: edit },
        { checks: [confirmed] },
      ][n - 1],
  );
  const result = await agent.generate(ask + chart);
  assert.ok(result.text.includes(edit.after));
  assert.ok(!result.text.includes(bad.after));
  const retry = JSON.parse(requests[2].body.messages.at(-1).content);
  assert.equal(retry.trial, chart.replace(first, edit.after));
  assert.equal(result.usage.inputTokens, 3);
});
for (const mode of ['generate', 'stream'])
  test(mode + ' shows the verified review once before the continuation', async t => {
    const { agent, requests } = await fixture(t, (b, n) =>
      b.response_format
        ? n === 1
          ? { basis: [], findings: [{ kind: 'conflict', ...pair }] }
          : { checks: [confirmed] }
        : '续写的下一场',
    );
    const result = await agent[mode]('先检查知情逻辑，再续写下一场。\n' + chart);
    if (mode === 'stream') await result.consumeStream();
    const text = await result.text;
    assert.equal(text.split(confirmed.reason).length, 2);
    assert.match(text, /^\*\*事实冲突[\s\S]*第4行[\s\S]*\n\n续写的下一场$/);
    const prompt = JSON.stringify(requests.filter(r => !r.body.response_format).at(-1).body.messages);
    assert.match(prompt, /从未阅读与昨天读过冲突/);
    assert.match(prompt, /续写下一场/);
    assert.doesNotMatch(prompt, /findings/);
  });
test('interleaved reads cite both documents with independent line numbers', async t => {
  const { store } = await setup(t);
  const paths = ['/uploads/前篇.md', '/uploads/后篇.md'];
  await store.write('alice', paths[0], Buffer.from('1-1 书房\n△' + first));
  await store.write('alice', paths[1], Buffer.from('2-1 医院\n△' + second));
  const docs = createDocumentTools(new OfficeReader(store));
  const { agent, hub, requests } = await fixture(
    t,
    (body, n) =>
      body.response_format
        ? n === 4
          ? { basis: [], findings: [{ kind: 'conflict', ...pair }] }
          : { checks: [confirmed] }
        : '未完成',
    docs,
  );
  let page = 0;
  hub.state.nextToolCall = () => {
    const args = [{ path: paths[0], limit: 1 }, { path: paths[1] }, { path: paths[0], offset: 2 }][page++];
    return args ? { name: 'read_document', id: 'read-' + page, args } : undefined;
  };
  const result = await agent.generate('请跨文件检查剧本的知情逻辑和事实矛盾。', {
    requestContext: context('alice'),
    memory: { resource: 'altflow:alice', thread: 'doc' },
    maxSteps: 6,
  });
  assert.match(result.text, /前篇.md.*1-1.*第2行/);
  assert.match(result.text, /后篇.md.*2-1.*第2行/);
  assert.doesNotMatch(result.text, /uploads/);
  assert.equal(requests.filter(x => x.body.response_format).length, 2);
});
for (const complete of [true, false])
  test('two same-name attachments use separate labels and require full reads: ' + complete, async t => {
    const { store } = await setup(t);
    const paths = ['/uploads/one/稿件.md', '/uploads/two/稿件.md'];
    await store.write('alice', paths[0], Buffer.from('1-1 书房\n△' + first));
    await store.write('alice', paths[1], Buffer.from('2-1 医院\n△' + second));
    const docs = createDocumentTools(new OfficeReader(store));
    const { agent, hub, requests } = await fixture(
      t,
      body =>
        body.response_format
          ? JSON.parse(body.messages.at(-1).content).pairs
            ? { checks: [confirmed] }
            : { basis: [], findings: [{ kind: 'conflict', ...pair, edit }] }
          : '尚未读完',
      docs,
    );
    let i = 0;
    hub.state.nextToolCall = () =>
      i < (complete ? 2 : 1) ? { name: 'read_document', id: 'read-' + i, args: { path: paths[i++] } } : undefined;
    const result = await agent.generate(
      [
        {
          role: 'user',
          content: [
            { type: 'text', text: '检查附件的情节承接和事实矛盾，给出修改建议。' },
            ...paths.map(path => ({ type: 'text', text: '<attachment>\n' + path + '\n</attachment>' })),
          ],
        },
      ],
      { requestContext: context('alice'), memory: { resource: 'altflow:alice', thread: 'files' }, maxSteps: 5 },
    );
    const checks = requests.filter(r => r.body.response_format);
    if (!complete) {
      assert.equal(checks.length, 0);
      assert.doesNotMatch(result.text, /未发现/);
      return;
    }
    assert.ok(result.text.includes('稿件.md (1)') && result.text.includes('稿件.md (2)'));
    assert.doesNotMatch(result.text, /uploads/);
    const payload = JSON.parse(checks.at(-1).body.messages.at(-1).content);
    assert.equal(payload.trial[0].text, payload.documents[0].text.replace(first, edit.after));
    assert.deepEqual(payload.trial[1], payload.documents[1]);
  });
test('a rejected replacement is never published even when it offers a third alternative', async t => {
  const bad = { before: first, after: '孟雨从未打开过病历。' };
  const { agent, requests } = await fixture(t, (_, n) =>
    n === 1
      ? { basis: [], findings: [{ kind: 'conflict', ...pair, edit: bad }] }
      : { checks: [{ ...confirmed, executable: false, replacement: edit }] },
  );
  const result = await agent.generate(ask + chart);
  assert.equal(requests.length, 3);
  assert.match(result.text, /事实冲突/);
  assert.doesNotMatch(result.text, /建议把|昨天翻过/);
});
test('a withdrawn draft and an assistant suggestion cannot supply the latest author manuscript', async t => {
  const { agent, requests } = await fixture(t, () => '请提供新稿');
  const { text } = await agent.generate([
    { role: 'user', content: chart },
    { role: 'assistant', content: draft },
    { role: 'user', content: '上面的稿子作废了。' },
    { role: 'assistant', content: '知道了。' },
    { role: 'user', content: '请检查我上次发的最新剧本有没有逻辑矛盾。' },
  ]);
  assert.equal(text, '请提供新稿');
  assert.ok(requests.every(r => !r.body.response_format));
});

for (const missing of [first, '虚构的依据'])
  test('an edit cannot cite a removed or fabricated premise: ' + missing, async t => {
    const { agent } = await fixture(t, (_, n) =>
      n === 1
        ? { basis: [], findings: [{ kind: 'conflict', ...pair, edit }] }
        : { checks: [{ ...confirmed, prerequisites: [missing] }] },
    );
    const result = await agent.generate(ask + chart);
    assert.match(result.text, /事实冲突/);
    assert.doesNotMatch(result.text, /建议把|昨天翻过/);
  });

test('keeping a detail inside a rewritten line does not invalidate independent evidence', async t => {
  const evidence = '刘湘把唯一一封信烧成了灰。没有副本。';
  const before = '刘湘把完好原信交给警察。',
    after = '刘湘向警察说明了烧信的经过。';
  const { agent } = await fixture(t, (_, n) =>
    n === 1
      ? { basis: [], findings: [{ kind: 'conflict', first: evidence, second: before, edit: { before, after } }] }
      : { checks: [{ ...confirmed, reason: '原信已毁。', prerequisites: [evidence, '警察'] }] },
  );
  const { text } = await agent.generate(ask + '1-1 书房\n△' + evidence + '\n1-2 次日\n△' + before);
  assert.ok(text.includes(after));
});

test('a previous manuscript is available to the writer while the author controls output scope', async t => {
  const { agent, requests } = await fixture(t, (b, n) =>
    b.response_format
      ? n === 1
        ? { basis: [], findings: [{ kind: 'conflict', ...pair }] }
        : { checks: [confirmed] }
      : '孟雨摇头。',
  );
  const { text } = await agent.generate([
    { role: 'user', content: chart },
    { role: 'assistant', content: '收到。' },
    { role: 'user', content: '请先检查上次发的最新剧本有没有事实矛盾，再续写下一场，只输出正文。' },
  ]);
  assert.equal(text, '孟雨摇头。');
  assert.equal(requests.length, 5);
  const notice = JSON.stringify(
    requests
      .filter(r => !r.body.response_format)
      .at(-1)
      .body.messages.at(-1).content,
  );
  assert.ok(notice.includes(confirmed.reason) && notice.includes('放进布袋'), notice);
});

test('分别续写 requests both branches while 别续写 keeps the response read-only', async t => {
  const { agent, requests } = await fixture(t, body => (body.response_format ? clear : 'A 路线。B 路线。'));
  const both = await agent.generate('先检查合流逻辑及事实矛盾，再分别续写两条路线，不保存。\n' + draft);
  assert.match(both.text, /未发现[\s\S]*A 路线。B 路线。$/);
  const only = await agent.generate('分别检查两条路线的前后逻辑，别续写。\n' + draft);
  assert.match(only.text, /未发现/);
  assert.doesNotMatch(only.text, /A 路线/);
  assert.equal(requests.filter(r => !r.body.response_format).length, 1);
});

for (const mode of ['generate', 'stream']) {
  test(mode + ' treats completed saving as context and delivers only the checked review', async t => {
    const { agent, requests } = await fixture(t, body => (body.response_format ? clear : '信封还在，前篇写了昨晚。'));
    const result = await agent[mode]('请检查刚保存的下面这份稿件的事实逻辑，之前已经生成，不改文件。\n' + draft);
    if (mode === 'stream') await result.consumeStream();
    assert.match(await result.text, /未发现/);
    assert.doesNotMatch(await result.text, /信封|昨晚/);
    assert.equal(requests.filter(r => !r.body.response_format).length, 0);
  });
  test(mode + ' rejects retained scraps before they reach the answer or stored history', async t => {
    const source = '1-1 码头\n△吴淼撕毁了那张入场券。';
    const bad = '△吴淼摊开手，掌心是纸屑。';
    const good = '△检票人伸手。吴淼摇头：“票已经撕了。”';
    let written = 0;
    const { agent, storage, requests } = await fixture(
      t,
      body => {
        const payload = body.response_format ? JSON.parse(body.messages.at(-1).content) : null;
        if (payload?.continuation)
          return payload.continuation === bad
            ? {
                acceptable: false,
                issues: [
                  {
                    source: '作者约束与原稿已说明票被撕毁，不能默认还持有残片。',
                    continuation: bad,
                    reason: '未交代保留残片。',
                  },
                ],
              }
            : { acceptable: true, supported: true, issues: [] };
        if (body.response_format) return { basis: ['吴淼撕毁了那张入场券。'], findings: [] };
        return written++ ? good : bad;
      },
      undefined,
      payload =>
        payload.continuation === bad
          ? {
              acceptable: false,
              issues: [
                {
                  source: '作者约束与原稿已说明票被撕毁，不能默认还持有残片。',
                  continuation: bad,
                  reason: '未交代保留残片。',
                },
              ],
            }
          : { acceptable: true, supported: true, issues: [] },
    );
    const result = await agent[mode]('先检查事实逻辑，再续写下一场，不保存。\n' + source, {
      memory: { thread: 'scraps', resource: 'author' },
    });
    if (mode === 'stream') await result.consumeStream();
    assert.ok((await result.text).includes(good));
    assert.ok(!(await result.text).includes(bad));
    const saved = await (await storage.getStore('memory')).listMessages({ threadId: 'scraps', perPage: false });
    assert.ok(!JSON.stringify(saved.messages).includes(bad));
    assert.equal(written, 2);
    assert.equal(requests.length, 6);
  });
}

for (const mode of ['generate', 'stream']) {
  test(mode + ' withholds an unverified continuation and never publishes another unchecked replacement', async t => {
    const source = '1-1 码头\n△吴淼撕毁了那张入场券。';
    const bad = '△吴淼摊开手，掌心是纸屑。';
    let written = 0;
    const { agent, storage } = await fixture(
      t,
      body => (body.response_format ? { basis: ['吴淼撕毁了那张入场券。'], findings: [] } : (written++, bad)),
      undefined,
      () => ({
        acceptable: false,
        issues: [{ source: '吴淼撕毁了那张入场券。', continuation: bad, reason: '未交代保留残片。' }],
      }),
    );
    const result = await agent[mode]('先检查事实逻辑，再续写下一场，只输出正文，不保存。\n' + source, {
      memory: { thread: 'withheld', resource: 'author' },
    });
    if (mode === 'stream') await result.consumeStream();
    const text = await result.text;
    assert.match(text, /续写尚未通过/);
    assert.doesNotMatch(text, /纸屑|未发现|第2行/);
    assert.equal(written, 2);
    assert.equal((mode === 'stream' ? await result.getFullOutput() : result).usage.inputTokens, 4);
    const saved = await (await storage.getStore('memory')).listMessages({ threadId: 'withheld', perPage: false });
    assert.ok(!JSON.stringify(saved.messages).includes(bad));
  });
}
test('excluding the old draft does not disable review of the latest author manuscript', async t => {
  const { agent, requests } = await fixture(t, () => clear);
  const { text } = await agent.generate([
    { role: 'user', content: chart },
    { role: 'assistant', content: '收到。' },
    { role: 'user', content: draft },
    { role: 'assistant', content: '收到。' },
    { role: 'user', content: '请检查我上次发的最新剧本有没有事实矛盾，不用再贴旧稿，只讨论。' },
  ]);
  assert.match(text, /未发现/);
  assert.equal(requests.length, 1);
  const payload = JSON.parse(requests[0].body.messages.at(-1).content);
  assert.equal(payload.script, draft);
});
test('already saved files are read together and the final reply is not expanded by a writer', async t => {
  const { store } = await setup(t);
  const paths = ['/uploads/前篇.md', '/uploads/后篇.md'];
  await store.write('alice', paths[0], Buffer.from('1-1 医务室\n△' + first));
  await store.write('alice', paths[1], Buffer.from('1-2 次日\n△' + second));
  const docs = createDocumentTools(new OfficeReader(store));
  const { agent, hub, requests } = await fixture(
    t,
    body =>
      body.response_format
        ? JSON.parse(body.messages.at(-1).content).pairs
          ? { checks: [confirmed] }
          : { basis: [], findings: [{ kind: 'conflict', ...pair, edit }] }
        : '原文写了昨晚，信封仍在。',
    docs,
  );
  let i = 0;
  hub.state.nextToolCall = () =>
    i < 2 ? { name: 'read_document', id: 'file-' + i, args: { path: paths[i++] } } : undefined;
  const { text } = await agent.generate('请跨文件检查刚保存的两份稿件的事实逻辑，给出修改建议。只讨论，不改文件。', {
    requestContext: context('alice'),
    memory: { thread: 'saved-files', resource: 'altflow:alice' },
    maxSteps: 5,
  });
  assert.match(text, /事实冲突/);
  assert.ok(text.includes(edit.after));
  assert.doesNotMatch(text, /昨晚|信封/);
  assert.equal(requests.filter(r => !r.body.response_format).length, 2);
});

for (const mode of ['generate', 'stream'])
  test(mode + ' withholds a continuation when the verifier returns invalid or mismatched evidence', async t => {
    const body = '1-1 码头\n△吴淼撕毁了那张入场券。';
    const candidate = '△吴淼向检票员摊开手里的碎票。';
    let written = 0;
    const { agent } = await fixture(
      t,
      req => (req.response_format ? { basis: ['吴淼撕毁了那张入场券。'], findings: [] } : (written++, candidate)),
      undefined,
      () => ({
        acceptable: false,
        issues: [{ source: '一条不存在的原句。', continuation: '续写中不存在的句子。', reason: '虚构判据' }],
      }),
    );
    const result = await agent[mode]('先检查事实逻辑，再续写下一场，不保存。\n' + body);
    if (mode === 'stream') await result.consumeStream();
    assert.match(await result.text, /续写尚未通过/);
    assert.doesNotMatch(await result.text, /碎票/);
    assert.equal(written, 1);
  });

test('a generic approval without route evidence cannot publish a continuation that undoes boarding', async t => {
  const script = '1-1 南岸\nA 登船。吴淼撕毁了入场券。\nB 留下。吴淼保留着入场券。';
  const bad = 'A线，吴淼被挡在登船闸外。B线，吴淼在岸边等待。';
  const { agent } = await fixture(
    t,
    body => (body.response_format ? { basis: ['吴淼撕毁了入场券。'], findings: [] } : bad),
    undefined,
    () => ({ acceptable: true, supported: true, issues: [] }),
  );
  const { text } = await agent.generate('先检查事实逻辑，再分别续写两条路线，不保存。\n' + script);
  assert.match(text, /续写尚未通过/);
  assert.doesNotMatch(text, /被挡在登船闸外/);
});

for (const formal of [false, true])
  test('route evidence preserves a legitimate continuation, formal=' + formal, async t => {
    const routes = formal
      ? ['1-1-A：登船，吴淼已在船上，票已毁。 → 1-2-A', '1-1-B：留下，吴淼仍在岸边，票仍在。 → 1-2-B']
      : ['A 登船。吴淼已在船上，票已毁。', 'B 留下。吴淼仍在岸边，票仍在。'];
    const after = 'A线，吴淼在甲板上摇头说票撕了。B线，吴淼在岸边收好票。';
    const { agent } = await fixture(
      t,
      body => (body.response_format ? { basis: [routes[0]], findings: [] } : after),
      undefined,
      () => ({
        acceptable: true,
        supported: true,
        issues: [],
        routes: routes.map((source, i) => ({
          source,
          continuation: i ? 'B线，吴淼在岸边收好票。' : 'A线，吴淼在甲板上摇头说票撕了。',
          preserved: true,
        })),
      }),
    );
    const { text } = await agent.generate(
      '先检查事实逻辑，再分别续写两条路线，不保存。\n1-1 南岸\n' + routes.join('\n'),
    );
    assert.ok(text.includes(after));
  });

for (const mode of ['generate', 'stream'])
  test(mode + ' checks action prerequisites even if the route judge approved the draft', async t => {
    const source = '1-1 码头\n△吴淼撕毁了那张入场券。';
    const bad = '△吴淼从口袋取出碎票。';
    const good = '△吴淼摇头说票已撕。';
    let written = 0;
    const { agent } = await fixture(
      t,
      body => (body.response_format ? { basis: ['吴淼撕毁了那张入场券。'], findings: [] } : written++ ? good : bad),
      undefined,
      (payload, body) =>
        body.messages[0].content.includes('只审查续写')
          ? payload.continuation === bad
            ? {
                supported: false,
                issues: [{ source: '吴淼撕毁了那张入场券。', continuation: bad, reason: '没有保留碎票的交代。' }],
              }
            : { supported: true, issues: [] }
          : { acceptable: true, issues: [] },
    );
    const result = await agent[mode]('先检查事实逻辑，再续写下一场，不保存。\n' + source);
    if (mode === 'stream') await result.consumeStream();
    assert.ok((await result.text).includes(good));
    assert.ok(!(await result.text).includes(bad));
    assert.equal(written, 2);
  });

function writerText(requests) {
  const { content } = requests.find(r => !r.body.response_format).body.messages.at(-1);
  return typeof content === 'string' ? content : content.map(part => part.text).join('\n');
}
test('the first writer sees branch outcomes without the contradicted merge, while the review and history retain it', async t => {
  const a = 'A 进塔。林雁把唯一的对讲机交给周宁，独自到达塔顶。';
  const b = 'B 留守。林雁仍在塔下，拿着对讲机。';
  const merge = '两条路线里，林雁都在塔顶用那台对讲机呼叫周宁。';
  const scene = 'A线，林雁在塔顶敲响铁梯。B线，林雁在塔下举灯。';
  const prompt =
    '先检查合流事实矛盾，保留各自的选择结果，再分别续写两条路线。\n2-1 塔下\n' +
    a +
    '\n' +
    b +
    '\n合流 2-2 雨夜\n△' +
    merge +
    '\n△停电了。';
  const { agent, storage, requests } = await fixture(
    t,
    body => {
      if (!body.response_format) return scene;
      const payload = JSON.parse(body.messages.at(-1).content);
      if (payload.pairs) return { checks: [{ decision: 'confirmed', reason: '交出对讲机后不能使用。' }] };
      return {
        basis: [],
        findings: [{ kind: 'conflict', first: a, second: merge }],
        openings: [
          {
            route: 'A',
            facts: [
              { actor: '周宁', kind: '仍持有', quote: '把唯一的对讲机交给周宁' },
              { actor: '路人', kind: '仍持有', quote: '林雁把唯一的对讲机交给周宁' },
              { actor: '林雁', kind: '仍持有', quote: '林雁仍在塔下，拿着对讲机。' },
            ],
          },
        ],
      };
    },
    undefined,
    () => ({
      acceptable: true,
      supported: true,
      issues: [],
      routes: [
        { source: a, continuation: '林雁在塔顶敲响铁梯。', preserved: true },
        { source: b, continuation: '林雁在塔下举灯。', preserved: true },
      ],
    }),
  );
  const result = await agent.stream(prompt, { memory: { thread: 'tower', resource: 'author' } });
  await result.consumeStream();
  const writer = JSON.stringify(requests.find(r => !r.body.response_format).body.messages);
  const opening = JSON.parse(
    writerText(requests)
      .split('\n')
      .find(line => line.startsWith('{"routes"')),
  );
  assert.deepEqual(opening.routes[0].facts, [
    { actor: '周宁', kind: '仍持有', source: '林雁把唯一的对讲机交给周宁，独自到达塔顶。' },
  ]);
  assert.ok(!writer.includes(merge));
  assert.ok(writer.includes('停电了。') && writer.includes('雨夜') && writer.includes(a) && writer.includes(b));
  assert.ok((await result.text).includes(merge) && (await result.text).includes(scene));
  const history = await (await storage.getStore('memory')).listMessages({ threadId: 'tower', perPage: false });
  assert.equal(history.messages.find(m => m.role === 'user').content.parts[0].text, prompt);
});

const branches =
  '1-1 入口\nA 入场\nB 等待\n2-1 塔下\n2-1-A：上楼 → 2-2-A\n2-1-B：看守 → 2-2-B\n2-2-A 楼上\n△林雁把纸条夹进书里。\n（合流 → 2-3）\n2-2-B 门外\n△林雁烧掉纸条。';
test('only the requested route and its destination are required for an individual continuation', async t => {
  const after = '林雁在楼上翻开书。';
  const { agent, requests } = await fixture(
    t,
    body => (body.response_format ? { basis: ['林雁把纸条夹进书里。'], findings: [] } : after),
    undefined,
    () => ({
      acceptable: true,
      supported: true,
      issues: [],
      routes: [{ source: '2-1-A：上楼 → 2-2-A', continuation: after, preserved: true }],
    }),
  );
  const result = await agent.generate('请先检查事实矛盾，再只续写A线。\n' + branches);
  assert.ok(result.text.includes(after));
  const writer = writerText(requests).split('开场依据').at(-1);
  assert.match(writer, /夹进书里/);
  assert.doesNotMatch(writer, /烧掉|入场/);
});
test('direct branch writing receives the choice outcomes in one model call without an unsolicited review', async t => {
  const { agent, requests } = await fixture(t, () => '林雁在门外拍掉手上的灰。');
  await agent.generate('只续写B线。\n' + branches);
  assert.equal(requests.length, 1);
  const prompt = writerText(requests);
  assert.match(prompt, /开场依据/);
  assert.match(prompt.split('开场依据').at(-1), /烧掉/);
  assert.doesNotMatch(prompt.split('开场依据').at(-1), /夹进书里|审读已完成/);
});

for (const changed of [false, true])
  test('route evidence tolerates heading emphasis but not altered plot, changed=' + changed, async t => {
    const a = 'A 上楼。林雁到达楼顶。',
      b = 'B 留下。林雁守在门外。';
    const first = '林雁摸着栏杆。';
    const second = '林雁敲了敲门。';
    const { agent, requests } = await fixture(
      t,
      body =>
        body.response_format ? { basis: [a], findings: [] } : '**A 楼顶**\n\n' + first + '\n**B 门外**\n' + second,
      undefined,
      () => ({
        acceptable: true,
        supported: true,
        issues: [],
        routes: [
          { source: a, continuation: 'A 楼顶\n\n' + (changed ? '林雁翻过栏杆。' : first), preserved: true },
          { source: b, continuation: second, preserved: true },
        ],
      }),
    );
    const result = await agent.generate('先检查事实矛盾，再分别续写两条路线。\n1-1 楼下\n' + a + '\n' + b);
    assert.equal(result.text.includes(first), !changed);
    assert.equal(
      requests.some(r => r.body.messages[0].content.includes('只审查续写')),
      !changed,
    );
  });

const departure = 'A 推开门。阿栀把钥匙留给陈安。';
const locked = '两条路线中，阿栀都掏出同一把钥匙。';
const keyScene = '1-1 走廊\n' + departure + '\nB 等待。阿栀拿着钥匙。\n合流 1-2 入夜\n△' + locked;
for (const [decision, request] of [
  ['uncertain', '保留分支结果'],
  ['confirmed', '保留合流句，不保留分支结果'],
]) {
  test('the writer keeps the full merge without both author direction and verified conflict: ' + decision, async t => {
    const { agent, requests } = await fixture(t, body => {
      if (!body.response_format) return '阿栀停了下来。';
      const payload = JSON.parse(body.messages.at(-1).content);
      if (payload.pairs) return { checks: [{ decision, reason: '钥匙的归属。' }] };
      return { basis: [], findings: [{ kind: 'conflict', first: departure, second: locked }] };
    });
    await agent.generate('请先检查事实矛盾，' + request + '，再分别续写两条路线。\n' + keyScene);
    assert.ok(writerText(requests).split('开场依据')[0].includes(locked));
  });
}
test('a previous draft cannot put the rejected merge back into the writer history', async t => {
  const { agent, requests } = await fixture(t, body => {
    if (!body.response_format) return '阿栀停了下来。';
    const payload = JSON.parse(body.messages.at(-1).content);
    if (payload.pairs) return { checks: [{ decision: 'confirmed', reason: '阿栀把钥匙给了陈安。' }] };
    return { basis: [], findings: [{ kind: 'conflict', first: departure, second: locked }] };
  });
  await agent.generate([
    { role: 'user', content: keyScene },
    { role: 'assistant', content: '收到。' },
    { role: 'user', content: '先检查上次发的最新剧本的事实矛盾，保留分支结果，再分别续写两条路线。' },
  ]);
  const messages = JSON.stringify(requests.find(r => !r.body.response_format).body.messages);
  assert.ok(messages.includes(departure));
  assert.ok(!messages.includes(locked));
});

const tower =
  '2-1 塔下\nA 进塔。林雁把唯一一台对讲机交给留守的周宁，独自上到塔顶。\nB 留守。林雁留在塔下，仍握着对讲机，周宁上到塔顶。';
test('direct continuation inherits a shared quantity without transferring the other branch action', async t => {
  const { agent, requests } = await fixture(t, () => '△周宁从塔顶朝下挥手。');
  await agent.generate('只续写B线，80字以内，只输出剧本正文，不保存。\n' + tower);
  const opening = writerText(requests).split('开场依据').at(-1);
  assert.match(opening, /唯一一台对讲机/);
  assert.match(opening, /周宁上到塔顶/);
  assert.match(opening, /已完成「周宁上到塔顶」/);
  assert.doesNotMatch(opening, /stayAt/);
  assert.doesNotMatch(opening, /交给留守/);
  assert.equal(requests.length, 1);
});
for (const mode of ['generate', 'stream'])
  test(
    mode +
      ' checks the next scene against the same starting facts as the writer and leaves the completed review out of its task',
    async t => {
      const next = '△孟雨第一次翻开病历，念出了转诊日期。';
      const { agent, requests, hub } = await fixture(
        t,
        body => {
          if (!body.response_format) return next;
          if (JSON.parse(body.messages.at(-1).content).pairs) return { checks: [confirmed] };
          return {
            basis: [],
            findings: [{ kind: 'conflict', ...pair }],
            openings: [{ route: '', facts: [{ actor: '孟雨', kind: '未知', quote: first }] }],
          };
        },
        { tools: { suggest_replies: suggestRepliesTool }, processor: { id: 'test-tools', processInputStep() {} } },
      );
      hub.state.toolCall = { name: 'suggest_replies', args: { replies: ['接着写'] } };
      const out = await agent[mode](
        '先检查知情逻辑及事实矛盾，再按人物从未读过病历的设定续写下一场，80字内。不保存。\n' + chart,
      );
      if (mode === 'stream') await out.consumeStream();
      const reply = await out.text;
      assert.ok(reply.includes(next));
      assert.equal(reply.split(confirmed.reason).length, 2);
      assert.equal(requests.filter(r => !r.body.response_format).length, 1);
      assert.doesNotMatch(writerText(requests), /先检查知情逻辑/);
      const checks = requests
        .filter(r => r.body.response_format)
        .map(r => JSON.parse(r.body.messages.at(-1).content))
        .filter(p => p.continuation);
      assert.equal(checks.length, 2);
      for (const payload of checks) {
        assert.match(payload.request, /从未读过病历的设定续写下一场，80字内/);
        assert.doesNotMatch(payload.request, /先检查知情逻辑|不保存/);
        assert.equal(payload.opening.shared[0].source, first);
        assert.equal(payload.opening.shared[0].actor, '孟雨');
        assert.equal(payload.opening.shared[0].kind, '未知');
      }
    },
  );

test('a rejected draft and both verdicts can be diagnosed in the trace without exposing the draft in the conversation', async t => {
  const spans = [];
  const bad = '△孟雨想起了昨天读到的日期。';
  const good = '△孟雨在窗口问转诊日期。';
  let written = 0;
  const { agent } = await fixture(
    t,
    body => (body.response_format ? { basis: [first], findings: [] } : written++ ? good : bad),
    undefined,
    (payload, body) => {
      if (!body.messages[0].content.includes('只审查续写')) return { acceptable: true, issues: [] };
      if (payload.continuation === good) return { supported: true, issues: [] };
      return { supported: false, issues: [{ source: first, continuation: bad, reason: '人物没有先前的阅读经历。' }] };
    },
    spans,
  );
  const result = await agent.stream('先检查知情逻辑，再续写一场。\n1-1 门诊\n△' + first);
  await result.consumeStream();
  assert.ok((await result.text).includes(good));
  assert.ok(!(await result.text).includes(bad));
  const checks = spans.filter(s => s.name === 'Script continuation check');
  assert.deepEqual(
    checks.map(s => s.output.continuation),
    [bad, good],
  );
  assert.equal(checks[0].output.verdict.acceptable, true);
  assert.equal(checks[0].output.premises.supported, false);
  assert.equal(checks[1].output.premises.supported, true);
});

test('removing file directives preserves explicit constraints on what a character may do in the next scene', async t => {
  const { agent, requests } = await fixture(t, body => (body.response_format ? clear : '何青关掉电脑。'));
  await agent.generate(
    '先检查事实矛盾，再续写下一场，何青在本场也不能打开文件，人物不保存录音。不要保存文件。\n' + draft,
  );
  const checks = requests
    .filter(r => r.body.response_format)
    .map(r => JSON.parse(r.body.messages.at(-1).content))
    .filter(p => p.continuation);
  assert.equal(checks.length, 2);
  for (const payload of checks) {
    assert.match(payload.request, /本场也不能打开文件，人物不保存录音/);
    assert.doesNotMatch(payload.request, /不要保存文件/);
  }
});

test('a knowledge scope signal after the manuscript must not become the author turn', async t => {
  const scope = '<knowledge-scopes>library:creator</knowledge-scopes>';
  const { agent, requests, storage } = await fixture(
    t,
    body => {
      if (!body.response_format) return 'A线，阿栀站到门内。B线，阿栀在门外等。';
      const payload = JSON.parse(body.messages.at(-1).content);
      if (payload.pairs) return { checks: [{ decision: 'confirmed', reason: '阿栀把钥匙给了陈安。' }] };
      return { basis: [], findings: [{ kind: 'conflict', first: departure, second: locked }] };
    },
    {
      tools: {},
      processor: {
        id: 'additional-scope',
        processLLMRequest({ prompt }) {
          return { prompt: [...prompt, { role: 'user', content: [{ type: 'text', text: scope }] }] };
        },
      },
    },
    () => ({
      acceptable: true,
      supported: true,
      issues: [],
      routes: [
        { source: departure, continuation: '阿栀站到门内。', preserved: true },
        { source: 'B 等待。阿栀拿着钥匙。', continuation: '阿栀在门外等。', preserved: true },
      ],
    }),
  );
  const prompt = '先检查事实矛盾，保留分支结果，再分别续写两条路线，不保存。\n' + keyScene;
  const result = await agent.generate(prompt, { memory: { thread: 'signal', resource: 'author' } });
  assert.ok(result.text.includes(locked));
  const writer = requests.find(r => !r.body.response_format).body.messages;
  const author = writer.find(m => JSON.stringify(m).includes(departure));
  assert.ok(JSON.stringify(author).includes('开场依据'));
  assert.ok(!JSON.stringify(writer).includes(locked));
  assert.doesNotMatch(JSON.stringify(writer), /先检查事实矛盾|不保存/);
  assert.equal(writer.at(-1), author);
  assert.ok(JSON.stringify(writer.at(-2)).includes(scope));
  assert.ok(!JSON.stringify(writer.at(-2)).includes('开场依据'));
  const saved = await (await storage.getStore('memory')).listMessages({ threadId: 'signal', perPage: false });
  assert.equal(saved.messages.find(m => m.role === 'user').content.parts[0].text, prompt);
});

test('partial conflict quotes still isolate the entire disputed action but keep scene and author decisions', async t => {
  const merge = '两条路线里，林雁都在塔顶用那台对讲机呼叫周宁。';
  const { agent, requests } = await fixture(t, body => {
    if (!body.response_format) return 'A 在塔顶。B 在塔下。';
    const payload = JSON.parse(body.messages.at(-1).content);
    if (payload.pairs) return { checks: [{ decision: 'confirmed', reason: '只有一台。' }] };
    return {
      basis: [],
      findings: [
        { kind: 'conflict', first: '林雁把唯一一台对讲机交给留守的周宁', second: '林雁都在塔顶用那台对讲机呼叫周宁' },
      ],
    };
  });
  await agent.generate(
    '先检查合流逻辑及事实矛盾，保留两个选项各自的结果，再分别续写合流后的第一场戏，每条路线80字内，不保存。\n' +
      tower +
      '\n合流 2-2 雨夜\n△' +
      merge +
      '\n△停电。',
  );
  const prompt = writerText(requests);
  assert.ok(!prompt.includes('都在塔顶用那台对讲机'));
  assert.match(prompt, /停电。/);
  assert.match(prompt, /保留两个选项各自的结果/);
});
test('an unrealized or cancelled trip must not enter the opening as a completed arrival', async t => {
  const { agent, requests } = await fixture(t, () => '△周宁还在等。');
  await agent.generate('只续写B线。\n2-1 河岸\nA 过河。周宁上到对岸。\nB 等待。周宁还没上到对岸。');
  const opening = writerText(requests).split('开场依据').at(-1);
  assert.doesNotMatch(opening, /已完成「周宁还没上到对岸|已在对岸|已经到达对岸/);
});

test('an elided subject in the closing action stays in the original wording', async t => {
  const { agent, requests } = await fixture(t, () => '△林雁在塔顶。');
  await agent.generate('只续写A线。\n' + tower);
  const opening = writerText(requests).split('开场依据').at(-1);
  assert.match(opening, /「独自上到塔顶」/);
  assert.doesNotMatch(opening, /独自已在/);
});
test('a negated quantity in another option does not restrict this branch', async t => {
  const { agent, requests } = await fixture(t, () => '△周宁挥手。');
  await agent.generate('只续写B线。\n2-1 河岸\nA 检查。这并非唯一一把钥匙。\nB 等待。周宁握着钥匙。');
  assert.doesNotMatch(writerText(requests).split('开场依据').at(-1), /唯一一把钥匙/);
});
for (const task of ['续写B线并导出为PDF。', '先检查事实矛盾，再检索知识库并续写B线。'])
  test('an explicit tool task retains the creator tools ' + task, async t => {
    const { agent, requests } = await fixture(
      t,
      body => (body.response_format ? { findings: [], basis: ['周宁上到塔顶。'] } : '收到。'),
      { tools: { suggest_replies: suggestRepliesTool }, processor: { id: 'test-tools', processInputStep() {} } },
    );
    await agent.generate(task + '\n' + tower);
    const writer = requests.find(r => !r.body.response_format).body;
    assert.ok(writer.tools?.some(tool => tool.function.name === 'suggest_replies'));
    assert.ok(JSON.stringify(writer.messages).includes(task));
  });

test('a detail from before a route choice does not move the opening back before that choice', async t => {
  const { agent, requests } = await fixture(t, () => '△沈星已在车上。');
  await agent.generate('只续写A线。\n1-1 车站\nA 上车。沈星在上车前把钥匙交给小林。\nB 留下。沈星握着钥匙。');
  const opening = writerText(requests).split('开场依据').at(-1);
  assert.match(opening, /从「上车」之后/);
  assert.match(opening, /上车前把钥匙交给小林/);
  assert.doesNotMatch(opening, /承接末句/);
});

test('a text-only writer keeps the author and confidentiality rules without conflicting workflow instructions', async t => {
  const { agent, requests } = await fixture(t, () => '△周宁挥手。', {
    instructions: [
      'Assist the author.',
      creatorWorkflowPolicy,
      creatorFilePolicy,
      'Keep private data confidential.',
    ].join('\n'),
    tools: { suggest_replies: suggestRepliesTool },
    processor: { id: 'workflow', processInputStep() {} },
  });
  await agent.generate('只续写B线，不保存。\n' + tower);
  const system = requests
    .at(-1)
    .body.messages.filter(m => m.role === 'system')
    .map(m => m.content)
    .join('\n');
  assert.match(system, /Assist the author/);
  assert.match(system, /Keep private data confidential/);
  assert.match(system, /协作与授权规则/);
  assert.doesNotMatch(system, /suggest_replies|save_project_document|show_creative_work/);
});

test('stay inherits the scene heading in the writer and both checks, separate from the retained object', async t => {
  const a = 'A 离开。沈星上车前把钥匙交给小林。',
    b = 'B 留下。沈星仍然拿着钥匙。';
  const next = 'B 公交站，沈星握着钥匙。';
  const { agent, requests } = await fixture(
    t,
    body => (body.response_format ? { findings: [], basis: [b] } : next),
    undefined,
    () => ({
      acceptable: true,
      supported: true,
      issues: [],
      routes: [{ source: b, preserved: true, continuation: next }],
      locations: [{ source: b, location: '1-1 公交站', continuation: next, preserved: true }],
    }),
  );
  await agent.generate('先检查事实矛盾，再只续写B线。\n1-1 公交站\n【选择】怎么做？\n' + a + '\n' + b);
  const requestsToCheck = requests
    .filter(r => r.body.response_format)
    .map(r => JSON.parse(r.body.messages.at(-1).content))
    .filter(p => p.continuation);
  assert.equal(requestsToCheck.length, 2);
  const opening = writerText(requests).split('开场依据').at(-1);
  assert.match(opening, /公交站/);
  for (const payload of requestsToCheck) assert.equal(payload.opening.routes[0].stayAt, '1-1 公交站');
});

for (const mode of ['generate', 'signal'])
  test(
    mode + ' a historical request is replaced by its current writing task without repeating the completed review',
    async t => {
      const script =
        '1-1 南岸\nA 登船。吴淼在登船前撕毁了那张入场券。\nB 留下。吴淼保留着入场券。\n合流 1-2 黄昏\n△两条路线里，吴淼都拿出了那张从未被撕过的入场券。';
      const request = '先检查上次发的最新剧本的事实矛盾，保留分支结果，再分别续写两条路线。每条路线80字以内，不保存。';
      const a = '吴淼在登船前撕毁了那张入场券。',
        b = '两条路线里，吴淼都拿出了那张从未被撕过的入场券。';
      const { agent, requests } = await fixture(
        t,
        body => {
          if (!body.response_format) return 'A 吴淼在甲板上。B 吴淼坐在南岸石阶。';
          const payload = JSON.parse(body.messages.at(-1).content);
          return payload.pairs
            ? { checks: [{ decision: 'confirmed', reason: '票已毁。' }] }
            : { basis: [], findings: [{ kind: 'conflict', first: a, second: b }] };
        },
        undefined,
        () => ({
          acceptable: true,
          supported: true,
          issues: [],
          locations: [
            {
              source: 'B 留下。吴淼保留着入场券。',
              location: '1-1 南岸',
              continuation: '吴淼坐在南岸石阶。',
              preserved: true,
            },
          ],
          routes: [
            { source: 'A 登船。' + a, continuation: '吴淼在甲板上。', preserved: true },
            { source: 'B 留下。吴淼保留着入场券。', continuation: '吴淼坐在南岸石阶。', preserved: true },
          ],
        }),
      );
      if (mode === 'generate')
        await agent.generate([
          {
            role: 'user',
            content: '以下是我当前的互动剧草稿，请先记住，只回复收到，不分析、不修改、不保存。\n' + script,
          },
          { role: 'assistant', content: '收到。' },
          { role: 'user', content: request },
        ]);
      else {
        for (const prompt of [
          '以下是我当前的互动剧草稿，请先记住，只回复收到，不分析、不修改、不保存。\n' + script,
          request,
        ]) {
          const { output } = await agent.sendSignal(createSignal({ type: 'user', tagName: 'user', contents: prompt }), {
            threadId: 'free:followup',
            resourceId: 'author',
            ifIdle: {
              streamOptions: {
                memory: { thread: 'free:followup', resource: 'author', options: { generateTitle: false } },
              },
            },
          }).accepted;
          await output.consumeStream();
        }
      }
      const writer = requests.filter(r => !r.body.response_format).at(-1).body.messages;
      assert.doesNotMatch(JSON.stringify(writer.at(-1)), /先检查上次/);
      assert.match(JSON.stringify(writer.at(-1)), /保留分支结果/);
      assert.match(JSON.stringify(writer.at(-1)), /南岸/);
      assert.doesNotMatch(JSON.stringify(writer), /从未被撕过/);
    },
  );

for (const mode of ['generate', 'stream'])
  test(mode + ' a stay branch needs location evidence as well as a retained prop', async t => {
    const source = 'B 留下。沈星拿着钥匙。',
      draft = 'B 沈星收好钥匙。',
      good = 'B 沈星在公交站收好钥匙。';
    let written = 0;
    const { agent } = await fixture(
      t,
      body => (body.response_format ? { findings: [], basis: ['沈星拿着钥匙。'] } : written++ ? good : draft),
      undefined,
      (payload, body) =>
        body.messages[0].content.includes('只审查续写')
          ? { supported: true, issues: [] }
          : {
              acceptable: true,
              routes: [{ source, continuation: payload.continuation, preserved: true }],
              locations:
                payload.continuation === good
                  ? [{ source, location: '1-1 公交站', continuation: good, preserved: true }]
                  : [],
              issues: [],
            },
    );
    const result = await agent[mode](
      '先检查事实矛盾，再只续写B线。\n1-1 公交站\nA 上车。沈星把钥匙交给小林。\n' + source,
    );
    if (mode === 'stream') await result.consumeStream();
    assert.ok((await result.text).includes(good));
    assert.ok(!(await result.text).includes(draft));
    assert.equal(written, 2);
  });
