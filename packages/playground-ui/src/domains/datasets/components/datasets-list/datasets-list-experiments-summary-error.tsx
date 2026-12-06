import { t as studioT } from '@/lib/i18n';
import type { DatasetRecord } from '@mastra/client-js';
import { DataList } from '@/ds/components/DataList';
import { Txt } from '@/ds/components/Txt';

/** The Experiments cell when the experiments failed to load: the dataset itself stays reachable. */
export function DatasetsListExperimentsSummaryError({ dataset }: { dataset: DatasetRecord }) {
  return (
    <DataList.Cell>
      <Txt
        as="span"
        variant="caption"
        tone="muted"
        aria-label={studioT('Experiment summary unavailable for {value0}', { value0: dataset.name })}
      >
        {studioT('Unavailable')}
      </Txt>
    </DataList.Cell>
  );
}
