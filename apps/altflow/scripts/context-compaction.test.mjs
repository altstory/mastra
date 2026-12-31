import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { crc32, deflateSync } from 'node:zlib';
import { Agent } from '@mastra/core/agent';
import { Mastra } from '@mastra/core/mastra';
import { SpanType, TracingEventType } from '@mastra/core/observability';
import { RequestContext, MASTRA_NORMALIZED_USER_KEY } from '@mastra/core/request-context';
import { MastraCompositeStore } from '@mastra/core/storage';
import { createTool } from '@mastra/core/tools';
import { LocalFilesystem, Workspace } from '@mastra/core/workspace';
import { LibSQLStore } from '@mastra/libsql';
import { Memory } from '@mastra/memory';
import { Observability } from '@mastra/observability';
import { z } from 'zod';
import { DisabledRecallMemory } from '../src/mastra/agents/disabled-recall-memory.ts';
import { HistoryMemory } from '../src/mastra/agents/history-memory.ts';
import { OutputRecovery, continueOutputRecovery } from '../src/mastra/agents/output-recovery.ts';
import { scriptReviewProcessor } from '../src/mastra/agents/script-review.ts';
import { configureContextMemory } from '../src/mastra/context-memory.ts';
import { contextPolicy } from '../src/mastra/context-policy.ts';
import { ModelHubGateway } from '../src/mastra/modelhub-gateway.ts';
import { accountMemory } from '../src/mastra/services/account-memory.ts';
import { AccountPreferences } from '../src/mastra/services/account-preferences.ts';
import { modelHubFixture } from './modelhub-fixture.mjs';

const isTask = request => request.body.messages[0]?.content?.includes('[altflow-creative-task]');
const isSummary = request =>
  request.body.messages.at(-1)?.content?.includes('You are now acting as a compaction engine');
async function setup(t, trace = false, persistedOptOut = false, gatewayOptions = {}) {
  const events = [];
  const observability = trace
    ? new Observability({
        configs: {
          default: {
            serviceName: 'context-test',
            exporters: [
              {
                name: 'capture',
                exportTracingEvent: async event => {
                  events.push(event);
                },
                flush: async () => {},
                shutdown: async () => {},
              },
            ],
          },
        },
      })
    : undefined;
  const hub = await modelHubFixture();

  const dir = await mkdtemp(join(tmpdir(), 'context-checkpoint-'));
  const db = new LibSQLStore({
    id: 'isolated',
    url: `file:${join(dir, 'test.db')}`,
  });
  const storage = new MastraCompositeStore({ id: 'test', default: db });
  await storage.init();
  const store = await storage.getStore('memory');
  await store.saveThread({
    thread: {
      id: 'thread',
      resourceId: 'owner',
      title: 'test',
      createdAt: new Date(),
      updatedAt: new Date(),
      metadata: { unrelated: 'keep' },
    },
  });
  const preferences = new AccountPreferences(`file:${join(dir, 'preferences.db')}`, store);
  await preferences.init();
  if (persistedOptOut)
    await preferences.write('owner', 'owner', { kind: 'memory', id: 'creator-agent', patch: { enabled: false } });
  t.after(() => preferences.close());
  const gateway = new ModelHubGateway({ apiKey: 'test', baseURL: hub.baseURL, ...gatewayOptions });
  t.after(async () => {
    await hub.close();
    await storage.close();
    await rm(dir, { recursive: true, force: true });
  });
  const agent = async (
    tools = {},
    modelId = 'deepseek-v4-pro',
    memoryOptions = {},
    agentOptions = {},
    memoryMode = 'dsh',
  ) => {
    const contextMemory = configureContextMemory({ gateway, storage, model: `altflow/${modelId}`, mode: memoryMode });
    const TestMemory = HistoryMemory;
    const recovery = new OutputRecovery({
      lowerReasoning: (model, level, notches) => gateway.lowerReasoningLevel(model, level, notches),
    });
    const instance = new Agent({
      id: 'test',
      name: 'test',
      instructions: 'Preserve the original system instructions.',
      model: await gateway.resolveLanguageModel({ modelId }),
      memory: accountMemory(
        preferences,
        new TestMemory({
          storage,
          options: {
            ...contextMemory.contextOptions,
            semanticRecall: false,
            generateTitle: false,
            ...memoryOptions,
          },
        }),
        new DisabledRecallMemory({ storage, options: { generateTitle: false } }),
      ),
      inputProcessors: [recovery, scriptReviewProcessor(gateway), ...contextMemory.processors],
      outputProcessors: [recovery, ...contextMemory.processors],
      defaultOptions: { onIterationComplete: continueOutputRecovery },
      errorProcessors: contextMemory.processors,
      tools,
      ...agentOptions,
    });
    new Mastra({
      agents: { test: instance },
      storage,
      gateways: { altflow: gateway },
      ...(observability ? { observability } : {}),
    });
    return instance;
  };
  const seed = async (count = 40, size = 21000) => {
    await store.saveMessages({
      messages: Array.from({ length: count }, (_, i) => ({
        id: `old-${i}`,
        threadId: 'thread',
        resourceId: 'owner',
        role: i % 2 ? 'assistant' : 'user',
        createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, i)),
        content: {
          format: 2,
          parts: [
            {
              type: 'text',
              text: `old-${i}: original fact ${'abcd'.repeat(size / 4)}`,
            },
          ],
        },
      })),
    });
  };
  return { hub, store, agent, seed, storage, gateway, events, dir };
}
const options = {
  memory: { thread: 'thread', resource: 'owner' },
  maxSteps: 4,
};

