import { fileURLToPath } from 'node:url';

if (process.env.ALTFLOW_AGENT_RUNTIME_BUILD === '1') {
  console.info('[external-types] Skipping declaration rollup for runtime image');
} else {
  const { Extractor, ExtractorConfig } = await import('@microsoft/api-extractor');
  const config = ExtractorConfig.loadFileAndPrepare(fileURLToPath(new URL('../api-extractor.json', import.meta.url)));
  const result = Extractor.invoke(config, { localBuild: true });
  if (!result.succeeded) process.exitCode = 1;
}
