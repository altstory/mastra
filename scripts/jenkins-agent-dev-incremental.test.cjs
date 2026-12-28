const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { fixture } = require('./test-utils/jenkins-agent-dev-incremental.cjs');

const builds = state => state.calls.filter(call => call[0] === 'buildx' && call[1] === 'build');
const starts = state => state.calls.filter(call => call[0] === 'run' && !call.includes('--rm'));
const publishes = state => state.calls.filter(call => call.includes('scripts/publish-content.mjs'));
const mustBuild = f => {
  const built = f.build();
  assert.equal(built.result.status, 0, built.result.stderr);
  return built;
};
const mustDeploy = (f, release, env) => {
  const result = f.deploy(release, env);
  assert.equal(result.status, 0, result.stderr);
  return result;
};

test('真实 Git 提交的代码更新只重建源码层，内容更新不重建镜像，锁文件更新重建依赖', { timeout: 120000 }, t => {
  const f = fixture(t);
  mustBuild(f);
  assert.equal(builds(f.state()).length, 2);
  f.write('apps/altflow/src/mastra/index.ts', 'export const version = 2;\n');
  f.commit();
  mustBuild(f);
  assert.equal(builds(f.state()).length, 3);
  f.write('apps/altflow/skills/example/SKILL.md', 'content-v2\n');
  f.commit();
  const content = mustBuild(f);
  assert.equal(builds(f.state()).length, 3);
  assert.equal(
    fs.readFileSync(path.join(content.release, 'apps/altflow/skills/example/SKILL.md'), 'utf8'),
    'content-v2\n',
  );
  f.write('pnpm-lock.yaml', 'lockfileVersion: 9.0\n# changed\n');
  f.commit();
  mustBuild(f);
  assert.equal(builds(f.state()).length, 5);
  for (const build of builds(f.state())) {
    assert.equal(build.includes('--cache-to'), build[build.indexOf('--target') + 1] === 'dev-deps-release');
    assert.equal(build.includes('--secret'), false);
  }
  assert.ok(Object.keys(f.state().images).every(ref => !ref.includes(':flow-') && !ref.includes('/harness-prod:')));
});

