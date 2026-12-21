import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import type { Middleware } from '@mastra/core/server';
import { PinoLogger } from '@mastra/loggers';

const context = new AsyncLocalStorage<{ request_id: string; failureLogged?: boolean }>();
const identifiers = ['trace_id', 'span_id', 'request_id', 'job_id', 'generation_id'] as const;
const categories = [
  'agent_name',
  'operation',
  'outcome',
  'error_code',
  'error_type',
  'model_id',
  'stage',
  'finish_reason',
] as const;
const measures = [
  'duration_ms',
  'http_status',
  'input_tokens',
  'output_tokens',
  'archived_rows',
  'before_bytes',
  'after_bytes',
  'bytes',
  'discarded_tools',
  'dropped_events',
] as const;
const events = new Map<string, string>([
  ['service.initialized', 'Agent application initialized'],
  ['service.shutdown', 'Agent service shutting down'],
  ['http.response.created', 'HTTP response created'],
  ['http.request.failed', 'HTTP request failed'],
  ['model.call.completed', 'Model call completed'],
  ['model.reference.recovered', 'Model reference guard applied'],
  ['model.catalog.invalid', 'Invalid catalog model skipped'],
  ['trace.capture.changed', 'Trace capture state changed'],
  ['creator.questions.closed', 'Orphan questions closed'],
  ['creator.billing.retry', 'Usage awaits billing reconciliation'],
  ['trace.backup.started', 'Trace backup started'],
  ['trace.backup.completed', 'Trace backup completed'],
  ['trace.backup.retry', 'Trace backup deferred until next interval'],
  ['trace.capacity.warning', 'Trace storage capacity warning'],
  ['trace.collection.completed', 'Trace backup collection completed'],
  ['creator.operation.completed', 'Creator operation completed'],
  ['creator.operation.interrupted', 'Creator operation interrupted'],
  ['creator.operation.cancelled', 'Creator operation cancelled'],
  ['creator.title.retry', 'Conversation title generation deferred'],
  ['creator.route.failed', 'Creator route failed'],
  ['framework.log', 'Framework diagnostic'],
  ['process.rejection', 'Unhandled promise rejection'],
  ['process.fatal', 'Uncaught exception; shutting down'],
  ['process.shutdown.timeout', 'Shutdown did not finish in time; forcing exit'],
  ['process.shutdown.failed', 'Failed to close subscriptions during shutdown'],
]);
const frameworkMessages = new Set([
  'Unhandled promise rejection',
  'Uncaught exception; shutting down',
  'Additional uncaught exception while shutting down',
  'Shutdown did not finish in time; forcing exit',
  'Failed to close subscriptions during shutdown',
]);

function fields(input: Record<string, unknown>) {
  const output: Record<string, unknown> = {};
  for (const key of identifiers) {
    const value = input[key];
    if (typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,128}$/.test(value)) output[key] = value;
  }
  for (const key of categories) {
    const value = input[key];
    if (typeof value === 'string' && /^[A-Za-z0-9_.:/-]{1,80}$/.test(value)) output[key] = value;
  }
  for (const key of measures) {
    const value = input[key];
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) output[key] = value;
  }
  const error = input.error;
  const name = error && typeof error === 'object' && 'name' in error ? error.name : undefined;
  if (typeof name === 'string' && /^(?:[A-Za-z]{0,60}Error|DOMException)$/.test(name)) output.error_type = name;
  return output;
}

class ApplicationLogger extends PinoLogger {
  override child(bindings: Record<string, unknown>) {
    const child = super.child(fields(bindings));
    child.child = ApplicationLogger.prototype.child;
    return child;
  }
}

export function createApplicationLogger(env: NodeJS.ProcessEnv = process.env) {
  const environment = env.ALTFLOW_ENV ?? env.NODE_ENV ?? 'development';
  return new ApplicationLogger({
    name: 'altflow-agent',
    level: env.ALTFLOW_LOG_LEVEL === 'debug' ? 'debug' : 'info',
    prettyPrint: false,
    messageKey: 'message',
    formatters: {
      level: label => ({ level: label }),
      bindings: bindings => fields(bindings),
      log: input => ({
        ...fields(input),
        timestamp: new Date().toISOString(),
        service: 'altflow-agent',
        env: /^[a-zA-Z0-9_-]{1,32}$/.test(environment) ? environment : 'unknown',
        event: events.has(String(input.event)) ? input.event : 'framework.log',
      }),
    },
    mixin: () => context.getStore() ?? {},
    serializers: {
      message: value =>
        frameworkMessages.has(value) || events.has(value) ? (events.get(value) ?? value) : 'Framework diagnostic',
    },
  });
}

export const applicationLogger = createApplicationLogger();

export function logRouteFailure(operation: string, status: number, error: unknown, code: string) {
  const data = {
    event: 'creator.route.failed',
    operation,
    http_status: status,
    error,
    error_code: code,
    outcome: 'failure',
  };
  if (status >= 500) {
    applicationLogger.error('creator.route.failed', data);
    const request = context.getStore();
    if (request) request.failureLogged = true;
  } else applicationLogger.warn('creator.route.failed', data);
}

export const requestLogging: Middleware = async (c, next) => {
  const supplied = c.req.header('x-request-id');
  const request_id = supplied && /^[A-Za-z0-9_.:-]{1,128}$/.test(supplied) ? supplied : randomUUID();
  c.header('x-request-id', request_id);
  return context.run({ request_id }, async () => {
    const start = performance.now();
    let failed = false;
    try {
      await next();
    } catch (error) {
      failed = true;
      throw error;
    } finally {
      const status = failed || c.error ? 500 : c.res.status;
      const data = {
        http_status: status,
        duration_ms: Math.round(performance.now() - start),
        operation: c.req.method,
        outcome: status >= 400 ? 'failure' : 'success',
        ...(status >= 500 ? { error_code: 'HTTP_REQUEST_FAILED', error: c.error } : {}),
      };
      if (status >= 500 && !context.getStore()?.failureLogged)
        applicationLogger.error('http.request.failed', { ...data, event: 'http.request.failed' });
      else if (status >= 400 && status < 500)
        applicationLogger.warn('http.response.created', { ...data, event: 'http.response.created' });
      else if (
        status < 400 &&
        !/\/(?:health|threads\/subscribe)(?:\/|$)/.test(c.req.path) &&
        !['GET', 'OPTIONS'].includes(c.req.method)
      )
        applicationLogger.info('http.response.created', { ...data, event: 'http.response.created' });
    }
  });
};
