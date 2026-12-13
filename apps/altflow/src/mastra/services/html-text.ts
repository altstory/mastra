/** True when the bytes start like an HTML document (after an optional BOM and whitespace). */
export function looksLikeHtml(bytes: Uint8Array) {
  const head = Buffer.from(bytes.subarray(0, 1024))
    .toString('latin1')
    .replace(/^(\xEF\xBB\xBF|\xFF\xFE|\xFE\xFF)/, '')
    .trimStart();
  return head.startsWith('<') && /<(!doctype\s+html|html|head|body|meta)\b/i.test(head);
}

const entities: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ldquo: '“',
  rdquo: '”',
  lsquo: '‘',
  rsquo: '’',
  hellip: '…',
  mdash: '—',
  ndash: '–',
};
const hidden = new Set(['script', 'style', 'head', 'template', 'noscript']);
const blocks = new Set([
  'p',
  'div',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'li',
  'tr',
  'blockquote',
  'pre',
  'section',
  'article',
  'table',
]);
const cells = new Set(['td', 'th']);
const tagName = /^(\/?)([a-z][a-z0-9]*)/i;

/** Readable body text of an HTML document: block tags become line breaks, scripts and styles are dropped.
 * One forward scan with indexOf, so unclosed tags or comments in untrusted files cost linear time. */
export function htmlDocumentText(html: string) {
  const out: string[] = [];
  let skip: string | undefined;
  let at = 0;
  while (at < html.length) {
    if (skip) {
      // Script and style bodies may contain "<"; jump straight to the matching end tag.
      const end = new RegExp('</' + skip + '\\s*>', 'gi');
      end.lastIndex = at;
      const found = end.exec(html);
      at = found ? end.lastIndex : html.length;
      skip = undefined;
      continue;
    }
    const open = html.indexOf('<', at);
    const textEnd = open < 0 ? html.length : open;
    if (textEnd > at) out.push(html.slice(at, textEnd));
    if (open < 0) break;
    if (html.startsWith('<!--', open)) {
      const end = html.indexOf('-->', open + 4);
      at = end < 0 ? html.length : end + 3;
      continue;
    }
    const close = html.indexOf('>', open + 1);
    if (close < 0) {
      out.push(html.slice(open));
      break;
    }
    at = close + 1;
    const match = tagName.exec(html.slice(open + 1, Math.min(close, open + 40)));
    if (!match) {
      if (!/^[!?]/.test(html[open + 1] ?? '')) out.push(html.slice(open, at));
      continue;
    }
    const closing = match[1] === '/';
    const name = match[2]!.toLowerCase();
    if (!closing && hidden.has(name) && html[close - 1] !== '/') skip = name;
    else if (name === 'br') out.push('\n');
    else if (closing && blocks.has(name)) out.push('\n');
    else if (closing && cells.has(name)) out.push('\t');
  }
  return out
    .join('')
    .replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (entity, name: string) => {
      if (name[0] !== '#') return entities[name.toLowerCase()] ?? entity;
      const code = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : entity;
    })
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map(line => line.replace(/ /g, ' ').trimEnd())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
