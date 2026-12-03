export interface ModelProgressTimeouts {
  /** Longest wait for the upstream response headers. 0 disables. */
  firstByteMs: number;
  /** Longest gap between two body chunks, counted from the headers. 0 disables. */
  idleMs: number;
}

export class ModelProgressTimeoutError extends Error {
  readonly phase: 'first-byte' | 'idle';
  readonly timeoutMs: number;
  constructor(phase: 'first-byte' | 'idle', timeoutMs: number) {
    super(
      phase === 'first-byte'
        ? `模型服务超过 ${Math.round(timeoutMs / 1000)} 秒没有响应，这次请求已中止，你可以重新发送。`
        : `模型服务超过 ${Math.round(timeoutMs / 1000)} 秒没有返回新内容，这次请求已中止，你可以重新发送。`,
    );
    this.name = 'ModelProgressTimeoutError';
    this.phase = phase;
    this.timeoutMs = timeoutMs;
  }
}

/**
 * fetch with a no-progress timeout. It never limits total duration: the clock restarts at every chunk, so a long
 * stream that keeps producing data is not cut off. `fetchImpl` is injectable for tests.
 */
export async function fetchWithProgressTimeout(
  url: Parameters<typeof fetch>[0],
  init: RequestInit,
  timeouts: ModelProgressTimeouts,
  fetchImpl: typeof fetch = fetch,
): Promise<Response> {
  const { firstByteMs, idleMs } = timeouts;
  if (!(firstByteMs > 0) && !(idleMs > 0)) return fetchImpl(url, init);

  const controller = new AbortController();
  const parent = init.signal;
  const onParentAbort = () => controller.abort(parent?.reason);
  if (parent?.aborted) onParentAbort();
  else parent?.addEventListener('abort', onParentAbort, { once: true });
  const detach = () => parent?.removeEventListener('abort', onParentAbort);

  // Reject as soon as we abort, even if the transport ignores the signal and never settles.
  const aborted = new Promise<never>((_, reject) => {
    if (controller.signal.aborted) reject(controller.signal.reason);
    else controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true });
  });
  aborted.catch(() => {});

  let timer: ReturnType<typeof setTimeout> | undefined;
  const arm = (phase: 'first-byte' | 'idle', ms: number) => {
    clearTimeout(timer);
    if (!(ms > 0)) return;
    timer = setTimeout(() => controller.abort(new ModelProgressTimeoutError(phase, ms)), ms);
    timer.unref?.();
  };

  arm('first-byte', firstByteMs);
  let response: Response;
  try {
    response = await Promise.race([fetchImpl(url, { ...init, signal: controller.signal }), aborted]);
  } catch (error) {
    clearTimeout(timer);
    detach();
    // Surface our timeout instead of the generic AbortError the transport throws.
    if (controller.signal.reason instanceof ModelProgressTimeoutError && !parent?.aborted)
      throw controller.signal.reason;
    throw error;
  }
  if (!response.body || !(idleMs > 0)) {
    clearTimeout(timer);
    detach();
    return response;
  }

  const reader = response.body.getReader();
  arm('idle', idleMs);
  const body = new ReadableStream<Uint8Array>({
    async pull(stream) {
      try {
        const next = await Promise.race([reader.read(), aborted]);
        if (next.done) {
          clearTimeout(timer);
          detach();
          stream.close();
          return;
        }
        arm('idle', idleMs);
        stream.enqueue(next.value);
      } catch (error) {
        clearTimeout(timer);
        detach();
        const reason = controller.signal.reason;
        reader.cancel(error).catch(() => {});
        stream.error(reason instanceof ModelProgressTimeoutError && !parent?.aborted ? reason : error);
      }
    },
    async cancel(reason) {
      clearTimeout(timer);
      detach();
      await reader.cancel(reason).catch(() => {});
    },
  });
  return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
}
