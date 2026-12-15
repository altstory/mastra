import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Mastra } from '@mastra/core/mastra';
import { Agent } from '@mastra/core/agent';
import { createTool } from '@mastra/core/tools';
import { z } from 'zod';
import { ToolInputRecovery } from '../src/mastra/agents/tool-input-recovery.ts';
import { ModelHubGateway } from '../src/mastra/modelhub-gateway.ts';
import { modelHubFixture } from './modelhub-fixture.mjs';
import { createCreatorQuestionTool } from '../src/mastra/tools/creator-question.ts';
import { creativeWorkTool } from '../src/mastra/tools/creative-work.ts';
import { context, fixture } from './tool-fixture.mjs';

test('invalid input retries are bounded, never execute a guessed reference, and preserve streamed text', async t => {
  const f = await fixture(t);
  const hub = await modelHubFixture();
  t.after(hub.close);
  const gateway = new ModelHubGateway({ apiKey: 'fixture', baseURL: hub.baseURL });
  let executed = 0;
  let attempts = 0;
  hub.state.nextToolCall = () => ({
    id: 'invalid-' + ++attempts,
    name: 'ask_user',
    rawArguments: '{"question":"继续吗？","previewId" string="true">work-abc"}',
  });
  hub.state.toolPrelude = '正在准备确认问题。';
  hub.state.replyParts = ['问题卡片创建失败，请直接回复你的选择。'];
  const agent = new Agent({
    id: 'input-recovery',
    name: 'Recovery',
    instructions: 'Ask a question.',
    model: await gateway.resolveLanguageModel({ modelId: 'deepseek-v4-pro' }),
    memory: f.memory,
    inputProcessors: [new ToolInputRecovery()],
    tools: {
      ask_user: createTool({
        id: 'ask_user',
        description: 'Ask',
        inputSchema: z.object({
          question: z.string(),
          previewId: z
            .string()
            .regex(/^work-[a-f0-9]{32}$/)
            .optional(),
        }),
        execute: async () => {
          executed++;
          return { ok: true };
        },
      }),
    },
  });
  const output = await agent.stream('继续', { memory: { thread: 'recovery-test', resource: 'alice' }, maxSteps: 8 });
  const chunks = [];
  for await (const chunk of output.fullStream) chunks.push(chunk);
  assert.equal(executed, 0);
  assert.equal(
    hub.state.requests[0].body.tools.find(t => t.function.name === 'ask_user').function.parameters.properties.previewId,
    false,
  );
  assert.equal(hub.state.requests.filter(r => r.body.tools?.some(t => t.function.name === 'ask_user')).length, 3);
  assert.ok(hub.state.requests.length <= 4);
  assert.match(await output.text, /问题卡片创建失败/);
  assert.ok(
    chunks.some(c => c.type === 'data-creator-tool-input-recovery' && c.data.status === 'exhausted'),
    JSON.stringify(chunks.filter(c => c.type.startsWith('data-'))),
  );
  const saved = await f.memory.recall({ threadId: 'recovery-test', resourceId: 'alice', perPage: 100 });
  assert.ok(saved.messages.flatMap(m => m.content.parts).some(p => p.type === 'data-creator-tool-input-recovery'));
});

test('text is observable before the final tool-argument fragment arrives', async t => {
  const hub = await modelHubFixture();
  t.after(hub.close);
  const gate = Promise.withResolvers();
  t.after(() => gate.resolve());
  hub.state.toolCall = { name: 'ask_user', args: { question: '继续吗？' } };
  hub.state.toolPrelude = '已经生成的正文。';
  hub.state.toolArgumentParts = ['{"question":', '"继续吗？"}'];
  let blocked = false;
  hub.state.afterToolFragment = async () => {
    if (!blocked) {
      blocked = true;
      await gate.promise;
    }
  };
  const gateway = new ModelHubGateway({ apiKey: 'fixture', baseURL: hub.baseURL });
  const model = await gateway.resolveLanguageModel({ modelId: 'deepseek-v4-pro' });
  const response = await model.doStream({
    prompt: [{ role: 'user', content: [{ type: 'text', text: '继续' }] }],
    tools: [
      {
        type: 'function',
        name: 'ask_user',
        inputSchema: { type: 'object', properties: { question: { type: 'string' } }, required: ['question'] },
      },
    ],
  });
  const reader = response.stream.getReader();
  const chunks = [];
  const deadline = AbortSignal.timeout(3000);
  while (!chunks.some(c => c.type === 'text-delta')) {
    const result = await Promise.race([
      reader.read(),
      new Promise((_, reject) =>
        deadline.addEventListener('abort', () => reject(new Error('text buffered behind tool arguments')), {
          once: true,
        }),
      ),
    ]);
    chunks.push(result.value);
  }
  assert.equal(chunks.find(c => c.type === 'text-delta').delta, hub.state.toolPrelude);
  assert.ok(!chunks.some(c => c.type === 'tool-call'));
  gate.resolve();
  for (;;) {
    const r = await reader.read();
    if (r.done) break;
    chunks.push(r.value);
  }
  assert.deepEqual(
    chunks.filter(c => c.type === 'tool-call').map(c => JSON.parse(c.input)),
    [{ question: '继续吗？' }],
  );
});

