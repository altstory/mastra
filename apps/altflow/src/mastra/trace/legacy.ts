import { mkdtemp, realpath, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DuckDBStore } from '@mastra/duckdb';
import { ObservabilityStoragePostgresVNext } from '@mastra/pg';
import type pg from 'pg';
import { applicationLogger } from '../application-log';
import type { Signal } from './config';
import { schemaName, signals } from './config';
import { ensure } from './maintenance';
import { hash } from './objects';
import { clean } from './payload';

export async function importLegacy(pool: pg.Pool, db: pg.PoolClient, path: string, source: string) {
  if (!path || !source || !/^[a-zA-Z0-9._-]{1,80}$/.test(source)) throw Error('Use an offline snapshot and source ID');
  const file = await realpath(path);
  const active = resolve(process.env.ALTFLOW_RUNTIME_ROOT ?? process.cwd(), 'data/observability.duckdb');
  if (
    file === active ||
    (await stat(file + '.wal').then(
      () => true,
      () => false,
    ))
  )
    throw Error('Expected offline checkpointed copy');
  const directory = await mkdtemp(join(tmpdir(), 'trace-import-'));
  const legacy = new DuckDBStore({ path: join(directory, 'import.duckdb'), threads: 1, memoryLimit: '512MB' });
  const target = new ObservabilityStoragePostgresVNext({ pool, schemaName, partitioning: { mode: 'native' } });
  const totals = { inserted: 0, skipped: 0, expired: 0, conflicts: 0 };
  const cutoff = Date.now() - 90 * 86400000;
  async function ingest<T>(
    signal: Signal,
    rows: T[],
    keyOf: (row: T) => unknown,
    timeOf: (row: T) => Date,
    write: (rows: T[]) => Promise<void>,
  ) {
    const items = [];
    for (const row of rows) {
      const id = keyOf(row),
        at = timeOf(row);
      if (!id || !Number.isFinite(at.getTime())) throw Error('Invalid legacy event');
      if (at.getTime() < cutoff) {
        totals.expired++;
        continue;
      }
      items.push({ key: hash(JSON.stringify(id)), fingerprint: hash(JSON.stringify(row)), row });
    }
    if (!items.length) return;
    const previous = await db.query(
      'SELECT identity_key,fingerprint FROM altflow_trace.trace_import WHERE signal=$1 AND identity_key=ANY($2)',
      [signal, items.map(i => i.key)],
    );
    const known = new Map(previous.rows.map(r => [r.identity_key, r.fingerprint]));
    const pending = items.filter(i => {
      if (!known.has(i.key)) return true;
      if (known.get(i.key) === i.fingerprint) totals.skipped++;
      else totals.conflicts++;
      return false;
    });
    if (!pending.length) return;
    await write(pending.map(i => i.row));
    await db.query(
      'INSERT INTO altflow_trace.trace_import(source,signal,identity_key,fingerprint) SELECT $1,$2,k,f FROM unnest($3::text[],$4::text[]) AS t(k,f)',
      [source, signal, pending.map(i => i.key), pending.map(i => i.fingerprint)],
    );
    totals.inserted += pending.length;
  }
  try {
    const info = await stat(file);
    if (info.isFile()) {
      await legacy.db.execute(`ATTACH '${file.replaceAll("'", "''")}' AS snapshot (READ_ONLY)`);
      await legacy.db.execute("SET allocator_flush_threshold='8MB'");
      await legacy.db.execute("SET allocator_bulk_deallocation_flush_threshold='8MB'");
      for (const signal of signals)
        await legacy.db.execute(`CREATE VIEW ${signal}_events AS SELECT * FROM snapshot.${signal}_events`);
    } else await legacy.observability.init();
    if (info.isDirectory()) {
      let found = false;
      for (const s of signals) {
        const parquet = join(file, s + '_events.parquet');
        if (!(await stat(parquet).catch(() => undefined))) continue;
        found = true;
        await legacy.db.execute(
          `INSERT INTO ${s}_events BY NAME SELECT * FROM read_parquet('${parquet.replaceAll("'", "''")}')`,
        );
      }
      if (!found) throw Error('Missing v1 Parquet files');
    }
    const earliest = await legacy.db.query<{ ms: number }>(
      signals.map(s => `SELECT epoch_ms(min(timestamp)) AS ms FROM ${s}_events`).join(' UNION ALL '),
    );
    await ensure(
      pool,
      db,
      Math.min(
        90,
        Math.max(8, ...earliest.filter(r => r.ms != null).map(r => Math.ceil((Date.now() - Number(r.ms)) / 86400000))),
      ),
    );
    const progress = (stage: Signal) => {
      if (process.env.ALTFLOW_TRACE_IMPORT_PROGRESS === '1')
        applicationLogger.info('trace.import.progress', { event: 'trace.import.progress', stage, result: totals });
    };
    const ids = await legacy.db.query<{ traceId: string; n: number }>(
      'SELECT traceId,count(distinct spanId) n FROM span_events GROUP BY traceId ORDER BY min(timestamp)',
    );
    if (info.isFile()) await legacy.db.execute('DROP VIEW span_events');
    for (const [index, { traceId, n }] of ids.entries()) {
      const keys = await legacy.db.query<{ spanId: string; bytes: number }>(
        `SELECT spanId,sum(coalesce(strlen(input),0)+coalesce(strlen(output),0)+coalesce(strlen(attributes),0)+coalesce(strlen(metadata),0)+coalesce(strlen(requestContext),0)) AS bytes FROM ${info.isFile() ? 'snapshot.' : ''}span_events WHERE traceId=? GROUP BY spanId ORDER BY min(timestamp),spanId`,
        [traceId],
      );
      if (keys.length !== Number(n)) throw Error('Missing legacy spans');
      let offset = 0;
      while (offset < keys.length) {
        const spanIds: string[] = [];
        let bytes = 0;
        while (offset < keys.length && bytes < 4194304 && spanIds.length < 100) {
          const key = keys[offset++];
          spanIds.push(key.spanId);
          bytes += Number(key.bytes);
        }
        if (info.isFile()) {
          await legacy.db.execute('DROP TABLE IF EXISTS span_events');
          await legacy.db.execute(
            `CREATE TABLE span_events AS SELECT * FROM snapshot.span_events WHERE traceId=? AND spanId IN (${spanIds.map(() => '?').join(',')})`,
            [traceId, ...spanIds],
          );
        }
        const { spans } = await legacy.observability.getSpans({ traceId, spanIds });
        if (spans.length !== spanIds.length) throw Error('Missing span batch');
        spans.sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime() || a.spanId.localeCompare(b.spanId));
        await ingest(
          'span',
          spans.map(s => clean(s)),
          s => [traceId, s.spanId, s.isEvent ? s.startedAt : (s.endedAt ?? s.startedAt)],
          s => (s.isEvent ? s.startedAt : (s.endedAt ?? s.startedAt)),
          records => target.batchCreateSpans({ records }),
        );
      }
      if (index % 4 === 0) globalThis.gc?.();
      if (index % 20 === 0) progress('span');
    }
    progress('span');
    const reader = legacy.observability;
    for (const signal of ['log', 'metric', 'score', 'feedback'] as const) {
      let after = '0',
        seen = 0;
      for (;;) {
        const args = { mode: 'delta' as const, after, limit: 100 };
        const page =
          signal === 'log'
            ? await reader.listLogs(args)
            : signal === 'metric'
              ? await reader.listMetrics(args)
              : signal === 'score'
                ? await reader.listScores(args)
                : await reader.listFeedback(args);
        if ('logs' in page) {
          seen += page.logs.length;
          await ingest(
            signal,
            page.logs.map(r => clean(r)),
            r => r.logId,
            r => r.timestamp,
            logs => target.batchCreateLogs({ logs }),
          );
        } else if ('metrics' in page) {
          seen += page.metrics.length;
          await ingest(
            signal,
            page.metrics.map(r => clean(r)),
            r => r.metricId,
            r => r.timestamp,
            metrics => target.batchCreateMetrics({ metrics }),
          );
        } else if ('scores' in page) {
          seen += page.scores.length;
          await ingest(
            signal,
            page.scores.map(r => clean(r)),
            r => r.scoreId,
            r => r.timestamp,
            scores => target.batchCreateScores({ scores }),
          );
        } else {
          seen += page.feedback.length;
          await ingest(
            signal,
            page.feedback.map(r => clean(r)),
            r => r.feedbackId,
            r => r.timestamp,
            feedbacks => target.batchCreateFeedback({ feedbacks, onConflict: 'ignore' }),
          );
        }
        if (!page.delta?.hasMore) break;
        if (!page.deltaCursor || page.deltaCursor === after) throw Error('Legacy cursor stalled');
        after = page.deltaCursor;
      }
      const expected = await legacy.db.query<{ n: number }>(`SELECT count(*) n FROM ${signal}_events`);
      if (Number(expected[0].n) !== seen) throw Error('Legacy pagination mismatch');
      progress(signal);
    }
    return totals;
  } finally {
    await legacy.close().finally(() => rm(directory, { recursive: true, force: true }));
  }
}
