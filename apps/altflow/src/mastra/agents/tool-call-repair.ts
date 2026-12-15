import { jsonrepair } from 'jsonrepair';

const callTokens = /<\|[^|]*\|>\s*/g;
const isObject = (value: unknown) => typeof value === 'object' && value !== null && !Array.isArray(value);

function parsesAsObject(text: string) {
  try {
    return isObject(JSON.parse(text));
  } catch {
    return false;
  }
}

function containerEnd(text: string, start: number) {
  const open = text[start];
  const close = open === '{' ? '}' : ']';
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < text.length; index++) {
    const char = text[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
    } else if (char === '"') inString = true;
    else if (char === open) depth++;
    else if (char === close && --depth === 0) return index + 1;
  }
  return -1;
}

function escapeEmbeddedJson(text: string) {
  let inString = false;
  let from = 0;
  let result = '';
  // Bound rescans when prose contains many unmatched opening brackets.
  let budget = text.length * 2;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (inString && char === '\\') {
      i++;
      continue;
    }
    if (char === '"') inString = !inString;
    if (!inString || (char !== '{' && char !== '[')) continue;
    const end = containerEnd(text, i);
    budget -= (end < 0 ? text.length : end) - i;
    if (budget < 0) return undefined;
    if (end < 0) continue;
    const fragment = text.slice(i, end);
    if (!fragment.includes('"')) continue;
    try {
      JSON.parse(fragment);
    } catch {
      continue;
    }
    result += text.slice(from, i) + JSON.stringify(fragment).slice(1, -1);
    from = end;
    i = end - 1;
  }
  return from ? result + text.slice(from) : undefined;
}

/** Closing brackets left over after the object ended, up to the comma that resumes the properties. */
const strayClosers = /^[\]}\s]*,/;

/**
 * A model sometimes closes the object early and writes the remaining properties after it: `{...},"title":"x"}`.
 * The early close may carry extra closers it never opened, as if the object sat in an array: `{...}],"title":"x"}`.
 */
function mergeStrayClose(text: string) {
  if (!text.startsWith('{')) return undefined;
  const end = containerEnd(text, 0);
  const tail = end > 0 ? text.slice(end).trimStart() : '';
  const closers = strayClosers.exec(tail);
  if (!closers) return undefined;
  try {
    const head: unknown = JSON.parse(text.slice(0, end));
    if (!isObject(head)) return undefined;
    const rest = `{${tail.slice(closers[0].length).trimStart()}`;
    const body: unknown = parsesAsObject(rest) ? JSON.parse(rest) : JSON.parse(jsonrepair(rest));
    return isObject(body) ? JSON.stringify({ ...(body as object), ...(head as object) }) : undefined;
  } catch {
    return undefined;
  }
}

const missingColon = /Expected ':' after property name in JSON at position (\d+)/;
const nextProperty = /,\s*"[A-Za-z_][A-Za-z0-9_]*"\s*:/;

/**
 * A model sometimes writes a property name and then its text with no colon and no quotes: `"question" Which one, "A" or B?,"title":"x"}`.
 * The value runs to the next property or the closing brace, so it is quoted as one string; repeated for each such property.
 */
function addMissingColons(text: string) {
  let current = text;
  for (let attempt = 0; attempt < 8; attempt++) {
    try {
      JSON.parse(current);
      return current;
    } catch (cause) {
      const at = missingColon.exec(cause instanceof Error ? cause.message : '')?.[1];
      if (at === undefined) return undefined;
      const start = Number(at);
      const rest = current.slice(start);
      const boundary = nextProperty.exec(rest);
      const end = boundary ? start + boundary.index : current.trimEnd().lastIndexOf('}');
      if (end <= start) return undefined;
      const raw = current.slice(start, end).trim();
      if (!raw) return undefined;
      const value = raw.startsWith('"') ? raw : JSON.stringify(raw);
      current = `${current.slice(0, start).trimEnd()}: ${value}${current.slice(end)}`;
    }
  }
  return undefined;
}

const snippetRadius = 100;

/** Keeps only JSON punctuation and whitespace so the log shows where the structure broke without any user text. */
const structureOnly = (text: string) => text.replace(/[^{}[\]:,"\\\s]/gu, 'x');

/** One diagnostic line for arguments that were cut off or could not be parsed; never throws and never logs user text. */
function logToolInput(
  outcome: 'unrepairable' | 'truncated',
  toolName: string | undefined,
  input: string,
  text: string,
) {
  try {
    if (!input.trim()) return;
    let error = 'parsed but is not a JSON object';
    try {
      JSON.parse(text);
    } catch (cause) {
      // V8 messages quote the offending token and a slice of the input; mask both.
      error = (cause instanceof Error ? cause.message : String(cause))
        .replace(/token '(.+?)'/u, (_, token: string) => `token '${structureOnly(token)}'`)
        .replace(/, (?:\.\.\.)?".*"(?:\.\.\.)? is not valid JSON$/su, ' is not valid JSON');
    }
    const position = /position (\d+)/.exec(error)?.[1];
    const at = position === undefined ? undefined : Number(position);
    const around =
      at !== undefined && at <= text.length
        ? { position: at, snippet: structureOnly(text.slice(Math.max(0, at - snippetRadius), at + snippetRadius)) }
        : text.length <= snippetRadius * 2
          ? { snippet: structureOnly(text) }
          : { head: structureOnly(text.slice(0, snippetRadius)), tail: structureOnly(text.slice(-snippetRadius)) };
    console.warn(
      `[altflow tool-repair] ${JSON.stringify({ outcome, tool: toolName, inputLength: input.length, error, ...around })}`,
    );
  } catch {
    // diagnostics must never affect the tool call
  }
}

/** Returns a valid JSON object string for malformed tool-call arguments, or the original input when it cannot be repaired. */
export function repairToolCallInput(input: string, toolName?: string) {
  if (parsesAsObject(input) || parsesAsObject(input.replace(callTokens, '').trim())) return input;
  const escaped = escapeEmbeddedJson(input);
  if (escaped && parsesAsObject(escaped)) return escaped;
  const cleaned = input.replace(callTokens, '').trim();
  const cutOff = !cleaned.endsWith('}');
  const merged = mergeStrayClose(cleaned);
  if (merged) return merged;
  const colons = addMissingColons(cleaned);
  if (colons && parsesAsObject(colons)) return colons;
  try {
    const repaired = jsonrepair(cleaned);
    if (parsesAsObject(repaired)) {
      if (cutOff) logToolInput('truncated', toolName, input, cleaned);
      return repaired;
    }
  } catch {
    // fall through to the diagnostic below
  }
  logToolInput('unrepairable', toolName, input, cleaned);
  return input;
}
