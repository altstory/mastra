import type { ReactNode } from 'react';
import { ThreadList, ThreadListItems } from '@/ds/components/ThreadList';

import { t as studioT, useLocale } from '@/lib/i18n';

export interface WorkflowRecentRunsListProps {
  /** One `WorkflowRecentRuns.Run` per run, then the list's end: `LoadingMore` and `EndOfList`. */
  children: ReactNode;
}

export function WorkflowRecentRunsList({ children }: WorkflowRecentRunsListProps) {
  useLocale();
  return (
    <ThreadList aria-label={studioT('Workflow runs')} embedded>
      <ThreadListItems>{children}</ThreadListItems>
    </ThreadList>
  );
}
