const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const repository = path.resolve(__dirname, '..');
const dockerfile = fs.readFileSync(path.join(repository, 'Dockerfile.jenkins.dev'), 'utf8').replaceAll('\r\n', '\n');
const jenkinsfile = fs.readFileSync(path.join(repository, 'Jenkinsfile.dev'), 'utf8').replaceAll('\r\n', '\n');
const buildShell = jenkinsfile
  .slice(jenkinsfile.indexOf("stage('Build and push Agent image')"))
  .match(/sh '''([\s\S]*?)'''/)[1]
  // 这里只验证真实 builder 资源门禁；完整镜像构建入口由增量回归套件执行。
  .replace('bash source/scripts/build-jenkins-agent-dev.sh ../dev-release', 'docker buildx build --push');
const prepareSource = dockerfile.match(/RUN <<'SH'\nset -eu\nnode <<'JS'\n([\s\S]*?)\nJS/)[1];
const packPath = 'packages/deployer/src/bundler/workspaceDependencies.ts';
const originalPackSource = fs.readFileSync(path.join(repository, packPath), 'utf8');

function temporaryDirectory(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'jenkins-agent-dev-resources-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}

// 执行 Jenkins 的真实构建 shell，仅在本机不可用的 Docker Engine 边界模拟响应和失败。
function runBuild(t, existingBuilder, failure = '') {
  const directory = temporaryDirectory(t);
  const boundary = path.join(directory, 'docker-boundary.sh');
  fs.writeFileSync(path.join(directory, 'cache'), 'previous-build-cache');
  fs.writeFileSync(path.join(directory, 'limits'), '0 0\n');
  fs.writeFileSync(
    boundary,
    `mkdir() {
      [ "$*" = "-p $HOME/.cache/altflow-agent-dev-buildx" ] || command mkdir "$@"
    }
    docker() {
      case "$1" in
        login) cat >/dev/null ;;
        logout) return 0 ;;
        update)
          [ "$DOCKER_FAILURE" != update ] || return 71
          shift
          memory=0
          total=0
          while [ "$#" -gt 0 ]; do
            case "$1" in
              --memory) memory="\${2%m}"; shift 2 ;;
              --memory-swap) total="\${2%m}"; shift 2 ;;
              *) shift ;;
            esac
          done
          printf '%s %s\n' "$((memory * 1024 * 1024))" "$((total * 1024 * 1024))" > "$BOUNDARY_ROOT/limits"
          ;;
        inspect)
          if [ "$DOCKER_FAILURE" = inspect ]; then printf '0 0\n'; else cat "$BOUNDARY_ROOT/limits"; fi
          ;;
        buildx)
          case "$2" in
            version|use) return 0 ;;
            inspect)
              if [ "\${3-}" = --bootstrap ]; then
                if [ "$EXISTING_BUILDER" = no ]; then
                  [ "$(cat "$BOUNDARY_ROOT/limits")" = '5368709120 6442450944' ] || return 72
                fi
              else
                [ "$EXISTING_BUILDER" = yes ]
              fi
              ;;
            create)
              shift 2
              memory=0
              total=0
              while [ "$#" -gt 0 ]; do
                case "$1" in
                  --driver-opt)
                    case "$2" in
                      memory=*) value="\${2#memory=}"; memory="\${value%m}" ;;
                      memory-swap=*) value="\${2#memory-swap=}"; total="\${value%m}" ;;
                    esac
                    shift 2
                    ;;
                  *) shift ;;
                esac
              done
              printf '%s %s\n' "$((memory * 1024 * 1024))" "$((total * 1024 * 1024))" > "$BOUNDARY_ROOT/limits"
              ;;
            build) printf 'published\n' > "$BOUNDARY_ROOT/image" ;;
            rm) rm -f "$BOUNDARY_ROOT/cache" ;;
            *) return 73 ;;
          esac
          ;;
        *) return 74 ;;
      esac
    }
`,
  );
  // 显式加载边界替身，不依赖 BASH_ENV；关闭隐式启动钩子以覆盖容器内的启动差异。
  const shell = ['source "$1" || exit 75', '[ "$(type -t docker)" = function ] || exit 75', buildShell].join('\n');
  const result = spawnSync(
    process.env.ALTFLOW_BASH_BIN ?? 'bash',
    ['--noprofile', '--norc', '-p', '-c', shell, 'jenkins-dev-resource-test', boundary.replaceAll('\\', '/')],
    {
      cwd: directory,
      encoding: 'utf8',
      timeout: 15000,
      env: {
        ...process.env,
        BOUNDARY_ROOT: directory.replaceAll('\\', '/'),
        EXISTING_BUILDER: existingBuilder ? 'yes' : 'no',
        DOCKER_FAILURE: failure,
        BUILDX_BUILDER: 'altflow-agent-dev-builder',
        ACR_REGISTRY: 'registry.example.test',
        ACR_IMAGE: 'registry.example.test/agent',
        ACR_USERNAME: 'fixture',
        ACR_PASSWORD: 'fixture',
        JENKINS_CACHE_REF: 'registry.example.test/agent:cache',
        RELEASE_SHA: 'fixture',
        BUILD_BRANCH: 'ci/resource-test',
      },
    },
  );
  if (result.error) throw result.error;
  return { directory, result };
}

for (const existingBuilder of [true, false]) {
  test(`${existingBuilder ? '已有' : '新建'} builder 在资源限制生效后构建，并保留缓存`, t => {
    const { directory, result } = runBuild(t, existingBuilder);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(fs.readFileSync(path.join(directory, 'limits'), 'utf8').trim(), '5368709120 6442450944');
    assert.equal(fs.readFileSync(path.join(directory, 'image'), 'utf8').trim(), 'published');
    assert.equal(fs.readFileSync(path.join(directory, 'cache'), 'utf8'), 'previous-build-cache');
  });
}

for (const failure of ['update', 'inspect']) {
  test(`资源限制${failure === 'update' ? '设置失败' : '未实际生效'}时不构建或发布镜像`, t => {
    const { directory, result } = runBuild(t, true, failure);
    assert.equal(result.status, failure === 'update' ? 71 : 1, result.stderr);
    if (failure === 'inspect') assert.match(result.stderr, /Dev builder 资源限制未生效/);
    assert.equal(fs.existsSync(path.join(directory, 'image')), false);
    assert.equal(fs.readFileSync(path.join(directory, 'cache'), 'utf8'), 'previous-build-cache');
  });
}

test('应用构建启动的 Node 使用约 3 GiB 堆上限', () => {
  const appBuild = dockerfile.split('FROM build AS app-build')[1].split('FROM app-build AS slim')[0];
  const nodeOptions = appBuild.match(/NODE_OPTIONS=([^\s]+)/)[1];
  const result = spawnSync(process.execPath, ['-p', "require('node:v8').getHeapStatistics().heap_size_limit"], {
    encoding: 'utf8',
    env: { ...process.env, NODE_OPTIONS: nodeOptions },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.ok(Number(result.stdout) >= 3 * 1024 ** 3);
  assert.ok(Number(result.stdout) < 3.25 * 1024 ** 3, result.stdout);
});

function runPreparation(t, source) {
  const directory = temporaryDirectory(t);
  const target = path.join(directory, 'out/full', packPath);
  const manifest = path.join(directory, 'out/json/apps/altflow/package.json');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.mkdirSync(path.dirname(manifest), { recursive: true });
  fs.writeFileSync(target, source);
  fs.writeFileSync(manifest, JSON.stringify({ scripts: {} }));
  const result = spawnSync(process.execPath, ['-e', prepareSource], { cwd: directory, encoding: 'utf8' });
  return { target, result };
}

test('真实 Docker 准备入口只将裁剪副本的打包并发降为 1，保留原始源码', t => {
  const { target, result } = runPreparation(t, originalPackSource);
  assert.equal(result.status, 0, result.stderr);
  const patched = fs.readFileSync(target, 'utf8');
  assert.match(patched, /const batchSize = 1;/);
  assert.equal(patched.replace('const batchSize = 1;', 'const batchSize = 5;'), originalPackSource);
  assert.equal(fs.readFileSync(path.join(repository, packPath), 'utf8'), originalPackSource);
});

for (const source of [
  originalPackSource.replace('const batchSize = 5;', 'const batchSize = 6;'),
  `${originalPackSource}\nconst batchSize = 5;\n`,
]) {
  test('上游打包并发声明变化或重复时拒绝继续构建', t => {
    const { target, result } = runPreparation(t, source);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /打包并发/);
    assert.equal(fs.readFileSync(target, 'utf8'), source);
  });
}
