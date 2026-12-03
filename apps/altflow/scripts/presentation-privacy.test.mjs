import assert from 'node:assert/strict';
import { test } from 'node:test';
import { referenceOutputGuard } from '../src/mastra/agents/reference-output.ts';
import { internalReferencePolicy } from '../src/mastra/agents/internal-reference-policy.ts';

test('escaped and fragmented private text never reaches a streamed presentation', async () => {
  const secret = 'confidential lighthouse design document';
  const guard = referenceOutputGuard([
    { role: 'system', content: internalReferencePolicy + '\nOutput language: English.\n' + secret },
    { role: 'user', content: [{ type: 'text', text: 'Write a scene' }] },
  ]);
  const input = JSON.stringify({ title: 'Arrival', confirmed: [secret] }).replace('confidential', '\\u0063onfidential');
  const chunks = [
    { type: 'tool-input-start', id: 'card', toolName: 'show_creative_brief' },
    ...Array.from(input, delta => ({ type: 'tool-input-delta', id: 'card', delta })),
    { type: 'tool-input-end', id: 'card' },
    { type: 'tool-call', toolCallId: 'card', toolName: 'show_creative_brief', input },
    { type: 'finish', finishReason: { unified: 'tool-calls', raw: 'tool_calls' }, usage: {} },
  ];
  const stream = guard.stream({ stream: ReadableStream.from(chunks) }).stream;
  const events = await Array.fromAsync(stream);
  const visible = events
    .filter(event => event.type === 'tool-input-delta')
    .map(event => event.delta)
    .join('');
  assert.doesNotMatch(visible, /confidential|lighthouse|design document/);
  assert.equal(
    events.some(event => event.type === 'tool-call'),
    false,
  );
  assert.equal(
    events
      .filter(event => event.type === 'text-delta')
      .map(event => event.delta)
      .join(''),
    'Let’s change the subject.',
  );
});
