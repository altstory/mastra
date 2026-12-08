import { createClient } from '@libsql/client';
import type { Client, InArgs, InStatement, ResultSet, Row, Transaction, TransactionMode } from '@libsql/client';
import { createHash } from 'node:crypto';
import pg from 'pg';

export type SqlTransaction = Pick<Transaction, 'execute' | 'commit' | 'rollback' | 'close' | 'closed'>;
export type SqlClient = Pick<Client, 'execute' | 'executeMultiple' | 'close'> & {
  transaction(mode?: TransactionMode): Promise<SqlTransaction>;
};

const WRITE_LOCK_KEY = 7_302_025;
const DEFAULT_SCHEMA = 'altflow_state';
const POOL_SIZE = 8;

export const isPostgresUrl = (url: string) => /^postgres(?:ql)?:\/\//i.test(url);

export function createSqlClient(options: { url: string; authToken?: string }): SqlClient {
  if (isPostgresUrl(options.url)) return new PostgresSqlClient(options.url);
  const testUrl = process.env.ALTFLOW_TEST_PG_URL;
  if (testUrl && options.url.startsWith('file:')) {
    return new PostgresSqlClient(testUrl, `test_${createHash('sha1').update(options.url).digest('hex').slice(0, 16)}`);
  }
  return createClient(options);
}

type Translated = { text: string; values: unknown[] } | undefined;

function splitStatements(sql: string) {
  const statements: string[] = [];
  let current = '';
  let quote: string | undefined;
  for (let i = 0; i < sql.length; i++) {
    const char = sql[i]!;
    current += char;
    if (quote) {
      if (char === quote) {
        if (sql[i + 1] === quote) current += sql[++i];
        else quote = undefined;
      }
    } else if (char === "'" || char === '"') quote = char;
    else if (char === ';') {
      statements.push(current.slice(0, -1));
      current = '';
    }
  }
  statements.push(current);
  return statements.map(statement => statement.trim()).filter(Boolean);
}

function rewriteDialect(sql: string) {
  let text = sql.trim().replace(/;\s*$/, '');
  if (/^PRAGMA\b/i.test(text)) return undefined;
  if (/\bINSERT\s+OR\s+REPLACE\b/i.test(text)) throw new Error('INSERT OR REPLACE is not portable; use ON CONFLICT');
  if (/\bINSERT\s+OR\s+IGNORE\s+INTO\b/i.test(text)) {
    text = text.replace(/\bINSERT\s+OR\s+IGNORE\s+INTO\b/i, 'INSERT INTO') + ' ON CONFLICT DO NOTHING';
  }
  if (/^CREATE\s+TABLE\b/i.test(text)) text = text.replace(/\bINTEGER\b/gi, 'BIGINT').replace(/\bBLOB\b/gi, 'BYTEA');
  return text
    .replace(
      /json_set\(\s*(\w+)\s*,\s*'\$\.(\w+)'\s*,\s*(\?|:\w+)\s*\)/gi,
      "jsonb_set($1::jsonb, '{$2}', to_jsonb($3::text))::text",
    )
    .replace(/json_extract\(\s*(\w+)\s*,\s*'\$\.(\w+)'\s*\)/gi, "($1::jsonb ->> '$2')")
    .replace(/\bIS\s+NOT\s+(?!NULL\b)/gi, 'IS DISTINCT FROM ');
}

function toParameter(value: unknown) {
  if (value === undefined) return null;
  if (typeof value === 'bigint') return value.toString();
  if (value instanceof ArrayBuffer) return Buffer.from(value);
  if (ArrayBuffer.isView(value)) return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  return value;
}

function bind(sql: string, args: InArgs | undefined): Translated {
  const text = rewriteDialect(sql);
  if (text === undefined) return undefined;
  const positional = Array.isArray(args) ? args : [];
  const named: Record<string, unknown> = !Array.isArray(args) && args ? (args as Record<string, unknown>) : {};
  const values: unknown[] = [];
  const namedIndex = new Map<string, number>();
  let out = '';
  let quote: string | undefined;
  let question = 0;
  for (let i = 0; i < text.length; i++) {
    const char = text[i]!;
    if (quote) {
      out += char;
      if (char === quote) {
        if (text[i + 1] === quote) out += text[++i];
        else quote = undefined;
      }
    } else if (char === "'" || char === '"') {
      quote = char;
      out += char;
    } else if (char === '?') {
      values.push(positional[question++]);
      out += `$${values.length}`;
    } else if (char === ':' && text[i - 1] !== ':' && /[A-Za-z_]/.test(text[i + 1] ?? '')) {
      const name = /^[A-Za-z_]\w*/.exec(text.slice(i + 1))![0];
      if (!namedIndex.has(name)) {
        const key = [name, `:${name}`, `@${name}`, `$${name}`].find(candidate => candidate in named);
        if (!key) throw new Error(`Missing SQL argument ${name}`);
        values.push(named[key]);
        namedIndex.set(name, values.length);
      }
      out += `$${namedIndex.get(name)}`;
      i += name.length;
    } else out += char;
  }
  return { text: out, values: values.map(toParameter) };
}

