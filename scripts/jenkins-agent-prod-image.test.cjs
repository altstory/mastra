const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const repository = path.resolve(__dirname, '..');
const imageRepository = 'altstory-registry.cn-beijing.cr.aliyuncs.com/altflow/harness-prod';
const cacheRepository = 'altstory-registry.cn-beijing.cr.aliyuncs.com/altflow/harness-deps';
const digest = `sha256:${'a'.repeat(64)}`;

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'prod-image-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, 'source');
  const write = (file, value) => {
    const target = path.join(source, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, value);
  };
  write(
    'scripts/build-jenkins-agent-prod-image.sh',
    fs.readFileSync(path.join(__dirname, 'build-jenkins-agent-prod-image.sh')),
  );
  write(
    'Dockerfile.jenkins.prod.incremental',
    fs.readFileSync(path.join(repository, 'Dockerfile.jenkins.prod.incremental')),
  );
  write('apps/altflow/package.json', '{"name":"fixture"}\n');
  write('apps/altflow/src/index.ts', 'export const value = 1;\n');
  write('apps/altflow/skills/example.md', 'content-v1\n');
  write('packages/backend/package.json', '{"name":"backend"}\n');
  write('packages/backend/src/index.ts', 'export const backend = 1;\n');
  write('scripts/altflow-agent-entrypoint.sh', '#!/bin/sh\nexit 0\n');
  const git = (...args) => {
    const result = spawnSync('git', args, {
      cwd: source,
      encoding: 'utf8',
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: 'Fixture',
        GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
        GIT_COMMITTER_NAME: 'Fixture',
        GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
      },
    });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  git('init', '--quiet');
  const commit = () => {
    git('add', '.');
    git('-c', 'core.hooksPath=/dev/null', 'commit', '--quiet', '-m', 'fixture');
    return git('rev-parse', 'HEAD');
  };
  commit();
  fs.writeFileSync(path.join(root, 'images.json'), '{}');
  // 仅 Docker/ACR 是外部边界；生产脚本的 Git、指纹计算、Shell 和发布文件写入均真实执行。
  fs.writeFileSync(
    path.join(root, 'docker.cjs'),
    `
const fs = require('node:fs');
const path = require('node:path');
const root = process.env.FIXTURE_ROOT;
const args = process.argv.slice(2);
const stateFile = path.join(root, 'images.json');
const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
const native = value => process.platform === 'win32' ? value.replace(/^\\/([a-z])\\//i, '$1:/') : value;
fs.appendFileSync(path.join(root, 'docker.log'), JSON.stringify(args) + '\\n');
if (args[0] !== 'buildx') process.exit(90);
if (args[1] === 'build') {
  const target = args[args.indexOf('--target') + 1];
  if (target === 'prod-dependency-inputs') {
    const output = native(args[args.indexOf('--output') + 1].split('dest=')[1]);
    fs.mkdirSync(output, {recursive:true});
    fs.writeFileSync(path.join(output, 'pnpm-lock.yaml'), process.env.METADATA_REV || 'pruned-lock-v1');
    for (const workspace of ['', 'apps/altflow', 'packages/backend']) {
      if (process.env.MISSING_WORKSPACE === (workspace || 'root')) continue;
      fs.mkdirSync(path.join(output, workspace), {recursive:true});
      fs.writeFileSync(path.join(output, workspace, 'package.json'), '{}');
    }
  } else {
    if (process.env.FAIL_BUILD === target) process.exit(71);
    state[args[args.indexOf('--tag') + 1]] = '${digest}';
    fs.writeFileSync(stateFile, JSON.stringify(state));
  }
} else if (args[1] === 'imagetools' && args[2] === 'inspect') {
  if (process.env.FAIL_INSPECT) { process.stderr.write('TLS handshake timeout\\n'); process.exit(1); }
  const reference = args.at(-1);
  if (!state[reference]) { process.stderr.write('manifest unknown\\n'); process.exit(1); }
  process.stdout.write('Digest: ' + state[reference] + '\\n');
} else if (args[1] === 'imagetools' && args[2] === 'create') {
  state[args[args.indexOf('--tag') + 1]] = args.at(-1).split('@')[1];
  fs.writeFileSync(stateFile, JSON.stringify(state));
} else process.exit(91);
`,
  );
  let invocation = 0;
  const run = (extra = {}) => {
    fs.writeFileSync(path.join(root, 'docker.log'), '');
    const output = path.join(root, `build-${++invocation}`).replaceAll('\\', '/');
    const result = spawnSync(
      process.env.ALTFLOW_BASH_BIN || 'bash',
      [
        '--noprofile',
        '--norc',
        '-c',
        'docker() { "$FIXTURE_NODE" "$FIXTURE_DOCKER" "$@"; }; source "$0" "$1"',
        path.join(source, 'scripts/build-jenkins-agent-prod-image.sh').replaceAll('\\', '/'),
        output,
      ],
      {
        cwd: source,
        encoding: 'utf8',
        timeout: 30000,
        env: {
          ...process.env,
          FIXTURE_ROOT: root,
          FIXTURE_NODE: process.execPath.replaceAll('\\', '/'),
          FIXTURE_DOCKER: path.join(root, 'docker.cjs').replaceAll('\\', '/'),
          RELEASE_SHA: git('rev-parse', 'HEAD'),
          ACR_IMAGE: imageRepository,
          ACR_CACHE_REF: `${cacheRepository}:jenkins-prod-build-cache-v1`,
          BUILDX_BUILDER: 'fixture-builder',
          ALTFLOW_MODELHUB_API_KEY: 'never-log-this',
          ...extra,
        },
      },
    );
    const calls = fs
      .readFileSync(path.join(root, 'docker.log'), 'utf8')
      .trim()
      .split('\n')
      .filter(Boolean)
      .map(line => JSON.parse(line));
    const summary = fs.existsSync(path.join(output, 'build-summary.txt'))
      ? fs.readFileSync(path.join(output, 'build-summary.txt'), 'utf8')
      : '';
    const deps = summary.match(/^deps=(.*)$/m)?.[1];
    return { ...result, calls, summary, deps };
  };
  return { root, source, write, git, commit, run };
}

