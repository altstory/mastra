const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const YAML = require('yaml');

const script = path.join(__dirname, 'prepare-jenkins-agent-dev.cjs');
const turbo = process.env.ALTFLOW_TURBO_BIN ?? 'turbo';

test('自动安装的 peer 经 Jenkins 裁剪后仍通过真实 pnpm 冻结锁文件校验', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jenkins-agent-dev-peer-'));
  const write = (file, value) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), typeof value === 'string' ? value : JSON.stringify(value));
  };
  const pnpm = process.env.ALTFLOW_PNPM_BIN ?? 'pnpm';
  const runPnpm = (cwd, args) =>
    spawnSync(/\.[cm]js$/.test(pnpm) ? process.execPath : pnpm, /\.[cm]js$/.test(pnpm) ? [pnpm, ...args] : args, {
      cwd,
      encoding: 'utf8',
      env: { ...process.env, CI: 'true' },
    });
  const verify = cwd =>
    runPnpm(cwd, [
      'install',
      '--offline',
      '--frozen-lockfile',
      '--lockfile-only',
      '--ignore-scripts',
      '--config.enable-global-virtual-store=false',
    ]);
  try {
    const version = runPnpm(root, ['--version']);
    assert.equal(version.status, 0, version.stderr);
    write('package.json', { name: 'fixture', packageManager: `pnpm@${version.stdout.trim()}`, scripts: {} });
    write('apps/altflow/package.json', { name: '@internal/altflow' });
    const peers = ['backend-peer', 'optional-backend-peer', 'backend-dev-peer'];
    const importers = { '.': {}, 'apps/altflow': {} };
    for (const name of [
      'core',
      'llm-recorder',
      'find-workspaces',
      'ai-sdk-v4',
      'external-types',
      'ai-sdk-v5',
      'ai-v7',
      'ai-v6',
    ]) {
      write(`packages/${name}/package.json`, { name: `@internal/${name}` });
      importers[`packages/${name}`] = {};
    }
    write('packages/external-types/package.json', {
      name: '@internal/external-types',
      peerDependencies: Object.fromEntries(peers.map(name => [name, '^1.0.0'])),
      peerDependenciesMeta: { 'optional-backend-peer': { optional: true } },
      devDependencies: { 'backend-dev-peer': '^1.0.0' },
    });
    importers['packages/external-types'].dependencies = Object.fromEntries(
      peers.slice(0, 2).map(name => [name, { specifier: '1.0.0', version: '1.0.0' }]),
    );
    importers['packages/external-types'].devDependencies = {
      'backend-dev-peer': { specifier: '1.0.0', version: '1.0.0' },
    };
    const overrides = Object.fromEntries(peers.map(name => [name, '1.0.0']));
    write(
      'pnpm-workspace.yaml',
      YAML.stringify({
        packages: ['apps/*', 'packages/*'],
        enableGlobalVirtualStore: false,
        // 仅验证锁文件，不下载虚构包；此夹具不需要发布年龄策略的网络校验。
        minimumReleaseAge: 0,
        overrides,
      }),
    );
    write('turbo.json', { futureFlags: { affectedUsingTaskInputs: true }, tasks: { build: {} } });
    write(
      'pnpm-lock.yaml',
      YAML.stringify({
        lockfileVersion: '9.0',
        settings: { autoInstallPeers: true, excludeLinksFromLockfile: false },
        overrides,
        importers,
        packages: Object.fromEntries(
          peers.map(name => [`${name}@1.0.0`, { resolution: { integrity: 'sha512-Zml4dHVyZQ==' } }]),
        ),
        snapshots: Object.fromEntries(peers.map(name => [`${name}@1.0.0`, {}])),
      }),
    );
    const before = verify(root);
    assert.equal(before.status, 0, before.stdout + before.stderr);
    for (const action of ['prepare', 'prune']) {
      const result = spawnSync(process.execPath, [script, action, root], { encoding: 'utf8' });
      assert.equal(result.status, 0, result.stdout + result.stderr);
    }
    const after = verify(path.join(root, 'out/json'));
    assert.equal(after.status, 0, after.stdout + after.stderr);
    const lock = YAML.parse(fs.readFileSync(path.join(root, 'out/json/pnpm-lock.yaml'), 'utf8'));
    for (const name of peers) {
      const group = name === 'backend-dev-peer' ? 'devDependencies' : 'dependencies';
      assert.deepEqual(lock.importers['packages/external-types'][group][name], {
        specifier: '1.0.0',
        version: '1.0.0',
      });
    }
    // 再次误删 peer 时，生产审计入口应在下载依赖前拦截。
    delete lock.importers['packages/external-types'].dependencies['backend-peer'];
    write('out/json/pnpm-lock.yaml', YAML.stringify(lock));
    const rejected = spawnSync(process.execPath, [script, 'audit', path.join(root, 'out/json')], { encoding: 'utf8' });
    assert.notEqual(rejected.status, 0);
    assert.match(rejected.stderr, /裁剪锁文件与清单不一致：packages\/external-types\/dependencies/);
  } finally {
    // lockfile-only 不安装 node_modules；夹具不含工作区链接。
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Jenkins 裁剪不因 CLI 的 Studio 任务下载 UI，且保留后端依赖与原任务配置', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jenkins-agent-dev-prune-'));
  const write = (file, value) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), typeof value === 'string' ? value : JSON.stringify(value));
  };
  const invoke = (binary, args) => spawnSync(binary, args, { cwd: root, encoding: 'utf8' });
  const run = (...args) => invoke(process.execPath, [script, ...args]);
  try {
    const packages = {
      '.': { name: 'fixture', private: true, packageManager: 'pnpm@11.21.0', scripts: {} },
      'apps/altflow': {
        name: '@internal/altflow',
        dependencies: { '@mastra/core': 'workspace:*' },
        devDependencies: { mastra: 'workspace:*' },
      },
      'packages/cli': {
        name: 'mastra',
        dependencies: { '@mastra/core': 'workspace:*' },
        devDependencies: { '@internal/playground': 'workspace:*' },
      },
      'packages/core': { name: '@mastra/core' },
      'packages/playground': {
        name: '@internal/playground',
        dependencies: { '@internal/browser-test-utils': 'workspace:*' },
      },
      'packages/browser-test-utils': { name: '@internal/browser-test-utils' },
    };
    for (const name of [
      'core',
      'llm-recorder',
      'find-workspaces',
      'ai-sdk-v4',
      'external-types',
      'ai-sdk-v5',
      'ai-v7',
      'ai-v6',
    ]) {
      packages[`packages/internal-${name}`] = { name: `@internal/${name}` };
    }
    const directories = new Map(Object.entries(packages).map(([directory, manifest]) => [manifest.name, directory]));
    const importers = {};
    for (const [directory, manifest] of Object.entries(packages)) {
      write(`${directory}/package.json`, manifest);
      const importer = {};
      for (const group of ['dependencies', 'devDependencies']) {
        if (!manifest[group]) continue;
        importer[group] = Object.fromEntries(
          Object.entries(manifest[group]).map(([name, specifier]) => [
            name,
            {
              specifier,
              version: `link:${path.posix.relative(directory, directories.get(name))}`,
            },
          ]),
        );
      }
      importers[directory] = importer;
    }
    write(
      'pnpm-lock.yaml',
      YAML.stringify({
        lockfileVersion: '9.0',
        settings: { autoInstallPeers: true, excludeLinksFromLockfile: false },
        importers,
        packages: {},
        snapshots: {},
      }),
    );
    write('pnpm-workspace.yaml', 'packages:\n  - apps/*\n  - packages/*\n');
    const original = '{\n// 保留 JSONC 注释\n"futureFlags":{"affectedUsingTaskInputs":true},"tasks":{"build":{}}\n}\n';
    write('turbo.json', original);
    write('packages/cli/turbo.json', {
      extends: ['//'],
      tasks: {
        build: { dependsOn: ['@internal/playground#build'] },
        'build:agent': { dependsOn: ['@mastra/core#build'] },
      },
    });

    let result = run('prepare', root);
    assert.equal(result.status, 0, result.stderr);
    // 真实 Turbo 边界：仅删 package.json 中的 UI 依赖仍会被未执行的 build 任务重新引入。
    result = invoke(turbo, ['prune', '@internal/altflow', '--docker', '--out-dir', 'before-fix']);
    assert.equal(result.status, 0, result.stderr);
    result = run('audit', path.join(root, 'before-fix/json'));
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /裁剪失败：@internal\/(browser-test-utils|playground)/);

    result = run('prune', root);
    assert.equal(result.status, 0, result.stderr);
    const lock = YAML.parse(fs.readFileSync(path.join(root, 'out/json/pnpm-lock.yaml'), 'utf8'));
    assert.ok(lock.importers['packages/core'], '后端生产依赖必须保留');
    assert.ok(lock.importers['packages/cli'], 'Agent 打包器必须保留');
    assert.equal(lock.importers['packages/playground'], undefined);
    assert.equal(lock.importers['packages/browser-test-utils'], undefined);
    assert.equal(fs.readFileSync(path.join(root, 'turbo.json'), 'utf8'), original);
    assert.match(
      fs.readFileSync(path.join(root, 'out/full/turbo.json'), 'utf8'),
      /"affectedUsingTaskInputs"\s*:\s*true/,
    );
  } finally {
    // root 来自 mkdtemp，不含任何用户文件或 node_modules 链接。
    fs.rmSync(root, { recursive: true, force: true });
  }
});

