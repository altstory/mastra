#!/usr/bin/env node
// 仅供 Dockerfile.jenkins.dev 的临时构建目录使用，不改 Codeup 使用的源码清单。
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const YAML = require('yaml');

const excludedWorkspaces = new Set([
  '@internal/playground',
  '@internal/factory-ui',
  '@internal/lint',
  '@internal/browser-test-utils',
  '@internal/storage-test-utils',
  '@internal/test-utils',
  '@internal/workspace-test-utils',
  '@mastra/playground-ui',
  '@mastra/react',
  '@mastra/mcp-apps-components',
  '@mastra/server-adapters-test-suite',
]);

// 这些工具由 build 命令或其加载器间接调用，不能仅按源码 import 删除。
const buildTools = new Set(['mastra', 'tsdown', 'tsx', 'typescript', 'typescript-classic', 'rollup']);
// 与现有后端镜像显式安装的内部打包工具保持一致，不能按应用 import 删除。
const buildWorkspaces = [
  '@internal/core',
  '@internal/llm-recorder',
  '@internal/find-workspaces',
  '@internal/ai-sdk-v4',
  '@internal/external-types',
  '@internal/ai-sdk-v5',
  '@internal/ai-v7',
  '@internal/ai-v6',
];
const groups = ['dependencies', 'devDependencies', 'optionalDependencies'];

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function writeJson(file, value) {
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

/** 对齐 pnpm 的 importer 语义：自动安装且未显式声明的 peer 也属于 dependencies。 */
function dependencyGroups(manifest, autoInstallPeers) {
  const declared = Object.fromEntries(groups.map(group => [group, { ...manifest[group] }]));
  if (autoInstallPeers) {
    for (const [name, specifier] of Object.entries(manifest.peerDependencies ?? {})) {
      if (!groups.some(group => name in declared[group])) declared.dependencies[name] = specifier;
    }
  }
  return declared;
}

function importedPackages(directory) {
  const found = new Set();
  const visit = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (
          ![
            'node_modules',
            'dist',
            'dist-agent',
            '__tests__',
            '__fixtures__',
            'test-utils',
            'tests',
            'fixtures',
            '.git',
            '.turbo',
            'e2e',
            '__integration-test__',
            '__integration-tests__',
            'integration-test',
            'integration-tests',
            'test-fixtures',
            'test-fixture',
            '__test-fixtures__',
            'explorations',
            'benchmarks',
            'bench',
            'examples',
            '__mocks__',
            'references',
            'public',
          ].includes(entry.name)
        )
          visit(file);
      } else if (
        entry.isFile() &&
        /\.[cm]?[jt]sx?$/.test(entry.name) &&
        !/\.(test|spec|bench|benchmark|mock)(-d)?\.[cm]?[jt]sx?$/.test(entry.name) &&
        !/^(test-utils|vitest\.config|vite\.config|eslint\.config|oxlint\.config|playwright\.config)/.test(entry.name)
      ) {
        const source = fs.readFileSync(file, 'utf8');
        // 保守保留业务代码中出现的包名字符串，覆盖 req/resolve 别名及 importModule 等间接加载。
        // 后续只与清单中已声明的包名相交；字符串命中可以多保留依赖，不能据静态 import 未命中就删包。
        for (const match of source.matchAll(/(['"`])((?:@[\w.-]+\/)?[\w.-]+(?:\/[\w.-]+)*)\1/g)) {
          const specifier = match[2];
          if (specifier.startsWith('.') || specifier.startsWith('node:')) continue;
          found.add(specifier.startsWith('@') ? specifier.split('/').slice(0, 2).join('/') : specifier.split('/')[0]);
        }
      }
    }
  };
  visit(directory);
  return found;
}

/** 在容器内保留生产依赖和后端源码、构建配置引用的开发依赖，并同步原锁文件 importer。 */
function prepare(root) {
  const lockPath = path.join(root, 'pnpm-lock.yaml');
  const lock = YAML.parse(fs.readFileSync(lockPath, 'utf8'));
  if (String(lock.lockfileVersion) !== '9.0' || !lock.importers || !lock.snapshots)
    throw new Error('仅支持当前 pnpm v9 锁文件结构，请先核对 pnpm 升级。');
  const manifests = Object.entries(lock.importers).map(([directory, importer]) => {
    const file = path.join(root, directory, 'package.json');
    if (!fs.existsSync(file)) throw new Error(`锁文件 workspace 缺少清单：${directory}`);
    return { directory, importer, file, manifest: readJson(file) };
  });
  const byName = new Map(manifests.map(item => [item.manifest.name, item]));
  const selected = new Set(['.']);
  const pending = ['@internal/altflow', ...buildWorkspaces];
  const removed = [];

  const trim = item => {
    const manifest = item.manifest;
    const imported = item.directory === '.' ? new Set() : importedPackages(path.dirname(item.file));
    const kept = {};
    for (const [name, version] of Object.entries(manifest.devDependencies ?? {})) {
      // pnpm 对同时声明在生产与开发依赖中的包只记录生产项。
      if (name in (manifest.dependencies ?? {}) || name in (manifest.optionalDependencies ?? {})) continue;
      if (
        excludedWorkspaces.has(name) ||
        name === 'vitest' ||
        name === 'msw' ||
        name === '@copilotkit/aimock' ||
        name.startsWith('@vitest/') ||
        name.startsWith('@testing-library/')
      ) {
        removed.push(`${manifest.name}: ${name}`);
      } else if (
        buildTools.has(name) ||
        name in (manifest.peerDependencies ?? {}) ||
        (item.directory !== '.' && (imported.has(name) || name.startsWith('@types/')))
      ) {
        kept[name] = version;
      } else {
        removed.push(`${manifest.name}: ${name}`);
      }
    }
    manifest.devDependencies = kept;
    // Server 的可选 MCP UI peer 不属于 Agent 服务，保留它会让 Turbo 再次带入整套 UI。
    for (const name of Object.keys(manifest.peerDependencies ?? {})) {
      if (!excludedWorkspaces.has(name)) continue;
      if (!manifest.peerDependenciesMeta?.[name]?.optional)
        throw new Error(`后端声明了必需的 UI/test peer，不能直接裁剪：${manifest.name}/${name}`);
      delete manifest.peerDependencies[name];
      delete manifest.peerDependenciesMeta[name];
    }
    // 构建镜像不安装 Git hooks，也不执行开发机包管理器检查。
    if (item.directory === '.') {
      delete manifest.scripts.prepare;
      delete manifest.scripts.preinstall;
    }
    const declared = dependencyGroups(manifest, lock.settings?.autoInstallPeers);
    for (const group of groups) {
      for (const name of Object.keys(item.importer[group] ?? {})) {
        if (!(name in declared[group])) delete item.importer[group][name];
      }
      for (const name of Object.keys(declared[group])) {
        if (!item.importer[group]?.[name]) throw new Error(`清单依赖未锁定：${manifest.name}/${name}`);
      }
    }
    writeJson(item.file, manifest);
    return manifest;
  };

  trim(manifests.find(item => item.directory === '.'));
  while (pending.length) {
    const name = pending.pop();
    const item = byName.get(name);
    if (!item) throw new Error(`后端依赖 workspace 不存在：${name}`);
    if (selected.has(item.directory)) continue;
    if (excludedWorkspaces.has(name)) throw new Error(`后端生产依赖引入了被排除的 workspace：${name}`);
    selected.add(item.directory);
    const manifest = trim(item);
    // 仅追踪已锁定的本地链接；外部依赖交给 Turbo/pnpm 按原锁文件处理。
    for (const group of groups) {
      for (const [dependency, reference] of Object.entries(item.importer[group] ?? {})) {
        if (reference.version.startsWith('link:')) pending.push(dependency);
      }
    }
    for (const dependency of Object.keys(manifest.peerDependencies ?? {})) {
      if (byName.has(dependency) && !excludedWorkspaces.has(dependency)) pending.push(dependency);
    }
  }

  // Turbo prune 负责遍历 snapshots 并保留原来的精确版本，禁止重新解析到新版本。
  fs.writeFileSync(lockPath, YAML.stringify(lock));
  fs.writeFileSync(
    path.join(root, '.jenkins-agent-dev-dependencies.json'),
    `${JSON.stringify({ workspaces: [...selected].sort(), removed }, null, 2)}\n`,
  );
  console.info(
    `Jenkins 后端构建：${manifests.length} -> ${selected.size} 个 workspace；移除 ${removed.length} 个直接开发依赖声明。`,
  );
}

/** 下载前检查实际裁剪输出，不允许 UI 和测试 workspace 进入 Jenkins 安装范围。 */
function audit(root, expectedWorkspaces) {
  const lock = YAML.parse(fs.readFileSync(path.join(root, 'pnpm-lock.yaml'), 'utf8'));
  if (
    expectedWorkspaces &&
    JSON.stringify(Object.keys(lock.importers).sort()) !== JSON.stringify([...expectedWorkspaces].sort())
  ) {
    throw new Error('Turbo 实际裁剪范围与准备阶段的后端依赖图不一致，请检查新增的任务或包依赖。');
  }
  for (const directory of Object.keys(lock.importers)) {
    const manifest = readJson(path.join(root, directory, 'package.json'));
    if (excludedWorkspaces.has(manifest.name)) throw new Error(`裁剪失败：${manifest.name} 仍在下载范围内。`);
    const expected = dependencyGroups(manifest, lock.settings?.autoInstallPeers);
    for (const group of groups) {
      const declared = Object.keys(expected[group]).sort();
      const locked = Object.keys(lock.importers[directory][group] ?? {}).sort();
      if (JSON.stringify(declared) !== JSON.stringify(locked))
        throw new Error(`裁剪锁文件与清单不一致：${directory}/${group}`);
    }
  }
  // 全为 workspace 链接时，pnpm 锁文件可以省略空的 packages 段。
  console.info(
    `Jenkins 依赖范围检查通过：${Object.keys(lock.importers).length} 个 workspace，${Object.keys(lock.packages ?? {}).length} 个外部包记录。`,
  );
}

/** 仅在裁剪期间使用包依赖图，避免未执行的 Studio/test 任务扩大安装范围。 */
function prune(root) {
  const configPath = path.join(root, 'turbo.json');
  const original = fs.readFileSync(configPath, 'utf8');
  // turbo.json 含 JSONC 注释；只替换这一项，保留其余任务及配置文本。
  const flag = /("affectedUsingTaskInputs"\s*:\s*)(true|false)/g;
  const matches = [...original.matchAll(flag)];
  if (matches.length !== 1) throw new Error('Turbo future flag 结构已变化，请重新核对裁剪语义。');
  const wasEnabled = matches[0][2] === 'true';
  let result;
  try {
    fs.writeFileSync(configPath, original.replace(flag, '$1false'));
    result = spawnSync(
      process.env.ALTFLOW_TURBO_BIN ?? 'turbo',
      ['prune', '@internal/altflow', ...buildWorkspaces, '--docker'],
      { cwd: root, stdio: 'inherit' },
    );
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`Turbo prune 失败：exit=${result.status}, signal=${result.signal}`);
  } finally {
    fs.writeFileSync(configPath, original);
  }
  // 保留 Turbo 对任务配置的官方裁剪，只恢复开关，不把被裁掉的 UI 任务重新写回去。
  const outputConfig = path.join(root, 'out/full/turbo.json');
  const pruned = fs.readFileSync(outputConfig, 'utf8');
  if ([...pruned.matchAll(flag)].length !== 1) throw new Error('裁剪输出缺少 Turbo future flag。');
  fs.writeFileSync(outputConfig, pruned.replace(flag, wasEnabled ? '$1true' : '$1false'));
  audit(path.join(root, 'out/json'), readJson(path.join(root, '.jenkins-agent-dev-dependencies.json')).workspaces);
}