function success(result) {
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
}
function targets(result) {
  return result.calls.filter(args => args[1] === 'build').map(args => args[args.indexOf('--target') + 1]);
}

test('依赖命中后跳过 workspace 编译，应用和内容更新仍生成当前提交镜像', t => {
  const f = fixture(t);
  const cold = f.run();
  success(cold);
  assert.deepEqual(targets(cold), ['prod-dependency-inputs', 'prod-deps-release', 'runtime']);
  assert.equal(
    fs.readFileSync(path.join(f.root, 'prod-release-image.txt'), 'utf8').trim(),
    `${imageRepository}@${digest}`,
  );
  const repeated = f.run();
  success(repeated);
  assert.deepEqual(targets(repeated), ['prod-dependency-inputs']);
  // 不重复创建 ACR 中已有的不可变提交标签。
  assert.equal(repeated.calls.filter(args => args[2] === 'create').length, 1);
  f.write('apps/altflow/src/index.ts', 'export const value = 2;\n');
  f.commit();
  const sourceChange = f.run();
  success(sourceChange);
  assert.equal(sourceChange.deps, cold.deps);
  assert.deepEqual(targets(sourceChange), ['prod-dependency-inputs', 'runtime']);
  f.write('apps/altflow/skills/example.md', 'content-v2\n');
  f.commit();
  const contentChange = f.run();
  success(contentChange);
  assert.equal(contentChange.deps, cold.deps);
  assert.deepEqual(targets(contentChange), ['prod-dependency-inputs', 'runtime']);
  const runtime = contentChange.calls.find(args => args.includes('runtime'));
  assert.ok(runtime.includes(`RELEASE_SHA=${f.git('rev-parse', 'HEAD')}`));
  assert.ok(runtime.includes('id=modelhub_api_key,env=ALTFLOW_MODELHUB_API_KEY'));
  for (const result of [cold, repeated, sourceChange, contentChange]) {
    assert.ok(!JSON.stringify(result.calls).includes('never-log-this'));
    assert.ok(!result.calls.flat().some(arg => /:jenkins-dev-|:flow-/.test(arg)));
  }
});

test('连续发布使用可覆盖的 harness-deps 缓存，最终镜像仍发布到 harness-prod', t => {
  const f = fixture(t);
  const run = () => f.run({ ACR_CACHE_REF: `${cacheRepository}:jenkins-prod-build-cache-v1` });
  const first = run();
  success(first);
  f.write('apps/altflow/src/index.ts', 'export const value = 2;\n');
  f.commit();
  const second = run();
  success(second);
  for (const result of [first, second]) {
    for (const args of result.calls.filter(args => args[1] === 'build')) {
      for (let i = 0; i < args.length; i++) {
        if (args[i] === '--cache-to' || args[i] === '--cache-from') {
          assert.ok(args[i + 1].startsWith(`type=registry,ref=${cacheRepository}:jenkins-prod-`));
        }
      }
      if (args.includes('--tag')) {
        const target = args[args.indexOf('--target') + 1];
        const expectedRepository = target === 'prod-deps-release' ? cacheRepository : imageRepository;
        assert.ok(args[args.indexOf('--tag') + 1].startsWith(`${expectedRepository}:`));
      }
      if (args.includes('runtime')) {
        assert.ok(args.some(arg => arg.startsWith(`PROD_DEPS_IMAGE=${cacheRepository}:jenkins-prod-deps-v1-`)));
      }
    }
  }
  assert.ok(
    second.calls.some(args => args.includes(`type=registry,ref=${cacheRepository}:jenkins-prod-runtime-cache-v1`)),
  );
});

