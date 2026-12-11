import { execFileSync, spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { platform } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SWAP_LIMIT_MB = 3072;
const force = process.argv.includes('--force');
const dryRun = process.argv.includes('--dry-run');
const runtimeBuild = process.env.ALTFLOW_AGENT_RUNTIME_BUILD === '1';
const monorepoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

function swapUsedMb() {
  if (platform() !== 'darwin') return 0;
  const match = execFileSync('sysctl', ['-n', 'vm.swapusage'], { encoding: 'utf8' }).match(/used = ([\d.]+)M/);
  return match ? Number(match[1]) : 0;
}

const swap = swapUsedMb();
if (swap > SWAP_LIMIT_MB && !force && !dryRun) {
  console.error(`Swap in use is ${Math.round(swap)} MB (limit ${SWAP_LIMIT_MB} MB). Close large apps or pass --force.`);
  process.exit(1);
}

const manifest = JSON.parse(readFileSync(resolve(monorepoRoot, 'apps/altflow/package.json'), 'utf8'));
const servicePackages = Object.entries({ ...manifest.dependencies, ...manifest.devDependencies })
  .filter(([name, version]) => name !== 'mastra' && version.startsWith('workspace:'))
  .map(([name]) => name);
const tasks = runtimeBuild
  ? [...servicePackages.map(name => `${name}#build`), 'mastra#build:agent']
  : ['build', '--filter', './apps/altflow^...', '--filter', '!@internal/altflow'];

// 镜像构建预装了 turbo 并设置 ALTFLOW_TURBO_BIN，避免每次构建都用 pnpm dlx 重新下载。
const turboArgs = [...tasks, '--concurrency=1', ...(dryRun ? ['--dry=json'] : [])];
const turboBin = process.env.ALTFLOW_TURBO_BIN;
const child = spawn(turboBin ?? 'pnpm', turboBin ? turboArgs : ['dlx', 'turbo@2.11.10', ...turboArgs], {
  cwd: monorepoRoot,
  stdio: 'inherit',
  env: { ...process.env, NODE_OPTIONS: process.env.NODE_OPTIONS ?? '--max-old-space-size=2048' },
});
child.on('error', error => {
  console.error(error.message);
  process.exitCode = 1;
});
child.on('exit', code => {
  process.exitCode = code ?? 1;
});
