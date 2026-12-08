'use client';

import { Spinner } from '@/ds/components/Spinner';
import { t as studioT } from '@/lib/i18n';

/** One experiment's side of an item row while the host loads the experiments' results. */
export function ComparisonSideCellSkeleton() {
  return (
    <div className="flex h-32 items-center justify-center">
      <Spinner aria-label={studioT('Loading result')} />
    </div>
  );
}