test('文档、前端和无关 Jenkins 文件变更复用依赖，实际后端源码变更使依赖失效', t => {
  const f = fixture(t);
  const before = f.run();
  success(before);
  for (const file of [
    'docs/README.md',
    'packages/playground-ui/src/index.tsx',
    'packages/unrelated/src/index.ts',
    'Dockerfile.jenkins.dev.incremental',
    'scripts/build-jenkins-agent-dev.sh',
  ]) {
    f.write(file, '// unrelated change\n');
  }
  f.commit();
  const unrelated = f.run();
  success(unrelated);
  assert.equal(unrelated.deps, before.deps);
  assert.deepEqual(targets(unrelated), ['prod-dependency-inputs', 'runtime']);
  f.write('packages/backend/src/index.ts', 'export const backend = 2;\n');
  f.commit();
  const backend = f.run();
  success(backend);
  assert.notEqual(backend.deps, unrelated.deps);
  assert.deepEqual(targets(backend), ['prod-dependency-inputs', 'prod-deps-release', 'runtime']);
});

test('实际裁剪清单或构建配置变化必须重建依赖，不能只比较 package.json', t => {
  const f = fixture(t);
  const before = f.run();
  success(before);
  const importedDependency = f.run({ METADATA_REV: 'pruned-lock-with-hono' });
  success(importedDependency);
  assert.notEqual(importedDependency.deps, before.deps);
  assert.deepEqual(targets(importedDependency), ['prod-dependency-inputs', 'prod-deps-release', 'runtime']);
  f.write(
    'Dockerfile.jenkins.prod.incremental',
    fs.readFileSync(path.join(f.source, 'Dockerfile.jenkins.prod.incremental'), 'utf8') + '\n# 配置更新\n',
  );
  f.commit();
  const recipeChange = f.run();
  success(recipeChange);
  assert.notEqual(recipeChange.deps, before.deps);
  f.write(
    'scripts/build-jenkins-agent-prod-image.sh',
    fs.readFileSync(path.join(f.source, 'scripts/build-jenkins-agent-prod-image.sh'), 'utf8') + '\n# 构建入口更新\n',
  );
  f.commit();
  const entryChange = f.run();
  success(entryChange);
  assert.notEqual(entryChange.deps, recipeChange.deps);
  f.write('scripts/prepare-jenkins-agent-dev.cjs', '// 裁剪实现更新\n');
  f.commit();
  const pruneChange = f.run();
  success(pruneChange);
  assert.notEqual(pruneChange.deps, entryChange.deps);
  let previous = pruneChange;
  for (const file of [
    'tsconfig.base.json',
    'turbo.json',
    'scripts/fetch-jenkins-agent-dev-dependencies.cjs',
    'apps/altflow/scripts/build-deps.mjs',
  ]) {
    f.write(file, '// build configuration changed\n');
    f.commit();
    const changed = f.run();
    success(changed);
    assert.notEqual(changed.deps, previous.deps, `${file} 未使依赖失效`);
    previous = changed;
  }
});

test('ACR 查询和运行构建失败都不会更新 latest 或生成可部署结果', t => {
  for (const extra of [{ FAIL_INSPECT: 'yes' }, { FAIL_BUILD: 'runtime' }]) {
    const f = fixture(t);
    const result = f.run(extra);
    assert.notEqual(result.status, 0);
    assert.ok(!result.calls.some(args => args[2] === 'create'));
    assert.ok(!fs.existsSync(path.join(f.root, 'prod-release-image.txt')));
  }
});

test('裁剪清单缺失时中止，不能使用不完整的依赖身份发布镜像', t => {
  for (const missing of ['root', 'apps/altflow', 'packages/backend']) {
    const f = fixture(t);
    const result = f.run({ MISSING_WORKSPACE: missing });
    assert.notEqual(result.status, 0);
    assert.deepEqual(targets(result), ['prod-dependency-inputs']);
    assert.ok(!result.calls.some(args => args[2] === 'create'));
    assert.ok(!fs.existsSync(path.join(f.root, 'prod-release-image.txt')));
  }
});

test('Prod 镜像继续通过原 Agent 打包入口构建，并保留现有部署需要的完整应用目录', () => {
  const dockerfile = fs.readFileSync(path.join(repository, 'Dockerfile.jenkins.prod.incremental'), 'utf8');
  for (const match of dockerfile.matchAll(/^COPY\s+([^\n]*?)\s+\S+\s*$/gm)) {
    const args = match[1];
    if (args.includes('--from=') || /[*?]/.test(args)) continue;
    const input = args.split(/\s+/).filter(item => !item.startsWith('--'))[0];
    assert.ok(fs.existsSync(path.join(repository, input)), `Dockerfile 引用了不存在的构建输入：${input}`);
  }
  assert.ok(dockerfile.includes('pnpm --filter @internal/altflow build'));
  assert.ok(dockerfile.includes('const batchSize = 1;'));
  assert.ok(dockerfile.includes('/opt/slim /opt/mastra'));
  assert.ok(!dockerfile.includes('build-flow-runtime.mjs'));
});
