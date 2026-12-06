import { t as studioT } from '@/lib/i18n';
import { KpiCard } from '@/ds/components/KpiCard';
import { IconGauge } from '@/ds/icons/central/IconGauge';

/** The average score card while the host loads the scores. */
export function ExperimentKpisAvgScoreSkeleton() {
  return <KpiCard label={studioT('Avg score')} icon={<IconGauge />} isLoading />;
}
