const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const repository = path.resolve(__dirname, '..');
const remoteScript = path.join(__dirname, 'deploy-jenkins-agent-prod.sh').replaceAll('\\', '/');
const rolloutScript = path.join(__dirname, 'rollout-jenkins-agent-prod.sh').replaceAll('\\', '/');
const jenkinsfile = fs.readFileSync(path.join(repository, 'Jenkinsfile.prod'), 'utf8').replaceAll('\r\n', '\n');
const buildShell = jenkinsfile
  .slice(jenkinsfile.indexOf("stage('Build and push Agent image')"))
  .match(/sh '''([\s\S]*?)'''/)[1];
const imageRepository = 'altstory-registry.cn-beijing.cr.aliyuncs.com/altflow/harness-prod';
const image = `${imageRepository}@sha256:${'a'.repeat(64)}`;
const oldId = `sha256:${'b'.repeat(64)}`;
const oldDigest = `altstory-registry.cn-beijing.cr.aliyuncs.com/altflow/altflow-agent@sha256:${'1'.repeat(64)}`;
const newId = `sha256:${'c'.repeat(64)}`;
const staleId = `sha256:${'d'.repeat(64)}`;
const heldId = `sha256:${'e'.repeat(64)}`;
const externalId = `sha256:${'f'.repeat(64)}`;
const nginxConfig = `upstream other_service { server 127.0.0.1:3000; }
upstream harness_agent_backend {
    zone harness_agent_backend 64k;
    least_conn;
    server 127.0.0.1:4111 max_fails=3 fail_timeout=10s;
    server 127.0.0.1:4112 max_fails=3 fail_timeout=10s;
    keepalive 16;
}
server { listen 80; }
`;

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-prod-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const config = { services: {} };
  const containers = {};
  for (const [service, name, port, runtime] of [
    ['agent-1', 'altflow-agent', '4111', '/var/lib/altflow'],
    ['agent-2', 'altflow-agent-2', '4112', '/var/lib/altflow-replica-2'],
  ]) {
    const health = ['CMD-SHELL', `curl --fail http://127.0.0.1:${port}/health`];
    config.services[service] = {
      container_name: name,
      image: `${imageRepository}:previous`,
      network_mode: 'host',
      mem_limit: '3221225472',
      memswap_limit: '3221225472',
      environment: {
        STUDIO_PORT: port,
        ALTFLOW_RUNTIME_ROOT: '/var/lib/altflow',
        PRIVATE_TOKEN: 'never-log-this',
        ALTFLOW_DATABASE_URL: 'postgres://fixture',
      },
      volumes: [{ type: 'bind', source: runtime, target: '/var/lib/altflow' }],
      healthcheck: { test: health },
    };
    containers[name] = {
      Id: name,
      Image: oldId,
      Config: {
        Image: `${imageRepository}:previous`,
        Labels: { 'com.docker.compose.project': 'altflow', 'com.docker.compose.service': service },
        Healthcheck: { Test: health },
        Env: ['PRIVATE_TOKEN=never-log-this', 'ALTFLOW_DATABASE_URL=postgres://fixture'],
        Entrypoint: ['/bin/sh', '/opt/mastra/scripts/altflow-agent-entrypoint.sh'],
        WorkingDir: '/opt/mastra/apps/altflow',
      },
      State: { Status: 'running', Health: { Status: 'healthy' } },
      HostConfig: { NetworkMode: 'host', Memory: 3221225472, MemorySwap: 3221225472 },
      Mounts: [{ Type: 'bind', Source: runtime, Destination: '/var/lib/altflow', RW: true }],
    };
  }
  fs.writeFileSync(path.join(root, 'compose.yaml'), JSON.stringify(config));
  fs.writeFileSync(path.join(root, '.env'), 'PRIVATE_TOKEN=never-log-this\n');
  fs.writeFileSync(path.join(root, 'nginx.conf'), nginxConfig);
  const state = {
    containers,
    images: {
      [oldId]: { Id: oldId, RepoTags: [`${imageRepository}:previous`], RepoDigests: [oldDigest] },
      [newId]: { Id: newId, RepoTags: [`${imageRepository}:latest`], RepoDigests: [image] },
    },
    events: [],
    clock: 0,
  };
  fs.writeFileSync(path.join(root, 'docker.json'), JSON.stringify(state));
  fs.writeFileSync(
    path.join(root, 'content.json'),
    JSON.stringify({ knowledge: 'old', skills: 'old', publications: [] }),
  );
  for (const [id, version] of [
    [oldId, 'old'],
    [newId, 'new'],
  ]) {
    const app = path.join(root, 'image-apps', id.slice(7));
    for (const directory of ['scripts', 'src/mastra', '.mastra/output', 'node_modules/tsx'])
      fs.mkdirSync(path.join(app, directory), { recursive: true });
    for (const file of [
      'start-built.mjs',
      'scripts/environment.mjs',
      'scripts/prepare-references.mjs',
      'scripts/publish-content.mjs',
    ]) {
      fs.copyFileSync(path.join(repository, 'apps/altflow', file), path.join(app, file));
    }
    // 数据库和 HTTP 服务是外部边界；启动器、内容发布入口和两个子进程均执行实际源码。
    fs.writeFileSync(
      path.join(app, 'src/mastra/content-storage.ts'),
      'export function contentDatabaseUrl() { return process.env.ALTFLOW_DATABASE_URL; }',
    );
    fs.writeFileSync(path.join(app, 'node_modules/tsx/package.json'), '{"type":"module","exports":"./index.mjs"}');
    fs.writeFileSync(path.join(app, 'node_modules/tsx/index.mjs'), '');
    for (const [file, field] of [
      ['import-library.mjs', 'knowledge'],
      ['publish-creator-skills.mjs', 'skills'],
    ]) {
      fs.writeFileSync(
        path.join(app, 'scripts', file),
        `import fs from 'node:fs'; const p=process.env.CONTENT_STATE; const s=JSON.parse(fs.readFileSync(p)); s.${field}=${JSON.stringify(version)}; s.publications.push(${JSON.stringify(`${version}:${field}`)}); fs.writeFileSync(p,JSON.stringify(s));`,
      );
    }
    fs.writeFileSync(
      path.join(app, '.mastra/output/index.mjs'),
      "if(process.env.MASTRA_BACKUP_RUNTIME!=='true')throw Error('startup environment missing');",
    );
  }
  fs.writeFileSync(path.join(root, 'boundary.cjs'), boundarySource);
  const bin = path.join(root, 'bin');
  fs.mkdirSync(bin);
  for (const command of ['docker', 'nginx', 'curl', 'ss', 'date']) {
    fs.writeFileSync(
      path.join(bin, command),
      '#!/usr/bin/env bash\nexec node "$FIXTURE_ROOT/boundary.cjs" ' +
        (command === 'date' ? 'clock' : command) +
        ' "$@"\n',
      { mode: 0o755 },
    );
  }

  fs.writeFileSync(
    path.join(root, 'boundary.sh'),
    `if command -v cygpath >/dev/null; then
  export ALTFLOW_PROD_APP_DIR="$(cygpath -u "$ALTFLOW_PROD_APP_DIR")"
  export ALTFLOW_PROD_NGINX_FILE="$(cygpath -u "$ALTFLOW_PROD_NGINX_FILE")"
fi
export PATH="$FIXTURE_ROOT/bin:$PATH"
df() { printf 'Filesystem 1024-blocks Used Available Capacity Mounted\\nfixture 20000000 0 10000000 0%% /\\n'; }
flock() { return 0; }
sleep() { :; }
if [ -n "\${ALTFLOW_PROD_JQ_BIN:-}\${ALTFLOW_PROD_JQ_JS:-}" ]; then
  jq() {
    local args=() arg
    for arg in "$@"; do
      if command -v cygpath >/dev/null && [[ "$arg" == /* && -e "$arg" ]]; then arg="$(cygpath -m "$arg")"; fi
      args+=("$arg")
    done
    if [ -n "\${ALTFLOW_PROD_JQ_JS:-}" ]; then
      MSYS2_ARG_CONV_EXCL='*' node "$ALTFLOW_PROD_JQ_JS" "\${args[@]}"
    else
      MSYS2_ARG_CONV_EXCL='*' "$ALTFLOW_PROD_JQ_BIN" --binary "\${args[@]}"
    fi
  }
fi
[[ "$(jq --version)" == jq-* ]] || { printf '测试需要可运行的 jq\\n' >&2; exit 97; }
`,
  );
  return {
    root,
    read: () => JSON.parse(fs.readFileSync(path.join(root, 'docker.json'), 'utf8')),
    update: mutate => {
      const state = JSON.parse(fs.readFileSync(path.join(root, 'docker.json'), 'utf8'));
      mutate(state);
      fs.writeFileSync(path.join(root, 'docker.json'), JSON.stringify(state));
    },
    run: (action, service = '') => {
      const result = spawnSync(
        process.env.ALTFLOW_BASH_BIN || 'bash',
        [
          '--noprofile',
          '--norc',
          '-p',
          '-c',
          'source "$1"; shift; source "$@"',
          'test',
          path.join(root, 'boundary.sh').replaceAll('\\', '/'),
          remoteScript,
          action,
          'release-1',
          image,
          service,
        ],
        {
          cwd: repository,
          encoding: 'utf8',
          timeout: 90000,
          env: {
            ...process.env,
            FIXTURE_ROOT: root.replaceAll('\\', '/'),
            ALTFLOW_PROD_APP_DIR: root.replaceAll('\\', '/'),
            ALTFLOW_PROD_NGINX_FILE: path.join(root, 'nginx.conf').replaceAll('\\', '/'),
            ALTFLOW_PROD_HEALTH_TIMEOUT: '6',
            ALTFLOW_PROD_STOP_TIMEOUT: '45',
          },
        },
      );
      assert.ifError(result.error);
      assert.ok(!`${result.stdout}${result.stderr}`.includes('never-log-this'), '不能输出环境或凭据');
      return result;
    },
  };
}

