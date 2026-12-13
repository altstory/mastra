import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { FileStorageError } from '../src/mastra/file-storage-error.ts';
import { htmlDocumentText, looksLikeHtml } from '../src/mastra/services/html-text.ts';
import { OfficeReader } from '../src/mastra/services/office.ts';

function memoryStorage(files) {
  const entry = path => {
    const bytes = files[path];
    if (!bytes) throw new FileStorageError('文件不存在', 404);
    return bytes;
  };
  return {
    info: async (_owner, path) => ({ name: path.split('/').at(-1), size: entry(path).length }),
    read: async (_owner, path) => Buffer.from(entry(path)),
    write: async () => {
      throw new Error('not used');
    },
    remove: async () => {},
  };
}

const generatedDoc =
  '﻿<!DOCTYPE html><html><head><meta charset="utf-8"><title>封面</title><style>p{color:red}</style></head>' +
  '<body><h1>第一章 雨夜</h1><p>她推开门，&ldquo;走吧&rdquo;&nbsp;他说。</p><p>A&amp;B&#x4E2D;</p><script>x()</script></body></html>';

test('an HTML document saved under a Word extension previews as its body text', async () => {
  const reader = new OfficeReader(memoryStorage({ '/out/草稿.doc': Buffer.from(generatedDoc) }));
  const text = await reader.read('alice', '/out/草稿.doc');
  assert.match(text, /^第一章 雨夜\n她推开门/);
  assert.match(text, /“走吧” 他说/);
  assert.match(text, /A&B中/);
  assert.doesNotMatch(text, /封面|color|x\(\)|</);
});

test('HTML sniffing only accepts documents that start like HTML', () => {
  assert.equal(looksLikeHtml(Buffer.from(generatedDoc)), true);
  assert.equal(looksLikeHtml(Buffer.from('  <html><body>x</body></html>')), true);
  assert.equal(looksLikeHtml(Buffer.from('PK\x03\x04<html>')), false);
  assert.equal(looksLikeHtml(Buffer.from('普通文字 <b>粗体</b>')), false);
  assert.equal(htmlDocumentText('<p>一</p><p>二</p><table><tr><td>甲</td><td>乙</td></tr></table>'), '一\n二\n甲\t乙');
});

test('pathological HTML (unclosed tags and comments) is scanned in linear time', () => {
  const started = performance.now();
  for (const piece of ['<script', '<!--', '<a', '<', '<p>' + ' '.repeat(10)]) {
    const text = htmlDocumentText('<html><body>' + piece.repeat(200_000));
    assert.equal(typeof text, 'string');
  }
  assert.ok(performance.now() - started < 2000, 'took ' + Math.round(performance.now() - started) + 'ms');
  assert.equal(htmlDocumentText('<p>甲</p><script>if (a < b) x()</script><p>乙</p>'), '甲\n乙');
  assert.equal(htmlDocumentText('1 < 2 and 3 > 2'), '1 < 2 and 3 > 2');
});

test('a file the converter rejects as invalid is an unreadable-document 400, not a 503', async () => {
  const docx = await readFile(new URL('./fixtures/office/body.docx', import.meta.url));
  const reader = new OfficeReader(
    memoryStorage({
      '/bad.docx': Buffer.from('PK\x03\x04 not really a zip ' + 'x'.repeat(200)),
      '/bad.doc': Buffer.from('plain words, not an OLE file'),
      '/ok.docx': docx,
    }),
  );
  for (const path of ['/bad.docx', '/bad.doc']) {
    await assert.rejects(reader.read('alice', path), error => {
      assert.ok(error instanceof FileStorageError, String(error));
      assert.equal(error.status, 400);
      assert.equal(error.code, 'DOCUMENT_UNREADABLE');
      assert.equal(error.cause?.name, 'ConversionError');
      return true;
    });
  }
  assert.match(await reader.read('alice', '/ok.docx'), /松树边的蓝色风筝/);
});
