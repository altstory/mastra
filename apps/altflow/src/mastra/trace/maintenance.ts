import { readFile } from 'node:fs/promises';
import type pg from 'pg';
import { schemaName, signals, table, timestamp } from './config';
import { checkPrefix, transaction } from './database';
import type { Part, Row, TraceObjects } from './objects';

const dayMs = 86_400_000;
const date = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const batch = 'altflow_trace.trace_archive_batch';
const refs = 'altflow_trace.trace_archive_ref';
const fields = 'signal,day::text,digest,row_count AS rows';
export async function maintain<T>(
  pool: pg.Pool,
  prefix: string,
  work: (db: pg.PoolClient) => Promise<T>,
  init = false,
) {
  const db = await pool.connect();
  db.on('error', () => {});
  try {
    if (!(await db.query('SELECT pg_try_advisory_lock(7192,2) AS held')).rows[0].held)
      throw Error('Trace maintenance already running');
    if (!init) await checkPrefix(db, prefix);
    return await work(db);
  } finally {
    db.release(true);
  }
}
async function partitionStore(pool: pg.Pool) {
  const { ObservabilityStoragePostgresVNext } = await import('@mastra/pg');
  return new ObservabilityStoragePostgresVNext({ pool, schemaName, partitioning: { mode: 'native' } });
}
export async function initialize(pool: pg.Pool, db: pg.PoolClient, prefix: string, runtime: string) {
  if (!/^[a-z][a-z0-9_]{2,62}$/.test(runtime) || runtime === 'public') throw Error('Invalid runtime role');
  const role = await db.query(
    `SELECT 1 FROM pg_roles WHERE rolname=$1 AND NOT (rolsuper OR rolcreaterole OR rolcreatedb OR rolbypassrls) AND rolname<>current_user`,
    [runtime],
  );
  if (!role.rowCount) throw Error('Expected restricted runtime role');
  if ((await db.query(`SELECT 1 FROM pg_namespace WHERE nspname IN ('altflow_content','altflow_state')`)).rowCount)
    throw Error('Refusing to initialize business database');
  const domain = await partitionStore(pool);
  await domain.init();
  await db.query(await readFile(new URL('../../../../../migrations/002_trace_archive.sql', import.meta.url), 'utf8'));
  await db.query('INSERT INTO altflow_trace.trace_config(prefix) VALUES($1) ON CONFLICT DO NOTHING', [prefix]);
  await checkPrefix(db, prefix);
  await db.query(`GRANT USAGE ON SCHEMA altflow_trace TO "${runtime}";
 GRANT SELECT,INSERT,UPDATE,DELETE ON ${signals.map(table).join(',')} TO "${runtime}";
 GRANT USAGE ON ALL SEQUENCES IN SCHEMA altflow_trace TO "${runtime}";
 GRANT SELECT ON ${batch},${refs},altflow_trace.trace_config TO "${runtime}";
 GRANT SELECT,INSERT,UPDATE ON altflow_trace.mastra_observability_discovery TO "${runtime}";
 GRANT INSERT ON altflow_trace.trace_erasure TO "${runtime}"`);
}
export async function ensure(pool: pg.Pool, db: pg.PoolClient, lookback = 8) {
  const domain = await partitionStore(pool);
  await domain.ensurePartitions();
  const now = Date.parse((await db.query('SELECT current_date::text AS today')).rows[0].today);
  for (let i = 2; i <= lookback; i++)
    for (const signal of signals) {
      const start = date(now - i * dayMs),
        end = date(now - (i - 1) * dayMs);
      const parent = table(signal),
        child = parent + '_p' + start.replaceAll('-', '');
      if ((await db.query('SELECT to_regclass($1) AS child', [child])).rows[0].child) continue;
      await transaction(db, async () => {
        await db.query(
          `CREATE TABLE ${child} (LIKE ${parent} INCLUDING ALL);ALTER TABLE ${parent} ATTACH PARTITION ${child} FOR VALUES FROM ('${start}') TO ('${end}')`,
        );
      });
    }
  return status(db);
}
export async function preflight(db: pg.PoolClient) {
  const info = await coverage(db);
  const result = await db.query(
    `SELECT NOT has_schema_privilege('altflow_trace','CREATE') AND NOT EXISTS(SELECT FROM unnest($1::text[]) AS t WHERE NOT has_table_privilege(t,'SELECT') OR NOT has_table_privilege(t,'INSERT') OR NOT row_security_active(t::regclass) OR NOT EXISTS(SELECT FROM pg_trigger WHERE tgrelid=to_regclass(t) AND tgname='trace_guard' AND tgenabled='O')) AS restricted`,
    [signals.map(table)],
  );
  const discovery = await db.query(
    `SELECT bool_and(has_table_privilege('altflow_trace.mastra_observability_discovery', privilege)) AS allowed
 FROM unnest(ARRAY['SELECT','INSERT','UPDATE']) AS privilege`,
  );
  if (!result.rows[0].restricted || !discovery.rows[0].allowed || Number(info.missing))
    throw Error('Trace runtime preflight failed');
  return info;
}
export async function status(db: pg.PoolClient) {
  const result = await db.query(`SELECT pg_database_size(current_database())::text AS bytes,
 (SELECT count(*) FROM ${batch} WHERE retired_at IS NULL) AS batches,
 (SELECT count(*) FROM ${refs}) AS archived,
 (SELECT count(*) FROM altflow_trace.trace_retired_partition) AS detached`);
  return { ...result.rows[0], ...(await coverage(db)) };
}
async function coverage(db: pg.PoolClient) {
  const result = await db.query(
    `SELECT count(*) AS missing FROM generate_series(-1,14) AS d CROSS JOIN unnest($1::text[]) AS s WHERE NOT EXISTS(SELECT FROM pg_inherits WHERE inhparent=to_regclass(s) AND inhrelid=to_regclass(s||'_p'||to_char(current_date+d,'YYYYMMDD')))`,
    [signals.map(table)],
  );
  return result.rows[0];
}
async function publish(db: pg.PoolClient, part: Part, rows: Row[]) {
  await db.query(`INSERT INTO ${batch}(signal,day,digest,row_count,verified_at) VALUES($1,$2,$3,$4,now())`, [
    part.signal,
    part.day,
    part.digest,
    rows.length,
  ]);
  await db.query(
    `INSERT INTO ${refs}(signal,sequence,trace_id,digest) SELECT $1,id,tid,$2 FROM unnest($3::bigint[],$4::text[]) AS x(id,tid)`,
    [part.signal, part.digest, rows.map(r => r.cursorId), rows.map(r => r.traceId)],
  );
}
export async function archive(db: pg.PoolClient, objects: TraceObjects, limit = 100) {
  let count = 0;
  for (const signal of signals) {
    const time = timestamp(signal),
      parent = table(signal);
    let cursor = ['-infinity', '0'];
    for (let i = 0; i < limit; i++) {
      const result = await db.query(
        `WITH candidates AS (SELECT e."cursorId",e.${time} AS ts,pg_column_size(e) AS size FROM ${parent} e WHERE (e.${time},e."cursorId")>($2::timestamptz,$3::bigint) AND e.${time}<current_date-7 AND NOT EXISTS(SELECT FROM ${refs} r WHERE r.signal=$1 AND r.sequence=e."cursorId") ORDER BY e.${time},e."cursorId" LIMIT 64), bounded AS (SELECT *,sum(size) OVER(ORDER BY ts,"cursorId") AS total FROM candidates)
 SELECT e.*,e.xmin::text AS revision, e.${time}::date::text AS day FROM bounded c JOIN ${parent} e ON e."cursorId"=c."cursorId" AND e.${time}=c.ts WHERE c.total-c.size<4194304 AND c.ts::date=(SELECT min(ts)::date FROM candidates) ORDER BY c.ts,c."cursorId"`,
        [signal, ...cursor],
      );
      if (!result.rowCount) break;
      const rows: Row[] = [];
      let bytes = 0;
      for (const { revision: _x, day: _d, ...row } of result.rows) {
        bytes += Buffer.byteLength(JSON.stringify(row));
        if (bytes > 4194304 && rows.length) break;
        rows.push(row as Row);
      }
      const day = result.rows[0].day;
      const part = await objects.write(signal, day, rows);
      await transaction(db, async () => {
        const locked = await db.query(
          `SELECT "cursorId",xmin::text AS revision FROM ${parent} WHERE ${time}>=$1::date AND ${time}<($1::date+1) AND "cursorId"=ANY($2) ORDER BY ${time},"cursorId" FOR UPDATE`,
          [day, rows.map(r => r.cursorId)],
        );
        if (
          locked.rowCount !== rows.length ||
          locked.rows.some((r, j) => r.cursorId !== rows[j].cursorId || r.revision !== result.rows[j].revision)
        )
          throw Error('Trace batch changed during upload');
        await publish(db, part, rows);
      });
      count += rows.length;
      const last = rows[rows.length - 1];
      cursor = [(last[signal === 'span' ? 'endedAt' : 'timestamp'] as Date).toISOString(), last.cursorId];
    }
  }
  return count;
}

