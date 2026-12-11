import { createHash, createHmac } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { CreatorMeter, creatorUsage } from './creator-meter';

type Report = NonNullable<Awaited<ReturnType<typeof creatorUsage>>>;
export type CreatorBilling = (meter: CreatorMeter, usages: Report | null, check: boolean) => Promise<void>;

// Uses the existing backend URL and creator shared secret. No browser credentials
// or client-selected callback addresses cross this service boundary.
export function createCreatorBilling(options: { backendUrl?: string; secret?: string }): CreatorBilling {
  const backend = options.backendUrl ? new URL(options.backendUrl) : undefined;
  if (
    backend &&
    (backend.username ||
      backend.password ||
      (backend.protocol !== 'https:' &&
        !(backend.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(backend.hostname))))
  )
    throw new Error('Creator billing requires HTTPS or loopback HTTP');
  return async (meter, usages, check) => {
    if (!backend || !options.secret || options.secret.length < 32 || !usages)
      throw new Error('Creator billing service is not configured');
    const path = '/api/v1/internal/creator/billing';
    const body = JSON.stringify({
      userId: meter.userId,
      projectId: meter.projectId,
      conversationId: meter.conversationId,
      operationId: meter.operationId,
      check,
      usages,
    });
    let lastError: unknown;
    for (let attempt = 0; attempt < 3; attempt++) {
      const stamp = String(Math.floor(Date.now() / 1000));
      const digest = createHash('sha256').update(body).digest('hex');
      const signature = createHmac('sha256', options.secret)
        .update(`altflow-creator-billing-v1\n${stamp}\nPOST\n${path}\n${digest}`)
        .digest('hex');
      try {
        const response = await fetch(new URL(path, backend), {
          method: 'POST',
          redirect: 'error',
          headers: {
            'content-type': 'application/json',
            'x-creator-timestamp': stamp,
            'x-creator-signature': signature,
          },
          body,
          signal: AbortSignal.timeout(10_000),
        });
        if (!response.ok) throw new Error(`Creator billing service returned ${response.status}`);
        const result: unknown = await response.json();
        if (!result || typeof result !== 'object' || !('allowed' in result) || typeof result.allowed !== 'boolean')
          throw new Error('Invalid creator billing response');
        if (check && !result.allowed) {
          const error = new Error('余额不足，任务已暂停。充值后可从已有进度继续。');
          error.name = 'CreatorInsufficientCreditsError';
          throw error;
        }
        return;
      } catch (error) {
        if (error instanceof Error && error.name === 'CreatorInsufficientCreditsError') throw error;
        lastError = error;
      }
      if (attempt < 2) await delay(250 * (attempt + 1));
    }
    throw new Error('Creator billing service unavailable', { cause: lastError });
  };
}
