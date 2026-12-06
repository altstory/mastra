import { t as studioT } from '@/lib/i18n';
import { Txt } from '@/ds/components/Txt';

/** `TraceScoresListView` for a span with no scores, or when the host has none to show. */
export function TraceScoresListViewEmpty() {
  return (
    <Txt variant="caption" tone="muted">
      {studioT('No scores yet. Score this trace to see results here.')}
    </Txt>
  );
}
