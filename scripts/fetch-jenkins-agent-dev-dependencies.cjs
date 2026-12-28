#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const [cacheStore, cacheMetadata, outputStore, outputMetadata] = process.argv.slice(2).map(p => path.resolve(p));
if (!cacheStore || !cacheMetadata || !outputStore || !outputMetadata)
  throw new Error('需要缓存与导出 store、metadata 的四个路径。');
if (fs.existsSync('.git')) throw new Error('拒绝在 Git checkout 中下载依赖。');
const directories = [cacheStore, cacheMetadata, outputStore, outputMetadata];
for (let left = 0; left < directories.length; left++) {
  for (let right = 0; right < directories.length; right++) {
    if (left === right) continue;
    const relative = path.relative(directories[left], directories[right]);
    if (!relative || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))) {
      throw new Error('缓存与导出目录必须互不包含，防止递归复制。');
    }
  }
}
const pnpm = process.env.ALTFLOW_PNPM_BIN ?? 'pnpm';
const args = [
  'fetch',
  `--store-dir=${cacheStore}`,
  `--config.cache-dir=${cacheMetadata}`,
  `--registry=${process.env.ALTFLOW_PNPM_REGISTRY ?? 'https://registry.npmjs.org/'}`,
  '--network-concurrency=8',
  '--fetch-timeout=300000',
  '--fetch-retries=5',
  '--config.enable-global-virtual-store=false',
];
const result = spawnSync(
  pnpm.endsWith('.cjs') || pnpm.endsWith('.mjs') ? process.execPath : pnpm,
  pnpm.endsWith('.cjs') || pnpm.endsWith('.mjs') ? [pnpm, ...args] : args,
  { stdio: 'inherit' },
);
if (result.error) throw result.error;
if (result.status !== 0) throw new Error(`pnpm fetch 失败：exit=${result.status}, signal=${result.signal}`);
fs.mkdirSync(cacheMetadata, { recursive: true });
// cache mount 不随 registry cache 导出；复制快照后，空 builder 也能从中间层离线安装。
fs.cpSync(cacheStore, outputStore, { recursive: true, preserveTimestamps: true });
fs.cpSync(cacheMetadata, outputMetadata, { recursive: true, preserveTimestamps: true });
fs.rmSync('node_modules', { recursive: true, force: true });
