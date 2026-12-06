import { t as studioT } from '@/lib/i18n';
import { EmptyState } from '@/ds/components/EmptyState';

/** The right column before the user picks a version to compare with. */
export function DatasetItemVersionNotPicked() {
  return (
    <EmptyState
      className="h-full"
      titleSlot={studioT('No version selected')}
      descriptionSlot={studioT('Pick a version above to compare it with the one on the left.')}
    />
  );
}
