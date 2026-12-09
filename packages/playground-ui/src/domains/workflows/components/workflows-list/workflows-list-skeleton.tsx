import { WORKFLOWS_LIST_COLUMNS } from './workflows-list-columns';
import { DataListSkeleton } from '@/ds/components/DataList';
import { t as studioT, useLocale } from '@/lib/i18n';

/** The list's place while the host loads the workflows: the same columns, skeleton rows. */
export function WorkflowsListSkeleton() {
  useLocale();
  return (
    <div role="status" aria-label={studioT('Loading workflows')} className="h-full min-h-0">
      <DataListSkeleton columns={WORKFLOWS_LIST_COLUMNS} fit="container" />
    </div>
  );
}
