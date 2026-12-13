import { FileStorageError } from '../file-storage-error';

export const isPlainTextDocument = (path: string) =>
  /\.(txt|md|markdown|mdx|story|csv|tsv|json|yaml|yml|xml|html?|log)$/i.test(path);

export function decodePlainText(bytes: Uint8Array): string {
  try {
    if ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff)) {
      return new TextDecoder(bytes[0] === 0xff ? 'utf-16le' : 'utf-16be', { fatal: true }).decode(bytes);
    }
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    if (!bytes.includes(0)) {
      try {
        return new TextDecoder('gb18030', { fatal: true }).decode(bytes);
      } catch {
        // Report unsupported or damaged text below.
      }
    }
    throw new FileStorageError('无法读取文本编码。支持 UTF-8、带 BOM 的 UTF-16、GBK 和 GB18030。');
  }
}
