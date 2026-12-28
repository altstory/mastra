export const EPISODE = /^(?:#+\s*)?(?:第\s*(\d+)\s*集|EP\s*(\d+))(?:\s*[：:]?\s*.*)?$/i;
/** Start of an episode or novel chapter, in raw text, with Chinese or Arabic numbers. */
export const SECTION = /^[\s#*【]*(EP\s*\d+|第\s*[\d〇零一二两三四五六七八九十百千]+\s*[集章回])/i;
export const SCENE = /^(\d+)-(\d+)(?:-([A-F]))?\s+\S.*$/;
export const INTERACTION = /^(\d+)-(\d+(?:-[A-F])?)-互动(?:\s+.*)?$/;
export const OPTION = /^(\d+)-(\d+(?:-[A-F])?)-([A-F])\s*[：:]\s*(.*)$/;
export const JUMP = /\s*(?:→|->)\s*(\d+-\d+(?:-[A-F])?)\s*$/;
export const MERGE = /^[（(]\s*(?:合流|跳转)\s*(?:→|->)\s*(\d+-\d+(?:-[A-F])?)\s*[）)]$/;
export const CLOSING = /^[（(]\s*(?:闭合\s*|结局\s*[：:]\s*\S.*)[）)]$/;
export const EPISODE_END = /^本集结束$/;

export interface ScriptLine {
  text: string;
  line: number;
}

const productionHeading = /^【(\d+-\d+)\s*互动(\d+)([A-F])?(?:\s+([^】]*))?】\s*(.*)$/;
const productionClosure = /^[（(](\d+-\d+)\s*(互动\d+[A-F](?:\s*[、,，]\s*互动\d+[A-F])*)\s*闭合[）)]$/;

export function scriptLineText(text: string) {
  return text
    .trim()
    .replace(/\\([-.*])/g, '$1')
    .replace(/^#+\s*/, '')
    .replace(/^\*\*(.*?)\*\*$/, '$1')
    .replace(/^场\s*(\d+)-(\d+)(?=\s)/, '$1-$2')
    .trim();
}

// Keep source line numbers and the saved manuscript intact; both validators and graphs use this view.
export function scriptLines(script: string) {
  const lines: ScriptLine[] = script.split(/\r?\n/).map((text, i) => ({
    text: scriptLineText(text),
    line: i + 1,
  }));
  let fence: string | undefined;
  for (const line of lines) {
    const marker = /^(`{3,}|~{3,})/.exec(line.text)?.[1];
    if (fence) {
      if (marker && marker[0] === fence[0] && marker.length >= fence.length) fence = undefined;
      line.text = '';
    } else if (marker) {
      fence = marker;
      line.text = '';
    }
  }
  const issues: { rule: string; message: string; lineNumber: number }[] = [];
  const add = (message: string, lineNumber: number) => issues.push({ rule: '互动正文', message, lineNumber });
  const groups = new Map<string, { scene: string; options: Set<string>; branches: Map<string, number> }>();
  const insertions = new Map<number, ScriptLine[]>();
  let active: string | undefined;
  let inOptions = false;
  const original = lines.map(l => l.text);
  for (let i = 0; i < lines.length; i++) {
    const entry = lines[i]!;
    const t = original[i]!;
    const heading = t.match(productionHeading);
    if (heading) {
      const [, scene, number, branch, insideTitle, outsideTitle] = heading;
      const title = [insideTitle, outsideTitle].filter(Boolean).join(' ');
      const key = `${scene}:${number}`;
      if (!branch) {
        if (groups.has(key)) add(`互动 ${scene} 互动${number} 重复。`, entry.line);
        groups.set(key, { scene: scene!, options: new Set(), branches: new Map() });
        active = key;
        inOptions = true;
        entry.text = `${scene}-互动 ${title}`;
      } else {
        inOptions = false;
        const group = groups.get(key);
        if (!group || !group.options.has(branch))
          add(`分支 ${scene} 互动${number}${branch} 没有对应选项。`, entry.line);
        if (group?.branches.has(branch)) add(`分支 ${scene} 互动${number}${branch} 重复。`, entry.line);
        group?.branches.set(branch, i);
        entry.text = `${scene}-${branch} ${title || `互动${number}${branch}`}`;
      }
      continue;
    }
    if (/^【(?:失败结局|成功结局|结局(?:[：:]\s*[^】]+)?)】$/.test(t)) {
      entry.text = '';
      let end = i + 1;
      while (
        end < lines.length &&
        !productionHeading.test(original[end]!) &&
        !SCENE.test(original[end]!) &&
        !EPISODE_END.test(original[end]!) &&
        !EPISODE.test(original[end]!)
      )
        end++;
      const additions = insertions.get(end) ?? [];
      additions.push({ text: `（结局：${t.slice(1, -1).replace(/^结局[：:]\s*/, '')}）`, line: entry.line });
      insertions.set(end, additions);
      continue;
    }
    const option = t.match(/^([A-F])[.、．]\s*(.+)$/);
    if (option && active && inOptions) {
      const group = groups.get(active)!;
      group.options.add(option[1]!);
      entry.text = `${group.scene}-${option[1]}：${option[2]} → ${group.scene}-${option[1]}`;
      continue;
    }
    const closure = t.match(productionClosure);
    if (closure) {
      inOptions = false;
      entry.text = '';
      const next = original
        .slice(i + 1)
        .findIndex(
          text => SCENE.test(text) || EPISODE.test(text) || EPISODE_END.test(text) || productionHeading.test(text),
        );
      const nextText = next < 0 ? '' : original[i + 1 + next]!;
      const target = nextText.match(SCENE);
      if (!target && !EPISODE_END.test(nextText)) add('分支闭合之后需要后续场景或「本集结束」。', entry.line);
      const references = closure[2]!.split(/[、,，]/).map(ref => ref.trim().match(/^互动(\d+)([A-F])$/)!);
      const seen = new Set<string>();
      for (const ref of references) {
        const key = `${closure[1]}:${ref[1]}`;
        const id = `${key}:${ref[2]}`;
        const start = groups.get(key)?.branches.get(ref[2]!);
        if (start === undefined || seen.has(id)) {
          add(`闭合引用 ${closure[1]} ${ref[0]} 缺少独立分支正文或重复。`, entry.line);
          continue;
        }
        seen.add(id);
        let end = start + 1;
        while (
          end < i &&
          !productionHeading.test(original[end]!) &&
          !SCENE.test(original[end]!) &&
          !EPISODE_END.test(original[end]!) &&
          !productionClosure.test(original[end]!)
        )
          end++;
        const exit = target ? `（合流 → ${target[1]}-${target[2]}${target[3] ? `-${target[3]}` : ''}）` : '（闭合）';
        const additions = insertions.get(end) ?? [];
        additions.push({ text: exit, line: entry.line });
        insertions.set(end, additions);
      }
      continue;
    }
    if (SCENE.test(t) || EPISODE.test(t) || EPISODE_END.test(t)) {
      inOptions = false;
      active = undefined;
    }
    if (/^【\d+-\d+.*互动/.test(t) || /^[（(]\d+-\d+.*闭合/.test(t))
      add('互动标记格式不完整，请使用「【1-1 互动1A】 标题」或「（1-1 互动1A、互动1B 闭合）」。', entry.line);
  }
  for (const group of groups.values()) {
    for (const start of group.branches.values()) {
      let end = start + 1;
      while (
        end < lines.length &&
        !productionHeading.test(original[end]!) &&
        !SCENE.test(original[end]!) &&
        !EPISODE_END.test(original[end]!) &&
        !productionClosure.test(original[end]!)
      )
        end++;
      const target = original[end]?.match(SCENE);
      if (!target || target[3] || insertions.has(end)) continue;
      if (lines.slice(start + 1, end).some(l => MERGE.test(l.text) || CLOSING.test(l.text))) continue;
      insertions.set(end, [{ text: `（跳转 → ${target[1]}-${target[2]}）`, line: lines[end]!.line }]);
    }
  }
  return {
    lines: [
      ...lines.flatMap((line, i) => [...(insertions.get(i) ?? []), line]),
      ...(insertions.get(lines.length) ?? []),
    ],
    issues,
  };
}