test('ACR 认证失败不能伪装成缓存未命中并继续构建', t => {
  const f = fixture(t);
  const { result } = f.build({ TEST_AUTH_FAILURE: '1' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /无法确认 ACR/);
  assert.equal(builds(f.state()).length, 0);
});

test('Dev 构建入口拒绝 Prod 仓库，部署命令拒绝非 Dev 路径', t => {
  const f = fixture(t);
  const built = f.build({ ACR_IMAGE: 'altstory-registry.cn-beijing.cr.aliyuncs.com/altflow/harness-prod' });
  assert.notEqual(built.result.status, 0);
  const deployed = f.shell('bash scripts/deploy-jenkins-agent-dev.sh unused "$1" /apps/prod /var/lib/prod', [
    f.git('rev-parse', 'HEAD'),
  ]);
  assert.notEqual(deployed.status, 0);
  assert.match(deployed.stderr, /拒绝非 Dev/);
  assert.equal(f.state().calls.length, 0);
});

test('无变化发布不拉取、不发布内容、不重启；内容更新只写共享内容，代码更新只更换容器', { timeout: 120000 }, t => {
  const f = fixture(t);
  const first = mustBuild(f);
  mustDeploy(f, first.release);
  const id = f.state().container.image;
  const before = f.state().calls.length;
  mustDeploy(f, first.release);
  assert.equal(
    f
      .state()
      .calls.slice(before)
      .some(call => ['pull', 'run', 'stop', 'rm'].includes(call[0])),
    false,
  );
  f.write('apps/altflow/skills/example/SKILL.md', 'content-v2\n');
  f.commit();
  mustDeploy(f, mustBuild(f).release);
  assert.equal(f.state().container.image, id);
  assert.equal(starts(f.state()).length, 1);
  assert.equal(publishes(f.state()).length, 2);
  f.write('apps/altflow/src/mastra/index.ts', 'export const version = 2;\n');
  f.commit();
  mustDeploy(f, mustBuild(f).release);
  assert.notEqual(f.state().container.image, id);
  assert.equal(starts(f.state()).length, 2);
  assert.equal(publishes(f.state()).length, 2);
  const ledger = fs.readFileSync(path.join(f.app, '.jenkins-dev-release'), 'utf8');
  assert.ok(ledger.includes(f.state().container.image));
  assert.equal(fs.existsSync(path.join(f.app, '.flow-release')), false);
});

for (const failure of ['TEST_PUBLISH_FAILURE', 'TEST_TRACE_FAILURE']) {
  test(`${failure} 时保持旧容器，保留失败诊断并且不更新成功台账`, { timeout: 120000 }, t => {
    const f = fixture(t);
    mustDeploy(f, mustBuild(f).release);
    const old = f.state().container.image;
    const ledger = fs.readFileSync(path.join(f.app, '.jenkins-dev-release'), 'utf8');
    if (failure === 'TEST_TRACE_FAILURE') fs.appendFileSync(path.join(f.app, '.env'), 'ALTFLOW_TRACE_STORE=postgres\n');
    f.write('apps/altflow/scripts/publish-content.mjs', '// changed\n');
    f.commit();
    const next = mustBuild(f);
    const result = f.deploy(next.release, { [failure]: '1' });
    assert.notEqual(result.status, 0);
    assert.equal(f.state().container.image, old);
    assert.equal(fs.readFileSync(path.join(f.app, '.jenkins-dev-release'), 'utf8'), ledger);
    assert.ok(fs.readdirSync(result.diagnostic).some(file => file.endsWith('.log')));
    assert.equal(result.stdout.includes('private publisher error'), false);
    assert.equal(Object.keys(f.state().recoveryContainers ?? {}).length, 0);
    assert.equal(fs.existsSync(path.join(result.diagnostic, 'container.inspect')), false);
  });
}

test('启动失败回滚旧镜像，旧启动程序不会重新播种，失败版本不能写成功台账', { timeout: 120000 }, t => {
  const f = fixture(t);
  mustDeploy(f, mustBuild(f).release);
  const old = f.state().container.image;
  const ledger = fs.readFileSync(path.join(f.app, '.jenkins-dev-release'), 'utf8');
  f.write('apps/altflow/src/mastra/index.ts', 'export const version = 2;\n');
  f.commit();
  const result = f.deploy(mustBuild(f).release, { TEST_UNHEALTHY: '1' });
  assert.notEqual(result.status, 0);
  assert.equal(f.state().container.image, old);
  assert.equal(f.state().container.config, 'rollback');
  assert.equal(fs.readFileSync(path.join(f.app, '.jenkins-dev-release'), 'utf8'), ledger);
  assert.equal(publishes(f.state()).length, 1);
  assert.ok(fs.existsSync(path.join(result.diagnostic, 'container.log')));
});

for (const failure of ['TEST_STOP_FAILURE', 'TEST_REMOVE_FAILURE', 'TEST_UPDATE_FAILURE']) {
  test(`${failure} 时统一恢复发布前的健康容器，保留旧配置和成功台账`, { timeout: 120000 }, t => {
    const f = fixture(t);
    mustDeploy(f, mustBuild(f).release);
    const before = f.state().container;
    const ledger = fs.readFileSync(path.join(f.app, '.jenkins-dev-release'), 'utf8');
    f.write('apps/altflow/src/mastra/index.ts', 'export const version = 2;\n');
    f.commit();
    const result = f.deploy(mustBuild(f).release, { [failure]: '1' });
    assert.notEqual(result.status, 0);
    const after = f.state().container;
    assert.ok(after, '失败后必须有恢复容器');
    assert.equal(after.image, before.image);
    assert.equal(after.running, true, '停止成功后发生错误，必须重新启动旧服务');
    assert.equal(after.health, 'healthy');
    assert.equal(after.snapshot.HostConfig.Memory, before.snapshot.HostConfig.Memory);
    assert.deepEqual(after.snapshot.Config.Env, [
      ...before.snapshot.Config.Env.filter(value => !value.startsWith('ALTFLOW_CONTENT_MANAGED=')),
      'ALTFLOW_CONTENT_MANAGED=1',
    ]);
    assert.equal(fs.readFileSync(path.join(f.app, '.jenkins-dev-release'), 'utf8'), ledger);
    assert.equal(Object.keys(f.state().recoveryContainers ?? {}).length, 0);
  });
}

for (const withHistory of [false, true]) {
  test(`同镜像配置更新失败恢复原镜像、环境和资源，不退回旧代码（历史版本=${withHistory}）`, { timeout: 120000 }, t => {
    const f = fixture(t);
    let built = mustBuild(f);
    mustDeploy(f, built.release);
    if (withHistory) {
      f.write('apps/altflow/src/mastra/index.ts', 'export const version = 2;\n');
      f.commit();
      built = mustBuild(f);
      mustDeploy(f, built.release);
    }
    const before = f.state().container;
    const ledger = fs.readFileSync(path.join(f.app, '.jenkins-dev-release'), 'utf8');
    fs.appendFileSync(path.join(f.app, '.env'), 'DEPLOYMENT_MARKER=new-configuration\n');
    const result = f.deploy(built.release, { ALTFLOW_AGENT_MEMORY_LIMIT: '5g', TEST_UNHEALTHY: '1' });
    assert.notEqual(result.status, 0);
    const after = f.state().container;
    assert.ok(after, '没有历史镜像时也必须恢复发布前的容器');
    assert.equal(after.image, before.image, '配置变更不能回退业务代码');
    assert.equal(after.health, 'healthy');
    assert.equal(after.snapshot.HostConfig.Memory, before.snapshot.HostConfig.Memory);
    assert.deepEqual(after.snapshot.HostConfig.RestartPolicy, before.snapshot.HostConfig.RestartPolicy);
    assert.equal(after.snapshot.Config.Env.includes('DEPLOYMENT_MARKER=new-configuration'), false);
    assert.equal(fs.readFileSync(path.join(f.app, '.jenkins-dev-release'), 'utf8'), ledger);
    assert.equal(Object.keys(f.state().recoveryContainers ?? {}).length, 0);
  });
}

test('保存旧配置失败时不停止旧服务，不保留包含环境凭据的 inspect 文件', { timeout: 120000 }, t => {
  const f = fixture(t);
  mustDeploy(f, mustBuild(f).release);
  const old = f.state().container;
  f.write('apps/altflow/src/mastra/index.ts', 'export const version = 2;\n');
  f.commit();
  const result = f.deploy(mustBuild(f).release, { TEST_SNAPSHOT_FAILURE: '1' });
  assert.notEqual(result.status, 0);
  assert.deepEqual(f.state().container, old);
  assert.equal(Object.keys(f.state().recoveryContainers ?? {}).length, 0);
  assert.equal(fs.existsSync(path.join(result.diagnostic, 'container.inspect')), false);
});

test('正常切换不预建恢复容器，只有新服务失败后才按旧配置创建恢复容器', { timeout: 120000 }, t => {
  const f = fixture(t);
  mustDeploy(f, mustBuild(f).release);
  f.write('apps/altflow/src/mastra/index.ts', 'export const version = 2;\n');
  f.commit();
  mustDeploy(f, mustBuild(f).release);
  assert.equal((f.state().recoveryCreations ?? []).length, 0, '成功发布不应预建或启动恢复容器');
  const old = f.state().container;
  f.write('apps/altflow/src/mastra/index.ts', 'export const version = 3;\n');
  f.commit();
  const result = f.deploy(mustBuild(f).release, { TEST_UNHEALTHY: '1' });
  assert.notEqual(result.status, 0);
  assert.deepEqual(f.state().recoveryCreations, [{ afterSwitch: true }]);
  assert.equal(f.state().container.image, old.image);
  assert.equal(f.state().container.health, 'healthy');
  assert.equal(fs.existsSync(path.join(result.diagnostic, 'container.inspect')), false);
});

test('环境或容器资源配置变化必须重建容器；发布包校验失败不触碰容器', { timeout: 120000 }, t => {
  const f = fixture(t);
  const built = mustBuild(f);
  mustDeploy(f, built.release);
  mustDeploy(f, built.release, { ALTFLOW_AGENT_MEMORY_LIMIT: '5g' });
  assert.equal(starts(f.state()).length, 2);
  const before = f.state().calls.length;
  fs.appendFileSync(path.join(built.release, 'release.txt'), 'tampered\n');
  const result = f.deploy(built.release);
  assert.notEqual(result.status, 0);
  assert.equal(f.state().calls.length, before);
});

test('容器查询失败不能当作没有容器，未获得发布锁不能更新服务', { timeout: 120000 }, t => {
  const f = fixture(t);
  const built = mustBuild(f);
  mustDeploy(f, built.release);
  const before = f.state().calls.length;
  const ledger = fs.readFileSync(path.join(f.app, '.jenkins-dev-release'), 'utf8');
  for (const env of [{ TEST_LIST_FAILURE: '1' }, { TEST_LOCK_FAILURE: '1' }]) {
    assert.notEqual(f.deploy(built.release, env).status, 0);
  }
  assert.equal(
    f
      .state()
      .calls.slice(before)
      .some(call => ['pull', 'run', 'stop', 'rm'].includes(call[0])),
    false,
  );
  assert.equal(fs.readFileSync(path.join(f.app, '.jenkins-dev-release'), 'utf8'), ledger);
});

test('旧镜像启动入口不受支持时，在发布内容和停止旧容器之前中止', { timeout: 120000 }, t => {
  const f = fixture(t);
  mustDeploy(f, mustBuild(f).release);
  const old = f.state().container.image;
  fs.writeFileSync(path.join(f.env.TEST_LAUNCHER_ROOT, 'start-built.mjs'), '// unsupported launcher\n');
  f.write('apps/altflow/src/mastra/index.ts', 'export const version = 2;\n');
  f.commit();
  const result = f.deploy(mustBuild(f).release);
  assert.notEqual(result.status, 0);
  assert.equal(f.state().container.image, old);
  assert.equal(publishes(f.state()).length, 1);
  assert.equal(starts(f.state()).length, 1);
});

test('数据库恢复后可强制重新发布共享内容，容器保持运行', { timeout: 120000 }, t => {
  const f = fixture(t);
  const built = mustBuild(f);
  mustDeploy(f, built.release);
  mustDeploy(f, built.release, { ALTFLOW_FORCE_CONTENT_PUBLISH: '1' });
  assert.equal(publishes(f.state()).length, 2);
  assert.equal(starts(f.state()).length, 1);
});

test('按 digest 拉取的旧镜像也要清理，保留当前、上一健康版本和停止容器引用', { timeout: 120000 }, t => {
  const f = fixture(t);
  mustDeploy(f, mustBuild(f).release);
  const oldest = f.state().container.image;
  f.write('apps/altflow/src/mastra/index.ts', 'export const version = 2;\n');
  f.commit();
  mustDeploy(f, mustBuild(f).release);
  const previous = f.state().container.image;
  const held = f.state();
  held.otherContainers = [{ id: 'stopped', image: oldest }];
  fs.writeFileSync(f.stateFile, JSON.stringify(held));
  f.write('apps/altflow/src/mastra/index.ts', 'export const version = 3;\n');
  f.commit();
  const latest = mustBuild(f);
  mustDeploy(f, latest.release);
  assert.ok(Object.values(f.state().local).some(item => item.id === oldest));
  const released = f.state();
  released.otherContainers = [];
  fs.writeFileSync(f.stateFile, JSON.stringify(released));
  mustDeploy(f, latest.release);
  const local = Object.values(f.state().local).map(item => item.id);
  assert.equal(local.includes(oldest), false);
  assert.ok(local.includes(previous));
  assert.ok(local.includes(f.state().container.image));
});
