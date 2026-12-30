import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import test from 'node:test';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
test('真实镜像仓库的命中、缺失、鉴权错误及临时故障按不同结果处理', async t => {
  const name = 'altflow-flow-registry-' + process.pid;
  const work = mkdtempSync(join(tmpdir(), 'flow-registry-'));
  const docker = (...args) =>
    execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  t.after(() => {
    try {
      docker('rm', '-f', name);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });
  docker('run', '-d', '--name', name, '-p', '127.0.0.1::5000', 'registry:2');
  const port = docker('port', name, '5000').split(':').at(-1);
  writeFileSync(join(work, 'marker'), 'fixture');
  writeFileSync(join(work, 'Dockerfile'), 'FROM scratch\nCOPY marker /marker\nCMD ["/marker"]\n');
  const seed = 'localhost:' + port + '/fixture/image:test';
  docker('build', '--provenance=false', '-t', seed, work);
  docker('push', seed);
  t.after(() => {
    try {
      docker('image', 'rm', seed);
    } catch {}
  });
  let mode = 'hit',
    requests = 0;
  const server = createServer(async (req, res) => {
    if (req.url != '/v2/') requests++;
    if (mode === 'retry' && requests === 1 && req.url != '/v2/') {
      req.socket.destroy();
      return;
    }
    if (mode === 'auth') {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ errors: [{ code: 'UNAUTHORIZED', message: 'authentication required' }] }));
      return;
    }
    if (mode === 'broken') {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ errors: [{ code: 'UNAVAILABLE', message: 'temporary failure' }] }));
      return;
    }
    try {
      const response = await fetch('http://127.0.0.1:' + port + req.url, {
        headers: { accept: req.headers.accept || '*/*' },
      });
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch {
      res.writeHead(503);
      res.end();
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const image = 'localhost:' + server.address().port + '/fixture/image:';
  const run = tag =>
    new Promise((resolve, reject) => {
      const child = spawn(
        'bash',
        ['-c', 'source scripts/build-flow-agent.sh; manifest_exists "$1"', 'bash', image + tag],
        { cwd: root, env: { ...process.env, ALTFLOW_REGISTRY_INSECURE: '1' } },
      );
      let out = '';
      child.stdout.on('data', x => (out += x));
      child.stderr.on('data', x => (out += x));
      child.on('error', reject);
      child.on('close', code => resolve({ code, out }));
    });
  for (const [name, code] of [
    ['hit', 0],
    ['missing', 1],
    ['auth', 2],
    ['retry', 0],
    ['broken', 2],
  ]) {
    mode = name;
    requests = 0;
    const result = await run(name === 'missing' ? 'absent' : 'test');
    assert.equal(result.code, code, name + ' ' + result.out);
    if (name === 'broken') assert.match(result.out, /持续失败/);
  }
});
