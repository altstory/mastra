const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const repository = path.resolve(__dirname, '../..');
const bash = process.env.ALTFLOW_BASH_BIN ?? 'bash';
const dockerRepository = 'altstory-registry.cn-beijing.cr.aliyuncs.com/altflow/altflow-agent';
const posix = value => value.replaceAll('\\', '/').replace(/^([A-Za-z]):\//, (_, drive) => `/${drive.toLowerCase()}/`);

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', timeout: 60000, ...options });
  if (result.error) throw result.error;
  return result;
}

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jenkins-dev-incremental-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, 'source');
  fs.mkdirSync(source);
  const write = (file, value) => {
    const target = path.join(source, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, value);
  };
  for (const file of [
    'scripts/build-flow-agent.sh',
    'scripts/jenkins-agent-dev-keys.sh',
    'scripts/flow-deps-manifest.mjs',
    'scripts/deploy-altflow-agent.sh',
    'scripts/build-jenkins-agent-dev.sh',
    'scripts/deploy-jenkins-agent-dev.sh',
    'Dockerfile.jenkins.dev.incremental',
    'Dockerfile.flow',
  ]) {
    write(file, fs.readFileSync(path.join(repository, file), 'utf8').replaceAll('\r\n', '\n'));
  }
  write('apps/altflow/knowledge/library/manifest.json', '{}\n');
  write('apps/altflow/skills/example/SKILL.md', 'content-v1\n');
  write('apps/altflow/src/mastra/index.ts', 'export const version = 1;\n');
  write('apps/altflow/package.json', '{"dependencies":{"tsx":"1"}}\n');
  write('pnpm-lock.yaml', 'lockfileVersion: 9.0\n');
  const git = (...args) => {
    const result = run('git', args, { cwd: source });
    if (result.status !== 0) throw new Error(result.stderr);
    return result.stdout.trim();
  };
  git('init', '-q');
  git('config', 'core.autocrlf', 'false');
  git('config', 'user.name', 'Jenkins test');
  git('config', 'user.email', 'jenkins@example.test');
  let timestamp = 1800000000;
  const commit = () => {
    git('add', '.');
    timestamp++;
    const result = run('git', ['commit', '-qm', 'fixture'], {
      cwd: source,
      env: { ...process.env, GIT_AUTHOR_DATE: `@${timestamp} +0000`, GIT_COMMITTER_DATE: `@${timestamp} +0000` },
    });
    if (result.status !== 0) throw new Error(result.stderr);
    return git('rev-parse', 'HEAD');
  };
  commit();
  const stateFile = path.join(root, 'docker.json');
  fs.writeFileSync(stateFile, JSON.stringify({ images: {}, local: {}, calls: [], container: null }));
  const boundary = path.join(root, 'boundary.sh');
  fs.writeFileSync(
    boundary,
    `docker() { "${posix(process.execPath)}" "${posix(path.join(__dirname, 'jenkins-agent-dev-docker.cjs'))}" "$@"; }\nflock() { [ "\${TEST_LOCK_FAILURE:-0}" = 0 ]; }\nexport -f docker flock\n`,
  );
  const env = {
    ...process.env,
    TEST_DOCKER_STATE: stateFile,
    TEST_LAUNCHER_ROOT: path.join(root, 'launcher'),
    ACR_IMAGE: dockerRepository,
    BUILDX_BUILDER: 'altflow-agent-dev-builder',
    BUILD_BRANCH: 'ci/test',
    AGENT_HEALTH_CHECK_ATTEMPTS: '2',
    AGENT_HEALTH_CHECK_INTERVAL: '0',
  };
  fs.mkdirSync(env.TEST_LAUNCHER_ROOT);
  fs.writeFileSync(
    path.join(env.TEST_LAUNCHER_ROOT, 'start-built.mjs'),
    "const prepared = await run(process.execPath, ['scripts/prepare-references.mjs']);\n",
  );
  const shell = (script, args = [], overrides = {}) =>
    run(
      bash,
      [
        '--noprofile',
        '--norc',
        '-p',
        '-c',
        `source "$1"; shift\n${script}`,
        'test',
        posix(boundary),
        ...args.map(posix),
      ],
      { cwd: source, env: { ...env, ...overrides } },
    );
  const build = (overrides = {}) => {
    const output = path.join(root, `output-${fs.readdirSync(root).length}`);
    const result = shell('bash scripts/build-jenkins-agent-dev.sh "$1"', [output], {
      RELEASE_SHA: git('rev-parse', 'HEAD'),
      ...overrides,
    });
    return { output, result, release: path.join(output, 'release') };
  };
  const app = path.join(root, 'app');
  const runtime = path.join(root, 'runtime');
  fs.mkdirSync(app);
  fs.mkdirSync(runtime);
  fs.writeFileSync(path.join(app, '.env'), 'ALTFLOW_DATABASE_URL=postgres://fixture\n');
  const deploy = (release, overrides = {}) => {
    const diagnostic = path.join(root, `diagnostic-${fs.readdirSync(root).length}`);
    fs.mkdirSync(diagnostic, { mode: 0o700 });
    const result = shell(
      'umask 077; diagnostic="$1"; source scripts/deploy-jenkins-agent-dev.sh; deploy_jenkins_dev "$2" "$3" "$4" "$5"',
      [diagnostic, release, git('rev-parse', 'HEAD'), app, runtime],
      overrides,
    );
    return { ...result, diagnostic };
  };
  const state = () => JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  return { root, source, app, runtime, write, git, commit, build, deploy, state, stateFile, env, boundary, shell };
}

module.exports = { fixture, run, repository, bash, dockerRepository, posix };
