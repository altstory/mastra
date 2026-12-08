import type { DatasetExperiment } from '@mastra/client-js';
import { getExperimentDisplayName } from '../utils/experiment-display-name';
import { ExperimentUsageStateCells } from './experiment-usage-state-cells';
import { t as studioT } from '@/lib/i18n';

/** The usage cells when the host failed to load the experiments' metrics. */
export function ExperimentUsageCellsError({ experiment }: { experiment: DatasetExperiment }) {
  return (
    <ExperimentUsageStateCells
      label={studioT('Usage unavailable for {value0}', { value0: getExperimentDisplayName(experiment) })}
      text="Unavailable"
    />
  );
}
