import { z } from 'zod';
import { fileMutation } from '../services/turn-file-changes';
import { failedResult } from '../services/work-results';
import type { currentWork } from '../services/work-results';

export const reviewTag = 'altflow-script-review';
const readInput = z.object({
  path: z.string().min(1),
  showLineNumbers: z.boolean().optional(),
  characterOffset: z.number().optional(),
});
const page = z.object({
  path: z.string(),
  version: z.string().min(1),
  text: z.string(),
  offset: z.number(),
  nextCharacter: z.number().optional(),
  nextOffset: z.number().nullable(),
  coverage: z.object({ complete: z.boolean() }),
});
const readTool = /^(?:(?:mastra_)?workspace_)?read_file$|^read_document$/;
export function readScripts(calls: ReturnType<typeof currentWork>, attachments: string[] = []) {
  const groups = new Map<string, typeof calls>();
  for (const call of calls) {
    if (fileMutation.test(call.toolName) && !failedResult(call.result, call.toolName)) {
      const target = readInput.safeParse(call.args).data;
      if (target) groups.delete(target.path);
      else groups.clear();
      continue;
    }
    if (!readTool.test(call.toolName)) continue;
    const input = readInput.safeParse(call.args).data;
    if (!input || (attachments.length && !attachments.includes(input.path))) return;
    const { path } = input;
    const parsed = page.safeParse(call.result).data;
    const reset = parsed?.offset === 1 && !input.characterOffset;
    const group = reset ? [] : (groups.get(path) ?? []);
    group.push(call);
    groups.set(path, group);
  }
  if (!groups.size || attachments.some(path => !groups.has(path))) return;
  const paths = attachments.length ? attachments : [...groups.keys()];
  const sources: Manuscript[] = [];
  for (const path of paths) {
    const pages = groups.get(path)!;
    const text = readScript(pages);
    if (!text?.trim()) return;
    const name = path.split('/').at(-1)!;
    const duplicate = paths.filter(p => p.split('/').at(-1) === name).length > 1;
    const version = page.safeParse(pages.at(-1)?.result).data?.version;
    sources.push({ name: duplicate ? name + ' (' + (sources.length + 1) + ')' : name, text, path, version });
  }
  return sources;
}

type Manuscript = { name: string; text: string; path?: string; version?: string };
function readScript(calls: ReturnType<typeof currentWork>) {
  const pages: string[] = [];
  let version: string | undefined;
  let offset: number | null = 1;
  let character = 0;
  for (const call of calls) {
    const input = readInput.safeParse(call.args);
    if (!input.success || character !== (input.data.characterOffset ?? 0)) return;
    if (typeof call.result === 'string' && call.toolName !== 'read_document' && calls.length === 1) {
      const [header, ...lines] = call.result.split('\n');
      if (!/ \(\d+ bytes\)$/.test(header!) || call.result.includes('[output truncated:')) return;
      return lines.map(line => (input.data.showLineNumbers === false ? line : line.replace(/^ *\d+→/, ''))).join('\n');
    }
    const p = page.safeParse(call.result).data;
    if (
      !p ||
      p.path !== input.data.path ||
      (version && p.version !== version) ||
      offset !== p.offset ||
      (p.nextOffset === null && !p.coverage.complete)
    )
      return;
    if (pages.length && !character) pages.push('\n');
    pages.push(p.text);
    version = p.version;
    offset = p.nextOffset;
    character = p.nextCharacter ?? 0;
  }
  if (offset === null && !character) return pages.join('');
}

export type ReviewRequest = {
  script: string;
  request: string;
  english: boolean;
  edits: boolean;
  sources: Manuscript[];
};
