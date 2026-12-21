import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DuckDBConnection } from '@mastra/duckdb';
import type { ObjectStorage } from '../backup/objects';
import { signals } from './config';
import type { Signal } from './config';

export type Row = { cursorId: string; traceId: string | null; [key: string]: unknown };
export const hash = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
async function parquet<T>(work: (db: DuckDBConnection, file: string) => Promise<T>) {
  const dir = await mkdtemp(join(tmpdir(), 'trace-'));
  const db = new DuckDBConnection({ path: ':memory:', memoryLimit: '128MB', threads: 1 });
  try {
    return await work(db, join(dir, 'part.parquet'));
  } finally {
    await db.close().finally(() => rm(dir, { recursive: true, force: true }));
  }
}
const literal = (s: string) => "'" + s.replaceAll("'", "''") + "'";
export type Part = { signal: Signal; day: string; digest: string; rows: number };
export class TraceObjects {
  constructor(
    readonly storage: ObjectStorage,
    readonly prefix: string,
  ) {
    if (!/^trace-v2\/[a-zA-Z0-9_-]+$/.test(prefix)) throw Error('Invalid archive prefix');
  }
  key(p: Part) {
    if (!signals.includes(p.signal) || !/^\d{4}-\d{2}-\d{2}$/.test(p.day) || !/^[a-f0-9]{64}$/.test(p.digest))
      throw Error('Invalid archive key');
    return `${this.prefix}/${p.signal}/${p.day}/${p.digest}`;
  }
  async write(signal: Signal, day: string, rows: Row[]) {
    const lines = rows.map(r => JSON.stringify(r));
    if (!lines.length || lines.some(line => Buffer.byteLength(line) >= 8388608))
      throw Error('Invalid archive row size');
    const body = await parquet(async (db, file) => {
      const source = file + '.txt';
      await writeFile(source, lines.join('\n'), { mode: 0o600 });
      await db.execute(
        `COPY (SELECT payload FROM read_csv(${literal(source)},columns={'payload':'VARCHAR'},header=false,quote='',delim='\t',auto_detect=false,buffer_size=16777216,max_line_size=8388608)) TO ${literal(file)} (FORMAT PARQUET,COMPRESSION ZSTD)`,
      );
      return readFile(file);
    });
    const part = { signal, day, digest: hash(body), rows: rows.length };
    const key = this.key(part);
    await this.storage.put(key + '.parquet', body);
    const manifest = Buffer.from(JSON.stringify({ version: 2, ...part, content: hash(lines.join('\n')) }));
    await this.storage.put(key + '.json', manifest);
    const stored = await this.read(part);
    if (stored.length !== rows.length || stored.some((row, i) => JSON.stringify(row) !== lines[i]))
      throw Error('Trace roundtrip mismatch');
    return part;
  }
  async read(p: Part): Promise<Row[]> {
    const key = this.key(p);
    const manifest = await this.storage.get(key + '.json');
    if (!manifest) throw Error('Missing trace manifest');
    const m = JSON.parse(manifest.toString());
    if (m.version !== 2 || m.signal !== p.signal || m.day !== p.day || m.digest !== p.digest || m.rows !== p.rows)
      throw Error('Invalid trace manifest');
    const body = await this.storage.get(key + '.parquet');
    if (!body || hash(body) !== p.digest) throw Error('Corrupt trace archive');
    const lines = await parquet(async (db, file) => {
      await writeFile(file, body, { mode: 0o600 });
      return (await db.query<{ payload: string }>(`SELECT payload FROM read_parquet(${literal(file)})`)).map(
        r => r.payload,
      );
    });
    if (lines.length !== p.rows || hash(lines.join('\n')) !== m.content) throw Error('Trace content mismatch');
    return lines.map(line => JSON.parse(line));
  }
  async remove(p: Part) {
    const key = this.key(p);
    await this.storage.delete(key + '.parquet');
    await this.storage.delete(key + '.json');
  }
}