// 使用真实 Bash、jq、文件和生产入口；只模拟本机没有的 Docker/Nginx/SSH 与操作系统命令边界。
const boundarySource = `const fs=require('node:fs'); const path=require('node:path'); const {spawnSync}=require('node:child_process');
const root=process.env.FIXTURE_ROOT; const statePath=path.join(root,'docker.json');
const s=JSON.parse(fs.readFileSync(statePath)); const [tool,...a]=process.argv.slice(2);
const out=x=>process.stdout.write(typeof x==='string'?x+'\\n':JSON.stringify(x)+'\\n');
const save=()=>fs.writeFileSync(statePath,JSON.stringify(s));
const fail=()=>{process.stderr.write(('x'.repeat(s.largeError?100000:0))+'fixture failure never-log-this short-token=abc\\n',()=>{save();process.exit(71);});};
const repo=${JSON.stringify(imageRepository)}, newId=${JSON.stringify(newId)};
const findImage=ref=>s.images[ref]||Object.values(s.images).find(i=>(i.RepoTags||[]).includes(ref)||(i.RepoDigests||[]).includes(ref));
const nodeRun=(app,args,input)=>{
  const child=spawnSync(process.execPath,args,{cwd:app,input,encoding:'utf8',env:{...process.env,ALTFLOW_MODELHUB_API_KEY:'never-log-this',ALTFLOW_DATABASE_URL:'postgres://fixture',ALTFLOW_RUNTIME_ROOT:path.join(app,'runtime'),CONTENT_STATE:path.join(root,'content.json')}});
  if(child.stdout)process.stdout.write(child.stdout);if(child.stderr)process.stderr.write(child.stderr);if(child.error||child.status!==0)fail();
};
if(tool==='clock'){s.clock+=5; out(s.clock);}
else if(tool==='ss'){if(s.busy&&a.includes('sport'))out('ESTAB in-flight-request');}
else if(tool==='nginx'){
  s.events.push({tool,args:a});
  if(a.includes('reload')&&s.editNginx){fs.appendFileSync(path.join(root,'nginx.conf'),'# concurrent edit\\n');s.editNginx=false;}
}
else if(tool==='curl'){s.events.push({tool,url:a.at(-1)});if(s.curlFailure)fail();}
else if(tool==='docker'){
  if(a[0]==='info')out(root);
  else if(a[0]==='compose'){
    const config=JSON.parse(fs.readFileSync(path.join(root,'compose.yaml')));
    const overridePath=path.join(root,'compose.override.yaml');
    if(fs.existsSync(overridePath)){const o=JSON.parse(fs.readFileSync(overridePath));for(const [k,v]of Object.entries(o.services)){const volumes=new Map(config.services[k].volumes.map(v=>[v.target,v]));for(const volume of v.volumes||[])volumes.set(volume.target,volume);Object.assign(config.services[k],v,{volumes:[...volumes.values()]});}}
    if(a.includes('config'))out(config);
    else if(a.includes('stop')){
      s.events.push({tool:'stop',service:a.at(-1),args:a,nginx:fs.readFileSync(path.join(root,'nginx.conf'),'utf8')});
      if(s.stopFailure)fail();
    }
    else if(a.includes('up')){
      const service=a.at(-1),v=config.services[service],i=findImage(v.image);if(!i)throw Error('image missing');
      s.events.push({tool:'up',service,image:i.Id,nginx:fs.readFileSync(path.join(root,'nginx.conf'),'utf8'),args:a});
      const c=s.containers[v.container_name];c.Image=i.Id;c.Config.Image=v.image;
      c.Mounts=v.volumes.map(v=>({Type:v.type,Source:v.source,Destination:v.target,RW:!v.read_only}));
      const app=path.join(root,'running',v.container_name);fs.rmSync(app,{recursive:true,force:true});fs.cpSync(path.join(root,'image-apps',i.Id.slice(7)),app,{recursive:true});
      const launcher=v.volumes.find(v=>v.target==='/opt/mastra/apps/altflow/start-built.mjs');
      if(launcher){let source=launcher.source;if(process.platform==='win32')source=source.replace(/^\\/([a-z])\\//i,'$1:/');fs.copyFileSync(source,path.join(app,'start-built.mjs'));}
      nodeRun(app,['start-built.mjs','--skip-build']);
      c.State.Health.Status=s.badNew&&i.Id===newId?'unhealthy':'healthy';
      if(s.failUp&&i.Id===newId)fail();
    }else throw Error('unexpected compose '+a);
  }else if(a[0]==='container'&&a[1]==='inspect'){
    if(s.inspectFailure)fail();
    out(a.slice(2).map(n=>{if(!s.containers[n])throw Error('missing container');return s.containers[n];}));
  }else if(a[0]==='container'&&a[1]==='ls')out(Object.keys(s.containers).join('\\n'));
  else if(a[0]==='manifest'&&a[1]==='inspect'){s.events.push({tool:'manifest',ref:a[2]});if(s.manifestFailure||!findImage(a[2]))fail();out({schemaVersion:2});}
  else if(a[0]==='run'){
    const ref=a.find(v=>findImage(v));if(!ref)fail();const i=findImage(ref),app=path.join(root,'image-apps',i.Id.slice(7));
    if(a.includes('--input-type=module')){s.events.push({tool:'launcher',image:i.Id});nodeRun(app,['--input-type=module'],fs.readFileSync(0,'utf8'));}
    else if(a.includes('scripts/publish-content.mjs')){s.events.push({tool:'publish',image:i.Id,args:a});let envFile=a[a.indexOf('--env-file')+1];if(process.platform==='win32')envFile=envFile.replace(/^\\/([a-z])\\//i,'$1:/');const env=fs.readFileSync(envFile,'utf8');if(!env.includes('ALTFLOW_DATABASE_URL=postgres://fixture')||!env.includes('PRIVATE_TOKEN=never-log-this'))throw Error('wrong publisher environment');if(s.publishFailure)fail();nodeRun(app,['--import','tsx','scripts/publish-content.mjs']);}
    else throw Error('unexpected run '+a);
  }
  else if(a[0]==='logs'){s.events.push({tool:'logs',image:s.containers[a.at(-1)].Image});out(('L'.repeat(s.largeError?100000:0))+'failed container never-log-this short-token=abc');}
  else if(a[0]==='image'&&a[1]==='pull'){s.events.push({tool:'pull',ref:a[2]});if(s.pullFailure)fail();}
  else if(a[0]==='image'&&a[1]==='inspect'){const i=findImage(a[2]);if(!i)fail();out([i]);}
  else if(a[0]==='image'&&a[1]==='tag'){const i=findImage(a[2]);if(!i)fail();i.RepoTags=[...(i.RepoTags||[]),a[3]];}
  else if(a[0]==='image'&&a[1]==='ls')out(Object.keys(s.images).join('\\n'));
  else if(a[0]==='image'&&a[1]==='rm'){
    const ref=a[2],i=findImage(ref);if(!i)fail();s.events.push({tool:'rm',ref});
    if(s.removeFailure)fail();
    i.RepoTags=(i.RepoTags||[]).filter(t=>t!==ref);
    if(ref===i.Id||!i.RepoTags.length)delete s.images[i.Id];
  }else throw Error('unexpected docker '+a);
}else throw Error('unexpected boundary '+tool);
save();
`;

