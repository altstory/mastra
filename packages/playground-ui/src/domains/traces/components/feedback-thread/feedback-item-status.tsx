import type { FeedbackListItem } from '@mastra/react/hooks/feedback';
import { FeedbackReviewStatusBadge } from './feedback-review-status-badge';
import { Txt } from '@/ds/components/Txt';
import { t as studioT } from '@/lib/i18n';

/** "Sending…" while a comment is not stored yet, "Deleting…" while it is on its way out, else its review status. */
export function FeedbackItemStatus({ item }: { item: FeedbackListItem }) {
  if (item.isPending) {
    return (
      <Txt as="span" variant="meta" tone="muted" data-slot="feedback-pending">
        {studioT('Sending…')}
      </Txt>
    );
  }
  if (item.deleteStatus === 'deleting') {
    return (
      <Txt as="span" variant="meta" tone="muted" data-slot="feedback-deleting">
        {studioT('Deleting…')}
      </Txt>
    );
  }
  return <FeedbackReviewStatusBadge status={item.reviewStatus} />;
}
