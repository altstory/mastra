import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient } from '@libsql/client';
import { createSqlClient } from '../src/mastra/sql-client.ts';
import { createCreatorBilling } from '../src/mastra/creator-billing.ts';
import { creatorBillingFixture } from './creator-billing-fixture.mjs';
import {
  grantCreatorAllowance,
  creatorAllowance,
  claimCreatorCall,
  createCreatorMeter,
  creatorMeterContext,
  creatorUsage,
  estimateCreatorTokens,
  fetchMeteredCreatorModel,
} from '../src/mastra/creator-meter.ts';
test('positive balance admits large main and compaction calls without reserving token chunks', async t => {
  const { billing, state: billingState } = await creatorBillingFixture(t);
  const db = createClient({ url: ':memory:' });
  t.after(() => db.close());
  await db.batch([
    'CREATE TABLE creator_gateway_receipts (id TEXT PRIMARY KEY, state TEXT NOT NULL)',
    "INSERT INTO creator_gateway_receipts VALUES ('turn', 'accepted')",
  ]);
  await createCreatorMeter(db);
  // Old signed allowance updates remain accepted, but never constrain a new call.
  await grantCreatorAllowance(db, 'turn', 1);
  await grantCreatorAllowance(db, 'turn', 0);
  assert.equal(Number((await creatorAllowance(db, 'turn')).allowed), 1);
  await creatorMeterContext.run({ billing, db, operationId: 'turn', tokenBudget: 262144 }, async () => {
    const first = await claimCreatorCall('qwen3.8-max', false, 150000);
    const concurrent = await claimCreatorCall('qwen3.8-max', true, 150000);
    await concurrent.finish(null);
    await first.finish({ inputTokens: 9000, outputTokens: 1000, cacheReadTokens: 0 });
    const second = await claimCreatorCall('qwen3.8-max', true, 150000);
    await second.finish(null);
    const third = await claimCreatorCall('qwen3.8-max', false, 110000);
    await third.finish(null);
    assert.equal(billingState.requests.filter(request => request.check).length, 4);
    assert.equal(billingState.seen.size, 1);
    // The failed second call is left out of the bill; only the verified first call is reported.
    assert.deepEqual(
      (await creatorUsage(db, 'turn')).map(usage => usage.promptTokens),
      [9000],
    );
  });
});

test('a stopped run settles with the usage it already incurred', async t => {
  const { billing, state: billingState } = await creatorBillingFixture(t);
  const db = createClient({ url: ':memory:' });
  t.after(() => db.close());
  await db.batch([
    'CREATE TABLE creator_gateway_receipts (id TEXT PRIMARY KEY, state TEXT NOT NULL)',
    "INSERT INTO creator_gateway_receipts VALUES ('stopped','accepted'),('failed','accepted')",
  ]);
  await createCreatorMeter(db);
  const usage = { inputTokens: 100, outputTokens: 20, cacheReadTokens: 0 };
  await creatorMeterContext.run({ billing, db, operationId: 'stopped', tokenBudget: 262144 }, async () => {
    await (await claimCreatorCall('qwen3.8-max', false, 8000)).finish(usage);
    await (await claimCreatorCall('qwen3.8-max', false, 8000)).finish(null);
  });
  const settled = await creatorUsage(db, 'stopped');
  assert.deepEqual(
    settled.map(call => call.promptTokens),
    [100],
  );

  await creatorMeterContext.run({ billing, db, operationId: 'failed', tokenBudget: 262144 }, async () => {
    await (await claimCreatorCall('qwen3.8-max', false, 8000)).finish(null);
  });
  assert.deepEqual(await creatorUsage(db, 'failed'), []);
});

test('a model call still open settles later, but an abandoned one is dropped', async t => {
  const { billing, state: billingState } = await creatorBillingFixture(t);
  const db = createClient({ url: ':memory:' });
  t.after(() => db.close());
  await db.batch([
    'CREATE TABLE creator_gateway_receipts (id TEXT PRIMARY KEY, state TEXT NOT NULL)',
    "INSERT INTO creator_gateway_receipts VALUES ('open','interrupted')",
  ]);
  await createCreatorMeter(db);
  const startedMs = Date.now();
  await db.execute({
    sql: "INSERT INTO creator_gateway_calls (id,operation_id,model_id,purpose,ceiling,started_ms) VALUES ('c1','open','qwen3.8-max','creator',8000,?)",
    args: [startedMs],
  });
  assert.equal(await creatorUsage(db, 'open', startedMs + 149_000), null);
  assert.deepEqual(await creatorUsage(db, 'open', startedMs + 151_000), []);
});

