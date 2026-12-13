import { createHash } from 'node:crypto';
import { FileStorageError } from '../file-storage-error';

export const PDF_TEXT_MAX_BYTES = 10 * 1024 * 1024;
const cachedCharsLimit = 4 * 1024 * 1024;

export function createPdfTextReader(backendUrl: string) {
  const endpoint = new URL('/api/v1/pdf-text', backendUrl);
  const cache = new Map<string, string>();
  let cachedChars = 0;
  return async (owner: string, bytes: Buffer, signal?: AbortSignal): Promise<string> => {
    signal?.throwIfAborted();
    const key = createHash('sha256').update(owner).update('\0').update(bytes).digest('hex');
    const cached = cache.get(key);
    if (cached !== undefined) {
      cache.delete(key);
      cache.set(key, cached);
      return cached;
    }
    const form = new FormData();
    form.set('file', new Blob([new Uint8Array(bytes)], { type: 'application/pdf' }), 'document.pdf');
    const timeout = AbortSignal.timeout(25_000);
    const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
    let result: { code?: number; message?: string; data?: { text?: string } };
    try {
      const response = await fetch(endpoint, { method: 'POST', body: form, signal: requestSignal, redirect: 'error' });
      if (!response.ok) throw new FileStorageError('PDF 解析服务暂时不可用，请稍后再试。', 503);
      result = await response.json();
    } catch (error) {
      signal?.throwIfAborted();
      if (error instanceof FileStorageError) throw error;
      throw new FileStorageError('PDF 解析服务暂时不可用，请稍后再试。', 503);
    }
    if (result?.code === 40005 && !/deadline|timeout|timed out|cancel/i.test(result.message ?? ''))
      throw new FileStorageError('无法解析 PDF，请检查文件是否损坏或受密码保护。', 400, 'DOCUMENT_UNREADABLE');
    if (result?.code !== 0 || typeof result.data?.text !== 'string')
      throw new FileStorageError('PDF 解析服务暂时不可用，请稍后再试。', 503);
    const text = result.data.text.replace(/\r\n?/g, '\n');
    if (text.length && text.length <= cachedCharsLimit && !cache.has(key)) {
      cachedChars += text.length;
      cache.set(key, text);
      while (cache.size > 32 || cachedChars > cachedCharsLimit) {
        const oldest = cache.keys().next().value!;
        cachedChars -= cache.get(oldest)!.length;
        cache.delete(oldest);
      }
    }
    return text;
  };
}
