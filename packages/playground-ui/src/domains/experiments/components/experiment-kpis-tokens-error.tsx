import { KpiCard } from '@/ds/components/KpiCard';
import { IconHashtag } from '@/ds/icons/central/IconHashtag';
import { t as studioT } from '@/lib/i18n';

/** The tokens card when the run's usage failed to load. */
export function ExperimentKpisTokensError() {
  return <KpiCard label={studioT('Total tokens')} icon={<IconHashtag />} error />;
}
