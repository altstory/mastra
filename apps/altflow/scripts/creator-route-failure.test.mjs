import assert from 'node:assert/strict';
import { test } from 'node:test';
import { creatorRouteFailure } from '../src/mastra/routes/creator-route-failure.ts';
import { FileStorageError } from '../src/mastra/file-storage-error.ts';

test('unexpected route failures stay 503 but log the route and error class', t => {
  const lines = [];
  t.mock.method(console, 'error', (...args) => lines.push(args));
  const cause = Object.assign(new Error('worker exited'), { code: 'ERR_WORKER_EXIT' });
  const failure = creatorRouteFailure('file/preview', new TypeError('convert failed', { cause }));
  assert.deepEqual(failure, { status: 503, body: { error: 'Creator service unavailable' } });
  assert.equal(lines.length, 1);
  assert.equal(lines[0][0], '[altflow creator-gateway] route failed');
  assert.deepEqual(JSON.parse(lines[0][1]), {
    route: 'file/preview',
    status: 503,
    name: 'TypeError',
    message: 'convert failed',
    cause: { name: 'Error', code: 'ERR_WORKER_EXIT', message: 'worker exited' },
  });
});

test('storage 5xx keeps its status, returns its message and is logged', t => {
  const lines = [];
  t.mock.method(console, 'error', (...args) => lines.push(args));
  const failure = creatorRouteFailure(
    'file/preview',
    new FileStorageError('Office 解析队列已满，请稍后重试', 503, 'DOCUMENT_BUSY'),
  );
  assert.deepEqual(failure, {
    status: 503,
    body: { error: 'File unavailable', message: 'Office 解析队列已满，请稍后重试', code: 'DOCUMENT_BUSY' },
  });
  assert.equal(lines.length, 1);
  assert.deepEqual(JSON.parse(lines[0][1]), {
    route: 'file/preview',
    status: 503,
    name: 'Error',
    code: 'DOCUMENT_BUSY',
    message: 'Office 解析队列已满，请稍后重试',
  });
});

test('unreadable documents are a logged 400 that carries the converter verdict', t => {
  const lines = [];
  t.mock.method(console, 'error', (...args) => lines.push(args));
  const cause = Object.assign(new Error('Input is not a supported, bounded OOXML archive.'), {
    name: 'ConversionError',
    code: 'invalid-document',
  });
  const failure = creatorRouteFailure(
    'file/preview',
    new FileStorageError('文档内容无法解析，可能已损坏或与后缀不符。', 400, 'DOCUMENT_UNREADABLE', { cause }),
  );
  assert.deepEqual(failure, {
    status: 400,
    body: {
      error: 'File unavailable',
      message: '文档内容无法解析，可能已损坏或与后缀不符。',
      code: 'DOCUMENT_UNREADABLE',
    },
  });
  assert.equal(lines.length, 1);
  assert.deepEqual(JSON.parse(lines[0][1]).cause, {
    name: 'ConversionError',
    code: 'invalid-document',
    message: 'Input is not a supported, bounded OOXML archive.',
  });
});

test('expected storage errors and client aborts are not logged', t => {
  const lines = [];
  t.mock.method(console, 'error', (...args) => lines.push(args));
  const quota = creatorRouteFailure('file', new FileStorageError('空间不足', 413, 'STORAGE_QUOTA_EXCEEDED'));
  assert.deepEqual(quota, {
    status: 413,
    body: { error: 'File unavailable', message: '空间不足', code: 'STORAGE_QUOTA_EXCEEDED' },
  });
  const aborted = creatorRouteFailure('file/preview', new DOMException('aborted', 'AbortError'), true);
  assert.equal(aborted.status, 503);
  assert.equal(lines.length, 0);
});
