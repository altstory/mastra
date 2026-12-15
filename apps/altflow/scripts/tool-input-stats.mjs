import { createInterface } from 'node:readline';

const rows = new Map();
const recoveries = new Map();
const seen = new Set();
const rate = (n, d) => (d ? Number(((100 * n) / d).toFixed(2)) : null);
function rowOf(model, mode, tool) {
  const key = JSON.stringify([model, mode, tool]);
  if (!rows.has(key))
    rows.set(key, {
      model,
      mode,
      tool,
      attempts: 0,
      rawJson: 0,
      valid: 0,
      repaired: 0,
      truncated: 0,
      invalidJson: 0,
      invalidSchema: 0,
      other: 0,
    });
  return rows.get(key);
}
for await (const line of createInterface({ input: process.stdin })) {
  const match = /\[altflow (tool-input|modelhub|tool-recovery)\] (\{.*\})/.exec(line);
  if (!match) continue;
  let event;
  try {
    event = JSON.parse(match[2]);
  } catch {
    continue;
  }
  if (!event || typeof event !== 'object') continue;
  const { modelId, mode, tool, operationId, toolCallId } = event;
  if (match[1] === 'tool-recovery') {
    const key = JSON.stringify([event.runId, tool, event.calls?.[0] ?? event.call]);
    if (!recoveries.has(key) || recoveries.get(key).status === 'retrying')
      recoveries.set(key, { tool, status: event.status });
    continue;
  }
  if (!modelId || !mode) continue;
  if (match[1] === 'modelhub') {
    for (const dropped of event.discardedTools ?? []) {
      const row = rowOf(modelId, mode, dropped.name);
      row.attempts++;
      row.truncated++;
    }
    continue;
  }
  if (operationId && toolCallId) {
    const key = JSON.stringify([operationId, tool, toolCallId]);
    if (seen.has(key)) continue;
    seen.add(key);
  }
  const row = rowOf(modelId, mode, tool);
  row.attempts++;
  if (event.rawJson) row.rawJson++;
  if (event.outcome === 'valid') {
    row.valid++;
    if (event.repaired) row.repaired++;
  } else if (event.outcome === 'invalid-json') row.invalidJson++;
  else if (event.outcome === 'invalid-schema') row.invalidSchema++;
  else row.other++;
}
const retries = new Map();
for (const { tool, status } of recoveries.values()) {
  if (!retries.has(tool)) retries.set(tool, { tool, total: 0, recovered: 0, exhausted: 0, unresolved: 0 });
  const row = retries.get(tool);
  row.total++;
  row[status === 'recovered' || status === 'exhausted' ? status : 'unresolved']++;
}
console.log(
  JSON.stringify(
    {
      attempts: [...rows.values()].map(row => ({
        ...row,
        rawJsonPct: rate(row.rawJson, row.attempts),
        schemaBeforeRepairPct: rate(row.valid - row.repaired, row.attempts),
        schemaAfterRepairPct: rate(row.valid, row.attempts),
      })),
      retries: [...retries.values()].map(row => ({ ...row, recoveryPct: rate(row.recovered, row.total) })),
    },
    null,
    2,
  ),
);