function success(result) {
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
}

function prepare(f) {
  success(f.run('prepare'));
  bootstrap(f);
  success(f.run('publish'));
  f.update(s => {
    s.events = [];
  });
}

function bootstrap(f) {
  success(f.run('bootstrap', 'agent-1'));
  success(f.run('bootstrap', 'agent-2'));
}

test('首次接管必须先让两个旧副本隔离内容发布，才能写入共享数据库', t => {
  const f = fixture(t);
  success(f.run('prepare'));
  assert.notEqual(f.run('publish').status, 0, '旧副本仍可重新播种时禁止发布新内容');
  success(f.run('bootstrap', 'agent-1'));
  assert.notEqual(f.run('publish').status, 0);
  success(f.run('bootstrap', 'agent-2'));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(f.root, 'content.json'))).publications, []);
  success(f.run('publish'));
  assert.deepEqual(
    f
      .read()
      .events.filter(e => e.tool === 'up')
      .map(e => e.image),
    [oldId, oldId],
  );
});

test('已接管的旧副本在下次发布只校验启动器，不重复摘流重建', t => {
  const f = fixture(t);
  success(f.run('prepare'));
  bootstrap(f);
  success(f.run('abort'));
  f.update(s => {
    s.events = [];
  });
  success(f.run('prepare'));
  bootstrap(f);
  assert.ok(!f.read().events.some(e => e.tool === 'up'));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(f.root, 'content.json'))).publications, []);
});

