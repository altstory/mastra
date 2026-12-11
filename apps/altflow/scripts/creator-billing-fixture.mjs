import { createServer } from 'node:http';
import { createHash, createHmac } from 'node:crypto';
import assert from 'node:assert/strict';
import { createCreatorBilling } from '../src/mastra/creator-billing.ts';

// Real service boundary, with the provider's balance decision at the wire edge.
export async function creatorBillingFixture(t) {
  const secret = 'fixture-creator-billing-secret-at-least-32';
  const state = { allowed: true, unavailable: false, requests: [], seen: new Map(), beforeCheck: undefined };
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString();
    const digest = createHash('sha256').update(body).digest('hex');
    const signature = createHmac('sha256', secret)
      .update(
        `altflow-creator-billing-v1\n${req.headers['x-creator-timestamp']}\nPOST\n/api/v1/internal/creator/billing\n${digest}`,
      )
      .digest('hex');
    assert.equal(req.headers['x-creator-signature'], signature);
    const input = JSON.parse(body);
    state.requests.push(input);
    if (!state.unavailable)
      for (const usage of input.usages) state.seen.set(input.operationId + ':' + usage.logicalCallId, usage);
    if (input.check) await state.beforeCheck?.();
    res.writeHead(state.unavailable ? 503 : 200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ allowed: state.allowed }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  return { state, billing: createCreatorBilling({ backendUrl: `http://127.0.0.1:${server.address().port}`, secret }) };
}