function toResult(result: pg.QueryArrayResult): ResultSet {
  const columns = result.fields.map(field => field.name);
  const rows = result.rows.map(values => {
    const row = {} as Record<string | number, unknown>;
    values.forEach((value, index) => {
      Object.defineProperty(row, index, { value, enumerable: false });
      Object.defineProperty(row, columns[index]!, { value, enumerable: true, configurable: true, writable: true });
    });
    Object.defineProperty(row, 'length', { value: values.length, enumerable: false });
    return row as unknown as Row;
  });
  return {
    columns,
    columnTypes: [],
    rows,
    rowsAffected: result.command === 'SELECT' ? 0 : (result.rowCount ?? 0),
    lastInsertRowid: undefined,
    toJSON: () => ({ columns, rows: [] }),
  } as unknown as ResultSet;
}

const toNumber = (value: string) => Number(value);
const types = {
  getTypeParser: (oid: number, format?: 'text' | 'binary') =>
    oid === 20 || oid === 1700 ? toNumber : pg.types.getTypeParser(oid, format as 'text'),
};

type Queryable = Pick<pg.PoolClient, 'query'>;

async function run(client: Queryable, sql: string, args?: InArgs): Promise<ResultSet> {
  const bound = bind(sql, args);
  if (!bound) return toResult({ command: 'SET', rowCount: 0, oid: 0, fields: [], rows: [] });
  return toResult(await client.query({ text: bound.text, values: bound.values, rowMode: 'array' }));
}

const statementParts = (statement: InStatement) =>
  typeof statement === 'string' ? { sql: statement, args: undefined } : { sql: statement.sql, args: statement.args };

class PostgresSqlClient implements SqlClient {
  private readonly pool: pg.Pool;
  private readonly schema: string;
  private ready?: Promise<void>;

  constructor(url: string, schema?: string) {
    this.schema = schema ?? (process.env.ALTFLOW_STATE_DATABASE_SCHEMA?.trim() || DEFAULT_SCHEMA);
    if (!/^[a-z_][a-z0-9_]*$/.test(this.schema)) throw new Error('Invalid ALTFLOW_STATE_DATABASE_SCHEMA');
    this.pool = new pg.Pool({
      connectionString: url,
      max: POOL_SIZE,
      types,
      options: `-c search_path=${this.schema} -c lock_timeout=15000 -c idle_in_transaction_session_timeout=60000`,
    });
    this.pool.on('error', () => {});
  }

  private init() {
    this.ready ??= (async () => {
      const client = await this.pool.connect();
      try {
        await client.query('SELECT pg_advisory_lock($1)', [WRITE_LOCK_KEY]);
        await client.query(`CREATE SCHEMA IF NOT EXISTS ${this.schema}`);
        await client.query(`SET search_path = ${this.schema}`);
        for (const type of ['bigint', 'numeric']) {
          await client.query(
            `CREATE OR REPLACE FUNCTION max(a ${type}, b ${type}) RETURNS ${type} LANGUAGE sql IMMUTABLE AS 'SELECT GREATEST(a, b)'`,
          );
        }
      } finally {
        await client.query('SELECT pg_advisory_unlock($1)', [WRITE_LOCK_KEY]).catch(() => {});
        client.release();
      }
    })();
    return this.ready;
  }

  async execute(statement: InStatement): Promise<ResultSet> {
    await this.init();
    const { sql, args } = statementParts(statement);
    if (/^\s*CREATE\s+(?:UNIQUE\s+)?(?:TABLE|INDEX)\b/i.test(sql)) {
      const tx = await this.transaction('write');
      try {
        const result = await tx.execute({ sql, args: args ?? [] });
        await tx.commit();
        return result;
      } finally {
        tx.close();
      }
    }
    return run(this.pool, sql, args);
  }

  async executeMultiple(sql: string) {
    await this.init();
    const tx = await this.transaction('write');
    try {
      for (const statement of splitStatements(sql)) await tx.execute(statement);
      await tx.commit();
    } finally {
      tx.close();
    }
  }

  async transaction(mode: TransactionMode = 'write') {
    await this.init();
    const client = await this.pool.connect();
    let finished = false;
    const release = (broken?: boolean) => {
      if (finished) return;
      finished = true;
      client.release(broken);
    };
    try {
      await client.query('BEGIN');
      if (mode === 'write') await client.query('SELECT pg_advisory_xact_lock($1)', [WRITE_LOCK_KEY]);
    } catch (error) {
      release(true);
      throw error;
    }
    return {
      get closed() {
        return finished;
      },
      execute: (statement: InStatement) => {
        const { sql, args } = statementParts(statement);
        return run(client, sql, args);
      },
      async commit() {
        await client.query('COMMIT');
        release();
      },
      async rollback() {
        if (finished) return;
        await client.query('ROLLBACK');
        release();
      },
      close() {
        if (finished) return;
        client.query('ROLLBACK').then(
          () => release(),
          () => release(true),
        );
      },
    } as unknown as SqlTransaction;
  }

  close() {
    void this.pool.end();
  }
}
