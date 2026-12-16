import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = fileURLToPath(new URL('../../../', import.meta.url));
function buildPlan(runtime) {
  return JSON.parse(
    execFileSync(process.execPath, ['apps/altflow/scripts/build-deps.mjs', '--dry-run'], {
      cwd: root,
      env: { ...process.env, ALTFLOW_AGENT_RUNTIME_BUILD: runtime ? '1' : '0' },
      encoding: 'utf8',
      maxBuffer: 8 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    }),
  ).tasks;
}

test('Agent image builds service dependencies and its packager without any Studio or Factory UI tasks', () => {
  const tasks = buildPlan(true);
  const ids = tasks.map(task => task.taskId);
  for (const required of [
    '@mastra/core#build:lib',
    '@mastra/server#build:lib',
    '@mastra/hono#build',
    'mastra#build:agent',
  ]) {
    assert.ok(ids.includes(required), `Missing service build task: ${required}`);
  }
  assert.deepEqual(
    ids.filter(id => /playground|factory|mcp-apps-components|@mastra\/react#|#typecheck/.test(id)),
    [],
    'Agent builds must not pull UI or SDK typechecking back through transitive dependencies',
  );
  assert.ok(!ids.includes('mastra#build:lib'));
  assert.ok(!ids.includes('mastra#build'));
  const packager = tasks.find(task => task.taskId === 'mastra#build:agent');
  assert.notEqual(packager.command, '<NONEXISTENT>');
  assert.ok(packager.outputs.includes('dist-agent/**'));
});

test('Studio development retains the full CLI and UI builds', () => {
  const ids = buildPlan(false).map(task => task.taskId);
  for (const required of ['mastra#build:lib', '@internal/playground#build', '@internal/factory-ui#build']) {
    assert.ok(ids.includes(required), `Missing Studio build task: ${required}`);
  }
  assert.ok(!ids.includes('mastra#build:agent'));
});

test('Hono adapter tests retain their test suite without the removed MCP UI package', () => {
  const plan = JSON.parse(
    execFileSync(
      process.env.ALTFLOW_TURBO_BIN ?? 'pnpm',
      [...(process.env.ALTFLOW_TURBO_BIN ? [] : ['dlx', 'turbo@2.11.10']), '@mastra/hono#test', '--dry=json'],
      {
        cwd: root,
        env: { ...process.env, ALTFLOW_AGENT_RUNTIME_BUILD: '0' },
        encoding: 'utf8',
        maxBuffer: 8 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    ),
  );
  const ids = plan.tasks.map(task => task.taskId);
  for (const required of ['@mastra/hono#test', '@mastra/hono#build', '@mastra/server-adapters-test-suite#build']) {
    assert.ok(ids.includes(required), `Missing adapter test dependency: ${required}`);
  }
  assert.ok(!ids.some(id => id.startsWith('@mastra/mcp-apps-components#')));
});
