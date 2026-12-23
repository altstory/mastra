import type { MemoryConfigInternal } from '@mastra/core/memory';
import type { MastraCompositeStore } from '@mastra/core/storage';
import { z } from 'zod';
import { ContextCompaction } from './context-compaction';
import type { ModelHubGateway } from './modelhub-gateway';
import { hideReferencesFromObserver } from './agents/memory-references';
import { SESSION_MEMORY_TEMPLATE } from './agents/creative-memory-policy';

/** Load the full transcript so ContextCompaction owns the provider's history budget. */
export const CONTEXT_MEMORY_OPTIONS = {
  lastMessages: Number.MAX_SAFE_INTEGER,
  observationalMemory: false,
} satisfies Pick<MemoryConfigInternal, 'lastMessages' | 'observationalMemory'>;

export const CREATOR_MEMORY_OPTIONS = {
  ...CONTEXT_MEMORY_OPTIONS,
  semanticRecall: { scope: 'thread', topK: 4, messageRange: { before: 1, after: 1 } },
  workingMemory: {
    enabled: true,
    scope: 'thread',
    template: SESSION_MEMORY_TEMPLATE,
  },
} satisfies MemoryConfigInternal;

export function configureContextMemory({
  gateway,
  storage,
  model,
  mode = process.env.ALTFLOW_MEMORY_MODE,
}: {
  gateway: ModelHubGateway;
  storage: MastraCompositeStore;
  model: string;
  mode?: string;
}) {
  const memoryMode = z.enum(['dsh', 'mastra']).default('dsh').parse(mode);
  const options: Pick<MemoryConfigInternal, 'lastMessages' | 'observationalMemory'> =
    memoryMode === 'mastra'
      ? {
          ...CONTEXT_MEMORY_OPTIONS,
          observationalMemory: {
            model,
            scope: 'thread',
            retrieval: { scope: 'resource' },
            // Keep observation calls within the creator operation's metering lifecycle.
            observation: { messageTokens: 60_000, bufferTokens: false, observeReasoning: false },
            reflection: { observationTokens: 40_000 },
            // @mastra/memory reads the hooks; the core option type does not declare them.
            ...{ hooks: { beforeObservation: hideReferencesFromObserver } },
          },
        }
      : CONTEXT_MEMORY_OPTIONS;
  const compaction = memoryMode === 'dsh' ? new ContextCompaction({ gateway, storage }) : undefined;
  return {
    compaction,
    contextOptions: options,
    creatorOptions: { ...CREATOR_MEMORY_OPTIONS, ...options },
    processors: compaction ? [compaction] : [],
  };
}
