import { cpSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const [source, target, host = 'harness-dev.altflow.cn', basePath = '/studio'] = process.argv.slice(2);
if (!source || !target) {
  console.error('用法: node scripts/prepare-studio-dist.mjs <packages/playground/dist> <输出目录> [域名] [基础路径]');
  process.exit(1);
}

const values = {
  MASTRA_DEV_SERVER_INSTANCE_ID: '',
  MASTRA_SERVER_HOST: host,
  MASTRA_SERVER_PORT: '443',
  MASTRA_SERVER_PROTOCOL: 'https',
  MASTRA_API_PREFIX: '/api',
  MASTRA_HIDE_CLOUD_CTA: 'true',
  MASTRA_CLOUD_API_ENDPOINT: '',
  MASTRA_EXPERIMENTAL_FEATURES: 'false',
  MASTRA_TEMPLATES: 'false',
  MASTRA_TELEMETRY_DISABLED: 'true',
  MASTRA_REQUEST_CONTEXT_PRESETS: '',
  MASTRA_EXPERIMENTAL_UI: 'false',
  MASTRA_AGENT_SIGNALS: 'true',
  MASTRA_SIGNALS_UI: 'false',
  MASTRA_ORGANIZATION_ID: '',
  MASTRA_PLATFORM_PROJECT_ID: '',
  MASTRA_PLATFORM_OBSERVABILITY_ENDPOINT: '',
  MASTRA_AUTO_DETECT_URL: 'false',
};

const out = resolve(target);
rmSync(out, { recursive: true, force: true });
cpSync(resolve(source), out, { recursive: true });

const file = `${out}/index.html`;
let html = readFileSync(file, 'utf8');
for (const [name, value] of Object.entries(values)) html = html.replace(`'%%${name}%%'`, () => `'${value}'`);
html = html.replaceAll('%%MASTRA_STUDIO_BASE_PATH%%', () => basePath);
const left = html.match(/%%[A-Z_]+%%/g);
if (left) throw new Error(`仍有未替换的占位符: ${[...new Set(left)].join(', ')}`);
writeFileSync(file, html);
