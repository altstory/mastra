import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MessageList, createSignal } from '@mastra/core/agent';
import { knowledgeReadReminder, knowledgeReadReminderProcessor } from '../src/mastra/agents/knowledge-read-reminder.ts';
import { summarize } from './knowledge-read-stats.mjs';

const tag = 'altflow-knowledge-read-reminder';
let seq = 0;
// Messages sort by createdAt; make every stamp distinct so ordering is deterministic.
const tick = () => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 3);
  return new Date();
};
function call(messageList, toolName, args = {}) {
  const toolCallId = `call-${++seq}`;
  messageList.add(
    {
      id: `msg-${seq}`,
      role: 'assistant',
      createdAt: tick(),
      content: {
        format: 2,
        parts: [
          { type: 'tool-invocation', toolInvocation: { state: 'result', toolCallId, toolName, args, result: 'ok' } },
        ],
      },
    },
    'response',
  );
}
const user = messageList => {
  tick();
  messageList.addSignal(createSignal({ type: 'user', contents: '继续写' }));
  tick();
};
const run = messageList => {
  knowledgeReadReminderProcessor.processInputStep({ messageList });
  return messageList.getSystemMessages(tag).map(message => message.content);
};
const fresh = () => {
  const messageList = new MessageList({ threadId: `t-${++seq}` });
  user(messageList);
  return messageList;
};

test('reminder appears after a script skill load with no knowledge read, once', () => {
  const list = fresh();
  assert.deepEqual(run(list), []);
  call(list, 'skill', { name: 'interactive-script-writing' });
  assert.deepEqual(run(list), [knowledgeReadReminder]);
  assert.deepEqual(run(list), [knowledgeReadReminder]);
  const other = fresh();
  call(other, 'skill_read', { skillName: 'screenplay-polish', path: 'references/format-example.md' });
  assert.deepEqual(run(other), [knowledgeReadReminder]);
});

test('reminder disappears once knowledge was read or searched', () => {
  for (const tool of ['knowledge_read', 'knowledge_search']) {
    const list = fresh();
    call(list, 'skill', { name: 'interactive-script-writing' });
    assert.equal(run(list).length, 1);
    call(list, tool, {});
    assert.deepEqual(run(list), []);
  }
});

test('no reminder before a script skill is loaded or for unrelated skills', () => {
  const list = fresh();
  call(list, 'file_read', {});
  call(list, 'skill', { name: 'office-docs' });
  assert.deepEqual(run(list), []);
});

test('no reminder after deliver_interactive_script', () => {
  const list = fresh();
  call(list, 'skill', { name: 'interactive-script-writing' });
  call(list, 'deliver_interactive_script', {});
  assert.deepEqual(run(list), []);
});

test('a knowledge read from an earlier user turn does not count', () => {
  const list = fresh();
  call(list, 'knowledge_read', { page: 'x' });
  user(list);
  call(list, 'skill', { name: 'screenplay-polish' });
  assert.deepEqual(run(list), [knowledgeReadReminder]);
});

test('skill loads from an earlier user turn do not trigger a reminder', () => {
  const list = fresh();
  call(list, 'skill', { name: 'interactive-script-writing' });
  user(list);
  assert.deepEqual(run(list), []);
});

test('an ask_user answer resumes the same run: it does not reset the span, so reads after the skill load still count', () => {
  const list = fresh();
  call(list, 'skill', { name: 'interactive-script-writing' });
  call(list, 'knowledge_read', { page: 'x' });
  call(list, 'ask_user', { question: '选哪个方向？' });
  assert.deepEqual(run(list), []);
  const asked = fresh();
  call(asked, 'skill', { name: 'interactive-script-writing' });
  call(asked, 'ask_user', { question: '选哪个方向？' });
  assert.deepEqual(run(asked), [knowledgeReadReminder]);
});

test('reads before the script skill load in the same run do not count (ask_user resume)', () => {
  const list = fresh();
  call(list, 'knowledge_search', {});
  call(list, 'knowledge_read', { page: 'episode-open-close' });
  call(list, 'ask_user', { question: '选哪个方向？' });
  call(list, 'skill', { name: 'interactive-script-writing' });
  assert.deepEqual(run(list), [knowledgeReadReminder]);
  call(list, 'knowledge_read', { page: 'scene-delivery' });
  assert.deepEqual(run(list), []);
  const delivered = fresh();
  call(delivered, 'deliver_interactive_script', {});
  call(delivered, 'skill', { name: 'screenplay-polish' });
  assert.deepEqual(run(delivered), [knowledgeReadReminder]);
});

test('malformed messages never throw', () => {
  const list = fresh();
  call(list, 'skill', { name: 'interactive-script-writing' });
  list.add(
    {
      id: 'bad-1',
      role: 'assistant',
      createdAt: new Date(),
      content: { format: 2, parts: [{ type: 'tool-invocation' }] },
    },
    'response',
  );
  assert.doesNotThrow(() => run(list));
  assert.doesNotThrow(() => knowledgeReadReminderProcessor.processInputStep({ messageList: {} }));
  assert.doesNotThrow(() => knowledgeReadReminderProcessor.processInputStep({}));
});

test('knowledge-read-stats counts reads before first delivery per UTC day', () => {
  const row = (threadId, tool, timestamp, eventType = 'end') => ({
    eventType,
    timestamp,
    traceId: `tr-${threadId}`,
    threadId,
    spanType: 'tool_call',
    name: `tool: '${tool}'`,
    spanId: `${threadId}-${tool}-${timestamp}`,
  });
  const out = summarize([
    row('a', 'knowledge_read', '2026-12-01T10:00:00Z'),
    row('a', 'knowledge_read', '2026-12-01T10:00:00Z', 'start'),
    row('a', 'knowledge_read', '2026-12-01T10:01:00Z'),
    row('a', 'deliver_interactive_script', '2026-12-01T10:05:00Z'),
    row('b', 'deliver_interactive_script', '2026-12-01T11:00:00Z'),
    row('b', 'knowledge_read', '2026-12-01T11:30:00Z'),
    row('c', 'knowledge_read', '2026-12-02T01:00:00Z'),
    row('d', 'knowledge_search', '2026-12-02T01:00:00Z'),
    row('d', 'deliver_interactive_script', '2026-12-02T01:10:00Z'),
  ]);
  const day = name => out.find(item => item.day === name);
  assert.equal(day('2026-12-01').deliveringThreads, 2);
  assert.equal(day('2026-12-01').threadsReadingBeforeDelivery, 1);
  assert.equal(day('2026-12-01').readRatePct, 50);
  assert.equal(day('2026-12-01').knowledgeReadsPerThread, 1);
  assert.equal(day('2026-12-02').deliveringThreads, 1);
  assert.equal(day('2026-12-02').readRatePct, 100);
  assert.equal(day('all').deliveringThreads, 3);
  assert.equal(day('all').readRatePct, 66.67);
});
