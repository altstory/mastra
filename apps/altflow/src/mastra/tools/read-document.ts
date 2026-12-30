import { createHash } from 'node:crypto';
import { toolIdentity } from '@mastra/altflow-tools';
import type { ProcessInputStepArgs } from '@mastra/core/processors';
import { MASTRA_NORMALIZED_USER_KEY } from '@mastra/core/request-context';
import type { ToolAction, ToolExecutionContext } from '@mastra/core/tools';
import { createTool } from '@mastra/core/tools';
import { z } from 'zod';
import { isOfficeDocument } from '../services/office';
import type { OfficeReader } from '../services/office';

const inputSchema = z.object({
  path: z.string().min(1).max(2048),
  offset: z.number().int().min(1).optional(),
  version: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional()
    .describe('接续读取时传入上一页的 version，防止混用两版原文'),
  characterOffset: z.number().int().nonnegative().optional().describe('超长行续读时传入上一页的 nextCharacter'),
  limit: z.number().int().min(1).max(2000).optional(),
});
const readFileSchema = inputSchema.extend({ limit: z.number().int().min(1).optional() });
function executable(value: unknown): value is ToolAction<any, any> {
  return Boolean(
    value && typeof value === 'object' && 'id' in value && 'execute' in value && typeof value.execute === 'function',
  );
}
type Cursor = { line: number; character: number };
type Range = { start: Cursor; end: Cursor };
type Pages = Map<string, { version: string; ranges: Range[] }>;
const compare = (a: Cursor, b: Cursor) => a.line - b.line || a.character - b.character;

function recordPage(ranges: Range[], page: Range, totalLines: number) {
  ranges.push(page);
  ranges.sort((a, b) => compare(a.start, b.start));
  let count = 0;
  for (const range of ranges) {
    const previous = ranges[count - 1];
    if (!previous || compare(previous.end, range.start) < 0) ranges[count++] = range;
    else if (compare(previous.end, range.end) < 0) previous.end = range.end;
  }
  ranges.length = count;
  const first = ranges[0]!;
  const beginning = { line: 1, character: 0 };
  const gap = compare(first.start, beginning) === 0 ? first.end : beginning;
  return gap.line > totalLines
    ? { complete: true }
    : { complete: false, nextMissingLine: gap.line, nextMissingCharacter: gap.character };
}

