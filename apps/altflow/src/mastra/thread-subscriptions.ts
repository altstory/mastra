import type { Middleware } from '@mastra/core/server';

export function createThreadSubscriptionDrain() {
  let closing = false;
  const subscriptions = new Set<AbortController>();
  const middleware: Middleware = async (c, next) => {
    if (c.req.method !== 'POST' || !/\/agents\/[^/]+\/threads\/subscribe$/.test(c.req.path)) return next();
    if (closing) return c.json({ error: 'Server is shutting down' }, 503);

    const controller = new AbortController();
    const requestSignal = c.req.raw.signal;
    c.set('abortSignal', AbortSignal.any([c.get('abortSignal') ?? requestSignal, controller.signal]));
    const cleanup = () => {
      subscriptions.delete(controller);
      requestSignal.removeEventListener('abort', cleanup);
    };
    controller.signal.addEventListener('abort', cleanup, { once: true });
    requestSignal.addEventListener('abort', cleanup, { once: true });
    try {
      await next();
      // The route must have installed its abort listener before a shutdown reaches it.
      if (closing) controller.abort();
      else if (!requestSignal.aborted && c.res.headers.get('Content-Type')?.includes('text/event-stream')) {
        subscriptions.add(controller);
      } else cleanup();
    } catch (error) {
      cleanup();
      throw error;
    }
  };
  return {
    middleware,
    close() {
      closing = true;
      for (const controller of subscriptions) controller.abort();
      subscriptions.clear();
    },
  };
}
