import { Skeleton } from '@/ds/components/Skeleton';
import { t as studioT, useLocale } from '@/lib/i18n';

export function WorkflowRecentRunsSkeleton() {
  useLocale();
  return (
    <div role="status" aria-label={studioT('Loading workflow runs')} className="p-4">
      <Skeleton className="h-32" />
    </div>
  );
}
