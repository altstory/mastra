import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { LibSQLStore } from '@mastra/libsql';
import { createPreviewStore } from '../src/mastra/preview-storage.ts';

async function mmapSize(store) {
  await store.init();
  const result = await store.client.execute('PRAGMA mmap_size');
  return Number(Object.values(result.rows[0])[0]);
}

test('the preview store opens its SQLite file without memory mapping', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'preview-storage-'));
  const stores = [];
  try {
    const fallback = new LibSQLStore({ id: 'default-pragmas', url: `file:${join(dir, 'default.db')}` });
    stores.push(fallback);
    assert.ok((await mmapSize(fallback)) > 0, 'library default still maps the file');
    const preview = createPreviewStore(`file:${join(dir, 'preview.db')}`);
    stores.push(preview);
    assert.equal(await mmapSize(preview), 0);
  } finally {
    for (const store of stores) await store.close?.();
    // Windows 上 libsql 关闭后 -shm 句柄可能稍后才释放，清理失败不影响断言。
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
  }
});
