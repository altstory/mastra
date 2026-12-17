import type { LanguageModelMiddleware } from 'ai';

// Only leading think blocks are model reasoning. Tags in the answer can be quoted code.
function reasoningPrefix() {
  let state: 'prefix' | 'reasoning' | 'answer' = 'prefix';
  let buffer = '';
  let depth = 0;
  return (delta: string, final = false) => {
    buffer += delta;
    const parts: { type: 'text' | 'reasoning'; text: string }[] = [];
    while (buffer) {
      if (state === 'answer') {
        parts.push({ type: 'text', text: buffer });
        buffer = '';
        break;
      }
      if (state === 'prefix') {
        const content = buffer.trimStart();
        if (content.startsWith('<think>')) {
          buffer = content.slice(7);
          state = 'reasoning';
          depth = 1;
          continue;
        }
        if (!final && '<think>'.startsWith(content)) break;
        state = 'answer';
        continue;
      }
      const closing = buffer.indexOf('</think>');
      const opening = buffer.indexOf('<think>');
      const nested = opening >= 0 && (closing < 0 || opening < closing);
      const end = nested ? opening : closing;
      if (end >= 0) {
        parts.push({ type: 'reasoning', text: buffer.slice(0, end) });
        buffer = buffer.slice(end + (nested ? 7 : 8));
        depth += nested ? 1 : -1;
        if (depth === 0) state = 'prefix';
        continue;
      }
      let held = 0;
      if (!final) {
        for (let size = 1; size < 8 && size <= buffer.length; size++) {
          if (['<think>', '</think>'].some(tag => tag.startsWith(buffer.slice(-size)))) held = size;
        }
      }
      parts.push({ type: 'reasoning', text: buffer.slice(0, buffer.length - held) });
      buffer = held ? buffer.slice(-held) : '';
      break;
    }
    return parts.filter(part => part.text);
  };
}

export const taggedReasoning: LanguageModelMiddleware = {
  specificationVersion: 'v3',
  wrapGenerate: async ({ doGenerate }) => {
    const result = await doGenerate();
    const split = reasoningPrefix();
    const content: typeof result.content = [];
    for (const part of result.content) {
      if (part.type === 'text') content.push(...split(part.text));
      else content.push(part);
    }
    content.push(...split('', true));
    return { ...result, content };
  },
  wrapStream: async ({ doStream }) => {
    const result = await doStream();
    type Part = typeof result.stream extends ReadableStream<infer T> ? T : never;
    const streams = new Map<string, { split: ReturnType<typeof reasoningPrefix>; reasoning: boolean }>();
    return {
      ...result,
      stream: result.stream.pipeThrough(
        new TransformStream<Part, Part>({
          transform(chunk, controller) {
            if (chunk.type === 'text-start') streams.set(chunk.id, { split: reasoningPrefix(), reasoning: false });
            if (chunk.type === 'text-delta' || chunk.type === 'text-end') {
              const entry = streams.get(chunk.id);
              if (entry) {
                for (const part of entry.split(
                  chunk.type === 'text-delta' ? chunk.delta : '',
                  chunk.type === 'text-end',
                )) {
                  const id = 'altflow-think:' + chunk.id;
                  if (part.type === 'reasoning') {
                    if (!entry.reasoning) controller.enqueue({ type: 'reasoning-start', id });
                    entry.reasoning = true;
                    controller.enqueue({ type: 'reasoning-delta', id, delta: part.text });
                  } else {
                    if (entry.reasoning) controller.enqueue({ type: 'reasoning-end', id });
                    entry.reasoning = false;
                    controller.enqueue({ type: 'text-delta', id: chunk.id, delta: part.text });
                  }
                }
                if (chunk.type === 'text-delta') return;
                if (entry.reasoning) controller.enqueue({ type: 'reasoning-end', id: 'altflow-think:' + chunk.id });
                streams.delete(chunk.id);
              }
            }
            controller.enqueue(chunk);
          },
        }),
      ),
    };
  },
};