test('回归：共享内容独立发布一次，发布前拒绝滚动更新', t => {
  const f = fixture(t);
  success(f.run('prepare'));
  assert.notEqual(f.run('rollout', 'agent-1').status, 0);
  assert.ok(!f.read().events.some(e => e.tool === 'up'));
  bootstrap(f);
  success(f.run('publish'));
  assert.notEqual(f.run('publish').status, 0);
  const content = JSON.parse(fs.readFileSync(path.join(f.root, 'content.json')));
  assert.deepEqual(content, { knowledge: 'new', skills: 'new', publications: ['new:knowledge', 'new:skills'] });
  success(f.run('rollout', 'agent-1'));
  f.update(s => {
    s.badNew = true;
  });
  assert.notEqual(f.run('rollout', 'agent-2').status, 0);
  assert.equal(f.read().containers['altflow-agent'].Image, newId);
  assert.equal(f.read().containers['altflow-agent-2'].Image, oldId);
  assert.deepEqual(
    JSON.parse(fs.readFileSync(path.join(f.root, 'content.json'))),
    content,
    '旧镜像实际启动后不得重写共享内容',
  );
});

test('内容发布容器按实际堆需求分配 2 GiB 内存', t => {
  const f = fixture(t);
  success(f.run('prepare'));
  bootstrap(f);
  f.update(s => {
    s.events = [];
  });
  success(f.run('publish'));
  const publish = f.read().events.find(e => e.tool === 'publish');
  assert.ok(publish);
  assert.equal(publish.args[publish.args.indexOf('--memory') + 1], '2g');
  assert.equal(publish.args[publish.args.indexOf('--memory-swap') + 1], '2g');
  assert.ok(publish.args.includes('NODE_OPTIONS=--max-old-space-size=1536'));
});

test('回归：回滚持久化可拉取的旧 digest，不使用本地 rollback 标签', t => {
  const f = fixture(t);
  prepare(f);
  f.update(s => {
    s.failUp = true;
  });
  assert.notEqual(f.run('rollout', 'agent-1').status, 0);
  const override = JSON.parse(fs.readFileSync(path.join(f.root, 'compose.override.yaml')));
  assert.match(override.services['agent-1'].image, /@sha256:[a-f0-9]{64}$/);
  assert.equal(override.services['agent-1'].image, oldDigest);
  assert.equal(f.read().containers['altflow-agent'].Image, oldId);
});

test('回归：失败日志在回滚前采集，临时目录删除后仍保留脱敏诊断', t => {
  const f = fixture(t);
  fs.appendFileSync(path.join(f.root, '.env'), 'SHORT_TOKEN=abc\nEMPTY_TOKEN=""\n');
  prepare(f);
  f.update(s => {
    s.failUp = true;
    s.largeError = true;
  });
  assert.notEqual(f.run('rollout', 'agent-1').status, 0);
  const directory = path.join(f.root, '.jenkins-prod/diagnostics/rollout-agent-1');
  assert.ok(fs.existsSync(path.join(directory, 'summary.json')));
  assert.ok(fs.existsSync(path.join(directory, 'container.log')));
  for (const file of fs.readdirSync(directory)) {
    const data = fs.readFileSync(path.join(directory, file));
    assert.ok(data.length <= 65536);
    assert.ok(!data.toString().includes('never-log-this'));
    assert.ok(!data.toString().includes('short-token=abc'));
    if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(directory, file)).mode & 0o777, 0o600);
  }
  assert.ok(fs.readFileSync(path.join(directory, 'original.error'), 'utf8').includes('[REDACTED]'));
  assert.ok(fs.readFileSync(path.join(directory, 'container.log'), 'utf8').includes('[REDACTED]'));
  const events = f.read().events;
  assert.equal(events.find(e => e.tool === 'logs').image, newId);
  assert.ok(events.findIndex(e => e.tool === 'logs') < events.findLastIndex(e => e.tool === 'up'));
  assert.equal(JSON.parse(fs.readFileSync(path.join(directory, 'summary.json'))).recovery, 'restored');
  assert.ok(!fs.readdirSync(path.join(f.root, '.jenkins-prod')).some(name => name.startsWith('work.')));
});

for (const failure of ['missingDigest', 'unreachableDigest', 'unknownLauncher']) {
  test(`回滚预备条件 ${failure} 不成立时，在摘流和发布内容前中止`, t => {
    const f = fixture(t);
    if (failure === 'unknownLauncher') {
      fs.writeFileSync(
        path.join(f.root, 'image-apps', oldId.slice(7), 'start-built.mjs'),
        'throw Error("unknown launcher");',
      );
    } else {
      f.update(s => {
        if (failure === 'missingDigest') s.images[oldId].RepoDigests = [];
        else s.manifestFailure = true;
      });
    }
    assert.notEqual(f.run('prepare').status, 0);
    assert.ok(!f.read().events.some(e => e.tool === 'up' || e.tool === 'publish'));
    assert.equal(fs.readFileSync(path.join(f.root, 'nginx.conf'), 'utf8'), nginxConfig);
    assert.ok(!fs.existsSync(path.join(f.root, 'compose.override.yaml')));
  });
}

test('内容发布失败时禁止更新副本，并保留发布日志且拒绝同会话重试', t => {
  const f = fixture(t);
  success(f.run('prepare'));
  bootstrap(f);
  f.update(s => {
    s.events = [];
  });
  f.update(s => {
    s.publishFailure = true;
  });
  assert.notEqual(f.run('publish').status, 0);
  assert.notEqual(f.run('publish').status, 0);
  assert.notEqual(f.run('rollout', 'agent-1').status, 0);
  assert.ok(!f.read().events.some(e => e.tool === 'up'));
  assert.equal(f.read().events.filter(e => e.tool === 'publish').length, 1);
  assert.ok(fs.existsSync(path.join(f.root, '.jenkins-prod/diagnostics/publish-host/summary.json')));
});

