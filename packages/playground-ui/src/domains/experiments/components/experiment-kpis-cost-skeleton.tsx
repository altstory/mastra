import { t as studioT } from '@/lib/i18n';
import { KpiCard } from '@/ds/components/KpiCard';
import { IconCoins } from '@/ds/icons/central/IconCoins';

/** The cost card while the host waits for the run's usage (the run still runs, or its usage loads). */
export function ExperimentKpisCostSkeleton() {
  return <KpiCard label={studioT('Total cost')} icon={<IconCoins />} isLoading />;
}
