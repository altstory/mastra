import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startTraceCheckpoint, traceCheckpointMinutes } from '../src/mastra/trace-checkpoint.ts';

const minute = 60_000;

function fakeDb({ fail, gate } = {}) {
  const state = { sql: [], opened: 0, closed: 0 };
  return {
    state,
    db: {
      async getConnection() {
        state.opened++;
        if (fail === 'connect') throw new Error('connect failed');
        return {
          async run(sql) {
            state.sql.push(sql);
            if (gate) await gate;
            if (fail === 'run') throw new Error('checkpoint failed');
          },
          closeSync: () => void state.closed++,
        };
      },
    },
  };
}

const tick = async mock => {
  mock.timers.tick(minute);
  await new Promise(resolve => setImmediate(resolve));
};

test('runs a plain CHECKPOINT every interval and closes each connection', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const { db, state } = fakeDb();
  const stop = startTraceCheckpoint({ db, minutes: 1, warn: () => {} });
  await tick(t.mock);
  await tick(t.mock);
  assert.deepEqual(state.sql, ['CHECKPOINT', 'CHECKPOINT']);
  assert.equal(state.closed, 2);
  stop();
  await tick(t.mock);
  assert.equal(state.sql.length, 2);
});

test('a failing checkpoint logs only the error message and is retried next interval', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  for (const fail of ['run', 'connect']) {
    const { db, state } = fakeDb({ fail });
    const warnings = [];
    const stop = startTraceCheckpoint({ db, minutes: 1, warn: m => warnings.push(m) });
    await tick(t.mock);
    await tick(t.mock);
    assert.equal(state.opened, 2);
    assert.equal(warnings.length, 2);
    assert.match(warnings[0], /failed/);
    stop();
  }
});

test('a throwing logger does not escape the timer', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const { db } = fakeDb({ fail: 'run' });
  const stop = startTraceCheckpoint({
    db,
    minutes: 1,
    warn: () => {
      throw new Error('logger down');
    },
  });
  await tick(t.mock);
  stop();
});

test('does not start a second checkpoint while one is still running', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  let release;
  const gate = new Promise(resolve => (release = resolve));
  const { db, state } = fakeDb({ gate });
  const stop = startTraceCheckpoint({ db, minutes: 1, warn: () => {} });
  await tick(t.mock);
  await tick(t.mock);
  await tick(t.mock);
  assert.equal(state.opened, 1);
  release();
  await new Promise(resolve => setImmediate(resolve));
  await tick(t.mock);
  assert.equal(state.opened, 2);
  stop();
});

test('0 or a negative interval disables the timer', () => {
  const { db, state } = fakeDb();
  assert.equal(startTraceCheckpoint({ db, minutes: 0, warn: () => {} }), undefined);
  assert.equal(startTraceCheckpoint({ db, minutes: -1, warn: () => {} }), undefined);
  assert.equal(state.opened, 0);
});

test('interval minutes come from the environment, 0 disables, bad values use 5', () => {
  assert.equal(traceCheckpointMinutes({}), 5);
  assert.equal(traceCheckpointMinutes({ ALTFLOW_TRACE_CHECKPOINT_MINUTES: '10' }), 10);
  assert.equal(traceCheckpointMinutes({ ALTFLOW_TRACE_CHECKPOINT_MINUTES: '0' }), 0);
  for (const bad of ['', 'abc', '-1', '1e2', 'NaN', 'Infinity'])
    assert.equal(traceCheckpointMinutes({ ALTFLOW_TRACE_CHECKPOINT_MINUTES: bad }), 5, bad);
});