test('按 agent-1、agent-2 摘流更新，只改镜像并保持 env/数据/资源和 Nginx', t => {
  const f = fixture(t);
  const original = fs.readFileSync(path.join(f.root, 'compose.yaml'), 'utf8');
  prepare(f);
  success(f.run('rollout', 'agent-1'));
  assert.equal(f.read().containers['altflow-agent-2'].Image, oldId);
  success(f.run('rollout', 'agent-2'));
  success(f.run('verify'));
  success(f.run('finalize'));
  assert.equal(fs.readFileSync(path.join(f.root, 'compose.yaml'), 'utf8'), original);
  assert.equal(fs.readFileSync(path.join(f.root, '.env'), 'utf8'), 'PRIVATE_TOKEN=never-log-this\n');
  assert.equal(fs.readFileSync(path.join(f.root, 'nginx.conf'), 'utf8'), nginxConfig);
  const ups = f.read().events.filter(e => e.tool === 'up');
  assert.deepEqual(
    ups.map(e => e.service),
    ['agent-1', 'agent-2'],
  );
  for (const [i, up] of ups.entries()) {
    assert.ok(up.nginx.includes(`127.0.0.1:${4111 + i} max_fails=3 fail_timeout=10s down;`));
    assert.ok(up.args.includes('--no-deps') && up.args.includes('--no-build'));
    assert.equal(up.image, newId);
  }
  const ledger = JSON.parse(fs.readFileSync(path.join(f.root, '.jenkins-prod/images.json')));
  assert.deepEqual(ledger.current, [newId]);
  assert.deepEqual(ledger.previous, [oldId]);
});

for (const failure of ['badNew', 'failUp']) {
  test(`新副本 ${failure} 时回滚当前副本，原镜像健康后恢复流量`, t => {
    const f = fixture(t);
    prepare(f);
    f.update(s => {
      s[failure] = true;
    });
    const result = f.run('rollout', 'agent-1');
    assert.notEqual(result.status, 0);
    assert.equal(f.read().containers['altflow-agent'].Image, oldId);
    assert.equal(f.read().containers['altflow-agent-2'].Image, oldId);
    assert.equal(fs.readFileSync(path.join(f.root, 'nginx.conf'), 'utf8'), nginxConfig);
    assert.ok(!fs.existsSync(path.join(f.root, '.jenkins-prod/pending.json')));
    assert.deepEqual(
      f
        .read()
        .events.filter(e => e.tool === 'up')
        .map(e => e.image),
      [newId, oldId],
    );
    assert.ok(!f.read().events.some(e => e.tool === 'rm'));
  });
}

test('存在长期会话订阅时交应用优雅停机，不等待连接自然断开', t => {
  const f = fixture(t);
  prepare(f);
  f.update(s => {
    s.busy = true;
  });
  success(f.run('rollout', 'agent-1'));
  const stop = f.read().events.find(e => e.tool === 'stop');
  const up = f.read().events.find(e => e.tool === 'up');
  assert.ok(stop && up);
  assert.equal(stop.service, 'agent-1');
  assert.ok(stop.args.includes('--timeout') && stop.args.includes('45'));
  assert.ok(stop.nginx.includes('127.0.0.1:4111 max_fails=3 fail_timeout=10s down;'));
  assert.ok(up.nginx.includes('127.0.0.1:4111 max_fails=3 fail_timeout=10s down;'));
  assert.ok(
    f.read().events.findIndex(e => e.tool === 'stop') < f.read().events.findIndex(e => e.tool === 'up'),
  );
  assert.equal(f.read().containers['altflow-agent'].Image, newId);
  assert.equal(fs.readFileSync(path.join(f.root, 'nginx.conf'), 'utf8'), nginxConfig);
});

test('应用优雅停机失败时恢复流量且不启动新镜像', t => {
  const f = fixture(t);
  prepare(f);
  f.update(s => {
    s.stopFailure = true;
  });
  assert.notEqual(f.run('rollout', 'agent-1').status, 0);
  assert.equal(f.read().containers['altflow-agent'].Image, oldId);
  assert.equal(fs.readFileSync(path.join(f.root, 'nginx.conf'), 'utf8'), nginxConfig);
  assert.ok(!f.read().events.some(e => e.tool === 'up' && e.image === newId));
});

test('容器读取失败不会被当成健康；失败前不覆盖已有配置', t => {
  const f = fixture(t);
  f.update(s => {
    s.inspectFailure = true;
  });
  assert.notEqual(f.run('prepare').status, 0);
  assert.ok(!fs.existsSync(path.join(f.root, 'compose.override.yaml')));
  assert.ok(!f.read().events.some(e => e.tool === 'pull'));
});

test('拒绝更新顺序错误、非本流水线 override、残留 journal', t => {
  const f = fixture(t);
  fs.writeFileSync(path.join(f.root, 'compose.override.yaml'), '{}');
  assert.notEqual(f.run('prepare').status, 0);
  fs.unlinkSync(path.join(f.root, 'compose.override.yaml'));
  prepare(f);
  assert.notEqual(f.run('rollout', 'agent-2').status, 0);
  fs.writeFileSync(path.join(f.root, '.jenkins-prod/pending.json'), '{}');
  assert.notEqual(f.run('abort').status, 0);
  assert.notEqual(f.run('rollout', 'agent-1').status, 0);
  assert.ok(!f.read().events.some(e => e.tool === 'up'));
});

test('发布过程中有并发 Nginx 修改时保留人工修改与回滚日志', t => {
  const f = fixture(t);
  prepare(f);
  f.update(s => {
    s.editNginx = true;
  });
  assert.notEqual(f.run('rollout', 'agent-1').status, 0);
  assert.ok(fs.readFileSync(path.join(f.root, 'nginx.conf'), 'utf8').includes('# concurrent edit'));
  assert.ok(fs.existsSync(path.join(f.root, '.jenkins-prod/pending.json')));
  assert.equal(f.read().containers['altflow-agent'].Image, oldId);
});

