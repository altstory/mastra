import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { contentVersion, publishContent, syncContent } from '../src/mastra/content-sync.ts';

const appNodeModules = fileURLToPath(new URL('../node_modules', import.meta.url));

function memoryObjects() {
  const store = new Map();
  return {
    store,
    get: async key => store.get(key),
    put: async (key, data, overwrite) => {
      if (overwrite || !store.has(key)) store.set(key, data);
    },
    list: async function* () {},
    delete: async key => void store.delete(key),
  };
}

async function fixture() {
  const base = await mkdtemp(join(tmpdir(), 'content-sync-test-'));
  const source = join(base, 'source');
  await mkdir(join(source, 'skills/demo'), { recursive: true });
  await mkdir(join(source, 'knowledge/library'), { recursive: true });
  await writeFile(join(source, 'skills/demo/SKILL.md'), 'v1');
  await writeFile(join(source, 'knowledge/library/manifest.json'), '[]');
  const app = join(base, 'app');
  await mkdir(join(app, 'scripts'), { recursive: true });
  await symlink(appNodeModules, join(app, 'node_modules'));
  const record =
    "import { appendFileSync, readFileSync } from 'node:fs';import { resolve } from 'node:path';appendFileSync(resolve(process.env.ALTFLOW_RUNTIME_ROOT, 'calls.log'), process.env.ALTFLOW_CONTENT_DIR && readFileSync(resolve(process.env.ALTFLOW_CONTENT_DIR, 'skills/demo/SKILL.md'), 'utf8') + '\\n');";
  await writeFile(join(app, 'scripts/import-library.mjs'), record);
  await writeFile(join(app, 'scripts/publish-creator-skills.mjs'), record);
  const runtime = join(base, 'runtime');
  await mkdir(runtime);
  return { source, app, runtime };
}

test('publishes once per content version and syncs only on change', async () => {
  const { source, app, runtime } = await fixture();
  const objects = memoryObjects();
  const first = await publishContent({ root: source, prefix: 'p', objects });
  assert.equal(first.version, await contentVersion(source));
  assert.equal(
    (await syncContent({ prefix: 'p', objects, appRoot: app, runtimeRoot: runtime }))?.version,
    first.version,
  );
  assert.equal((await readFile(join(runtime, 'calls.log'), 'utf8')).trim().split('\n').length, 2);
  assert.equal(await syncContent({ prefix: 'p', objects, appRoot: app, runtimeRoot: runtime }), undefined);

  await writeFile(join(source, 'skills/demo/SKILL.md'), 'v2');
  const second = await publishContent({ root: source, prefix: 'p', objects });
  assert.notEqual(second.version, first.version);
  assert.equal(
    (await syncContent({ prefix: 'p', objects, appRoot: app, runtimeRoot: runtime }))?.version,
    second.version,
  );
  assert.match(await readFile(join(runtime, 'calls.log'), 'utf8'), /v2/);
});

test('does nothing without a pointer and rejects a corrupt bundle', async () => {
  const { source, app, runtime } = await fixture();
  const objects = memoryObjects();
  assert.equal(await syncContent({ prefix: 'p', objects, appRoot: app, runtimeRoot: runtime }), undefined);
  const pointer = await publishContent({ root: source, prefix: 'p', objects });
  objects.store.set(pointer.key, Buffer.from('broken'));
  await assert.rejects(syncContent({ prefix: 'p', objects, appRoot: app, runtimeRoot: runtime }), /corrupt/);
  await assert.rejects(readFile(resolve(runtime, 'data/content-version')));
});
