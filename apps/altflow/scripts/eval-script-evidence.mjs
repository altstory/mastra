import { createHash } from 'node:crypto';
import { appendFile, readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { Agent } from '@mastra/core/agent';
import { ModelHubGateway } from '../src/mastra/modelhub-gateway.ts';
import { scriptEvidenceCases } from './fixtures/script-evidence.mjs';

const { values } = parseArgs({
  options: {
    prompts: { type: 'string' },
    output: { type: 'string' },
    model: { type: 'string', default: 'deepseek-v4.1-flash' },
    variant: { type: 'string' },
    cases: { type: 'string' },
    repeat: { type: 'string', default: '1' },
  },
});
if (!values.prompts || !values.output) throw new Error('Required: --prompts <JSON> --output <JSONL>');
const prompts = JSON.parse(await readFile(values.prompts, 'utf8'));
if (Object.values(prompts).some(prompt => typeof prompt !== 'string' || prompt.includes('${'))) {
  throw new Error('Prompts must be rendered instruction strings without unresolved interpolation');
}
const selected = values.cases?.split(',');
const repetitions = Number(values.repeat);
if (!Number.isSafeInteger(repetitions) || repetitions < 1) throw new Error('--repeat must be a positive integer');
const gateway = new ModelHubGateway({
  apiKey: process.env.ALTFLOW_MODELHUB_API_KEY,
  baseURL: process.env.ALTFLOW_MODELHUB_BASE_URL,
  defaultReasoningLevel: 'high',
});
const model = await gateway.resolveLanguageModel({ modelId: values.model });
const jobs = Object.entries(prompts)
  .filter(([variant]) => !values.variant || values.variant === variant)
  .flatMap(([variant, instructions]) =>
    scriptEvidenceCases
      .filter(item => !selected || selected.includes(item.id))
      .flatMap(item =>
        Array.from({ length: repetitions }, (_, repetition) => ({ variant, instructions, item, repetition })),
      ),
  );
if (!jobs.length) throw new Error('No matching prompt variants or cases');
let index = 0;
let failed = false;
async function worker() {
  while (index < jobs.length) {
    const { variant, instructions, item, repetition } = jobs[index++];
    const started = Date.now();
    const record = {
      variant,
      case: item.id,
      model: values.model,
      expected: item.expected,
      contradiction: item.contradiction,
      repetition: repetition + 1,
      reasoningLevel: 'high',
      instructionsHash: createHash('sha256').update(instructions).digest('hex'),
      scriptHash: createHash('sha256').update(item.script).digest('hex'),
    };
    try {
      const agent = new Agent({ id: `evidence-${variant}-${item.id}`, name: '审读验证', instructions, model });
      const prompt = `请审读下面的稿件，看看事实、人物知情和情节承接方面有没有问题。请根据原文给出判断和依据。这一轮只讨论，不改写、不保存文件。\n\n${item.script}`;
      const messages = item.previousAnswer
        ? [
            { role: 'user', content: prompt },
            { role: 'assistant', content: item.previousAnswer },
            { role: 'user', content: item.followup },
          ]
        : prompt;
      record.messagesHash = createHash('sha256').update(JSON.stringify(messages)).digest('hex');
      const result = await agent.generate(messages, { modelSettings: { temperature: 0 }, maxSteps: 1 });
      record.text = result.text;
      if (!record.text?.trim()) throw new Error('Empty model output');
    } catch (error) {
      failed = true;
      record.error = error instanceof Error ? error.message : String(error);
    }
    record.elapsedMs = Date.now() - started;
    await appendFile(values.output, JSON.stringify(record) + '\n');
    console.log(JSON.stringify({ variant, case: item.id, elapsedMs: record.elapsedMs, error: record.error }));
  }
}
await Promise.all([worker(), worker()]);
if (failed) process.exitCode = 1;
