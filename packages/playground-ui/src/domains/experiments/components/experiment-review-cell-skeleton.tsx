import type { DatasetExperiment } from '@mastra/client-js';
import { getExperimentDisplayName } from '../utils/experiment-display-name';
import { DataList } from '@/ds/components/DataList';
import { Txt } from '@/ds/components/Txt';
import { t as studioT } from '@/lib/i18n';

/** The Review cell while the host loads the review summary. */
export function ExperimentReviewCellSkeleton({ experiment }: { experiment: DatasetExperiment }) {
  return (
    <DataList.Cell align="center">
      <Txt
        as="span"
        variant="caption"
        tone="muted"
        aria-label={studioT('Loading review for {value0}', { value0: getExperimentDisplayName(experiment) })}
      >
        …
      </Txt>
    </DataList.Cell>
  );
}