test('清理覆盖无标签旧镜像，同时保护上一健康版、所有容器引用和其他仓库', t => {
  const f = fixture(t);
  prepare(f);
  success(f.run('rollout', 'agent-1'));
  success(f.run('rollout', 'agent-2'));
  f.update(s => {
    s.images[staleId] = { Id: staleId, RepoTags: [], RepoDigests: [] };
    s.images[heldId] = { Id: heldId, RepoTags: [`${imageRepository}:held`], RepoDigests: [] };
    s.images[externalId] = { Id: externalId, RepoTags: ['other-service:keep'], RepoDigests: [] };
    s.containers['stopped-other'] = { Id: 'stopped-other', Image: heldId };
  });
  const ledgerPath = path.join(f.root, '.jenkins-prod/images.json');
  const ledger = JSON.parse(fs.readFileSync(ledgerPath));
  for (const id of [staleId, heldId, externalId]) ledger.owned[id] = [];
  fs.writeFileSync(ledgerPath, JSON.stringify(ledger));
  success(f.run('finalize'));
  assert.ok(!f.read().images[staleId]);
  for (const id of [oldId, newId, heldId, externalId]) assert.ok(f.read().images[id]);
  assert.deepEqual(
    f
      .read()
      .events.filter(e => e.tool === 'rm')
      .map(e => e.ref),
    [staleId],
  );
});

test('未完成本机两个副本时，finalize 不得删除任何镜像', t => {
  const f = fixture(t);
  prepare(f);
  success(f.run('rollout', 'agent-1'));
  assert.notEqual(f.run('finalize').status, 0);
  assert.ok(!f.read().events.some(e => e.tool === 'rm'));
});

// 通过实际 Shell 入口验证失败提示；仅拦截 SSH/SCP，确保错误参数不会触发远端动作。
function validationFixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'prod-validation-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return {
    root,
    run: (script, args = [], extra = {}) =>
      spawnSync(
        process.env.ALTFLOW_BASH_BIN || 'bash',
        [
          '--noprofile',
          '--norc',
          '-c',
          `
ssh() { printf 'ssh\\n' >> "$FIXTURE_ROOT/calls"; printf '%s\\n' "\${FIXTURE_REMOTE_DIR:-/tmp/altflow-prod.abcdefgh}"; }
scp() { printf 'scp\\n' >> "$FIXTURE_ROOT/calls"; }
source "$0" "$@"
`,
          script,
          ...args,
        ],
        {
          cwd: repository,
          encoding: 'utf8',
          timeout: 10000,
          env: {
            ...process.env,
            FIXTURE_ROOT: root.replaceAll('\\', '/'),
            SSH_KEY: '/tmp/fixture-private-key',
            SSH_USER: 'root',
            ACR_USERNAME: 'fixture',
            ACR_PASSWORD: 'password-value-never-log',
            RELEASE_IMAGE: image,
            RELEASE_ID: 'release-1',
            ...extra,
          },
        },
      ),
  };
}

test('部署入口校验报出失败字段，且不输出凭据或发起 SSH', t => {
  const cases = [
    ['SSH_USER', 'sensitive user'],
    ['ACR_USERNAME', 'sensitive\nusername'],
    ['ACR_USERNAME', 'sensitive\rusername'],
    ['ACR_USERNAME', 'sensitive\tusername'],
    ['ACR_USERNAME', 'sensitive\x7fusername'],
    ['RELEASE_ID', 'sensitive_release'],
    ['RELEASE_IMAGE', 'sensitive-image'],
    ['SSH_KEY', 'sensitive"key-path'],
  ];
  for (const [field, value] of cases) {
    const f = validationFixture(t);
    const result = f.run(rolloutScript, [], { [field]: value });
    assert.equal(result.status, 2);
    assert.ok(result.stderr.includes(field), `${field} 缺少校验提示`);
    assert.ok(!`${result.stdout}${result.stderr}`.includes(value));
    assert.ok(!`${result.stdout}${result.stderr}`.includes('password-value-never-log'));
    assert.ok(!fs.existsSync(path.join(f.root, 'calls')));
  }
  for (const field of ['SSH_KEY', 'SSH_USER', 'ACR_USERNAME', 'ACR_PASSWORD', 'RELEASE_IMAGE', 'RELEASE_ID']) {
    const f = validationFixture(t);
    const result = f.run(rolloutScript, [], { [field]: '' });
    assert.notEqual(result.status, 0);
    assert.ok(result.stderr.includes(field));
    assert.ok(!fs.existsSync(path.join(f.root, 'calls')));
  }
});

test('ACR 用户名通过真实远端 Shell 原样传递，特殊字符不执行且凭据不输出', t => {
  const usernames = [
    'fixture-user',
    'fixture+user@example.invalid',
    '测试账号@示例',
    'fixture user',
    "fixture'user",
    'fixture\'; printf injected > "$FIXTURE_ROOT/injected"; #',
    '$(printf injected > "$FIXTURE_ROOT/injected")',
    '`printf injected > "$FIXTURE_ROOT/injected"`',
  ];
  for (const [index, username] of usernames.entries()) {
    const f = validationFixture(t);
    const boundary = path.join(f.root, 'login-boundary.sh');
    // 执行实际 SSH 命令字符串，只替换外部动作；捕获 Docker 收到的参数和标准输入。
    fs.writeFileSync(
      boundary,
      `
ssh() {
  local host= command="\${!#}" arg
  for arg in "$@"; do case "$arg" in harness-ecs1|harness-ecs2) host="$arg" ;; esac; done
  case "$command" in
    *mktemp*) printf '/tmp/altflow-prod.abcdefgh\\n' ;;
    *login*)
      FIXTURE_HOST="$host" sh -c '
mkdir() { :; }
docker() {
  [ "$#" -eq 7 ] && [ "$1" = --config ] && [ "$3" = login ] && [ "$5" = --username ] && [ "$7" = --password-stdin ] || return 91
  printf "%s" "$6" > "$FIXTURE_ROOT/username-$FIXTURE_HOST"
  cat > "$FIXTURE_ROOT/password-$FIXTURE_HOST"
}
'"$command" ;;
  esac
}
scp() { :; }
`,
    );
    const result = spawnSync(
      process.env.ALTFLOW_BASH_BIN || 'bash',
      [
        '--noprofile',
        '--norc',
        '-c',
        'source "$1"; source "$2"',
        'test',
        boundary.replaceAll('\\', '/'),
        rolloutScript,
      ],
      {
        cwd: repository,
        encoding: 'utf8',
        timeout: 10000,
        env: {
          ...process.env,
          FIXTURE_ROOT: f.root.replaceAll('\\', '/'),
          SSH_KEY: '/tmp/fixture-private-key',
          SSH_USER: 'root',
          ACR_USERNAME: username,
          ACR_PASSWORD: 'password-value-never-log',
          RELEASE_IMAGE: image,
          RELEASE_ID: 'release-1',
        },
      },
    );
    assert.equal(result.status, 0, `用户名用例 ${index} 应通过实际部署入口：${result.stderr}`);
    for (const host of ['harness-ecs1', 'harness-ecs2']) {
      assert.equal(fs.readFileSync(path.join(f.root, `username-${host}`), 'utf8'), username);
      assert.equal(fs.readFileSync(path.join(f.root, `password-${host}`), 'utf8'), 'password-value-never-log');
    }
    assert.ok(!fs.existsSync(path.join(f.root, 'injected')));
    assert.ok(!`${result.stdout}${result.stderr}`.includes(username));
    assert.ok(!`${result.stdout}${result.stderr}`.includes('password-value-never-log'));
  }
});

