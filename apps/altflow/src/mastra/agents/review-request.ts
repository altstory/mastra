import { isUserAuthoredMessage } from '@mastra/core/agent';
import type { ProcessInputStepArgs } from '@mastra/core/processors';
import { z } from 'zod';
import { fileMutation } from '../services/turn-file-changes';
import { userTexts } from '../services/user-draft';
import { currentWork, unresolvedWork } from '../services/work-results';
import { SCENE, SECTION, scriptLineText } from '../tools/script-syntax';
import { resolveCreatorLocale } from './creator-output-language';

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
const scene = (line: string) =>
  SCENE.test(scriptLineText(line)) ||
  SECTION.test(line) ||
  /^\s*(?:#+\s*)?(?:△|第[\d一二三四五六七八九十]+场|INT\.|EXT\.)/iu.test(line);

function readScripts(calls: ReturnType<typeof currentWork>, attachments: string[], request: string) {
  const groups = new Map<string, typeof calls>();
  for (const call of calls) {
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
  const count = request.match(/(\d+|[一两二三四五六七八九十])(?:份|篇|个)(?:附件|文件|文档|剧本|稿件|稿子|脚本)/u)?.[1];
  const expected = count === '两' ? 2 : count ? Number(count) || '零一二三四五六七八九十'.indexOf(count) : undefined;
  if (!attachments.length && expected && groups.size !== expected) return;
  if (!attachments.length && !expected) {
    const multiple = /(?:跨文件|对照|多份|各份|两份|两篇|两稿|both|across|all files)/iu.test(request);
    if (multiple ? groups.size < 2 : groups.size !== 1) return;
  }
  const paths = attachments.length ? attachments : [...groups.keys()];
  const sources: Manuscript[] = [];
  for (const path of paths) {
    const pages = groups.get(path)!;
    const text = readScript(pages);
    if (!text?.trim()) return;
    const name = path.split('/').at(-1)!;
    const duplicate = paths.filter(p => p.split('/').at(-1) === name).length > 1;
    sources.push({ name: duplicate ? name + ' (' + (sources.length + 1) + ')' : name, text });
  }
  return sources;
}

type Manuscript = { name: string; text: string };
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

function currentIntent(request: string) {
  return request
    .replace(/(?:分别|特别|个别|区别)/gu, ' ')
    .replace(
      /(?:不(?:要|用|必|需(?:要)?)?|别|无需)(?:再|直接)?(?:贴|展示|引用|分析|比较|考虑)(?:一下)?(?:旧稿|旧版|原版)/gu,
      '',
    )
    .replace(
      /(?:刚刚?|之前|此前|先前)?(?:已(?:经)?)(?:保存|生成|写入|导出|修改|改写)(?:完毕|完成|好了|过|好|了)?/gu,
      '',
    )
    .replace(/(?:刚刚?|之前|此前|先前)(?:保存|生成|写入|导出|修改|改写)(?:过|好|了)?(?=的)/gu, '');
}
const attachmentPattern = /<attachment>\s*([^\n]+)\s*<\/attachment>/g;
function priorScript(args: ProcessInputStepArgs, request: string) {
  if (
    !/(?:上次|刚才|前面|之前|上文|上一版|最新|上面|刚发|上轮|previous|last draft|latest)/iu.test(request) ||
    /(?:旧版|对比|对照|最初|第一版|旧稿|比较|倒数|上上|原版|附件|文件|你写|你发|你刚|你上次|你之前|你改|第.+[集章]|其他会话|别的会话|其他项目)/u.test(
      request,
    )
  )
    return;
  const messages = args.messageList.get.all.db();
  const thread = args.messageList.serialize().memoryInfo;
  for (const msg of messages.slice(0, messages.findLastIndex(isUserAuthoredMessage)).reverse()) {
    if (
      (msg.threadId && thread?.threadId && msg.threadId !== thread.threadId) ||
      (msg.resourceId && thread?.resourceId && msg.resourceId !== thread.resourceId)
    )
      continue;
    if (msg.content.parts.some(p => p.type === 'tool-invocation' && fileMutation.test(p.toolInvocation.toolName)))
      return;
    if (!isUserAuthoredMessage(msg)) continue;
    if (
      msg.content.parts.some(
        p => p.type !== 'text' || /^<(?:pinned-knowledge|workspace-attachment|attachment)\b/u.test(p.text),
      )
    )
      return;
    const text = userTexts([msg])[0];
    if (!text) continue;
    const lines = text.split('\n'),
      start = lines.findIndex(scene);
    if (start >= 0) {
      if (/(?:旧版|作废|废稿|示例|不要用|仅供参考)/u.test(lines.slice(0, start).join('\n'))) return;
      return lines.slice(start).join('\n').trim();
    }
    if (
      /(?:改为|改成|替换|作废|换成|以.*为准|删掉|纠正|最新版|重新上传|设定变更|改掉|修改了|新设定|不再|推翻|更正|废弃|弃用|以此为准)/u.test(
        text,
      )
    )
      return;
  }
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
  const raw = userTexts([user])[0]?.replace(attachmentPattern, '').trim();
  if (!raw) return;
  const lines = raw.split('\n');
  const start = lines.findIndex(scene);
  const request = (start < 0 ? raw : lines.slice(0, start).join('\n')).trim();
  const review =
    /(?:审读|审稿|审查|检查|核对|分析|看看|找出|有没有|是否存在|review|check)/iu.test(request) &&
    /(?:事实|知情|承接|前后|矛盾|逻辑|漏洞|穿帮|连续性|一致性|冲突|continuity|contradiction|inconsisten)/iu.test(
      request,
    );
  if (!review && (start <= 0 || !/(?:续写|接着写)/u.test(request))) return;
  const intent = currentIntent(request);
  const action = intent.replace(
    /(?:不(?:要|用|必|需(?:要)?)?|别|无需)(?:再|直接)?(?:改写|改稿|修改|保存|写入|落稿|续写|接着写|重写|润色|改动)/gu,
    '',
  );
  const direct = !review;
  if (
    /(?:续写|接着写|continue writing)/iu.test(action) &&
    /导出|下载|链接|交付文件|记入|存入|另存|读取资料|知识库|资料库|检索|调用|查询|搜索|工具|技能|生成图片|生成视频|export|download|skill|search|save|present/iu.test(
      action,
    )
  )
    return;
  if (
    direct &&
    (!/(?:续写|接着写)/u.test(action) ||
      !/(?:分别|分支|路线|[A-F]\s*(?:线|路)|各写)/iu.test(request) ||
      /保存|写入|落稿|改写|重写|翻译|检查|分析|审读|附件|文件/u.test(action))
  )
    return;
  if (/(?:不要|不用|别|无需)(?:审读|检查|分析|核对)|do not (?:check|review)/iu.test(action)) return;
  const mixed =
    /(?:改稿|修改(?!建议|方案|意见)|帮我改|修复(?!建议)|纠正|接着写|续写|改写|扩写|重写|改编|润色|改好|直接改|分析人物|分析角色|写入|保存|落稿|导出|生成|创作|打分|评分|分数|排序|逐句|逐场|逐段|精确|改一|输出为|节奏|文笔|好玩|台词风格|分镜|人物塑造|结合|按.*格式|表格|JSON|翻译|rewrite|save|export|continue writing|polish|score)/iu.test(
      action,
    );
  const continuation =
    mixed &&
    !/(?:写入|保存|落稿|导出|评分|打分|改写|重写|润色|翻译|改编|逐场|逐段|格式|表格|JSON|save|export|format)/iu.test(
      action,
    ) &&
    /(?:检查|审读|分析|核对|review|check).*(?:续写|接着写|continue writing)/isu.test(action);
  const reviewFirst =
    continuation &&
    !/(?:只|仅)(?:输出|要|给|返回|写|展示)|(?:不用|不|不要)(?:展示|输出|给出|列出|返回)|only/iu.test(action);
  const calls = currentWork(messages);
  if (direct && calls.length) return;
  if (unresolvedWork(calls).length || calls.some(c => fileMutation.test(c.toolName))) return;
  const attachments = user.content.parts.flatMap(p =>
    p.type === 'text' ? Array.from(p.text.matchAll(attachmentPattern), m => m[1]!.trim()) : [],
  );
  if (direct && attachments.length) return;
  if (user.content.parts.some(p => p.type !== 'text') || new Set(attachments).size !== attachments.length) return;
  if (calls.some(c => c.toolName === 'ask_user')) return;
  const files = readScripts(calls, attachments, request);
  if (!files && (attachments.length || calls.some(c => readTool.test(c.toolName)))) {
    args.messageList.addSystem(
      '审读材料还未完整定位。核对本轮所有指定稿件，用 read_document 补读缺页。版本变更时从新版本开头重读，不得混用。若无法读全，只说明已读范围及缺失部分。',
      reviewTag,
    );
    return;
  }

  const inline = start > 0 ? lines.slice(start).join('\n').trim() : undefined;
  const previous = !files && !inline ? priorScript(args, intent) : undefined;
  const sources = [...(files ?? []), ...(inline || previous ? [{ name: '', text: inline ?? previous! }] : [])];
  if (!sources.some(s => s.text.split('\n').some(scene))) return;
  if (inline && /\n(?:请(?:你|帮|把|再|直接)|另外请|帮我|我的要求|我的问题)/u.test(inline)) return;
  const script = sources.map(s => s.text).join('\n\n');
  const locale = resolveCreatorLocale(args);
  const english =
    /英文回答|用英文|in english/iu.test(request) ||
    (!/中文回答|用中文|in chinese/iu.test(request) && (locale ? locale === 'en' : !/[\p{Script=Han}]/u.test(request)));
  const edits =
    !/(?:不要|不用|无需|不需要|别)(?:给出|提供|给)?(?:修改)?(?:建议|改法)|no suggestions/iu.test(intent) &&
    /(?:怎么改|如何改|修改意见|修改建议|改法|修改方案|修复建议|怎样改|怎么修|suggest|how to fix)/iu.test(request);
  return {
    script,
    request,
    english,
    edits,
    direct,
    mixed,
    reviewFirst,
    continuation,
    previous,
    sources,
    turn: user.id,
  };
}
export type ReviewRequest = NonNullable<ReturnType<typeof reviewRequest>>;
