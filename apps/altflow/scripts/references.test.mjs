import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { Knowledge } from '@mastra/core/knowledge';
import { Workspace, createSkillTools } from '@mastra/core/workspace';
import { LibSQLStore } from '@mastra/libsql';
import { resolvePublishedSkills } from '../src/mastra/services/shared-skills.ts';

const appRoot = fileURLToPath(new URL('..', import.meta.url));

test('fresh runtime can load every enabled skill and read and search its bundled references after preparation', async t => {
  const root = await mkdtemp(join(tmpdir(), 'altflow-references-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const database = join(root, 'src/mastra/public/preview.db');
  await mkdir(join(root, 'src/mastra/public'), { recursive: true });
  const initial = new LibSQLStore({ id: 'empty-references', url: `file:${database}` });
  await initial.init();
  await initial.close();
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    res.setHeader('content-type', 'application/json');
    res.end(
      JSON.stringify({
        data: body.input.map((_, index) => ({ index, embedding: [1, ...Array(1023).fill(0)] })),
        usage: { prompt_tokens: 1, total_tokens: 1 },
      }),
    );
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(
    () =>
      new Promise(resolve => {
        server.closeAllConnections();
        server.close(resolve);
      }),
  );
  const env = {
    ...process.env,
    ALTFLOW_RUNTIME_ROOT: root,
    ALTFLOW_MODELHUB_API_KEY: 'reference-test',
    ALTFLOW_MODELHUB_BASE_URL: `http://127.0.0.1:${server.address().port}/v1`,
  };
  const run = script =>
    new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ['--import', 'tsx', `scripts/${script}`], { cwd: appRoot, env });
      let stdout = '',
        stderr = '';
      child.stdout.on('data', chunk => {
        stdout += chunk;
      });
      child.stderr.on('data', chunk => {
        stderr += chunk;
      });
      child.once('error', reject);
      child.once('exit', code => resolve({ code, stdout, stderr }));
    });
  const manifest = JSON.parse(await readFile(join(appRoot, 'knowledge/library/manifest.json'), 'utf8'));
  const before = await run('audit-references.mjs');
  assert.equal(before.code, 1, before.stderr);
  assert.equal(JSON.parse(before.stdout).missingPages.length, manifest.length);
  assert.ok(JSON.parse(before.stdout).missingSkills.includes('interactive-script-writing'));

  for (let attempt = 0; attempt < 2; attempt++) {
    const prepared = await run('prepare-references.mjs');
    assert.equal(prepared.code, 0, prepared.stderr);
    assert.doesNotMatch(prepared.stderr, /embedding.*failed/i);
    const audit = await run('audit-references.mjs');
    assert.equal(audit.code, 0, audit.stdout + audit.stderr);
    assert.equal(JSON.parse(audit.stdout).availablePages, manifest.length);
  }
  const storage = new LibSQLStore({ id: 'loaded-references', url: `file:${database}` });
  t.after(() => storage.close());
  const workspace = new Workspace({ skills: ['.'], skillSource: await resolvePublishedSkills(storage) });
  await workspace.init();
  const skills = await workspace.skills.list();
  assert.equal(skills.length, 12);
  assert.ok(!skills.some(skill => skill.name === 'quality-assurance'));
  const skillTool = createSkillTools(workspace.skills).skill;
  const knowledge = new Knowledge({
    storage,
    tools: { read: true },
    scopes: { 'library:$libraryId': { access: [{ principal: 'self', role: 'viewer' }] } },
  });
  const tools = knowledge.createTools({ principals: ['library:creator'] });
  for (const entry of skills) {
    const skill = await workspace.skills.get(entry.name);
    const loaded = await skillTool.execute({ name: skill.name });
    assert.equal(typeof loaded, 'string');
    assert.ok(loaded.includes(skill.instructions));
    const record = await (await storage.getStore('skills')).getById(skill.name);
    const [version] = await (await storage.getStore('skills')).getVersions([record.activeVersionId]);
    assert.equal(version.versionNumber, 1, 'restarting must not publish duplicate versions');
    for (const entry of manifest.filter(entry => skill.instructions.includes(`「${entry.name}」`))) {
      const read = await tools.knowledge_read.execute({ page: entry.name });
      assert.equal(read.page.name, entry.name);
      assert.ok((read.page.body ?? read.page.lines ?? '').length > 50, entry.name);
    }
  }
  for (const query of ['人物 动机', '分支 选择', '对白 潜台词', '受众 需求']) {
    const found = await tools.knowledge_search.execute({ query, scope: ['library:creator'] });
    assert.ok(
      found.results.some(hit => hit.page.snippet),
      query,
    );
    const hit = found.results.find(hit => hit.page.snippet);
    const read = await tools.knowledge_read.execute({ page: hit.page.ref });
    assert.equal(read.page.name, hit.page.name);
  }
});