test('a long call finishing after cancellation is included before the terminal bill becomes complete', async t => {
  const { billing } = await creatorBillingFixture(t);
  const db = createClient({ url: ':memory:' });
  t.after(() => db.close());
  await db.batch([
    'CREATE TABLE creator_gateway_receipts (id TEXT PRIMARY KEY,state TEXT)',
    "INSERT INTO creator_gateway_receipts VALUES ('late','accepted')",
  ]);
  await createCreatorMeter(db);
  await creatorMeterContext.run({ billing, db, operationId: 'late', tokenBudget: 262144 }, async () => {
    const call = await claimCreatorCall('qwen3.8-max', false, 8000);
    const cancelledAt = Date.now();
    await db.execute({ sql: 'UPDATE creator_gateway_calls SET started_ms=?', args: [cancelledAt - 300_000] });
    await db.execute("UPDATE creator_gateway_receipts SET state='cancelled'");
    assert.equal(await creatorUsage(db, 'late', cancelledAt, false, cancelledAt), null);
    await call.finish({ inputTokens: 1234, outputTokens: 20, cacheReadTokens: 0 });
    const usage = await creatorUsage(db, 'late', Date.now(), false, cancelledAt);
    assert.equal(usage.length, 1);
    assert.equal(usage[0].promptTokens, 1234);
    // A genuinely abandoned call still clears after the post-terminal settling window.
    await db.execute('UPDATE creator_gateway_calls SET ended_ms=NULL,usage=NULL');
    assert.deepEqual(await creatorUsage(db, 'late', cancelledAt + 151_000, false, cancelledAt), []);
  });
});

