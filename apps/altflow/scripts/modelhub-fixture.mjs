import { createServer } from 'node:http';
export const catalogFixture = () => ({
  config_version: 1,
  billing_tiers: { 'internal-deepseek-route': 'S', 'internal-qwen-route': 'A' },
  free_chat_models: [
    {
      id: 'deepseek-v4-pro',
      display_name: 'DeepSeek V4 Pro',
      sort_order: 1,
      default_thinking_level: 'off',
      thinking_options: [
        {
          level: 'off',
          target: 'internal-deepseek-route',
          supports_thinking_level: false,
          supports_thinking_budget: false,
          billing_tier: 'S',
        },
      ],
    },
    {
      id: 'qwen3.8-max',
      display_name: 'Qwen3.8 Max',
      sort_order: 2,
      default_thinking_level: 'high',
      thinking_options: [
        {
          level: 'high',
          target: 'internal-qwen-route',
          supports_thinking_level: true,
          supports_thinking_budget: true,
          agent_budget_tokens: 8000,
          billing_tier: 'A',
        },
      ],
    },
  ],
});
export async function modelHubFixture() {
  const state = {
    catalog: catalogFixture(),
    requests: [],
    catalogs: 0,
    infos: 0,
    infoStatus: 200,
    info: {
      data: [
        { model_name: 'internal-deepseek-route', model_info: { max_input_tokens: 1048576, max_output_tokens: 131072 } },
        { model_name: 'internal-qwen-route', model_info: { max_input_tokens: 983616 } },
      ],
    },
    unavailable: false,
    toolCallText: undefined,
    toolCall: undefined,
    replyParts: undefined,
    beforeReplyFinish: undefined,
    blocked: false,
    summaryText: '## Primary Request and Intent\n- Preserve original task.\n## Current Work\n- Continue the task.',
    summaryFinish: 'stop',
    rejectContextOnce: false,
  };
  const server = createServer(async (request, response) => {
    if (request.url === '/v1/model-catalog') {
      state.catalogs++;
      response.writeHead(state.unavailable ? 503 : 200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify(state.catalog));
    } else if (request.url === '/model/info') {
      state.infos++;
      response.writeHead(state.infoStatus, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify(state.info));
    } else if (request.url === '/v1/chat/completions') {
      let raw = '';
      for await (const chunk of request) raw += chunk;
      state.requests.push({ body: JSON.parse(raw), authorization: request.headers.authorization });
      const body = JSON.parse(raw);
      if (state.toolMode) response.setHeader('X-Modelhub-Tool-Mode', state.toolMode);
      if (body.messages[0]?.content?.includes('[altflow-creative-task]')) {
        const payload = JSON.parse(body.messages.at(-1).content);
        const previous = state.replyParts;
        const task = await state.onTask?.(payload, body);
        state.replyParts = previous;
        const content = JSON.stringify(
          task ?? {
            goal: 'Respond to the user',
            creative: false,
            deliverables: [],
            constraints: [],
            decisions: [],
            state: [],
            materials: [],
            review: { requested: false, only: false, display: false, edits: false },
            unresolved: [],
          },
        );
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end(
          JSON.stringify({
            id: 'task-completion',
            object: 'chat.completion',
            created: 1,
            model: 'test',
            choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          }),
        );
        return;
      }
      try {
        await state.onRequest?.(body);
      } catch (error) {
        console.error(error);
        response.writeHead(500, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ error: { message: 'Fixture handler failed: ' + error.message } }));
        return;
      }
      while (state.blocked) await new Promise(resolve => setTimeout(resolve, 20));
      const summarizing = body.messages.at(-1)?.content?.includes('You are now acting as a compaction engine');
      if (state.rejectContextOnce && !summarizing) {
        state.rejectContextOnce = false;
        response.writeHead(400, { 'Content-Type': 'application/json' });
        response.end(
          JSON.stringify({ error: { message: 'maximum context length exceeded', code: 'context_length_exceeded' } }),
        );
        return;
      }
      const firstCall = state.toolCall ?? { name: 'countText', args: { text: state.toolCallText } };
      const plannedCall =
        summarizing || !body.tools?.length
          ? undefined
          : (state.nextToolCall?.(body) ??
            ((state.toolCall !== undefined || state.toolCallText !== undefined) &&
            !body.messages.some(message => message.role === 'tool')
              ? firstCall
              : undefined));
      const plannedCalls = (Array.isArray(plannedCall) ? plannedCall : [plannedCall]).filter(Boolean);
      const calls = plannedCalls.filter(
        call => state.allowUnknownTool || body.tools?.some(tool => tool.function?.name === call.name),
      );
      const callTool = calls.length > 0;
      const message = callTool
        ? {
            role: 'assistant',
            content: null,
            tool_calls: calls.map(call => ({
              id: call.id ?? 'count-test',
              type: 'function',
              function: {
                name: call.name,
                arguments: call.rawArguments ?? JSON.stringify(call.args),
              },
            })),
          }
        : { role: 'assistant', content: summarizing ? state.summaryText : (state.replyParts?.join('') ?? 'verified') };
      if (!summarizing && state.reasoningText) message.reasoning_content = state.reasoningText;
      const finishReason = summarizing
        ? state.summaryFinish
        : (state.finishReason ?? (callTool ? 'tool_calls' : 'stop'));
      const usage =
        state.usage ??
        (summarizing
          ? {
              prompt_tokens: 100,
              completion_tokens: 1,
              total_tokens: 101,
              prompt_tokens_details: { cached_tokens: 80 },
            }
          : { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 });
      if (body.stream) {
        response.writeHead(200, { 'Content-Type': 'text/event-stream' });
        const streamError = state.streamError?.(body);
        if (streamError) {
          const separator = String.fromCharCode(10, 10);
          if (state.streamErrorToolCall)
            response.write(
              'data: ' +
                JSON.stringify({
                  id: 'failed-call',
                  object: 'chat.completion.chunk',
                  choices: [
                    {
                      index: 0,
                      delta: {
                        tool_calls: [
                          {
                            index: 0,
                            id: 'do-not-execute',
                            type: 'function',
                            function: {
                              name: 'task_write',
                              arguments: JSON.stringify({ content: '失败轮次中的未确认工具调用' }),
                            },
                          },
                        ],
                      },
                      finish_reason: null,
                    },
                  ],
                }) +
                separator,
            );
          response.write(
            'data: ' +
              JSON.stringify({
                id: 'failed-stream',
                object: 'chat.completion.chunk',
                choices: [{ index: 0, delta: { role: 'assistant', content: '尚未保存的片段' }, finish_reason: null }],
              }) +
              separator,
          );
          response.end(
            'event: error' + String.fromCharCode(10) + 'data: ' + JSON.stringify({ error: streamError }) + separator,
          );
          return;
        }
        const chunk = delta => ({
          id: 'test-completion',
          object: 'chat.completion.chunk',
          created: 1,
          model: 'test',
          choices: [{ index: 0, delta, finish_reason: null }],
        });
        if (!summarizing && state.reasoningText)
          response.write('data: ' + JSON.stringify(chunk({ reasoning_content: state.reasoningText })) + '\n\n');
        if (callTool && state.toolPrelude) {
          response.write('data: ' + JSON.stringify(chunk({ role: 'assistant', content: state.toolPrelude })) + '\n\n');
        }
        const delta = callTool
          ? {
              role: 'assistant',
              tool_calls: message.tool_calls.map((tool, index) => ({ index, ...tool })),
            }
          : { ...message, reasoning_content: undefined };
        for (const part of callTool && state.toolArgumentParts
          ? state.toolArgumentParts.map((argumentsPart, index) => ({
              tool_calls: [
                {
                  index: 0,
                  ...(index === 0 ? { id: plannedCall.id ?? 'count-test', type: 'function' } : {}),
                  function: { ...(index === 0 ? { name: plannedCall.name } : {}), arguments: argumentsPart },
                },
              ],
            }))
          : callTool || summarizing || !state.replyParts
            ? [delta]
            : state.replyParts.map(content => ({ role: 'assistant', content }))) {
          response.write('data: ' + JSON.stringify(chunk(part)) + '\n\n');
          if (callTool) await state.afterToolFragment?.(part);
        }
        if (!callTool && !summarizing) await state.beforeReplyFinish?.(body);
        response.write(
          'data: ' +
            JSON.stringify({
              ...chunk({}),
              choices: [{ index: 0, delta: {}, finish_reason: finishReason }],
              ...(body.stream_options?.include_usage ? { usage } : {}),
            }) +
            '\n\n',
        );
        response.end('data: [DONE]\n\n');
      } else {
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end(
          JSON.stringify({
            id: 'test-completion',
            object: 'chat.completion',
            created: 1,
            model: 'test',
            choices: [{ index: 0, message, finish_reason: finishReason }],
            usage,
          }),
        );
      }
    } else {
      response.writeHead(404);
      response.end();
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return {
    state,
    baseURL: `http://127.0.0.1:${server.address().port}/v1`,
    close: () => {
      server.closeAllConnections();
      return new Promise((resolve, reject) => server.close(error => (error ? reject(error) : resolve())));
    },
  };
}
