import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map(key => [key, canonical(value[key])]),
    );
  return value;
}
export function dependencyManifest(manifest) {
  manifest = structuredClone(manifest);
  for (const name of Object.keys(manifest.scripts ?? {})) {
    if (name === 'test' || name.startsWith('test:')) delete manifest.scripts[name];
  }
  return JSON.stringify(canonical(manifest), null, 2) + '\n';
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const file = process.argv[2];
  const output = dependencyManifest(JSON.parse(readFileSync(file ?? 0, 'utf8')));
  if (file) writeFileSync(file, output);
  else process.stdout.write(output);
}
