import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import './environment.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const runtimeRoot = resolve(process.env.ALTFLOW_RUNTIME_ROOT ?? process.env.MASTRA_PREVIEW_ROOT ?? root);
await mkdir(resolve(runtimeRoot, 'src/mastra/public'), { recursive: true });
await mkdir(resolve(runtimeRoot, 'data'), { recursive: true });
let child;
let interrupted = false;
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    interrupted = true;
    child?.kill(signal);
  });
}
for (const script of ['import-library.mjs', 'publish-creator-skills.mjs']) {
  if (interrupted) break;
  const code = await new Promise((done, reject) => {
    child = spawn(process.execPath, ['--import', 'tsx', `scripts/${script}`], {
      cwd: root,
      stdio: 'inherit',
      env: { ...process.env, ALTFLOW_RUNTIME_ROOT: runtimeRoot },
    });
    child.once('error', reject);
    child.once('exit', code => done(code ?? 1));
  });
  if (code !== 0) {
    process.exitCode = code;
    break;
  }
}
if (interrupted) process.exitCode = 1;
