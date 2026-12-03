import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describeError, installProcessGuards } from '../src/mastra/process-guards.ts';

function harness(extra = {}) {
  const handlers = new Map();
  const timers = [];
  const logs = [];
  const calls = { exit: [], kill: [] };
  const proc = {
    pid: 4242,
    exitCode: undefined,
    on: (event, listener) => handlers.set(event, [...(handlers.get(event) ?? []), listener]),
    off: (event, listener) =>
      handlers.set(
        event,
        (handlers.get(event) ?? []).filter(item => item !== listener),
      ),
    listenerCount: event => (handlers.get(event) ?? []).length + (extra.otherListeners?.[event] ?? 0),
    kill: (pid, signal) => calls.kill.push([pid, signal]),
    exit: code => calls.exit.push(code),
  };
  const logger = {
    error: (message, data) => {
      if (extra.loggerThrows) throw new Error('logger down');
      logs.push({ message, data });
    },
  };
  const guards = installProcessGuards({
    logger,
    hardExitMs: 35_000,
    process: proc,
    setTimer: (callback, ms) => timers.push({ callback, ms }),
    ...(extra.requestShutdown ? { requestShutdown: extra.requestShutdown } : {}),
  });
  const emit = (event, ...args) => (handlers.get(event) ?? []).forEach(listener => listener(...args));
  return { proc, emit, timers, logs, calls, guards };
}

test('unhandledRejection is logged as an error and the process keeps running', () => {
  const h = harness();
  h.emit('unhandledRejection', new Error('boom'));
  h.emit('unhandledRejection', 'plain string');
  assert.equal(h.logs.length, 2);
  assert.equal(h.logs[0].data.error.message, 'boom');
  assert.deepEqual(h.calls.exit, []);
  assert.deepEqual(h.calls.kill, []);
  assert.equal(h.timers.length, 0);
});

test('unhandledRejection logs only the error, not objects attached to it', () => {
  const h = harness();
  const error = Object.assign(new Error('upstream failed'), { prompt: 'SECRET PROMPT', apiKey: 'sk-secret' });
  h.emit('unhandledRejection', error);
  const text = JSON.stringify(h.logs);
  assert.ok(text.includes('upstream failed'));
  assert.ok(!text.includes('SECRET PROMPT') && !text.includes('sk-secret'));
  assert.deepEqual(Object.keys(describeError(error)).sort(), ['message', 'name', 'stack']);
});

test('uncaughtException requests the framework shutdown once and exits non-zero afterwards', () => {
  const h = harness();
  h.emit('uncaughtException', new Error('fatal'), 'uncaughtException');
  assert.deepEqual(h.calls.kill, [[4242, 'SIGTERM']]);
  assert.deepEqual(h.calls.exit, []);
  assert.equal(h.timers.length, 1);
  assert.equal(h.timers[0].ms, 35_000);
  // The framework's own shutdown finishes with exit(0); the status must still be non-zero.
  h.proc.exitCode = 0;
  h.emit('exit', 0);
  assert.equal(h.proc.exitCode, 1);
});

test('a normal exit keeps its status', () => {
  const h = harness();
  h.proc.exitCode = 0;
  h.emit('exit', 0);
  assert.equal(h.proc.exitCode, 0);
});

test('a hung shutdown is forced to exit(1) by the hard timeout', () => {
  const h = harness();
  h.emit('uncaughtException', new Error('fatal'), 'uncaughtException');
  assert.deepEqual(h.calls.exit, []);
  h.timers[0].callback();
  assert.deepEqual(h.calls.exit, [1]);
});

test('uncaughtException does not re-enter: a second error only logs', () => {
  const h = harness();
  h.emit('uncaughtException', new Error('first'), 'uncaughtException');
  h.emit('uncaughtException', new Error('second'), 'uncaughtException');
  assert.equal(h.calls.kill.length, 1);
  assert.equal(h.timers.length, 1);
  assert.equal(h.logs.length, 2);
});

test('the handler never throws and falls back to exit(1)', () => {
  const noLogger = harness({ loggerThrows: true });
  assert.doesNotThrow(() => noLogger.emit('uncaughtException', new Error('x'), 'uncaughtException'));
  assert.deepEqual(noLogger.calls.kill, [[4242, 'SIGTERM']]);

  const brokenShutdown = harness({
    requestShutdown: () => {
      throw new Error('kill failed');
    },
  });
  assert.doesNotThrow(() => brokenShutdown.emit('uncaughtException', new Error('x'), 'uncaughtException'));
  assert.deepEqual(brokenShutdown.calls.exit, [1]);
  assert.doesNotThrow(() => brokenShutdown.emit('unhandledRejection', undefined));
});

test('an exception during an ongoing signal shutdown does not send a second signal', () => {
  const h = harness({ otherListeners: { SIGTERM: 1, SIGINT: 1 } });
  h.emit('SIGTERM');
  h.emit('uncaughtException', new Error('late'), 'uncaughtException');
  assert.deepEqual(h.calls.kill, []);
  assert.equal(h.timers.length, 1);
  assert.deepEqual(h.calls.exit, []);
});

test('without a framework signal handler a signal still terminates the process', () => {
  const h = harness();
  h.emit('SIGTERM');
  assert.deepEqual(h.calls.exit, [143]);
});

test('dispose removes every listener', () => {
  const h = harness();
  h.guards.dispose();
  h.emit('unhandledRejection', new Error('x'));
  h.emit('uncaughtException', new Error('x'), 'uncaughtException');
  assert.equal(h.logs.length, 0);
  assert.equal(h.calls.kill.length, 0);
});
