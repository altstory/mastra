// Copies one replica's local SQLite data into the shared PostgreSQL. Idempotent: rows that already exist in
// PostgreSQL are kept and counted as conflicts; message vectors are copied as they are (knowledge vectors come from publish-content); threads already there still receive their missing messages. Run once per replica data root:
// Start the service once against PostgreSQL first so every table exists.
//   node --import tsx scripts/migrate-to-postgres.mjs --from <runtime root> [--dry-run]
import { access } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createClient } from '@libsql/client';
import { LibSQLStore } from '@mastra/libsql';
import { contentDatabaseUrl, createContentPostgres } from '../src/mastra/content-storage.ts';
import { createSqlClient } from '../src/mastra/sql-client.ts';
import './environment.mjs';

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const from = args[args.indexOf('--from') + 1];
const url = contentDatabaseUrl();
if (!from || from.startsWith('--')) throw new Error('Pass --from <runtime root of one replica>');
if (!url) throw new Error('Set ALTFLOW_DATABASE_URL (or ALTFLOW_CONTENT_DATABASE_URL)');
const root = resolve(from);
const exists = path =>
  access(path).then(
    () => true,
    () => false,
  );

const stateDatabases = [
  'user-files',
  'conversation-projects',
  'account-preferences',
  'creative-memory',
  'creator-gateway',
  'story-ledger',
  'subagents',
];

const report = [];
const target = createSqlClient({ url });

async function copyTable(source, table) {
  const present = (await target.execute({ sql: 'SELECT to_regclass(?) AS found', args: [table] })).rows[0].found;
  if (!present) {
    report.push({ source: table, skipped: 'target table missing; start the service once, then rerun' });
    return;
  }
  const columns = (await source.execute(`PRAGMA table_info("${table}")`)).rows.map(row => String(row.name));
  const rows = (await source.execute(`SELECT * FROM "${table}"`)).rows;
  let inserted = 0;
  if (!dryRun) {
    const sql = `INSERT INTO "${table}" (${columns.map(name => `"${name}"`).join(',')}) VALUES (${columns.map(() => '?').join(',')}) ON CONFLICT DO NOTHING`;
    for (let start = 0; start < rows.length; start += 200) {
      const tx = await target.transaction('write');
      try {
        for (const row of rows.slice(start, start + 200)) {
          inserted += (await tx.execute({ sql, args: columns.map(name => row[name]) })).rowsAffected;
        }
        await tx.commit();
      } finally {
        tx.close();
      }
    }
  }
  report.push({
    source: table,
    rows: rows.length,
    inserted: dryRun ? undefined : inserted,
    conflicts: dryRun ? undefined : rows.length - inserted,
  });
}

for (const name of stateDatabases) {
  const file = resolve(root, 'data', `${name}.db`);
  if (!(await exists(file))) {
    report.push({ source: `${name}.db`, skipped: 'file not found' });
    continue;
  }
  const source = createClient({ url: `file:${file}` });
  const tables = (
    await source.execute(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'libsql_%'",
    )
  ).rows.map(row => String(row.name));
  for (const table of tables) await copyTable(source, table);
  source.close();
}

const previewFile = resolve(root, 'src/mastra/public/preview.db');
if (await exists(previewFile)) {
  const sourceStore = new LibSQLStore({ id: 'migrate-source', url: `file:${previewFile}` });
  await sourceStore.init();
  const sourceMemory = await sourceStore.getStore('memory');
  const shared = createContentPostgres(url);
  await shared.store.init();
  const targetMemory = shared.store.stores.memory;
  let threads = 0;
  let messages = 0;
  let conflicts = 0;
  for (let page = 0; ; page++) {
    const result = await sourceMemory.listThreads({ page, perPage: 100 });
    for (const thread of result.threads) {
      threads++;
      if (dryRun) {
        messages += (await sourceMemory.listMessages({ threadId: thread.id, perPage: false })).messages.length;
        continue;
      }
      const existing = await targetMemory.getThreadById({ threadId: thread.id });
      if (existing) conflicts++;
      else await targetMemory.saveThread({ thread });
      const listed = await sourceMemory.listMessages({ threadId: thread.id, perPage: false });
      const present = new Set();
      for (let start = 0; start < listed.messages.length; start += 200) {
        const ids = listed.messages.slice(start, start + 200).map(message => message.id);
        for (const message of (await targetMemory.listMessagesById({ messageIds: ids })).messages)
          present.add(message.id);
      }
      const missing = listed.messages.filter(message => !present.has(message.id));
      if (missing.length) await targetMemory.saveMessages({ messages: missing });
      messages += missing.length;
    }
    if (!result.hasMore) break;
  }
  report.push({
    source: 'threads/messages',
    threads,
    messagesCopied: messages,
    existingThreads: dryRun ? undefined : conflicts,
  });
  await shared.close();
  await sourceStore.close();
} else report.push({ source: 'preview.db', skipped: 'file not found' });

const vectorFile = resolve(root, 'data/vectors.db');
if (await exists(vectorFile)) {
  const source = createClient({ url: `file:${vectorFile}` });
  const tables = (
    await source.execute(
      "SELECT name FROM sqlite_master WHERE type='table' AND name GLOB 'memory_messages_[0-9]*' AND name NOT LIKE '%shadow'",
    )
  ).rows.map(row => String(row.name));
  const shared = createContentPostgres(url);
  const indexes = new Set(await shared.vector.listIndexes());
  for (const table of tables) {
    const dimension = Number(table.split('_').at(-1));
    const rows = (
      await source.execute(`SELECT vector_id, vector_extract(embedding) AS embedding, metadata FROM "${table}"`)
    ).rows;
    if (!dryRun) {
      if (!indexes.has(table)) await shared.vector.createIndex({ indexName: table, dimension, metric: 'cosine' });
      for (let start = 0; start < rows.length; start += 200) {
        const batch = rows.slice(start, start + 200);
        await shared.vector.upsert({
          indexName: table,
          ids: batch.map(row => String(row.vector_id)),
          vectors: batch.map(row => JSON.parse(String(row.embedding))),
          metadata: batch.map(row => JSON.parse(String(row.metadata ?? '{}'))),
        });
      }
    }
    report.push({ source: `vectors/${table}`, rows: rows.length, inserted: dryRun ? undefined : rows.length });
  }
  await shared.close();
  source.close();
} else report.push({ source: 'vectors.db', skipped: 'file not found' });

console.table(report);
target.close();
