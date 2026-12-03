import { defineConfig } from 'tsdown';

export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm', 'cjs'],
  fixedExtension: false,
  nodeProtocol: 'strip',
  dts: process.env.ALTFLOW_AGENT_RUNTIME_BUILD === '1' ? false : { sourcemap: false },
  clean: true,
  deps: {
    neverBundle: ['@mastra/core'],
  },
});