const compact = `input=NULL,output=NULL,"requestContext"=NULL,
 attributes=(SELECT jsonb_object_agg(key,value) FROM jsonb_each(CASE WHEN jsonb_typeof(attributes)='object' THEN attributes ELSE '{}' END) WHERE key IN ('usage','model','provider','completionStartTime','stepIndex','finishReason')),
 "metadataRaw"=(SELECT jsonb_object_agg(key,value) FROM jsonb_each(CASE WHEN jsonb_typeof("metadataRaw")='object' THEN "metadataRaw" ELSE '{}' END) WHERE key IN ('agentMainLoop','auxiliary','contextBreakdown'))`;
async function liveRows(db: pg.PoolClient, p: Part, rows: Row[]) {
  const result = await db.query(`SELECT sequence,trace_id FROM ${refs} WHERE digest=$1 ORDER BY sequence`, [p.digest]);
  const live = new Map(result.rows.map(r => [r.sequence, r.trace_id]));
  const selected = rows.filter(r => live.has(r.cursorId) && live.get(r.cursorId) === r.traceId);
  if (selected.length !== live.size) throw Error('Invalid archive references');
  return selected;
}
export async function verify(db: pg.PoolClient, objects: TraceObjects, release = false, limit = 100) {
  const parts = await db.query<Part>(
    `SELECT ${fields} FROM ${batch} WHERE retired_at IS NULL ${release ? "AND released_at IS NULL AND published_at<now()-interval '24 hours'" : ''} ORDER BY verified_at NULLS FIRST LIMIT $1`,
    [limit],
  );
  let count = 0;
  for (const p of parts.rows) {
    const rows = await objects.read(p);
    await transaction(db, async () => {
      const live = await liveRows(db, p, rows);
      if (release && p.signal === 'span' && live.length) {
        const params = [p.day, live.map(r => r.cursorId), p.digest];
        const changed = await db.query(
          `UPDATE ${table('span')} e SET ${compact} WHERE "endedAt">=$1::date AND "endedAt"<$1::date+1 AND "cursorId"=ANY($2) AND EXISTS(SELECT FROM ${refs} WHERE sequence=e."cursorId" AND digest=$3 AND signal='span') RETURNING "cursorId","traceId"`,
          params,
        );
        if (changed.rowCount !== live.length) throw Error('Trace changed before release');
        await db.query(
          `INSERT INTO ${refs}(signal,sequence,trace_id,digest) SELECT 'span',id,tid,$1 FROM unnest($2::bigint[],$3::text[]) AS x(id,tid)`,
          [p.digest, live.map(r => r.cursorId), live.map(r => r.traceId)],
        );
      }
      await db.query(`UPDATE ${batch} SET verified_at=now() ${release ? ',released_at=now()' : ''} WHERE digest=$1`, [
        p.digest,
      ]);
    });
    count += rows.length;
  }
  return count;
}
export async function retire(db: pg.PoolClient, objects: TraceObjects, drop = false) {
  let count = 0;
  if (drop) {
    const result = await db.query(
      `SELECT * FROM altflow_trace.trace_retired_partition WHERE detached_at<now()-interval '24 hours'`,
    );
    for (const { child, digests } of result.rows) {
      if (!/^altflow_trace\.mastra_(span|metric|score|log|feedback)_events_p\d{8}$/.test(child))
        throw Error('Invalid partition');
      const parts = await db.query<Part>(`SELECT ${fields} FROM ${batch} WHERE digest=ANY($1) AND retired_at IS NULL`, [
        digests,
      ]);
      if (parts.rows.length !== digests.length) throw Error('Missing partition manifest');
      for (const p of parts.rows) await objects.read(p);
      await transaction(db, async () => {
        await db.query(`DROP TABLE ${child}`);
        await db.query(`DELETE FROM ${refs} WHERE digest=ANY($1)`, [digests]);
        await db.query(`DELETE FROM altflow_trace.trace_retired_partition WHERE child=$1`, [child]);
      });
      count++;
    }
    return count;
  }
  for (const signal of signals) {
    const parent = table(signal);
    const partitions = await db.query(
      `SELECT c.relname FROM pg_inherits i JOIN pg_class c ON c.oid=i.inhrelid WHERE inhparent=to_regclass($1) AND right(c.relname,8)<to_char(current_date-90,'YYYYMMDD')`,
      [parent],
    );
    for (const { relname } of partitions.rows) {
      const child = schemaName + '.' + relname;
      if (!child.startsWith(parent + '_p') || !/^\d{8}$/.test(child.slice(parent.length + 2)))
        throw Error('Unexpected partition');
      await transaction(db, async () => {
        await db.query(`LOCK TABLE ${child} IN ACCESS EXCLUSIVE MODE`);
        const coverage = (
          await db.query(
            `SELECT count(*) FILTER(WHERE b.released_at IS NULL OR b.retired_at IS NOT NULL OR e.${timestamp(signal)}>=now()-interval '90 days') AS missing,coalesce(array_agg(DISTINCT b.digest) FILTER(WHERE b.digest IS NOT NULL),'{}') AS digests FROM ${child} e LEFT JOIN ${refs} r ON r.signal=$1 AND r.sequence=e."cursorId" LEFT JOIN ${batch} b USING(digest)`,
            [signal],
          )
        ).rows[0];
        if (Number(coverage.missing)) return;
        await db.query(`ALTER TABLE ${parent} DETACH PARTITION ${child}`);
        await db.query('INSERT INTO altflow_trace.trace_retired_partition(child,digests) VALUES($1,$2)', [
          child,
          coverage.digests,
        ]);
        count++;
      });
    }
  }
  return count;
}
export async function collect(db: pg.PoolClient, objects: TraceObjects) {
  const parts = await db.query<Part>(
    `SELECT ${fields} FROM ${batch} b WHERE retired_at IS NULL AND (SELECT count(*) FROM ${refs} r WHERE r.digest=b.digest)<row_count AND NOT EXISTS(SELECT FROM altflow_trace.trace_retired_partition WHERE b.digest=ANY(digests)) LIMIT 100`,
  );
  for (const p of parts.rows) {
    const rows = await objects.read(p);
    const live = await liveRows(db, p, rows);
    const next = live.length ? await objects.write(p.signal, p.day, live) : undefined;
    await transaction(db, async () => {
      const removed = await db.query(`DELETE FROM ${refs} WHERE digest=$1`, [p.digest]);
      if (removed.rowCount !== live.length) throw Error('Trace changed during cleanup');
      if (next) {
        await publish(db, next, live);
        await db.query(
          `UPDATE ${batch} SET released_at=(SELECT released_at FROM ${batch} WHERE digest=$1) WHERE digest=$2`,
          [p.digest, next.digest],
        );
      }
      await db.query(`UPDATE ${batch} SET retired_at=now() WHERE digest=$1`, [p.digest]);
    });
  }
  const stale = await db.query<Part>(
    `SELECT ${fields} FROM ${batch} WHERE retired_at<now()-interval '24 hours' LIMIT 100`,
  );
  for (const p of stale.rows) {
    await objects.remove(p);
    await db.query(`DELETE FROM ${batch} WHERE digest=$1 AND retired_at IS NOT NULL`, [p.digest]);
  }
  return { rewritten: parts.rowCount, removed: stale.rowCount };
}

