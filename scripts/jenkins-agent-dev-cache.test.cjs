const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { gzipSync } = require('node:zlib');
const { test } = require('node:test');
const YAML = require('yaml');

// 最小真实 npm tarball，用于验证 pnpm 内容寻址缓存；不替换 pnpm 或网络下载器。
function packageTarball(name) {
  const contents = JSON.stringify({ name, version: '1.0.0' });
  const header = Buffer.alloc(512);
  header.write('package/package.json');
  header.write('0000644\0', 100);
  header.write('0000000\0', 108);
  header.write('0000000\0', 116);
  header.write(`${Buffer.byteLength(contents).toString(8).padStart(11, '0')}\0`, 124);
  header.write('00000000000\0', 136);
  header.fill(32, 148, 156);
  header.write('0', 156);
  header.write('ustar\0', 257);
  header.write('00', 263);
  header.write(
    `${header
      .reduce((sum, byte) => sum + byte, 0)
      .toString(8)
      .padStart(6, '0')}\0 `,
    148,
  );
  return gzipSync(
    Buffer.concat([
      header,
      Buffer.from(contents),
      Buffer.alloc(((512 - (Buffer.byteLength(contents) % 512)) % 512) + 1024),
    ]),
  );
}

function run(binary, args, options) {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, options);
    let output = '';
    child.stdout.on('data', data => {
      output += data;
    });
    child.stderr.on('data', data => {
      output += data;
    });
    child.once('error', reject);
    child.once('exit', status => resolve({ status, output }));
  });
}

test('锁文件新增包后复用已下载包，导出的 store 可在空缓存下离线安装', { timeout: 90000 }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jenkins-agent-dev-cache-'));
  const names = ['jenkins-dev-fixture-a', 'jenkins-dev-fixture-b'];
  const tarballs = new Map(names.map(name => [name, packageTarball(name)]));
  const downloads = new Map(names.map(name => [name, 0]));
  const server = http.createServer((request, response) => {
    const name = names.find(name => request.url === `/${name}/-/${name}-1.0.0.tgz`);
    if (name) {
      downloads.set(name, downloads.get(name) + 1);
      response.end(tarballs.get(name));
      return;
    }
    const metadataName = names.find(name => request.url === `/${name}`);
    if (metadataName) {
      const base = `http://127.0.0.1:${server.address().port}`;
      response.setHeader('content-type', 'application/json');
      response.end(
        JSON.stringify({
          name: metadataName,
          'dist-tags': { latest: '1.0.0' },
          time: { '1.0.0': '2020-01-01T00:00:00.000Z' },
          versions: {
            '1.0.0': {
              name: metadataName,
              version: '1.0.0',
              dist: {
                tarball: `${base}/${metadataName}/-/${metadataName}-1.0.0.tgz`,
                integrity: `sha512-${createHash('sha512').update(tarballs.get(metadataName)).digest('base64')}`,
              },
            },
          },
        }),
      );
      return;
    }
    response.writeHead(404);
    response.end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const registry = `http://127.0.0.1:${server.address().port}`;
    const source = path.join(root, 'source');
    const cacheStore = path.join(root, 'cache-store');
    const cacheMetadata = path.join(root, 'cache-metadata');
    fs.mkdirSync(source);
    fs.writeFileSync(path.join(root, 'empty.npmrc'), '');
    fs.writeFileSync(path.join(source, 'pnpm-workspace.yaml'), 'packages: []\nenableGlobalVirtualStore: false\n');
    const env = {
      ...process.env,
      ALTFLOW_PNPM_REGISTRY: registry,
      npm_config_userconfig: path.join(root, 'empty.npmrc'),
      XDG_CACHE_HOME: path.join(root, 'xdg-cache'),
    };
    const writeLock = included => {
      const dependencies = Object.fromEntries(included.map(name => [name, { specifier: '1.0.0', version: '1.0.0' }]));
      const packages = Object.fromEntries(
        included.map(name => [
          `${name}@1.0.0`,
          {
            resolution: {
              integrity: `sha512-${createHash('sha512').update(tarballs.get(name)).digest('base64')}`,
              tarball: `${registry}/${name}/-/${name}-1.0.0.tgz`,
            },
          },
        ]),
      );
      fs.writeFileSync(
        path.join(source, 'pnpm-lock.yaml'),
        YAML.stringify({
          lockfileVersion: '9.0',
          settings: { autoInstallPeers: true, excludeLinksFromLockfile: false },
          importers: { '.': { dependencies } },
          packages,
          snapshots: Object.fromEntries(included.map(name => [`${name}@1.0.0`, {}])),
        }),
      );
    };
    const fetch = async revision => {
      const outputStore = path.join(root, `exported-store-${revision}`);
      const outputMetadata = path.join(root, `exported-metadata-${revision}`);
      const result = await run(
        process.execPath,
        [
          path.join(__dirname, 'fetch-jenkins-agent-dev-dependencies.cjs'),
          cacheStore,
          cacheMetadata,
          outputStore,
          outputMetadata,
        ],
        { cwd: source, env },
      );
      assert.equal(result.status, 0, result.output);
      return { outputStore, outputMetadata };
    };
    writeLock(names.slice(0, 1));
    await fetch(1);
    assert.equal(downloads.get(names[0]), 1);
    writeLock(names);
    const exported = await fetch(2);
    assert.equal(downloads.get(names[0]), 1, '新增 B 不应重新下载 A');
    assert.equal(downloads.get(names[1]), 1);

    // 移除原持久缓存，模拟新 builder 仅拿到导出的中间层快照。
    fs.rmSync(cacheStore, { recursive: true, force: true });
    fs.rmSync(cacheMetadata, { recursive: true, force: true });
    fs.writeFileSync(
      path.join(source, 'package.json'),
      JSON.stringify({
        name: 'fixture',
        private: true,
        dependencies: Object.fromEntries(names.map(name => [name, '1.0.0'])),
      }),
    );
    const pnpm = process.env.ALTFLOW_PNPM_BIN ?? 'pnpm';
    const usesNode = /\.[cm]js$/.test(pnpm);
    const args = [
      'install',
      '--offline',
      '--frozen-lockfile',
      '--ignore-scripts',
      '--config.enable-global-virtual-store=false',
      `--store-dir=${exported.outputStore}`,
      `--config.cache-dir=${exported.outputMetadata}`,
      `--registry=${registry}`,
    ];
    const result = await run(usesNode ? process.execPath : pnpm, usesNode ? [pnpm, ...args] : args, {
      cwd: source,
      env,
    });
    assert.equal(result.status, 0, result.output);
    for (const name of names) {
      assert.equal(JSON.parse(fs.readFileSync(path.join(source, 'node_modules', name, 'package.json'))).name, name);
      assert.equal(downloads.get(name), 1);
    }
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    // 测试仅安装外部 tarball，无指向主仓的 workspace/junction 链接。
    fs.rmSync(root, { recursive: true, force: true });
  }
});
