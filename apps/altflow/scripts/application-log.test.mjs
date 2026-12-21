import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { applicationLogger, requestLogging } from '../src/mastra/application-log.ts';

import { FileStorageError } from '../src/mastra/file-storage-error.ts';
import { creatorRouteFailure } from '../src/mastra/routes/creator-route-failure.ts';

if (process.argv.includes('--serve-fixture')) {
  const secret = 'SENSITIVE_FIXTURE_CONTENT';
  applicationLogger
    .child({ job_id: 'backup-fixture', prompt: secret })
    .child({ cookie: secret })
    .warn('trace.backup.retry', {
      event: 'trace.backup.retry',
      outcome: 'retry',
      stage: 'trace',
      error_code: 'BACKUP_RETRY',
      error: new TypeError(secret),
      authorization: secret,
      cookie: secret,
      body: secret,
    });
  applicationLogger.error(secret, { error: new Error(secret), prompt: secret.repeat(10000) });
  applicationLogger.info('model.call.completed', {
    event: 'model.call.completed',
    job_id: 'operation-fixture',
    trace_id: 'trace-fixture',
    model_id: 'deepseek-v4-pro',
    input_tokens: 123,
    output_tokens: 45,
    request_id: secret + '\ninvalid',
  });
  const app = new Hono();
  app.onError((_error, c) => c.text('failed', 500));
  app.use('*', requestLogging);
  app.post('/ok', async c => {
    await new Promise(resolve => setImmediate(resolve));
    applicationLogger.info('model.call.completed', { event: 'model.call.completed', outcome: 'success' });
    return c.text('ok');
  });
  app.post('/denied', c => c.text('no', 403));
  app.post('/failed', c => c.text('unavailable', 503));
  app.post('/throws', () => {
    throw new Error(secret);
  });
  app.post('/converted', c => {
    const failure = creatorRouteFailure('file/preview', new TypeError(secret));
    return c.json(failure.body, failure.status);
  });
  app.post('/unreadable', c => {
    const failure = creatorRouteFailure(
      'file/preview',
      new FileStorageError('文档无法解析', 400, 'DOCUMENT_UNREADABLE'),
    );
    return c.json(failure.body, failure.status);
  });
  app.post('/quota', c => {
    const failure = creatorRouteFailure('file', new FileStorageError('空间不足', 413, 'STORAGE_QUOTA_EXCEEDED'));
    return c.json(failure.body, failure.status);
  });
  const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  process.send({ port: server.address().port });
  process.on('message', message => {
    if (message === 'close') server.close();
  });
  process.on('disconnect', () => server.close());
} else {
  test(
    'JSON stdout correlates concurrent HTTP requests and excludes credentials, prompts and error text',
    { timeout: 15000 },
    async t => {
      const child = fork(fileURLToPath(import.meta.url), ['--serve-fixture'], {
        execArgv: ['--import', 'tsx'],
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
        env: { ...process.env, ALTFLOW_ENV: 'test' },
      });
      t.after(() => child.kill('SIGKILL'));
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', chunk => {
        stdout += chunk;
      });
      child.stderr.on('data', chunk => {
        stderr += chunk;
      });
      const [{ port }] = await once(child, 'message');
      const responses = await Promise.all(
        ['one', 'two'].map(id =>
          fetch(`http://127.0.0.1:${port}/ok?secret=SENSITIVE_FIXTURE_CONTENT`, {
            method: 'POST',
            headers: { 'x-request-id': id, authorization: 'SENSITIVE_FIXTURE_CONTENT' },
            body: 'SENSITIVE_FIXTURE_CONTENT',
          }),
        ),
      );
      assert.deepEqual(
        responses.map(r => r.headers.get('x-request-id')),
        ['one', 'two'],
      );
      for (const [path, status] of [
        ['denied', 403],
        ['failed', 503],
        ['throws', 500],
      ]) {
        const response = await fetch(`http://127.0.0.1:${port}/${path}`, { method: 'POST' });
        assert.equal(response.status, status);
        assert.match(response.headers.get('x-request-id'), /^[a-f0-9-]{36}$/);
      }
      const converted = await fetch('http://127.0.0.1:' + port + '/converted', { method: 'POST' });
      assert.equal(converted.status, 503);
      assert.deepEqual(await converted.json(), { error: 'Creator service unavailable' });
      const unreadable = await fetch('http://127.0.0.1:' + port + '/unreadable', { method: 'POST' });
      assert.equal(unreadable.status, 400);
      assert.equal((await unreadable.json()).code, 'DOCUMENT_UNREADABLE');
      const quota = await fetch('http://127.0.0.1:' + port + '/quota', { method: 'POST' });
      assert.equal(quota.status, 413);
      assert.equal((await quota.json()).code, 'STORAGE_QUOTA_EXCEEDED');
      const exited = once(child, 'exit');
      child.send('close');
      child.disconnect();
      await exited;
      assert.ok(!stdout.includes('SENSITIVE_FIXTURE_CONTENT'), stdout);
      assert.ok(!stderr.includes('SENSITIVE_FIXTURE_CONTENT'), stderr);
      const lines = stdout
        .trim()
        .split('\n')
        .map(line => JSON.parse(line));
      for (const log of lines) {
        assert.match(log.timestamp, /^\d{4}-\d{2}-\d{2}T.*\.\d{3}Z$/);
        assert.equal(log.service, 'altflow-agent');
        assert.equal(log.env, 'test');
        assert.ok(['info', 'warn', 'error'].includes(log.level));
        assert.ok(log.event && log.message);
        assert.ok(JSON.stringify(log).length < 4096);
      }
      const backup = lines.find(log => log.event === 'trace.backup.retry');
      assert.equal(backup.job_id, 'backup-fixture');
      assert.equal(backup.error_type, 'TypeError');
      assert.equal(backup.level, 'warn');
      assert.equal(backup.outcome, 'retry');
      const model = lines.find(log => log.job_id === 'operation-fixture');
      assert.equal(model.trace_id, 'trace-fixture');
      assert.equal(model.input_tokens, 123);
      assert.equal(model.request_id, undefined);
      for (const id of ['one', 'two']) {
        assert.equal(lines.filter(log => log.request_id === id && log.event === 'model.call.completed').length, 1);
        assert.equal(lines.filter(log => log.request_id === id && log.event === 'http.response.created').length, 1);
      }
      assert.equal(lines.find(log => log.http_status === 403).level, 'warn');
      assert.equal(lines.find(log => log.http_status === 503).level, 'error');
      const convertedLogs = lines.filter(log => log.request_id === converted.headers.get('x-request-id'));
      assert.equal(convertedLogs.length, 1, 'one final error per HTTP request');
      assert.equal(convertedLogs[0].error_type, 'TypeError');
      assert.equal(convertedLogs[0].error_code, 'CREATOR_ROUTE_FAILED');
      assert.equal(lines.find(log => log.error_code === 'DOCUMENT_UNREADABLE').level, 'warn');
      assert.ok(!lines.some(log => log.error_code === 'STORAGE_QUOTA_EXCEEDED'));
    },
  );
}