test(
  'a corrected reference can create and resume a real persisted question without replaying successful work',
  { timeout: 10000 },
  async t => {
    const f = await fixture(t);
    const hub = await modelHubFixture();
    t.after(hub.close);
    const gateway = new ModelHubGateway({ apiKey: 'fixture', baseURL: hub.baseURL });
    let calls = 0;
    hub.state.nextToolCall = body => {
      calls++;
      if (calls === 1)
        return {
          id: 'show-once',
          name: 'show_creative_work',
          args: { work: { kind: 'excerpt', title: '方案', text: '甲走进雨中。' } },
        };
      const shown = body.messages
        .filter(m => m.role === 'tool')
        .map(m => {
          try {
            return JSON.parse(m.content);
          } catch {
            return null;
          }
        })
        .find(r => r?.id);
      if (calls === 2)
        return {
          id: 'invalid-reference',
          name: 'ask_user',
          args: { question: '采用吗？', previewId: 'work-' + 'f'.repeat(32) },
        };
      if (calls === 3)
        return { id: 'valid-question', name: 'ask_user', args: { question: '采用吗？', previewId: shown.id } };
    };
    const agent = new Agent({
      id: 'corrected-question',
      name: 'Creator',
      instructions: 'Show a work and ask.',
      model: await gateway.resolveLanguageModel({ modelId: 'deepseek-v4-pro' }),
      memory: f.memory,
      inputProcessors: [new ToolInputRecovery()],
      tools: { show_creative_work: creativeWorkTool, ask_user: createCreatorQuestionTool() },
    });
    new Mastra({ agents: { creator: agent }, storage: f.storage, logger: false });
    const options = {
      requestContext: context('alice'),
      memory: { thread: 'corrected-question', resource: 'altflow:alice' },
      maxSteps: 8,
    };
    const output = await agent.stream('看看方案', options);
    const events = [];
    for await (const event of output.fullStream) events.push(event);
    assert.equal(output.status, 'suspended');
    const question = events.find(e => e.type === 'tool-call-suspended');
    assert.equal(question.payload.toolCallId, 'valid-question');
    assert.ok(
      events.some(
        e =>
          e.type === 'data-creator-tool-input-recovery' &&
          e.data.status === 'recovered' &&
          e.data.replacement === 'valid-question',
      ),
    );
    assert.equal(question.payload.suspendPayload.preview.text, '甲走进雨中。');
    const advertised = hub.state.requests[2].body.tools.find(t => t.function.name === 'ask_user').function.parameters
      .properties.previewId;
    assert.equal(advertised.enum.length, 1);
    assert.equal(advertised.enum[0], 'work-showonce');
    hub.state.replyParts = ['已收到，继续创作。'];
    const resumed = await agent.resumeGenerate('采用', {
      ...options,
      runId: output.runId,
      toolCallId: question.payload.toolCallId,
    });
    assert.match(resumed.text, /已收到/);
    const saved = await f.memory.recall({ threadId: 'corrected-question', resourceId: 'altflow:alice', perPage: 100 });
    assert.equal(
      saved.messages
        .flatMap(m => m.content.parts)
        .filter(p => p.type === 'tool-invocation' && p.toolInvocation.toolName === 'show_creative_work').length,
      1,
    );
  },
);

async function runWrite(t, rawArguments, retry, result = { ok: true }) {
  const f = await fixture(t);
  const hub = await modelHubFixture();
  t.after(hub.close);
  const gateway = new ModelHubGateway({ apiKey: 'fixture', baseURL: hub.baseURL });
  let count = 0;
  hub.state.nextToolCall = () => [{ id: 'broken', name: 'task_write', rawArguments }, retry][count++];
  const writes = [];
  const agent = new Agent({
    id: 'recover-write',
    name: 'Write',
    instructions: 'Write once.',
    model: await gateway.resolveLanguageModel({ modelId: 'deepseek-v4-pro' }),
    memory: f.memory,
    inputProcessors: [new ToolInputRecovery()],
    tools: {
      task_write: createTool({
        id: 'task_write',
        description: 'Write',
        inputSchema: z.object({ content: z.string() }),
        execute: async input => {
          writes.push(input.content);
          return result;
        },
      }),
    },
  });
  const output = await agent.stream('继续', { memory: { thread: 'retry', resource: 'alice' }, maxSteps: 5 });
  const events = [];
  for await (const c of output.fullStream) if (c.type === 'data-creator-tool-input-recovery') events.push(c.data);
  return { writes, events, requests: hub.state.requests };
}

test('a streamed call containing literal JSON executes once without a model correction', async t => {
  const { writes, events, requests } = await runWrite(t, '{"content":"台词 {"结局":"重逢"}"}');
  assert.deepEqual(writes, ['台词 {"结局":"重逢"}']);
  assert.deepEqual(events, []);
  assert.equal(requests.length, 2);
  assert.doesNotMatch(JSON.stringify(requests[1].body.messages), /Tool argument failures/);
});

test('a valid retry that reports an unsuccessful delivery cannot mark the original operation recovered', async t => {
  const { events } = await runWrite(
    t,
    '{"content":123}',
    {
      id: 'refused',
      name: 'task_write',
      args: { content: '未完成的稿件' },
    },
    { delivered: false, issues: [{ message: '缺少分支' }] },
  );
  assert.deepEqual(
    events.map(e => e.status),
    ['retrying'],
  );
});

test('only the next isolated retry can recover a failed call and is recorded once', async t => {
  const { writes, events, requests } = await runWrite(t, '{"content":123}', {
    id: 'corrected',
    name: 'task_write',
    args: { content: '台词「重逢」' },
  });
  assert.deepEqual(writes, ['台词「重逢」']);
  assert.deepEqual(
    events.map(e => [e.call, e.status, e.replacement]),
    [
      ['broken', 'retrying', undefined],
      ['broken', 'recovered', 'corrected'],
    ],
  );
  assert.doesNotMatch(
    JSON.stringify(requests.at(-1).body.messages.filter(m => m.role === 'system')),
    /Tool argument failures/,
  );
});
