import { isUserAuthoredMessage } from '@mastra/core/agent';
import type { ProcessInputStepArgs } from '@mastra/core/processors';
import { z } from 'zod';
import { userTexts } from '../services/user-draft';
import { currentWork, unresolvedWork } from '../services/work-results';
import { SCENE, SECTION, scriptLineText } from '../tools/script-syntax';
import { resolveCreatorLocale } from './creator-output-language';

const page = z.object({
  path: z.string(),
  version: z.string().min(1),
  text: z.string(),
  offset: z.number(),
  nextOffset: z.number().nullable(),
  coverage: z.object({ complete: z.boolean() }),
});
const readTool = /^(?:(?:mastra_)?workspace_)?read_file$|^read_document$/;
const scene = (line: string) =>
  SCENE.test(scriptLineText(line)) ||
  SECTION.test(line) ||
  /^\s*(?:#+\s*)?(?:△|第[\d一二三四五六七八九十]+场|INT\.|EXT\.)/iu.test(line);

function readScript(args: ProcessInputStepArgs, attachments: string[]) {
  const calls = args.steps.flatMap(step => step.toolCalls ?? []);
  const reads = calls.filter(c => readTool.test(c.toolName));
  if (
    !reads.length ||
    calls.some(
      c => !readTool.test(c.toolName) && !/(?:list_files|list_directory|skill_read|knowledge_read)$/.test(c.toolName),
    )
  )
    return;
  const ids = new Set(reads.map(c => c.toolCallId));
  const pages: string[] = [];
  let version: string | undefined;
  let offset: number | null = 1;
  let path: string | undefined;
  for (const call of currentWork(args.messageList.get.all.db())) {
    if (!ids.delete(call.toolCallId)) continue;
    const input = z
      .object({ path: z.string(), showLineNumbers: z.boolean().optional(), characterOffset: z.number().optional() })
      .safeParse(call.args);
    if (!input.success || input.data.characterOffset || (path && path !== input.data.path)) return;
    path = input.data.path;
    if (attachments.length && !attachments.includes(path)) return;
    if (typeof call.result === 'string' && call.toolName !== 'read_document' && reads.length === 1) {
      const [header, ...lines] = call.result.split('\n');
      if (!/ \(\d+ bytes\)$/.test(header!) || call.result.includes('[output truncated:')) return;
      return lines.map(line => (input.data.showLineNumbers === false ? line : line.replace(/^ *\d+→/, ''))).join('\n');
    }
    const parsed = page.safeParse(call.result);
    if (!parsed.success) return;
    const p = parsed.data;
    if (
      p.path !== path ||
      (version && p.version !== version) ||
      offset !== p.offset ||
      (p.nextOffset === null && !p.coverage.complete)
    )
      return;
    version = p.version;
    offset = p.nextOffset;
    pages.push(p.text);
  }
  if (!ids.size && offset === null) return pages.join('\n');
}

export function reviewRequest(args: ProcessInputStepArgs) {
  const messages = args.messageList.get.all.db();
  const user = messages.findLast(isUserAuthoredMessage);
  if (!user || args.structuredOutput || args.toolChoice === 'required' || typeof args.toolChoice === 'object') return;
  if (
    user.content.parts.some(
      part => part.type === 'text' && /^<(?:pinned-knowledge|workspace-attachment)\b/u.test(part.text),
    )
  )
    return;
  const raw = userTexts([user])[0];
  if (!raw) return;
  const lines = raw.split('\n');
  const start = lines.findIndex(scene);
  const request = (start < 0 ? raw : lines.slice(0, start).join('\n')).trim();
  if (
    !/(?:审读|审稿|审查|检查|核对|分析|看看|找出|有没有|是否存在|review|check)/iu.test(request) ||
    !/(?:事实|知情|承接|前后|矛盾|逻辑|漏洞|穿帮|连续性|一致性|冲突|continuity|contradiction|inconsisten)/iu.test(
      request,
    )
  )
    return;
  const action = request.replace(
    /(?:不(?:要|用|必|需(?:要)?)?|别|无需)(?:再|直接)?(?:改写|改稿|修改|保存|写入|落稿|续写|重写|润色|改动)/gu,
    '',
  );
  if (
    /(?:(?:不要|不用|别|无需)(?:审读|检查|分析|核对)|改稿|修改(?!建议|方案|意见)|帮我改|修复(?!建议)|纠正|接着写|续写|改写|扩写|重写|改编|润色|改好|直接改|分析人物|分析角色|写入|保存|落稿|导出|生成|创作|打分|评分|分数|排序|逐句|逐场|逐段|精确|改一|输出为|节奏|文笔|好玩|台词风格|分镜|人物塑造|结合|之前|上文|上次|刚才|按.*格式|表格|JSON|翻译|rewrite|save|export|continue writing|polish|score)/iu.test(
      action,
    )
  )
    return;
  if (unresolvedWork(currentWork(messages)).length) return;
  const attachments = user.content.parts.flatMap(p =>
    p.type === 'text'
      ? Array.from(p.text.matchAll(/<attachment>\s*([^\n]+)\s*<\/attachment>/g), m => m[1]!.trim())
      : [],
  );
  if (attachments.length > 1 || user.content.parts.some(p => p.type !== 'text')) return;
  const script =
    start > 0 && !args.steps.length && !attachments.length
      ? lines.slice(start).join('\n').trim()
      : start < 0
        ? readScript(args, attachments)
        : undefined;
  if (
    !script ||
    !script.split('\n').some(scene) ||
    /\n(?:请(?:你|帮|把|再|直接)|另外请|帮我|我的要求|我的问题)/u.test(script)
  )
    return;
  const locale = resolveCreatorLocale(args);
  const english =
    /英文回答|用英文|in english/iu.test(request) ||
    (!/中文回答|用中文|in chinese/iu.test(request) && (locale ? locale === 'en' : !/[\p{Script=Han}]/u.test(request)));
  const edits =
    !/(?:不要|不用|无需|不需要|别)(?:给出|提供|给)?(?:修改)?(?:建议|改法)|no suggestions/iu.test(request) &&
    /(?:怎么改|如何改|修改意见|修改建议|改法|修改方案|修复建议|怎样改|怎么修|suggest|how to fix)/iu.test(request);
  return { script, request, english, edits };
}
export type ReviewRequest = NonNullable<ReturnType<typeof reviewRequest>>;
