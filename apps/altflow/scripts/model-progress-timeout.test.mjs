import { creatorBillingFixture } from './creator-billing-fixture.mjs';
import { createClient } from '@libsql/client';
import { createCreatorMeter } from '../src/mastra/creator-meter.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { creatorMeterContext, fetchMeteredCreatorModel } from '../src/mastra/creator-meter.ts';
import { ModelProgressTimeoutError, fetchWithProgressTimeout } from '../src/mastra/model-progress-timeout.ts';
import {
  DEFAULT_MAX_STEPS,
  DEFAULT_MODEL_IDLE_TIMEOUT_MS,
  DEFAULT_MODEL_MAX_RETRIES,
  executionPolicy,
} from '../src/mastra/agents/execution-policy.ts';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const encoder = new TextEncoder();
const timeouts = { firstByteMs: 40, idleMs: 40 };

/** A fetch that honours the abort signal like the real one: the pending promise rejects on abort. */
const hangingFetch = (_url, init) =>
  new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true }));

/** A fetch whose body emits the given chunks with the given delays, then stalls or ends. */
const streamingFetch =
  (delays, { stall = false } = {}) =>
  (_url, init) => {
    const body = new ReadableStream({
      async start(controller) {
        init.signal.addEventListener('abort', () => controller.error(init.signal.reason), { once: true });
        for (const [index, delay] of delays.entries()) {
          await sleep(delay);
          try {
            controller.enqueue(encoder.encode(`data: ${index}\n\n`));
          } catch {
            return;
          }
        }
        if (!stall) controller.close();
      },
    });
    return Promise.resolve(new Response(body, { headers: { 'content-type': 'text/event-stream' } }));
  };

test('an upstream that never responds is aborted by the first-byte timeout', async () => {
  const started = Date.now();
  await assert.rejects(
    fetchWithProgressTimeout('http://upstream.test', {}, timeouts, hangingFetch),
    error => error instanceof ModelProgressTimeoutError && error.phase === 'first-byte',
  );
  assert.ok(Date.now() - started < 1000);
});

test('a transport that ignores the abort signal still cannot hang the request', async () => {
  const neverSettles = () => new Promise(() => {});
  await assert.rejects(
    fetchWithProgressTimeout('http://upstream.test', {}, timeouts, neverSettles),
    ModelProgressTimeoutError,
  );
});

test('a stream that goes silent after the headers is errored by the idle timeout', async () => {
  const response = await fetchWithProgressTimeout(
    'http://upstream.test',
    {},
    timeouts,
    streamingFetch([5], { stall: true }),
  );
  const reader = response.body.getReader();
  assert.equal((await reader.read()).done, false);
  await assert.rejects(reader.read(), error => error instanceof ModelProgressTimeoutError && error.phase === 'idle');
});

test('a long stream that keeps producing data is never cut off by total duration', async () => {
  // 8 chunks 25ms apart: 200ms in total, five times the 40ms idle limit.
  const response = await fetchWithProgressTimeout(
    'http://upstream.test',
    {},
    timeouts,
    streamingFetch(Array(8).fill(25)),
  );
  const text = await response.text();
  assert.equal(text.split('\n\n').filter(Boolean).length, 8);
});

test('a caller abort is passed through and is not reported as a timeout', async () => {
  const caller = new AbortController();
  const pending = fetchWithProgressTimeout('http://upstream.test', { signal: caller.signal }, timeouts, hangingFetch);
  const reason = new Error('user stopped');
  caller.abort(reason);
  await assert.rejects(pending, error => error === reason);
});

test('timeouts of 0 leave fetch untouched', async () => {
  let seen;
  const response = await fetchWithProgressTimeout(
    'http://x.test',
    { method: 'POST' },
    { firstByteMs: 0, idleMs: 0 },
    (_url, init) => {
      seen = init;
      return Promise.resolve(new Response('ok'));
    },
  );
  assert.equal(await response.text(), 'ok');
  assert.equal(seen.signal, undefined);
});

