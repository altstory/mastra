import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { z } from 'zod';
import type { ObjectStorage } from './backup/objects';

const contentDirs = ['skills', 'knowledge/library'] as const;
const pointerSchema = z.object({
  version: z.string().regex(/^[a-f0-9]{64}$/),
  key: z.string().min(1),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
});
export type ContentPointer = z.infer<typeof pointerSchema>;

export const contentPointerKey = (prefix: string) => `${prefix}/current.json`;

async function listFiles(root: string, directory: string): Promise<string[]> {
  const entries = await readdir(resolve(root, directory), { withFileTypes: true, recursive: true }).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  return entries
    .filter(entry => entry.isFile())
    .map(entry => relative(root, join(entry.parentPath, entry.name)).split('\\').join('/'))
    .sort();
}

export async function contentVersion(root: string) {
  const hash = createHash('sha256');
  for (const directory of contentDirs) {
    for (const file of await listFiles(root, directory)) {
      hash
        .update(`${file}\0`)
        .update(await readFile(resolve(root, file)))
        .update('\0');
    }
  }
  return hash.digest('hex');
}

function run(command: string, args: string[], options: { cwd?: string; env?: NodeJS.ProcessEnv } = {}) {
  return new Promise<void>((resolveRun, reject) => {
    const child = spawn(command, args, { ...options, stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', chunk => (stderr = (stderr + chunk).slice(-2000)));
    child.on('error', reject);
    child.on('close', code =>
      code === 0 ? resolveRun() : reject(new Error(`${command} ${args[0] ?? ''} exited ${code}: ${stderr.trim()}`)),
    );
  });
}

export async function publishContent({
  root,
  prefix,
  objects,
}: {
  root: string;
  prefix: string;
  objects: ObjectStorage;
}): Promise<ContentPointer> {
  const version = await contentVersion(root);
  const work = await mkdtemp(join(tmpdir(), 'altflow-content-'));
  try {
    const archive = join(work, 'bundle.tgz');
    await run('tar', ['-czf', archive, '-C', root, ...contentDirs]);
    const data = await readFile(archive);
    const key = `${prefix}/bundles/${version}.tgz`;
    await objects.put(key, data);
    const pointer = { version, key, sha256: createHash('sha256').update(data).digest('hex') };
    await objects.put(contentPointerKey(prefix), Buffer.from(JSON.stringify(pointer)), true);
    return pointer;
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

export async function syncContent({
  prefix,
  objects,
  appRoot,
  runtimeRoot,
}: {
  prefix: string;
  objects: ObjectStorage;
  appRoot: string;
  runtimeRoot: string;
}): Promise<ContentPointer | undefined> {
  const raw = await objects.get(contentPointerKey(prefix));
  if (!raw) return;
  const pointer = pointerSchema.parse(JSON.parse(raw.toString('utf8')));
  const marker = resolve(runtimeRoot, 'data/content-version');
  if ((await readFile(marker, 'utf8').catch(() => '')).trim() === pointer.version) return;
  const data = await objects.get(pointer.key);
  if (!data || createHash('sha256').update(data).digest('hex') !== pointer.sha256) {
    throw new Error(`Content bundle ${pointer.version} is missing or corrupt`);
  }
  const work = await mkdtemp(join(tmpdir(), 'altflow-content-'));
  try {
    const archive = join(work, 'bundle.tgz');
    const extracted = join(work, 'content');
    await mkdir(extracted);
    await writeFile(archive, data);
    await run('tar', ['-xzf', archive, '-C', extracted]);
    if ((await contentVersion(extracted)) !== pointer.version)
      throw new Error('Content bundle does not match its version');
    const env = { ...process.env, ALTFLOW_CONTENT_DIR: extracted, ALTFLOW_RUNTIME_ROOT: runtimeRoot };
    for (const script of ['scripts/import-library.mjs', 'scripts/publish-creator-skills.mjs']) {
      await run(process.execPath, ['--import', 'tsx', script], { cwd: appRoot, env });
    }
    await mkdir(resolve(runtimeRoot, 'data'), { recursive: true });
    await writeFile(marker, pointer.version);
    return pointer;
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

export function startContentSync({
  prefix,
  objects,
  appRoot,
  runtimeRoot,
  intervalMinutes,
  logger,
}: {
  prefix: string;
  objects: ObjectStorage;
  appRoot: string;
  runtimeRoot: string;
  intervalMinutes: number;
  logger: { info(message: string): void; warn(message: string): void };
}) {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const applied = await syncContent({ prefix, objects, appRoot, runtimeRoot });
      if (applied) logger.info(`Creator content updated to ${applied.version.slice(0, 12)}`);
    } catch (error) {
      logger.warn(`Creator content sync failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      running = false;
    }
  };
  void tick();
  const timer = setInterval(tick, intervalMinutes * 60_000);
  timer.unref();
  return () => clearInterval(timer);
}
