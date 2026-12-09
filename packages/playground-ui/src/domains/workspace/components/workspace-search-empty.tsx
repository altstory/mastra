import { EmptyState } from '@/ds/components/EmptyState';
import { t as studioT, useLocale } from '@/lib/i18n';

/** Nothing matched the query. */
export function WorkspaceSearchEmpty() {
  useLocale();
  return <EmptyState titleSlot={studioT('No results')} />;
}
