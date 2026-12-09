import type { ReactNode } from 'react';
import { ThreadList, ThreadListEmpty } from '@/ds/components/ThreadList';

import { t as studioT, useLocale } from '@/lib/i18n';

/** A runs list that holds a message instead of runs. */
export function WorkflowRecentRunsMessage({ children }: { children: ReactNode }) {
  useLocale();
  return (
    <ThreadList aria-label={studioT('Workflow runs')} embedded>
      <ThreadListEmpty>{children}</ThreadListEmpty>
    </ThreadList>
  );
}
