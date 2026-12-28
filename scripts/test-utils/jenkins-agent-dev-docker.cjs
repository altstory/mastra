// 仅替代本机不可用的 Docker Engine 边界；Git、发布文件和部署状态读写都是真实操作。
const { spawn, spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const args = process.argv.slice(2);
const file = process.env.TEST_DOCKER_STATE;
const state = JSON.parse(fs.readFileSync(file, 'utf8'));
state.calls.push(args);
const save = () => fs.writeFileSync(file, JSON.stringify(state));
const done = (status = 0, output = '') => {
  save();
  process.stdout.write(output);
  process.exit(status);
};
const option = flag => args[args.indexOf(flag) + 1];
const last = args.at(-1);
const hash = text => `sha256:${createHash('sha256').update(text).digest('hex')}`;
const image = ref =>
  state.images[ref] ?? Object.values(state.images).find(item => item.id === ref || ref.endsWith(`@${item.digest}`));
const nativePath = value => value.replace(/^\/([a-z])\//, (_, drive) => `${drive.toUpperCase()}:/`);

if (args[0] === 'buildx') {
  if (args[1] === 'imagetools') {
    if (args[2] === 'inspect') {
      if (process.env.TEST_AUTH_FAILURE) {
        process.stderr.write('unauthorized: authentication required\n');
        done(1);
      }
      const found = image(args[3]);
      if (!found) {
        process.stderr.write(`ERROR: ${args[3]}: not found\n`);
        done(1);
      }
      done(0, `Name: ${args[3]}\nDigest: ${found.digest}\n`);
    }
    if (args[2] === 'create') {
      state.images[option('--tag')] = image(last);
      done();
    }
  }
  if (args[1] === 'build') {
    const target = option('--target');
    const tag = option('--tag');
    const runtime = args.find(arg => arg.startsWith('RUNTIME_KEY='))?.slice(12) ?? '';
    state.images[tag] = { digest: hash(tag), id: hash(`id-${tag}`), runtime, target };
    done();
  }
}
if (args[0] === 'pull') {
  const found = image(last);
  if (!found) done(1);
  state.local[last] = found;
  done();
}
if (args[0] === 'image') {
  if (args[1] === 'inspect') {
    const found = image(last);
    if (!found) done(1);
    done(0, `${option('--format').includes('runtime-key') ? found.runtime : found.id}\n`);
  }
  if (args[1] === 'ls')
    done(
      0,
      Object.entries(state.local)
        .map(([ref, value]) =>
          option('--format') === '{{.ID}}'
            ? value.id
            : `${ref.split('@')[0]} ${ref.includes('@') ? '<none>' : 'retained'} ${value.id}`,
        )
        .join('\n') + '\n',
    );
  if (args[1] === 'rm') {
    delete state.local[last];
    done();
  }
}
if (args[0] === 'container' && args[1] === 'ls') {
  if (process.env.TEST_LIST_FAILURE) done(1);
  const containers = state.container ? ['container'] : [];
  if (!args.includes('--filter')) containers.push(...(state.otherContainers ?? []).map(item => item.id));
  if (!args.includes('--filter')) containers.push(...Object.keys(state.recoveryContainers ?? {}));
  done(0, containers.join('\n') + '\n');
}
if ((args[0] === 'container' && args[1] === 'inspect') || args[0] === 'inspect') {
  const container =
    state.recoveryContainers?.[last] ?? (state.otherContainers ?? []).find(item => item.id === last) ?? state.container;
  if (!container) done(1);
  if (!args.includes('--format')) {
    if (process.env.TEST_SNAPSHOT_FAILURE) done(1);
    done(0, JSON.stringify([container.snapshot]));
  }
  const format = option('--format');
  if (format === '{{.Id}}') done(0, `${container.id}\n`);
  if (format.includes('Health.Status'))
    done(
      0,
      format.includes('jenkins-dev.config')
        ? `${container.health} ${container.config} ${container.runtime}\n`
        : `${container.health}\n`,
    );
  if (format.includes('.State.Running')) done(0, `${container.running !== false}\n`);
  if (format.includes('.Image')) done(0, `${container.image}\n`);
  done();
}
if (args[0] === 'run') {
  if (args.includes('--rm')) {
    if (args.includes('--input-type=module')) {
      if (args.includes('/recovery/container.json')) {
        const mounts = args.filter((arg, index) => args[index - 1] === '--mount');
        const source = nativePath(
          mounts
            .find(mount => mount.includes('dst=/recovery/container.json'))
            .split('src=')[1]
            .split(',dst=')[0],
        );
        const socket = `${file}.sock`;
        const server = http.createServer((request, response) => {
          let body = '';
          request.on('data', chunk => {
            body += chunk;
          });
          request.on('end', () => {
            state.recoveryCreations ??= [];
            state.recoveryCreations.push({ afterSwitch: state.container?.health !== 'healthy' });
            if (process.env.TEST_RECOVERY_FAILURE) {
              response.statusCode = 503;
              response.end('{}');
              return;
            }
            const config = JSON.parse(body);
            const name = new URL(request.url, 'http://docker').searchParams.get('name');
            const found = image(config.Image);
            state.recoveryContainers ??= {};
            const id = hash(name).slice(7);
            state.recoveryContainers[name] = {
              id,
              image: found.id,
              runtime: found.runtime,
              config: 'rollback',
              health: 'starting',
              running: false,
              snapshot: { Id: id, Image: found.id, Config: config, HostConfig: config.HostConfig },
            };
            response.statusCode = 201;
            response.end(JSON.stringify({ Id: id, Warnings: [] }));
          });
        });
        server.listen(socket, () => {
          const index = args.indexOf('/recovery/container.json');
          const child = spawn(
            process.execPath,
            ['--input-type=module', '-', source, socket, ...args.slice(index + 2)],
            { stdio: ['pipe', 'pipe', 'pipe'] },
          );
          child.stdin.end(fs.readFileSync(0));
          let output = '';
          child.stdout.on('data', chunk => {
            output += chunk;
          });
          child.stderr.on('data', chunk => process.stderr.write(chunk));
          child.on('exit', status => server.close(() => done(status, output)));
        });
        return;
      }
      const result = spawnSync(process.execPath, ['--input-type=module'], {
        input: fs.readFileSync(0, 'utf8'),
        encoding: 'utf8',
        cwd: process.env.TEST_LAUNCHER_ROOT,
      });
      done(result.status, result.stdout);
    }
    if (args.includes('scripts/trace-storage.mjs') && process.env.TEST_TRACE_FAILURE) done(1);
    if (args.includes('scripts/publish-content.mjs')) {
      state.content = option('--volume');
      if (process.env.TEST_PUBLISH_FAILURE) done(1, 'fixture private publisher error\n');
    }
    done();
  }
  const found = image(last);
  if (!found) done(1);
  const config = option('--label').split('=')[1];
  if (config === 'rollback') {
    const mount = option('--mount');
    const launcher = nativePath(mount.split('src=')[1].split(',dst=')[0]);
    if (!fs.readFileSync(launcher, 'utf8').includes('const prepared = 0;')) done(1);
  }
  state.container = {
    id: hash(`container-${state.calls.length}`).slice(7),
    image: found.id,
    runtime: found.runtime,
    config,
    health: process.env.TEST_UNHEALTHY && config !== 'rollback' ? 'unhealthy' : 'healthy',
    running: true,
  };
  state.container.snapshot = {
    Id: state.container.id,
    Image: found.id,
    Config: {
      Env: fs.readFileSync(option('--env-file'), 'utf8').trim().split('\n'),
      Labels: { 'cn.altflow.jenkins-dev.config': config },
      User: '1000:1000',
    },
    HostConfig: {
      NetworkMode: 'host',
      Memory: option('--memory'),
      RestartPolicy: { Name: 'no', MaximumRetryCount: 0 },
      Binds: [option('--volume')],
    },
    Mounts: [
      {
        Type: 'bind',
        Source: option('--volume').split(':')[0],
        Destination: option('--volume').split(':')[1],
        RW: true,
      },
    ],
  };
  done(0, 'container\n');
}
if (args[0] === 'rm') {
  if (state.recoveryContainers?.[last]) {
    delete state.recoveryContainers[last];
    done();
  }
  if (!state.container || (last !== 'altflow-agent' && last !== state.container.id)) done(1);
  if (process.env.TEST_REMOVE_FAILURE && !args.includes('-f')) done(55);
  state.container = null;
  done();
}
if (args[0] === 'rename') {
  state.recoveryContainers[args[2]] = state.recoveryContainers[args[1]];
  delete state.recoveryContainers[args[1]];
  done();
}
if (args[0] === 'start') {
  state.container = state.recoveryContainers[last];
  delete state.recoveryContainers[last];
  state.container.running = true;
  state.container.health = 'healthy';
  done();
}
if (args[0] === 'stop') {
  state.container.running = false;
  state.container.health = 'stopped';
  done(process.env.TEST_STOP_FAILURE ? 54 : 0);
}
if (args[0] === 'update') {
  if (process.env.TEST_UPDATE_FAILURE && state.container.config !== 'rollback') done(56);
  state.container.snapshot.HostConfig.RestartPolicy.Name = option('--restart');
  done();
}
if (args[0] === 'logs') done(0, 'fixture private container error\n');
if (args[0] === 'cp') {
  fs.copyFileSync(path.join(process.env.TEST_LAUNCHER_ROOT, 'start-built.mjs'), nativePath(last));
  done();
}
process.stderr.write(`Unsupported Docker boundary: ${args.join(' ')}\n`);
done(90);
