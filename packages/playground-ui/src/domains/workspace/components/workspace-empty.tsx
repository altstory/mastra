import type { ReactNode } from 'react';
import { EmptyState } from '@/ds/components/EmptyState';
import { t as studioT, useLocale } from '@/lib/i18n';

export interface WorkspaceEmptyProps {
  /** Ways to fill the workspace, such as New folder and Add skill. */
  actions?: ReactNode;
}

/** An empty workspace, or one whose root folder doesn't exist yet: one empty state instead of two panes. */
export function WorkspaceEmpty({ actions }: WorkspaceEmptyProps) {
  useLocale();
  return (
    <EmptyState
      variant="fill"
      titleSlot={studioT('This workspace is empty')}
      descriptionSlot={studioT('Files written by your agents will show up here.')}
      actionSlot={
        actions ? <div className="flex flex-wrap items-center justify-center gap-2">{actions}</div> : undefined
      }
    />
  );
}
