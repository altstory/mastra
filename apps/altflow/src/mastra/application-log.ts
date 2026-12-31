import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomUUID } from 'node:crypto';
import type { MiddlewareHandler } from '@mastra/core/server';
import { PinoLogger } from '@mastra/loggers';
import { routePath } from 'hono/route';

type LogIds = {
  trace_id: string;
  request_id?: string;
  job_id?: string;
  generation_id?: string;
  http_route?: string;
  http_path_hash?: string;
};
const context = new AsyncLocalStorage<LogIds & { started: number; failureLogged?: boolean }>();

export const newTraceId = () => randomUUID().replaceAll('-', '');
export function bindOperation(job_id: string, generation_id?: string, trace_id?: string) {
  const request = context.getStore();
  const ids = { job_id, generation_id, trace_id: trace_id ?? request?.trace_id ?? newTraceId() };
  if (request) Object.assign(request, ids);
  return ids;
}

export function withGeneration<T>(generation_id: string, run: () => T) {
  const parent = context.getStore() ?? { started: performance.now(), trace_id: newTraceId() };
  return context.run({ ...parent, generation_id }, run);
}
export function withLogJob<T>(job_id: string, run: () => T) {
  return context.run({ started: performance.now(), trace_id: newTraceId(), job_id }, run);
}
export function logIds(): Partial<LogIds> {
  const request = context.getStore();
  if (!request) return {};
  const { request_id, trace_id, job_id, generation_id, http_route, http_path_hash } = request;
  return { request_id, trace_id, job_id, generation_id, http_route, http_path_hash };
}

const identifiers = [
  'trace_id',
  'model_trace_id',
  'tool_call_id',
  'span_id',
  'request_id',
  'job_id',
  'generation_id',
] as const;
const categories = [
  'tool',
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
  'attempt',
  'step',
  'texts',
  'delta_chars',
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
  ['model.call.failed', 'Model call failed'],
  ['model.call.cancelled', 'Model call cancelled'],
  ['creator.operation.started', 'Creator operation started'],
  ['creator.operation.resumed', 'Creator operation resumed'],
  ['model.call.completed', 'Model call completed'],
  ['model.reference.recovered', 'Model reference guard applied'],
  ['model.catalog.invalid', 'Invalid catalog model skipped'],
  ['trace.maintenance', 'Trace maintenance'],
  ['trace.import.progress', 'Trace import progress'],
  ['model.recovery', 'Model recovery state changed'],
  ['tool.input.checked', 'Tool input checked'],
  ['tool.input.repair', 'Tool input repair diagnostic'],
  ['tool.input.recovery', 'Tool input recovery state changed'],
  ['script.review.checked', 'Script evidence checked'],
  ['model.stream.order', 'Model stream order diagnostic'],
  ['draft.cleanup.failed', 'Draft cleanup failed'],
  ['policy.fallback', 'Invalid execution setting; using default'],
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
  if (typeof input.http_path_hash === 'string' && /^[a-f0-9]{64}$/.test(input.http_path_hash))
    output.http_path_hash = input.http_path_hash;
  if (typeof input.http_route === 'string' && /^[A-Za-z0-9_.*:/-]{1,256}$/.test(input.http_route))
    output.http_route = input.http_route;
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
  for (const key of ['rawJson', 'repaired']) if (typeof input[key] === 'boolean') output[key] = input[key];
  if (input.event === 'trace.maintenance' || input.event === 'trace.import.progress') {
    const result = input.result;
    if (typeof result === 'number' && Number.isFinite(result)) output.result = result;
    else if (result && typeof result === 'object')
      output.result = Object.fromEntries(
        Object.entries(result).filter(
          ([key, value]) =>
            [
              'bytes',
              'batches',
              'archived',
              'detached',
              'missing',
              'rewritten',
              'removed',
              'inserted',
              'skipped',
              'expired',
              'conflicts',
            ].includes(key) &&
            (typeof value === 'number' || (typeof value === 'string' && /^\d+$/.test(value))),
        ),
      );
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
    mixin: logIds,
    serializers: {
      message: value =>
        frameworkMessages.has(value) || events.has(value) ? (events.get(value) ?? value) : 'Framework diagnostic',
    },
  });
}

export const applicationLogger = createApplicationLogger();

export function markRequestFailure() {
  const request = context.getStore();
  if (request) request.failureLogged = true;
}

export function logRouteFailure(operation: string, status: number, error: unknown, code: string) {
  const request = context.getStore();
  if (request?.failureLogged) return;
  const data = {
    duration_ms: request && Math.round(performance.now() - request.started),
    error_type: 'RouteError',
    event: 'creator.route.failed',
    operation,
    http_status: status,
    error,
    error_code: code,
    outcome: 'failure',
  };
  applicationLogger[status >= 500 ? 'error' : 'warn']('creator.route.failed', data);
  markRequestFailure();
}

export const requestLogging: MiddlewareHandler = async (c, next) => {
  if (context.getStore()?.request_id) return next();
  const supplied = c.req.header('x-request-id');
  const request_id = supplied && /^[A-Za-z0-9_.:-]{1,128}$/.test(supplied) ? supplied : randomUUID();
  c.header('x-request-id', request_id);
  const start = performance.now();
  const route = routePath(c, -1);
  const http_route = route && route !== '*' && route !== '/*' ? route : 'unmatched';
  const http_path_hash = http_route === 'unmatched' ? createHash('sha256').update(c.req.path).digest('hex') : undefined;
  return context.run({ request_id, trace_id: newTraceId(), started: start, http_route, http_path_hash }, async () => {
    let failed = false;
    let thrown: unknown;
    try {
      await next();
    } catch (error) {
      failed = true;
      thrown = error;
      throw error;
    } finally {
      c.header('x-request-id', request_id);
      const status = failed ? 500 : c.res.status;
      const data = {
        http_status: status,
        duration_ms: Math.round(performance.now() - start),
        operation: c.req.method,
        outcome: status >= 400 ? 'failure' : 'success',
        ...(status >= 400
          ? {
              error_code: status >= 500 ? 'HTTP_REQUEST_FAILED' : 'HTTP_REQUEST_REJECTED',
              error_type: 'HttpError',
              error: thrown ?? c.error,
            }
          : {}),
      };
      if (status >= 500 && !context.getStore()?.failureLogged)
        applicationLogger.error('http.request.failed', { ...data, event: 'http.request.failed' });
      else if (status >= 400 && status < 500 && !context.getStore()?.failureLogged)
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
