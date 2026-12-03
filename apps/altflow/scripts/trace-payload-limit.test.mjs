import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createTracePayloadLimiter, tracePayloadLimit } from '../src/mastra/trace-payload-limit.ts';

const big = { messages: [{ role: 'user', content: 'x'.repeat(50_000) }] };
const bigBytes = Buffer.byteLength(JSON.stringify(big));

test('oversized input and output of processor, skill and workspace spans become a small marker', () => {
  const limiter = createTracePayloadLimiter(8192);
  for (const type of ['processor_run', 'skill_action', 'workspace_action']) {
    const span = { type, input: big, output: big };
    assert.equal(limiter.process(span), span);
    for (const value of [span.input, span.output]) {
      assert.equal(value.truncated, true);
      assert.equal(value._originalBytes, bigBytes);
      assert.ok(value.preview.length <= 512);
      assert.ok(JSON.stringify(value).length < 1024);
    }
  }
});

test('small payloads and missing fields stay as they are', () => {
  const limiter = createTracePayloadLimiter(8192);
  const input = { messages: ['hi'] };
  const span = { type: 'processor_run', input, output: undefined };
  limiter.process(span);
  assert.equal(span.input, input);
  assert.equal(span.output, undefined);
});

test('model, tool and agent spans are never changed', () => {
  const limiter = createTracePayloadLimiter(8192);
  for (const type of ['model_generation', 'tool_call', 'agent_run', 'model_inference']) {
    const span = { type, input: big, output: big };
    limiter.process(span);
    assert.equal(span.input, big);
    assert.equal(span.output, big);
  }
});

test('processing the same span again (update, then end) keeps the marker', () => {
  const limiter = createTracePayloadLimiter(8192);
  const span = { type: 'processor_run', input: big };
  limiter.process(span);
  const marker = span.input;
  limiter.process(span);
  assert.equal(span.input, marker);
});

test('unserializable payloads return the span untouched without throwing', () => {
  const limiter = createTracePayloadLimiter(10);
  const circular = {};
  circular.self = circular;
  const span = { type: 'processor_run', input: circular, output: 5n };
  assert.equal(limiter.process(span), span);
  assert.equal(span.input, circular);
  assert.equal(limiter.process(undefined), undefined);
});

test('payload limit comes from the environment and falls back on bad values', () => {
  assert.equal(tracePayloadLimit({}), 8192);
  assert.equal(tracePayloadLimit({ ALTFLOW_TRACE_PROCESSOR_PAYLOAD_LIMIT: '1000' }), 1000);
  for (const bad of ['', 'abc', '-5', '0', '1.5', '1e3', '99999999999999999999'])
    assert.equal(tracePayloadLimit({ ALTFLOW_TRACE_PROCESSOR_PAYLOAD_LIMIT: bad }), 8192, bad);
  const limiter = createTracePayloadLimiter(tracePayloadLimit({ ALTFLOW_TRACE_PROCESSOR_PAYLOAD_LIMIT: '100' }));
  const span = { type: 'skill_action', input: { text: 'y'.repeat(200) } };
  limiter.process(span);
  assert.equal(span.input.truncated, true);
});
