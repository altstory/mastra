import { createHash } from 'node:crypto';
import { branchGraphNodeLimit, buildBranchGraph } from '../tools/branch-graph';
import { analyzeScriptGraph } from '../tools/script-graph';
import { validateScriptFormat } from '../tools/validate-script-format';
import { EPISODE, SCENE, scriptLines } from '../tools/script-syntax';

export type FileStructure = ReturnType<typeof fileStructure> | { graph: null; reason: 'not-text' };

export const fileStructureLimit = 2 * 1024 * 1024;

export function fileStructure(text: string) {
  const graph = buildBranchGraph(text);
  if (graph.nodes.length === 0) return { graph: null, reason: 'no-scenes' as const };
  if (graph.nodes.length > branchGraphNodeLimit) return { graph: null, reason: 'too-large' as const };
  const offsets = [0];
  for (const match of text.matchAll(/\n/g)) offsets.push(match.index! + 1);
  const episodes: { episode: number; title: string; start: number; end: number }[] = [];
  for (const line of scriptLines(text).lines) {
    const match = line.text.match(EPISODE);
    if (!match || SCENE.test(line.text)) continue;
    const start = offsets[line.line - 1] ?? 0;
    const previous = episodes.at(-1);
    if (previous) previous.end = start;
    episodes.push({ episode: Number(match[1] ?? match[2]), title: line.text, start, end: text.length });
  }
  const format = validateScriptFormat(text);
  const issues = [...format.issues, ...analyzeScriptGraph(text).issues.filter(issue => issue.severity === 'error')];
  return {
    graph,
    source: text,
    episodes,
    revision: createHash('sha256').update(text).digest('hex'),
    validation: { valid: issues.length === 0, issues },
  };
}
