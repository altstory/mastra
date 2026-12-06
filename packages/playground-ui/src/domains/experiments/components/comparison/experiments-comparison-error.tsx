import { t as studioT } from '@/lib/i18n';
import { Notice } from '@/ds/components/Notice';

/** The table's place when the comparison failed to load. */
export function ExperimentsComparisonError({ error }: { error: Error }) {
  return (
    <Notice variant="warning" title={studioT('Error loading comparison')}>
      <Notice.Message>{error.message}</Notice.Message>
    </Notice>
  );
}
