import { resolveCurrentSpan } from '@mastra/core/observability';
import type { JSONSchema7 } from '@mastra/schema-compat';
import { toStandardSchema } from '@mastra/schema-compat/schema';
import { applicationLogger } from '../application-log';
import { creatorMeterContext } from '../creator-meter';
import { isRecord } from '../tools/encoded-json';
import { repairToolCallInput } from './tool-call-repair';

function allowsNull(s: JSONSchema7 | boolean): boolean {
  if (typeof s === 'boolean') return s;
  if (s.enum) return s.enum.includes(null);
  if ('const' in s) return s.const === null;
  const variants: (JSONSchema7 | boolean)[] | undefined = s.oneOf ?? s.anyOf;
  return variants
    ? variants.some(allowsNull)
    : !s.type || s.type === 'null' || (Array.isArray(s.type) && s.type.includes('null'));
}

function restoreOptionals(value: unknown, s: JSONSchema7 | boolean, depth = 0) {
  if (typeof s === 'boolean' || depth > 40) return;
  if (Array.isArray(value)) {
    const item = s.items;
    if (item && !Array.isArray(item)) for (const child of value) restoreOptionals(child, item, depth + 1);
    return;
  }
  if (!isRecord(value)) return;
  const variants: (JSONSchema7 | boolean)[] | undefined = s.oneOf ?? s.anyOf;
  if (variants) {
    const matches = variants.filter(
      v =>
        typeof v === 'object' &&
        Object.entries(v.properties ?? {}).every(
          ([key, prop]) => !isRecord(prop) || !('const' in prop) || value[key] === prop.const,
        ),
    );
    if (matches.length === 1) restoreOptionals(value, matches[0], depth + 1);
    return;
  }
  for (const [key, prop] of Object.entries(s.properties ?? {})) {
    if (!Object.hasOwn(value, key)) continue;
    if (value[key] === null && !s.required?.includes(key) && prop !== false && !allowsNull(prop)) delete value[key];
    else restoreOptionals(value[key], prop, depth + 1);
  }
}

export async function checkedToolCallInput(
  input: string,
  name: string,
  schema?: JSONSchema7,
  toolCallId?: string,
  modelId?: string,
  mode = 'compatible',
) {
  let output = input;
  let outcome = 'valid';
  let rawJson = false;
  let repaired = false;
  try {
    let value: unknown;
    try {
      value = JSON.parse(input);
      rawJson = isRecord(value);
    } catch {
      if (!input.trimEnd().endsWith('}')) throw new Error('incomplete tool input');
      output = repairToolCallInput(input, name);
      value = JSON.parse(output);
      repaired = true;
    }
    if (!isRecord(value)) outcome = 'invalid-json';
    else if (!schema) outcome = 'unknown-tool';
    else {
      if (mode === 'strict') {
        restoreOptionals(value, schema);
        output = JSON.stringify(value);
      }
      const checked = await toStandardSchema(schema)['~standard'].validate(value);
      if (checked.issues) outcome = 'invalid-schema';
    }
  } catch {
    outcome = rawJson ? 'validation-error' : 'invalid-json';
  }
  const job_id = creatorMeterContext.getStore()?.operationId;
  const event = 'tool.input.checked';
  const valid = outcome === 'valid';
  applicationLogger[valid && !repaired ? 'info' : 'warn'](event, {
    event,
    model_id: modelId,
    stage: mode,
    tool: name,
    tool_call_id: toolCallId,
    ...(job_id && { job_id }),
    model_trace_id: resolveCurrentSpan()?.traceId,
    outcome,
    rawJson,
    repaired: repaired && valid,
    bytes: Buffer.byteLength(input),
    ...(!valid && { error_code: 'TOOL_INPUT_INVALID', error_type: 'ToolInputError' }),
  });
  return outcome === 'valid' ? output : input;
}
