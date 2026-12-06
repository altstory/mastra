import { t as studioT } from '@/lib/i18n';
import { EmptyState } from '@/ds/components/EmptyState';

/** `TraceScoresTabView` for a span with no scores, or when the host has none to show. */
export function TraceScoresTabViewEmpty() {
  return (
    <EmptyState
      titleSlot={studioT('No scores yet')}
      descriptionSlot={studioT('Score this trace to see results here.')}
    />
  );
}