for (const prelude of ['', 'Here is the report summary.']) {
  test(`a cut off document keeps its notice after reloading the thread (${prelude ? 'with' : 'without'} text)`, async t => {
    const { agent, hub, store } = await setup(t);
    let saved = 0;
    const creator = await agent({
      save_project_document: createTool({
        id: 'save_project_document',
        description: 'Save the report.',
        inputSchema: z.object({ content: z.string() }),
        execute: async () => ++saved,
      }),
    });
    hub.state.toolCall = { name: 'save_project_document', rawArguments: '{"content":"Unfinished' };
    hub.state.toolPrelude = prelude;
    hub.state.finishReason = 'length';
    const output = await creator.stream('Write the report.', options);
    const parts = [];
    for await (const part of output.fullStream) parts.push(part);
    assert.ok((await output.text).includes(hub.state.toolPrelude));
    assert.equal(saved, 0);
    assert.ok(parts.some(part => part.type === 'data-creator-output-limit'));
    assert.ok(!parts.some(part => part.type === 'tool-call' || part.type === 'tool-error'));
    const { messages } = await store.listMessages({ threadId: 'thread', resourceId: 'owner' });
    const reply = messages.find(message => message.role === 'assistant');
    assert.ok(reply?.content.parts.some(part => part.type === 'data-creator-output-limit'));
    assert.ok(
      messages.some(message =>
        message.content.parts?.some(
          part =>
            part.type === 'data-creator-output-recovery' &&
            part.data.status === 'exhausted' &&
            part.data.reason === 'output-limit',
        ),
      ),
    );
    if (prelude) assert.ok(reply.content.parts.some(part => part.type === 'text' && part.text === prelude));
    assert.ok(!parts.some(part => part.type === 'error'));
  });
}

test('rate-limited model requests keep their cause through recovery exhaustion', async () => {
  const recovery = new OutputRecovery();
  const state = { runId: 'rate-limited-run' };
  const events = [];
  const error = {
    name: 'AI_APICallError',
    message: 'account cooldown active',
    statusCode: 429,
    codes: ['RATE_LIMITED', 'rate_limit_error'],
  };
  const fail = retryCount =>
    recovery.processAPIError({
      error,
      state,
      retryCount,
      stepNumber: 0,
      steps: [],
      writer: { custom: async event => events.push(event.data) },
    });

  assert.deepEqual(await fail(0), { retry: true });
  assert.deepEqual(await fail(1), { retry: true });
  assert.equal(await fail(2), undefined);
  assert.deepEqual(
    events.map(({ attempt, reason, status }) => ({ attempt, reason, status })),
    [
      { attempt: 1, reason: 'rate-limit', status: 'retrying' },
      { attempt: 2, reason: 'rate-limit', status: 'retrying' },
      { attempt: 2, reason: 'rate-limit', status: 'exhausted' },
    ],
  );
});

test('the latest retry cause replaces an earlier rate-limit cause', async () => {
  const recovery = new OutputRecovery();
  const state = { runId: 'mixed-recovery-run' };
  const events = [];
  const fail = (retryCount, error) =>
    recovery.processAPIError({
      error,
      state,
      retryCount,
      stepNumber: 0,
      steps: [],
      writer: { custom: async event => events.push(event.data) },
    });

  await fail(0, {
    name: 'AI_APICallError',
    message: 'account cooldown active',
    statusCode: 429,
    codes: ['RATE_LIMITED'],
  });
  const transport = {
    name: 'Error',
    code: 'UPSTREAM_STREAM_ERROR',
    message: 'upstream stream closed',
  };
  await fail(1, transport);
  assert.equal(await fail(2, transport), undefined);
  assert.deepEqual(
    events.map(({ attempt, reason, status }) => ({ attempt, reason, status })),
    [
      { attempt: 1, reason: 'rate-limit', status: 'retrying' },
      { attempt: 2, reason: 'transport', status: 'retrying' },
      { attempt: 2, reason: 'transport', status: 'exhausted' },
    ],
  );
});

test('a terminal provider error is not relabeled as rate-limit exhaustion', async () => {
  const recovery = new OutputRecovery();
  const state = { runId: 'terminal-recovery-run' };
  const events = [];
  const fail = (retryCount, error) =>
    recovery.processAPIError({
      error,
      state,
      retryCount,
      stepNumber: 0,
      steps: [],
      writer: { custom: async event => events.push(event.data) },
    });

  await fail(0, {
    name: 'AI_APICallError',
    message: 'account cooldown active',
    statusCode: 429,
    codes: ['RATE_LIMITED'],
  });
  assert.equal(
    await fail(1, {
      name: 'AI_APICallError',
      message: 'invalid api key',
      statusCode: 401,
      codes: ['AUTHENTICATION_FAILED'],
    }),
    undefined,
  );
  assert.deepEqual(
    events.map(({ attempt, reason, status }) => ({ attempt, reason, status })),
    [{ attempt: 1, reason: 'rate-limit', status: 'retrying' }],
  );
});

