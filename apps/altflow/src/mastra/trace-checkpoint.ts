/** The slice of the trace store used by the checkpoint timer. */
export interface CheckpointDb {
  getConnection(): Promise<{ run(sql: string): Promise<unknown>; closeSync(): void }>;
}

export const DEFAULT_TRACE_CHECKPOINT_MINUTES = 5;

/** 0 disables the timer; invalid values fall back to the default. */
export function traceCheckpointMinutes(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.ALTFLOW_TRACE_CHECKPOINT_MINUTES?.trim();
  if (!raw || !/^\d+(\.\d+)?$/.test(raw)) return DEFAULT_TRACE_CHECKPOINT_MINUTES;
  const value = Number(raw);
  return Number.isFinite(value) ? value : DEFAULT_TRACE_CHECKPOINT_MINUTES;
}

export interface TraceCheckpointOptions {
  db: CheckpointDb;
  minutes: number;
  warn: (message: string) => void;
}

/**
 * Periodically merges the trace database log (plain CHECKPOINT, never FORCE). A run that is still in progress is
 * skipped; failures log only the error message. Returns a stop function, or undefined when disabled.
 */
export function startTraceCheckpoint({ db, minutes, warn }: TraceCheckpointOptions) {
  if (!(minutes > 0)) return undefined;
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const conn = await db.getConnection();
      try {
        await conn.run('CHECKPOINT');
      } finally {
        conn.closeSync();
      }
    } catch (error) {
      try {
        warn(`Trace database checkpoint failed: ${error instanceof Error ? error.message : String(error)}`);
      } catch {}
    } finally {
      running = false;
    }
  };
  const timer = setInterval(() => void tick(), Math.round(minutes * 60_000));
  timer.unref();
  return () => clearInterval(timer);
}