test('SSH 返回非法临时目录时仅报告校验项，不回显远端输出或继续部署', t => {
  const f = validationFixture(t);
  const value = 'sensitive-remote-response';
  const result = f.run(rolloutScript, [], { FIXTURE_REMOTE_DIR: value });
  assert.equal(result.status, 2);
  assert.ok(result.stderr.includes('remote_dir'));
  assert.ok(!`${result.stdout}${result.stderr}`.includes(value));
  assert.equal(fs.readFileSync(path.join(f.root, 'calls'), 'utf8').trim(), 'ssh');
});

test('远端参数校验报告具体字段，不输出输入值或执行部署', t => {
  const cases = [
    [['sensitive-action', 'release-1', image], {}, 'action', 'sensitive-action'],
    [['preflight', 'sensitive_release', image], {}, 'release', 'sensitive_release'],
    [['preflight', 'release-1', 'sensitive-image'], {}, 'image', 'sensitive-image'],
    [['preflight', 'release-1', image, 'sensitive-service'], {}, 'service', 'sensitive-service'],
    [
      ['preflight', 'release-1', image],
      { ALTFLOW_PROD_HEALTH_TIMEOUT: 'sensitive-timeout' },
      'ALTFLOW_PROD_HEALTH_TIMEOUT',
      'sensitive-timeout',
    ],
    [
      ['preflight', 'release-1', image],
      { ALTFLOW_PROD_STOP_TIMEOUT: 'sensitive-stop' },
      'ALTFLOW_PROD_STOP_TIMEOUT',
      'sensitive-stop',
    ],
    [['preflight', 'release-1', image], { ALTFLOW_PROD_HEALTH_TIMEOUT: '1801' }, 'ALTFLOW_PROD_HEALTH_TIMEOUT', '1801'],
    [['preflight', 'release-1', image], { ALTFLOW_PROD_STOP_TIMEOUT: '30' }, 'ALTFLOW_PROD_STOP_TIMEOUT', '30'],
    [['preflight', 'release-1', image], { ALTFLOW_PROD_STOP_TIMEOUT: '901' }, 'ALTFLOW_PROD_STOP_TIMEOUT', '901'],
  ];
  for (const [args, extra, field, value] of cases) {
    const f = validationFixture(t);
    const result = f.run(remoteScript, args, extra);
    assert.equal(result.status, 2);
    assert.ok(result.stderr.includes(field), `${field} 缺少校验提示`);
    assert.ok(!`${result.stdout}${result.stderr}`.includes(value));
    assert.ok(!fs.existsSync(path.join(f.root, 'calls')));
  }
});

test('远端有效参数继续通过原有预检，且预检不更新容器或共享内容', t => {
  const f = fixture(t);
  success(f.run('preflight'));
  assert.ok(!f.read().events.some(event => event.tool === 'up' || event.tool === 'publish'));
  assert.equal(fs.readFileSync(path.join(f.root, '.env'), 'utf8'), 'PRIVATE_TOKEN=never-log-this\n');
});

test('Jenkins 编排四副本串行，任一步失败后没有后续更新和清理', t => {
  const f = fixture(t);
  const boundary = path.join(f.root, 'ssh-boundary.sh');
  fs.writeFileSync(
    boundary,
    `
ssh() {
  local host= command="\${!#}" arg
  for arg in "$@"; do case "$arg" in harness-ecs1|harness-ecs2) host="$arg" ;; esac; done
  case "$command" in
    *mktemp*) printf '/tmp/altflow-prod.abcdefgh\\n' ;;
    *deploy.sh*)
      printf '%s %s\\n' "$host" "$command" >> "$FIXTURE_ROOT/ssh.log"
      if [[ "$command" == *"'publish'"* && "\${FAIL_ROLLOUT:-}" == publish ]]; then return 74; fi
      if [[ "$command" == *"'rollout'"* && "$host" == harness-ecs1 && "$command" == *"'agent-2'"* && "\${FAIL_ROLLOUT:-}" == yes ]]; then return 73; fi ;;
    *login*) cat >/dev/null ;;
  esac
}
scp() { :; }
`,
  );
  const run = failure =>
    spawnSync(
      process.env.ALTFLOW_BASH_BIN || 'bash',
      [
        '--noprofile',
        '--norc',
        '-p',
        '-c',
        'source "$1"; shift; source "$@"',
        'test',
        boundary.replaceAll('\\', '/'),
        rolloutScript,
      ],
      {
        cwd: repository,
        encoding: 'utf8',
        timeout: 20000,
        env: {
          ...process.env,
          FIXTURE_ROOT: f.root.replaceAll('\\', '/'),
          SSH_KEY: '/tmp/test-key',
          SSH_USER: 'root',
          ACR_USERNAME: 'fixture',
          ACR_PASSWORD: 'never-log-this',
          RELEASE_IMAGE: image,
          RELEASE_ID: 'release-1',
          FAIL_ROLLOUT: failure,
        },
      },
    );
  success(run('no'));
  let log = fs.readFileSync(path.join(f.root, 'ssh.log'), 'utf8').trim().split('\n');
  assert.deepEqual(
    log.filter(x => x.includes("'rollout'")).map(x => [x.split(' ')[0], x.match(/'(agent-[12])'$/)[1]]),
    [
      ['harness-ecs1', 'agent-1'],
      ['harness-ecs1', 'agent-2'],
      ['harness-ecs2', 'agent-1'],
      ['harness-ecs2', 'agent-2'],
    ],
  );
  assert.ok(log.findLastIndex(x => x.includes("'verify'")) < log.findIndex(x => x.includes("'finalize'")));
  assert.equal(log.filter(x => x.includes("'publish'")).length, 1);
  assert.deepEqual(
    log.filter(x => x.includes("'bootstrap'")).map(x => [x.split(' ')[0], x.match(/'(agent-[12])'$/)[1]]),
    [
      ['harness-ecs1', 'agent-1'],
      ['harness-ecs1', 'agent-2'],
      ['harness-ecs2', 'agent-1'],
      ['harness-ecs2', 'agent-2'],
    ],
  );
  assert.ok(log.findLastIndex(x => x.includes("'bootstrap'")) < log.findIndex(x => x.includes("'publish'")));
  assert.ok(log.findIndex(x => x.includes("'publish'")) > log.findLastIndex(x => x.includes("'prepare'")));
  assert.ok(log.findIndex(x => x.includes("'content-ready'")) < log.findIndex(x => x.includes("'rollout'")));
  fs.writeFileSync(path.join(f.root, 'ssh.log'), '');
  const failed = run('yes');
  assert.equal(failed.status, 73, `${failed.stdout}\n${failed.stderr}`);
  assert.ok(!`${failed.stdout}${failed.stderr}`.includes('never-log-this'));
  log = fs.readFileSync(path.join(f.root, 'ssh.log'), 'utf8');
  assert.ok(!log.split('\n').some(x => x.startsWith('harness-ecs2 ') && x.includes("'rollout'")));
  assert.ok(!log.includes("'finalize'"));
  assert.ok(log.includes("'abort'"));
  fs.writeFileSync(path.join(f.root, 'ssh.log'), '');
  assert.equal(run('publish').status, 74);
  log = fs.readFileSync(path.join(f.root, 'ssh.log'), 'utf8');
  assert.ok(!log.includes("'rollout'") && !log.includes("'content-ready'") && !log.includes("'finalize'"));
});

