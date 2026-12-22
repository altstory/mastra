import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Agent } from '@mastra/core/agent';
import { Mastra } from '@mastra/core/mastra';
import { createTool } from '@mastra/core/tools';
import { z } from 'zod';
import { OutputRecovery } from '../src/mastra/agents/output-recovery.ts';
import { ToolInputRecovery } from '../src/mastra/agents/tool-input-recovery.ts';
import { ModelHubGateway } from '../src/mastra/modelhub-gateway.ts';
import { createSubagentTools } from '../src/mastra/subagents/tools.ts';
import { creativeWorkTool } from '../src/mastra/tools/creative-work.ts';
import { createCreatorQuestionTool } from '../src/mastra/tools/creator-question.ts';
import { modelHubFixture } from './modelhub-fixture.mjs';
import { context, fixture } from './tool-fixture.mjs';

test('Chinese collaboration arguments survive advertised schema checks and JSON repair without a model retry', async t => {
  const f = await fixture(t);
  const hub = await modelHubFixture();
  t.after(hub.close);
  let requests = 0;
  hub.state.nextToolCall = () =>
    ++requests === 1
      ? {
          id: 'chinese-collaborator',
          name: 'subagent',
          rawArguments: '{name:"开头复核",description:"复核第一章",prompt:"Read chapter one."}',
        }
      : undefined;
  const gateway = new ModelHubGateway({ apiKey: 'fixture', baseURL: hub.baseURL });
  const schema = createSubagentTools(f.tree.runtime, 'zh').subagent.inputSchema;
  const executed = [];
  const agent = new Agent({
    id: 'chinese-schema',
    name: 'Creator',
    instructions: 'Ask a collaborator to review.',
    model: await gateway.resolveLanguageModel({ modelId: 'deepseek-v4-pro' }),
    memory: f.memory,
    inputProcessors: [new ToolInputRecovery()],
    tools: {
      subagent: createTool({
        id: 'subagent',
        description: 'Review',
        inputSchema: schema,
        execute: async input => {
          executed.push(input);
          return { ok: true };
        },
      }),
    },
  });
  const output = await agent.stream('复核第一章', {
    memory: { thread: 'chinese-schema', resource: 'alice' },
    maxSteps: 5,
  });
  const events = [];
  for await (const chunk of output.fullStream)
    if (chunk.type === 'data-creator-tool-input-recovery') events.push(chunk.data);
  assert.equal(hub.state.requests[0].body.tools[0].function.parameters.properties.name.type, 'string');
  assert.equal(executed.length, 1);
  assert.equal(executed[0].name, '开头复核');
  assert.equal(requests, 2);
  assert.deepEqual(events, []);
});

for (const mode of ['same', 'different', 'failed', 'mixed']) {
  test(`a misspelled tool is recovered only by its isolated successful correction: ${mode}`, async t => {
    const sameAction = mode !== 'different';
    const f = await fixture(t);
    const hub = await modelHubFixture();
    t.after(hub.close);
    hub.state.allowUnknownTool = true;
    let request = 0;
    hub.state.nextToolCall = () =>
      [
        mode === 'mixed'
          ? [
              { id: 'unknown', name: 'mastr_workspace_edit_file', args: { content: '原操作' } },
              { id: 'neighbor', name: 'mastra_workspace_edit_file', args: { content: '其他成功操作' } },
            ]
          : { id: 'unknown', name: 'mastr_workspace_edit_file', args: { content: '原操作' } },
        { id: 'corrected', name: 'mastra_workspace_edit_file', args: { content: sameAction ? '原操作' : '另一操作' } },
      ][request++];
    const gateway = new ModelHubGateway({ apiKey: 'fixture', baseURL: hub.baseURL });
    const writes = [];
    const agent = new Agent({
      id: 'unknown-recovery',
      name: 'Write',
      instructions: 'Use exact tool names.',
      model: await gateway.resolveLanguageModel({ modelId: 'deepseek-v4-pro' }),
      memory: f.memory,
      inputProcessors: [new ToolInputRecovery()],
      tools: {
        mastra_workspace_edit_file: createTool({
          id: 'mastra_workspace_edit_file',
          description: 'Edit',
          inputSchema: z.object({ content: z.string() }),
          execute: async input => {
            writes.push(input.content);
            return { ok: mode !== 'failed' };
          },
        }),
      },
    });
    const output = await agent.stream('继续', {
      memory: { thread: 'unknown-recovery', resource: 'alice' },
      maxSteps: 5,
    });
    const events = [];
    for await (const chunk of output.fullStream)
      if (chunk.type === 'data-creator-tool-input-recovery') events.push(chunk.data);
    assert.deepEqual(writes, [...(mode === 'mixed' ? ['其他成功操作'] : []), sameAction ? '原操作' : '另一操作']);
    const recovered = events.filter(e => e.status === 'recovered');
    assert.equal(recovered.length, sameAction && mode !== 'failed' ? 1 : 0);
    if (recovered.length) {
      assert.equal(recovered[0].call, 'unknown');
      assert.equal(recovered[0].replacement, 'corrected');
      const saved = await f.memory.recall({ threadId: 'unknown-recovery', resourceId: 'alice', perPage: 100 });
      assert.ok(
        saved.messages
          .flatMap(m => m.content.parts)
          .some(p => p.type === 'data-creator-tool-input-recovery' && p.data.status === 'recovered'),
      );
    }
  });
}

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
    undefined,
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

