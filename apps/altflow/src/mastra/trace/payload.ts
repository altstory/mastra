import { limited } from '../trace-payload-limit';
const secret =
  /^(?:authorization|cookies?|set-cookie|.*(?:api[_-]?key|token|pass(?:word|wd)|secret|signature|credentials?)|attachments?|requestContext|headers|base64)$/i;
export function clean<T>(data: T, depth = 0): T {
  if (depth > 16) return '[depth]' as T;
  if (typeof data === 'string') {
    if (/^data:[^,]*;base64,/i.test(data) || (/^(?:[a-z0-9+/]{4}){512,}={0,2}$/i.test(data) && /[+/=]/.test(data)))
      return '[binary]' as T;
    return data.replace(
      /Bearer\s+[^\s"']+|(?:https?:\/\/[^\s?]+)\?[^\s]*(?:signature|credential|token)=[^\s]+/gi,
      '[redacted]',
    ) as T;
  }
  if (typeof data === 'bigint') return data.toString() as T;
  if (!data || typeof data !== 'object' || data instanceof Date) return data;
  if (data instanceof Error) return { name: data.name, message: clean(data.message, depth + 1) } as T;
  if (ArrayBuffer.isView(data) || data instanceof ArrayBuffer) return '[binary]' as T;
  if (Array.isArray(data)) return data.map(v => clean(v, depth + 1)) as T;
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data)) {
    if (secret.test(key) || key === '__proto__') continue;
    const safe = clean(value, depth + 1);
    result[key] = ['input', 'output', 'messages', 'data', 'prompt', 'result', 'body'].includes(key)
      ? limited(safe, 8192)
      : safe;
  }
  return result as T;
}
