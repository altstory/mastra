type Listener = (...args: any[]) => void;

/** The slice of `process` the guards use; injectable so tests never touch the real process. */
export interface GuardedProcess {
  pid: number;
  exitCode?: number | string | null;
  on(event: string, listener: Listener): unknown;
  off(event: string, listener: Listener): unknown;
  listenerCount(event: string): number;
  kill(pid: number, signal: string): unknown;
  exit(code?: number): unknown;
}

export interface GuardLogger {
  error(message: string, data?: Record<string, unknown>): void;
}

export interface ProcessGuardOptions {
  logger: GuardLogger;
  /** Force exit(1) this long after a fatal exception if the graceful shutdown has not finished. */
  hardExitMs: number;
  process?: GuardedProcess;
  setTimer?: (callback: () => void, ms: number) => unknown;
  /** Starts the framework's controlled shutdown. Defaults to sending this process SIGTERM. */
  requestShutdown?: () => void;
  onShutdown?: () => void;
}

const MAX_TEXT = 4000;

/** Only the error itself: name, message and stack. Never the surrounding request or conversation objects. */
export function describeError(reason: unknown): Record<string, unknown> {
  if (reason instanceof Error) {
    return {
      name: reason.name,
      message: String(reason.message).slice(0, MAX_TEXT),
      stack: reason.stack ? String(reason.stack).slice(0, MAX_TEXT) : undefined,
    };
  }
  return { name: typeof reason, message: String(reason).slice(0, 500) };
}

/**
 * Process-level safety net for a single-instance server shared by every user.
 * - unhandledRejection: log and keep running, so one failing request cannot interrupt other conversations.
 * - uncaughtException: log, then reuse the framework's SIGINT/SIGTERM shutdown (drain, close stores) and exit
 *   non-zero so the container restart policy brings the process back. A hard timeout forces exit if the
 *   shutdown hangs. The handlers never throw and never re-enter.
 */
export function installProcessGuards(options: ProcessGuardOptions) {
  const proc: GuardedProcess = options.process ?? (process as unknown as GuardedProcess);
  const setTimer =
    options.setTimer ??
    ((callback, ms) => {
      const timer = setTimeout(callback, ms);
      timer.unref?.();
      return timer;
    });
  const requestShutdown = options.requestShutdown ?? (() => void proc.kill(proc.pid, 'SIGTERM'));
  let fatal = false;
  let shuttingDown = false;

  const log = (message: string, data?: Record<string, unknown>) => {
    try {
      options.logger.error(message, data);
    } catch {}
  };
  const forceExit = () => {
    try {
      proc.exit(1);
    } catch {}
  };

  const onRejection: Listener = reason => {
    log('Unhandled promise rejection', {
      event: 'process.rejection',
      error_code: 'UNHANDLED_REJECTION',
      outcome: 'failure',
      error: describeError(reason),
    });
  };

  const onException: Listener = (error, origin) => {
    try {
      if (fatal) {
        log('Additional uncaught exception while shutting down', { error: describeError(error), origin });
        return;
      }
      fatal = true;
      log('Uncaught exception; shutting down', {
        event: 'process.fatal',
        error_code: 'UNCAUGHT_EXCEPTION',
        outcome: 'failure',
        error: describeError(error),
        origin,
      });
      setTimer(() => {
        log('Shutdown did not finish in time; forcing exit', {
          event: 'process.shutdown.timeout',
          error_code: 'SHUTDOWN_TIMEOUT',
          outcome: 'failure',
          duration_ms: options.hardExitMs,
        });
        forceExit();
      }, options.hardExitMs);
      // A SIGTERM already started the framework's drain. A second signal would force-quit it immediately.
      if (!shuttingDown) requestShutdown();
    } catch {
      forceExit();
    }
  };

  // The framework's shutdown ends with exit(0). A fatal error must still leave a failing status.
  const onExit: Listener = () => {
    if (fatal) proc.exitCode = 1;
  };

  const onSignal =
    (signal: string): Listener =>
    () => {
      if (!shuttingDown) {
        try {
          options.onShutdown?.();
        } catch (error) {
          log('Failed to close subscriptions during shutdown', {
            event: 'process.shutdown.failed',
            error_code: 'SUBSCRIPTION_CLOSE_FAILED',
            outcome: 'failure',
            error: describeError(error),
          });
        }
      }
      shuttingDown = true;
      // Only our listener is attached, so nothing will drain: keep Node's default behaviour of terminating.
      if (proc.listenerCount(signal) <= 1) proc.exit(signal === 'SIGINT' ? 130 : 143);
    };
  const onSigint = onSignal('SIGINT');
  const onSigterm = onSignal('SIGTERM');

  proc.on('unhandledRejection', onRejection);
  proc.on('uncaughtException', onException);
  proc.on('exit', onExit);
  proc.on('SIGINT', onSigint);
  proc.on('SIGTERM', onSigterm);

  return {
    dispose() {
      proc.off('unhandledRejection', onRejection);
      proc.off('uncaughtException', onException);
      proc.off('exit', onExit);
      proc.off('SIGINT', onSigint);
      proc.off('SIGTERM', onSigterm);
    },
  };
}
