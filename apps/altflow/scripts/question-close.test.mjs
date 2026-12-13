import assert from 'node:assert/strict';
import { test } from 'node:test';
import { closeOpenQuestionParts } from '../src/mastra/routes/question-close.ts';

const invocation = (toolCallId, toolName, state) => ({
  type: 'tool-invocation',
  toolInvocation: { toolCallId, toolName, state },
});
const isQuestion = call => call.toolName === 'ask_user';

test('closes open question calls and counts them', () => {
  const parts = [{ type: 'text' }, invocation('a', 'ask_user', 'call'), invocation('b', 'read_document', 'call')];
  const { parts: next, closed } = closeOpenQuestionParts(parts, isQuestion, 'expired');
  assert.equal(closed, 1);
  assert.deepEqual(next[1], {
    type: 'tool-invocation',
    toolInvocation: { toolCallId: 'a', toolName: 'ask_user', state: 'result', result: 'expired' },
  });
  assert.equal(next[2], parts[2]);
});

// Opening a thread runs the orphan check on every poll; finding nothing must not read as a close (and log a line).
test('reports nothing closed when every question is already answered', () => {
  const parts = [{ type: 'text' }, invocation('a', 'ask_user', 'result')];
  const { parts: next, closed } = closeOpenQuestionParts(parts, isQuestion, 'expired');
  assert.equal(closed, 0);
  assert.equal(next, parts);
});
