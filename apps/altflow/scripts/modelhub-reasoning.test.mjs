import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fillToolCallReasoning } from '../src/mastra/modelhub-reasoning.ts';

const call = { id: 'call_1', type: 'function', function: { name: 'ask_user', arguments: '{}' } };

test('adds empty reasoning to a tool-call step that had none, as when a turn resumes after ask_user', () => {
  const messages = [
    { role: 'user', content: '写个开头' },
    { role: 'assistant', content: null, reasoning_content: '先读设定', tool_calls: [call] },
    { role: 'tool', tool_call_id: 'call_1', content: '设定' },
    { role: 'assistant', content: null, tool_calls: [{ ...call, id: 'call_2' }] },
    { role: 'tool', tool_call_id: 'call_2', content: '选 A' },
  ];

  assert.deepEqual(fillToolCallReasoning(messages), [
    messages[0],
    messages[1],
    messages[2],
    { ...messages[3], reasoning_content: '' },
    messages[4],
  ]);
});

test('keeps existing reasoning and leaves replies without tool calls alone', () => {
  const messages = [
    { role: 'assistant', content: '好的', reasoning_content: '' },
    { role: 'assistant', content: '好的' },
    { role: 'assistant', content: null, reasoning_content: '想过了', tool_calls: [call] },
    { role: 'assistant', content: null, tool_calls: [] },
  ];

  assert.deepEqual(fillToolCallReasoning(messages), messages);
});

test('passes through a body without a message list', () => {
  assert.equal(fillToolCallReasoning(undefined), undefined);
});