test('long free chat checks every call and reports usage without token renewals', async t => {
  const { billing, state: billingState } = await creatorBillingFixture(t);
  const db = createClient({ url: ':memory:' });
  t.after(() => db.close());
  await db.batch([
    'CREATE TABLE creator_gateway_receipts (id TEXT PRIMARY KEY, state TEXT NOT NULL)',
    "INSERT INTO creator_gateway_receipts VALUES ('long', 'accepted')",
  ]);
  await createCreatorMeter(db);
  let requests = 0;
  const server = createServer(async (req, res) => {
    for await (const _ of req) {
    }
    requests++;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ usage: { prompt_tokens: 5000, completion_tokens: 1000 } }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const completion = creatorMeterContext.run({ billing, db, operationId: 'long', tokenBudget: 262144 }, async () => {
    for (let index = 0; index < 45; index++) {
      const response = await fetchMeteredCreatorModel(
        `http://127.0.0.1:${server.address().port}/completion`,
        { method: 'POST', body: '{}' },
        'qwen3.8-max',
        index === 2,
        index === 44 ? 1 : 8000,
      );
      await response.json();
    }
  });
  await completion;
  assert.equal(requests, 45);
  const usages = await creatorUsage(db, 'long');
  assert.equal(usages.length, 45);
  assert.equal(
    usages.reduce((sum, usage) => sum + usage.promptTokens + usage.completionTokens, 0),
    270000,
  );
  assert.equal(billingState.requests.filter(request => request.check).length, 45);
  assert.equal(billingState.seen.size, 45);
  await db.execute("UPDATE creator_gateway_receipts SET state='completed' WHERE id='long'");
  await creatorMeterContext.run({ billing, db, operationId: 'long', tokenBudget: 262144 }, () =>
    assert.rejects(claimCreatorCall('qwen3.8-max', false, 1), /no longer active/),
  );
});

test('a request cancelled before dispatch leaves no unknown billable call', async t => {
  const { billing, state: billingState } = await creatorBillingFixture(t);
  const db = createClient({ url: ':memory:' });
  t.after(() => db.close());
  await db.batch([
    'CREATE TABLE creator_gateway_receipts (id TEXT PRIMARY KEY, state TEXT NOT NULL)',
    "INSERT INTO creator_gateway_receipts VALUES ('cancelled','accepted')",
  ]);
  await createCreatorMeter(db);
  await creatorMeterContext.run({ billing, db, operationId: 'cancelled', tokenBudget: 262144 }, () =>
    assert.rejects(
      fetchMeteredCreatorModel(
        'http://127.0.0.1:1/must-not-dispatch',
        { signal: AbortSignal.abort() },
        'qwen3.8-max',
        false,
        8000,
      ),
      /abort/i,
    ),
  );
  assert.deepEqual(await creatorUsage(db, 'cancelled'), []);
});

test('empty balance and cancellation during admission never dispatch a model request', async t => {
  const { billing, state: billingState } = await creatorBillingFixture(t);
  const db = createClient({ url: ':memory:' });
  t.after(() => db.close());
  await db.batch([
    'CREATE TABLE creator_gateway_receipts (id TEXT PRIMARY KEY, state TEXT NOT NULL)',
    "INSERT INTO creator_gateway_receipts VALUES ('denied','accepted'),('aborted','accepted')",
  ]);
  await createCreatorMeter(db);
  for (const operationId of ['denied', 'aborted']) {
    const controller = new AbortController();
    billingState.allowed = operationId !== 'denied';
    billingState.beforeCheck = operationId === 'aborted' ? async () => controller.abort() : undefined;
    await creatorMeterContext.run({ billing, db, operationId, tokenBudget: 262144 }, () =>
      assert.rejects(
        fetchMeteredCreatorModel(
          'http://127.0.0.1:1/must-not-dispatch',
          { signal: controller.signal },
          'qwen3.8-max',
          false,
          300000,
        ),
        operationId === 'denied' ? /余额不足/ : /abort/i,
      ),
    );
    assert.deepEqual(await creatorUsage(db, operationId), []);
  }
});

test('a call stopped by the user mid-stream is billed by estimate, an upstream failure is not', async t => {
  const { billing, state: billingState } = await creatorBillingFixture(t);
  const db = createClient({ url: ':memory:' });
  t.after(() => db.close());
  await db.batch([
    'CREATE TABLE creator_gateway_receipts (id TEXT PRIMARY KEY, state TEXT NOT NULL)',
    "INSERT INTO creator_gateway_receipts VALUES ('stop','accepted'),('upstream','accepted')",
  ]);
  await createCreatorMeter(db);
  const body = JSON.stringify({ messages: [{ role: 'user', content: '写'.repeat(1000) }] });
  const events = [
    { choices: [{ delta: { content: '你好'.repeat(50) } }] },
    { choices: [{ delta: { reasoning_content: 'abcd'.repeat(10) } }] },
  ];
  const hanging = () =>
    Promise.resolve(
      new Response(
        new ReadableStream({
          start(controller) {
            for (const event of events)
              controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`));
          },
        }),
        { headers: { 'content-type': 'text/event-stream' } },
      ),
    );
  const controller = new AbortController();
  await creatorMeterContext.run({ billing, db, operationId: 'stop', tokenBudget: 262144 }, async () => {
    const response = await fetchMeteredCreatorModel(
      'http://upstream.test',
      { method: 'POST', body, signal: controller.signal },
      'qwen3.8-max',
      false,
      8000,
      undefined,
      hanging,
    );
    const reader = response.body.getReader();
    await reader.read();
    await reader.read();
    controller.abort();
    await reader.cancel();
  });
  const [stopped] = await creatorUsage(db, 'stop');
  assert.equal(stopped.promptTokens, estimateCreatorTokens(body));
  assert.equal(stopped.cacheReadTokens, stopped.promptTokens);
  assert.equal(stopped.completionTokens, 80);

  await creatorMeterContext.run({ billing, db, operationId: 'upstream', tokenBudget: 262144 }, () =>
    fetchMeteredCreatorModel(
      'http://upstream.test',
      { method: 'POST', body },
      'qwen3.8-max',
      false,
      8000,
      undefined,
      () => Promise.resolve(new Response('unavailable', { status: 500 })),
    ),
  );
  assert.deepEqual(await creatorUsage(db, 'upstream'), []);
});

test('a failed usage delivery stays queryable for Go reconciliation and an unavailable balance check blocks new work', async t => {
  const { billing, state } = await creatorBillingFixture(t);
  const db = createClient({ url: ':memory:' });
  t.after(() => db.close());
  await db.batch([
    'CREATE TABLE creator_gateway_receipts (id TEXT PRIMARY KEY, state TEXT NOT NULL)',
    "INSERT INTO creator_gateway_receipts VALUES ('retry','accepted')",
  ]);
  await createCreatorMeter(db);
  await creatorMeterContext.run({ billing, db, operationId: 'retry', tokenBudget: 262144 }, async () => {
    const first = await claimCreatorCall('qwen3.8-max', false, 8000);
    state.unavailable = true;
    await first.finish({ inputTokens: 1234, outputTokens: 20, cacheReadTokens: 0 });
    assert.equal((await creatorUsage(db, 'retry')).length, 1);
    assert.equal(state.seen.size, 0);
    await assert.rejects(claimCreatorCall('qwen3.8-max', false, 8000), /billing service unavailable/);
    const { rows } = await db.execute('SELECT count(*) AS count FROM creator_gateway_calls');
    assert.equal(Number(rows[0].count), 1);
    state.unavailable = false;
    const next = await claimCreatorCall('qwen3.8-max', false, 8000);
    assert.equal(state.seen.size, 0);
    await next.finish({ inputTokens: 50, outputTokens: 10, cacheReadTokens: 0 });
    assert.equal(state.seen.size, 1);
    assert.deepEqual(
      (await creatorUsage(db, 'retry')).map(call => call.promptTokens),
      [1234, 50],
    );
  });
});

test('billing signs the same canonical bytes as the Go verifier', async t => {
  const expectedBody =
    '{"userId":"alice","projectId":"project-a","conversationId":"conversation-a","operationId":"operation-a","check":true,"usages":[]}';
  const expectedSignature = '605ae74fcf53de8cda5d2db422c18b2b062daedfcfece5011daddef5dc2c980b';
  let receivedBody, receivedSignature;
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    receivedBody = Buffer.concat(chunks).toString();
    receivedSignature = req.headers['x-creator-signature'];
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"allowed":true}');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  t.mock.method(Date, 'now', () => 1700000000000);
  const billing = createCreatorBilling({
    backendUrl: `http://127.0.0.1:${server.address().port}`,
    secret: 'fixture-creator-billing-secret-at-least-32',
  });
  await billing(
    { userId: 'alice', projectId: 'project-a', conversationId: 'conversation-a', operationId: 'operation-a' },
    [],
    true,
  );
  assert.equal(receivedBody, expectedBody);
  assert.equal(receivedSignature, expectedSignature);
});

for (const stream of [false, true]) {
  test(`a successful ${
    stream ? 'stream' : 'JSON response'
  } survives a billing outage after its usage is persisted`, async t => {
    const { billing, state } = await creatorBillingFixture(t);
    const db = createClient({ url: ':memory:' });
    t.after(() => db.close());
    await db.batch([
      'CREATE TABLE creator_gateway_receipts (id TEXT PRIMARY KEY,state TEXT)',
      "INSERT INTO creator_gateway_receipts VALUES ('complete','accepted')",
    ]);
    await createCreatorMeter(db);
    const server = createServer(async (req, res) => {
      for await (const chunk of req) {
      }
      state.unavailable = true;
      if (stream) {
        res.setHeader('content-type', 'text/event-stream');
        res.end(
          [
            'data: ' + JSON.stringify({ choices: [{ delta: { content: 'Finished story' } }] }),
            'data: ' + JSON.stringify({ choices: [], usage: { prompt_tokens: 120, completion_tokens: 30 } }),
            'data: [DONE]',
            '',
          ].join('\n\n'),
        );
      } else {
        res.setHeader('content-type', 'application/json');
        res.end(
          JSON.stringify({
            choices: [{ message: { content: 'Finished story' } }],
            usage: { prompt_tokens: 120, completion_tokens: 30 },
          }),
        );
      }
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise(resolve => server.close(resolve)));
    await creatorMeterContext.run({ billing, db, operationId: 'complete', tokenBudget: 262144 }, async () => {
      const response = await fetchMeteredCreatorModel(
        `http://127.0.0.1:${server.address().port}/completion`,
        { method: 'POST', body: JSON.stringify({ stream }) },
        'qwen3.8-max',
        false,
        8000,
      );
      if (stream) {
        const body = await response.text();
        assert.match(body, /Finished story/);
        assert.match(body, /data: \[DONE\]/);
      } else {
        assert.equal((await response.json()).choices[0].message.content, 'Finished story');
      }
    });
    const usage = await creatorUsage(db, 'complete');
    assert.equal(usage.length, 1);
    assert.equal(usage[0].promptTokens, 120);
    assert.equal(usage[0].completionTokens, 30);
  });
}

test('terminal usage remains queryable after restart without a sender or browser poll', async t => {
  const { billing, state } = await creatorBillingFixture(t);
  const dir = await mkdtemp(join(tmpdir(), 'creator-billing-restart-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const url = `file:${join(dir, 'meter.db')}`;
  let db = createSqlClient({ url });
  await db.executeMultiple(`CREATE TABLE creator_gateway_receipts (id TEXT PRIMARY KEY,state TEXT);
    INSERT INTO creator_gateway_receipts VALUES ('restart','accepted');`);
  await createCreatorMeter(db);
  await creatorMeterContext.run({ billing, db, operationId: 'restart', tokenBudget: 262144 }, async () => {
    const call = await claimCreatorCall('qwen3.8-max', false, 8000);
    state.unavailable = true;
    await call.finish({ inputTokens: 1234, outputTokens: 20, cacheReadTokens: 0 });
  });
  await db.execute("UPDATE creator_gateway_receipts SET state='completed'");
  db.close();
  db = createSqlClient({ url });
  t.after(() => db.close());
  await createCreatorMeter(db);
  const usage = await creatorUsage(db, 'restart');
  assert.equal(usage.length, 1);
  assert.equal(usage[0].promptTokens, 1234);
  assert.equal(usage[0].completionTokens, 20);
  assert.equal(state.seen.size, 0);
  assert.equal('billingPending' in usage[0], false);
  assert.equal('billingScope' in usage[0], false);
});
