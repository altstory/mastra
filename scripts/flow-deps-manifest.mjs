import { readFileSync, writeFileSync } from 'node:fs';

const file = process.argv[2];
const manifest = JSON.parse(readFileSync(file ?? 0, 'utf8'));
for (const name of Object.keys(manifest.scripts ?? {})) {
  if (name === 'test' || name.startsWith('test:')) delete manifest.scripts[name];
}
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map(key => [key, canonical(value[key])]),
    );
  return value;
}
const output = JSON.stringify(canonical(manifest), null, 2) + '\n';
if (file) writeFileSync(file, output);
else process.stdout.write(output);
