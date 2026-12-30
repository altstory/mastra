import { isUserAuthoredMessage } from '@mastra/core/agent';
import type { MastraDBMessage } from '@mastra/core/agent';
import { SECTION } from '../tools/script-syntax';

/** Returned to the model as a normal result, so the save tool stays available for the corrected call. */
export class UserDraftNotSaved extends Error {}

const attachment = /^<(?:attachment|workspace-attachment)[\s>]/;
const lf = (text: string) => text.replace(/\r\n?/g, '\n');

/** What the user typed or pasted, newest first: their messages and their answers to ask_user. */
export function userTexts(messages: readonly MastraDBMessage[], latestOnly = false) {
  const texts: string[] = [];
  for (const message of [...messages].reverse()) {
    if (isUserAuthoredMessage(message)) {
      const text = message.content.parts
        .flatMap(part => (part.type === 'text' && !attachment.test(part.text) ? [part.text] : []))
        .join('\n');
      if (text.trim()) texts.push(lf(text));
      if (latestOnly) break;
      continue;
    }
    if (message.role !== 'assistant') continue;
    for (const part of [...message.content.parts].reverse()) {
      if (part.type !== 'tool-invocation' || part.toolInvocation.toolName !== 'ask_user') continue;
      if (part.toolInvocation.state !== 'result') continue;
      const result: unknown = part.toolInvocation.result;
      if (typeof result !== 'object' || result === null || !('answer' in result)) continue;
      if ('isError' in result && result.isError) continue;
      if (typeof result.answer === 'string' && result.answer.trim()) texts.push(lf(result.answer));
      if (Array.isArray(result.answer) && result.answer.every(item => typeof item === 'string'))
        texts.push(lf(result.answer.join('、')));
      if (latestOnly && texts.length) return texts;
    }
  }
  return texts;
}

export type TextRange = { start: string; end: string };

/** Copies the pasted manuscript out of the user's own message; the model only points at where it starts and ends. */
export function pastedDraft(messages: readonly MastraDBMessage[], range: TextRange) {
  const start = lf(range.start).trim();
  const end = lf(range.end).trim();
  for (const text of userTexts(messages)) {
    const from = text.indexOf(start);
    const to = text.lastIndexOf(end);
    if (from < 0 && to < 0) continue;
    if (from < 0 || to < from || to + end.length < from + start.length)
      throw new UserDraftNotSaved('没有保存。较新的用户消息只匹配了部分原文，请核对这版稿子的首尾，不要回退到旧稿。');
    const repeated = text.indexOf(start, from + start.length) >= 0;
    const lineStart = text.lastIndexOf('\n', from - 1) + 1;
    const after = to + end.length;
    const lineEnd = text.indexOf('\n', after);
    const prefix = text.slice(lineStart, from);
    const suffix = text.slice(after, lineEnd < 0 ? text.length : lineEnd);
    const heading = /^[ \t]*#{1,6}[ \t]+/.exec(prefix + start);
    const keepPrefix =
      /^[ \t]*(?:#{1,6}[ \t]+)?(?:\*\*|__|\*|_|~~|\x60)?$/.test(prefix) ||
      (heading !== null && prefix.length < heading[0].length);
    const keepSuffix = /^(?:\*\*|__|\*|_|~~|\x60)[ \t]*$/.test(suffix);
    return {
      text: text.slice(keepPrefix ? lineStart : from, keepSuffix ? (lineEnd < 0 ? text.length : lineEnd) : after),
      repeated,
    };
  }
  throw new UserDraftNotSaved(
    '没有保存：在用户的消息里找不到这样开头和结尾的稿子。fromUser.start、fromUser.end 要从用户消息里逐字照抄（含标点），各取一小句。不要改用 content 重打用户的稿子。',
  );
}

const headings = (text: string) =>
  new Set(
    text.split('\n').flatMap(line => {
      const match = line.match(SECTION);
      return match
        ? [
            match[1]!
              .replace(/\s/g, '')
              .toUpperCase()
              .replace(/^EP0+(?=\d)/, 'EP'),
          ]
        : [];
    }),
  );

/** Puts the pasted text into the existing file without silently dropping episodes the user did not paste. */
export function mergeDraft(
  previous: string | undefined,
  draft: string,
  options: { replace?: TextRange; allowRemovedSections?: boolean; trailingNewline?: boolean },
) {
  if (options.replace) {
    if (previous === undefined)
      throw new UserDraftNotSaved('没有保存：还没有这份文件，不能只替换其中一段。去掉 replace 再保存。');
    const before = lf(previous);
    const start = lf(options.replace.start).trim();
    const end = lf(options.replace.end).trim();
    const from = before.indexOf(start);
    const to = from < 0 ? -1 : before.indexOf(end, from);
    if (to < 0 || to + end.length < from + start.length)
      throw new UserDraftNotSaved(
        '没有保存：在原文件里找不到 replace 指定的开头或结尾。先 read_file 读最新内容，再逐字照抄。',
      );
    if (before.indexOf(start, from + 1) >= 0 || before.indexOf(end, to + 1) >= 0)
      throw new UserDraftNotSaved('没有保存：replace 的开头或结尾在原文件里不止一处。换成更长、只出现一次的原文。');
    return before.slice(0, from) + draft + before.slice(to + end.length);
  }
  if (previous !== undefined && !options.allowRemovedSections) {
    const kept = headings(draft);
    const missing = [...headings(lf(previous))].filter(item => !kept.has(item));
    if (missing.length)
      throw new UserDraftNotSaved(
        `没有保存：原文件里的 ${missing.slice(0, 10).join('、')}${missing.length > 10 ? ` 等 ${missing.length} 处` : ''} 不在用户贴的稿子里，整份覆盖会丢掉。用户只贴了一部分时，用 replace 指明替换原文件的哪一段；用户确认过要删掉它们，才填 allowRemovedSections。`,
      );
  }
  return draft + (options.trailingNewline === false ? '' : '\n');
}