for (const previous of ['exists', 'missing', 'unreachable']) {
  test(`构建阶段旧 latest=${previous}：先归档再更新 latest，部署固定本次元数据`, t => {
    const f = fixture(t);
    const boundary = path.join(f.root, 'build-boundary.sh');
    const shell = path.join(f.root, 'build.sh');
    fs.writeFileSync(shell, buildShell);
    fs.mkdirSync(path.join(f.root, 'source'));
    fs.writeFileSync(
      boundary,
      `
source "$FIXTURE_ROOT/boundary.sh"
mkdir() { if [[ "$*" != "-p $HOME/.cache/altflow-agent-dev-buildx" ]]; then command mkdir "$@"; fi; }
date() { printf '20261222T010101Z\\n'; }
bash() {
  [[ "$1" == scripts/build-jenkins-agent-prod-image.sh && "$2" == ../prod-build ]] || return 96
  printf 'prod-build %s\\n' "$*" >> "$FIXTURE_ROOT/build.log"
  printf '%s\\n' '${image}' > ../prod-release-image.txt
}
docker() {
  printf '%s\\n' "$*" >> "$FIXTURE_ROOT/build.log"
  case "$1 $2" in
    'login '*) cat >/dev/null ;;
    'logout '*) return 0 ;;
    'update '*) return 0 ;;
    'inspect '*) printf '5368709120 6442450944\\n' ;;
    'buildx imagetools')
      if [[ "$3" == inspect ]]; then
        case "$PREVIOUS_LATEST" in
          missing) printf 'ERROR: repository: not found\\n' >&2; return 1 ;;
          unreachable) printf 'ERROR: TLS handshake timeout\\n' >&2; return 1 ;;
          exists) printf 'Digest: sha256:old\\n' ;;
        esac
      fi ;;
    'buildx build')
      printf '{"containerimage.digest":"sha256:${'a'.repeat(64)}"}\\n' > prod-image-metadata.json ;;
    'buildx '*) return 0 ;;
    *) printf '未覆盖的 Docker 命令\\n' >&2; return 97 ;;
  esac
}
`,
    );
    const result = spawnSync(
      process.env.ALTFLOW_BASH_BIN || 'bash',
      [
        '--noprofile',
        '--norc',
        '-p',
        '-c',
        'source "$1"; source "$2"',
        'test',
        boundary.replaceAll('\\', '/'),
        shell.replaceAll('\\', '/'),
      ],
      {
        cwd: f.root,
        encoding: 'utf8',
        timeout: 20000,
        env: {
          ...process.env,
          FIXTURE_ROOT: f.root.replaceAll('\\', '/'),
          PREVIOUS_LATEST: previous,
          ACR_IMAGE: imageRepository,
          ACR_REGISTRY: 'fixture.registry',
          BUILDX_BUILDER: 'altflow-agent-dev-builder',
          JENKINS_CACHE_REF: 'fixture.registry/dev:cache',
          RELEASE_SHA: 'fixture-sha',
          BUILD_NUMBER: '42',
          ACR_USERNAME: 'fixture',
          ACR_PASSWORD: 'never-log-this',
          ALTFLOW_MODELHUB_API_KEY: 'never-log-this',
        },
      },
    );
    const log = fs.readFileSync(path.join(f.root, 'build.log'), 'utf8');
    if (previous === 'unreachable') {
      assert.notEqual(result.status, 0);
      assert.ok(!log.includes('prod-build '));
      return;
    }
    success(result);
    assert.equal(fs.readFileSync(path.join(f.root, 'prod-release-image.txt'), 'utf8').trim(), image);
    const lines = log.trim().split('\n');
    const build = lines.find(line => line.startsWith('prod-build '));
    assert.ok(build.includes('scripts/build-jenkins-agent-prod-image.sh ../prod-build'));
    const archiveIndex = lines.findIndex(line => line.startsWith('buildx imagetools create '));
    if (previous === 'exists') {
      assert.ok(archiveIndex >= 0 && archiveIndex < lines.indexOf(build));
      assert.ok(lines[archiveIndex].includes(':history-20261222T010101Z-42'));
    } else assert.equal(archiveIndex, -1);
  });
}
