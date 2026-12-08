import type { DatasetExperiment } from '@mastra/client-js';
import { getExperimentDisplayName } from '../utils/experiment-display-name';
import { ExperimentUsageStateCells } from './experiment-usage-state-cells';
import { t as studioT } from '@/lib/i18n';

/** The usage cells while the host loads the experiments' metrics. */
export function ExperimentUsageCellsSkeleton({ experiment }: { experiment: DatasetExperiment }) {
  return (
    <ExperimentUsageStateCells
      label={studioT('Loading usage for {value0}', { value0: getExperimentDisplayName(experiment) })}
      text="…"
    />
  );
}