for (const scenario of ['dynamic-backend', 'test-only']) {
  test(`依赖清单保留动态后端包、排除测试和实验目录：${scenario}`, () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jenkins-agent-dev-dependencies-'));
    const write = (file, value) => {
      fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      fs.writeFileSync(path.join(root, file), typeof value === 'string' ? value : JSON.stringify(value));
    };
    try {
      const dependencies =
        scenario === 'dynamic-backend'
          ? ['vscode-jsonrpc', 'vscode-languageserver-protocol', '@ast-grep/napi']
          : ['test-provider'];
      const importers = { '.': {}, 'apps/altflow': { devDependencies: {} } };
      const manifest = { name: '@internal/altflow', devDependencies: {} };
      for (const name of dependencies) {
        manifest.devDependencies[name] = '1.0.0';
        importers['apps/altflow'].devDependencies[name] = { specifier: '1.0.0', version: '1.0.0' };
      }
      write('package.json', { name: 'fixture', scripts: {} });
      write('apps/altflow/package.json', manifest);
      const seeds = [
        'core',
        'llm-recorder',
        'find-workspaces',
        'ai-sdk-v4',
        'external-types',
        'ai-sdk-v5',
        'ai-v7',
        'ai-v6',
      ];
      for (const name of seeds) {
        const directory = `packages/${name}`;
        write(`${directory}/package.json`, { name: `@internal/${name}` });
        importers[directory] = {};
      }
      if (scenario === 'dynamic-backend') {
        write(
          'apps/altflow/src/backend.ts',
          `
          import { createRequire } from 'node:module';
          const req = createRequire(import.meta.url);
          req.resolve('vscode-jsonrpc/node');
          req('vscode-languageserver-protocol');
          const load = (name: string) => import(/* @vite-ignore */ name);
          load('@ast-grep/napi');
        `,
        );
      } else {
        for (const directory of ['integration-tests', '__integration-tests__', 'test-fixtures', 'explorations']) {
          write(`apps/altflow/${directory}/fixture.ts`, "import provider from 'test-provider';");
        }
        write('apps/altflow/src/sample.bench.ts', "import provider from 'test-provider';");
      }
      write('pnpm-lock.yaml', YAML.stringify({ lockfileVersion: '9.0', importers, snapshots: {}, packages: {} }));
      const result = spawnSync(process.execPath, [script, 'prepare', root], { encoding: 'utf8' });
      assert.equal(result.status, 0, result.stderr);
      const prepared = JSON.parse(fs.readFileSync(path.join(root, 'apps/altflow/package.json')));
      const locked = YAML.parse(fs.readFileSync(path.join(root, 'pnpm-lock.yaml'), 'utf8'));
      for (const name of dependencies) {
        assert.equal(name in prepared.devDependencies, scenario === 'dynamic-backend', name);
        assert.equal(name in locked.importers['apps/altflow'].devDependencies, scenario === 'dynamic-backend', name);
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
}
