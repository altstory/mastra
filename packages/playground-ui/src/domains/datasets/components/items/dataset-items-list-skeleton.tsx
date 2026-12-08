import { datasetItemsGridColumns } from './dataset-items-columns';
import { DataListSkeleton } from '@/ds/components/DataList';
import { t as studioT } from '@/lib/i18n';

/** The list's place while the host loads the items: the same columns, skeleton rows. */
export function DatasetItemsListSkeleton() {
  return (
    <div role="status" aria-label={studioT('Loading items')} className="h-full min-h-0">
      <DataListSkeleton columns={datasetItemsGridColumns(false)} fit="container" />
    </div>
  );
}