export function createDocumentTools(reader: OfficeReader) {
  const reads = new WeakMap<object, Pages>();
  const readBody = async (
    input: z.infer<typeof inputSchema>,
    owner: string,
    context: ToolExecutionContext | undefined,
  ) => {
    const text = await reader.read(owner, input.path, context?.abortSignal);
    const version = createHash('sha256').update(text).digest('hex');
    const lines = text.split(/\r?\n/);
    const offset = input.offset ?? 1;
    const character = input.characterOffset ?? 0;
    const base = { path: input.path, version, totalLines: lines.length, offset };
    if (input.version && input.version !== version)
      return { ...base, error: '原文版本已变化，请从当前版本重新读取所需范围。' };
    const first = lines[offset - 1];
    if (
      first === undefined ||
      (character && (character >= first.length || /[\uDC00-\uDFFF]/.test(first.charAt(character))))
    )
      return { ...base, error: '读取位置无效，请使用上次返回的 nextOffset 和 nextCharacter。' };
    const limit = 80_000;
    let body = first.slice(character, character + limit);
    let end = { line: offset + 1, character: 0 };
    if (character + body.length < first.length) {
      if (/[\uD800-\uDBFF]$/.test(body)) body = body.slice(0, -1);
      end = { line: offset, character: character + body.length };
    } else {
      const stop = Math.min(lines.length, offset - 1 + (input.limit ?? 500));
      while (end.line <= stop) {
        const line = lines[end.line - 1]!;
        if (body.length + 1 + line.length > limit) break;
        body += '\n' + line;
        end.line++;
      }
    }
    const key = JSON.stringify([
      owner,
      context?.agent?.threadId,
      context?.agent?.runId,
      input.path.replace(/^\/+/, ''),
    ]);
    const scope = context?.requestContext;
    const pages: Pages = (scope && reads.get(scope)) ?? new Map();
    if (scope && context?.agent?.runId) reads.set(scope, pages);
    const prior = pages.get(key);
    const ranges = prior?.version === version ? prior.ranges : [];
    pages.set(key, { version, ranges });
    const coverage = recordPage(ranges, { start: { line: offset, character }, end }, lines.length);
    return {
      ...base,
      text: body,
      coverage,
      nextOffset: end.line <= lines.length ? end.line : null,
      ...(end.character ? { nextCharacter: end.character } : {}),
      ...(prior && prior.version !== version ? { versionChanged: true } : {}),
    };
  };
  const read = createTool({
    id: 'read_document',
    description:
      'Read plain text (TXT, Markdown, CSV, JSON, XML, HTML) in UTF-8, GBK or GB18030, or read DOC/DOCX/ODT, XLS/XLSX/ODS, PPT/PPTX/ODP or PDF in the authenticated private workspace. Office documents use DSH LibreOffice Kit. Originals stay intact. offset/limit select lines; scanned images require OCR. Continue with version, nextOffset and characterOffset=nextCharacter when present. For full reads, fill coverage gaps at nextMissingLine/nextMissingCharacter even if nextOffset is null. Coverage describes returned text, not understanding.',
    inputSchema,
    execute: async (input, context) => readBody(input, toolIdentity(context).userId, context),
  });
  const path = z.string().min(1).max(2048);
  const sheet = z.string().max(240).optional();
  const convert = createTool({
    id: 'office_convert',
    description:
      'Convert a document, workbook, or presentation in the private workspace. CSV conversion accepts an exact sheet name. Deliver the output paths with present.',
    inputSchema: z.object({
      path,
      format: z.enum(['pdf', 'docx', 'odt', 'txt', 'xlsx', 'ods', 'csv', 'pptx', 'odp']),
      sheet,
    }),
    execute: async ({ path, ...options }, context) =>
      reader.produce(toolIdentity(context).userId, path, 'convert', options, context?.abortSignal),
  });
  const render = createTool({
    id: 'office_render',
    description:
      'Render up to eight document pages, slides, or worksheet views as PNG. Open a rendered PNG with the workspace file reader to inspect the layout. Pass one-based page numbers or, for a workbook, a sheet name and optional A1 range. Deliver the output paths with present.',
    inputSchema: z.object({
      path,
      pages: z.array(z.number().int().positive()).min(1).max(8).optional(),
      sheet,
      range: z
        .string()
        .regex(/^\$?[A-Z]{1,3}\$?[1-9]\d{0,6}:\$?[A-Z]{1,3}\$?[1-9]\d{0,6}$/i)
        .optional(),
      dpi: z.number().int().min(24).max(192).optional(),
    }),
    execute: async ({ path, ...options }, context) =>
      reader.produce(toolIdentity(context).userId, path, 'render', options, context?.abortSignal),
  });
  const recalculate = createTool({
    id: 'office_recalculate',
    description: 'Recalculate workbook formulas in a separate XLSX or ODS file. Deliver the output path with present.',
    inputSchema: z.object({ path, format: z.enum(['xlsx', 'ods']).optional() }),
    execute: async ({ path, ...options }, context) =>
      reader.produce(toolIdentity(context).userId, path, 'recalculate', options, context?.abortSignal),
  });
  return {
    tools: { read_document: read, office_convert: convert, office_render: render, office_recalculate: recalculate },
    processor: {
      id: 'altflow-office-reader',
      processInputStep(args: ProcessInputStepArgs) {
        const tools = { ...args.tools };
        // Keep raw encodings available for file copies/downloads; text reads use the body parser.
        for (const [name, tool] of Object.entries(tools)) {
          if (!executable(tool) || tool.id !== 'mastra_workspace_read_file' || !tool.execute) continue;
          const original = tool.execute;
          tools[name] = {
            ...tool,
            execute: async (input: unknown, context: ToolExecutionContext) => {
              const parsed = readFileSchema.safeParse(input);
              const encoding = input && typeof input === 'object' && 'encoding' in input ? input.encoding : undefined;
              if (
                parsed.success &&
                isOfficeDocument(parsed.data.path) &&
                (!encoding || encoding === 'utf8' || encoding === 'utf-8')
              )
                return readBody(
                  { ...parsed.data, limit: Math.min(parsed.data.limit ?? 500, 2000) },
                  z.object({ id: z.string().min(1) }).parse(args.requestContext?.getRaw(MASTRA_NORMALIZED_USER_KEY)).id,
                  context,
                );
              return original(input, context);
            },
          };
        }
        return { tools };
      },
    },
  };
}
