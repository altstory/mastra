import { MastraStorageExporter } from '@mastra/observability';
import { applicationLogger } from '../application-log';
import { clean } from './payload';

type EventOf<M extends keyof MastraStorageExporter> = Parameters<
  Extract<MastraStorageExporter[M], (...args: never[]) => unknown>
>[0];
function dropped(stage: string, count = 1) {
  applicationLogger.warn('trace.capture.changed', {
    event: 'trace.capture.changed',
    stage,
    outcome: 'dropped',
    error_code: 'TRACE_DROPPED',
    dropped_events: count,
  });
}
export class TraceExporter extends MastraStorageExporter {
  override name = 'altflow-postgres-trace';
  private admitting = 0;
  private bytes = 0;
  constructor() {
    super({
      maxBatchSize: 256,
      maxBufferSize: 4096,
      maxBatchWaitMs: 1000,
      byteBatching: { maxBatchBytes: 2 * 1024 ** 2, maxConcurrentWrites: 1 },
    });
  }
  override async init(options: EventOf<'init'>) {
    await super.init({
      ...options,
      emitDropEvent: e => {
        dropped(e.reason, e.count);
        options.emitDropEvent?.(e);
      },
    });
  }
  private async send<T>(event: T, write: (e: T) => Promise<void>) {
    let safe: T, bytes: number;
    try {
      safe = clean(event);
      bytes = Buffer.byteLength(JSON.stringify(safe)) + 4096;
    } catch {
      return dropped('invalid');
    }
    const stats = this.getByteBatchingStats();
    if (
      !stats ||
      bytes > 2 * 1024 ** 2 ||
      stats.pendingBytes + this.bytes + bytes > 32 * 1024 ** 2 ||
      stats.pendingRecords + this.admitting >= 4096
    )
      return dropped('capacity');
    this.admitting++;
    this.bytes += bytes;
    try {
      await write(safe);
    } finally {
      this.admitting--;
      this.bytes -= bytes;
    }
  }

  override _exportTracingEvent(event: EventOf<'_exportTracingEvent'>) {
    return this.send(event, e => super._exportTracingEvent(e));
  }
  override onLogEvent(event: EventOf<'onLogEvent'>) {
    return this.send(event, e => super.onLogEvent(e));
  }
  override onMetricEvent(event: EventOf<'onMetricEvent'>) {
    return this.send(event, e => super.onMetricEvent(e));
  }
  override onScoreEvent(event: EventOf<'onScoreEvent'>) {
    return this.send(event, e => super.onScoreEvent(e));
  }
  override onFeedbackEvent(event: EventOf<'onFeedbackEvent'>) {
    return this.send(event, e => super.onFeedbackEvent(e));
  }
  override onFeedbackReviewStatusEvent(event: EventOf<'onFeedbackReviewStatusEvent'>) {
    return this.send(event, e => super.onFeedbackReviewStatusEvent(e));
  }
  override onFeedbackReplacementEvent(event: EventOf<'onFeedbackReplacementEvent'>) {
    return this.send(event, e => super.onFeedbackReplacementEvent(e));
  }
}