for (const malformed of ['reference', 'serialized-text'])
  test(
    `a corrected ${malformed} can create and resume a real persisted question without replaying successful work`,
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
            args:
              malformed === 'reference'
                ? { question: '采用吗？', previewId: 'work-' + 'f'.repeat(32) }
                : { question: 'string="true">采用吗？', previewId: shown.id },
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
      assert.equal(question.payload.suspendPayload.question, '采用吗？');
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
      const saved = await f.memory.recall({
        threadId: 'corrected-question',
        resourceId: 'altflow:alice',
        perPage: 100,
      });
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

for (const recover of [true, false]) {
  test(
    'upstream idle stream failures ' +
      (recover ? 'retry without replaying successful writes' : 'stop after two native retries'),
    async t => {
      const f = await fixture(t);
      const hub = await modelHubFixture();
      t.after(hub.close);
      const gateway = new ModelHubGateway({ apiKey: 'fixture', baseURL: hub.baseURL });
      let writes = 0;
      let failures = 0;
      hub.state.streamErrorToolCall = true;
      hub.state.nextToolCall = () =>
        writes === 0 ? { id: 'save-once', name: 'task_write', args: { content: '已保存的第一节' } } : undefined;
      hub.state.streamError = () =>
        writes && (!recover || failures < 1)
          ? (++failures,
            { code: 'UPSTREAM_IDLE_TIMEOUT', type: 'gateway_error', message: 'upstream stream idle deadline exceeded' })
          : undefined;
      const recovery = new OutputRecovery();
      const agent = new Agent({
        id: 'stream-recovery',
        name: 'Stream recovery',
        instructions: 'Save once, then answer.',
        model: await gateway.resolveLanguageModel({ modelId: 'deepseek-v4-pro' }),
        memory: f.memory,
        inputProcessors: [recovery],
        outputProcessors: [recovery],
        errorProcessors: [recovery],
        tools: {
          task_write: createTool({
            id: 'task_write',
            description: 'Save',
            inputSchema: z.object({ content: z.string() }),
            execute: async () => ({ ok: ++writes === 1 }),
          }),
        },
      });
      const output = await agent.stream('继续', {
        memory: { thread: 'stream-recovery', resource: 'alice' },
        maxSteps: 6,
        maxProcessorRetries: 2,
      });
      const events = [];
      for await (const chunk of output.fullStream)
        if (chunk.type === 'data-creator-output-recovery') events.push(chunk.data.status);
      assert.equal(writes, 1);
      assert.equal(failures, recover ? 1 : 3);
      assert.deepEqual(events, recover ? ['retrying', 'recovered'] : ['retrying', 'retrying', 'exhausted']);
      if (recover) assert.equal(await output.text, 'verified');
    },
  );
}

test('rate-limited model streams keep the rate-limit cause through native retries', async t => {
  const f = await fixture(t);
  const hub = await modelHubFixture();
  t.after(hub.close);
  const gateway = new ModelHubGateway({ apiKey: 'fixture', baseURL: hub.baseURL });
  let failures = 0;
  hub.state.streamError = () =>
    failures < 3
      ? (++failures,
        {
          code: 'RATE_LIMITED',
          type: 'rate_limit_error',
          message: 'account cooldown active',
        })
      : undefined;
  const recovery = new OutputRecovery();
  const agent = new Agent({
    id: 'rate-limit-recovery',
    name: 'Rate limit recovery',
    instructions: 'Answer when the model is available.',
    model: await gateway.resolveLanguageModel({ modelId: 'deepseek-v4-pro' }),
    memory: f.memory,
    inputProcessors: [recovery],
    outputProcessors: [recovery],
    errorProcessors: [recovery],
  });
  const output = await agent.stream('继续', {
    memory: { thread: 'rate-limit-recovery', resource: 'alice' },
    maxSteps: 3,
    maxProcessorRetries: 2,
  });
  const events = [];
  for await (const chunk of output.fullStream)
    if (chunk.type === 'data-creator-output-recovery') events.push(chunk.data);
  assert.equal(failures, 3);
  assert.deepEqual(
    events.map(({ attempt, reason, status }) => ({ attempt, reason, status })),
    [
      { attempt: 1, reason: 'rate-limit', status: 'retrying' },
      { attempt: 2, reason: 'rate-limit', status: 'retrying' },
      { attempt: 2, reason: 'rate-limit', status: 'exhausted' },
    ],
  );
});

test('rate-limit recovery ends before tools run and the next model step', async t => {
  const f = await fixture(t);
  const hub = await modelHubFixture();
  t.after(hub.close);
  const gateway = new ModelHubGateway({ apiKey: 'fixture', baseURL: hub.baseURL });
  let failures = 0;
  let writes = 0;
  hub.state.streamError = () => {
    if (failures >= 1) return;
    failures += 1;
    return {
      code: 'RATE_LIMITED',
      type: 'rate_limit_error',
      message: 'account cooldown active',
    };
  };
  hub.state.nextToolCall = () =>
    writes === 0 ? { id: 'save-after-limit', name: 'task_write', args: { content: '限流恢复后保存' } } : undefined;
  const recovery = new OutputRecovery();
  const agent = new Agent({
    id: 'rate-limit-tool-step',
    name: 'Rate limit tool step',
    instructions: 'Save once, then answer.',
    model: await gateway.resolveLanguageModel({ modelId: 'deepseek-v4-pro' }),
    memory: f.memory,
    inputProcessors: [recovery],
    outputProcessors: [recovery],
    errorProcessors: [recovery],
    tools: {
      task_write: createTool({
        id: 'task_write',
        description: 'Save',
        inputSchema: z.object({ content: z.string() }),
        execute: async () => ({ ok: ++writes === 1 }),
      }),
    },
  });
  const output = await agent.stream('继续', {
    memory: { thread: 'rate-limit-tool-step', resource: 'alice' },
    maxSteps: 4,
    maxProcessorRetries: 2,
  });
  const events = [];
  for await (const chunk of output.fullStream)
    if (chunk.type === 'data-creator-output-recovery') events.push(chunk.data.status);
  assert.equal(failures, 1);
  assert.equal(writes, 1);
  assert.deepEqual(events, ['retrying', 'recovered']);
  assert.equal(hub.state.requests.length, 3);
  assert.match(JSON.stringify(hub.state.requests[1].body.messages), /temporarily rate limited/);
  assert.doesNotMatch(JSON.stringify(hub.state.requests[2].body.messages), /temporarily rate limited/);
});

test('a streamed call containing literal JSON executes once without a model correction', async t => {
  const { writes, events, requests } = await runWrite(t, '{"content":"台词 {"结局":"重逢"}"}');
  assert.deepEqual(writes, ['台词 {"结局":"重逢"}']);
  assert.deepEqual(events, []);
  assert.equal(requests.length, 2);
  assert.doesNotMatch(JSON.stringify(requests[1].body.messages), /Failed tool calls/);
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
    /Failed tool calls/,
  );
});

