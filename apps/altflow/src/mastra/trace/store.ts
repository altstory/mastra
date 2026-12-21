import type { Middleware } from '@mastra/core/server';
import { ObservabilityStoragePostgresVNext as Native } from '@mastra/pg';

import { poolFor, schemaName, table, traceLog } from './config';
import { checkPrefix, erase, transaction } from './database';
import type { Part, TraceObjects } from './objects';

type Args<M extends keyof Native> = Native[M] extends (args: infer A) => unknown ? A : never;
type Span = NonNullable<Awaited<ReturnType<Native['getSpan']>>>['span'];
type Ref = Part & { cursorId: string; spanId: string; startedAt: Date; endedAt: Date; isPending: boolean };
export class TracePostgres extends Native {
  private timer?: NodeJS.Timeout;
  private stopped = false;
  private coldReads = 0;
  private online?: boolean;
  constructor(
    url: string,
    private objects: TraceObjects,
    private writer = poolFor(url, 'writer', objects.prefix),
    private reader = poolFor(url, 'reader', objects.prefix),
  ) {
    super({ pool: writer, readPool: reader, schemaName, partitioning: { mode: 'native' }, traceQueryTimeoutMs: 3000 });
  }
  override async init() {
    if (this.online === undefined && !this.timer) {
      this.online = false;
      void this.probe();
    }
  }
  private async probe() {
    let ok = false;
    try {
      await checkPrefix(this.reader, this.objects.prefix);
      ok = true;
    } catch {}
    if (!ok || ok !== this.online) traceLog('postgres', ok ? undefined : 'TRACE_UNAVAILABLE');
    this.online = ok;
    if (!this.stopped)
      this.timer = setTimeout(() => void this.probe(), (ok ? 60000 : 10000) + Math.random() * 2000).unref();
  }
  async close() {
    if (this.stopped) return;
    this.stopped = true;
    clearTimeout(this.timer);
    await Promise.all([this.writer.end(), this.reader.end()]);
  }
  readonly availability: Middleware = async (c, next) => {
    if (!/^\/(?:api\/)?observability(?:\/|$)/.test(c.req.path)) return next();
    await next();
    if (c.res.status >= 500) {
      c.header('Retry-After', '5');
      c.res = c.json({ error: 'Trace 暂不可用', incomplete: true, retryable: true }, 503);
    }
  };
  override async prune() {
    return [];
  }
  override async dangerouslyClearAll(): Promise<void> {
    throw Error('Use controlled trace retention');
  }
  override async batchDeleteTraces(args: Args<'batchDeleteTraces'>) {
    const db = await this.writer.connect();
    try {
      await transaction(db, () => erase(db, args.traceIds, args));
    } finally {
      db.release();
    }
  }
  getTraceForMetrics(args: Args<'getTrace'>) {
    return super.getTrace(args);
  }
  private async hydrate(traceId: string, spans: Span[], root = false) {
    if (!spans.length) return;
    const ids = new Map(spans.map(s => [s.spanId, s]));
    const lookup = async () =>
      (
        await this.reader.query<Ref>(
          `WITH latest AS (SELECT DISTINCT ON ("spanId") "cursorId","spanId","startedAt","endedAt","isPending" FROM ${table('span')} WHERE "traceId"=$1 AND "spanId"=ANY($2) ${root ? 'AND "parentSpanId" IS NULL' : ''} ORDER BY "spanId",${root ? '' : '"isPending" ASC,"endedAt" DESC,'}"cursorId" DESC)
 SELECT l.*,b.signal,b.day::text,b.digest,b.row_count AS rows FROM latest l LEFT JOIN altflow_trace.trace_archive_ref r ON r.sequence=l."cursorId" AND r.signal='span' AND r.trace_id=$1 LEFT JOIN altflow_trace.trace_archive_batch b ON b.digest=r.digest AND b.released_at IS NOT NULL AND b.retired_at IS NULL ORDER BY l."spanId"`,
          [traceId, [...ids.keys()]],
        )
      ).rows;
    const refs = await lookup();
    if (refs.length !== ids.size) throw Error('Trace changed while reading');
    const parts = new Map<string, Ref[]>();
    for (const r of refs) {
      if (!r.digest) continue;
      const list = parts.get(r.digest) ?? [];
      list.push(r);
      parts.set(r.digest, list);
    }
    if (!parts.size) return;
    if (this.coldReads >= 2 || parts.size > 64) throw Error('Trace read budget exceeded');
    this.coldReads++;
    try {
      const start = Date.now();
      let bytes = 0;
      for (const group of parts.values()) {
        if (Date.now() - start > 15000) throw Error('Trace read timeout');
        const data = await this.objects.read(group[0]);
        for (const ref of group) {
          const s = ids.get(ref.spanId);
          const row = data.find(r => r.cursorId === ref.cursorId);
          if (
            !s ||
            !row ||
            row.traceId !== traceId ||
            row.spanId !== s.spanId ||
            row.startedAt !== s.startedAt.toISOString() ||
            row.endedAt !== ref.endedAt.toISOString() ||
            row.isPending !== ref.isPending ||
            (!ref.isPending && row.endedAt !== s.endedAt?.toISOString())
          )
            throw Error('Trace version mismatch');
          bytes += Buffer.byteLength(JSON.stringify(row));
          if (bytes > 32 * 1024 ** 2) throw Error('Trace response too large');
          Object.assign(s, {
            input: row.input ?? undefined,
            output: row.output ?? undefined,
            attributes: row.attributes ?? undefined,
            metadata: row.metadataRaw ?? undefined,
            requestContext: row.requestContext ?? undefined,
          });
        }
      }
      if (JSON.stringify(refs) !== JSON.stringify(await lookup())) throw Error('Trace changed during cold read');
    } finally {
      this.coldReads--;
    }
  }
  override async getTrace(args: Args<'getTrace'>) {
    const result = await super.getTrace(args);
    if (result) await this.hydrate(args.traceId, result.spans);
    return result;
  }
  override async getSpans(args: Args<'getSpans'>) {
    const result = await super.getSpans(args);
    await this.hydrate(args.traceId, result.spans);
    return result;
  }
  override async getSpan(args: Args<'getSpan'>) {
    const result = await super.getSpan(args);
    if (result) await this.hydrate(args.traceId, [result.span]);
    return result;
  }
  override async getRootSpan(args: Args<'getRootSpan'>) {
    const result = await super.getRootSpan(args);
    if (result) await this.hydrate(args.traceId, [result.span], true);
    return result;
  }
}
