import { branchGraphNodeLimit, buildBranchGraph } from '../tools/branch-graph';

export type FileStructure =
  | { graph: ReturnType<typeof buildBranchGraph> }
  | { graph: null; reason: 'no-scenes' | 'too-large' | 'not-text' };

export const fileStructureLimit = 2 * 1024 * 1024;

export function fileStructure(text: string): FileStructure {
  const graph = buildBranchGraph(text);
  if (graph.nodes.length === 0) return { graph: null, reason: 'no-scenes' };
  if (graph.nodes.length > branchGraphNodeLimit) return { graph: null, reason: 'too-large' };
  return { graph };
}
