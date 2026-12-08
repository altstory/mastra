import { Txt } from '@/ds/components/Txt';
import { t as studioT } from '@/lib/i18n';

/** The table's place when the compared experiments share no item. */
export function ExperimentsComparisonEmpty() {
  return (
    <div className="py-6">
      <Txt as="p" variant="body" tone="muted" align="center">
        {studioT('No comparison data')}
      </Txt>
    </div>
  );
}
