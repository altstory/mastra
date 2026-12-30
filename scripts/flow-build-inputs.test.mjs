import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const script = join(root, 'scripts/flow-build-inputs.mjs');
test('实际交付输入决定构建指纹，无关文件不重建，真实改动不漏算', () => {
  const work = mkdtempSync(join(tmpdir(), 'flow-input-test-'));
  const repo = join(work, 'repo');
  mkdirSync(repo);
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  const put = (path, text) => {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), text);
  };
  const json = (path, value) => put(path, JSON.stringify(value));
  try {
    git('init', '-q');
    json('package.json', { name: 'fixture', private: true, packageManager: 'pnpm@11.21.0' });
    put('pnpm-workspace.yaml', 'packages:\n  - apps/*\n  - packages/*\n');
    put(
      'pnpm-lock.yaml',
      "lockfileVersion: '9.0'\nsettings:\n  autoInstallPeers: true\n  excludeLinksFromLockfile: false\nimporters:\n  .: {}\n  apps/altflow:\n    dependencies:\n      '@mastra/core':\n        specifier: workspace:*\n        version: link:../../packages/core\n  packages/core: {}\n  packages/create-mastra: {}\n",
    );
    json('turbo.json', { tasks: { build: { dependsOn: ['^build'] } } });
    const manifest = {
      name: '@internal/altflow',
      scripts: { build: 'node build.mjs', test: 'vitest' },
      dependencies: { '@mastra/core': 'workspace:*' },
    };
    json('apps/altflow/package.json', manifest);
    json('packages/core/package.json', {
      name: '@mastra/core',
      version: '1.0.0',
      scripts: { build: 'node build.mjs' },
      files: ['dist', 'skills'],
    });
    json('packages/create-mastra/package.json', { name: 'create-mastra', version: '1.0.0' });
    for (const path of [
      'packages/core/src/index.ts',
      'packages/core/src/new.test.ts',
      'packages/core/src/test-utils/llm-mock.ts',
      'packages/core/skills/demo/SKILL.md',
      'packages/core/CHANGELOG.md',
      'packages/core/oxlint.config.ts',
      'packages/create-mastra/src/index.ts',
      'apps/altflow/README.md',
      'apps/altflow/docs/guide.md',
      'apps/altflow/src/prompts/指令.md',
      'apps/altflow/skills/demo/SKILL.md',
      'apps/altflow/knowledge/library/manifest.json',
      'apps/altflow/src/mastra/embedding.ts',
      'scripts/altflow-agent-entrypoint.sh',
      'LICENSE.md',
      'tsconfig.json',
      'packages/_vendored/oidc-stub.ts',
      'migrations/002_trace_archive.sql',
    ])
      put(path, 'initial\n');
    for (const name of [
      'commonjs-tsc-fixer.js',
      'check-studio-i18n.mjs',
      'generate-package-docs.ts',
      'package-docs-source-map.ts',
    ])
      put('scripts/' + name, 'initial\n');
    for (const name of [
      'build-deps.mjs',
      'build-flow-runtime.mjs',
      'agent-build.test.mjs',
      'prepare-references.mjs',
      'import-library.mjs',
      'publish-creator-skills.mjs',
    ])
      put('apps/altflow/scripts/' + name, 'export {};\n');
    put('apps/altflow/scripts/publish-content.mjs', "import '../src/mastra/embedding.ts';\n");
    for (const path of [
      '.dockerignore',
      'Dockerfile.flow',
      'scripts/flow-build-inputs.mjs',
      'scripts/flow-deps-manifest.mjs',
    ]) {
      mkdirSync(dirname(join(repo, path)), { recursive: true });
      cpSync(join(root, path), join(repo, path));
    }
    git('add', '.');
    const base = git('write-tree');
    let counter = 0;
    const calculate = () => {
      const out = join(work, 'inputs-' + counter++);
      const result = execFileSync(process.execPath, [script, git('write-tree'), out], { cwd: repo, encoding: 'utf8' });
      return {
        keys: Object.fromEntries(
          result
            .trim()
            .split('\n')
            .map(x => x.split('=')),
        ),
        out,
      };
    };
    const original = calculate();
    assert.ok(existsSync(join(original.out, 'runtime/apps/altflow/docs/guide.md')));
    assert.ok(!existsSync(join(original.out, 'deps/full/packages/create-mastra')));
    assert.ok(!existsSync(join(original.out, 'deps/full/packages/core/src/new.test.ts')));
    assert.ok(existsSync(join(original.out, 'deps/full/packages/core/src/test-utils/llm-mock.ts')));
    const check = (path, expected, text = 'changed\n') => {
      git('read-tree', '--reset', '-u', base);
      if (path.startsWith('-')) {
        rmSync(join(repo, path.slice(1)));
        git('add', '-u');
      } else {
        put(path, text);
        git('add', '--', path);
      }
      const changed = calculate().keys;
      const flags = [
        ['deps_key', 'D'],
        ['runtime_key', 'R'],
        ['content_key', 'C'],
        ['publisher_key', 'P'],
      ]
        .filter(([key]) => changed[key] !== original.keys[key])
        .map(([, flag]) => flag)
        .join('');
      assert.equal(flags, expected, path);
    };
    for (const path of [
      '.claude/commands/commit.md',
      '.agents/skills/custom/SKILL.md',
      '.prettierrc',
      '.coderabbit.yaml',
      '.dev/tool.json',
      'scripts/affected-tests.mjs',
      'scripts/build-altflow-agent-deps.ps1',
      'Dockerfile',
      'Dockerfile.dependencies',
      'packages/create-mastra/src/index.ts',
      'packages/core/src/new.test.ts',
      '-packages/core/src/new.test.ts',
      'packages/core/CHANGELOG.md',
      'packages/core/oxlint.config.ts',
    ])
      check(path, '');
    for (const path of [
      'packages/core/src/index.ts',
      '-packages/core/src/index.ts',
      'packages/core/src/test-utils/llm-mock.ts',
      'packages/core/skills/demo/SKILL.md',
      'scripts/commonjs-tsc-fixer.js',
      'migrations/002_trace_archive.sql',
      'apps/altflow/scripts/build-deps.mjs',
    ])
      check(path, 'DRP');
    for (const path of [
      'apps/altflow/README.md',
      'apps/altflow/docs/guide.md',
      'apps/altflow/src/prompts/指令.md',
      'scripts/altflow-agent-entrypoint.sh',
    ])
      check(path, 'R');
    check('apps/altflow/src/mastra/embedding.ts', 'RP');
    check('apps/altflow/skills/demo/SKILL.md', 'C');
    check('apps/altflow/knowledge/library/manifest.json', 'C');
    check(
      'apps/altflow/package.json',
      'R',
      JSON.stringify({ ...manifest, scripts: { ...manifest.scripts, 'test:shadow': 'node --test' } }, null, 4),
    );
    check('apps/altflow/package.json', 'DRP', JSON.stringify({ ...manifest, scripts: { build: 'node changed.mjs' } }));
    check(
      'packages/core/package.json',
      'DRP',
      JSON.stringify({
        name: '@mastra/core',
        version: '1.0.1',
        scripts: { build: 'node build.mjs' },
        files: ['dist', 'skills'],
      }),
    );
    check(
      'pnpm-lock.yaml',
      'DRP',
      readFileSync(join(repo, 'pnpm-lock.yaml'), 'utf8').replace('autoInstallPeers: true', 'autoInstallPeers: false'),
    );
    check('.dockerignore', '', readFileSync(join(root, '.dockerignore'), 'utf8') + '\n# no input changes\n');
    check('apps/altflow/.env.test', '');
    check('apps/altflow/node_modules/ignored.txt', '');
    assert.throws(
      () => execFileSync(process.execPath, [script, base, original.out], { cwd: repo, stdio: 'pipe' }),
      /Command failed/,
    );
    assert.ok(existsSync(join(original.out, 'runtime/apps/altflow/docs/guide.md')));
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
