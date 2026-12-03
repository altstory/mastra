import { defineConfig } from 'tsdown';

export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm', 'cjs'],
  fixedExtension: false,
  nodeProtocol: 'strip',
  clean: true,
  dts: process.env.ALTFLOW_AGENT_RUNTIME_BUILD !== '1',
  treeshake: true,
  sourcemap: true,
});
