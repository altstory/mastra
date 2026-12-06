export function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function decodeJsonText(value: unknown, open: '[' | '{'): unknown {
  if (typeof value !== 'string') return value;
  const text = value.trim();
  if (!text.startsWith(open)) return value;
  // Some providers append the enclosing argument object's closing brace to the encoded value.
  const candidates = [text, ...(text.endsWith('}') ? [text.slice(0, -1).trimEnd()] : [])];
  for (const candidate of candidates) {
    try {
      const decoded: unknown = JSON.parse(candidate);
      if (open === '[' ? Array.isArray(decoded) : isRecord(decoded)) return decoded;
    } catch {
      // Incomplete or ambiguous content must still fail schema validation.
    }
  }
  return value;
}

export function withInputNormalizer<Schema extends { '~standard': { validate: (input: unknown) => unknown } }>(
  schema: Schema,
  normalize: (input: unknown) => unknown,
) {
  return {
    '~standard': {
      ...schema['~standard'],
      validate: (input: unknown) => schema['~standard'].validate(normalize(input)),
    },
  } as Schema;
}

/** Validates with `schema` but advertises the JSON schema of `advertised`, so accepted-but-deprecated fields stay out of the model's tool schema. */
export function withAdvertisedSchema<Schema extends { '~standard': object }>(
  schema: Schema,
  advertised: { '~standard': { jsonSchema: unknown } },
) {
  return { '~standard': { ...schema['~standard'], jsonSchema: advertised['~standard'].jsonSchema } } as Schema;
}
