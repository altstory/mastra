import { DETAILS_SUBTITLE, DETAILS_TITLE } from './prompt-block-edit-details';
import { PromptBlockEditSection } from './prompt-block-edit-section';
import { Skeleton } from '@/ds/components/Skeleton';
import { t as studioT } from '@/lib/i18n';

/** The block's name and description while the host loads them. */
export function PromptBlockEditDetailsSkeleton() {
  return (
    <PromptBlockEditSection title={DETAILS_TITLE} subtitle={DETAILS_SUBTITLE}>
      <div role="status" aria-label={studioT('Loading details')} className="flex flex-col gap-4">
        <Skeleton shape="pill" className="h-control-md w-full" />
        <Skeleton shape="box" className="h-20 w-full" />
      </div>
    </PromptBlockEditSection>
  );
}
