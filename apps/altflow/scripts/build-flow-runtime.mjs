import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { BuildBundler } from '../../../packages/cli/src/commands/build/BuildBundler.ts';

// Keep CLI startup, storage initialization and recovery identical to mastra build.
const bundler = new BuildBundler({ studio: false });
const out = resolve('.mastra/output');
await mkdir(out, { recursive: true });
const { build } = createRequire(resolve('../../packages/deployer/package.json'))('esbuild');
const { dependencies } = JSON.parse(await readFile('package.json', 'utf8'));
await build({
  entryPoints: ['../../packages/deployer/dist/server/index.js'],
  outfile: resolve(out, 'server.mjs'),
  platform: 'node',
  target: 'node24',
  format: 'esm',
  bundle: true,
  external: Object.keys(dependencies),
  banner: {
    js: "import { createRequire as makeRequire } from 'node:module';const require = makeRequire(import.meta.url);",
  },
});
const [patterns] = bundler.getAllToolPaths('src/mastra');
const [include, ...exclude] = patterns;
await writeFile(
  resolve(out, 'tools.mjs'),
  [
    "import { globSync } from 'node:fs';",
    "import { pathToFileURL } from 'node:url';",
    'const files = globSync(' +
      JSON.stringify(include) +
      ', ' +
      JSON.stringify({ exclude: exclude.map(p => p.slice(1)) }) +
      ');',
    'export const tools = await Promise.all(files.sort().map(file => import(pathToFileURL(file))));',
  ].join('\n'),
);
for (const [name, template] of Object.entries({ index: bundler.getEntry(), ...bundler.getAdditionalEntries() })) {
  const entry = template
    .replaceAll("'#mastra'", "'../../src/mastra/index.ts'")
    .replaceAll("'#server'", "'./server.mjs'")
    .replaceAll("'#tools'", "'./tools.mjs'");
  await writeFile(resolve(out, name + '.mjs'), "import 'tsx/esm';\nawait import('./" + name + "-entry.mjs');\n");
  await writeFile(resolve(out, name + '-entry.mjs'), entry);
}
