import { z } from 'zod';
import { EPISODE, SCENE, scriptLines } from '../tools/script-syntax';

/**
 * Measured length of a saved manuscript. The model's own estimates are unreliable, so save results carry this.
 * Advisory only: it never rejects a save and never throws.
 */
export const targetLengthSchema = z
  .object({
    min: z.number().int().positive().optional(),
    max: z.number().int().positive().optional(),
    per: z.enum(['episode', 'whole']).describe('episode 每集，whole 全文'),
    unit: z.enum(['all', 'han']).default('all').describe('all 含标点的字数，用户没说明时用它；han 只算汉字'),
  })
  .refine(value => value.min !== undefined || value.max !== undefined, 'min 和 max 至少填一个');
export type TargetLength = z.infer<typeof targetLengthSchema>;

export type Length = { all: number; han: number };
export type TextLength = Length & { episodes: (Length & { label: string })[] };

export function countLength(text: string): Length {
  // Bold and heading marks are formatting, not words the author counts. Stay within one line: \s* would be quadratic on blank runs.
  const visible = text
    .replace(/^[^\S\r\n\u2028\u2029]*#{1,6}\s/gm, '')
    .replace(/\*\*/g, '')
    .replace(/\s/gu, '');
  return { all: [...visible].length, han: visible.match(/\p{Script=Han}/gu)?.length ?? 0 };
}

/** For text passed in directly; counts words the same way as the save results. */
export function textStats(text: string) {
  const { all, han } = countLength(text.replace(/\r\n?/g, '\n'));
  return {
    characters: [...text].length,
    nonWhitespace: all,
    han,
    paragraphs: text.split(/\n\s*\n/).filter(part => part.trim()).length,
  };
}

export function measureText(text: string): TextLength {
  const source = text.replace(/\r\n?/g, '\n');
  const raw = source.split('\n');
  const starts = scriptLines(source).lines.flatMap(line => {
    const match = line.text.match(EPISODE);
    return match && !SCENE.test(line.text) ? [{ row: line.line - 1, no: Number(match[1] ?? match[2]) }] : [];
  });
  return {
    ...countLength(source),
    episodes: starts.map(({ row, no }, index) => ({
      label: 'EP' + String(no).padStart(2, '0'),
      ...countLength(raw.slice(row, starts[index + 1]?.row).join('\n')),
    })),
  };
}

const maxListed = 40;

function gap(length: Length, target: TargetLength) {
  const value = length[target.unit];
  if (target.min !== undefined && value < target.min) return `，比下限少 ${target.min - value}`;
  if (target.max !== undefined && value > target.max) return `，比上限多 ${value - target.max}`;
  return '，在要求范围内';
}

export function formatTextLength(length: TextLength, target?: TargetLength) {
  const show = (value: Length) => `${value.all} 字（汉字 ${value.han}）`;
  // One unnumbered piece saved on its own is itself the episode.
  const whole = target && (target.per === 'whole' || !length.episodes.length) ? gap(length, target) : '';
  const out = [`程序实测篇幅，含标点、不含空白：全文 ${show(length)}${whole}。向用户说字数以此为准，不要自己估。`];
  if (length.episodes.length > 1 || (target?.per === 'episode' && length.episodes.length)) {
    const listed = length.episodes
      .slice(0, maxListed)
      .map(episode => `${episode.label} ${show(episode)}${target?.per === 'episode' ? gap(episode, target) : ''}`);
    if (length.episodes.length > maxListed) listed.push(`另有 ${length.episodes.length - maxListed} 集未列出`);
    out.push(`分集：${listed.join('；')}。`);
  }
  if (target) out.push('与要求有差距时如实告诉用户，由用户决定要不要改，不为凑字数自行加戏或删戏。');
  return out.join('\n');
}
