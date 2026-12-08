import { PgVector, PostgresStore } from '@mastra/pg';
import pg from 'pg';

const POOL_SIZE = 8;

export function contentDatabaseUrl(env: NodeJS.ProcessEnv = process.env) {
  return env.ALTFLOW_DATABASE_URL?.trim() || env.ALTFLOW_CONTENT_DATABASE_URL?.trim() || undefined;
}

export function createContentPostgres(url: string, env: NodeJS.ProcessEnv = process.env) {
  const schemaName = env.ALTFLOW_CONTENT_DATABASE_SCHEMA?.trim() || 'altflow_content';
  const store = new PostgresStore({ id: 'creator-content-storage', connectionString: url, schemaName, max: POOL_SIZE });
  const vector = new PgVector({ id: 'creator-vectors', connectionString: url, schemaName, max: POOL_SIZE });
  const search = new pg.Pool({
    connectionString: url,
    max: 2,
    options: '-c statement_timeout=10000 -c default_transaction_read_only=on',
  });
  search.on('error', () => {});
  return {
    store,
    schemaName,
    search,
    domains: { skills: store.stores.skills, blobs: store.stores.blobs, knowledge: store.stores.knowledge },
    vector,
    async close() {
      await Promise.all([store.close(), vector.disconnect(), search.end()]);
    },
  };
}
