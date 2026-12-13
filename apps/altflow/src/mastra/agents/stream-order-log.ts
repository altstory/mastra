import type { Processor, ProcessOutputStreamArgs } from '@mastra/core/processors';

const toolChunks = new Set(['tool-call', 'tool-call-input-streaming-start', 'tool-call-delta']);

type Step = { toolAt?: number; toolType?: string; toolName?: string; texts: number; lastTextAt?: number };

export class StreamOrderLog implements Processor {
  readonly id = 'altflow-stream-order-log';

  async processOutputStream({ part, state }: ProcessOutputStreamArgs) {
    const step = (state.step ??= { texts: 0 }) as Step;
    const now = Date.now();
    if (part.type === 'step-start') {
      state.step = { texts: 0 };
    } else if (part.type === 'text-delta') {
      if (step.toolAt !== undefined) {
        console.warn(
          '[altflow stream-order] text-delta after tool chunk ' +
            JSON.stringify({
              runId: part.runId,
              textId: part.payload.id,
              deltaChars: part.payload.text.length,
              toolType: step.toolType,
              toolName: step.toolName,
              msSinceTool: now - step.toolAt,
              textsBeforeTool: step.texts,
            }),
        );
      } else {
        step.texts += 1;
        step.lastTextAt = now;
      }
    } else if (toolChunks.has(part.type) && step.toolAt === undefined) {
      step.toolAt = now;
      step.toolType = part.type;
      step.toolName = (part as { payload?: { toolName?: string } }).payload?.toolName;
      if (step.lastTextAt !== undefined) {
        console.info(
          '[altflow stream-order] tool after text ' +
            JSON.stringify({
              runId: part.runId,
              toolType: part.type,
              toolName: step.toolName,
              textsBeforeTool: step.texts,
              msSinceLastText: now - step.lastTextAt,
            }),
        );
      }
    }
    return part;
  }
}
