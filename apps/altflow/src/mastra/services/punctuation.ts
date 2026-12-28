import { SECTION } from '../tools/script-syntax';

/**
 * Punctuation facts the model cannot be trusted to report about its own text. Advisory only: it never rejects a save
 * and never judges style, it only points at places a person would want to look at.
 */
export type PunctuationIssue = { key: string; text: string };

const pairs: Record<string, string> = { '（': '）', '“': '”', '「': '」', '『': '』', '《': '》', '【': '】' };
const closers = new Map(Object.entries(pairs).map(([open, close]) => [close, open]));
const wide = (char: string) => (char === '(' ? '（' : char === ')' ? '）' : char);
/** A quotation or an aside may run over several paragraphs; past this many lines it was most likely never closed. */
const maxSpan = 8;

const clip = (line: string) => {
  const chars = [...line.trim()];
  return chars.length > 30 ? chars.slice(0, 30).join('') + '…' : chars.join('');
};

function unpaired(lines: string[]) {
  const issues: { line: number; char: string }[] = [];
  // Lines of the marks still open, per opening character, oldest first.
  const open = new Map<string, number[]>(Object.keys(pairs).map(char => [char, []]));
  const expire = (before: number) => {
    for (const [char, stack] of open) {
      const kept = stack.findIndex(line => line > before);
      for (const line of stack.splice(0, kept < 0 ? stack.length : kept)) issues.push({ line, char });
    }
  };
  for (const [index, raw] of lines.entries()) {
    expire(SECTION.test(raw) ? index - 1 : index - maxSpan - 1);
    // List markers such as "1）" have no opening bracket.
    const line = raw.replace(/^(\s*[\da-z一二三四五六七八九十]{1,3})[）)]/i, '$1 ');
    const start = line.search(/\S/);
    for (let at = 0; at < line.length; at++) {
      const char = wide(line[at]!);
      const stack = open.get(char);
      if (stack) {
        // Paragraphs of one long quotation each start with an opening mark and only the last one closes.
        if (char === '“' && at === start && stack.length) stack.pop();
        stack.push(index);
      } else if (closers.has(char) && open.get(closers.get(char)!)!.pop() === undefined) {
        issues.push({ char, line: index });
      }
    }
  }
  expire(Infinity);
  // One line with several stray marks of a kind is one place to look at.
  return [...new Map(issues.map(issue => [issue.line + issue.char, issue])).values()].sort((a, b) => a.line - b.line);
}

const perThousand = (count: number, total: number) => (total ? Math.round((count / total) * 10_000) / 10 : 0);
const matches = (text: string, pattern: RegExp) => text.match(pattern)?.length ?? 0;

function densityOf(lines: string[]) {
  const body = lines.join('\n');
  // Performance notes (人物（低声）：) and structure marks are script notation, not asides in the prose.
  const prose = lines
    .filter(line => !/^\s*\**[（(](?:状态|若|跳转|合流|闭合|结局|\d+-\d+)/.test(line))
    .map(line => line.replace(/^([^：:（(]{1,12})[（(][^（）()]*[）)](?=\s*[：:])/, '$1'))
    .join('\n');
  return {
    han: matches(body, /\p{Script=Han}/gu),
    commas: matches(body, /[，,]/g),
    asides: matches(prose, /[（(]/g),
  };
}

/** Marks per thousand Han characters in each section; short sections are skipped, a few marks would swing the ratio. */
export function punctuationDensity(source: string) {
  const sections: { label: string; lines: string[] }[] = [{ label: '全文', lines: [] }];
  for (const line of source.replace(/\r\n?/g, '\n').split('\n')) {
    const heading = line.match(SECTION)?.[1];
    if (heading) sections.push({ label: heading.replace(/\s/g, ''), lines: [] });
    sections.at(-1)!.lines.push(line);
  }
  return sections.flatMap(({ label, lines }, index) => {
    const { han, commas, asides } = densityOf(lines);
    if (han < 800) return [];
    return [
      {
        label: index || sections.length === 1 ? label : '开头部分',
        han,
        commas: perThousand(commas, han),
        asides: perThousand(asides, han),
      },
    ];
  });
}

export function punctuationIssues(source: string): PunctuationIssue[] {
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  const at = (line: number) => `第${line + 1}行「${clip(lines[line]!)}」`;
  return [
    ...unpaired(lines).map(({ line, char }) => ({
      key: `pair ${char} ${lines[line]!.trim()}`,
      text: `${at(line)}的「${char}」没有配对`,
    })),
    ...lines.flatMap((line, index) => {
      const found = line.match(/[，。、；：]{2,}|[！？][，。]|(?<=\p{Script=Han})[,;?!](?=\p{Script=Han})/u)?.[0];
      if (!found) return [];
      const problem = found.length > 1 ? '标点连用' : '中文里用了半角标点';
      return [{ key: `mark ${line.trim()}`, text: `${at(index)}${problem}「${found}」` }];
    }),
  ];
}

const sparseCommas = 12;
const denseCommas = 100;
const denseAsides = 20;

const oddities = (text: string) =>
  punctuationDensity(text).flatMap(({ label, commas, asides }) => [
    ...(commas < sparseCommas ? [{ key: `${label} few`, text: `${label}逗号极少，每千汉字 ${commas} 个` }] : []),
    ...(commas > denseCommas ? [{ key: `${label} many`, text: `${label}逗号很密，每千汉字 ${commas} 个` }] : []),
    ...(asides > denseAsides ? [{ key: `${label} asides`, text: `${label}括号很多，每千汉字 ${asides} 处` }] : []),
  ]);

const maxListed = 8;

/**
 * Model-facing summary of a saved text; empty for a short text with nothing to report. With the version before the
 * edit, places that were already there are left out, so a small edit does not repeat the whole list.
 */
export function formatPunctuation(source: string, before?: string) {
  const text = source.replace(/\r\n?/g, '\n');
  const known = new Set(
    before === undefined ? [] : [...oddities(before), ...punctuationIssues(before)].map(i => i.key),
  );
  const found = [...oddities(text), ...punctuationIssues(text)].filter(issue => !known.has(issue.key));
  const { han, commas, asides } = densityOf(text.split('\n'));
  if (!found.length && han < 200) return '';
  const out = [
    `程序实测标点：逗号 ${commas} 个，每千汉字 ${perThousand(commas, han)} 个；括号 ${asides} 处，不含台词前的表演提示和结构标记。`,
  ];
  if (found.length) {
    out.push(
      '可能有问题的地方，只作提醒，不影响保存。你自己写的，确实写错就用 edit_file 改；用户写的或改过的原样保留，只把位置告诉用户；作品有意这样写的不用动：',
      ...found.slice(0, maxListed).map(issue => `- ${issue.text}`),
    );
    if (found.length > maxListed) out.push(`- 另有 ${found.length - maxListed} 处未列出。`);
  }
  return out.join('\n');
}
