import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { TracingEventType, SpanType } from '@mastra/core/observability';
import { MastraCompositeStore } from '@mastra/core/storage';
import { DuckDBStore } from '@mastra/duckdb';
import pg from 'pg';
import { traceConfig, poolFor } from '../src/mastra/trace/config.ts';
import { drainDeletions, transaction } from '../src/mastra/trace/database.ts';
import { TraceExporter } from '../src/mastra/trace/exporter.ts';
import { importLegacy } from '../src/mastra/trace/legacy.ts';
import {
  maintain,
  initialize,
  ensure,
  archive,
  verify,
  collect,
  retire,
  status,
  restorePayloads,
  preflight,
} from '../src/mastra/trace/maintenance.ts';
import { TraceObjects } from '../src/mastra/trace/objects.ts';
import { clean } from '../src/mastra/trace/payload.ts';
import { TracePostgres } from '../src/mastra/trace/store.ts';

const prefix = 'trace-v2/test';
function fixture() {
  const files = new Map();
  const objects = new TraceObjects(
    { get: k => files.get(k), put: (k, v) => files.set(k, v), delete: k => files.delete(k) },
    prefix,
  );
  return { objects, files };
}
test('Trace cannot silently share business storage; capture is detached and redacted', () => {
  assert.throws(() =>
    traceConfig({
      ALTFLOW_DATABASE_URL: 'postgres://host/business',
      ALTFLOW_TRACE_STORE: 'postgres',
      ALTFLOW_TRACE_DATABASE_URL: 'postgres://reader@host/business',
      ALTFLOW_TRACE_ARCHIVE_PREFIX: prefix,
    }),
  );
  const input = {
    headers: { authorization: 'Bearer secret' },
    usage: { inputTokens: 123 },
    output: '中'.repeat(10000),
    input: { api_key: 'secret', foo: 'Bearer secret', attachments: ['abc'] },
  };
  const result = clean(input);
  assert.equal(result.output.truncated, true);
  assert.equal(result.usage.inputTokens, 123);
  assert.doesNotMatch(JSON.stringify(result), /secret|abc/);
  assert.equal(input.output.length, 10000);
});
test('offline Trace startup does not wait for Postgres', async () => {
  const store = new TracePostgres('postgres://127.0.0.1:1/absent', fixture().objects);
  await store.init();
  await assert.rejects(store.getTrace({ traceId: 'offline' }));
  await store.close();
});
const local = process.env.ALTFLOW_TRACE_TEST_URL;
test(
  'real PostgreSQL, restricted logins and Parquet: rollover, late events, recovery and erasure',
  { skip: !local },
  async t => {
    const url = new URL(local);
    assert.equal(url.hostname, '127.0.0.1');
    const id = 'af_trace_' + randomUUID().replaceAll('-', '');
    const control = new pg.Client({ connectionString: url.href });
    await control.connect();
    t.after(async () => {
      try {
        await control.query('DROP DATABASE IF EXISTS ' + id + ' WITH (FORCE)');
        await control.query('DROP ROLE IF EXISTS ' + id);
      } finally {
        await control.end();
      }
    });
    await control.query('CREATE DATABASE ' + id);
    await control.query('CREATE ROLE ' + id + ' LOGIN');
    url.pathname = '/' + id;
    const pool = poolFor(url.href, 'maintenance');
    url.username = id;
    const { objects, files } = fixture();
    const stores = Array.from({ length: 4 }, () => new TracePostgres(url.href, objects));
    const [a, b] = stores;
    try {
      await maintain(
        pool,
        prefix,
        async db => {
          await initialize(pool, db, prefix, id);
          assert.equal((await ensure(pool, db, 10)).missing, '0');
          await assert.rejects(
            maintain(pool, prefix, () => {}),
            /already running/,
          );
          const runtime = poolFor(url.href, 'reader', prefix);
          const restricted = await runtime.connect();
          try {
            assert.equal((await preflight(restricted)).missing, '0');
            await assert.rejects(restricted.query('CREATE TABLE altflow_trace.illegal(x int)'), /permission denied/);
          } finally {
            restricted.release();
            await runtime.end();
          }
          const traceId = 'history';
          const startedAt = new Date(Date.now() - 10 * 86400000);
          const base = {
            name: 'session',
            spanType: 'agent_run',
            entityType: 'agent',
            entityName: 'creator-test',
            environment: 'test',
            traceId,
            resourceId: 'u',
            threadId: 'thread',
            startedAt,
            isEvent: false,
            input: { a: '测试\n内容' },
            attributes: { usage: { inputTokens: 20 }, extra: 'detail' },
          };
          await Promise.all(
            stores.map((s, i) => s.createSpan({ span: { ...base, spanId: 's' + i, endedAt: i ? startedAt : null } })),
          );
          await b.createSpan({ span: { ...base, traceId: 'keep', spanId: 's', endedAt: startedAt } });
          assert.deepEqual(await a.getEntityNames({ entityType: 'agent' }), { names: ['creator-test'] });
          assert.deepEqual(await b.getEnvironments({}), { environments: ['test'] });
          await db.query(`REVOKE UPDATE ON altflow_trace.mastra_observability_discovery FROM "${id}"`);
          const discoveryRuntime = poolFor(url.href, 'reader', prefix);
          const discoveryClient = await discoveryRuntime.connect();
          try {
            await assert.rejects(preflight(discoveryClient), /Trace runtime preflight failed/);
            await transaction(db, async () => {
              await db.query("SELECT set_config('altflow.trace_runtime_role',$1,true)", [id]);
              await db.query(
                await readFile(
                  new URL('../../../migrations/004_trace_discovery_permissions.sql', import.meta.url),
                  'utf8',
                ),
              );
            });
            assert.equal((await preflight(discoveryClient)).missing, '0');
            await assert.rejects(
              discoveryClient.query('CREATE TABLE altflow_trace.illegal(x int)'),
              /permission denied/,
            );
          } finally {
            discoveryClient.release();
            await discoveryRuntime.end();
          }
          for (const store of stores) assert.equal((await store.getTrace({ traceId })).spans.length, 4);
          const realPut = objects.storage.put;
          objects.storage.put = () => {
            throw Error('OSS unavailable');
          };
          await assert.rejects(archive(db, objects), /OSS unavailable/);
          assert.equal((await status(db)).archived, '0');
          objects.storage.put = realPut;
          assert.equal(await archive(db, objects), 5);
          assert.equal(await archive(db, objects), 0);
          assert.equal(await verify(db, objects, true), 0);
          const expire = () =>
            db.query("UPDATE altflow_trace.trace_archive_batch SET published_at=now()-interval '25 hours'");
          await expire();
          const key = [...files.keys()].find(k => k.endsWith('.parquet'));
          const valid = files.get(key);
          files.set(key, Buffer.from('bad'));
          await assert.rejects(verify(db, objects, true), /Corrupt/);
          assert.deepEqual((await b.getTrace({ traceId })).spans[0].input, base.input);
          files.set(key, valid);
          assert.equal(await verify(db, objects, true), 5);
          assert.equal((await b.getTraceForMetrics({ traceId })).spans[0].input, undefined);
          assert.deepEqual((await b.getTrace({ traceId })).spans[0].input, base.input);
          assert.deepEqual((await b.getSpan({ traceId, spanId: 's1' })).span.attributes, base.attributes);
          files.delete(key);
          await assert.rejects(b.getTrace({ traceId }), /Corrupt/);
          files.set(key, valid);
          assert.equal(await restorePayloads(db, objects), 5);
          assert.deepEqual((await b.getTraceForMetrics({ traceId })).spans[0].input, base.input);
          await expire();
          assert.equal(await verify(db, objects, true), 5);
          await a.createSpan({ span: { ...base, spanId: 's0', endedAt: startedAt, output: 'late' } });
          assert.equal((await b.getSpan({ traceId, spanId: 's0' })).span.output, 'late');
          assert.equal(await archive(db, objects), 1);
          await a.createSpan({ span: { ...base, spanId: 's5', endedAt: new Date(), output: 'hot' } });
          assert.equal((await b.getTrace({ traceId })).spans.length, 5);
          await b.batchDeleteTraces({ traceIds: [traceId], resourceId: 'other' });
          assert.ok(await a.getTrace({ traceId }));
          await a.batchDeleteTraces({ traceIds: [traceId], resourceId: 'u' });
          await b.createSpan({ span: { ...base, spanId: 's6' } });
          assert.equal(await b.getTrace({ traceId }), null);
          await collect(db, objects);
          assert.deepEqual((await a.getRootSpan({ traceId: 'keep' })).span.input, base.input);
          await db.query(
            'CREATE SCHEMA altflow_content;CREATE TABLE altflow_content.mastra_threads(id text PRIMARY KEY,"resourceId" text NOT NULL)',
          );
          await db.query(
            await readFile(new URL('../../../migrations/003_trace_deletions.sql', import.meta.url), 'utf8'),
          );
          await db.query(
            "INSERT INTO altflow_content.mastra_threads VALUES ('thread','u');DELETE FROM altflow_content.mastra_threads",
          );
          assert.equal(await drainDeletions(db, pool), 1);
          assert.equal(await a.getTrace({ traceId: 'keep' }), null);
          const directory = await mkdtemp(join(tmpdir(), 'trace-legacy-'));
          t.after(() => rm(directory, { recursive: true, force: true }));
          const path = join(directory, 'old.duckdb');
          const old = new DuckDBStore({ path, threads: 1 });
          await old.observability.init();
          const now = new Date();
          await old.observability.createSpan({
            span: { ...base, traceId: 'legacy', threadId: 'old', spanId: 'legacy', startedAt: now, endedAt: now },
          });
          await old.observability.batchCreateSpans({
            records: Array.from({ length: 205 }, (_, index) => ({
              ...base,
              traceId: 'legacy-large',
              threadId: 'old',
              spanId: 'part-' + index,
              startedAt: now,
              endedAt: now,
              output: 'large history '.repeat(4000),
            })),
          });
          await old.observability.batchCreateMetrics({
            metrics: Array.from({ length: 105 }, (_, index) => ({
              metricId: 'legacy-' + index,
              traceId: 'legacy',
              timestamp: now,
              name: 'latency',
              value: index,
              labels: {},
            })),
          });
          await old.close();
          assert.equal((await importLegacy(pool, db, path, 'old')).inserted, 311);
          assert.equal((await importLegacy(pool, db, path, 'old')).skipped, 311);
          const imported = await a.getTrace({ traceId: 'legacy-large' });
          assert.equal(imported.spans.length, 205);
          assert.equal(new Set(imported.spans.map(span => span.spanId)).size, 205);
          assert.ok(imported.spans.every(span => span.output.truncated === true));
          assert.deepEqual(
            (
              await db.query(
                `SELECT count(DISTINCT "metricId")::int AS n, sum(value)::int AS total FROM altflow_trace.mastra_metric_events WHERE "traceId"='legacy'`,
              )
            ).rows,
            [{ n: 105, total: 5460 }],
          );
          assert.ok(await b.getTrace({ traceId: 'legacy' }));
          const exporter = new TraceExporter();
          await exporter.init({
            mastra: {
              getStorage() {
                return new MastraCompositeStore({ id: 'central', domains: { observability: a } });
              },
            },
          });
          try {
            await exporter._exportTracingEvent({
              type: TracingEventType.SPAN_ENDED,
              exportedSpan: {
                id: 'exp',
                traceId: 'export',
                type: SpanType.GENERIC,
                name: 'test',
                startTime: now,
                endTime: new Date(),
                isEvent: false,
                input: { authorization: 'Bearer secret', text: 'kept' },
              },
            });
            await exporter.flush();
            assert.deepEqual((await b.getTrace({ traceId: 'export' })).spans[0].input, { text: 'kept' });
          } finally {
            await exporter.shutdown();
          }
          const signal = { timestamp: startedAt, traceId: 'signals', resourceId: 'u' };
          await b.batchCreateLogs({ logs: [{ ...signal, logId: 'l', level: 'info', message: 'test' }] });
          await b.batchCreateMetrics({
            metrics: [{ ...signal, metricId: 'm', name: 'latency', value: 1, labels: {} }],
          });
          const score = { ...signal, scoreId: 'q', scorerId: 'test', score: 1 };
          await b.batchCreateScores({ scores: [score] });
          await b.batchCreateFeedback({
            feedbacks: [
              { ...signal, feedbackId: 'f', feedbackSource: 'human', feedbackType: 'rating', value: 'positive' },
            ],
          });
          assert.equal(await archive(db, objects), 4);
          await b.batchCreateScores({ scores: [{ ...score, score: 2 }] });
          assert.equal(await archive(db, objects), 1);
          assert.equal((await b.getScoreById('q')).score, 2);
          assert.equal(await retire(db, objects), 0);
          const oldDay = new Date(Date.now() - 92 * 86400000).toISOString().slice(0, 10),
            nextDay = new Date(Date.now() - 91 * 86400000).toISOString().slice(0, 10);
          const child = 'altflow_trace.mastra_span_events_p' + oldDay.replaceAll('-', '');
          await db.query(
            'CREATE TABLE ' +
              child +
              " PARTITION OF altflow_trace.mastra_span_events FOR VALUES FROM ('" +
              oldDay +
              "') TO ('" +
              nextDay +
              "')",
          );
          assert.equal(await retire(db, objects), 1);
          assert.equal(await retire(db, objects, true), 0);
          await db.query("UPDATE altflow_trace.trace_retired_partition SET detached_at=now()-interval '25 hours'");
          assert.equal(await retire(db, objects, true), 1);
        },
        true,
      );
    } finally {
      await Promise.all(stores.map(s => s.close()));
      await pool.end();
    }
  },
);