for (const mode of ['stream', 'generate']) {
  test(`${mode}: a truncated save recovers in the same run and writes only the repaired content`, async t => {
    const { agent, hub, dir } = await setup(t);
    const writes = [];
    const creator = await agent({
      save_project_document: createTool({
        id: 'save_project_document',
        description: 'Save the report.',
        inputSchema: z.object({ content: z.string() }),
        execute: async ({ content }) => {
          await writeFile(join(dir, 'report.md'), content);
          writes.push(content);
          return { saved: true };
        },
      }),
    });
    hub.state.onRequest = () => {
      const attempt = hub.state.requests.filter(request => !isTask(request)).length;
      hub.state.finishReason = attempt === 1 ? 'length' : attempt === 2 ? 'tool_calls' : 'stop';
      hub.state.toolCall =
        attempt === 1
          ? { name: 'save_project_document', rawArguments: '{"content":"Unfinished' }
          : { name: 'save_project_document', args: { content: 'First completed section.' } };
      hub.state.toolPrelude = 'I have a summary.';
    };
    const output = await creator[mode]('Write the report.', options);
    if (mode === 'stream') await output.consumeStream();
    assert.deepEqual(writes, ['First completed section.']);
    assert.equal(hub.state.requests.filter(request => !isTask(request)).length, 3);
    assert.match(
      JSON.stringify(hub.state.requests.filter(request => !isTask(request))[1].body.messages),
      /truncated|截断/,
    );
    assert.match(JSON.stringify(hub.state.requests.filter(request => !isTask(request))[1].body.messages), /sourcePath/);
    assert.equal(await output.finishReason, 'stop');
  });

  test(`${mode}: repeated truncation stops recovery and the next question still works`, async t => {
    const { agent, hub } = await setup(t);
    let executions = 0;
    const creator = await agent({
      save_project_document: createTool({
        id: 'save_project_document',
        description: 'Save the report.',
        inputSchema: z.object({ content: z.string() }),
        execute: async () => ++executions,
      }),
    });
    hub.state.finishReason = 'length';
    hub.state.toolCall = { name: 'save_project_document', rawArguments: '{"content":"Unfinished' };
    const output = await creator[mode]('Write the report.', { ...options, maxSteps: 20 });
    if (mode === 'stream') await output.consumeStream();
    assert.equal(
      hub.state.requests.filter(request => !isTask(request)).length,
      4,
      'two repair attempts and one final explanation',
    );
    assert.equal(executions, 0);
    assert.equal(hub.state.requests.filter(request => !isTask(request))[3].body.tools?.length ?? 0, 0);
    hub.state.finishReason = 'stop';
    hub.state.toolCall = undefined;
    hub.state.replyParts = ['Hello, I can answer your new question.'];
    const next = await creator[mode]('Hello, new topic.', options);
    if (mode === 'stream') await next.consumeStream();
    assert.equal(await next.text, hub.state.replyParts[0]);
    assert.equal(hub.state.requests.filter(request => !isTask(request)).length, 5);
    assert.ok(hub.state.requests.filter(request => !isTask(request))[4].body.tools.length > 0);
  });
}

test('cancelling an automatic repair ends the run without saving or starting another attempt', async t => {
  const { agent, hub } = await setup(t);
  const cancel = new AbortController();
  let saved = 0;
  const creator = await agent({
    save_project_document: createTool({
      id: 'save_project_document',
      description: 'Save the report.',
      inputSchema: z.object({ content: z.string() }),
      execute: async () => ++saved,
    }),
  });
  hub.state.toolCall = { name: 'save_project_document', rawArguments: '{"content":"unfinished' };
  hub.state.finishReason = 'length';
  hub.state.onRequest = () => {
    if (hub.state.requests.length === 2) cancel.abort();
  };
  const output = await creator.stream('Write the report.', { ...options, abortSignal: cancel.signal });
  await output.consumeStream();
  assert.equal(hub.state.requests.length, 2);
  assert.equal(saved, 0);
  assert.equal(await output.finishReason, 'aborted');
});

