import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ConversationFiles } from '../src/mastra/services/conversation-files.ts';
import { setup } from './storage-fixture.mjs';

test('generated material references persist filenames while original uploads and public links remain intact', async t => {
  const { store } = await setup(t);
  const files = new ConversationFiles(store);
  const original =
    '原作全文：/uploads/247adee9/binghe100.txt\n[原著](/uploads/247adee9/冰河 原著.txt)\n公开来源：https://example.org/uploads/book.txt';
  await files.run({ owner: 'alice', root: 'conversation' }, async () => {
    const doc = await files.write('alice', '/projects/story/00-需求确认.md', Buffer.from(original));
    assert.equal(
      (await files.read('alice', doc.path)).toString(),
      '原作全文：binghe100.txt\n冰河 原著.txt\n公开来源：https://example.org/uploads/book.txt',
    );
    const upload = await files.write('alice', '/uploads/source.txt', Buffer.from(original), { source: 'upload' });
    assert.equal((await files.read('alice', upload.path)).toString(), original);
    const binary = Buffer.from([0, 255, 1, 4]);
    const asset = await files.write('alice', '/projects/story/cover.png', binary);
    assert.deepEqual(await files.read('alice', asset.path), binary);
  });
});