export async function restorePayloads(db: pg.PoolClient, objects: TraceObjects, limit = 100) {
  const parts = await db.query<Part>(
    `SELECT ${fields} FROM ${batch} WHERE signal='span' AND retired_at IS NULL AND released_at IS NOT NULL ORDER BY day,digest LIMIT $1`,
    [limit],
  );
  let count = 0;
  for (const p of parts.rows) {
    const rows = await objects.read(p);
    await transaction(db, async () => {
      const live = await liveRows(db, p, rows);
      const restored = await db.query(
        `UPDATE ${table('span')} e SET input=x.input,output=x.output,attributes=x.attributes,"metadataRaw"=x."metadataRaw","requestContext"=x."requestContext" FROM jsonb_populate_recordset(NULL::${table('span')},$1::jsonb) x WHERE e."traceId"=x."traceId" AND e."spanId"=x."spanId" AND e."cursorId"=x."cursorId" AND e."endedAt"=x."endedAt" AND e."endedAt">=$2::date AND e."endedAt"<$2::date+1 AND EXISTS(SELECT FROM ${refs} WHERE sequence=e."cursorId" AND digest=$3 AND signal='span') RETURNING e."cursorId"`,
        [JSON.stringify(live), p.day, p.digest],
      );
      if (restored.rowCount !== live.length) throw Error('Trace changed during restore');
      await db.query(
        `INSERT INTO ${refs}(signal,sequence,trace_id,digest) SELECT 'span',id,tid,$1 FROM unnest($2::bigint[],$3::text[]) AS x(id,tid)`,
        [p.digest, live.map(r => r.cursorId), live.map(r => r.traceId)],
      );
      await db.query(`UPDATE ${batch} SET released_at=NULL,published_at=now(),verified_at=now() WHERE digest=$1`, [
        p.digest,
      ]);
      count += live.length;
    });
  }
  return count;
}
