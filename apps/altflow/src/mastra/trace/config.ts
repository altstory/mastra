import { readFileSync } from 'node:fs';
import OSS from 'ali-oss';
import pg from 'pg';

export const schemaName = 'altflow_trace';
export const signals = ['span', 'log', 'metric', 'score', 'feedback'] as const;
export type Signal = (typeof signals)[number];
export function table(signal: Signal) {
  if (!signals.includes(signal)) throw Error('Invalid signal');
  return 'altflow_trace.mastra_' + signal + '_events';
}
export function timestamp(signal: Signal) {
  return signal === 'span' ? '"endedAt"' : '"timestamp"';
}
export function traceConfig(env = process.env) {
  const mode = env.ALTFLOW_TRACE_STORE ?? 'duckdb';
  if (!['duckdb', 'postgres'].includes(mode)) throw Error('Invalid ALTFLOW_TRACE_STORE');
  if (mode === 'duckdb') return;
  const prefix = env.ALTFLOW_TRACE_ARCHIVE_PREFIX;
  const url =
    env.ALTFLOW_TRACE_DATABASE_URL ??
    (env.ALTFLOW_TRACE_URL_FILE ? readFileSync(env.ALTFLOW_TRACE_URL_FILE, 'utf8').trim() : undefined);
  if (!url || !prefix || !/^trace-v2\/[a-zA-Z0-9_-]+$/.test(prefix))
    throw Error('Configure dedicated Trace URL and trace-v2/<environment> prefix');
  const target = new URL(url);
  if (
    !['postgres:', 'postgresql:'].includes(target.protocol) ||
    target.pathname.length < 2 ||
    target.searchParams.has('options')
  )
    throw Error('Invalid Trace database URL');
  const business = env.ALTFLOW_DATABASE_URL || env.ALTFLOW_CONTENT_DATABASE_URL;
  if (business && new URL(business).pathname === target.pathname) throw Error('Use a separate Trace database');
  return { url, prefix, mode };
}
export function traceLog(stage: string, code?: string) {
  const env = process.env.ALTFLOW_ENV ?? process.env.NODE_ENV ?? 'development';
  console.warn(
    JSON.stringify({
      event: 'trace.capture.changed',
      level: code ? 'warn' : 'info',
      timestamp: new Date().toISOString(),
      service: 'altflow-agent',
      env: /^[a-zA-Z0-9_-]{1,32}$/.test(env) ? env : 'unknown',
      stage,
      outcome: code ? 'unavailable' : 'available',
      error_code: code,
    }),
  );
}
export function poolFor(url: string, role: 'writer' | 'reader' | 'maintenance', prefix?: string) {
  const admin = role === 'maintenance';
  const pool = new pg.Pool({
    connectionString: url,
    ...(prefix && {
      onConnect: async (client: pg.ClientBase) => {
        const result = await client.query('SELECT prefix FROM altflow_trace.trace_config WHERE singleton');
        if (result.rows[0]?.prefix !== prefix) throw Error('Trace prefix mismatch');
      },
    }),
    max: admin ? 2 : role === 'reader' ? 1 : 2,
    connectionTimeoutMillis: admin ? 5000 : 1000,
    idleTimeoutMillis: 15000,
    application_name: 'altflow-trace-' + role,
    options: `-c timezone=UTC -c lock_timeout=1500 -c statement_timeout=${admin ? 60000 : 3000} -c idle_in_transaction_session_timeout=15000`,
  });
  pool.on('error', () => traceLog(role, 'TRACE_CONNECTION_ERROR'));
  return pool;
}
export function ossClient(env = process.env) {
  const accessKeyId = env.ALTFLOW_OSS_ACCESS_KEY_ID,
    accessKeySecret = env.ALTFLOW_OSS_ACCESS_KEY_SECRET;
  if (!accessKeyId || !accessKeySecret)
    throw Error('Configure server-only ALTFLOW_OSS_ACCESS_KEY_ID and ALTFLOW_OSS_ACCESS_KEY_SECRET');
  return new OSS({
    accessKeyId,
    accessKeySecret,
    region: env.ALTFLOW_OSS_REGION ?? 'oss-cn-beijing',
    bucket: env.ALTFLOW_OSS_BUCKET ?? 'altflow-harness',
    endpoint: env.ALTFLOW_OSS_ENDPOINT ?? 'https://oss-cn-beijing.aliyuncs.com',
    authorizationV4: true,
    timeout: 30000,
  });
}
