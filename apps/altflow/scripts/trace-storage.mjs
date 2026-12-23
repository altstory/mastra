import { randomUUID } from 'node:crypto';
import { applicationLogger, withLogJob } from '../src/mastra/application-log.ts';
import { poolFor, traceConfig, ossClient } from '../src/mastra/trace/config.ts';
import { drainDeletions, checkPrefix } from '../src/mastra/trace/database.ts';
import {
  archive,
  collect,
  ensure,
  initialize,
  maintain,
  retire,
  status,
  verify,
  preflight,
  restorePayloads,
} from '../src/mastra/trace/maintenance.ts';
const [command, argument, source] = process.argv.slice(2);
await withLogJob(randomUUID(), async () => {
  const started = performance.now();
  const event = 'trace.maintenance';
  const stage = [
    'preflight',
    'init',
    'ensure',
    'status',
    'deletions',
    'import',
    'archive',
    'verify',
    'restore',
    'release',
    'retire',
    'drop',
    'collect',
  ].includes(command)
    ? command
    : 'unknown';
  let pool;
  try {
    const config = traceConfig();
    if (!config) throw Error('Use an explicit central Trace configuration');
    const { prefix, url } = config;
    pool = poolFor(url, 'maintenance');
    async function run(db) {
      if (command === 'preflight') {
        await checkPrefix(db, prefix);
        return preflight(db);
      }
      if (command === 'init') {
        await initialize(pool, db, prefix, argument ?? '');
        return ensure(pool, db);
      }
      if (command === 'ensure') return ensure(pool, db);
      if (command === 'status') return status(db);
      if (command === 'deletions') {
        const businessUrl = process.env.ALTFLOW_DATABASE_URL || process.env.ALTFLOW_CONTENT_DATABASE_URL;
        if (!businessUrl || new URL(businessUrl).pathname === new URL(url).pathname)
          throw Error('Missing business database');
        const business = poolFor(businessUrl, 'maintenance');
        try {
          return await drainDeletions(db, business);
        } finally {
          await business.end();
        }
      }
      if (command === 'import') {
        const { importLegacy } = await import('../src/mastra/trace/legacy.ts');
        return importLegacy(pool, db, argument, source);
      }
      const { TraceObjects } = await import('../src/mastra/trace/objects.ts');
      const { ossBackupObjects } = await import('../src/mastra/backup/objects.ts');
      const objects = new TraceObjects(ossBackupObjects(ossClient()), prefix);
      if (command === 'archive') return archive(db, objects);
      if (command === 'verify') return verify(db, objects);
      if (argument === '--apply') {
        if (command === 'restore') return restorePayloads(db, objects);
        if (command === 'release') return verify(db, objects, true);
        if (command === 'retire') return retire(db, objects);
        if (command === 'drop') return retire(db, objects, true);
        if (command === 'collect') return collect(db, objects);
      }
      throw Error('Invalid maintenance operation');
    }
    async function probe() {
      const db = await pool.connect();
      try {
        return await run(db);
      } finally {
        db.release();
      }
    }
    const result = command === 'preflight' ? await probe() : await maintain(pool, prefix, run, command === 'init');
    if (result?.conflicts) process.exitCode = 2;
    const data = { event, stage, result, duration_ms: Math.round(performance.now() - started) };
    if (result?.conflicts)
      applicationLogger.error(event, {
        ...data,
        outcome: 'failure',
        error_code: 'TRACE_IMPORT_CONFLICT',
        error_type: 'ImportConflict',
      });
    else applicationLogger.info(event, { ...data, outcome: 'success' });
  } catch (error) {
    applicationLogger.error(event, {
      event,
      stage,
      outcome: 'failure',
      duration_ms: Math.round(performance.now() - started),
      error_code: 'TRACE_MAINTENANCE_FAILED',
      error_type: 'MaintenanceError',
      error,
    });
    process.exitCode = 1;
  } finally {
    await pool?.end();
  }
});
