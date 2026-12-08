import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { Agent } from '@mastra/core/agent';
import { Mastra } from '@mastra/core/mastra';
import { MastraServer } from '@mastra/hono';
import { Hono } from 'hono';
import { installProcessGuards } from '../src/mastra/process-guards.ts';
import { createThreadSubscriptionDrain } from '../src/mastra/thread-subscriptions.ts';

if (process.argv.includes('--serve-fixture')) {
  const drain = createThreadSubscriptionDrain();
  const agent = new Agent({ id: 'creator', name: 'Creator', instructions: 'Write.', model: 'openai/gpt-4o' });
  const mastra = new Mastra({ agents: { creator: agent }, server: { middleware: drain.middleware }, logger: false });
  const app = new Hono();
  let release;
  const pending = new Promise(resolve => {
    release = resolve;
  });
  app.get('/active', async c => {
    process.send({ active: true });
    await pending;
    return c.text('Task completed');
  });
  await new MastraServer({ mastra, app, prefix: '/api' }).init();
  const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  installProcessGuards({ logger: console, hardExitMs: 2000, onShutdown: () => drain.close() });
  process.on('SIGTERM', () => server.close(() => process.exit(0)));
  process.on('message', message => {
    if (message === 'release') release();
    if (message === 'drain') {
      drain.close();
      process.send({ drained: true });
    }
  });
  process.send({ port: server.address().port });
} else {
  test('shutdown closes idle thread subscriptions while active requests finish', { timeout: 15_000 }, async t => {
    const child = fork(fileURLToPath(import.meta.url), ['--serve-fixture'], {
      execArgv: ['--import', 'tsx'],
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    });
    t.after(() => child.kill('SIGKILL'));
    let diagnostics = '';
    child.stderr.on('data', chunk => {
      diagnostics += chunk;
    });
    child.stdout.on('data', chunk => {
      diagnostics += chunk;
    });
    const [{ port }] = await once(child, 'message');
    assert.ok(port, diagnostics);
    const base = `http://127.0.0.1:${port}`;
    const subscribe = () =>
      fetch(`${base}/api/agents/creator/threads/subscribe`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ threadId: 'story' }),
        signal: AbortSignal.timeout(10_000),
      });
    const readers = [];
    for (let i = 0; i < 20; i++) {
      const response = await subscribe();
      assert.equal(response.status, 200, diagnostics);
      const reader = response.body.getReader();
      assert.match(new TextDecoder().decode((await reader.read()).value), /connected/);
      readers.push(reader);
    }
    // A disconnected browser must not leave a subscription behind.
    await readers.pop().cancel();
    const activeStarted = once(child, 'message');
    const active = fetch(`${base}/active`);
    void active.catch(() => {});
    await activeStarted;
    const exited = once(child, 'exit');
    child.kill('SIGTERM');
    await Promise.all(
      readers.map(async reader => {
        while (!(await reader.read()).done) {}
      }),
    );
    child.send('release');
    assert.equal(await (await active).text(), 'Task completed');
    assert.deepEqual(await exited, [0, null], diagnostics);
  });

  test('shutdown rejects subscriptions opened during the drain', { timeout: 10_000 }, async t => {
    const child = fork(fileURLToPath(import.meta.url), ['--serve-fixture'], {
      execArgv: ['--import', 'tsx'],
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    });
    t.after(() => child.kill('SIGKILL'));
    const [{ port }] = await once(child, 'message');
    const drained = once(child, 'message');
    child.send('drain');
    await drained;
    const response = await fetch(`http://127.0.0.1:${port}/api/agents/creator/threads/subscribe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ threadId: 'story' }),
    });
    assert.equal(response.status, 503);
  });
}
