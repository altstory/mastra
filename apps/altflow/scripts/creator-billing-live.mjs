// Opt-in real-provider check, driven by the Go Creator integration fixture.
// Keys and the isolated Go endpoint are supplied through the process environment.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient } from '@libsql/client';
import { createCreatorBilling } from '../src/mastra/creator-billing.ts';
import {
  createCreatorMeter,
  creatorMeterContext,
  creatorUsage,
  fetchMeteredCreatorModel,
} from '../src/mastra/creator-meter.ts';

const env = process.env;
for (const key of [
  'CREATOR_LIVE_BACKEND_URL',
  'CREATOR_LIVE_SECRET',
  'CREATOR_LIVE_OPERATION',
  'CREATOR_LIVE_CONVERSATION',
  'CREATOR_LIVE_API_KEY',
]) {
  assert.ok(env[key], `${key} is required`);
}
const base = (env.CREATOR_LIVE_MODEL_URL ?? 'https://modelhub.altflow.cn/v1').replace(/\/$/, '');
let dropReports = false;
const proxy = createServer(async (req, res) => {
  try {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    if (dropReports && !JSON.parse(body).check) {
      res.writeHead(503).end();
      return;
    }
    const response = await fetch(new URL(req.url, env.CREATOR_LIVE_BACKEND_URL), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-creator-timestamp': req.headers['x-creator-timestamp'],
        'x-creator-signature': req.headers['x-creator-signature'],
      },
      body,
    });
    res.writeHead(response.status, { 'content-type': 'application/json' });
    res.end(await response.text());
  } catch {
    res.writeHead(502).end();
  }
});
await new Promise(resolve => proxy.listen(0, '127.0.0.1', resolve));
const dir = await mkdtemp(join(tmpdir(), 'creator-live-'));
let db = createClient({ url: `file:${join(dir, 'meter.db')}` });
try {
  await db.execute('CREATE TABLE creator_gateway_receipts (id TEXT PRIMARY KEY,state TEXT)');
  await db.execute({
    sql: "INSERT INTO creator_gateway_receipts VALUES (?,'accepted')",
    args: [env.CREATOR_LIVE_OPERATION],
  });
  await createCreatorMeter(db);
  const billing = createCreatorBilling({
    backendUrl: `http://127.0.0.1:${proxy.address().port}`,
    secret: env.CREATOR_LIVE_SECRET,
  });
  const context = {
    db,
    billing,
    operationId: env.CREATOR_LIVE_OPERATION,
    userId: 'alice',
    projectId: 'project-a',
    conversationId: env.CREATOR_LIVE_CONVERSATION,
    tokenBudget: 1048576,
  };
  let providerRequests = 0;
  const realFetch = async (...args) => {
    providerRequests++;
    return fetch(...args);
  };
  if (env.CREATOR_LIVE_CASE === 'denied') {
    await creatorMeterContext.run(context, () =>
      assert.rejects(
        fetchMeteredCreatorModel(
          `${base}/chat/completions`,
          { method: 'POST', body: '{}' },
          'qwen3.8-flash',
          false,
          1048576,
          undefined,
          realFetch,
        ),
        /余额不足/,
      ),
    );
    assert.equal(providerRequests, 0);
    process.stdout.write(JSON.stringify({ denied: true, providerRequests }));
  } else {
    const catalogResponse = await fetch(`${base}/model-catalog`, {
      headers: { authorization: `Bearer ${env.CREATOR_LIVE_API_KEY}` },
      signal: AbortSignal.timeout(15000),
    });
    assert.equal(catalogResponse.status, 200);
    const catalog = await catalogResponse.json();
    const product = catalog.free_chat_models.find(model => model.id === 'qwen3.8-flash');
    const option = product.thinking_options.find(option => option.level === 'off');
    assert.ok(option?.target);
    const calls = [];
    for (const mode of ['json', 'stream', 'deferred-stream']) {
      dropReports = mode === 'deferred-stream';
      const stream = mode !== 'json';
      const started = Date.now();
      const response = await creatorMeterContext.run(context, () =>
        fetchMeteredCreatorModel(
          `${base}/chat/completions`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json', authorization: `Bearer ${env.CREATOR_LIVE_API_KEY}` },
            signal: AbortSignal.timeout(60000),
            body: JSON.stringify({
              model: option.target,
              messages: [{ role: 'user', content: `这是计费联调 ${mode}。请用一句话描写雨夜的灯塔，不要解释。` }],
              max_tokens: 128,
              stream,
              ...(stream ? { stream_options: { include_usage: true } } : {}),
            }),
          },
          product.id,
          false,
          1048576,
          { firstByteMs: 30000, idleMs: 15000 },
          realFetch,
        ),
      );
      assert.equal(response.status, 200, `provider failed in ${mode}`);
      let text = '';
      if (stream) {
        const body = await response.text();
        for (const line of body.split('\n')) {
          if (!line.startsWith('data:') || line.includes('[DONE]')) continue;
          text += JSON.parse(line.slice(5)).choices?.[0]?.delta?.content ?? '';
        }
      } else text = (await response.json()).choices?.[0]?.message?.content ?? '';
      assert.ok(text.trim(), `empty model output in ${mode}`);
      const usages = await creatorUsage(db, context.operationId);
      assert.equal(usages.length, calls.length + 1, `provider usage was not persisted in ${mode}`);
      const usage = usages.at(-1);
      assert.ok(usage.promptTokens > 0 && usage.completionTokens > 0);
      calls.push({ mode, text, elapsedMs: Date.now() - started, ...usage });
    }
    await db.execute({
      sql: "UPDATE creator_gateway_receipts SET state='completed' WHERE id=?",
      args: [context.operationId],
    });
    const beforeRestart = await creatorUsage(db, context.operationId);
    db.close();
    db = createClient({ url: `file:${join(dir, 'meter.db')}` });
    const usages = await creatorUsage(db, context.operationId);
    assert.deepEqual(usages, beforeRestart);
    process.stdout.write(
      JSON.stringify({
        providerRequests,
        catalogVersion: catalog.config_version,
        product: product.id,
        target: option.target,
        calls,
        usages,
        restartPreserved: true,
      }),
    );
  }
} finally {
  db.close();
  await new Promise(resolve => proxy.close(resolve));
  await rm(dir, { recursive: true, force: true });
}
