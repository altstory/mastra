'use client';

import { useExperimentResultPanel } from './experiment-result-panel-context';
import { Button } from '@/ds/components/Button';
import { IconCircleCheck } from '@/ds/icons/central/IconCircleCheck';
import { usePendingAction } from '@/hooks/use-pending-action';
import { t as studioT } from '@/lib/i18n';
import { toast } from '@/utils/toast';

export interface ExperimentResultPanelMarkReviewedProps {
  /** Completes the review of the result; the button holds still until it settles. */
  onComplete: (resultId: string) => Promise<unknown>;
}

/** "Mark as reviewed", for a result waiting for review. */
export function ExperimentResultPanelMarkReviewed({ onComplete }: ExperimentResultPanelMarkReviewedProps) {
  const { result } = useExperimentResultPanel();
  const completion = usePendingAction(onComplete, {
    onError: error =>
      toast.error(
        studioT('Failed to mark as reviewed: {value0}', {
          value0: error instanceof Error ? error.message : 'Unknown error',
        }),
      ),
  });
  if (result.status !== 'needs-review') return null;
  return (
    <Button
      size="sm"
      variant="primary"
      disabled={completion.isRunning}
      onClick={() => void completion.run(result.id)}
      icon={<IconCircleCheck />}
    >
      {studioT('Mark as reviewed')}
    </Button>
  );
}
