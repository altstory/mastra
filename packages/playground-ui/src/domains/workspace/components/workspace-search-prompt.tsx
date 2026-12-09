import { EmptyState } from '@/ds/components/EmptyState';
import { t as studioT, useLocale } from '@/lib/i18n';

/** The search is open but nothing is typed yet. */
export function WorkspaceSearchPrompt() {
  useLocale();
  return (
    <EmptyState
      titleSlot={studioT('Search files and skills')}
      descriptionSlot={studioT('Type to find matching content.')}
    />
  );
}
