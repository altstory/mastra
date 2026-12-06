/**
 * Line-level change summary between two versions of a text file.
 *
 * Tool results show this to the model so that "what changed" in its reply comes from the saved result,
 * not from memory. It is advisory only: it never rejects a save and never throws.
 */
export type LineHunk = {
  /** 1-based line in the previous version where the change starts. */
  beforeLine: number;
  /** 1-based line in the new version where the change starts. */
  afterLine: number;
  removed: string[];
  added: string[];
};

export type LineChangeSummary = {
  identical: boolean;
  hunks: LineHunk[];
  removedLines: number;
  addedLines: number;
  /** Structural marker lines (episode/scene headers, 【…】 labels, 闭合 lines) that were deleted or rewritten. */
  changedMarkers: string[];
};

const lcsCellLimit = 4_000_000;
const markerLine = /^\s*(?:\*\*)?\s*(?:##\s*\*{0,2}\s*EP\d+|\d+-\d+\s|【|（\d+-\d+|本集结束)/;

function lines(text: string) {
  const normalized = text.replace(/\r\n?/g, '\n');
  return (normalized.endsWith('\n') ? normalized.slice(0, -1) : normalized).split('\n');
}

export function summarizeLineChanges(before: string, after: string): LineChangeSummary {
  const a = lines(before);
  const b = lines(after);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const midA = a.slice(start, endA);
  const midB = b.slice(start, endB);
  const hunks: LineHunk[] = [];
  if (midA.length || midB.length) {
    if (midA.length * midB.length > lcsCellLimit) {
      hunks.push({ beforeLine: start + 1, afterLine: start + 1, removed: midA, added: midB });
    } else {
      // Longest common subsequence over the changed middle only.
      const width = midB.length + 1;
      const table = new Uint32Array((midA.length + 1) * width);
      for (let i = midA.length - 1; i >= 0; i--) {
        for (let j = midB.length - 1; j >= 0; j--) {
          table[i * width + j] =
            midA[i] === midB[j]
              ? table[(i + 1) * width + j + 1]! + 1
              : Math.max(table[(i + 1) * width + j]!, table[i * width + j + 1]!);
        }
      }
      let i = 0;
      let j = 0;
      let current: LineHunk | undefined;
      const flush = () => {
        if (current) hunks.push(current);
        current = undefined;
      };
      const open = () => (current ??= { beforeLine: start + i + 1, afterLine: start + j + 1, removed: [], added: [] });
      while (i < midA.length || j < midB.length) {
        if (i < midA.length && j < midB.length && midA[i] === midB[j]) {
          flush();
          i++;
          j++;
        } else if (
          j >= midB.length ||
          (i < midA.length && table[(i + 1) * width + j]! >= table[i * width + j + 1]!)
        ) {
          open().removed.push(midA[i++]!);
        } else {
          open().added.push(midB[j++]!);
        }
      }
      flush();
    }
  }
  const removedLines = hunks.reduce((sum, hunk) => sum + hunk.removed.length, 0);
  const addedLines = hunks.reduce((sum, hunk) => sum + hunk.added.length, 0);
  const changedMarkers = [
    ...new Set(hunks.flatMap(hunk => hunk.removed).filter(line => markerLine.test(line)).map(line => line.trim())),
  ];
  return { identical: !hunks.length, hunks, removedLines, addedLines, changedMarkers };
}

const clip = (line: string, size = 40) => {
  const chars = [...line.trim()];
  return chars.length > size ? chars.slice(0, size).join('') + '…' : chars.join('');
};

const range = (start: number, count: number) => (count <= 1 ? `第${start}行` : `第${start}-${start + count - 1}行`);

/** Short model-facing text; the reply's "what I changed" must follow this, not memory. */
export function formatLineChanges(summary: LineChangeSummary, options: { maxHunks?: number } = {}) {
  if (summary.identical) return '相对上一版：内容完全相同，没有任何改动。';
  const maxHunks = options.maxHunks ?? 10;
  const out = [
    `相对上一版：共 ${summary.hunks.length} 处改动，删 ${summary.removedLines} 行、增 ${summary.addedLines} 行。向用户说明改动范围以这份摘要为准：列出的都要如实告知，不要说“其他一字未动”之类未经核对的话。`,
  ];
  for (const hunk of summary.hunks.slice(0, maxHunks)) {
    const parts = [`原${range(hunk.beforeLine, hunk.removed.length)}`];
    if (hunk.removed.length) parts.push(`删「${hunk.removed.slice(0, 3).map(line => clip(line)).join(' / ')}」`);
    if (hunk.removed.length > 3) parts.push(`等 ${hunk.removed.length} 行`);
    if (hunk.added.length) parts.push(`增「${hunk.added.slice(0, 3).map(line => clip(line)).join(' / ')}」`);
    if (hunk.added.length > 3) parts.push(`等 ${hunk.added.length} 行`);
    out.push(`- ${parts.join('，')}`);
  }
  if (summary.hunks.length > maxHunks) out.push(`- 另有 ${summary.hunks.length - maxHunks} 处未列出。`);
  if (summary.changedMarkers.length) {
    out.push(
      `结构标记行被删除或改写：${summary.changedMarkers.slice(0, 8).map(line => `「${clip(line, 30)}」`).join('、')}。若用户没有要求改这些，请改回，并在回复里如实说明。`,
    );
  }
  return out.join('\n');
}
