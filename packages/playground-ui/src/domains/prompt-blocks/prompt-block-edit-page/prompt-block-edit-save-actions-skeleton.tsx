import { Skeleton } from '@/ds/components/Skeleton';
import { t as studioT } from '@/lib/i18n';

/** The Save and Publish buttons while the host loads the block. */
export function PromptBlockEditSaveActionsSkeleton() {
  return (
    <div role="status" aria-label={studioT('Loading actions')} className="flex gap-2">
      <Skeleton shape="pill" className="h-control-md flex-1" />
      <Skeleton shape="pill" className="h-control-md flex-1" />
    </div>
  );
}
