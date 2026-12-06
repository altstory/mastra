import { t as studioT } from '@/lib/i18n';
import { KpiCard } from '@/ds/components/KpiCard';
import { IconHashtag } from '@/ds/icons/central/IconHashtag';

/** The tokens card while the host waits for the run's usage. */
export function ExperimentKpisTokensSkeleton() {
  return <KpiCard label={studioT('Total tokens')} icon={<IconHashtag />} isLoading />;
}
