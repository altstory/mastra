import type pg from 'pg';
import { signals, table } from './config';

export async function transaction<T>(db: pg.PoolClient, work: () => Promise<T>) {
  await db.query('BEGIN');
  try {
    const result = await work();
    await db.query('COMMIT');
    return result;
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  }
}
export async function checkPrefix(db: pg.Pool | pg.PoolClient, prefix: string) {
  const { rows } = await db.query('SELECT prefix FROM altflow_trace.trace_config WHERE singleton');
  if (rows[0]?.prefix !== prefix) throw Error('Trace database prefix mismatch');
}
export async function erase(
  db: pg.PoolClient,
  ids: string[],
  scope: { organizationId?: string; resourceId?: string } = {},
) {
  for (const id of [...new Set(ids)].sort()) {
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,7192))', [id]);
    if (scope.organizationId !== undefined || scope.resourceId !== undefined) {
      const result = await db.query(
        `SELECT 1 FROM ${table('span')} WHERE "traceId"=$1 AND ($2::text IS NULL OR "organizationId"=$2) AND ($3::text IS NULL OR "resourceId"=$3) LIMIT 1`,
        [id, scope.organizationId, scope.resourceId],
      );
      if (!result.rowCount) continue;
      for (const s of signals) {
        const conflict = await db.query(
          `SELECT 1 FROM ${table(s)} WHERE "traceId"=$1 AND (($2::text IS NOT NULL AND "organizationId" IS DISTINCT FROM $2) OR ($3::text IS NOT NULL AND "resourceId" IS DISTINCT FROM $3)) LIMIT 1`,
          [id, scope.organizationId, scope.resourceId],
        );
        if (conflict.rowCount) throw Error('Trace scope mismatch');
      }
    }
    await db.query('INSERT INTO altflow_trace.trace_erasure(trace_id) VALUES($1) ON CONFLICT DO NOTHING', [id]);
    for (const s of signals) await db.query(`DELETE FROM ${table(s)} WHERE "traceId"=$1`, [id]);
  }
}
export async function drainDeletions(db: pg.PoolClient, business: pg.Pool) {
  const result = await business.query(
    'SELECT resource_id,thread_id FROM altflow_content.trace_deletions ORDER BY created_at LIMIT 100',
  );
  for (const { resource_id, thread_id } of result.rows) {
    const pair = [resource_id, thread_id];
    await transaction(db, async () => {
      await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,7193))', [thread_id]);
      await db.query(
        'INSERT INTO altflow_trace.trace_thread_erasure(resource_id,thread_id) VALUES($1,$2) ON CONFLICT DO NOTHING',
        pair,
      );
      const ids = await db.query(
        signals
          .map(
            s => `SELECT "traceId" FROM ${table(s)} WHERE "resourceId"=$1 AND "threadId"=$2 AND "traceId" IS NOT NULL`,
          )
          .join(' UNION '),
        pair,
      );
      await erase(
        db,
        ids.rows.map(r => r.traceId),
      );
      for (const s of signals) await db.query(`DELETE FROM ${table(s)} WHERE "resourceId"=$1 AND "threadId"=$2`, pair);
    });
    await business.query('DELETE FROM altflow_content.trace_deletions WHERE resource_id=$1 AND thread_id=$2', pair);
  }
  return result.rowCount;
}
