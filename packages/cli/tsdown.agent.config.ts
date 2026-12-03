import { defineConfig } from 'tsdown';
import cliConfig from './tsdown.config';

export default defineConfig({
  ...cliConfig,
  entry: ['src/agent-build.ts'],
  outDir: 'dist-agent',
  onSuccess: undefined,
});
