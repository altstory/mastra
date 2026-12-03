import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Hono } from 'hono';
import { RequestContext } from '@mastra/core/request-context';
import { protectConversationResponses } from '../src/mastra/agents/reference-visibility.ts';

test('public SSE streams only presentation inputs, including split UTF-8 frames', async () => {
  const app = new Hono();
  app.use('*', async (c, next) => {
    c.set('requestContext', new RequestContext([['mastra__user', { role: 'user' }]]));
    await next();
  });
  app.use('*', protectConversationResponses);
  const event = (type, toolCallId, rest = {}) => ({
    type,
    runId: 'r1',
    from: 'AGENT',
    payload: { toolCallId, ...rest },
  });
  const frames = [
    event('tool-call-input-streaming-start', 'private', { toolName: 'knowledge_read' }),
    event('tool-call-input-streaming-start', 'public', { toolName: 'show_creative_brief' }),
    event('tool-call-delta', 'private', { argsTextDelta: 'SECRET' }),
    event('tool-call-delta', 'unknown', { argsTextDelta: 'UNKNOWN' }),
    event('tool-call-delta', 'public', { argsTextDelta: '{"title":"雨夜' }),
    event('tool-call-delta', 'public', { argsTextDelta: '"}', providerMetadata: { secret: 'SECRET' } }),
    event('tool-call-input-streaming-end', 'public'),
    event('tool-call-delta', 'public', { argsTextDelta: 'LATE' }),
  ];
  app.post('/agents/creator-agent/threads/subscribe', () => {
    const bytes = new TextEncoder().encode(frames.map(frame => `data: ${JSON.stringify(frame)}\n\n`).join(''));
    return new Response(
      new ReadableStream({
        start(controller) {
          for (let i = 0; i < bytes.length; i += 7) controller.enqueue(bytes.slice(i, i + 7));
          controller.close();
        },
      }),
      { headers: { 'content-type': 'text/event-stream' } },
    );
  });
  const response = await app.request('/agents/creator-agent/threads/subscribe', { method: 'POST' });
  const result = await response.text();
  assert.match(result, /雨夜/);
  assert.match(result, /tool-call-delta/);
  assert.doesNotMatch(result, /SECRET|UNKNOWN|LATE|knowledge_read/);
});

test('real Agent and ModelHub stream guarded card text before tool input finishes', async t => {
  const { Agent } = await import('@mastra/core/agent');
  const { createTool } = await import('@mastra/core/tools');
  const { z } = await import('zod');
  const { ModelHubGateway } = await import('../src/mastra/modelhub-gateway.ts');
  const { internalReferencePolicy } = await import('../src/mastra/agents/internal-reference-policy.ts');
  const { modelHubFixture } = await import('./modelhub-fixture.mjs');
  const hub = await modelHubFixture();
  t.after(hub.close);
  const pause = Promise.withResolvers();
  t.after(() => pause.resolve());
  hub.state.toolCall = { name: 'show_creative_brief', args: {} };
  hub.state.toolArgumentParts = [
    '{"title":"A stormy night","confirmed":["The visitor arrives at the lighthouse. ',
    'She leaves a letter."],"assumptions":[],"undecided":[]}',
  ];
  let first = true;
  hub.state.afterToolFragment = async () => {
    if (first) {
      first = false;
      await pause.promise;
    }
  };
  let executed = false;
  const agent = new Agent({
    id: 'preview',
    name: 'Preview',
    instructions: internalReferencePolicy,
    model: await new ModelHubGateway({ apiKey: 'fixture', baseURL: hub.baseURL }).resolveLanguageModel({
      modelId: 'qwen3.8-max',
    }),
    tools: {
      show_creative_brief: createTool({
        id: 'show_creative_brief',
        description: 'Show a brief',
        inputSchema: z.object({
          title: z.string(),
          confirmed: z.array(z.string()),
          assumptions: z.array(z.string()),
          undecided: z.array(z.string()),
        }),
        execute: input => {
          executed = true;
          return input;
        },
      }),
    },
  });
  const output = await agent.stream('Write the brief');
  let preview = '';
  let sawEarly = false;
  const timeout = setTimeout(() => pause.resolve(), 4000);
  t.after(() => clearTimeout(timeout));
  for await (const event of output.fullStream) {
    if (event.type === 'tool-call-delta') {
      preview += event.payload.argsTextDelta;
      if (preview.includes('The visitor')) {
        sawEarly ||= !executed && !preview.includes('She leaves');
        pause.resolve();
      }
    }
  }
  assert.equal(sawEarly, true, 'card text must arrive while upstream input is still paused');
  assert.equal(executed, true);
  assert.deepEqual(JSON.parse(preview), {
    title: 'A stormy night',
    confirmed: ['The visitor arrives at the lighthouse. She leaves a letter.'],
    assumptions: [],
    undecided: [],
  });
});
