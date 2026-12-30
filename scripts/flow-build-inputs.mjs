import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, matchesGlob, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dependencyManifest } from './flow-deps-manifest.mjs';

const additional = [
  'LICENSE.md',
  'packages/_vendored/oidc-stub.ts',
  'migrations/002_trace_archive.sql',
  'scripts/commonjs-tsc-fixer.js',
  'scripts/check-studio-i18n.mjs',
  'scripts/generate-package-docs.ts',
  'scripts/package-docs-source-map.ts',
];
const appBuild = ['scripts/build-deps.mjs', 'scripts/build-flow-runtime.mjs', 'scripts/agent-build.test.mjs'];

function files(root, prefix = '') {
  return readdirSync(join(root, prefix))
    .sort()
    .flatMap(name => {
      const path = prefix ? prefix + '/' + name : name;
      return lstatSync(join(root, path)).isDirectory() ? files(root, path) : [path];
    });
}
function hashTree(root) {
  const hash = createHash('sha256');
  for (const path of files(root)) {
    const full = join(root, path),
      stat = lstatSync(full);
    const bytes = stat.isSymbolicLink() ? Buffer.from(readlinkSync(full)) : readFileSync(full);
    hash.update(JSON.stringify([path, stat.isSymbolicLink() ? 'link' : stat.mode & 0o111, bytes.length]) + '\n');
    hash.update(bytes);
  }
  return hash.digest('hex');
}
function copy(source, destination) {
  mkdirSync(dirname(destination), { recursive: true });
  cpSync(source, destination, { recursive: true, dereference: false, verbatimSymlinks: true });
}
function ignored(path, rules) {
  let excluded = false;
  const parts = path.split('/');
  const ancestors = parts.map((_, i) => parts.slice(0, i + 1).join('/'));
  for (let rule of rules) {
    const include = rule.startsWith('!');
    rule = (include ? rule.slice(1) : rule).replace(/^\/+|\/+$/g, '');
    if (ancestors.some(parent => matchesGlob(parent, rule))) excluded = !include;
  }
  return excluded;
}

