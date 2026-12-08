import { Skeleton } from '@/ds/components/Skeleton';
import { t as studioT } from '@/lib/i18n';

/** The list's place while the host loads the items of both versions. */
export function DatasetCompareVersionsListSkeleton() {
  return (
    <div role="status" aria-label={studioT('Loading items')} className="grid content-start gap-3 p-3">
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-full" />
    </div>
  );
}
