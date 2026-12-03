import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { modelCredential } from './scripts/environment.mjs';
const root = fileURLToPath(new URL('.', import.meta.url));
const apiKey = await modelCredential();
const runtimeRoot = resolve(process.env.ALTFLOW_RUNTIME_ROOT ?? process.env.MASTRA_PREVIEW_ROOT ?? root);
await mkdir(resolve(runtimeRoot, 'src/mastra/public'), { recursive: true });
await mkdir(resolve(runtimeRoot, 'data'), { recursive: true });
const env = {
  ...process.env,
  ALTFLOW_MODELHUB_API_KEY: apiKey,
  ALTFLOW_RUNTIME_ROOT: runtimeRoot,
};
let child;
let interrupted = false;
for (const signal of ['SIGTERM', 'SIGINT'])
  process.on(signal, () => {
    interrupted = true;
    child?.kill(signal);
  });
for (const [command, args] of [
  [process.execPath, ['scripts/prepare-references.mjs']],
  [resolve(root, 'node_modules/.bin/mastra'), ['dev']],
]) {
  if (interrupted) break;
  const code = await new Promise((done, reject) => {
    child = spawn(command, args, { cwd: root, stdio: 'inherit', env });
    child.once('error', reject);
    child.once('exit', code => done(code ?? 1));
  });
  if (code !== 0) {
    process.exitCode = code;
    break;
  }
}
if (interrupted) process.exitCode = 1;