export function prepareInputs(commit, output) {
  const work = mkdtempSync(join(tmpdir(), 'altflow-inputs-'));
  output = resolve(output);
  let created = false;
  try {
    if (existsSync(output)) throw new Error('构建输入目录已存在，拒绝覆盖');
    const source = join(work, 'source');
    mkdirSync(source);
    if (process.env.ALTFLOW_BUILD_SOURCE) copy(resolve(process.env.ALTFLOW_BUILD_SOURCE), source);
    else {
      execFileSync('git', ['archive', '--format=tar', '-o', join(work, 'source.tar'), commit]);
      execFileSync('tar', ['-xf', join(work, 'source.tar'), '-C', source]);
    }
    const rules = readFileSync(join(source, '.dockerignore'), 'utf8')
      .split(/\r?\n/)
      .map(x => x.trim())
      .filter(x => x && !x.startsWith('#'));
    for (const path of files(source)) if (ignored(path, rules)) rmSync(join(source, path));
    const turbo = process.env.ALTFLOW_TURBO_BIN;
    if (turbo && execFileSync(turbo, ['--version'], { encoding: 'utf8' }).trim() !== '2.11.10')
      throw new Error('构建指纹要求 Turbo 2.11.10，拒绝使用其他版本裁剪');
    const args = ['prune', '@internal/altflow', '--docker', '--out-dir', join(work, 'pruned')];
    execFileSync(turbo || 'npx', turbo ? args : ['--yes', 'turbo@2.11.10', ...args], {
      cwd: source,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const deps = join(output, 'deps');
    mkdirSync(deps, { recursive: true });
    created = true;
    for (const dir of ['json', 'full']) copy(join(work, 'pruned', dir), join(deps, dir));
    const runtime = join(output, 'runtime');
    copy(join(source, 'apps/altflow'), join(runtime, 'apps/altflow'));
    for (const path of ['skills', 'knowledge/library']) {
      copy(join(source, 'apps/altflow', path), join(output, 'content/apps/altflow', path));
      rmSync(join(runtime, 'apps/altflow', path), { recursive: true });
    }
    copy(join(source, 'scripts/altflow-agent-entrypoint.sh'), join(runtime, 'scripts/altflow-agent-entrypoint.sh'));
    for (const dir of ['json', 'full']) {
      for (const path of files(join(deps, dir))) {
        const full = join(deps, dir, path);
        if (path.endsWith('/package.json') || path === 'package.json')
          writeFileSync(full, dependencyManifest(JSON.parse(readFileSync(full, 'utf8'))));
      }
    }
    rmSync(join(deps, 'full/apps/altflow'), { recursive: true });
    copy(join(deps, 'json/apps/altflow/package.json'), join(deps, 'full/apps/altflow/package.json'));
    for (const path of appBuild) copy(join(source, 'apps/altflow', path), join(deps, 'full/apps/altflow', path));
    for (const path of files(join(deps, 'full'))) {
      if (path === 'apps/altflow/scripts/agent-build.test.mjs') continue;
      if (
        /(^|\/)(?:AGENTS\.md|CHANGELOG\.md|oxlint\.config\.[cm]?[jt]s|lint-staged\.config\.[cm]?[jt]s|vitest\.config\.[cm]?[jt]s)$/.test(
          path,
        ) ||
        /\.(?:test|spec)(?:-d)?\.[cm]?[jt]sx?$/.test(path)
      )
        rmSync(join(deps, 'full', path));
    }
    for (const path of ['packages/playground', 'packages/playground-ui', 'mastracode/factory-ui']) {
      const directory = join(deps, 'full', path);
      if (!existsSync(directory)) continue;
      for (const file of files(directory))
        if (!['package.json', 'turbo.json'].includes(file)) rmSync(join(directory, file));
    }
    for (const path of [...additional, ...readdirSync(source).filter(x => /^tsconfig.*\.json$/.test(x))])
      copy(join(source, path), join(deps, 'extra', path));
    copy(join(source, 'Dockerfile.flow'), join(deps, 'recipe/Dockerfile.flow'));
    for (const name of ['flow-build-inputs.mjs', 'flow-deps-manifest.mjs'])
      copy(join(source, 'scripts', name), join(deps, 'recipe/scripts', name));
    const depsKey = hashTree(deps);
    const runtimeKey = createHash('sha256').update(depsKey).update(hashTree(runtime)).digest('hex');
    const publisher = join(output, 'publisher');
    const app = join(runtime, 'apps/altflow');
    const queue = [
      'scripts/publish-content.mjs',
      'scripts/prepare-references.mjs',
      'scripts/import-library.mjs',
      'scripts/publish-creator-skills.mjs',
    ];
    const visited = new Set();
    while (queue.length) {
      const path = queue.pop();
      if (visited.has(path)) continue;
      visited.add(path);
      const full = resolve(app, path);
      if (!full.startsWith(app + '/')) throw new Error('内容发布依赖超出应用目录');
      copy(full, join(publisher, path));
      for (const match of readFileSync(full, 'utf8').matchAll(/(?:from\s*|import\s*\(?\s*)['"](\.[^'"]+)['"]/g)) {
        const target = resolve(dirname(full), match[1]);
        const candidate = [target, target + '.ts', target + '.mjs', target + '.js', join(target, 'index.ts')].find(
          x => existsSync(x) && lstatSync(x).isFile(),
        );
        if (!candidate) throw new Error('内容发布依赖无法解析，拒绝复用旧指纹');
        queue.push(candidate.slice(app.length + 1));
      }
    }
    return {
      deps_key: depsKey,
      runtime_key: runtimeKey,
      content_key: hashTree(join(output, 'content')),
      publisher_key: createHash('sha256').update(depsKey).update(hashTree(publisher)).digest('hex'),
    };
  } catch (error) {
    if (created) rmSync(output, { recursive: true, force: true });
    throw error;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const keys = prepareInputs(process.argv[2], process.argv[3]);
  for (const [name, value] of Object.entries(keys)) console.log(name + '=' + value);
}