test('a timed-out metered request settles its own reservation and a retry claims a separate one', async t => {
  const { billing } = await creatorBillingFixture(t);
  const db = createClient({ url: ':memory:' });
  t.after(() => db.close());
  await db.batch([
    'CREATE TABLE creator_gateway_receipts (id TEXT PRIMARY KEY,state TEXT)',
    "INSERT INTO creator_gateway_receipts VALUES ('op-1','accepted')",
  ]);
  await createCreatorMeter(db);
  const context = { billing, db, operationId: 'op-1', tokenBudget: 1000 };
  await creatorMeterContext.run(context, async () => {
    for (let attempt = 1; attempt <= 3; attempt++) {
      await assert.rejects(
        fetchMeteredCreatorModel(
          'http://upstream.test',
          { method: 'POST', body: '{}' },
          'qwen3.8-max',
          false,
          10,
          timeouts,
          hangingFetch,
        ),
        ModelProgressTimeoutError,
      );
      // Every claimed call is finished exactly once before the next attempt starts: nothing stays open.
      const { rows } = await db.execute('SELECT count(*) AS total,count(ended_ms) AS ended FROM creator_gateway_calls');
      assert.equal(Number(rows[0].total), attempt);
      assert.equal(Number(rows[0].ended), attempt);
    }
  });
});

test('step limit, retries and timeouts resolve from the environment with safe defaults', () => {
  const defaults = executionPolicy({});
  assert.equal(defaults.loop.maxSteps, DEFAULT_MAX_STEPS);
  assert.ok(DEFAULT_MAX_STEPS >= 200 && Number.isSafeInteger(DEFAULT_MAX_STEPS));
  assert.equal(defaults.loop.modelSettings.maxRetries, DEFAULT_MODEL_MAX_RETRIES);
  assert.equal(defaults.modelProgressTimeouts.idleMs, DEFAULT_MODEL_IDLE_TIMEOUT_MS);
  assert.equal(defaults.modelProgressTimeouts.firstByteMs, 300_000);
  assert.equal(defaults.drainTimeoutMs, 20_000);
  assert.equal(defaults.loop.toolCallConcurrency.limit, 10);

  const custom = executionPolicy({
    ALTFLOW_MAX_STEPS: '1000',
    ALTFLOW_MODEL_MAX_RETRIES: '0',
    ALTFLOW_MODEL_FIRST_BYTE_TIMEOUT_MS: '30000',
    ALTFLOW_MODEL_IDLE_TIMEOUT_MS: '0',
    ALTFLOW_DRAIN_TIMEOUT_MS: '20000',
  });
  assert.equal(custom.loop.maxSteps, 1000);
  assert.equal(custom.loop.modelSettings.maxRetries, 0);
  assert.deepEqual(custom.modelProgressTimeouts, { firstByteMs: 30_000, idleMs: 0 });
  assert.equal(custom.drainTimeoutMs, 20_000);
});

test('unusable values fall back to the defaults instead of failing startup', t => {
  t.mock.method(console, 'warn', () => {});
  const policy = executionPolicy({
    ALTFLOW_MAX_STEPS: 'abc',
    ALTFLOW_MODEL_MAX_RETRIES: '-1',
    ALTFLOW_MODEL_IDLE_TIMEOUT_MS: '1.5',
    ALTFLOW_DRAIN_TIMEOUT_MS: '99999999999',
  });
  assert.equal(policy.loop.maxSteps, DEFAULT_MAX_STEPS);
  assert.equal(policy.loop.modelSettings.maxRetries, DEFAULT_MODEL_MAX_RETRIES);
  assert.equal(policy.modelProgressTimeouts.idleMs, DEFAULT_MODEL_IDLE_TIMEOUT_MS);
  assert.equal(policy.drainTimeoutMs, 20_000);
});
