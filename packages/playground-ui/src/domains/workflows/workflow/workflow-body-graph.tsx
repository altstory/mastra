import type { SerializedStepFlowEntry } from '@mastra/core/workflows';
import { ReactFlowProvider } from '@xyflow/react';
import { WorkflowNestedGraph } from './workflow-nested-graph';
import { Txt } from '@/ds/components/Txt';
import { IconArrowsRepeat } from '@/ds/icons/central/IconArrowsRepeat';
import { t as studioT, useLocale } from '@/lib/i18n';

export function WorkflowBodyGraph({
  stepGraph,
  workflowName,
  isForEach,
  requestContext,
}: {
  stepGraph: SerializedStepFlowEntry[];
  workflowName: string;
  isForEach?: boolean;
  requestContext: Record<string, any>;
}) {
  useLocale();
  return (
    <section
      aria-label={isForEach ? studioT('Loop body') : studioT('Nested workflow')}
      className="flex h-full min-h-0 flex-col"
    >
      {isForEach && (
        <div className="flex shrink-0 items-start gap-2 px-4 py-3 text-muted-foreground">
          <IconArrowsRepeat aria-hidden tone="muted" className="mt-0.5 size-icon-md shrink-0" />
          <Txt variant="meta">{studioT('Runs for every item. All items finish before the workflow continues.')}</Txt>
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-hidden">
        <ReactFlowProvider>
          <WorkflowNestedGraph
            stepGraph={stepGraph}
            embedded
            workflowName={workflowName}
            isForEach={isForEach}
            requestContext={requestContext}
          />
        </ReactFlowProvider>
      </div>
    </section>
  );
}
