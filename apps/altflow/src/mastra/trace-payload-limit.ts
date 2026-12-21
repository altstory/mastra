import { SpanType } from '@mastra/core/observability';
import type { AnySpan, SpanOutputProcessor } from '@mastra/core/observability';

export const DEFAULT_TRACE_PAYLOAD_LIMIT = 8 * 1024;
const PREVIEW_CHARS = 512;
const LIMITED_TYPES: ReadonlySet<string> = new Set([
  SpanType.PROCESSOR_RUN,
  SpanType.SKILL_ACTION,
  SpanType.WORKSPACE_ACTION,
]);

/** Invalid or non-positive values fall back to the default; never throws. */
export function tracePayloadLimit(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.ALTFLOW_TRACE_PROCESSOR_PAYLOAD_LIMIT?.trim();
  if (!raw || !/^\d+$/.test(raw)) return DEFAULT_TRACE_PAYLOAD_LIMIT;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value > 0 ? value : DEFAULT_TRACE_PAYLOAD_LIMIT;
}

export function limited(value: unknown, limit: number) {
  if (value === undefined || value === null) return value;
  // Skip the stringify cost for values that are already our placeholder.
  if (typeof value === 'object' && (value as { truncated?: unknown }).truncated === true && '_originalBytes' in value) {
    return value;
  }
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  if (text === undefined) return value;
  const bytes = Buffer.byteLength(text);
  if (bytes <= limit) return value;
  return { truncated: true, _originalBytes: bytes, preview: text.slice(0, PREVIEW_CHARS) };
}

/**
 * Processor, skill and workspace spans carry the whole conversation as input and output, and the storage layer
 * writes it three times per span. Replace oversized payloads with a small marker. Other span types are untouched.
 * The framework runs span processors before every start, update and end export, so one hook covers all three.
 */
export function createTracePayloadLimiter(limit = tracePayloadLimit()): SpanOutputProcessor {
  return {
    name: 'altflow-trace-payload-limit',
    process(span?: AnySpan) {
      if (!span || !LIMITED_TYPES.has(span.type)) return span;
      try {
        const input = limited(span.input, limit);
        const output = limited(span.output, limit);
        if (input !== span.input) span.input = input as typeof span.input;
        if (output !== span.output) span.output = output as typeof span.output;
      } catch {
        // Tracing must never affect the request.
      }
      return span;
    },
    async shutdown() {},
  };
}