for (const corrected of [true, false]) {
  test(`ledger conflicts ${corrected ? 'recover using the returned revision' : 'stop after two retries without overwriting confirmed facts'}`, async t => {
    const f = await fixture(t);
    const hub = await modelHubFixture();
    t.after(hub.close);
    const gateway = new ModelHubGateway({ apiKey: 'fixture', baseURL: hub.baseURL });
    const tools = { story_ledger_save: f.bundle.tools.story_ledger_save };
    const entry = { kind: 'character', key: '林川', episode: 1, content: '持有账本', revision: 0 };
    await tools.story_ledger_save.execute(
      { project: '雨夜', entries: [entry] },
      {
        requestContext: context('alice'),
        agent: { agentId: 'ledger-recovery', threadId: 'ledger', toolCallId: 'initial' },
      },
    );
    let attempts = 0;
    hub.state.nextToolCall = body => {
      if (!body.tools?.some(tool => tool.function.name === 'story_ledger_save')) return;
      const results = body.messages
        .filter(message => message.role === 'tool')
        .map(message => JSON.parse(message.content));
      if (results.some(result => result.saved)) return;
      const conflict = results.findLast(result => result.code === 'LEDGER_CONFLICT');
      return {
        id: 'ledger-' + ++attempts,
        name: 'story_ledger_save',
        args: {
          project: '雨夜',
          entries: [
            {
              ...entry,
              content: '持有账本，找到缺页',
              revision: corrected && conflict ? conflict.entries[0].revision : 0,
            },
          ],
        },
      };
    };
    const agent = new Agent({
      id: 'ledger-recovery',
      name: 'Ledger recovery',
      instructions: 'Save the confirmed ledger update.',
      model: await gateway.resolveLanguageModel({ modelId: 'deepseek-v4-pro' }),
      memory: f.memory,
      inputProcessors: [new ToolInputRecovery()],
      tools,
    });
    const output = await agent.stream('补充找到缺页的信息', {
      memory: { thread: 'ledger', resource: 'altflow:alice' },
      requestContext: context('alice'),
      maxSteps: 6,
    });
    const events = [];
    for await (const chunk of output.fullStream)
      if (chunk.type === 'data-creator-tool-input-recovery') events.push(chunk.data.status);
    assert.deepEqual(events, corrected ? ['retrying', 'recovered'] : ['retrying', 'retrying', 'exhausted']);
    assert.equal(attempts, corrected ? 2 : 3);
    const read = await f.bundle.tools.story_ledger_read.execute(
      { project: '雨夜' },
      {
        requestContext: context('alice'),
        agent: { agentId: 'ledger-recovery', threadId: 'ledger', toolCallId: 'read' },
      },
    );
    assert.equal(read.entries[0].content, corrected ? '持有账本，找到缺页' : '持有账本');
    assert.equal(read.entries[0].revision, corrected ? 2 : 1);
  });
}
