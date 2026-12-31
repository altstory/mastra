import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Agent, createSignal } from '@mastra/core/agent';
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
  const requests = [];
  let reviewCalls = 0;
  hub.state.onRequest = body => {
    if (body.messages[0]?.content?.includes('[altflow-creative-task]')) {
      const input = JSON.parse(body.messages.at(-1).content);
      const author = input.sources.filter(s => s.role === 'user').at(-1);
      const current = author.text.indexOf('1-1 ');
      const documents = input.documents ?? [];
      const materials = documents.length
        ? documents.map(d => ({ source: d.id, quote: '', label: d.name, usage: 'current' }))
        : current >= 0
          ? [{ source: author.id, quote: author.text.slice(current), label: '当前稿', usage: 'current' }]
          : [];
      hub.state.replyParts = [
        JSON.stringify({
          goal: '审读指定稿件',
          creative: true,
          deliverables: [{ description: '审读与建议', evidence: [{ source: author.id, quote: author.text }] }],
          constraints: [],
          decisions: [],
          state: [],
          materials,
          review: { requested: true, only: !!materials.length, display: true, edits: true },
          unresolved: [],
        }),
      ];
      return;
    }
    if (body.messages[0]?.content?.includes('[altflow-creative-result]')) {
      hub.state.replyParts = [JSON.stringify({ issues: [] })];
      return;
    }
    requests.push({ body });
    const content = respond(body, body.response_format ? ++reviewCalls : 0);
    hub.state.replyParts = [typeof content === 'string' ? content : JSON.stringify(content)];
  };
  hub.state.onTask = async (_, body) => {
    await hub.state.onRequest(body);
    return JSON.parse(hub.state.replyParts[0]);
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
  new Mastra({ agents: { creator: agent }, gateways: { altflow: gateway }, storage });
  return { agent, storage, hub, requests };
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
    assert.equal(result.usage.inputTokens, 3);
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
  assert.equal(result.usage.inputTokens, 3);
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
  assert.equal(result.usage.inputTokens, 4);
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
        ? n === 1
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

test('a paraphrased creative request is understood before writing without changing its original wording or tools', async t => {
  const hub = await modelHubFixture();
  t.after(hub.close);
  const gateway = new ModelHubGateway({ apiKey: 'test', baseURL: hub.baseURL });
  const author =
    '把这段接下去。出门的那位别回屋，留下的那位也别替他拿东西。不要分析，只给正文。\n甲走出屋子，把钥匙交给乙；乙留在屋内。';
  hub.state.onRequest = body => {
    if (body.messages[0]?.content?.includes('[altflow-creative-task]')) {
      const input = JSON.parse(body.messages.at(-1).content);
      const source = input.sources.find(s => s.role === 'user' && s.text === author);
      const evidence = [{ source: source.id, quote: '出门的那位别回屋，留下的那位也别替他拿东西。' }];
      hub.state.replyParts = [
        JSON.stringify({
          goal: '承接两人的不同状态写下一段',
          creative: true,
          deliverables: [
            { description: '只给续写正文', evidence: [{ source: source.id, quote: '不要分析，只给正文。' }] },
          ],
          constraints: [{ description: '甲在屋外，乙在屋内，不转移钥匙', evidence }],
          decisions: [],
          state: [],
          materials: [
            { source: source.id, quote: '甲走出屋子，把钥匙交给乙；乙留在屋内。', label: '当前稿', usage: 'current' },
          ],
          review: { requested: false, only: false, display: false, edits: false },
          unresolved: [],
        }),
      ];
    } else {
      const text = JSON.stringify(body.messages);
      hub.state.replyParts = body.messages[0]?.content?.includes('[altflow-creative-result]')
        ? [JSON.stringify({ issues: [] })]
        : [text.includes('<current-task>') ? '甲停在街灯下。屋里，乙攥紧钥匙。' : '甲回屋拿走钥匙。'];
    }
  };
  hub.state.onTask = async (_, body) => {
    await hub.state.onRequest(body);
    return JSON.parse(hub.state.replyParts[0]);
  };
  const agent = new Agent({
    id: 'semantic-red',
    name: 'Creator',
    instructions: 'Assist the author.',
    model: 'altflow/deepseek-v4-pro',
    inputProcessors: [scriptReviewProcessor(gateway)],
  });
  new Mastra({ agents: { agent }, gateways: { altflow: gateway } });
  const result = await agent.generate(author);
  assert.equal(result.text, '甲停在街灯下。屋里，乙攥紧钥匙。');
  const writing = hub.state.requests.find(r => !r.body.response_format).body;
  assert.ok(writing.messages.some(m => m.role === 'user' && m.content === author));
});

function planFor(input, overrides = {}) {
  const author = input.sources.filter(s => s.role === 'user').at(-1);
  return {
    goal: '完成作者当前要求',
    creative: true,
    deliverables: [{ description: '交付正文', evidence: [{ source: author.id, quote: author.text }] }],
    constraints: [],
    decisions: [],
    state: [],
    materials: [],
    review: { requested: false, only: false, display: false, edits: false },
    unresolved: [],
    ...overrides,
  };
}
async function semanticFixture(t, handler, options = {}) {
  const hub = await modelHubFixture();
  t.after(hub.close);
  const gateway = new ModelHubGateway({ apiKey: 'test', baseURL: hub.baseURL });
  const storage = new LibSQLStore({ id: 'semantic', url: ':memory:' });
  await storage.init();
  t.after(() => storage.close());
  const memory = new HistoryMemory({
    storage,
    options: {
      lastMessages: Number.MAX_SAFE_INTEGER,
      generateTitle: false,
      semanticRecall: false,
      workingMemory: { enabled: false },
    },
  });
  hub.state.onRequest = body => {
    const kind = body.messages[0]?.content?.includes('[altflow-creative-task]')
      ? 'plan'
      : body.messages[0]?.content?.includes('[altflow-creative-result]')
        ? 'check'
        : body.messages[0]?.content?.includes('[altflow-local-draft]')
          ? 'local'
          : 'execute';
    const input = kind === 'execute' ? undefined : JSON.parse(body.messages.at(-1).content);
    let reply = handler(kind, input, body, hub);
    if (kind === 'check' && (!reply || typeof reply === 'object'))
      reply = {
        constraints: (input.task?.constraints ?? []).map((_, index) => ({
          index,
          status: 'satisfied',
          reason: 'Fixture checks this author requirement against the actual result.',
        })),
        ...(reply ?? { issues: [] }),
      };
    hub.state.replyParts = [
      typeof reply === 'string' ? reply : JSON.stringify(reply ?? (kind === 'check' ? { issues: [] } : planFor(input))),
    ];
  };
  hub.state.onTask = async (_, body) => {
    await hub.state.onRequest(body);
    return JSON.parse(hub.state.replyParts[0]);
  };
  const agent = new Agent({
    id: 'creator-agent',
    name: 'Creator',
    instructions: 'Assist the author.',
    model: 'altflow/deepseek-v4-pro',
    memory,
    tools: options.tools,
    inputProcessors: [...(options.processors ?? []), scriptReviewProcessor(gateway, options.files)],
    defaultOptions: options.defaultOptions,
  });
  new Mastra({ agents: { agent }, storage, gateways: { altflow: gateway } });
  return { agent, hub, storage };
}
for (const mode of ['generate', 'stream', 'signal'])
  test(mode + ' preserves corrections, candidate status, original history and both requested deliverables', async t => {
    const old = '稿一，简宁已离开诊所。';
    const correction = '上一稿的位置改了，简宁留在诊所。你提议的失忆先不采用。';
    const request = '先说清现在采用什么，再给我一段她等医生的戏，别把失忆写进去。';
    let planned = false;
    const f = await semanticFixture(t, (kind, input, body) => {
      if (kind === 'plan') {
        assert.ok(input.sources.some(s => s.text === old));
        assert.ok(input.sources.some(s => s.text === correction));
        assert.ok(input.sources.some(s => s.role === 'assistant' && s.text === '可以让她失忆。'));
        const source = input.sources.find(s => s.text === correction);
        planned = true;
        return planFor(input, {
          constraints: [{ description: '留在诊所，失忆未采用', evidence: [{ source: source.id, quote: correction }] }],
        });
      }
      if (kind === 'execute') {
        const context = JSON.stringify(body.messages);
        assert.match(context, /留在诊所，失忆未采用/);
        return '采用她留在诊所的修改，失忆仍是未采用建议。\n简宁坐在门边，听见医生叫下一个名字。';
      }
    });
    const memoryStore = await f.storage.getStore('memory');
    await memoryStore.saveThread({
      thread: { id: 'history', resourceId: 'owner', title: 'history', createdAt: new Date(), updatedAt: new Date() },
    });
    await memoryStore.saveMessages({
      messages: [old, '可以让她失忆。', correction].map((text, i) => ({
        id: 'm' + i,
        role: i === 1 ? 'assistant' : 'user',
        threadId: 'history',
        resourceId: 'owner',
        createdAt: new Date(1700000000000 + i),
        content: { format: 2, parts: [{ type: 'text', text }] },
      })),
    });
    let result;
    if (mode === 'signal') {
      const admission = await f.agent.sendSignal(
        createSignal({ id: 'next', type: 'user-message', tagName: 'user', contents: request }),
        {
          resourceId: 'owner',
          threadId: 'history',
          ifIdle: { streamOptions: { memory: { thread: 'history', resource: 'owner' } } },
        },
      ).accepted;
      result = admission.output;
      await result.consumeStream();
    } else {
      result = await f.agent[mode](request, { memory: { thread: 'history', resource: 'owner' } });
      if (mode === 'stream') await result.consumeStream();
    }
    const text = await result.text;
    assert.ok(planned);
    assert.match(text, /采用她留在诊所/);
    assert.match(text, /简宁坐在门边/);
    const saved = await memoryStore.listMessages({ threadId: 'history', perPage: false });
    assert.equal(saved.messages.find(m => m.id === 'm0').content.parts[0].text, old);
    assert.ok(!saved.messages.some(m => JSON.stringify(m).includes('<current-task>')));
  });

test('fabricated task evidence does not become an author constraint or disable tools', async t => {
  const { agent, hub } = await semanticFixture(t, (kind, input, body) => {
    if (kind === 'plan')
      return planFor(input, {
        constraints: [{ description: '伪造要求', evidence: [{ source: 's0', quote: '作者从未说过的话' }] }],
      });
    if (kind === 'execute') {
      assert.doesNotMatch(JSON.stringify(body.messages), /伪造要求|<current-task>/);
      return '按原始要求继续。';
    }
  });
  assert.equal((await agent.generate('续上我刚才那段对话。')).text, '按原始要求继续。');
  assert.equal(hub.state.requests.length, 3, 'invalid task evidence must not disable independent result checking');
});

for (const mode of ['generate', 'stream'])
  test(
    mode + ' can execute a real authorized tool after semantic understanding and counts every model call',
    async t => {
      const { createTool } = await import('@mastra/core/tools');
      const { z } = await import('zod');
      const { mkdtemp, writeFile, readFile, rm } = await import('node:fs/promises');
      const { tmpdir } = await import('node:os');
      const { join } = await import('node:path');
      const dir = await mkdtemp(join(tmpdir(), 'semantic-save-'));
      t.after(() => rm(dir, { recursive: true, force: true }));
      const path = join(dir, '稿.md');
      const tool = createTool({
        id: 'save_draft',
        description: 'Save the requested draft',
        inputSchema: z.object({ text: z.string() }),
        execute: async ({ text }) => {
          await writeFile(path, text);
          return { saved: true };
        },
      });
      const { agent, hub } = await semanticFixture(
        t,
        (kind, input) => (kind === 'plan' ? planFor(input) : kind === 'execute' ? '已保存。' : undefined),
        { tools: { save_draft: tool } },
      );
      let calls = 0;
      hub.state.nextToolCall = () =>
        ++calls === 1 ? { name: 'save_draft', args: { text: '她把伞留在门外。' } } : undefined;
      const result = await agent[mode]('写一段她回家的戏并保存。', { maxSteps: 3 });
      if (mode === 'stream') await result.consumeStream();
      assert.equal(await readFile(path, 'utf8'), '她把伞留在门外。');
      assert.equal(await result.text, '已保存。');
      assert.equal((await result.usage).inputTokens, hub.state.requests.length);
      assert.ok(
        hub.state.requests
          .filter(r => !r.body.response_format)
          .every(r => r.body.tools.some(t => t.function.name === 'save_draft')),
      );
    },
  );

for (const repaired of [true, false])
  test(
    'a grounded result check reuses the full task and independently verifies its revision, repaired=' + repaired,
    async t => {
      let writes = 0;
      const author = '写她在门外等候，不要回到屋内。';
      const { agent, storage } = await semanticFixture(t, (kind, input) => {
        if (kind === 'plan') return planFor(input);
        if (kind === 'execute') return ++writes === 1 || !repaired ? '她回到屋内坐下。' : '她在门外等候，雨停了。';
        const source = input.sources.find(s => s.text === author);
        return {
          issues: input.answer.includes('屋内')
            ? [
                {
                  requirement: { source: source.id, quote: '不要回到屋内。' },
                  excerpt: '她回到屋内坐下。',
                  kind: 'contradiction',
                  description: '违背作者要求',
                },
              ]
            : [],
        };
      });
      const result = await agent.generate(author, { memory: { thread: 'repair', resource: 'owner' } });
      assert.equal(writes, 2);
      assert.doesNotMatch(result.text, /她回到屋内坐下/);
      assert.match(result.text, repaired ? /门外等候/ : /尚未完成交付/);
      const saved = await (await storage.getStore('memory')).listMessages({ threadId: 'repair', perPage: false });
      assert.ok(!JSON.stringify(saved.messages).includes('她回到屋内坐下'));
    },
  );

test('a user manuscript carried by the task record remains quotable while internal references remain protected', async t => {
  const { internalReferencePolicy } = await import('../src/mastra/agents/internal-reference-policy.ts');
  const manuscript = '这是一段来自作者的原始故事材料。'.repeat(14);
  const { agent, hub } = await semanticFixture(t, (kind, input) =>
    kind === 'plan' ? planFor(input) : kind === 'execute' ? manuscript : undefined,
  );
  const author = '请直接引用这段稿件，不保存。\n' + manuscript;
  const result = await agent.generate(author, { instructions: 'Assist the author.\n' + internalReferencePolicy });
  assert.equal(result.text, manuscript);
  assert.ok(
    hub.state.requests.some(r => !r.body.response_format && JSON.stringify(r.body.messages).includes('<current-task>')),
  );
});

test('an answered question rebuilds the task from the actual answer, not the offered alternatives', async t => {
  const { createTool } = await import('@mastra/core/tools');
  const { z } = await import('zod');
  let resumed = false;
  const ask = createTool({
    id: 'ask_user',
    description: 'Ask which direction is adopted',
    inputSchema: z.object({ question: z.string() }),
    execute: async () => ({ answer: '保留母女关系，取消失忆。', isError: false }),
  });
  const { agent, hub } = await semanticFixture(
    t,
    (kind, input) => {
      if (kind === 'plan') {
        const answer = input.sources.find(s => s.role === 'user' && s.text.includes('保留母女关系'));
        if (answer) {
          resumed = true;
          assert.doesNotMatch(answer.text, /换成姐妹|question/);
          return planFor(input, {
            constraints: [
              {
                description: '保留母女关系，取消失忆',
                evidence: [{ source: answer.id, quote: '保留母女关系，取消失忆。' }],
              },
            ],
          });
        }
        return planFor(input);
      }
      if (kind === 'execute') return '母亲认出女儿，放下了手里的杯子。';
    },
    { tools: { ask_user: ask } },
  );
  let n = 0;
  hub.state.nextToolCall = () =>
    ++n === 1 ? { name: 'ask_user', args: { question: '保留母女关系还是换成姐妹？是否失忆？' } } : undefined;
  const result = await agent.generate('先确定关系，再写一句相认的戏。', { maxSteps: 3 });
  assert.ok(resumed);
  assert.match(result.text, /母亲认出女儿/);
});

test('a file edit invalidates previously assembled full reads before the next task understanding', async t => {
  const { createTool } = await import('@mastra/core/tools');
  const { z } = await import('zod');
  const { store } = await setup(t);
  const path = '/uploads/最新稿.md';
  await store.write('alice', path, Buffer.from('甲在屋内。'));
  const docs = createDocumentTools(new OfficeReader(store));
  let afterEdit = false;
  const edit = createTool({
    id: 'edit_file',
    description: 'Edit the existing draft',
    inputSchema: z.object({ path: z.string() }),
    execute: async () => {
      await store.write('alice', path, Buffer.from('甲已走到街上。'));
      afterEdit = true;
      return 'Replaced 1 occurrence';
    },
  });
  const { agent, hub } = await semanticFixture(
    t,
    (kind, input) => {
      if (kind === 'plan') {
        if (afterEdit) assert.equal(input.documents, undefined, 'the read before a successful edit is stale');
        return planFor(input);
      }
      if (kind === 'execute') return '已按当前文件修改。';
    },
    { tools: { ...docs.tools, edit_file: edit }, processors: [docs.processor] },
  );
  let step = 0;
  hub.state.nextToolCall = () =>
    [
      { name: 'read_document', args: { path } },
      { name: 'edit_file', args: { path } },
    ][step++];
  await agent.generate('读取并修改这份稿子。', {
    requestContext: context('alice'),
    memory: { thread: 'edit', resource: 'altflow:alice' },
    maxSteps: 4,
  });
  assert.ok(afterEdit);
});

for (const mode of ['generate', 'stream', 'signal'])
  test(
    mode + ' saves actual short manuscripts once without rebuilding the author task or appending reconciliation',
    async t => {
      const { ConversationFiles } = await import('../src/mastra/services/conversation-files.ts');
      const { createSaveProjectDocumentTool } = await import('../src/mastra/tools/save-project-document.ts');
      const { taskFinalization } = await import('../src/mastra/agents/task-finalization.ts');
      const { store } = await setup(t);
      const files = new ConversationFiles(store);
      const manuscript = '1-1 岔路口\n△林夏带走地图，朋友留在岔路口。';
      let plans = 0,
        checks = 0,
        executions = 0;
      const f = await semanticFixture(
        t,
        (kind, input, body) => {
          if (kind === 'plan') {
            plans++;
            return planFor(input, {
              decisions: [
                {
                  description: '把待审内容误作决定',
                  evidence: [{ source: input.sources[0].id, quote: input.sources[0].text }],
                },
              ],
              state: [
                {
                  description: '无依据的人物位置摘要',
                  evidence: [{ source: input.sources[0].id, quote: input.sources[0].text }],
                },
              ],
            });
          }
          if (kind === 'check') {
            checks++;
            assert.equal(input.artifacts.length, 1);
            assert.equal(input.artifacts[0].text, manuscript);
            assert.equal(input.task.decisions, undefined);
            assert.equal(input.task.state, undefined);
            return { issues: [] };
          }
          executions++;
          assert.doesNotMatch(JSON.stringify(body.messages), /误作决定|无依据的人物位置摘要|altflow-task-finalization/);
          return '已保存。';
        },
        { tools: { save_project_document: createSaveProjectDocumentTool(files) }, files },
      );
      let toolSteps = 0;
      f.hub.state.nextToolCall = () =>
        ++toolSteps === 1
          ? {
              name: 'save_project_document',
              args: { path: '/projects/短场景/正文.md', purpose: 'script', content: manuscript },
            }
          : undefined;
      const options = {
        memory: { thread: 'save-' + mode, resource: 'altflow:alice' },
        requestContext: context('alice'),
        maxSteps: 5,
        onIterationComplete: taskFinalization(f.storage),
      };
      await files.run({ owner: 'alice', root: 'save-' + mode }, async () => {
        let output;
        if (mode === 'signal') {
          output = (
            await f.agent.sendSignal(
              createSignal({
                id: 'save',
                type: 'user-message',
                tagName: 'user',
                contents: '只保存短场景，不扩写成整集。',
              }),
              { resourceId: 'altflow:alice', threadId: 'save-' + mode, ifIdle: { streamOptions: options } },
            ).accepted
          ).output;
          await output.consumeStream();
        } else {
          output = await f.agent[mode]('只保存短场景，不扩写成整集。', options);
          if (mode === 'stream') await output.consumeStream();
        }
        assert.equal(await output.text, '已保存。');
        const saved = await files.list('alice');
        assert.equal(saved.length, 1);
        assert.equal((await files.read('alice', saved[0].path)).toString(), manuscript);
      });
      assert.equal(plans, 1, 'save results update execution facts without reinterpreting author intent');
      assert.equal(checks, 1);
      assert.equal(executions, 2);
    },
  );

for (const failure of ['invalid-response', 'unmatched-evidence'])
  test('an unverifiable result check is retried rather than treated as an all-clear: ' + failure, async t => {
    let checks = 0;
    const f = await semanticFixture(t, (kind, input) => {
      if (kind === 'plan') return planFor(input);
      if (kind === 'execute') return '她在门外等候。';
      checks++;
      return checks === 1
        ? failure === 'invalid-response'
          ? 'not-json'
          : {
              issues: [
                {
                  requirement: { source: 'missing', quote: '并不存在' },
                  excerpt: '她在门外等候。',
                  kind: 'contradiction',
                  description: '无法定位',
                },
              ],
            }
        : { issues: [] };
    });
    assert.equal((await f.agent.generate('写她在门外等候。')).text, '她在门外等候。');
    assert.equal(checks, 2);
  });

test('a constrained read-only review reuses grounded evidence while honoring the requested answer form', async t => {
  const author = '只用两句话判断有没有明确冲突，不改写、不保存。\n1-1 门口\n△她放下书包，转身接电话。';
  let reviewCalls = 0;
  const f = await semanticFixture(t, (kind, input, body) => {
    if (kind === 'plan') {
      const source = input.sources.find(s => s.text === author);
      return planFor(input, {
        constraints: [
          {
            description: '两句话，只分析',
            evidence: [{ source: source.id, quote: '只用两句话判断有没有明确冲突，不改写、不保存。' }],
          },
        ],
        materials: [
          { source: source.id, quote: '1-1 门口\n△她放下书包，转身接电话。', label: '当前稿', usage: 'current' },
        ],
        review: { requested: true, only: true, display: true, edits: false },
      });
    }
    if (kind === 'check') return { issues: [] };
    if (body.response_format) {
      reviewCalls++;
      return { basis: ['她放下书包，转身接电话。'], findings: [] };
    }
    assert.match(JSON.stringify(body.messages), /reviewEvidence/);
    return '未发现明确冲突。放下书包后接电话正常承接。';
  });
  assert.equal((await f.agent.generate(author)).text, '未发现明确冲突。放下书包后接电话正常承接。');
  assert.equal(reviewCalls, 1);
});

test('a later author turn does not inherit files as newly delivered artifacts', async t => {
  const { ConversationFiles } = await import('../src/mastra/services/conversation-files.ts');
  const { createSaveProjectDocumentTool } = await import('../src/mastra/tools/save-project-document.ts');
  const { store } = await setup(t);
  const files = new ConversationFiles(store);
  let turn = 0;
  const f = await semanticFixture(
    t,
    (kind, input) => {
      if (kind === 'plan') return planFor(input);
      if (kind === 'check') {
        assert.equal(input.artifacts.length, turn === 0 ? 1 : 0);
        return { issues: [] };
      }
      return turn === 0 ? '已保存。' : '只讨论，不改写。';
    },
    { tools: { save_project_document: createSaveProjectDocumentTool(files) }, files },
  );
  let steps = 0;
  f.hub.state.nextToolCall = () =>
    ++steps === 1
      ? {
          name: 'save_project_document',
          args: { path: '/projects/片段/正文.md', purpose: 'script', content: '1-1 门口\n△她放下书包。' },
        }
      : undefined;
  await files.run({ owner: 'alice', root: 'artifact-turn' }, async () => {
    const options = {
      memory: { thread: 'artifact-turn', resource: 'altflow:alice' },
      requestContext: context('alice'),
      maxSteps: 4,
    };
    assert.equal((await f.agent.generate('保存这个片段。', options)).text, '已保存。');
    turn++;
    assert.equal((await f.agent.generate('现在只讨论这个片段。', options)).text, '只讨论，不改写。');
  });
});

test('an empty issue list cannot pass while author constraints have not been checked', async t => {
  let checks = 0;
  const f = await semanticFixture(t, (kind, input) => {
    if (kind === 'plan') {
      const source = input.sources.find(s => s.role === 'user');
      return planFor(input, {
        constraints: [{ description: '只给一句正文', evidence: [{ source: source.id, quote: source.text }] }],
      });
    }
    if (kind === 'execute') return '她推开门。';
    checks++;
    return checks === 1 ? { constraints: [], issues: [] } : undefined;
  });
  assert.equal((await f.agent.generate('只给一句正文。')).text, '她推开门。');
  assert.equal(checks, 2);
});

test('a disputed ending and an unverified replacement cannot become the starting point of either continuation', async t => {
  const lines = ['亮灯线，门卫留在楼上。', '熄灯线，门卫走出大楼。', '合流时他仍在楼上。'];
  const request = '先审读合流，再从两个选择各续一句。';
  const author = [request, ...lines].join('\n');
  let writing, checked;
  const singles = [];
  const f = await semanticFixture(t, (kind, input, body) => {
    if (kind === 'plan') {
      const source = input.sources.find(s => s.text === author).id;
      return planFor(input, {
        constraints: [{ description: '审读和续写', evidence: [{ source, quote: request }] }],
        materials: [{ source, quote: lines.join('\n'), label: '原文', usage: 'current' }],
        review: { requested: true, only: false, display: true, edits: false },
        deliverables: [
          {
            description: '分别续写',
            evidence: [{ source, quote: request }],
            mode: 'continue',
            units: lines.slice(0, 2).map(quote => [{ material: 0, quote, heading: quote.slice(0, 4) }]),
          },
        ],
      });
    }
    if (kind === 'local') {
      singles.push({ input, tools: body.tools });
      return input.passages.includes('门卫留在楼上。') ? '门卫推开窗。' : '门卫拦了辆车。';
    }
    if (kind === 'check') {
      checked = input;
      return {
        issues: [],
        readings: ['门卫推开窗。', '门卫拦了辆车。'].map((excerpt, index) => ({
          counterexample: '',
          index,
          excerpt,
          status: 'satisfied',
          reason: '动作可从该处开始',
        })),
      };
    }
    if (body.response_format) {
      if (JSON.parse(body.messages.at(-1).content).pairs)
        return {
          checks: [
            {
              decision: 'confirmed',
              reason: '熄灯线已经离开。',
              replacement: { before: lines[2], after: '门卫偷偷折返。' },
            },
          ],
        };
      return { basis: [], findings: [{ kind: 'conflict', first: lines[1], second: lines[2] }] };
    }
    writing = body.messages.find(m => m.role === 'system' && m.content.includes('<current-task>'))?.content;
    return '熄灯线已经离开，合流不成立。\n门卫推开窗。\n门卫拦了辆车。';
  });
  const result = await f.agent.generate(author);
  assert.equal(result.usage.inputTokens, f.hub.state.requests.length);
  assert.equal(singles.length, 2);
  assert.deepEqual(singles.flatMap(r => r.input.passages).sort(), ['门卫留在楼上。', '门卫走出大楼。'].sort());
  for (const { input, tools } of singles) {
    assert.equal(tools?.length ?? 0, 0);
    assert.equal(input.passages.length, 1);
    assert.ok(!JSON.stringify(input).includes(lines[2]));
    assert.ok(!JSON.stringify(input).includes(request));
  }
  assert.doesNotMatch(writing, /偷偷折返/);
  const data = JSON.parse(writing.split('<current-task>')[1].split('</current-task>')[0]);
  assert.match(JSON.stringify(data.reviewEvidence), /熄灯线已经离开/);
  assert.deepEqual(
    data.readings.map(r => r.localDraft),
    ['门卫推开窗。', '门卫拦了辆车。'],
  );
  assert.ok(!JSON.stringify(checked.readings).includes('门卫拦了辆车。'));
  for (const scope of [data.readings, checked.readings]) {
    assert.deepEqual(
      scope.map(item => item.passages.map(p => p.quote)),
      [[lines[0]], [lines[1]]],
    );
  }
});

test('a quote from a different draft cannot be used as evidence for the selected version', async t => {
  const request = '仅比较新版，旧稿已弃用。';
  const old = '旧稿，船已起航。',
    current = '新稿，船仍在港口。';
  const author = [request, old, current].join('\n');
  let writing;
  const f = await semanticFixture(t, (kind, input, body) => {
    if (kind === 'plan') {
      const source = input.sources.find(s => s.text === author).id;
      return planFor(input, {
        materials: [
          { source, quote: current, label: '新稿', usage: 'current' },
          { source, quote: old, label: '旧稿', usage: 'superseded' },
        ],
        deliverables: [
          {
            description: '比较',
            evidence: [{ source, quote: request }],
            mode: 'compare',
            units: [[{ material: 0, quote: old }], [{ material: 1, quote: old }]],
          },
        ],
      });
    }
    if (kind === 'execute') {
      writing = body.messages;
      return '新稿只说明船还在港口。';
    }
  });
  await f.agent.generate(author);
  assert.ok(writing.some(m => m.role === 'user' && m.content === author));
  assert.ok(!writing.some(m => m.role === 'system' && m.content.includes(old)));
});

test('a missed draft in the first audit does not use up the correction for a later grounded overstatement', async t => {
  const author = '请比较两稿各自写出的影响。';
  const texts = ['甲稿，通知送到了。', '乙稿，对方回信答应了。'];
  const bad = '甲稿的收件人没有答应。',
    good = '甲稿只写收到通知，是否答应还不清楚。',
    second = '乙稿的回应更明确。';
  let localCalls = 0;
  let checks = 0,
    writes = 0,
    plans = 0;
  const f = await semanticFixture(t, (kind, input) => {
    if (kind === 'plan') {
      const source = input.sources.find(s => s.role === 'user').id;
      return planFor(input, {
        review: { requested: true, display: true, only: true, edits: false },
        materials: texts.map(quote => ({ source, quote, label: quote.slice(0, 2), usage: 'reference' })),
        deliverables: [
          {
            description: '逐稿比较',
            mode: 'compare',
            evidence: [{ source, quote: author }],
            units: ++plans === 1 ? [] : texts.map((quote, material) => [{ material, quote }]),
          },
        ],
      });
    }
    if (kind === 'local') {
      localCalls++;
      return input.passages[0];
    }
    if (kind === 'execute') return (++writes === 1 ? bad : good) + '\n' + second;
    checks++;
    const ok = {
      index: 1,
      span: input.spans?.length - 1,
      sourceScope: '答复',
      answerScope: '明确答复',
      subject: 'presentation',
      supported: true,
      reason: '明确写了答复',
    };
    if (checks === 1) return { issues: [], readings: [ok] };
    const supported = !input.answer.includes(bad);
    return {
      issues: [],
      readings: [
        ok,
        {
          index: 0,
          span: 0,
          sourceScope: '通知送到',
          answerScope: supported ? '是否答应未交代' : '没有答应',
          revision: supported ? '' : good.slice(0, -1),
          subject: supported ? 'presentation' : 'story',
          supported,
          reason: supported ? '没有替人物决定' : '未交代不表示否定',
        },
      ],
    };
  });
  const result = await f.agent.stream([author, ...texts].join('\n'));
  await result.consumeStream();
  assert.equal(await result.text, good + '\n' + second);
  assert.equal(writes, 1);
  assert.equal(localCalls, 0);
  assert.equal(checks, 3);
  assert.equal(plans, 2);
});

test('route headings stay out of the action while real actors with the same names are preserved', async t => {
  const request = '各续一句。',
    lines = ['甲、乙递给甲一封信。', '乙、甲将信退给乙。'];
  const inputs = [];
  const f = await semanticFixture(t, (kind, input) => {
    if (kind === 'plan') {
      const source = input.sources.find(s => s.role === 'user').id;
      return planFor(input, {
        deliverables: [
          {
            mode: 'continue',
            description: '各续一句',
            evidence: [{ source, quote: request }],
            units: lines.map(quote => [{ material: 0, quote, heading: quote.slice(0, 2) }]),
          },
        ],
        materials: [{ source, quote: lines.join('\n'), usage: 'current', label: '两条路线' }],
      });
    }
    if (kind === 'local') {
      inputs.push(...input.passages);
      return '收到信的人拆开了信。';
    }
    if (kind === 'execute') return '甲拆开信。乙收好信。';
    return {
      readings: ['甲拆开信。', '乙收好信。'].map((excerpt, index) => ({
        index,
        status: 'satisfied',
        excerpt,
        counterexample: '',
        reason: '收件人一致',
      })),
      issues: [],
    };
  });
  await f.agent.generate([request, ...lines].join('\n'));
  assert.deepEqual(inputs.sort(), ['乙递给甲一封信。', '甲将信退给乙。'].sort());
});