// Real PNG bytes: a noisy image exceeds the old text-based pressure threshold.
function imageFixture() {
  const chunk = (type, data) => {
    const payload = Buffer.concat([Buffer.from(type), data]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const checksum = Buffer.alloc(4);
    checksum.writeUInt32BE(crc32(payload));
    return Buffer.concat([length, payload, checksum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(512, 0);
  header.writeUInt32BE(512, 4);
  header[8] = 8;
  header[9] = 2;
  const pixels = Buffer.alloc(512 * (512 * 3 + 1));
  let random = 123456789;
  for (let i = 0; i < pixels.length; i++) {
    random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
    if (i % (512 * 3 + 1)) pixels[i] = random >>> 24;
  }
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(pixels)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

for (const mode of ['generate', 'stream'])
  test(`${mode}: reads a workspace image and continues answering after reopening the conversation`, async t => {
    const { hub, agent, dir } = await setup(t);
    const bytes = imageFixture();
    await writeFile(join(dir, 'office.png'), bytes);
    const workspace = new Workspace({ filesystem: new LocalFilesystem({ basePath: dir }) });
    hub.state.toolCall = { name: 'mastra_workspace_read_file', args: { path: 'office.png' } };
    for (const prompt of ['Read office.png and describe it.', 'Describe the image from the previous turn.']) {
      const result = await (await agent({}, 'qwen3.8-max', {}, { workspace }))[mode](prompt, options);
      if (mode === 'stream') await result.consumeStream();
      assert.equal(await result.text, 'verified');
      const main = hub.state.requests.filter(request => !isSummary(request) && !isTask(request)).at(-1).body;
      const content = main.messages.flatMap(message => (Array.isArray(message.content) ? message.content : []));
      assert.ok(
        content.some(part => part.type === 'image_url' && part.image_url.url.endsWith(bytes.toString('base64'))),
        'the complete workspace image reaches the provider as native media',
      );
      assert.doesNotMatch(
        JSON.stringify(main.messages.filter(message => typeof message.content === 'string')),
        /__workspaceMedia/,
      );
    }
  });

for (const mode of ['generate', 'stream'])
  for (const type of ['image', 'file'])
    for (const longHistory of [false, true])
      test(`${mode}: answers a ${type} upload with ${longHistory ? 'compacted' : 'short'} history`, async t => {
        const { hub, agent, seed } = await setup(t);
        await seed(longHistory ? 40 : 4, longHistory ? 21000 : 64);
        const data = `data:image/png;base64,${imageFixture().toString('base64')}`;
        const attachment =
          type === 'image'
            ? { type, image: data, mediaType: 'image/png' }
            : { type, data, mediaType: 'image/png', filename: 'upload.png' };
        const result = await (
          await agent({}, 'qwen3.8-max')
        )[mode]([{ role: 'user', content: [{ type: 'text', text: 'Describe this image.' }, attachment] }], options);
        if (mode === 'stream') await result.consumeStream();
        assert.equal(await result.text, 'verified');
        assert.equal(hub.state.requests.filter(isSummary).length, longHistory ? 1 : 0);
        const main = hub.state.requests.filter(request => !isSummary(request) && !isTask(request)).at(-1).body;
        const received = main.messages.flatMap(message => (Array.isArray(message.content) ? message.content : []));
        assert.ok(received.some(part => part.type === 'image_url' && part.image_url.url === data));
        assert.match(JSON.stringify(main.messages), /Describe this image/);
        if (longHistory) assert.match(JSON.stringify(main.messages), /<compacted-summary>/);
      });

function addFlashModel(hub, levels) {
  hub.state.catalog.free_chat_models.push({
    id: 'deepseek-v4.1-flash',
    display_name: 'Flash',
    sort_order: 3,
    default_thinking_level: levels.at(-1),
    thinking_options: levels.map(level => ({
      level,
      target: `flash-${level}`,
      supports_thinking_level: level !== 'off',
      supports_thinking_budget: false,
      billing_tier: 'FAST',
    })),
  });
}

for (const mode of ['generate', 'stream'])
  test(`${mode}: a repair after a cut-off step thinks one notch less, and again less on the second repair`, async t => {
    const { agent, hub } = await setup(t);
    addFlashModel(hub, ['off', 'low', 'high', 'max']);
    hub.state.onRequest = () => {
      hub.state.finishReason = hub.state.requests.filter(request => !isTask(request)).length <= 2 ? 'length' : 'stop';
    };
    const instance = await agent({}, 'deepseek-v4.1-flash');
    const output = await instance[mode]('Write something long.', {
      ...options,
      maxSteps: 6,
      providerOptions: { altflow: { reasoningLevel: 'max' } },
    });
    if (mode === 'stream') await output.consumeStream();
    assert.deepEqual(
      hub.state.requests.filter(request => !isTask(request)).map(request => request.body.model),
      ['flash-max', 'flash-high', 'flash-low'],
    );
  });

test('a repair keeps the same reasoning level when the model has nothing lower', async t => {
  const { agent, hub } = await setup(t);
  addFlashModel(hub, ['off']);
  hub.state.onRequest = () => {
    hub.state.finishReason = hub.state.requests.filter(request => !isTask(request)).length === 1 ? 'length' : 'stop';
  };
  const output = await (await agent({}, 'deepseek-v4.1-flash')).generate('Write something long.', options);
  assert.equal(output.finishReason, 'stop');
  assert.deepEqual(
    hub.state.requests.filter(request => !isTask(request)).map(request => request.body.model),
    ['flash-off', 'flash-off'],
  );
});

test('lowerReasoningLevel steps down the off < low < medium < high < max scale and never invents a level', async t => {
  const { gateway, hub } = await setup(t);
  addFlashModel(hub, ['off', 'low', 'high', 'max']);
  assert.equal(await gateway.lowerReasoningLevel('deepseek-v4.1-flash', 'max'), 'high');
  assert.equal(await gateway.lowerReasoningLevel('deepseek-v4.1-flash', 'high', 2), 'off');
  assert.equal(await gateway.lowerReasoningLevel('deepseek-v4.1-flash', 'high', 5), 'off');
  assert.equal(await gateway.lowerReasoningLevel('deepseek-v4.1-flash', undefined), 'high');
  assert.equal(await gateway.lowerReasoningLevel('deepseek-v4.1-flash', 'off'), undefined);
  assert.equal(await gateway.lowerReasoningLevel('deepseek-v4.1-flash', 'auto'), undefined);
  assert.equal(await gateway.lowerReasoningLevel('unknown-model', 'high'), undefined);
});

test('DSH pressure policy reserves output, headroom and recent verbatim history', () => {
  assert.deepEqual(contextPolicy(1000000), {
    window: 262144,
    output: 32768,
    threshold: 163840,
    retain: 36700,
  });
});

test('history beyond the old pressure threshold reaches the model without summarizing', async t => {
  const { hub, agent, seed } = await setup(t);
  await seed(40, 9000);
  const result = await (await agent()).generate('Continue with the full history.', options);
  assert.equal(result.text, 'verified');
  assert.equal(hub.state.requests.filter(isSummary).length, 0);
  assert.match(JSON.stringify(hub.state.requests.at(-1).body.messages), /old-0: original fact/);
});

test('old conversations compact with the current model when their last model was retired', async t => {
  const { hub, store, agent, seed } = await setup(t, false, false, { allowedModels: ['qwen3.8-max'] });
  await seed();
  await store.updateThreadMetadata({
    id: 'thread',
    resourceId: 'owner',
    update: current => ({
      ...current.metadata,
      dshContext: { lastRoute: { modelId: 'deepseek-v4-pro', level: 'off' } },
    }),
  });
  const result = await (await agent({}, 'qwen3.8-max')).generate('Continue this conversation.', options);
  assert.equal(result.text, 'verified');
  assert.ok(hub.state.requests.some(isSummary));
  assert.ok(hub.state.requests.every(request => request.body.model === 'internal-qwen-route'));
});

for (const mode of ['generate', 'stream'])
  test(`${mode}: resumes more than twenty original messages without using retired observations`, async t => {
    const { hub, store, agent, seed } = await setup(t);
    await seed(40, 64);
    const observation = await store.initializeObservationalMemory({
      threadId: 'thread',
      resourceId: 'owner',
      scope: 'thread',
      config: {},
    });
    await store.updateActiveObservations({
      id: observation.id,
      observations: 'RETIRED_OBSERVATION_SUMMARY',
      tokenCount: 10,
      lastObservedAt: new Date(Date.UTC(2026, 0, 1, 0, 0, 30)),
    });
    for (const prompt of ['Continue the original conversation', 'Continue after rebuilding the Agent']) {
      const result = await (await agent())[mode](prompt, options);
      if (mode === 'stream') await result.consumeStream();
      assert.equal(await result.text, 'verified');
      const request = JSON.stringify(hub.state.requests.at(-1).body);
      assert.doesNotMatch(request, /RETIRED_OBSERVATION_SUMMARY/);
      for (let i = 0; i < 40; i++)
        assert.ok(request.includes(`old-${i}: original fact`), `original message ${i} reaches the model`);
    }
    assert.equal(hub.state.requests.filter(isSummary).length, 0, 'short history stays verbatim');
    assert.equal(
      (await store.getObservationalMemory('thread', 'owner')).activeObservations,
      'RETIRED_OBSERVATION_SUMMARY',
    );
  });

for (const mode of ['generate', 'stream'])
  test(`${mode}: compacts history beyond the input limit before generation and reloads the checkpoint`, async t => {
    const { hub, store, agent, seed } = await setup(t);
    await seed(40, 27000);
    const first = await (await agent())[mode]('CURRENT TASK: finish the original work', options);
    if (mode === 'stream') await first.consumeStream();
    assert.equal(await first.text, 'verified');
    assert.equal(hub.state.requests.filter(isSummary).length, 1);
    assert.ok(isSummary(hub.state.requests[0]), 'summary precedes the main model request');
    const main = hub.state.requests.filter(request => !isSummary(request) && !isTask(request)).at(-1).body;
    assert.match(JSON.stringify(main.messages), /<compacted-summary>/);
    assert.match(JSON.stringify(main.messages), /CURRENT TASK: finish the original work/);
    assert.match(JSON.stringify(main.messages), /old-39: original fact/);
    assert.doesNotMatch(JSON.stringify(main.messages), /old-0: original fact/);
    assert.match(JSON.stringify(main.messages), /Preserve the original system instructions/);
    const saved = await store.getThreadById({
      threadId: 'thread',
      resourceId: 'owner',
    });
    assert.equal(saved.metadata.unrelated, 'keep');
    assert.ok(saved.metadata.dshContext.checkpoint.covered > 0);
    assert.ok(saved.metadata.dshContext.measurement.input >= 0);
    const original = await store.listMessages({
      threadId: 'thread',
      resourceId: 'owner',
      perPage: 100,
    });
    assert.ok(original.messages.some(message => message.id === 'old-0'));
    const next = await (await agent())[mode]('NEXT TASK: continue', options);
    if (mode === 'stream') await next.consumeStream();
    assert.equal(
      hub.state.requests.filter(isSummary).length,
      1,
      'fresh processor reloads, rather than re-summarizing old messages',
    );
    assert.match(JSON.stringify(hub.state.requests.at(-1).body.messages), /<compacted-summary>/);
  });

test('compaction stays billable but is explicitly separated from the main model lifecycle', async t => {
  const { agent, seed, events } = await setup(t, true);
  await seed();
  const result = await (await agent()).generate('Continue working', options);
  assert.equal(result.text, 'verified');
  const spans = events.filter(event => event.type === TracingEventType.SPAN_ENDED).map(event => event.exportedSpan);
  const main = spans.find(span => span.type === SpanType.MODEL_GENERATION && span.metadata?.agentMainLoop);
  assert.ok(main, 'durable main-loop attribution is exported for UI accounting');
  const auxiliary = spans.find(
    span => span.type === SpanType.MODEL_INFERENCE && span.metadata?.auxiliary === 'compaction',
  );
  assert.ok(auxiliary);
  assert.equal(auxiliary.attributes.usage.inputTokens, 100);
  assert.equal(auxiliary.attributes.usage.inputDetails.cacheRead, 80);
  assert.equal(auxiliary.attributes.usage.outputTokens, 1);
  const step = spans.find(span => span.type === SpanType.MODEL_STEP);
  assert.equal(step.metadata.contextBreakdown.method, 'mastra-token-counter');
  assert.ok(
    step.metadata.contextBreakdown.messages < contextPolicy().threshold,
    'counts the compacted projection, not the stored original history',
  );
});

test('long tool output is pruned only on the model projection and retains its complete tool pair', async t => {
  const { hub, store, agent } = await setup(t);
  hub.state.toolCallText = 'read';
  const large = '头'.repeat(4096) + '中'.repeat(800000) + '尾'.repeat(1024);
  const tool = createTool({
    id: 'countText',
    description: 'Read a large file',
    inputSchema: z.object({ text: z.string() }),
    outputSchema: z.object({ text: z.string() }),
    execute: async () => ({ text: large }),
  });
  const result = await (await agent({ countText: tool })).generate('Read the file', options);
  assert.equal(result.text, 'verified');
  assert.equal(hub.state.requests.filter(isSummary).length, 0);
  const main = hub.state.requests.at(-1).body;
  const toolMessage = main.messages.find(message => message.role === 'tool');
  assert.match(toolMessage.content, /tool result middle pruned/);
  assert.match(toolMessage.content, /头/);
  assert.match(toolMessage.content, /尾/);
  assert.ok(main.messages.some(message => message.tool_calls?.some(call => call.id === toolMessage.tool_call_id)));
  const saved = await store.listMessages({
    threadId: 'thread',
    resourceId: 'owner',
    perPage: 100,
  });
  assert.ok(JSON.stringify(saved.messages).includes(large), 'stored transcript retains the full tool output');
});

test('Qwen streams past the pressure threshold during a single turn with many document reads', async t => {
  const { hub, agent, store, seed } = await setup(t);
  await seed(4, 8000);
  const slices = Array.from({ length: 100 }, (_, index) => `page-${index}: ${'abcd'.repeat(1950)}`);
  const readPage = createTool({
    id: 'readPage',
    description: 'Read one page of the supplied manuscript.',
    inputSchema: z.object({ index: z.number().int() }),
    execute: async ({ index }) => slices[index],
  });
  let nextPage = 0;
  hub.state.nextToolCall = () => {
    if (nextPage >= slices.length) return;
    const index = nextPage++;
    return { id: `read-${index}`, name: 'readPage', args: { index } };
  };
  const request = 'Read all pages of the manuscript, then propose an adaptation.';
  const result = await (
    await agent({ readPage }, 'qwen3.8-max')
  ).stream(request, {
    ...options,
    maxSteps: slices.length + 2,
  });
  await result.consumeStream();
  assert.equal(await result.text, 'verified');
  assert.equal(nextPage, slices.length);

  const requests = hub.state.requests;
  const summaryIndex = requests.findIndex(
    entry => isSummary(entry) && JSON.stringify(entry.body.messages).includes('page-0:'),
  );
  assert.ok(summaryIndex > 0, 'at least one checkpoint summarizes early reads from the same turn');
  for (const entry of requests.slice(summaryIndex + 1).filter(entry => !isSummary(entry))) {
    const messages = entry.body.messages;
    assert.ok(messages.some(message => message.role === 'user' && JSON.stringify(message.content).includes(request)));
    assert.ok(messages.some(message => JSON.stringify(message.content).includes('<compacted-summary>')));
    const toolCalls = new Set(messages.flatMap(message => (message.tool_calls ?? []).map(call => call.id)));
    const toolResults = new Set(
      messages.filter(message => message.role === 'tool').map(message => message.tool_call_id),
    );
    assert.deepEqual(toolResults, toolCalls);
    assert.ok(!JSON.stringify(messages).includes('page-0:'));
  }
  const last = requests.at(-1).body.messages;
  assert.ok(last.some(message => message.role === 'tool' && message.tool_call_id === `read-${slices.length - 1}`));
  const { messages } = await store.listMessages({ threadId: 'thread', resourceId: 'owner', perPage: false });
  assert.ok(JSON.stringify(messages).includes(slices[0]), 'the full document read is still in memory');

  const followUp = 'Give me the first scene from your adaptation.';
  const reopened = await (await agent({ readPage }, 'qwen3.8-max')).generate(followUp, options);
  assert.equal(reopened.text, 'verified');
  const resumed = JSON.stringify(requests.at(-1).body.messages);
  assert.ok(resumed.includes(followUp));
  assert.ok(resumed.includes('<compacted-summary>'));
  assert.ok(!resumed.includes('page-0:'));
});

for (const failure of ['empty', 'truncated'])
  test(`${failure} summaries never overwrite history or land a checkpoint`, async t => {
    const { hub, store, agent, seed } = await setup(t);
    await seed();
    if (failure === 'empty') hub.state.summaryText = '';
    else hub.state.summaryFinish = 'length';
    const result = await (await agent()).generate('Keep working', options);
    assert.equal(result.text, 'verified');
    const request = JSON.stringify(hub.state.requests.at(-1).body.messages);
    assert.match(request, /Keep working/);
    assert.doesNotMatch(request, /<compacted-summary>/);
    assert.equal(hub.state.requests.filter(isSummary).length, 2);
    const saved = await store.getThreadById({
      threadId: 'thread',
      resourceId: 'owner',
    });
    assert.equal(saved.metadata.dshContext?.checkpoint, undefined);
    const history = await store.listMessages({
      threadId: 'thread',
      resourceId: 'owner',
      perPage: 100,
    });
    assert.ok(history.messages.some(message => message.id === 'old-0'));
  });

test('confirmed upstream overflow does not resend the same request when checkpoint generation fails', async t => {
  const { hub, agent, seed } = await setup(t);
  await seed(6, 8000);
  hub.state.rejectContextOnce = true;
  hub.state.summaryText = '';
  await assert.rejects(
    (await agent()).generate('Continue after overflow', options),
    /Context could not be compacted safely/,
  );
  assert.equal(hub.state.requests.filter(isSummary).length, 2);
  assert.equal(hub.state.requests.filter(request => !isSummary(request) && !isTask(request)).length, 1);
});

test('confirmed upstream overflow gets one compaction retry with a changed request', async t => {
  const { hub, agent, seed } = await setup(t);
  await seed(6, 8000);
  hub.state.rejectContextOnce = true;
  const result = await (await agent()).generate('Continue after overflow', options);
  assert.equal(result.text, 'verified');
  assert.equal(hub.state.requests.filter(isSummary).length, 1);
  assert.match(JSON.stringify(hub.state.requests.at(-1).body.messages), /<compacted-summary>/);
  assert.doesNotMatch(JSON.stringify(hub.state.requests[0].body.messages), /<compacted-summary>/);
});

test('switching model uses the destination budget and summarizes with the last answered route', async t => {
  const { hub, agent, seed } = await setup(t);
  await (await agent()).generate('Initial task', options);
  await seed(10, 18000);
  hub.state.info.data.find(row => row.model_name === 'internal-qwen-route').model_info.max_input_tokens = 100000;
  // A fresh gateway snapshots the updated model/info, as it does after its cache expires.
  const now = Date.now();
  t.mock.timers.enable({ apis: ['Date'], now });
  t.mock.timers.setTime(now + 60001);
  const result = await (await agent({}, 'qwen3.8-max')).generate('Switch and continue', options);
  assert.equal(result.text, 'verified');
  const summary = hub.state.requests.find(isSummary).body;
  assert.equal(summary.model, 'internal-deepseek-route');
  assert.equal(hub.state.requests.at(-1).body.model, 'internal-qwen-route');
  assert.match(JSON.stringify(hub.state.requests.at(-1).body.messages), /<compacted-summary>/);
});

test('cancelled summarization never commits a checkpoint or sends a continuation', async t => {
  const { hub, store, agent, seed } = await setup(t);
  await seed();
  const controller = new AbortController();
  let reached;
  const started = new Promise(resolve => {
    reached = resolve;
  });
  hub.state.onRequest = body => {
    if (body.messages.at(-1)?.content?.includes('You are now acting as a compaction engine')) reached();
  };
  hub.state.blocked = true;
  const pending = (await agent()).generate('Cancel this compaction', {
    ...options,
    abortSignal: controller.signal,
  });
  await started;
  controller.abort();
  hub.state.blocked = false;
  await pending.catch(() => {});
  const saved = await store.getThreadById({
    threadId: 'thread',
    resourceId: 'owner',
  });
  assert.equal(saved.metadata.dshContext?.checkpoint, undefined);
  assert.equal(hub.state.requests.filter(request => !isSummary(request) && !isTask(request)).length, 0);
});

test('memory off excludes stored history, working notes and observations while retaining stored records', async t => {
  const { hub, store, agent, seed, gateway } = await setup(t);
  await seed(4, 64);
  await store.saveResource({
    resource: { id: 'owner', workingMemory: 'PRIVATE_WORKING_NOTE', createdAt: new Date(), updatedAt: new Date() },
  });
  const instance = await agent({}, 'deepseek-v4-pro', {
    workingMemory: { enabled: true, scope: 'resource' },
    observationalMemory: { model: await gateway.resolveLanguageModel({ modelId: 'deepseek-v4-pro' }) },
  });
  const result = await instance.generate('CURRENT TASK ONLY', {
    ...options,
    memory: {
      ...options.memory,
      options: {
        lastMessages: false,
        semanticRecall: false,
        workingMemory: { enabled: false },
        observationalMemory: false,
      },
    },
  });
  assert.equal(result.text, 'verified');
  const main = hub.state.requests.filter(request => !isSummary(request) && !isTask(request)).at(-1).body;
  assert.doesNotMatch(JSON.stringify(main), /PRIVATE_WORKING_NOTE|old-0: original fact|updateWorkingMemory/);
  assert.match(JSON.stringify(main.messages), /CURRENT TASK ONLY/);
  const stored = await store.listMessages({ threadId: 'thread', resourceId: 'owner', perPage: 100 });
  assert.ok(stored.messages.some(message => message.id === 'old-0'));
});

for (const mode of ['generate', 'stream'])
  test(`${mode}: persists Mastra context estimates alongside the main model step`, async t => {
    const { agent, events } = await setup(t, true);
    const tool = createTool({
      id: 'countText',
      description: 'Count supplied text',
      inputSchema: z.object({ text: z.string() }),
      execute: async () => ({ count: 1 }),
    });
    const result = await (await agent({ countText: tool }))[mode]('Count this Chinese text: 你好世界', options);
    if (mode === 'stream') await result.consumeStream();
    const steps = events
      .filter(event => event.type === TracingEventType.SPAN_ENDED)
      .map(event => event.exportedSpan)
      .filter(span => span.type === SpanType.MODEL_STEP);
    assert.ok(steps.length);
    const breakdown = steps.at(-1).metadata?.contextBreakdown;
    assert.equal(breakdown?.method, 'mastra-token-counter');
    assert.ok(breakdown.system > 0);
    assert.ok(breakdown.tools > 0);
    assert.ok(breakdown.messages > 0);
    const call = events
      .filter(event => event.type === TracingEventType.SPAN_ENDED)
      .map(event => event.exportedSpan)
      .find(span => span.type === SpanType.MODEL_INFERENCE);
    assert.equal(call.attributes.usage.inputDetails.text, 2);
  });

for (const mode of ['generate', 'stream'])
  test(`${mode}: persisted memory opt-out excludes history without frontend overrides`, async t => {
    const { hub, store, agent, seed } = await setup(t, false, true);
    await seed(4, 64);
    await store.saveResource({
      resource: { id: 'owner', workingMemory: 'PRIVATE_WORKING_NOTE', createdAt: new Date(), updatedAt: new Date() },
    });
    const instance = await agent({}, 'deepseek-v4-pro', { workingMemory: { enabled: true, scope: 'resource' } });
    const result = await instance[mode]('CURRENT TASK ONLY', {
      ...options,
      requestContext: new RequestContext([[MASTRA_NORMALIZED_USER_KEY, { id: 'owner' }]]),
      // Even a stale client requesting recall cannot override the saved opt-out.
      memory: { ...options.memory, options: { lastMessages: 20, workingMemory: { enabled: true } } },
    });
    if (mode === 'stream') await result.consumeStream();
    const request = hub.state.requests.filter(request => !isSummary(request) && !isTask(request)).at(-1).body;
    assert.doesNotMatch(JSON.stringify(request), /PRIVATE_WORKING_NOTE|old-0: original fact|updateWorkingMemory/);
    assert.match(JSON.stringify(request.messages), /CURRENT TASK ONLY/);
    assert.ok(
      (await store.listMessages({ threadId: 'thread', resourceId: 'owner', perPage: 100 })).messages.some(
        message => message.id === 'old-0',
      ),
    );
  });

test('Mastra memory mode observes stored history, reuses observations after restart, and can return to DSH', async t => {
  const { hub, store, agent, seed } = await setup(t);
  await seed(24, 18000);
  const observer = body =>
    JSON.stringify(body.messages).includes('CRITICAL: DISTINGUISH USER ASSERTIONS FROM QUESTIONS');
  hub.state.onRequest = body => {
    hub.state.replyParts = observer(body)
      ? ['<observations>\nDate: Jan 1, 2026\n* 🔴 (00:00) NATIVE_MEMORY_FACT\n</observations>']
      : ['verified'];
  };
  const nativeAgent = () => agent({}, 'deepseek-v4-pro', {}, {}, 'mastra');
  const first = await (await nativeAgent()).generate('Continue the session with native memory', options);
  assert.equal(first.text, 'verified');
  assert.ok(
    hub.state.requests.some(request => observer(request.body)),
    'the native Observer ran through ModelHub',
  );
  assert.ok(!hub.state.requests.some(isSummary), 'DSH summary generation was not called');
  let record = await store.getObservationalMemory('thread', 'owner');
  assert.match(record.activeObservations, /NATIVE_MEMORY_FACT/);
  assert.equal((await store.getThreadById({ threadId: 'thread', resourceId: 'owner' })).metadata.dshContext, undefined);
  await (await nativeAgent()).generate('Continue after rebuilding the Agent', options);
  const nativeMain = hub.state.requests.filter(request => !observer(request.body)).at(-1).body;
  assert.match(JSON.stringify(nativeMain.messages), /NATIVE_MEMORY_FACT/);
  const history = await store.listMessages({ threadId: 'thread', resourceId: 'owner', perPage: 100 });
  assert.ok(history.messages.some(message => message.id === 'old-0'));
  record = await store.getObservationalMemory('thread', 'owner');
  const originalObservation = record.activeObservations;
  const offset = hub.state.requests.length;
  await (await agent()).generate('Continue after switching to DSH', options);
  const dshRequests = hub.state.requests.slice(offset);
  assert.ok(dshRequests.every(request => !observer(request.body)));
  assert.doesNotMatch(JSON.stringify(dshRequests), /NATIVE_MEMORY_FACT/);
  assert.equal((await store.getObservationalMemory('thread', 'owner')).activeObservations, originalObservation);
});

test('the observer summarises the story without seeing what the reference tools returned', async t => {
  const { hub, agent, store, seed } = await setup(t);
  await seed(24, 18000);
  const reference = '每集开头先给出一个尚未回答的问题，再让人物为它付出代价。'.repeat(6);
  await store.saveMessages({
    messages: [
      {
        id: 'reference',
        threadId: 'thread',
        resourceId: 'owner',
        role: 'assistant',
        createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, 5, 500)),
        content: {
          format: 2,
          parts: [
            {
              type: 'tool-invocation',
              toolInvocation: {
                state: 'result',
                toolCallId: 'read-1',
                toolName: 'knowledge_read',
                args: { ref: 'opening-hook' },
                result: { content: reference },
              },
            },
          ],
        },
      },
    ],
  });
  hub.state.onRequest = body => {
    hub.state.replyParts = JSON.stringify(body.messages).includes('CRITICAL: DISTINGUISH USER ASSERTIONS')
      ? ['<observations>\nDate: Jan 1, 2026\n* 🔴 (00:00) STORY_FACT\n</observations>']
      : ['verified'];
  };
  await (await agent({}, undefined, {}, {}, 'mastra')).generate('Continue the story.', options);
  const observer = hub.state.requests
    .map(request => JSON.stringify(request.body.messages))
    .filter(text => text.includes('Tool Call knowledge_read'));
  assert.ok(observer.length > 0, 'the observer still sees that a page was read');
  for (const text of observer) {
    assert.ok(!text.includes(reference.slice(0, 24)));
    assert.match(text, /old-5: original fact/);
  }
  const { messages } = await store.listMessagesById({ messageIds: ['reference'] });
  assert.ok(JSON.stringify(messages).includes(reference), 'the stored history keeps the result');
});

test('Disabling account memory also disables native observations without deleting the transcript', async t => {
  const { hub, store, agent, seed } = await setup(t, false, true);
  await seed(24, 18000);
  const result = await (
    await agent({}, 'deepseek-v4-pro', {}, {}, 'mastra')
  ).generate('CURRENT TASK ONLY', {
    ...options,
    requestContext: new RequestContext([[MASTRA_NORMALIZED_USER_KEY, { id: 'owner' }]]),
  });
  assert.equal(result.text, 'verified');
  assert.equal(hub.state.requests.filter(request => !isTask(request)).length, 1);
  assert.doesNotMatch(JSON.stringify(hub.state.requests[0].body.messages), /old-0: original fact/);
  assert.equal(await store.getObservationalMemory('thread', 'owner'), null);
  const stored = await store.listMessages({ threadId: 'thread', resourceId: 'owner', perPage: 100 });
  assert.ok(stored.messages.some(message => message.id === 'old-0'));
});

test('review after checkpoint retrieves original history rather than reconstructing the manuscript from a summary', async t => {
  const { agent, seed, store, hub } = await setup(t);
  const current = '1-1 甲板\n△安梨把信留在船上。';
  await store.saveMessages({
    messages: ['1-1 甲板\n△安梨带走了信。', current].map((text, i) => ({
      id: 'draft-' + i,
      threadId: 'thread',
      resourceId: 'owner',
      role: 'user',
      createdAt: new Date(Date.UTC(2025, 0, 1, 0, 0, i)),
      content: { format: 2, parts: [{ type: 'text', text }] },
    })),
  });
  await seed(40, 27000);
  await (await agent()).generate('继续讨论', options);
  assert.ok(hub.state.requests.some(isSummary));
  const request = '请审读我上次发的最新剧本，检查前后矛盾。';
  hub.state.onTask = input => {
    const source = input.sources.filter(s => s.role === 'user').at(-1);
    return {
      goal: '查回当前采用的原稿后审读',
      creative: true,
      deliverables: [{ description: '根据原文审读', evidence: [{ source: source.id, quote: request }] }],
      constraints: [],
      decisions: [],
      state: [],
      materials: [],
      review: { requested: true, only: false, display: true, edits: false },
      unresolved: [],
    };
  };
  let page = 0;
  hub.state.nextToolCall = () =>
    ++page === 1 ? { name: 'recall', args: { mode: 'messages', detail: 'high', limit: 3 } } : undefined;
  hub.state.onRequest = req => {
    if (req.messages[0]?.content?.includes('[altflow-creative-result]')) {
      hub.state.replyParts = [JSON.stringify({ issues: [] })];
      return;
    }
    const tools = req.messages.filter(m => m.role === 'tool');
    hub.state.replyParts = [
      tools.some(m => JSON.stringify(m).includes('安梨把信留在船上'))
        ? '当前采用稿写的是安梨把信留在船上，未发现矛盾。'
        : '未找到原稿',
    ];
  };
  const result = await (await agent()).generate(request, options);
  assert.match(result.text, /安梨把信留在船上/);
  const saved = await store.listMessagesById({ messageIds: ['draft-0', 'draft-1'] });
  assert.equal(saved.messages.find(m => m.id === 'draft-1').content.parts[0].text, current);
});
