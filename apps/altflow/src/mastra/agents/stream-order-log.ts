import type { Processor, ProcessOutputStreamArgs } from '@mastra/core/processors';
import { applicationLogger } from '../application-log';

const toolChunks = new Set(['tool-call', 'tool-call-input-streaming-start', 'tool-call-delta']);

type Step = {
  warned?: boolean;
  toolAt?: number;
  toolType?: string;
  toolName?: string;
  texts: number;
  lastTextAt?: number;
};

export class StreamOrderLog implements Processor {
  readonly id = 'altflow-stream-order-log';

  async processOutputStream({ part, state }: ProcessOutputStreamArgs) {
    const step = (state.step ??= { texts: 0 }) as Step;
    const now = Date.now();
    if (part.type === 'step-start') {
      state.step = { texts: 0 };
    } else if (part.type === 'text-delta') {
      if (step.toolAt !== undefined) {
        if (!step.warned)
          applicationLogger.warn('model.stream.order', {
            event: 'model.stream.order',
            stage: 'text-after-tool',
            generation_id: part.runId,
            tool: step.toolName,
            operation: step.toolType,
            texts: step.texts,
            delta_chars: part.payload.text.length,
            duration_ms: now - step.toolAt,
          });
        step.warned = true;
      } else {
        step.texts += 1;
        step.lastTextAt = now;
      }
    } else if (toolChunks.has(part.type) && step.toolAt === undefined) {
      step.toolAt = now;
      step.toolType = part.type;
      step.toolName = (part as { payload?: { toolName?: string } }).payload?.toolName;
      if (step.lastTextAt !== undefined) {
        applicationLogger.debug('model.stream.order', {
          event: 'model.stream.order',
          stage: 'tool-after-text',
          generation_id: part.runId,
          tool: step.toolName,
          operation: step.toolType,
          texts: step.texts,
          duration_ms: now - step.lastTextAt,
        });
      }
    }
    return part;
  }
}
