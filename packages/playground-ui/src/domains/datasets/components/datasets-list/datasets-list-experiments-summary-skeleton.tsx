import { t as studioT } from '@/lib/i18n';
import type { DatasetRecord } from '@mastra/client-js';
import { DataList } from '@/ds/components/DataList';
import { Txt } from '@/ds/components/Txt';

/** The Experiments cell while the host loads the experiments. */
export function DatasetsListExperimentsSummarySkeleton({ dataset }: { dataset: DatasetRecord }) {
  return (
    <DataList.Cell>
      <Txt
        as="span"
        variant="caption"
        tone="muted"
        aria-label={studioT('Loading experiment summary for {value0}', { value0: dataset.name })}
      >
        …
      </Txt>
    </DataList.Cell>
  );
}
