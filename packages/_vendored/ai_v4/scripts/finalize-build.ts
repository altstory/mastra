if (process.env.ALTFLOW_AGENT_RUNTIME_BUILD === '1') {
  console.info('[ai-sdk-v4] Skipping declaration processing for runtime image');
} else {
  const { processAIDtsFiles } = await import('./process-ai-dts-files.ts');
  await processAIDtsFiles();
}
