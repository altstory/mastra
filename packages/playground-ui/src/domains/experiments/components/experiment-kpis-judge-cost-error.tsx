import { KpiCard } from '@/ds/components/KpiCard';
import { ScorersIcon } from '@/ds/icons/ScorersIcon';
import { t as studioT } from '@/lib/i18n';

/** The judge cost card when the run's usage failed to load. */
export function ExperimentKpisJudgeCostError() {
  return <KpiCard label={studioT('Judge cost')} icon={<ScorersIcon />} error />;
}
