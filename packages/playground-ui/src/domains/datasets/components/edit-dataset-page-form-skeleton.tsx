import { Skeleton } from '@/ds/components/Skeleton';
import { t as studioT } from '@/lib/i18n';

/** The form's place while the host loads the dataset. */
export function EditDatasetPageFormSkeleton() {
  return (
    <div role="status" aria-label={studioT('Loading dataset')} className="flex flex-col gap-4">
      <Skeleton className="h-9 w-full" />
      <Skeleton className="h-9 w-full" />
      <Skeleton className="h-9 w-full" />
    </div>
  );
}
