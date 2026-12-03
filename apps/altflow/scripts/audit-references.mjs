import { access, readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LibSQLStore } from '@mastra/libsql';
import { resolvePublishedSkills } from '../src/mastra/services/shared-skills.ts';
import './environment.mjs';

const appRoot = fileURLToPath(new URL('..', import.meta.url));
const runtimeRoot = resolve(process.env.ALTFLOW_RUNTIME_ROOT ?? process.env.MASTRA_PREVIEW_ROOT ?? appRoot);
const database = resolve(runtimeRoot, 'src/mastra/public/preview.db');
await access(database);
const storage = new LibSQLStore({ id: 'reference-audit', url: `file:${database}` });
try {
  const manifest = JSON.parse(await readFile(resolve(appRoot, 'knowledge/library/manifest.json'), 'utf8'));
  const store = await storage.getStore('knowledge');
  const [scope] = await store.getScopesByAddress(['library:creator']);
  const missingPages = [];
  const changedPages = [];
  for (const entry of manifest) {
    const page = scope && (await store.getPageByPath({ scopeId: scope.id, path: entry.path.split('/'), read: 'all' }));
    if (!page) missingPages.push(entry.path);
    else if (page.body !== (await readFile(resolve(appRoot, 'knowledge/library', `${entry.file}.md`), 'utf8'))) {
      changedPages.push(entry.path);
    }
  }
  const skills = await storage.getStore('skills');
  const source = await resolvePublishedSkills(storage);
  const available = (await source.readdir('.')).map(entry => entry.name);
  const missingSkills = [];
  const changedSkills = [];
  const bundled = [];
  for (const entry of await readdir(resolve(appRoot, 'skills'), { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === 'quality-assurance') continue;
    bundled.push(entry.name);
    const record = await skills.getById(entry.name);
    if (!available.includes(entry.name) || !record?.activeVersionId) {
      missingSkills.push(entry.name);
      continue;
    }
    const published = await source.readFile(`${entry.name}/SKILL.md`);
    const expected = await readFile(resolve(appRoot, 'skills', entry.name, 'SKILL.md'), 'utf8');
    if (Buffer.from(published).toString('utf8') !== expected) changedSkills.push(entry.name);
  }
  const report = {
    expectedPages: manifest.length,
    availablePages: manifest.length - missingPages.length,
    expectedSkills: bundled.length,
    availableSkills: available,
    missingPages,
    missingSkills,
    changedPages,
    changedSkills,
  };
  console.log(JSON.stringify(report, null, 2));
  if (missingPages.length || missingSkills.length || changedPages.length || changedSkills.length) process.exitCode = 1;
} finally {
  await storage.close();
}