/** 校验真实 Turbo 任务图，确保裁剪后仍能构建后端和 Agent 打包器。 */
function auditPlan(file) {
  const tasks = readJson(file).tasks;
  if (!Array.isArray(tasks)) throw new Error('Turbo 未返回任务列表。');
  const ids = tasks.map(task => task.taskId);
  for (const required of [
    '@mastra/core#build:lib',
    '@mastra/server#build:lib',
    '@mastra/hono#build',
    'mastra#build:agent',
  ]) {
    const task = tasks.find(task => task.taskId === required);
    if (!task || task.command === '<NONEXISTENT>') throw new Error(`后端构建任务缺失：${required}`);
  }
  for (const id of ids) {
    if (excludedWorkspaces.has(id.split('#')[0]) || id.endsWith('#typecheck'))
      throw new Error(`后端构建混入 UI、测试或类型检查任务：${id}`);
  }
  console.info(`Jenkins 后端任务图检查通过：${ids.length} 个任务。`);
}

const [action, root] = process.argv.slice(2);
if (!root || !['prepare', 'prune', 'audit', 'plan'].includes(action))
  throw new Error('用法：node prepare-jenkins-agent-dev.cjs prepare|prune|audit <临时构建目录>，或 plan <任务图文件>');
if (fs.existsSync(path.join(root, '.git')))
  throw new Error('拒绝修改 Git checkout；请在 Docker 构建目录或临时副本中执行。');
if (action === 'prepare') prepare(path.resolve(root));
else if (action === 'prune') prune(path.resolve(root));
else if (action === 'audit') audit(path.resolve(root));
else auditPlan(path.resolve(root));
