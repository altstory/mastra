import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

// Reads trace span rows (JSONL) on stdin. Only eventType='end' tool spans count;
// start events are double-written in the DuckDB store.
const rate = (n, d) => (d ? Number(((100 * n) / d).toFixed(2)) : null);
// DuckDB exports TIMESTAMP as 'YYYY-MM-DD HH:MM:SS[.fff]' (UTC, no zone); read it as UTC.
const parseTime = value =>
  typeof value === 'number'
    ? value
    : Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(String(value)) ? String(value) : String(value).replace(' ', 'T') + 'Z');
const toolName = /^tool: '([^']+)'$/;

export function summarize(rows) {
  const threads = new Map();
  for (const row of rows) {
    if (!row || row.eventType !== 'end' || !row.threadId) continue;
    const tool = toolName.exec(String(row.name ?? ''))?.[1];
    if (!tool) continue;
    const time = parseTime(row.timestamp);
    if (!Number.isFinite(time)) continue;
    if (!threads.has(row.threadId)) threads.set(row.threadId, { deliveries: [], reads: [], searches: [] });
    const entry = threads.get(row.threadId);
    const key = `${row.traceId}|${row.spanId ?? row.name}|${time}`;
    entry.seen ??= new Set();
    if (entry.seen.has(key)) continue;
    entry.seen.add(key);
    if (tool === 'deliver_interactive_script') entry.deliveries.push(time);
    else if (tool === 'knowledge_read') entry.reads.push(time);
    else if (tool === 'knowledge_search') entry.searches.push(time);
  }
  const days = new Map();
  const bucket = day => {
    if (!days.has(day)) days.set(day, { day, threads: 0, readBefore: 0, reads: 0, searches: 0 });
    return days.get(day);
  };
  for (const entry of threads.values()) {
    if (!entry.deliveries.length) continue;
    const first = Math.min(...entry.deliveries);
    const reads = entry.reads.filter(time => time < first).length;
    const searches = entry.searches.filter(time => time < first).length;
    for (const row of [bucket(new Date(first).toISOString().slice(0, 10)), bucket('all')]) {
      row.threads++;
      row.reads += reads;
      row.searches += searches;
      if (reads + searches > 0) row.readBefore++;
    }
  }
  return [...days.values()]
    .sort((a, b) => (a.day === 'all') - (b.day === 'all') || a.day.localeCompare(b.day))
    .map(row => ({
      day: row.day,
      deliveringThreads: row.threads,
      threadsReadingBeforeDelivery: row.readBefore,
      readRatePct: rate(row.readBefore, row.threads),
      knowledgeReadsPerThread: row.threads ? Number((row.reads / row.threads).toFixed(2)) : null,
      knowledgeSearchesPerThread: row.threads ? Number((row.searches / row.threads).toFixed(2)) : null,
    }));
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const rows = [];
  for await (const line of createInterface({ input: process.stdin })) {
    try {
      rows.push(JSON.parse(line));
    } catch {}
  }
  console.log(JSON.stringify({ days: summarize(rows) }, null, 2));
}
