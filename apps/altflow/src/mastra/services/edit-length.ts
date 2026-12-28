import type { ProcessInputStepArgs } from '@mastra/core/processors';
import { MASTRA_NORMALIZED_USER_KEY } from '@mastra/core/request-context';
import { z } from 'zod';
import type { ConversationFiles } from './conversation-files';
import { formatPunctuation } from './punctuation';
import { formatMissingLines, summarizeLineChanges } from './text-change-summary';
import { formatTextLength, measureText } from './text-length';

const userSchema = z.object({ id: z.string().min(1) });
const inputSchema = z.object({ path: z.string().regex(/\.(?:md|markdown|txt)$/i) });
const editTool = /^(?:mastra_workspace_)?edit_file$/;

/** First version of a file this turn, and the version our last edit left; a mismatch means another tool wrote it. */
type Baseline = { first: string; last?: string };

/**
 * Adds the measured length, punctuation facts and the original lines lost this turn to a successful edit_file
 * result, as the save tools already do. Must run inside the file scope.
 */
export function editLengthProcessor(files: Pick<ConversationFiles, 'read'>) {
  return {
    id: 'altflow-edit-length',
    processInputStep(args: ProcessInputStepArgs) {
      const user = userSchema.safeParse(args.requestContext?.getRaw(MASTRA_NORMALIZED_USER_KEY));
      if (!user.success) return;
      const baselines = ((args.state as Record<string, unknown>).editBaselines ??= new Map()) as Map<string, Baseline>;
      const read = async (path: string) => {
        try {
          return (await files.read(user.data.id, path)).toString('utf8');
        } catch {
          return undefined;
        }
      };
      const tools = { ...args.tools };
      for (const [name, tool] of Object.entries(tools)) {
        if (!tool || typeof tool !== 'object' || !('execute' in tool)) continue;
        const execute = tool.execute;
        const id = 'id' in tool && typeof tool.id === 'string' ? tool.id : name;
        if (!editTool.test(id) || typeof execute !== 'function') continue;
        tools[name] = {
          ...tool,
          execute: async (...input: unknown[]) => {
            const target = inputSchema.safeParse(input[0]);
            if (!target.success) return execute.apply(tool, input);
            const { path } = target.data;
            const before = await read(path);
            let baseline = baselines.get(path);
            if (before !== undefined && (!baseline || (baseline.last !== undefined && baseline.last !== before))) {
              baseline = { first: before };
              baselines.set(path, baseline);
            }
            const output: unknown = await execute.apply(tool, input);
            if (typeof output !== 'string' || !/^Replaced \d+ occurrence/.test(output)) return output;
            // The edit is already saved; a missing count must not look like a failed edit.
            const text = await read(path);
            if (text === undefined) return output;
            const notes = [formatTextLength(measureText(text)), formatPunctuation(text, baseline?.first)];
            if (baseline) {
              baseline.last = text;
              notes.push(formatMissingLines(summarizeLineChanges(baseline.first, text)));
            }
            return [output, ...notes].filter(Boolean).join('\n');
          },
        };
      }
      return { tools };
    },
  };
}
